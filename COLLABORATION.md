# OrbitDeck — Collaboration Split (2026-10-14 — now single-station)

Originally two people: **Station A** (the box with the Sony Spatial Reality
Display connected) and **Station B** (the friend, had the GitHub clone).
**Station B stopped working as of 2026-10-14 — Station A now owns every
remaining lane.** The lane descriptions below are kept unchanged as the
reference for what each lane was and how it is verified; the current state of
each lane is in the Status section right after this. The Unity SRD viewer
(`unity-srd-viewer/`) is committed at `1b3d855c` with later scene work
through `584ddf9f`; the working tree additionally holds an UNCOMMITTED
WIP overlay (107 untracked files under `unity-srd-viewer/`, verified
2026-11-04 via `git status --porcelain -- unity-srd-viewer/`; zero tracked
files modified). It is not DONE until that WIP is committed — do not claim
it as committed.

**Architecture (locked):** the Unity viewer is a *display client only*. The web
console remains the single source of truth (physics engine, server, ML). Unity
renders the live twin streamed over socket.io `mirror_state` and imports the
**existing** `satellite.glb` — no new model, no physics port.

---

## Status (2026-10-14) — historical

> Historical record, kept for provenance. It is superseded by the
> 2026-10-17 Status section in
> [`docs/twin-srd-audit-2026-10-17.md`](docs/twin-srd-audit-2026-10-17.md),
> which is the current gate state: all gates green, with the 3 MB free-RAM
> player build (open gate G6) and the Unity CI runner decision still open.

**Done (verified):**
- **Lane B-3 (C++ twin fidelity): DONE.** All 5 roadmap items merged to master
  and verified with a real compiler (clang 22.1.5): RK4 battery-SoC, wheel
  torque ODE, J2 nodal precession, geometric eclipse entry/exit, thermal cell
  ODE. `verify_twin` runs 40/40 assertions; G6 (TS/C++ parity) stays
  red-by-design (intentional). C++ hash 8834ee2acbb4375e. Remaining open
  sub-items (small, **in progress**): make the wheel torque ODE non-vacuous
  (its numerator is currently structurally zero), `I = T/Kt` motor current,
  the full nonlinear thermal model, and an honest G6 re-baseline.
- **Lane B-4 (web space-weather staleness): DONE.** All four defects closed on
  master (engine cache TTL, server freshness pass-through, store per-feed
  stale/ageMs, HUD badge); the `*.lane4.test.ts`/`.test.tsx` files pass 22/22.

**In progress (2026-10-14, superseded):**
- **Unity gate (Lane A-1):** runtime C# compiles with 0 errors, all 5
  assemblies build; see the audit for the current EditMode/smoke results.
- **CI baseline (2026-10-14, historical):** master was red for many pushes;
  those failures are fixed — master's web+server suites are green; current
  counts are in `docs/continuous-build/health.json`.
- **Remaining C++ sub-items:** TWIN-01/02 (non-vacuous torque ODE, nonlinear
  thermal) — still open; see the audit.
- **LOD1 detailing (Lane B-2):** see the audit for the current asset state
  (STATION_B_TODO.md records the LOD1 asset at 178 KiB against the 300 KiB
  budget — verify against current code).

---

## Station B (friend, no SRD hardware) — the lanes

> **2026-10-14 update:** Station B stopped working. Everything below is now
> Station A's. Lane statuses: B-1 in progress (Unity gate), B-2 in progress
> (LOD1 detailing), B-3 done (sub-items in progress), B-4 done.

### Lane 1 — Unity compile + build gate  *(IN PROGRESS — Station A, ~1 day original estimate)*
The C# in `unity-srd-viewer/Assets/Scripts/OrbitDeck/` has **not been
compile-verified** (Station A's Unity 6000.6.5f1 install is incomplete —
missing `UnityPackageManager.exe`). You own the proof:

1. Install a **complete Unity 6** (any 6000.x; 6000.6.5f1 if you like) via
   Unity Hub.
2. Open `unity-srd-viewer/` in Hub, let it import. **Confirm 0 C# compile
   errors** (Console window). Fix any (they're in
   `OrbitDeck.SrdViewer.asmdef` + `OrbitDeck.SrdViewer.Editor.asmdef`).
3. Download the Sony plugin from the developer portal
   (https://xyn.sony.net/en/developer/spatial-reality-display/download-info →
   `srdisplay-unity-plugin_v2.6.0.unitypackage`), import it (all options), and
   open `Assets/SRDisplayUnityPlugin/Samples/0 - SRDisplaySampleHome` — the
   samples must compile too (they exercise the plugin API).
4. Run `OrbitDeck → SRD Viewer → Apply Sony SRD project settings` (our editor
   script) and check the Project Settings it reports.
5. **Build to an .exe** (`File → Build Settings`, add the scene, Intel 64-bit).
   A successful build proves the whole pipeline even without the display.
6. Commit any fixes you make. The viewer will actually run on the display at
   Station A next.

### Lane 2 — Blender / satellite model  *(IN PROGRESS — Station A; optional
detailing pass open, verify asset state against current code)*
The 3D README documents the one real model defect: **no LOD1**. The node-based
LOD1 exporter (`unity-srd-viewer` doesn't touch this — it's the web pipeline:
`src/web/scripts/export-satellite-lod1-glb.mjs`) **provably cannot** decimate
the current flat-shaded source; the fix is Blender-side (weld + decimate before
export). Also the model is "pre-detailing" era geometry (the README notes the
asset was originally 552 KB before detailing passes).

1. Install Blender 4.x (headless works: `blender --background --python
   tools/blender/build_satellite.py`).
2. LOD1 pass: take the LOD0 scene, weld degenerate edges, decimate to ~1/8
   triangles, re-export `satellite-lod1.glb`, keep **every W104 node name**
   (`tests/unit/gltfPipeline.test.ts` pins the node contract — it must stay
   green).
3. Optional detailing pass: radiators, dish trusses, boom detail — re-run
   `node src/web/scripts/optimize-satellite-glb.mjs` and stay under the
   **300 KiB CI budget** (`.github/workflows/ci.yml`).
4. Gating: `src/web` full vitest (the glTF pipeline tests), the CI asset-budget
   gate, and the W104 node contract.

### Lane 3 — C++ twin parity + fidelity  *(FIDELITY: DONE — all five items landed and pinned.
PARITY: OPEN, and it is a modelling decision, not a toolchain problem)*

`src/models/twin/` is the compiled fallback twin. The status below was measured on
this tree (2026-11-06, CMake + GCC 15.2.0 32-bit at `C:\c compiler\mingw32`), not
inherited from the note this replaces — which said "Station A has none" and listed
two things "stuck on a missing toolchain". The harness builds and runs here;
`src/models/twin/README.md` carries the exact repro commands.

1. **Re-measure the G6 parity hash — DONE, and the honest answer is that there is
   no single hash to quote.** The `24a84f74c1490bb3` named here was pre-J2 and was
   superseded by `8834ee2acbb4375e`; re-measuring again then showed the value is a
   function of the **floating-point environment**, not only of the model — a
   32-bit shared/static link difference and an x87-vs-SSE2 difference each move
   it, so the earlier "two compilers agree, therefore the build is portable"
   reading was wrong (it was 64-bit ABI agreement, which is not model agreement).
   The README's parity table now lists each measured value with its exact flags
   and withdraws the cross-toolchain claim. `parity_golden.txt` holds the
   **TypeScript** vector, so `verify_twin <golden>` exits non-zero by value
   mismatch — that is the enforced state, and CI has a drift gate that fails if
   anyone makes it green by editing the file.
2. **Fidelity roadmap — all five items landed**, each with a `verify_twin`
   assertion: J2 nodal precession, RK4 integration of the battery-SoC ODE,
   geometric eclipse, the ADCS wheel model, and the full nonlinear cell thermal
   ODE. Two notes on items this list used to claim:
   - the "ADCS torque ODE (`T = J·dω/dt + μ·ω`)" was **removed, not implemented**:
     it computed `dω/dt = (μ·ω − μ·ω)/J = 0` structurally, so an injected friction
     fault moved the wheel speed by exactly zero — a gate that could not see its
     own subject. A degrading bearing now drags reported speed below setpoint
     through the web twin's droop law, pinned by G7.
   - `I = T/Kt` motor current is **not a port target**. The authoritative web
     model derives fault current from an empirical friction map
     (`I = 0.38 + (μ − 0.011)·35`), and has no torque constant, so there is no
     law here to copy; inventing one would move the C++ away from the engine it
     is supposed to match.
3. **Still open: the G6 verdict itself.** Two divergences are pinned (the spare
   wheel's recovery semantics and the fault-injection noise band) and both are
   deliberate owner decisions about which engine is right. Closing G6 means
   reconciling the models or formally descoping in writing. Do not hand-tune a
   hash and do not point the golden at a C++ value — either makes the gate agree
   with itself, which is not parity.

Keep the TS engine the authority — this lane brings the C++ fallback up to it, not
the other way around.

### Lane 4 — Web: the space-weather staleness defect  *(DONE — all four defects closed on
master; `*.lane4.test.ts`/`.test.tsx` pass 22/22. Originally the biggest open
web bug from this session's audit)*
The reviewers confirmed, end-to-end, that a dead NOAA feed keeps the UI
believing it's live:

1. `physicsEngine.cachedLiveKp` / `cachedLiveXray` **never expire** — the
   service's `kpCacheIsFresh` TTL (10 min, `CACHED_VALUE_TTL_MS`) is checked at
   the *service* layer, but the engine caches its own copy and repaints
   `state.spaceWeather` from it every tick forever.
2. Server `/api/spaceweather` **re-stamps `fetchedAt`** on every response with
   no freshness check on `streamKp` — so the client's 5 s poll always looks
   fresh even during an upstream outage.
3. `telemetryStore._setSnapshot` **drops per-feed `stale`/`ageMs`** the server
   already computes (`liveStreams.ts` FRESH_WINDOWS_MS: F10.7 2 h, solar wind
   10 min) — the UI has no per-feed staleness signal to show.
4. The HUD badge can read "NOAA GOES-18 Live Sync" indefinitely after the feed
   dies.

Fix all four (engine TTL on the cached values, server freshness pass-through,
store per-feed staleness fields, HUD badge driven by them). Deterministic
tests with fake timers + fake feeds. Boundaries: `src/web/src/sim/`,
`src/web/src/state/`, `src/server/src/` — coordinate with Station A on the
server file (see split rules below).

---

## Station A (the display box) — the lanes (now the only station)

### Lane 1 — Repair Unity, first live render on the display  *(IN PROGRESS — runtime C#
compiles 0 errors; 4 of 5 assemblies build; GLB importer fix in progress)*
1. **Reinstall Unity 6000.6.5f1** (or any complete 6000.x) — current install is
   missing `Data/Resources/PackageManager/Server/UnityPackageManager.exe`
   ("corrupt install or antivirus action" per Unity's own error; check the AV
   quarantine first — it's the usual cause).
2. Open `unity-srd-viewer/`, confirm 0 compile errors, import the Sony plugin,
   run `OrbitDeck → SRD Viewer → Apply Sony SRD project settings`.
3. Drag `src/web/public/models/satellite/satellite.glb` into `Assets/`, assign
   its root to `SrdSatelliteRenderer.satelliteRoot`.
4. Start the OrbitDeck web console as the **host** of the target room
   (instructor or trainee seat claimed), set `SrdViewerBootstrap.serverBaseUrl`
   to this box's server URL + room.
5. Build + run the .exe on the connected display (PnP: "Generic Monitor (SR
   Display)" + "SRD Camera" ×2 — verified connected). **This is the milestone
   nobody else can do.**
6. Tune against real glass: scale (`worldUnitsPerMeter`), content-volume
   placement, crosstalk (the plugin's `SRDCrosstalkCorrection`), stereo setup
   via `SRDisplayManager`.

### Lane 2 — Web console host experience + ongoing twin work
Everything else in `src/web` + `src/server` + `src/shared` + `src/models/ml`:
the console, the twin, the ML pipeline, the scenarios. Keep it the single
source of truth — Unity never runs physics.

---

## Split rules

> **2026-10-14 update:** with Station B stopped, these rules only still bind
> Station A's own branches. The Station B lane names are listed for
> reference — that work (where still open) now lands under Station A's
> control.

1. **Lane = branch.** Station B: `lane/unity`, `lane/blender-lod1`,
   `lane/cpp-twin`, `lane/web-spaceweather` (one PR each). Station A:
   `lane/display-integration` + normal feature work.
2. **No cross-lane edits** without saying so in the PR. The one shared file is
   `src/server/src/server.ts` (Lane B-4 touches it; Station A does too) —
   rebase-before-push, small diffs, review by the other station.
3. **Gates per lane:** web lanes → `src/web` vitest + `tsc -b` + `oxlint` +
   build; server lane → `src/server` vitest + `tsc`; Blender lane → web vitest
   (glTF contract) + CI asset budget; C++ lane → `verify_twin` + G1–G5 green
   (G6 stays red-by-design); Unity lane → 0 compile errors + successful
   .exe build.
4. **Never regenerate the ONNX/ML artifacts or the GLB** from a lane that
   didn't author the source change — `sync_onnx_to_public.py --check` and the
   CI asset budget will catch drift, but author-at-source keeps it clean.
5. **The Sony plugin .unitypackage is not in git** (EULA-gated binary). Each
   station downloads it from the Sony portal (link above); if you want it
   shared out-of-band, transfer the file from Station A's
   `D:\srd-install\downloads\` directly.
