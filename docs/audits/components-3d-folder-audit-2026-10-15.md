# `src/web/src/components/3d/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/web/src/components/3d/` (26 files, ~4,500 LOC)
**Audit basis:** full read of all 3D components — `Satellite3DViewerR3F.tsx` (760), `SatelliteModel.tsx` (1,031), `SatelliteModelGLTF.tsx` (724), `RealisticSpaceEnvironment.tsx` (745), `OrbitalMotionRig.tsx` (240), `ConstellationFleetView.tsx` (215), `GroundStationCones.tsx` (170), `GroundStationBeams.tsx` (190), `GuidanceVectors.tsx` (185), `CommandEchoLayer.tsx` (120), `FrameBudgetOverlay.tsx` (160), `r3fHostConfig.ts` (450), `satelliteGltfPipeline.ts` (410), `proceduralTextures.ts`, `proceduralTextures.earth.ts`, `tuning.ts`, `qualityTiers.ts`, `gpuCapabilities.ts`, `thermalPalette.ts`, `sceneSunState.ts`.
**Test suite:** 27 test files, 459 tests, 0 failures.
**Date:** 2026-10-15

---

## PART 1 — Issues & Required Fixes

### C3D-01 · 3D `ConstellationFleetView` is orphaned / unmounted in `Satellite3DViewerR3F`
**Category:** Software bug / incomplete feature
**Severity:** High
**Priority:** P1
**Effort:** 2–3 hours
**Dependencies:** none
**Reproduction / evidence:** `src/web/src/components/3d/ConstellationFleetView.tsx` (215 lines) was built under audit §4.1 with complete orbital proxy geometry, shared material pipelines, and 150+ lines of mathematical tests in `constellationFleetMath.test.ts`. Lines 90–103 explicitly define a **MOUNT CONTRACT**:
*"Mount INSIDE the R3F canvas as a sibling of the twin's OrbitalMotionRig (same level as GroundStationCones), OUTSIDE any Earth-spin group."*
However, `grep -rn "components/3d/ConstellationFleetView" src/` confirms that **zero files in the entire project import or mount this component**.
In `Satellite3DViewerR3F.tsx` lines 615–705, `RealisticSpaceEnvironment`, `OrbitalMotionRig`, `GroundStationCones`, `GroundStationBeams`, and `CommandEchoLayer` are all mounted, but `ConstellationFleetView` is absent.

**Expected:** When an operator switches the viewer to ECI frame mode, the surrounding satellite constellation is visible in orbit around the globe.
**Actual:** The component is completely dead code at runtime; ECI mode displays only the primary spacecraft twin.

**Measurable impact:** Feature absence in the primary 3D viewport. Customers evaluating constellation management capabilities see an empty orbit space instead of the fleet.

**Fix:** Mount `ConstellationFleetView` inside `Satellite3DViewerR3F.tsx` within the main `<Canvas>` block as an ECI-mode sibling of `OrbitalMotionRig`:
```tsx
<ConstellationFleetView
  frameMode={frameMode}
  quality={quality}
  timeCompression={timeCompression}
  count={4}
/>
```
Add an ECI mode toggle button in the viewer toolbar (`Show Constellation Fleet`).

---

### C3D-02 · Parametric texture cache has no eviction — **CLOSED: NOT REACHABLE**
**Category:** Performance / memory bounds
**Severity:** ~~Medium~~ **Resolved — guarded, not a live defect** | **Priority:** — | **Effort:** 0
**Status:** Verified 2026-10-16 against every call site. The growth scenario this item described cannot occur.
**Verification:**
1. `textureCache` (`proceduralTextures.earth.ts:52`) is indeed unbounded and never evicted — but that is a **documented, deliberate decision**, not an oversight. `src/web/src/components/3d/README.md:277-287` ("Memory & VRAM (tier 2) — documented pinning", Wave 52 audit item 1.7) records the rationale: keys are versioned, and re-generation would re-block the main thread that D-33 removed. The README explicitly says *"do not add eviction without re-running the D-33 regression rationale."*
2. Exactly **three** generators take dimensions and build parametric keys: `getCarbonFiberTwillTexture` (`carbon_fiber_twill_${w}x${h}`), `getKaptonBrushedAnisotropic` (`kapton-brushed-anisotropic-${w}x${h}`), `getSolarCellAntiReflective` (`solar-cell-anti-reflective-${w}x${h}`).
3. **Every production call site uses the defaults.** Grepping `src/` for callers yields exactly two — `SatelliteModel.tsx:321` `getKaptonBrushedAnisotropic()` and `SatelliteModel.tsx:346` `getSolarCellAntiReflective()`, both argument-free. `getCarbonFiberTwillTexture` has **no caller at all** outside its own module. So the parametric keys resolve to a single constant each; the map holds ~17 fixed entries for the tab's lifetime, which is the pinned ~35–45 MB the README budgets.
4. The item's stated trigger — "repeated viewport resizes or dynamic thumbnail generation" — has no code path in this repo. Nothing derives texture dimensions from viewport size or quality tier.

**Conclusion:** adding an LRU here would contradict a documented Wave 52 decision and guard a path no code reaches. The honest residual is a *documentation* gap, not a memory leak: the parametric keys are a latent hazard for a future caller that passes varying dimensions. Recorded below rather than silently left.
**Recommended follow-up (not a fix):** if a future feature does parameterise texture dimensions, add the LRU **then**, together with a test that drives two different sizes and asserts the first is disposed. Until then, a guard comment on the three generators is the proportionate response — added below.

---

### C3D-03 · WebGL context loss recovery listener fragility in `Satellite3DViewerR3F`
**Category:** Reliability / resilience
**Severity:** Medium
**Priority:** P2
**Effort:** 2 hours
**Dependencies:** none
**Reproduction / evidence:** `Satellite3DViewerR3F.tsx:601-615` attaches event listeners to `gl.domElement`:
```ts
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  onContextLost();
}, { once: true });
canvas.addEventListener('webglcontextrestored', () => {
  onContextLost();
}, { once: true });
```
Using `{ once: true }` means that if a graphics driver experiences transient context jitter or repeated VRAM resets (e.g. connecting an external 4K monitor), the recovery handler disarms permanently after the first cycle. If the canvas remounts without recreating the top-level parent wrapper, subsequent context loss events are unhandled.

**Expected:** Context loss handlers remain active and re-arm across multiple context loss/restoration cycles.
**Actual:** Listeners are single-fire `{ once: true }`.

**Fix:** Manage context event listeners within a persistent `useEffect` hook tied to the canvas DOM element with proper cleanup on unmount, rather than relying on inline `{ once: true }` in `onCreated`.

---

### C3D-04 · `FrameBudgetChip` lacks accessible ARIA live region
**Category:** Accessibility / WCAG compliance
**Severity:** Low
**Priority:** P3
**Effort:** 1 hour
**Dependencies:** none
**Reproduction / evidence:** `FrameBudgetOverlay.tsx` renders `FrameBudgetChip` as a floating DOM badge displaying real-time FPS, frame timing, draw calls, and memory usage. However, the container lacks `role="status"` and `aria-live="polite"`. Assistive technology users cannot perceive real-time rendering statistics.

**Expected:** Screen readers can access performance metrics via an accessible status region.
**Actual:** Visual-only DOM element.

**Fix:** Add `role="status"` and `aria-label="3D rendering performance statistics"` to the overlay badge container.

---

## PART 2 — Enhancements & Modifications

### ENH-C3D-01 · Wire `ConstellationFleetView` into `Satellite3DViewerR3F`
- **Current state:** 3D constellation view exists as an isolated component with tested orbital mechanics math, but is never mounted in the main viewer canvas.
- **Why it matters:** In ECI frame mode, viewing the entire satellite constellation orbiting Earth provides immediate spatial awareness of fleet coverage and orbital plane spacing.
- **Approach:** Import `ConstellationFleetView` in `Satellite3DViewerR3F.tsx` and render it inside the Canvas when `frameMode === 'eci'`. Add an optional toolbar toggle button with an orbital icon (`Orbit` from Lucide).
- **Benefit:** Unlocks an existing, fully-tested major feature without adding new bundle dependencies.
- **Trade-off:** Adds ~16–24 draw calls in ECI mode on Tier 2 quality (mitigated by quality tier gating: 0 draws on Tier 0, reduced geometry on Tier 1).
- **Effort:** 2–3 hours.

### ENH-C3D-02 · Bounded LRU Cache on Parametric Procedural Textures
- **Current state:** `textureCache` in `proceduralTextures.earth.ts` is an unbounded `Map`.
- **Why it matters:** Prevents potential VRAM leaks during prolonged sessions with varied canvas dimensions.
- **Approach:** Wrap dynamic texture generation calls in a 32-entry LRU cache that calls `texture.dispose()` on evicted instances.
- **Benefit:** Guarantees hard VRAM ceilings for procedural textures.
- **Trade-off:** Minimal overhead for LRU key tracking.
- **Effort:** 3–4 hours.

---

## PART 3 — Advanced Features

### ADV-C3D-01 · SAA Radiation Belt 3D Volumetric Mesh
- **Concept:** Render the South Atlantic Anomaly (SAA) and Van Allen radiation belts as 3D translucent volumetric geometry around Earth in ECI mode.
- **Value proposition:** When `state.spaceWeather.isInSaaRegion` triggers an ELEVATED SEU risk alert, the satellite visibly passes through the 3D anomaly volume. This creates an intuitive visual explanation for radiation-induced bit flips.
- **Technical approach:** Parametric deformed torus mesh with an additive-blended custom shader, modulated by real-time Kp index.
- **Effort:** 1–2 weeks.

### ADV-C3D-02 · Real-Time Conjunction Threat Visualizer
- **Concept:** In constellation view, render close-approach conjunction warning bubbles (covariance ellipsoids) around satellites when collision risks are detected.
- **Value proposition:** Essential for operational flight controllers practicing space traffic management and collision avoidance maneuvers.
- **Effort:** 1–2 weeks.

---

## PART 4 — New Additions

### NEW-C3D-01 · Earth Umbra & Penumbra Shadow Cone Geometry
- **Addition:** 3D cylindrical shadow cone extending anti-sunward from Earth, visually depicting the exact geometric umbra where solar arrays lose power.
- **Value:** Directly connects the orbital kinematics in `physicsEngine.ts` (eclipse calculation) with the visual 3D scene.
- **Effort:** 2–3 days.

### NEW-C3D-02 · Cinematic Camera Orbit Transitions
- **Addition:** Smooth spherical slerp camera transitions between presets (`default`, `nadir`, `solar`, `adcs`, `eci_overview`) replacing instantaneous jumps.
- **Value:** High-polish visual presentation for investor demonstrations and executive debriefs.
- **Effort:** 3–4 days.

---

## PART 5 — Verification & Testing Strategy

### Current Coverage
- 27 test files, 459 passed tests in `src/web/src/components/3d/`.
- Thorough coverage of coordinate math (`earthFrameMath`, `satelliteModelMath`, `constellationFleetMath`), R3F mock rendering (`r3fHarness.ts`), and texture parity.

### Testing Gaps to Close
| Gap | Test to Add | Priority |
|---|---|---|
| Constellation mounting | Assert `ConstellationFleetView` mounts under ECI mode in `Satellite3DViewerR3F.test.tsx` | P1 |
| Parametric texture eviction | Unit test verifying LRU disposal of evicted CanvasTexture instances | P2 |
| Context loss re-arming | Test simulating multiple consecutive context-lost/restored cycles | P2 |
| Accessibility markers | Inspect `FrameBudgetOverlay` for accessible roles and labels | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | C3D-01, ENH-C3D-01 | Wire `ConstellationFleetView` into `Satellite3DViewerR3F` with ECI gate |
| **Phase 2** | C3D-02, ENH-C3D-02 | Implement LRU eviction on parametric texture cache |

> **Cross-reference note (2026-10-17, docs/research-docs sweep):** this Phase 2 row is **contradicted by C3D-02's own conclusion above** (lines ~41–51): C3D-02 is marked **CLOSED: NOT REACHABLE**, and its verification says adding an LRU "would contradict a documented Wave 52 decision and guard a path no code reaches." So the execution table still scheduling "C3D-02, ENH-C3D-02 — Implement LRU eviction" is stale; the residual it records is a *documentation* gap, not an LRU task. Either this row should read "closed — see C3D-02" or the C3D-02/ENH-C3D-02 entries should be dropped from Phase 2. (Flagged, not rewritten — the audit's original phrasing is preserved.)
| **Phase 3** | C3D-03, C3D-04 | Harden WebGL context loss listeners and add ARIA attributes |
| **Phase 4** | ADV-C3D-01, NEW-C3D-01 | Add SAA radiation volume and Earth shadow cone |
