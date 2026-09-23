---
tags: [audit, codebase-map, 3d]
audited: 2026-09-23
head: 52824ac
scope: src/web/src/components/3d/ (18 files) + public/models/satellite/satellite.glb (289,656 B) + public/textures/earth/ (5 files, ~2.6 MB)
---

# 3D Folder Audit — 2026-09-23

Read-only audit of `src/web/src/components/3d/` at HEAD `52824ac` (Wave 50). Every claim verified against current file contents with file:line references. Wave 50's change to this folder is the `COLOR_DEEP_SPACE_BG` clear-colour effect: `RealisticSpaceEnvironment.tsx:398-407` + `tuning.ts:172-176` — verified present, correct (saves prev colour, restores on unmount, keyed on `[bgGl]`), and leak-free.

Prior-catalog cross-checks re-verified at HEAD: D-32 (sun arrow, `GuidanceVectors.tsx:78-105` + `GuidanceVectorsSun.test.ts`), D-33 (PMREM/Cache/grade, `proceduralTextures.ts:1410,1550-1568`, `RealisticSpaceEnvironment.tsx:278-364`), D-34 (perf opt-in, `FrameBudgetOverlay.tsx:67-69,116-127`), D-55 perf half (degraded-regime skip, `perf.spec.ts:96-137`). All closed-state claims are accurate.

---

## 1. ISSUES & REQUIRED FIXES

### 1.1 Dead-worker state poisons all subsequent off-thread texture work — **HIGH / P2 / S**
- **Where:** `proceduralTexturesWorker.ts:78-108` (`ensureWorker`) + `:99-105` (error handler).
- **Repro:** Worker fails to load (bad module URL, sandboxed CSP, transient network on a lazy chunk). The `error` listener rejects all in-flight requests and clears `pending` — but `workerInstance` (line 106) is **never nulled**. Every later call to `ensureWorker()` returns the same dead worker; `postMessage` on a failed worker is a silent no-op, so promises never settle and the sync fallback in `proceduralTextures.ts:1128-1134` (`.catch` → `applyEarthGradeSync`) never fires — the Earth texture stays **ungraded** for the tab's life.
- **Expected:** a failed worker is replaced (or nulled) so the next request either retries or rejects fast into the sync fallback.
- **Fix:** in the `error` handler set `workerInstance = null` before rejecting; optionally add a reply timeout (e.g. 5 s) that rejects into the same fallback. Effort: ~10 lines + one test in `proceduralTexturesWorker.test.ts`. Dependencies: none.

### 1.2 Worker protocol has no timeout — a hung worker hangs the texture pipeline forever — **MEDIUM / P2 / S**
- **Where:** `proceduralTexturesWorker.ts:110-150` (`requestBitmap`, `requestEarthAlbedoGrade`), consumer `proceduralTextures.ts:1120-1134`.
- The id-mapped pending protocol (`proceduralTextures.worker.ts:182-224`) handles unknown types (`:204-206`) and thrown errors (`:207-213`) correctly, but a worker that simply stops replying (OffscreenCanvas 2D hang, GC pressure in worker) leaves promises pending indefinitely. `getEarthTexture` returns the *ungraded* cached texture immediately (`proceduralTextures.ts:1099-1103`) and the grade upgrade never arrives. Same for Kapton (`proceduralTextures.ts:1897-1903`). Combine with the 1.1 fix: one shared timeout helper.

### 1.3 `getKaptonBrushedAnisotropic` cache ignores its `width`/`height` arguments — **LOW / P3 / S**
- **Where:** `proceduralTextures.ts:1853-1904` — cache key is the constant `'kapton-brushed-anisotropic'` (`:1854`) regardless of `width`/`height`. A later caller with `(2048, 2048)` receives the 1024² texture; only a `console.warn` in `wrapBitmap` (`proceduralTexturesWorker.ts:203-207`) notices. Contrast `getCarbonFiberTwillTexture` which parameterises its key (`proceduralTextures.ts:320`). Every current call site uses the defaults, so this is latent tech debt, not a live bug. Fix: key by dimensions (or document single-size contract at `:1853`).

### 1.4 Perf gate can silently skip its own budget assertion — **MEDIUM / P2 / S**
- **Where:** `perf.spec.ts:131-137` — if the software-GL runner settles into a degraded regime (p50 > 150 ms), the p95 < 200 ms budget is *logged and attached* but never asserted. Combined with `:96-108` (warmup skip), a regression that *pushes* a marginal runner into the degraded regime converts a fail into a skip. Measured baseline (Wave 46, verified in `OrbitDeckVault/60 Codebase Map/Codebase Map — Defect Register.md:233`): **fps 13.0–13.6, p95 164.7–167.5 ms vs the 200 ms gate** — the margin is ~16%, thin enough that a modest regression flips the regime. Mitigation: assert the *skip decision itself* (fail if a previously-asserting environment starts skipping), or track `frame-budget-skipped` attachments as a trend alarm. Dependencies: a few CI runs of history.

### 1.5 `qualityTiers.test.ts` percentile test is self-referential — **LOW / P3 / S**
- **Where:** `tests/unit/qualityTiers.test.ts:88-104` (verified) — the quantile function is *re-implemented inside the test* and compared to itself; it imports no `FrameBudgetOverlay` code. A bug in `FrameBudgetOverlay.tsx:140-142`'s real quantile would never be caught. Fix: import/export the quantile from `FrameBudgetOverlay.tsx` (pure helper) and pin it against `d3-array`-style reference values. (Already flagged in the vault testing map; still true at HEAD.)

### 1.6 Context-loss recovery does not handle spontaneous `webglcontextrestored` — **LOW / P3 / M**
- **Where:** `Satellite3DViewerR3F.tsx:290-299` — the listener is `{ once: true }`, `webglcontextlost` only, and calls `onContextLost()` → the canvas unmounts (`:736-757`) so a manual "Restore 3D View" remounts a fresh context. That path is sound. But if the driver *spontaneously restores* the context (some drivers do after a VRAM-pressure blip, within ~1 s) before the user clicks, R3F's renderer keeps the restored context with **all GPU resources wiped** — textures, PMREM RTs, shader programs — and there is no `webglcontextrestored` listener to force re-upload; the canvas renders black/flickering until manual restore. Fix: also listen for `webglcontextrestored` on the same canvas and trigger the same `setContextLost(true)` (fresh mount is the only safe recovery — three does not re-upload disposed-away state reliably). Effort: ~5 lines.

### 1.7 Procedural `textureCache` pins ~40–60 MB of canvas textures for the tab's life — **LOW (accepted) / P3 / S**
- **Where:** `proceduralTextures.ts:17` — module-level `Map<string, THREE.CanvasTexture>`, never evicted. D-33 closed the PMREM + `THREE.Cache` + grade-blocking halves but left this by design (cache keys are versioned; re-generation would re-block). At tier 2 the pinned set is: gold/silver MLI 512² (1 MB each GPU-side), solar 512², carbon 128² + twill, MLI normal 512², ARC normal 512², anisotropic normal 512², Kapton 1024² (4 MB), Earth albedo 1024×512 (2 MB), night 1024×512 (2 MB), clouds **2048×1024 (8 MB)**, roughness 512×256, glare + flare 1024² RGBA (8 MB each — note `getSunGlareTexture` *and* `getSunLensFlare` are both full-res; only the glare is used by the environment, the flare appears unused in the 3d folder — see 1.8). Total ≈ 35–45 MB GPU + the ~12 MB photo-Earth window (reclaimable, D-33) + PMREM ~2–4 MB. **Verdict on VRAM at tier 2 on a 16 GB machine: comfortable — well under 100 MB total scene VRAM** (GLB geometry ~283 KB compressed, dpr ≤ 2 framebuffer dominates by resolution not assets). No action needed; document the pinning in README (§Limitations).

### 1.8 Dead export: `getSunLensFlare` — **LOW / P3 / S**
- **Where:** `proceduralTextures.ts:1666-1743` (78 lines) — grep-verified: no importer inside `components/3d/` (the environment uses `getSunGlareTexture` at `RealisticSpaceEnvironment.tsx:549`). Dead code per global rules; delete or wire it into a demo cinematography mode (§3).

### 1.9 `getSunGlareTexture()` called in render scope — **LOW / P3 / S**
- **Where:** `RealisticSpaceEnvironment.tsx:549` — `map={getSunGlareTexture()}` executes during render. Cache-mutating, so benign at steady state, but it breaks the "no side effects in render" discipline the rest of the file observes (`useSpaceEnvironmentMap` was extracted for exactly this reason at `:111-131`). Hoist into `useMemo`.

### 1.10 Atmosphere on integrated GPUs — assessed, not a defect
- **Where:** shader at `RealisticSpaceEnvironment.tsx:620-652`. Fragment cost is trivial (3 mixes, 1 pow, 1 smoothstep) on a 32×32-segment sphere (`:613`) — no compile-stall risk on Intel/AMD iGPUs; the heavy transparent overdraw lives in the 64×64 cloud sphere (`:598-609`), which **tier 1 already disables** (`qualityTiers.ts:77-79`) and tier 0 additionally drops night lights/IBL/normal maps (`:81-92`). The `pow(rim, 2.9)` is float-safe (rim clamped at `:640`). No fix required. The only residual iGPU cost is the two 64×64 Earth spheres + transparency sort — acceptable at tier-1's 1.25 dpr cap.

### 1.11 D-33 PMREM/IBL lifecycle — verified closed
- Acquire is renderer-keyed via `WeakMap` (`proceduralTextures.ts:1410`, rationale `:1400-1409`), deferred through `requestIdleCallback` with a 1500 ms timeout and cancellation (`RealisticSpaceEnvironment.tsx:136-167`), attach is ownership-guarded (`:169-179`), and cleanup disposes both the RT and texture through `disposeSpaceEnvironmentMap` with a texture-identity guard (`proceduralTextures.ts:1550-1568`). The photo-Earth window enables `THREE.Cache` only for the load (`:282`) and evicts every URL in teardown (`:349-354`), including late arrivals (`:293-298`). **The leak is fully closed.** One residual nit: the fallback branch at `:157-159` (`catch` → `setEnvMap(null)`) silently disables IBL when `requestIdleCallback` throws — worth a `console.warn` for parity with the software-rasteriser warning (`gpuCapabilities.ts:129-134`).

---

## 2. ENHANCEMENTS & MODIFICATIONS

### 2.1 Per component
- **`Satellite3DViewerR3F.tsx`** — (a) `maxDistance` flips between 14 and 130 with `frameMode` (`:376`) but the camera position set for ECI (`:472`, `[58,22,74]`, dist ≈ 96) is never re-clamped on return to LVLH; if the user switches back while zoomed out beyond 14, OrbitControls snaps the camera inward on first update — animate this transition (lerp over ~600 ms) for demo polish. (b) `stateRef` in the `Props` doc says "Ignored since ENH-01" (`:65-68`) but `SatelliteModel`/`SatelliteModelGLTF` genuinely consume it — the stale doc-comment misleads. (c) `HotspotPins` poll `useTwinRw2Telemetry` etc. at store rate — fine — but the four `setCameraPreset` branches (`:477-492`) duplicate literal vectors; move to `tuning.ts` named constants per the folder's own convention.
- **`RealisticSpaceEnvironment.tsx`** — the photo-load effect (`:278-364`) nulls *all five* maps in teardown (`:358-362`) then re-fetches on the next run; a tier-2→1 switch therefore flashes the procedural globe for the duration of the 2K fetches. Keep the previously loaded textures alive across a *widening* change (only dispose layers the new tier actually drops) to remove the flash. Trade-off: slightly more transient memory during the switch.
- **`SatelliteModelGLTF.tsx`** — material cloning in `prepared` (`:261-306`) clones per mesh; meshes sharing a glTF material each get their own clone + their own texture binding cost. Dedupe by source material name before cloning (a `Map<THREE.Material, THREE.Material>` inside the traverse) — cuts uniform uploads and keeps the fault-shader hot path unchanged. 
- **`SatelliteModel.tsx`** — the 4 rotor-hub discs (`:603-606` etc.) and tetra frame (`:671-683`) rebuild geometry via JSX; consider shared module-level geometries (the folder already does this pattern for `GroundStationCones`' disc, `GroundStationCones.tsx:166-170`).
- **`OrbitalMotionRig.tsx`** — phase accumulator wraps at 2π (`:66`) — good; but the LVLH branch (`:47-51`) resets rotation while `thetaRef` keeps its value, so re-entering ECI resumes from a stale phase instead of the live sub-satellite longitude. Seed `thetaRef` from the twin store's orbital phase on LVLH→ECI transitions.
- **`GroundStationCones.tsx`** — geometry disposal effect (`:170`) is correct; add `renderOrder` + `depthTest` tuning so tier-1's 24-segment discs don't z-fight with the cloud-sphere remnant during tier transitions. Minor.
- **`CommandEchoLayer.tsx`** — the pooled light (`:166-173`) costs a lit-material recompile the *first* time intensity > 0; pre-warm by setting intensity to 0.0001 once at mount so the shader variant is compiled off the critical path (the D-35 comment at `:18-22` already identifies recompiles as the enemy).
- **`proceduralTextures.ts`** — split: 2,099 lines, the largest file in the folder and over the 800-line global ceiling. Split Earth generators (`:565-1315`) into `proceduralTextures.earth.ts`; pure helpers (`:1345-1393`) into `thermalPalette.ts`. Pure refactor, no behaviour change.

### 2.2 WebXR feasibility on this exact canvas — concrete assessment
**Current state:** the R3F `<Canvas>` (`Satellite3DViewerR3F.tsx:286-299`) does **not** enable XR — there is no `gl.xr.enabled`, no session-init, no `useFrame((state, delta) => …)` XR camera wiring. What ships today (`webxrManager.ts`, wired at `Satellite3DViewerR3F.tsx:689-717`) is an **immersive-ar DOM-overlay** session that renders a `document.body`-anchored HTML table of thermal nodes (`webxrManager.ts:57-61, 118-177`) — no 3D twin in the headset, honestly labelled as such (`:101-110`). It is *not* using the R3F canvas at all, so `qualityTiers`/`dpr`/`GpuProbe` are irrelevant to the current XR path.
**Feasibility verdict:** genuinely tractable. R3F's renderer already exposes `gl.xr`; the concrete path is `@react-three/xr`'s `<XR>` + `createXRStore`:
1. Add `store` and wrap the existing subtree — zero changes to `CanvasStage`'s children (they are all plain three objects; `OrbitalMotionRig`'s `useFrame` math is XR-agnostic).
2. Gate the tier: in an XR session force **tier 0/1 semantics** (IBL off, clouds off, dpr ignored — XR owns the framebuffer scale via `session.updateRenderScale`), because Quest 3's Adreno 740 is weaker than the desktop probes that set tier 2. Concretely: `useQuality()` returns tier 2 → in XR multiply `dpr` by `xr.enabled ? 0.7 : 1` equivalent via `gl.xr.setFoveation(1)` + `updateRenderScale(0.8)`.
3. `GpuProbe` must re-probe inside the session? No — the XR session reuses the same WebGL context, so the cached `gpuCapabilities.ts:96-137` result stays valid.
4. Frustum culling of the Earth group and disabling the `Stars` component (`RealisticSpaceEnvironment.tsx:532`) below 72 fps headroom; the atmosphere shader (§1.10) is cheap enough to keep.
5. `dom-overlay` already works for HUD; keep it, and use the existing `orbitdeck-voice-command` bridge (`Satellite3DViewerR3F.tsx:697`) unchanged.
**Effort:** ~2–4 days for immersive-VR of the twin + hand controllers via @react-three/xr; the AR-overlay work is already done. Trade-offs: +~120 KB bundle (@react-three/xr), a second quality decision surface, and the context-loss path (`:290-299`) must also handle `sessionend`.

---

## 3. ADVANCED FEATURES

1. **WebXR session mode (immersive-VR twin)** — as concretely scoped in §2.2; the differentiator for demo days: the full LVLH diorama on a Quest 3, with `CommandEchoLayer` pulses and RW-2 fault glow visible in-headset. Highest-value advanced feature; builds entirely on existing components.
2. **Orbital cinematography mode** — a scripted camera rig (dolly from solar-wing close-up → nadir Earth reveal → ECI pull-back, ~20 s, driven off the existing `FrameMode`/preset machinery). Implementation: a `CinematicRig` sibling of `FollowCamRig` (`Satellite3DViewerR3F.tsx:37-62`) that lerps `controlsRef.current.object.position`/`target` through keyframes; `setCameraPreset` literals in `tuning.ts` become keyframes. Uses `getSunLensFlare` (§1.8) for the money shot. Trade-off: pauses user control; gate behind a toolbar button.
3. **glTF LOD chain** — the 283 KB GLB is one LOD. Export a 2-level chain (LOD0 hero ~283 KB, LOD1 ~60 K triangles→~15 K via the existing `scripts/optimize-satellite-glb.mjs` pipeline with a coarser quantization pass) and swap by camera distance in `GltfSatellite` (`SatelliteModelGLTF.tsx:564-573`). Benefits: distant-ECI frames render at a fraction of vertex cost. Trade-off: doubles asset surface; the node-name contract tests (`gltfPipeline.test.ts`) must cover both LODs.
4. **Instanced debris field** — 2–5 K `InstancedMesh` specks on realistic LEO shell radii around the Earth group (`EARTH_GROUP_POSITION`), gated to tier 2 only, static (no propagation). Cheap (`1 draw call`), sells "orbital environment" for demo narratives; must not intersect the drawn orbit ring (`RealisticSpaceEnvironment.tsx:562-573`).

---

## 4. NEW ADDITIONS (practical scene elements)

1. **Fleet constellation view** — ECI mode currently shows one satellite. Reuse `OrbitalMotionRig` four times with distinct `inclinationDeg`/phase offsets from the fleet registry (the 4 fleet models referenced by `GRAND_FLEET.md`), each a light-weight proxy (the procedural model's bus+panels only, no fault shaders) with a `sceneSunState`-lit material. One shared geometry set keeps draw calls at ~4×6.
2. **Ground-station uplink beams** — extend `GroundStationCones.tsx`: when the twin's sub-satellite point is inside a station's footprint (pure re-use of `horizonCentralAngleRad` at `:53-59` against `stateRef.current.latitudeDeg/longitudeDeg`), draw an animated dashed line or additive cone from the station to the satellite. Needs one new `useFrame` in that component (currently frame-free by contract `:34-38` — keep it a separate `GroundStationBeams` component to preserve that).
3. **Eclipse-driven solar-panel shading** — the scene already computes `umbra` (`RealisticSpaceEnvironment.tsx:515-519`) and the engine's `inEclipse` reaches `orbitStatic`. Feed it into `SatelliteModelGLTF`'s `applyWingPower` (`SatelliteModelGLTF.tsx:418-428`): in umbra, `powerWatts` → ~0, emissive dims, and the panel albedo could take a slight blue shift (earthshine). Closes the visual gap where panels glow at full power while the scene sun is occluded.

---

## 5. VERIFICATION & TESTING

### Current (verified at HEAD)
- `GuidanceVectorsSun.test.ts` — 6 cases, pure frame-math contract (D-32); solid, includes the in-place-output shape the frame loop uses (`:98-106`).
- `proceduralTexturesEarthGrade.test.ts` + `proceduralTexturesWorker.test.ts` — fake-Worker protocol suite pinning the zero-copy transfer, id-mapped concurrency, and error→sync-fallback contract.
- `proceduralTextures.test.ts`, `qualityTiers.test.ts`, `frameBudgetOverlay.test.ts`, `3dScene.test.ts` — all present under `src/web/tests/unit/`.
- `tests/e2e/perf.spec.ts` — tier wiring, liveness, p95 budget (200 ms default, `:28`), override test; measured Wave-46 baseline p95 ≈ 167.5 ms (§1.4).

### Gaps
1. **Visual regression** — no screenshot/pixel-diff test anywhere in the 3d folder. A single tier-2 Playwright screenshot (Earth limb + satellite) with a loose perceptual threshold would have caught the class of "silently black/degraded" bugs the defect register keeps finding. Playwright screenshot of WebGL on SwiftShader is stable enough with `maxDiffPixelRatio`.
2. **Memory over long sessions / remount cycles** — every leak fix (A16-H1/H2/H4, BUG-05, D-33) is justified by a *manual* audit; there is no automated soak. Cheap version: a Playwright test that mounts/unmounts the viewer 20× and asserts `performance.memory.usedJSHeapSize` growth < 20 MB, plus `renderer.info.memory` (textures/geometries counts) before/after.
3. **iOS / Safari** — zero coverage. Two known risks are untestable on the current CI: `ctx.filter = 'blur(6px)'` in `getEarthClouds` (`proceduralTextures.ts:1263`) is unsupported in Safari < 18 (clouds render hard-edged — cosmetic) and `OffscreenCanvas` in workers (Safari ≥ 16.4 only; the sync fallback covers it, but nothing *tests the fallback output matches the worker output* — a pure-function comparison of `applyEarthGradeSync` vs the worker's `handleEarthAlbedoGrade` on a seeded ImageData would pin the "bit-identical" claim at `proceduralTextures.ts:711` and `proceduralTextures.worker.ts:120-124`).
4. **Worker-protocol resilience** — the suites cover error-event rejection but not the dead-worker/hang scenarios of §1.1/§1.2 (no timeout test, no "request after error" test).
5. **Self-referential percentile test** — §1.5.
6. **`webxrManager.test.ts`** exists (verified under `tests/unit/`) and covers the overlay path; the R3F-XR integration proposed in §2.2 would need its own contract tests before it can ship.
