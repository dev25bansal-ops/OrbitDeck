---
tags: [wave-52, 3d, report]
date: 2026-09-24
agent: A2
base: 52824ac
---

# Wave 52 — A2 Viewer Report (3D Folder Audit compliance)

Scope: `Satellite3DViewerR3F.tsx`, `qualityTiers.ts`, `ViewerContext.tsx`, `tuning.ts`, `package.json` (WebXR dep install), new test file. All other files read-only.

## 1. What was done

### Item 1.6 — `webglcontextrestored` recovery (Satellite3DViewerR3F.tsx, onCreated block)
Added a second canvas listener: `webglcontextrestored` fires the same `onContextLost()` fresh-mount recovery, because three.js does not reliably re-upload GPU state (textures/PMREM RTs/programs) wiped by a spontaneous driver restore — the canvas would render black until a manual restore. The existing `{ once: true }` `webglcontextlost` listener is untouched.
Also hardened the recovery path for the audit §2.2 trade-off (`sessionend`): `handleContextLost` now ends any active immersive-VR session explicitly before unmounting the canvas (safe to call twice; the driver may have ended it out of order), keeping the XR store flag truthful before the fresh mount.

### Item 2.1(a) — animated camera re-clamp on ECI→LVLH
Verified in `three-stdlib` OrbitControls that `update()` clamps `spherical.radius` every frame — that is the hard snap the audit described. Fix: when returning to LVLH with `dist > LVLH_MAX_DISTANCE`, a `FrameClampRequest` ref arms a new `FrameClampRig` that smoothstep-lerps the camera distance from its current value to 14 over `FRAME_CLAMP_LERP_MS` (600 ms), while `maxDistance` is held at `ECI_MAX_DISTANCE` until the rig reports done (only then does the LVLH clamp re-engage, at the exact lerp endpoint — no fight, no snap). Per-request `done` flag so a later request (e.g. after a cinematic) re-arms. Any manual camera control cancels the pending lerp.

### Item 2.1(b) — stale `stateRef` doc comment fixed (:65-68)
Verified `SatelliteModel.tsx` and `SatelliteModelGLTF.tsx` both declare and consume the optional `state` prop (it seeds their first render before the live `useTwinStateRef()` ref takes over — `SatelliteModelGLTF.tsx:177` says exactly this). The Props doc now states it is consumed by the models and only unread by the viewer itself.

### Item 2.1(c) — preset vectors moved to tuning.ts
The four `setCameraPreset` literals now live in `tuning.ts` as `CAMERA_PRESET_POSITIONS` (typed `Record<CameraPreset-ref, [number,number,number]>`). The ECI overview pose `[58,22,74]` became `CAMERA_ECI_OVERVIEW_POSITION`; both are reused as cinematic keyframes.

### Item 2.2 — WebXR immersive-VR on this R3F canvas (ADVANCED)
- `npm install @react-three/xr@6.6.30` succeeded with NO peer conflicts (`peerDeps: react>=18, three *, @react-three/fiber>=8` — matches repo's React 19.2 / fiber 9.7 / three 0.185). package.json gains one entry; package-lock +458/−2 (nested zustand 4.5 for the store).
- `createXRStore` (useState-lazy, stable for component lifetime) with `offerSession:false`, `emulate:false`, `foveation: XR_FOVEATION (1)`, `domOverlay:false` — so on a desktop mount the library injects nothing: no emulator, no session-offer UI, no loop changes (desktop stays byte-identical).
- `<XR store>` wraps the existing CanvasStage subtree (GpuProbe, QualityContext, environment, OrbitalMotionRig, controls, rigs all inside).
- New toolbar "Enter VR" button is gated behind `navigator.xr.isSessionSupported('immersive-vr')` (mount-time probe, honest titles/aria). `store.enterVR()` then `session.updateRenderScale(XR_RENDER_SCALE 0.8)` after the session starts.
- `xrVrActive` subscribes to the store state (`session != null`) — headset-side `sessionend` flips it truthfully; re-open the canvas shows the same store safely.
- Existing `dom-overlay` AR path (`webxrManager`) and the `orbitdeck-voice-command` bridge are untouched.

### Item 3.2 — orbital cinematography mode
- `CinematicRig` (sibling of FollowCamRig) lerps OrbitControls position/target through `CINEMATIC_KEYFRAMES` in `tuning.ts` (~20 s: `[-4.6,1,1.2]→wing` → `[4.8,3.6,9.5]` nadir Earth reveal → `CAMERA_ECI_OVERVIEW_POSITION` pull-back), smoothstep-eased, wall-clock from `clock.getElapsedTime()`, fires `onComplete` on the final keyframe.
- Wires `getSunLensFlare()` (read-only file, imported) into a memoized additive sprite that rides the live `sceneSunState.dir` (exported by the environment) at `CINEMATIC_FLARE_DISTANCE` from the camera; opacity follows per-keyframe `flare` values, ramping 0.35→0.9 for the money shot; hidden (offset far off-scene) when inactive.
- Toolbar Play button gates it; `OrbitControls enabled={!cinematicActive}` pauses user control (the audited trade-off). Any preset/frame/controls interaction cancels the dolly; `maxDistance` widens to ECI during the dolly so the per-frame clamp cannot fight the keyframes. FrameMode is not force-flipped (visual dolly only; the final pose IS the ECI overview pose) — documented in code comments.

### Item 5 — XR tier gating
- `qualityTiers.ts`: new pure `applyXrGating(quality, xrActive)` — returns the SAME object when off (memo identity), otherwise a new object with `dpr:[1,1]`, `ibl:false`, `cloudLayer:false`; tier/label/starCount/nightLights math unchanged.
- `ViewerContext.tsx`: new `useXrGatedQuality(quality, xrActive)` hook consuming the signal; the parent passes the gated quality into the memoized CanvasStage (drives both Canvas `dpr` and every QualityContext consumer, e.g. the environment's `useQualityFeature`).

## 2. Commands with real exit codes (src/web)

| Command | Exit | Notes |
|---|---|---|
| `npm install @react-three/xr@6.6.30` (dry-run first) | 0 | no peer conflicts, 0 vulnerabilities |
| `npx tsc -b` (at 00:35, tree momentarily clean) | 0 | my code clean |
| `npx tsc -b` (final, tree noisy) | 2 | 2 errors, BOTH in sibling-owned `SatelliteModelGLTF.tsx` (`checkGlbAvailable` TS2304/TS7006, their in-flight refactor; line numbers moved 618→717→725 between runs). Zero errors in my files (grep-verified) |
| `npx tsc --noEmit -p tsconfig.tests.json` (final) | 2 | same 2 sibling errors reachable from tests via imports; zero errors in my files/test (grep-verified) |
| `npx vitest run tests/unit/xrViewerContract.test.ts` | 0 | 8/8 tests pass (4 ms) |
| `npx oxlint` (my 5 files only) | 0 | 0 errors; 6 warnings, all pre-existing `only-export-components` pattern (contexts/hooks/constants exported from these files before this wave) |

## 3. Tests added
`src/web/tests/unit/xrViewerContract.test.ts` — 8 cases pinning `applyXrGating` (same-object identity when off; new object + no mutation when on; dpr [1,1]; ibl/cloudLayer off; all other fields preserved; overlay identical across tiers 0/1/2) plus two `resolveQualityTier` regression guards. jsdom cannot instantiate WebXR sessions, so **only the pure gating helpers are tested** — the component enter/exit flow needs a real headset/Playwright WebXR and is explicitly out of scope here (per instructions, stated honestly rather than faked).

## 4. Not done / known deltas
- No LOD chain, no fleet/beam/eclipse features (other agents' audit items).
- `@react-three/xr` appends one invisible (`display:none`) domOverlay root div to `document.body` even with `domOverlay:false` (library internals). Zero layout/paint impact; noted as the only desktop DOM delta from the XR wrapper.
- Cinematic dolly runs in the current frame mode (does not force ECI); in LVLH the outro auto-runs the 2.1(a) clamp animation for a soft landing.
- Did NOT commit (per fleet rules); did NOT run full vitest/playwright suites (lead runs gates at closeout).