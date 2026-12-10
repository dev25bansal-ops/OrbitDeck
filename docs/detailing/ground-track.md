# Ground track & orbit visuals — deep audit (read-only)

Date: 2026-12-07 · Branch: `spike/g2-fault-contribution` · Audit type: WAVE 1, read-only (no code changed)

Scope audited — the full sim-state → map-pixel chain:

| Stage | Files |
|---|---|
| Orbit propagation | `src/web/src/sim/orbitPropagator.ts` (SGP4 wrapper), `src/web/src/sim/physicsEngine.ts` (orbit writes at ~1124-1146, mission epoch ~277, checkpoint restore ~1983, live-feed gate ~380-391) |
| Polyline derivation | `src/web/src/components/console/groundTrackPolyline.ts` (builder, twin-ref singleton, `projectLongitudeX`, `splitPolylineAtAntimeridian`) |
| Fallback lat law | `src/web/src/utils/groundTrack.ts` (`groundTrackLatitudeDeg`) |
| Map component | `src/web/src/components/console/OrbitGroundTrackMap.tsx` (SVG, grid, continents, stations, marker, pass table) |
| Consumer / lifecycle | `src/web/src/components/layout/WorkspaceGrid.tsx` (mount, 2D↔3D toggle), `src/web/src/state/twinStore.ts` + `twinStoreHooks.ts` (snapshot stream, render cadence) |
| Data | `src/web/src/sim/groundStationSeed.ts`, `src/web/src/data/groundStations.ts`, `src/shared/tleRegistry.ts` |
| Second surface (cross-check) | `src/web/src/components/mcc/GroundTrackWall.tsx`, `src/web/src/utils/mccTrack.ts`, `src/web/src/utils/passLut.ts` |
| Tests | `OrbitGroundTrackMap.test.ts`, `OrbitGroundTrackMap.test.tsx`, `groundTrackProjection.test.ts`, `orbitPropagator.test.ts`, `fallbackOrbitModel.test.ts`, `utils/groundTrack.test.ts` |

## Evidence gates (run, not fixed)

| Gate | Command (from `src/web`) | Result |
|---|---|---|
| Console tests | `npx vitest run src/components/console` | **exit 0** — 7 files, **95/95 passed**, 0 skipped, 112.9 s |
| TypeScript build | `npx tsc -b` | **exit 0**, no diagnostics |
| Utils + propagator | `npx vitest run src/utils src/sim/orbitPropagator.test.ts` | **exit 0** — 15 files, **289/289 passed**, 0 skipped, 45.4 s |

Aggregate: 22 files / 384 tests green; tsc clean. (The sim suite's known-red T2-B1 pin lives in `attitudeModes.test.ts` and was out of this gate's scope — see `docs/detailing/sim-engine.md` K-1; it does not touch the ground track.)

## Already-closed defect classes (NOT re-reported)

The map carries a long fix history; these are verified fixed **with tests**, and re-reporting them would be noise:

- **W59 wrap** — `projectLongitudeX` (groundTrackPolyline.ts:156-165) normalises both [0,360) and [-180,180) conventions into the [-180,180] frame; marker and polyline share it by construction. Pinned by `groundTrackProjection.test.ts` against the station projection as an independent oracle.
- **Perpendicular/phantom-180° marker** — sub-satellite dot now wraps like the track (OrbitGroundTrackMap.tsx:33-40).
- **GT-02** — NaN longitude → `''` (no fabricated 0°-meridian track); NaN latitude keeps the track but suppresses the marker; half-lost fix suppresses the marker.
- **PERIOD-ZERO** — `orbitalPeriodMin || 95.2` removed; degenerate period emits no geometry.
- **GT-06** — distinct `shortCode` labels (four ISTRAC stations previously identical).
- **D-42** — SGP4 epoch anchored on the registered twin (`getMissionStartMs() + missionTimeSeconds*1000`), not wall clock; pinned by `OrbitGroundTrackMap.test.ts` against an explicit-epoch oracle.
- **FEAT-17/18** — ×60 viewBox latitude scale; physically bounded circular-orbit fallback latitude (`asin(sin i · sin φ)`).
- **Antimeridian split** — real ±180 wraps produce a genuine gap, not a full-width streak (threshold 50 units; measured real SSO wraps all exceed it).

## Findings (ranked, most severe first)

### F1 · P1 — SGP4 propagates ~15 months past TLE epoch with no staleness signal

All five shipped fleet TLEs carry epoch `25238.5` (2025-08-26) with `provenance: 'representative'` (`src/shared/tleRegistry.ts:80-81`, same epoch at :87, :94, :101, :108; one deliberately `real-stale` entry at :131). The default mission epoch is wall-clock now (`physicsEngine.ts:277`), and nothing checks element age: `OrbitPropagator` gates only on finiteness of `inclo`/`jdsatepoch` at load (`orbitPropagator.ts:45-47`) and of outputs (:116-121). Measured with the shipped pair (2026-12-08, satellite.js probe): `propagate()` returns finite lat/lon/alt with `rec.error = 0` at 0/30/120/468/800/1500 days past epoch — 468 days is today's distance. **Scenario:** every default run draws a confident marker + track from elements ~15 months old; along-track decorrelation is degrees-to-tens-of-degrees, but marker and polyline are both SGP4 so they agree with each other and nothing on screen contradicts. The registry's `real-stale` provenance is never consumed at runtime either. Fix shape: age check in `OrbitPropagator` (propagate date vs `jdsatepoch`) → `null` + once-per-pair warning, i.e. the existing unusable-TLE fallback, instead of a confident stale sky.

### F2 · P1 — Console map and MCC wall give opposite pass verdicts for the same frame

Engine pass state is a seeded countdown, not geometry: station[0] seeds `isInPass: true` (`groundStationSeed.ts:57-58`, durations :58/:63/:68/:73/:78) and the ticker counts down (`physicsEngine.ts:1222-1251`; the code states the tradeoff at :1267-1269 — "isInPass stays countdown-driven on purpose"). The console map paints the ring, the "IN PASS (AOS)" table cell and the active-station badge from that countdown (`OrbitGroundTrackMap.tsx:227-236`, :364-365, :329-341) while the AZ/EL printed beside them are live geometry (:335-338) — so EL can read negative under "IN PASS". The MCC wall lights stations geometrically (`isWithinFootprint`, `GroundTrackWall.tsx:212-226`) and its LUT is elevation-threshold windows (`passLut.ts:149-250`). **Scenario:** at t=0 of any run the console announces IN PASS over station 1 for up to 580 s wherever the satellite is; the MCC wall simultaneously shows that station out of view. Countdown determinism for the AAR verdict is a defensible design choice, but the console surface presents it as live geometric telemetry with no disclosure, and the two shipped surfaces contradict each other.

### F3 · P2 — Unusable-TLE warning repeats every 10 s per surface; propagator rebuilt per recompute

The warning lives in `setTle` (`orbitPropagator.ts:53-56`). The engine constructs once (`physicsEngine.ts:288-309`), but the console builder constructs a fresh `OrbitPropagator` on every memo recompute (`groundTrackPolyline.ts:56`, memo at 0.1 Hz, `OrbitGroundTrackMap.tsx:112-126`) and `mccTrack` does the same per `deriveTrackSamples` (`mccTrack.ts:48`; callers `ConsoleLayout.tsx:359-363`, `VideoWall.tsx:60-70`). A corrupt-but-present TLE therefore warns ~6/min/surface for as long as the panel is mounted, flooding the console and drowning real warnings, plus a throwaway `twoline2satrec` parse per surface per window. Fix: cache the propagator keyed by the TLE pair, or latch the warning per pair.

### F4 · P2 — Track memo keys under-specify their inputs; VideoWall seek staleness

Console deps are `[memoKey, spacecraftModel?.id, twinEpochMs]` (`OrbitGroundTrackMap.tsx:125`) but the fallback path reads `inclinationDeg`/`orbitalPeriodMin` (`groundTrackPolyline.ts:93`, :113) — latent today (no runtime writers; both are frozen at `physicsEngine.ts:483-485`), but any future maneuver/TLE-refresh feature would show a stale track for up to 10 s. The concrete half is already live on the MCC side: `ConsoleLayout` fixed seek staleness with a `replaySig` key (`ConsoleLayout.tsx:350-363`, A02 MINOR-7), `VideoWall` did not (`VideoWall.tsx:59-70` keys only on the 10 s bucket + model id), so a sub-10 s seek or a pause→live flip at unchanged mission time leaves the wall track stamped from the pre-seek frame (`mccTrack.ts:51`) until the bucket rolls.

### F5 · P2 — Twin-ref singleton cleanup can clobber a newer registration (latent)

Cleanup nulls the singleton whenever this closure registered, without checking it still holds this instance's object (`OrbitGroundTrackMap.tsx:101-104`). With overlapping mounts, an earlier instance's cleanup would null a later instance's registration, silently reverting that mount to the `Date.now()` epoch fallback (`groundTrackPolyline.ts:63-65`) — the D-42 slide class. Not reachable today (single mount site, `WorkspaceGrid.tsx:269`; 2D↔3D toggles unmount first), but the identity guard is one comparison and should land before a second mount site exists.

### F6 · P2 — No stale-frame face: a frozen snapshot paints as live forever

The marker renders whenever coordinates are finite (`OrbitGroundTrackMap.tsx:51-52`, :268-286); the header shows altitude/velocity/inclination but no frame age (:135-148); the aria-label asserts a live position (:72). If the transport stalls, the last fix keeps painting indefinitely on both surfaces (the wall's `nowMs` is the same frozen `state.timestamp`, `ConsoleLayout.tsx:397-402`). GT-02 covers NaN coordinates; frozen-but-finite coordinates — a dead worker, a dropped relay — are indistinguishable from live telemetry.

### F7 · P2 — Console-map a11y: one collapsed `role="img"`, no live position path

The SVG is a single `role="img"` whose label changes every render (`OrbitGroundTrackMap.tsx:59-72`, :154-155): all children (track, stations) leave the accessibility tree, and with no `aria-live` a screen-reader operator receives no position updates at all (`role="status"` exists only for the empty-stations message, :348). The pass grid below is divs with no list/table semantics (:355-372). The MCC wall already demonstrates the better in-repo pattern — `role="group"` with per-station named markers (`GroundTrackWall.tsx:264-268`, :411-412) — and a throttled live summary would close the position gap.

### F8 · P2 — Antimeridian/polar residuals beyond the closed streak fix (cosmetic)

`splitPolylineAtAntimeridian` drops runs of fewer than two points (`groundTrackPolyline.ts:200`, pinned at `groundTrackProjection.test.ts:309`): a genuine crossing whose one side holds a single sample — window-edge wraps at ±45 min — loses that 2-minute island entirely. Measured polar behaviour at the shipped 2-min step: max wrapped Δlon 54.5° (15.1 x-units, below the 50-unit split threshold), so polar splits are rare and the residual is a ≤2-minute gap at the window edge. Data-faithful (a gap, never a streak — the closed class holds); the MCC splitter keeps single-vertex segments that render nothing (`groundWallMath.ts:150-193`). Cosmetic only.

### F9 · P2 — Test gaps over the findings above

- No test propagates the shipped fleet TLEs at a `Date.now()`-anchored default mission epoch — F1 is unpinned (`OrbitGroundTrackMap.test.ts:82-90` anchors only near the TLE epoch).
- Once-per-`setTle` warning is pinned (`orbitPropagator.test.ts:59`) but no test counts warnings across memo recomputes — F3 unpinned.
- No overlapping-mount cleanup test (F5); no VideoWall sub-bucket seek test (F4 — ConsoleLayout's seek is covered, VideoWall's is not).
- No frozen-frame test (F6) — there is currently no stale face to pin.
- Gate evidence this wave (re-run, read-only): the nine targeted suites (`groundTrackProjection`, `OrbitGroundTrackMap.test.ts/.tsx`, `orbitPropagator`, `fallbackOrbitModel`, `utils/groundTrack`, `mccTrack`, `passLut`, `GroundTrackWall`) — **9 files, 110/110 passed** with `--pool=threads --maxWorkers=1`; the 384-test aggregate above stands.

## Top 5

1. **F1 (P1)** — Age-gate SGP4 in `OrbitPropagator`: propagate dates far past `jdsatepoch` must return the documented "unusable" `null` (with the existing once-per-pair warning) instead of a confident, decorrelated sky. This is the primary finding.
2. **F2 (P1)** — Reconcile the two pass truths: either disclose the console countdown on the console surface ("scheduled pass" vs measured elevation), or drive both surfaces from geometry. The seeded `isInPass: true` at t=0 (`groundStationSeed.ts:57`) is the sharpest instance.
3. **F3 (P2)** — Cache the propagator per TLE pair (or latch the warning) so a corrupt element set warns once per surface, not every 10 s forever.
4. **F6 (P2)** — Give both maps a stale-frame face: frame-age readout and an explicit STALE state when the snapshot stream stops, matching the honesty standard GT-02 set for NaN.
5. **F7 + F4 (P2)** — Bring the console map to the wall's a11y standard (`role="group"` + named markers + throttled live summary), and port ConsoleLayout's `replaySig` memo key to VideoWall.

## Deliberately left out

- **Retrograde fallback-drift** — hypothesised, then **measured away**: the fallback longitude rate `360/(P·60) − 360/86400` is the standard circular-orbit mean ground-track drift; error vs `θ̇·cos i − earth` is 0.07°/min at i=97.4°, 0.01°/min at i=28.5°. Not a defect. The suspicion is recorded here so a future reader does not re-raise it.
- **`gy: 30` non-finite-station fallback** (OrbitGroundTrackMap.tsx:219) — ground-station coordinates are static seed data from `data/groundStations.ts` (all finite); the runtime copy path (physicsEngine.ts:1848) only deep-copies. Dead code, not a reachable defect.
- **Live-feed lat/lon overwrite** — physicsEngine.ts:386 only overwrites when `!orbitPropagator`; all shipped fleet models carry TLEs, so the ISS-proxy path is inert for them. It only affects a twin with no TLE, which falls to the analytic model anyway.
- **Full-repo suite, coverage, lint, the C++ twin, Unity** — out of scope for this wave.
- **The 3D orbital view** (`Satellite3DViewerR3F`, `OrbitalMotionRig`) — covered by the concurrent 3D-twin audit group, not this doc.