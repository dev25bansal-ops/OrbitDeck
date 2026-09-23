---
tags: [wave-52, 3d, report]
agent: A9
implemented: 2026-09-24
head: 52824ac
scope: src/web/src/components/3d/SatelliteModel.tsx (edited) + src/web/src/components/3d/ConstellationFleetView.tsx (new)
---

# Wave 52 — A9 Model Report (3D folder, items 2.1(d) and 4.1)

## Item 2.1(d) — SatelliteModel.tsx shared module-level geometries — DONE

**What:** Replaced the four per-instance rotor-hub disc `<cylinderGeometry args={[0.13, 0.13, 0.005, 16]}>` rebuilds (old :603-606, :621-623, :637-639, :654-656) with one module-level `RW_HUB_DISC_GEOMETRY` (same args), attached via the mesh `geometry` prop. Replaced the six per-edge tetra frame cylinders (old :671-683, `[0.012, 0.012, edge.len, 8]`) with one module-level `TETRA_FRAME_EDGE_GEOMETRY` — a unit-height (1.0) cylinder of the same radius/segments — with per-edge length applied as `scale={[1, edge.len, 1]}`.

**Why:** Follows the folder's own shared-disc precedent (GroundStationCones.tsx:166-170) exactly as the audit prescribes; kills 10 geometry allocations per remount and 10 per-unmount disposals.

**Output identical:** hub discs are the same geometry args, so bit-identical. For the tetra edges, scaling a unit-height cylinder by `len` along its axis lands vertices at exactly ±len/2 — identical to authoring the cylinder at that height; radius/normals/caps unchanged by the [1, len, 1] scale (normal matrix handles it). No material, position, quaternion, key, or group change.

**Disposal safe:** module-level singletons are passed by reference (`geometry={…}`), so R3F treats them as externally-owned and never auto-disposes them (it only disposes `<primitive>` children it built). They are never disposed per-instance and live for the module's life, same ownership argument as the file's existing `BUS_NORMAL_SCALE` constants; the edit comment documents this.

## Item 4.1 — NEW `src/web/src/components/3d/ConstellationFleetView.tsx` — DONE

**What:** ECI-only fleet constellation overlay. Reuses `OrbitalMotionRig` once per fleet member; per-member inclination/altitude/period come verbatim from `SPACECRAFT_MODELS` (read-only). Each member is a lightweight procedural proxy (gold bus + top radiator + two solar wings; no reaction wheels, no fault shaders, no useFrame of its own — the rigs own all motion). ~4×6 draw calls: 6 meshes per member all drawn from ONE module-level shared geometry set (4 geometries) and ONE shared static material set (4 MeshStandardMaterials — lit materials, so they are illuminated by the same sun directional light the environment positions from `sceneSunState.dir` every frame (RealisticSpaceEnvironment.tsx:505-509); no proxy re-derives the sun vector).

**Phase offsets:** the registry carries no phase column (TLE mean anomalies sit within ~10° and would stack the fleet), so phases are DERIVED deterministically from the registry index — member i at i·2π/n (no Math.random; replay-safe). Because the rig's phase accumulator always starts at 0 and the rig file is owned by another agent (uneditable), each member is wrapped: outer group anchored at `EARTH_GROUP_POSITION` rotated about the orbit plane normal n = (0, −cos i, sin i), inner group at −EGP. World position = EGP + R_n(φ)·pos(θ) = the exact phase-shifted point. Attitude picks up the same R_n(φ) premultiplication — a pure yaw-class offset on a ~1.5-unit proxy at fleet distance, documented as imperceptible (identical construction is in the file header).

**Cheap mount/unmount:** nothing shared is ever disposed (module-level singletons stay warm), no state subscriptions, hooks unconditional, tier-0 renders null after hooks (GroundStationCones CRASH FIX discipline). Lazy-mountable: default + named export; only imports modules already resident in the viewer bundle.

## MOUNT CONTRACT (for A2)

Mount inside the R3F canvas, as a sibling of the twin's `OrbitalMotionRig` (same level as `GroundStationCones`), OUTSIDE the Earth-spin group. Props:

```ts
<ConstellationFleetView
  frameMode={frameMode}        // required in practice: ECI-only; 'lvlh' renders null
  quality={quality}            // viewer's ResolvedQuality; tier 0 skips layer, tier 1 forces lean
  timeCompression={timeCompression} // match the twin's rig so the fleet sweeps in sync
  count={4}                    // optional, default 4 = registry entries 0..3 (the 4 fleet models)
  lean={false}                 // optional boolean: drops the 2 cell-face planes (4 draws/member)
/>
```

Exported: `ConstellationFleetView` (named + default), `ConstellationFleetViewProps`, `FLEET_VIEW_DEFAULT_COUNT = 4`.

## Gates

- `npx tsc -b` in src/web — **exit 2, but zero diagnostics in A9 files.** The single error is `proceduralTextures.ts(24,24): TS2459 … isOffThreadCanvasAvailable … not exported` in another agent's in-flight split (`proceduralTextures.earth.ts`, currently minus 852 lines in the working tree). My last run before that foreign edit landed was **exit 0**; this was re-verified (`grep` over the full tsc log shows no A9 file). Real exit code recorded: 2 (foreign block).
- `vitest run` on `3dScene`, `spacecraftModels`, `tuning`, `groundStationCones` — **66/66 passed, exit 0.** No test file was edited; no new tests added (none required by the catalog for these two items).

## Not done / why

- The 5th registry entry (`isro-ims1-01`) is excluded at the default `count` (renders with `count={5}`) — the audit says "the 4 fleet models"; the default matches the 4 distinct models the 2D fleet overview attaches consoles to.
- No wiring into `Satellite3DViewerR3F.tsx` (A2's task); mount contract above.
- Tetra-edge per-edge scale approach (rather than per-edge authored geometries) is a deliberate trade: one shared geometry at the cost of a per-mesh scale — documented bit-identical.