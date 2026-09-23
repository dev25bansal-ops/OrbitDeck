---
tags: [wave-52, 3d, report]
---

# Wave 52 — A8 GLTF Report (2026-09-24)

Agent A8, "3D Folder Audit 2026-09-23" implementation. Base HEAD 52824ac, not committed.
Files owned: `SatelliteModelGLTF.tsx`, an optimize script under `scripts/`, additive cases in `gltfPipeline.test.ts`.

## Item 2.1(c) — dedupe GLB material clones — SHIPPED

**What/why:** `prepared` cloned materials per mesh; the ~45 meshes sharing `BOOM_ROD`, ~22 sharing `DARK_CARBON`, 7 sharing `THERMAL_BLACK_ANODIZE`, etc. each got a private clone + private texture binding. Cloning is now per SOURCE material via a `Map<THREE.Material, THREE.Material>` inside the traverse: all static meshes sharing a glTF material share one prepared clone (one uniform block, one texture bind).

**Fault-shader safety (verified against the shipped GLB, not assumed):**
- `BUS` → MLI_GOLD (shared with 1 mesh), `RADIATOR` → WHITE_PAINT (shared with 3), `RW_1..RW_4` → MLI_SILVER (shared with 4), `ST_1_LENS`/`ST_2_LENS` → LENS_GLASS (shared), `LED_BEACON` → LED_BEACON_MAT (shared), and `RW_2`/`RW_3` even reference the SAME mesh (`Cylinder.115`). Per-source dedupe alone would have bled fault shaders across meshes and merged RW-2/RW-3 state.
- Fix: new exported predicate `hasPerMeshMaterialState(name)` (`BUS`, `RADIATOR`, `RW_1`..`RW_4`, `ST_1/2(_LENS)`, `PANEL_(PORT|STARBOARD)_1..3`, `/LED_BEACON/`) bypasses the shared cache — those nodes keep private clones, so RW-2 emissive overrides, thermal tints, tracker blink, beacon and the panel power ramp still bind per mesh exactly as before. Static clones only.
- The traversal body was extracted to exported `prepareGltfScene(scene)` (reused by the LOD1 layer; unit-testable); disposal extracted to `disposePreparedMaterials` (same Set-based semantics as the old cleanup effect). No behavior change elsewhere.

## Item 4.3 — eclipse-driven solar-panel shading — SHIPPED

**What/why:** panels glowed at full ramp while the scene sun was occluded by the Earth. The umbra truth already reaches this component — `stateRef.current.inEclipse` (`types/satellite.ts:149`, written every tick by `physicsEngine.ts:752-764`), the same eclipse physics the geometric umbra at `RealisticSpaceEnvironment.tsx:515-519` agrees with. **No sender-side wiring was needed and none of RealisticSpaceEnvironment.tsx was edited** (out of my file list anyway).

- New pure + exported `computeWingPower(watts, inEclipse, xrayBoost)` — sunlit branch is bit-identical to the pre-Wave-52 ramp; umbra branch returns intensity 0, black emissive, albedo `COLOR_ECLIPSE_PANEL_ALBEDO = 0x8fa8c9` (cool earthshine blue). Umbra also beats the X-ray flare boost (no sun → no glow — behavioral decision, documented).
- `applyWingPower` (the frame hot loop) consumes it and additionally writes `m.color` (white when sunlit — the panels' resting prep state — blue in umbra).

## Item 3.3 (ADVANCED) — two-level glTF LOD chain — SWAP LOGIC SHIPPED, ASSET EXPORT DEFERRED (STOP condition met)

**Why the stop:** the LOD1 export is not reproducible in this environment. Evidence, all measured:

1. The shipped `satellite.glb` is **8,266 triangles** (the audit's ~60 K figure is drift) across 110 meshes — and every mesh is Blender flat-shade fragments: the Sphere mesh alone has **80 connected components for 140 triangles** (300 vertices, 72 unique positions).
2. `MeshoptSimplifier` (meshoptimizer v1.1.1 WASM) **cannot reduce isolated triangle islands** — controlled experiment on this machine: 40 isolated tris → 40 unchanged; a connected 50-tris grid → 11. Simplifying the actual asset: 8,266 → 8,266 at error budgets 0.001/0.02/0.2/1.0.
3. `weld()` from gltf-transform v4.5.0 does not reconnect them (300 → 300 vertices): its `overwrite:false` branch skips indexed primitives entirely, and its full-vertex-stream hash never matches across UV/normal seams.
4. There is **no Blender source in the repo** (no `*.blend`) and **no Blender binary** on PATH — a lower-subdivision re-export is impossible.
5. Real pipeline drift found and fixed: `scripts/optimize-satellite-glb.mjs`'s write path registered `EXTMeshoptCompression` (gltf-transform applies it on write), producing a GLB the viewer cannot parse — the app wires **no meshopt decoder** into GLTFLoader anywhere in `src/` and the shipped LOD0 is itself plain (no `extensionsUsed`). The script now writes via a plain writer; re-run end-to-end to a scratch file produced 287,188 bytes, `extensionsUsed: (none)`, 436/436 nodes, contract names intact.

**What IS shipped for 3.3:**
- `GltfSatellite` distance-based swap, tolerant of a missing LOD1: `GLTF_LOD_SWAP_DISTANCE = 25` (LVLH cap 14 ↔ ECI pullback ~96), HEAD probe of `/models/satellite/satellite-lod1.glb`, LOD0 wrapped in a visibility-toggled group that hides only when the LOD1 asset both exists and is at/over the swap distance; `GltfLod1Layer` (own boundary + inner Suspense, `prepareGltfScene` reuse, own disposal, distance-gated visibility). With no LOD1 file the probe fails and **runtime behavior is byte-for-byte today's LOD0-only** — dormant machinery, zero risk.
- `scripts/export-satellite-lod1-glb.mjs` (new): weld → simplify(ratio 0.25, error 0.02) → dedup → prune(keepLeaves) → coarser quantize (13/9/11), plain-GLB write, plus two hard validity gates (triangle count must drop >50%; contract nodes must survive). Against the shipped asset it **aborts with exit 1** and writes nothing rather than ship a fake re-quantized LOD0.
- Fix to the existing optimize script (drift above, item 5).

**Tests shipped (additive to `tests/unit/gltfPipeline.test.ts`, 20 total incl. 9 new):** dedupe contract (3: shared clone identity, per-mesh-state privacy incl. the RW-2/RW-3 shared-mesh case, the `hasPerMeshMaterialState` set), eclipse contract (3: sunlit ramp parity, umbra kill + blue shift, umbra-beats-X-flare), LOD contract (3: threshold design window, no-EXT_meshopt decoder-less contract on both assets, skip-if-missing LOD1 full node contract + `triangles(LOD1) < triangles(LOD0)`). **No existing assertion was touched or weakened** — verified by diff (the W104/D-30/binary blocks are unchanged).

## Verification (real exit codes)

| Command (run in `src/web`) | Result |
|---|---|
| `node scripts/export-satellite-lod1-glb.mjs` | exit 1 — aborted by validity gate, no file written (intended) |
| `node scripts/optimize-satellite-glb.mjs public/models/satellite/satellite.glb ./satellite-test-opt.glb` | exit 0 — plain GLB, 287,188 B, `extensionsUsed: (none)`, 436 nodes (scratch file deleted) |
| `npx tsc -b` | exit 0 |
| `npx vitest run tests/unit/gltfPipeline.test.ts --no-file-parallelism` | exit 0 — 20/20 passed |
| `npx vitest run tests/unit` (full unit suite) | exit 0 — 68 files, 911 passed / 1 skipped |
| `npx oxlint` on the three touched files | exit 0 — 0 errors, 13 pre-existing-class warnings (`react(only-export-components)`; the file already exported contract helpers) |

## NOT done / deferred

- **LOD1 asset file** — deferred per the task's STOP clause. Sender-side path to unblock: locate the Blender source, decimate to ~2 K triangles, re-export preserving node names; or write a position-only weld (accepting attribute seams) before `simplify`. The export script's gates then pass, `GltfLod1Layer` activates automatically, and the LOD1 tests stop skipping.
- Did not re-run the optimize script in-place on the shipped `satellite.glb` (would overwrite the 283 KB hero asset; only a scratch-path run was verified).
- `RealisticSpaceEnvironment.tsx` untouched (out of my file list; the umbra signal genuinely reaches GLTF via `stateRef.current.inEclipse`).
- No npm installs; `meshoptimizer`, `@gltf-transform/*` came from existing devDependencies.

## Files touched (all under my ownership)

- `src/web/src/components/3d/SatelliteModelGLTF.tsx` (dedupe, eclipse, LOD swap, extraction)
- `src/web/scripts/optimize-satellite-glb.mjs` (write-path drift fix)
- `src/web/scripts/export-satellite-lod1-glb.mjs` (NEW, gated LOD1 pipeline)
- `src/web/tests/unit/gltfPipeline.test.ts` (additive cover above)