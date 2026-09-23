---
tags: [wave-52, 3d, report]
agent: A7
date: 2026-09-24
base: 52824ac
files:
  - src/web/src/components/3d/OrbitalMotionRig.tsx
  - src/web/src/components/3d/GroundStationCones.tsx
  - src/web/src/components/3d/CommandEchoLayer.tsx
  - src/web/src/components/3d/GroundStationBeams.tsx (NEW)
---

# Wave 52 — A7 Rig / Cones / Echo / Beams Report

Implements audit items 2.1(e), 2.1(f), 2.1(g) and new addition 4.2 from
"3D Folder Audit 2026-09-23.md". All four items DONE. `npx tsc -b` (src/web)
exit code: **0**. Existing suites `groundStationCones.test.ts` (14) and
`commandEchoLayer.test.ts` (6) pass unchanged (20/20).

## 2.1(e) — OrbitalMotionRig: seed theta from the live sub-satellite point

- **What:** On the LVLH→ECI edge (tracked via `prevModeRef`), the accumulator
  is re-seeded from the twin's live `latitudeDeg/longitudeDeg` before the ECI
  position math runs. Non-finite telemetry skips the seed and keeps the
  phase.
- **How:** New exported pure helper `subSatellitePointToOrbitPhaseRad`:
  `θ = atan2(sin(inc)·ŷ + cos(inc)·ẑ, x̂)` over `texUnitVector(lat, lon)` —
  the best-fit projection of the live sub-satellite direction onto the rig's
  parametrisation `û(θ) = (cosθ, sinθ·sin inc, sinθ·cos inc)`. Exact on the
  rig's Ω=0 ground track; least-squares compromise otherwise (the real RAAN
  is absorbed by the environment's per-frame Earth orientation).
- **Store access:** the rig had none; added the minimal read
  `useTwinStateRef()` from `../../state/twinStoreHooks` — the same
  zero-render hook its consumer already uses. Not architecturally invasive;
  no fallback was needed. **Trade-off recorded:** the rig now couples to the
  twin store; safe because `OrbitalMotionRig` is only mounted inside
  Satellite3DViewerR3F's twin-fed subtree.
- **Supporting change:** `worldPosRef` is now published in LVLH too (the
  pinned origin). This is required for GroundStationBeams in LVLH and is
  harmless for the existing readers — FollowCamRig is gated `frameMode ===
  'eci'` and the environment only reads it in ECI.

## 2.1(f) — GroundStationCones: renderOrder + depthTest tuning

- **What:** Disc meshes get `renderOrder={1}` (named `DISC_RENDER_ORDER`)
  and the material declares `depthTest={true}` explicitly.
- **Why:** Tier transitions rebuild the disc geometry (24↔48 segments)
  while the cloud-sphere remnant (scale 1.008, transparent, depthWrite off)
  is still present; both are distance-sorted transparent surfaces near-in
  coincidence, so the composited order flipped frame to frame. The explicit
  renderOrder (after default-order 0, before beams 3 and echo rings 10)
  makes the order deterministic. `depthTest` stays TRUE as a reviewed
  decision: the opaque globe must keep occluding far-side discs —
  `depthTest=false` would paint cones through the planet.
- Disposal effect and the frame-free contract are untouched; the LOCAL-frame
  mount comment was preserved.

## 2.1(g) — CommandEchoLayer: pooled-light prewarm

- **What:** New constant `ECHO_LIGHT_PREWARM_INTENSITY = 0.0001`; a
  `prewarmFramesRef = 2` counter makes the layer's FIRST rendered frame
  carry 0.0001 and the second restore the energy-driven intended value
  (idle 0).
- **Why:** The first time the pooled point light's intensity exceeds 0, the
  renderer compiles the lit-material variant that includes that light — if
  that first moment is a pulse, the pulse hitches (the D-35 enemy). The
  compile now happens at mount. One rendered frame at 1e-4 — visually
  identical to idle. Current visual behavior preserved otherwise; the pool
  API (`createEchoPool`) is unchanged.

## 4.2 — NEW GroundStationBeams.tsx

Separate component (GroundStationCones keeps its frame-free contract — the
one `useFrame` lives here). When the live sub-satellite point is inside a
station's horizon footprint (imported
`GroundStationCones.horizonCentralAngleRad`, no duplicate law; positions via
`GroundStationCones.latLonToSceneVec3` — the single conversion site), it
draws an additive, opacity-pulsing dashed `THREE.Line` from the station to
the satellite. Pooled 2-vertex geometry + LineDashedMaterial per station,
built in `useMemo`, disposed on unmount (cones parity), mutated imperatively
per frame. Tier 0 renders nothing (guard below unconditional hooks, same
CRASH-FIX discipline). Exported pure helper `isSubPointInStationFootprint`.

### Mount contract (for A2 wiring)

- Wrap inside the same group as `GroundStationCones`: the group at
  `EARTH_GROUP_POSITION` whose quaternion `RealisticSpaceEnvironment` syncs
  each frame (viewer's `earthSpinRef` group).
- Props:
  - `stateRef` — the viewer's `useTwinStateRef()` result (same ref the
    environment gets).
  - `satelliteWorldPosRef` — the same ref passed to
    `OrbitalMotionRig.worldPosRef` (rig now publishes every frame, LVLH =
    origin). Optional; absent → beams idle hidden.
  - `altitudeKm` — static-slice fallback (`orbitStatic.altitudeKm`), only
    used when live state lacks altitude.
  - `quality` — same `ResolvedQuality` as the cones.
- Wiring was left to A2 as per the fleet plan; the layer is safe to mount
  today (hides nothing when refs are absent).

## NOT done (and why)

1. **No new tests.** `src/web/tests/` is outside A7's file scope
   (read-only). The two new pure helpers are exported and test-surface-ready
   for a later additive suite.
2. **GroundStationBeams is not mounted** in Satellite3DViewerR3F — A2 owns
   the viewer; mount contract above. Until wired, the file compiles but
   renders nowhere.
3. **No tuning.ts edits** (A2 owns it) — beams/disc constants live in their
   own files instead.

## Verification

- `npx tsc -b` in src/web: **exit 0**.
- `npx vitest run tests/unit/commandEchoLayer.test.ts
  tests/unit/groundStationCones.test.ts`: 2 files, 20 tests, all pass.