# OrbitDeck 3D Viewer Module

## Overview

The `src/web/src/components/3d/` directory contains the real-time 3D digital
twin of the spacecraft. It is built with React 19 + Vite + Tailwind, rendered
via `@react-three/fiber` (R3F) and `three.js`, and consumes live telemetry from
the rest of the app to drive attitude, thermal shading, hotspot pins, and
component selection. Materials use physically-based rendering (PBR) fed by a
procedural texture engine; on real GPUs the scene additionally benefits from
PMREM image-based lighting (IBL) so the gold MLI foil and solar glass reflect
the Earth albedo and the sun. The only entry point is
`Satellite3DViewerR3F.tsx`, which mounts the R3F `<Canvas>`, sets up the
spacecraft mesh, the environment, the toolbar, and the telemetry hotspots.

**Single viewer (T3D-6/T3D-7).** A legacy vanilla three.js viewer
(`Satellite3DViewer.tsx`) used to ship in parallel, lazy-loaded behind a
`VITE_USE_R3F` flag in `App.tsx` / `WorkspaceGrid.tsx`. It has been deleted
along with the flag — the R3F viewer is the only viewer, and it is still
lazy-loaded so three.js stays in a separate chunk.

**Inline toolbar/HUD (T3D-8).** `CameraPresets.tsx`, `ViewerToolbar.tsx`, and
`HotspotSystem.tsx` were deleted; they had zero importers because the R3F
viewer re-implements camera presets (`setCameraPreset` + the toolbar buttons),
the frame/vectors/hotspot/FLIR/wireframe/WebXR toolbar, and the telemetry
hotspot badges inline.

## File Map

| File | Purpose |
| --- | --- |
| `Satellite3DViewerR3F.tsx` | Main R3F viewer. Orchestrates the Canvas, spacecraft geometry, GPU probe, shading modes (standard/wireframe/thermal), and the surrounding HUD. |
| `proceduralTextures.ts` | Procedural PBR texture engine: gold/silver MLI, solar cells, carbon fiber, Earth (albedo, night lights, clouds, roughness), MLI normal map, sun glare, thermal color palette, and PMREM IBL environment map. |
| `RealisticSpaceEnvironment.tsx` | Earth globe, atmospheric rim, sun, and starfield. Wires PMREM IBL into `scene.environment` when the GPU supports it. |
| `ViewerContext.tsx` | The `GpuProbe` component only. It publishes the GPU capability probe to sibling subtrees so the spacecraft and environment share one WebGL probe result; the contexts themselves live in `viewerContexts.ts` (Fast Refresh cannot hot-reload a module that mixes the two). |
| `OrbitalMotionRig.tsx` | Frame animator. In `lvlh` mode the satellite stays at the origin; in `eci` mode it sweeps a real circular orbit (altitude + inclination) around the Earth group, offset by the shared `EARTH_GROUP_POSITION` constant so the path stays concentric with the ring drawn by `RealisticSpaceEnvironment`. |
| `gpuCapabilities.ts` | One-shot WebGL probe that detects software rasterisers and exposes a `GpuCapabilities` flag set used to gate IBL and normal maps. |
| `viewerContexts.ts` | The GPU + quality React contexts and their hooks (`useGpu`, `useQuality`, `useQualityFeature`, `useXrGatedQuality`). Split out of `ViewerContext.tsx` so Fast Refresh can hot-reload that component (a module mixing components and contexts cannot). |
| `sceneSunState.ts` | The single LIVE scene-sun direction, written every frame by `RealisticSpaceEnvironment` and read by the guidance arrows, the fleet view and the cinematic flare rig. |
| `groundStationConeGeometry.ts` | The horizon law (`horizonCentralAngleRad`), the footprint radius and the folder's ONLY lat/lon → scene-vector conversion. |
| `groundStationFootprint.ts` | The no-acos horizon-footprint inclusion predicate, run once per station per frame by `GroundStationBeams`. |
| `orbitalMotionPhase.ts` | Sub-satellite-point → orbit-phase projection, used to re-seed the rig on the LVLH→ECI edge. |
| `earthFrameMath.ts` | **W59.** The Earth layer's per-frame geometry as THREE-FREE plain-number maths: NaN-safe normalization, the minimum-twist quaternion, the umbra test, and the telemetry clamps. See below. |

## Frame-loop hazard model (W59 — `earthFrameMath.ts`)

The 3D folder renders at **display refresh (~60 Hz)** — R3F's default
`frameloop="always"`, with no throttling — so anything that fails silently there
fails silently *forever*. `earthFrameMath.ts` exists because of one fact about
three.js:

> **`Vector3.normalize()` of a zero vector returns `(0, 0, 0)` — not an error, not
> NaN. `Quaternion.setFromUnitVectors(a, (0,0,0))` then returns the IDENTITY
> quaternion.**

So a degenerate direction does not crash the viewer; it silently snaps the Earth
globe back to its un-oriented texture pose, with nothing in the console. Worse, a
NaN in either direction produces an all-NaN quaternion whose `matrixWorld` poisons
the entire subtree — the Earth, the cloud shell and (through `earthSpinSyncRef`)
every ground-station cone and uplink beam disappear for the rest of the session,
because nothing recomputes that matrix from finite numbers again.

**Why the guards stay even though the propagator now gates.** `src/sim/orbitPropagator.ts`
does run a final `Number.isFinite` gate on the lat/lon/altitude/velocity quartet (W59:
it returns the `null` callers already handle instead of a poison NaN, because satellite.js
returns NaN height for a malformed TLE or a date far from the element's epoch). But the
3D layer is a *consumer of a contract*, not a co-owner of that gate: a future writer can
route a field around it, and the NaN class of failure it prevents is unrecoverable —
three.js never recomputes a poisoned `matrixWorld` from finite numbers again. So the
guards live at the 3D boundary as well. That altitude flows to `OrbitalMotionRig`'s
`orbitRadius` → the position it publishes in `worldPosRef` → the globe orientation in
`RealisticSpaceEnvironment`.

### What the guards are

| Hazard | Guard | Where |
| --- | --- | --- |
| Zero / NaN direction | `safeNormalize` returns `null` instead of a vector | every direction in the Earth frame body |
| Satellite on the Earth's centre | `earthFacingDir` returns `null` | `computeGlobeQuaternion` |
| NaN sub-solar point | `sunDirFromSubsolar` returns `null`; the sun rig is skipped entirely | Earth frame body |
| NaN altitude → NaN orbit radius | `orbitRadiusUnits` falls back to the documented 550 km default | rig + environment |
| `Math.max(FLOOR, NaN * 60)` → NaN | `safeOrbitalPeriodSec` (note: `Math.max` propagates NaN) | rig |
| One bad frame latching forever | `globeQuatValidRef` — keep the LAST GOOD orientation | Earth frame body |
| Non-finite longitude wedging the anchor | `anchorKey` returns `null` for a malformed model id; the re-arm is gated on `Number.isFinite` | Earth frame body |

`earthFrameMath.ts` is **three-free by construction** — plain numbers in, plain
numbers out (quaternions are returned as 4-tuples). Two consequences, both
deliberate:

1. It cannot pull three.js into a non-lazy module's static-import closure, which
   is what CI's **preload-set gate** requires. It has **zero imports at all**.
2. Its tests need no WebGL context, so they exercise the real arithmetic instead
   of a source contract. `earthFrameMath.test.ts` cross-checks the extracted
   quaternion / rotate / multiply primitives against the actual three.js objects
   they replaced across 200 inputs — including the antiparallel branch, where my
   first port used the wrong axis-selection test (`|x| > |y|` instead of three's
   `|x| > |z|`) and would have flipped the globe's orientation at exactly the
   moment the satellite crossed the anti-sun point.

### Frame-loop allocation contract

The same standard the `FrameClampRig` contract in
`tests/unit/satelliteViewerFrameContract.test.ts` sets for that rig is now extended
to `OrbitalMotionRig` and `RealisticSpaceEnvironment`: **no `new THREE.*` and no
`.clone()` inside a frame body**. `earthFrameLoopContract.test.ts` pins this as a
source contract, with the two documented one-time lazy
`worldPosRef.current ?? (… = new THREE.Vector3())` memoisations explicitly
enumerated so the assertion cannot pass by simply failing to find them.

Two per-frame defects that contract now catches:
- `solarDeclinationDeg(Date.now())` ran **inside** the loop — two `Date`
  allocations per frame, against the file's own "zero per-frame allocation"
  comment. It also read the **wall clock** while the scene runs at 60–900×, so
  the rendered terminator drifted at 1× and could not be unit-tested
  deterministically. Now computed once into `solarDeclDegRef`.
- The horizon law's own documented clamp ("`h <= 0` degrades to `psi = 0`") did not
  cover NaN, because `Math.max(0, NaN)` is `NaN`. A NaN altitude reached
  `CircleGeometry(radius)` and made the footprint disc's buffer degenerate.

## PBR Textures

`proceduralTextures.ts` ships a module-scoped `textureCache: Map<string, THREE.CanvasTexture>`
so every generator runs at most once per session — subsequent calls return
the cached `CanvasTexture`. The generators and their cache keys are:

| Generator | Cache key |
| --- | --- |
| `getGoldMLITexture` | `gold_mli_diffuse_v4_aniso` |
| `getSilverMLITexture` | `silver_mli_diffuse_v3` |
| `getSolarCellTexture` | `solar_cell_texture_v3` |
| `getCarbonFiberTexture` | `carbon_fiber_texture_v3` |
| `getCarbonFiberTwillTexture(w, h)` | `carbon_fiber_twill_<w>x<h>` |
| `getAntireflectiveSolarGlassNormalMap` | `solar_arc_normal_v1` |
| `getRoughnessMapSatellite` | `satellite_roughness_v1` |
| `getEarthRoughnessMap` | `earth_rough_v1` |
| `getEarthSpecularRoughness` | `earth_spec_rough_v1` |
| `getEarthTexture` | `earth_texture_hd_v4_continents14` |
| `getEarthNightLights` | `earth_night_v2_metros` |
| `getEarthClouds` | `earth_clouds_v1` |
| `getMLINormalMap` | `mli_normal_v4` |
| `getSpaceEnvironmentMap(renderer)` | per-renderer `envCache` WeakMap (PMREM RTs are context-bound) |
| `getSunGlareTexture` | `sun_glare_lens_v2` |
| `getKaptonBrushedAnisotropic(w, h)` | keyed by dimensions |
| `getSolarCellAntiReflective(w, h)` | keyed by dimensions |
| `getThermalColor(tempC)` / `getThermalColorFromString(...)` | pure helpers (no cache) |

The IBL environment map uses its own `envCache` because it is a
`THREE.WebGLRenderTarget` texture, not a `CanvasTexture` — and because such
a texture is bound to the WebGL context that created it, the cache is keyed
by the renderer (WeakMap), not by a string.

## GPU Capability Gating

Software rasterisers (SwiftShader, llvmpipe, Microsoft Basic Render, Mesa
softpipe/offscreen, virgl) ship shader programs that fail to validate for
PMREM IBL and tangent-space normal maps, which take the WebGL context down
with `CONTEXT_LOST_WEBGL`. `gpuCapabilities.ts` probes the renderer string
once via `WEBGL_debug_renderer_info`, caches the result, and exposes:

```ts
interface GpuCapabilities {
  renderer: string;
  vendor: string;
  isSoftware: boolean;
  supportsIbl: boolean;        // !isSoftware
  supportsNormalMaps: boolean; // !isSoftware
  maxTextureSize: number;      // from gl.MAX_TEXTURE_SIZE
}
```

When `isSoftware` is true:

- `RealisticSpaceEnvironment` skips `getSpaceEnvironmentMap(gl)` and leaves
  `scene.environment` unset (no IBL contribution to PBR reflections).
- The MLI normal map is dropped from the spacecraft material.
- A `console.warn` is emitted so the degradation is visible in dev tools.

Materials fall back to `MeshStandardMaterial` with the procedural diffuse
texture so the viewer stays alive on JSDOM, headless Chromium, and CI.

## Adding a Camera Preset

Camera presets live inline in `Satellite3DViewerR3F.tsx` (the standalone
`CameraPresets.tsx` / `ViewerToolbar.tsx` modules were deleted in T3D-8 —
the viewer re-implements them in ~60 lines). Two places to touch:

```tsx
// 1. Extend the literal union in Satellite3DViewerR3F.tsx
type CameraPreset = 'default' | 'nadir' | 'solar' | 'adcs' | 'payload';

// 2. Add a framing branch in setCameraPreset + a toolbar button that calls it
const setCameraPreset = (preset: CameraPreset) => {
  if (!controlsRef.current) return;
  const cam = controlsRef.current.object;
  if (preset === 'payload') cam.position.set(1.6, -0.8, 2.2);
  // ...existing branches...
  controlsRef.current.target.set(0, 0, 0);
  controlsRef.current.update();
  setActivePreset(preset);
};
```

## Limitations

- **Software rasteriser (JSDOM, headless Chromium, CI).** IBL and tangent-space
  normal maps are disabled; materials degrade to plain `MeshStandardMaterial`.
- **Procedural texture fidelity.** All textures are Canvas2D-generated at
  512x512 or 1024x1024. They are recognisable but not photoreal — MLI creases,
  carbon-fibre weave, and Earth continents are stylised.
- **Starfield.** Background stars come from `@react-three/drei`'s `Stars`
  component (procedural point sprites), not a real cubemap.
- **Earth night lights and aurora.** Tinted from NOAA Kp via 5-second polling,
  so visible changes are bounded by that poll interval.
- **ECI orbit visualisation.** Earth radius is compressed to fit a 36-unit
  scene globe; a 520 km LEO reads as ~39 units, GEO as ~239. The orbit is
  circular and inclination-only (no eccentricity, no RAAN/argument-of-perigee).
  Since T3D-2 the satellite path and the drawn ring are concentric about the
  Earth group and share the same inclination tilt.
## Authoring a Blender satellite (W104 glTF pipeline)

The viewer auto-detects a Blender-authored hero model at
`src/web/public/models/satellite/satellite.glb` (HEAD-check once per session; a `SatelliteModelGLTF`
fallback to the procedural `SatelliteModel` covers every other case). A reference build
script lives at `tools/blender/build_satellite.py` — run it headlessly with:

```
blender --background --python tools/blender/build_satellite.py
```

### Post-export optimization (PERF-03)

Raw Blender exports are NOT committed directly — the raw 1.24 MB export breaches the
800 KB CI asset-budget gate (`.github/workflows/ci.yml`). After exporting, compress
with the quantization pipeline (preserves every node name, so the W104 contract tests
keep passing):

```
cd src/web && node scripts/optimize-satellite-glb.mjs
```

This quantizes positions/normals (14/10-bit) and dedups geometry via
`@gltf-transform`; the shipped `satellite.glb` is 283 KB (down from 1.24 MB raw,
originally 552 KB pre-detailing) and `tests/unit/gltfPipeline.test.ts` verifies the
RW node contract against the optimized binary.

### Recipe

1. Model in Blender at real-world scale (meters); bus roughly 1.4 × 1.3 × 1.8 m, deployed
   solar wings along ±X, nadir face toward −Z (the export converts Blender Z-up → glTF Y-up,
   and the web component rotates +90° about X so the model's nadir lands on −Z like the
   procedural model).
2. **Name nodes per the subsystem contract** — the web fault shaders and highlight wiring
   match on node names:
   - Chassis & Thermal: `BUS`, `BUS_RAIL_*`, `RADIATOR`, `RADIATOR_TRIM`, `RADIATOR_LOUVER_*`
   - Solar array roots & panels: `SOLAR_ARRAY_PORT`, `SOLAR_ARRAY_STARBOARD`, `PANEL_PORT_1..3`, `PANEL_STARBOARD_1..3`, `PANEL_*_BACK_*`, `PANEL_*_HINGE_*`
   - Reaction wheels: `RW_1`…`RW_4` (rotors with dynamic RPM spin, `RW_2` thermal fault shader, `RW_4` active spare), `RW_1_HOUSING`…`RW_4_HOUSING`, `RW_TRUSS_*`
   - Attitude & Sensors: `ST_1`, `ST_2`, `ST_1_LENS`, `ST_2_LENS` (star trackers), `GPS_1`, `GPS_2`, `ANTENNA_OMNI_1/2`, `LED_BEACON` (status LED)
   - Payloads: `PAYLOAD_CAMERA`, `PAYLOAD_BAFFLE`, `PAYLOAD_LENS`, `PAYLOAD_SPIDER_*` (optical telescope)
   - Comms & Propulsion: `DISH`, `DISH_FEED_STRUT`, `DISH_FEED_HORN`, `DISH_GIMBAL`, `DISH_TRIPOD_*`, `THRUSTER_1..4`, `BOOM_MAG`, `TORQUER_X/Y/Z`
3. Materials: plain Principled BSDF with meaningful **material names** (`MLI_GOLD`,
   `MLI_SILVER`, `SOLAR_CELL`, `DARK_CARBON`, `WHITE_PAINT`, `LENS_GLASS`, `DISH_MESH`,
   `THRUSTER_NOZZLE`, `BOOM_ROD`, `LED_BEACON_MAT`, `BOOM_ROD_COPPER`). Blender's procedural node textures do
   NOT survive glTF export — the web texture engine re-skins these materials by name at
   load time (gold/silver MLI, solar cells, carbon fibre), so keep them un-baked.
4. Export: glTF 2.0 (.glb), +Y up, **Apply Transforms** on, textures ≤ 4k PNG (or none —
   preferred, per above).
5. Drop the file at `src/web/public/models/satellite/satellite.glb` and reload — no code
   changes needed. Delete it to return to the procedural baseline.

### Capabilities & Telemetry Integration

- The GLB path wires real-time spacecraft attitude kinematics, reaction wheel flywheel spin (RPM),
  RW-2 bearing-fault thermal tint, RW-4 active spare indicator, sun-tracking solar wings rotation,
  photovoltaic power emissive ramp with X-flare boost, star-tracker lock loss alerts, and carrier-lock beacon blink.
- Keep the GLB under ~5 MB — it is served eagerly once detected.

### Memory & VRAM (tier 2) — documented pinning

The procedural `textureCache` (`proceduralTextures.ts`) is a module-level
`Map<string, THREE.CanvasTexture>` that is **never evicted by design**
(Wave 52 audit item 1.7): cache keys are versioned, and re-generation would
re-block the main thread that D-33 removed. At tier 2 the pinned set is
~35–45 MB GPU (MLI/normal/Kapton/glare/flare ≈ 8 MB each at 1024² RGBA, Earth
albedo/night/clouds, roughness) plus a transient ~12 MB photo-Earth window
(reclaimable, D-33) and ~2–4 MB PMREM. Total scene VRAM stays well under
100 MB on a 16 GB machine — comfortable; do not add eviction without
re-running the D-33 regression rationale.
