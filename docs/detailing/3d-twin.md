# 3D twin & assets — deep audit (Wave 1, read-only)

Branch: `spike/g2-fault-contribution` · Date: 2026-12-07 · Scope: `src/web/src/components/3d/`,
satellite.glb + LOD1 pipeline, W104 node contract, 3D docs.

Gates run (from `src/web`):
- `npx vitest run src/components/3d` — **exit 1** on the first run: 4 files / 56 tests passed,
  27 unhandled `[vitest-pool]: Failed to start forks worker` timeouts (31 files total; 27 never
  executed). Isolated re-run (`TMPDIR` override + `--no-file-parallelism`): **exit 0, 31/31 files,
  509/509 tests, 0 errors** (328 s). No assertion failure exists in the suite; the plain command
  is machine-flaky (F1).
- `npx tsc -b` — **exit 0** (119 s).
- `npx vitest run tests/unit/w104ContractParity.test.ts tests/unit/gltfPipeline.test.ts tests/unit/dataModelFieldParity.test.ts`
  — **exit 0**, 3 files / 32 tests.

No P0 by the strict definition (no data loss, crash or unbounded leak): both CI gates (300 KiB GLB
budget, W104 parity) are green today. One P0-class user-visible defect exists (the thermal latch
below — appearance-only, hence marked P0-adjacent). Everything else is latent defects and truth gaps,
ranked by blast radius.

> **Line-number basis.** All citations are working-tree line numbers. Three of the audited files are
> part of the user's ~184 uncommitted redesign files (`git diff`: Satellite3DViewerR3F.tsx 823 lines
> touched, SatelliteModelGLTF.tsx 33, FrameBudgetOverlay.tsx 42, keymap test 67), so HEAD cites will
> differ if the redesign is not kept. No audited file was modified by this audit except this report.

---

## Findings

### P0 — Thermal toggle is a one-way latch on the GLB (production) path
- **Where:** `src/web/src/components/3d/SatelliteModelGLTF.tsx:559-603` — the FLIR branch
  (`if (isThermal) { … }`) writes `prepared.busMat` and `prepared.radiatorMat` colour/emissive
  every frame, but the block ends at `:603` with **no `else`**. The procedural sibling has the
  restore branch: `SatelliteModel.tsx:629-646` (`} else {` resets bus to `COLOR_RW2_HOUSING_AMBER`,
  radiator to `COLOR_HEX_WHITE`, emissive black, intensity 0).
- **Failure scenario:** the shipped `satellite.glb` exists, so the GLB path is production. Operator
  presses `T` (or the Thermal button) — the bus and radiator turn false-colour — then presses `T`
  again. The FLIR tint **never clears**: the chassis and radiator plates stay painted in the last
  thermal node's colour for the rest of the session. The RW-2 housing recovers only because its own
  standard branch rewrites it (`satelliteModelMath.ts:380-384`), which masks how wide the latch is.
  The keymap test asserts the `aria-pressed` flip and never the material restore
  (`Satellite3DViewerR3F.keymap.test.tsx`), so the shipped behaviour is invisible to CI.
- **Severity rationale:** this is the most user-visible defect in the 3D area — a mode that does not
  turn off, on the default model path, persisting until remount. Rated P0-adjacent rather than P0
  because it corrupts appearance, not data or the simulation.

### P1 — LOD switching silently drops thermal / wireframe / fault-tint rendering
- **Where:** LOD1 layers mount with no `shadingMode` and run no telemetry loop —
  `src/web/src/components/3d/SatelliteModelGLTF.tsx:167-196` (GltfLod1Layer) and `:217-229`
  (ProceduralLod1Layer). Wireframe is applied only to the LOD0 clone (`:336-347`); FLIR ramp and
  RW-2 bearing-fault tint only touch `prepared.*` (LOD0) materials (`:438-464`, `:555-620`).
- **Failure scenario:** operator enables *Thermal infrared* (or a RW-2 bearing fault is active) and
  zooms out past `GLTF_LOD_SWAP_DISTANCE = 25` (`satelliteGltfPipeline.ts:49`) — e.g. the ECI
  full-orbit overview pose `[58, 22, 74]` (~94 units from the satellite, `tuning.ts:80`). LOD0 is
  hidden (`SatelliteModelGLTF.tsx:613-617`), LOD1 shows — in plain PBR. The thermal cue and the fault
  cue disappear exactly while the operator watches the orbit. Wireframe mode likewise leaves a solid
  model at distance. Every LVLH preset (≤ 5.3 units, `tuning.ts:73-76`) is inside the threshold, so
  this only bites in ECI — the mode an operator uses to watch a fault evolve over an orbit.
- **Evidence:** `grep shadingMode SatelliteModelGLTF.tsx` → 4 hits, all inside the LOD0 component
  (`:154, :243, :313-314`); zero in either LOD1 layer. No test asserts shading parity between the
  layers (`satelliteModelFrameContract.test.ts` pins allocation + threshold agreement only).
  Blast radius note: the LOD layers exist only in the GLTF path — the procedural fallback
  (`SatelliteModel.tsx`, used when the GLB is missing) has no LOD layers at all. That means the gap
  cannot occur on GLB-less machines, but on the normal path it fires **every time** an operator
  switches to ECI: the ECI overview pose `[58, 22, 74]` against target `[0, -42, -22]`
  (`tuning.ts:80,108`) is ~94 units from the satellite, well past the 25-unit swap, and ECI allows
  up to 130 (`tuning.ts:85`).

### P1 — The W104 "four copies" is actually ~12 declarations; the parity test reads 5
- **Where:** `src/web/tests/unit/w104ContractParity.test.ts:4-19` claims five copies (the task brief
  said four). Independent re-parse found **13** declarations today, six of them read by nothing:
  `unity-srd-viewer/Assets/Editor/SceneBuilder/SrdSceneSmokeGate.cs:53-58` (`REQUIRED_W104_NODES`,
  a live batchmode gate at `:175-182`), `unity-srd-viewer/Assets/Tests/EditMode/SrdSatelliteWiringTests.cs:44-49`
  (EditMode gate), `SatelliteRigAdder.cs:35-40`, `dump-manifest.mjs:50-63`,
  `src/web/scripts/export-satellite-lod1-glb.mjs:94-98`, `tools/blender/build_satellite.py:619-663`,
  plus `SatelliteAssetRef.asset:17-29` and a **second, unread** `requiredContractNodes` array at
  `src/web/tests/unit/gltfPipeline.test.ts:415-428` (the parity test's regex is non-global and takes
  the first match only).
- **Failure scenario:** a node rename applied to the importer + manifest but missed in
  `SrdSceneSmokeGate.cs` keeps web parity green while the Unity smoke gate flips red — or worse,
  the reverse: a copy only the Unity gates read drifts, web CI stays green, and the SRD scene check is
  the only signal (and it runs in the Unity lane, not on web PRs).
- **Note:** all known declarations agree *today* (count is definitional — the Blender script's
  `NODE_NAMING_CONTRACT` is a superset; strict count ~12); both GLBs contain all 12 names exactly once (satellite.glb 436 nodes,
  satellite-lod1.glb 458; independent JSON-chunk parse).

### P1 — LOD1 cannot be regenerated from this repo; its extra nodes have no source
- **Where:** commit `9e13d3e9` ("LOD1 detailing pass", radiator fins / dish trusses / boom detail)
  changed **only** `src/web/public/models/satellite/satellite-lod1.glb`. Its 22 LOD1-only nodes
  (`RADIATOR_DET_*`, `DISH_DET_TRUSS_*`, `BOOM_DET_*`, `HEAT_PIPE_*_BRACKET`) appear nowhere in the
  tree: `grep -c "RADIATOR_DET_|DISH_DET_|BOOM_DET_" tools/blender/build_satellite.py` → 0.
- **Failure scenario:** a maintainer follows the documented recipe
  (`ORBITDECK_LOD_SCALE=… blender --background --python tools/blender/build_satellite.py`,
  `export-satellite-lod1-glb.mjs:26-28`) and rebuilds a LOD1 that visually differs from the shipped
  one — the distant view loses all detailing with no error. Blender is not installed on this machine
  and not in CI, so the export is not reproducible anywhere automated.

### P1 — The LOD1 regression suite never runs in any gate and is not even committed
- **Where:** `src/web/scripts/export-satellite-lod1-glb.test.mjs` is **untracked**
  (`git ls-files --error-unmatch` → "did not match any file(s) known to git"; `git status` → `??`),
  so it does not exist in a CI checkout at all. Even if committed it would stay invisible to vitest —
  `src/web/vite.config.ts:126` includes only `tests/unit/**` and `src/**` test files; no npm script
  and no CI job invokes it (`grep -i "export-satellite|node --test|blender" .github/` → 0), and
  `npx vitest list` finds 0 matches across its 371 files.
- **Failure scenario:** the validator's thresholds (`MAX_TRI_RATIO` etc.) rot silently; a future GLB
  regeneration ships a LOD1 that is 90 % of LOD0's triangles and nothing notices until a human runs
  `node --test` by hand — on the only machine that has the file. `src/web/README.md:23-27` documents
  the manual command; that doc line is the only coverage, and it presumes a file CI has never seen.

### P1 — `altitudeKm` in the "orbit-static" store slice defeats the no-rerender contract
- **Where:** `src/state/twinStoreHooks.ts:284` — the "static" signature includes
  `n(o.altitudeKm, 1)`, yet the engine rewrites altitude from SGP4 every tick
  (`src/sim/physicsEngine.ts:1131`). The subscription comment claims "~2 per orbit"; a real
  non-circular orbit crosses 0.1 km steps continuously.
- **Failure scenario:** every altitude step re-renders the viewer wrapper
  (`Satellite3DViewerR3F.tsx:811`), so the memoised `CanvasStage` gets a fresh `orbitStatic` object
  (`:1286`) and misses, and the non-memoed `RealisticSpaceEnvironment` (`:340`) re-runs its
  `orbitRingRadius` memo and re-declares the 128-segment ring geometry
  (`RealisticSpaceEnvironment.tsx:926`, with the file's own concession at `:640-641`). The
  ENH-01/D-34 optimization (keep per-tick data out of React) is defeated precisely on the data that
  changes most often.
- **Evidence:** direct read of both files; the twin-lead audit ranked this its #1 P1.

### P1 — Nothing degrades when the frame budget is exceeded
- **Where:** the quality tier is resolved exactly once from the GPU probe
  (`Satellite3DViewerR3F.tsx:938-941`); the frame-budget chip only changes colour
  (`FrameBudgetOverlay.tsx:145`); grep over `components/3d` for auto-demote/degrade logic: none.
- **Failure scenario:** a laptop that boots tier 2 and then throttles (battery, integrated GPU,
  thermal cap) stays tier 2 at 15 fps for the whole session — no DPR drop, no LOD floor, no
  cloud/IBL/layer fallback. The only escape is `?quality=` or a localStorage key **nothing writes**
  (doc claims a "sticky user setting" at `qualityTiers.ts:22`; only reads exist at `App.tsx:261`,
  `qualityTiers.ts:103`). CI fails on p95 over budget (`tests/e2e/perf.spec.ts:29`) but the running
  user gets no recovery path.

### P1 — The context-loss test pins a harness, not the component
- **Where:** `src/web/tests/unit/viewerContextLoss.test.ts:41-87` never imports
  `Satellite3DViewerR3F`; it defines a local `mount()` returning a cleanup. The real component
  attaches both WebGL context listeners inline in `onCreated` with no `removeEventListener`
  (`Satellite3DViewerR3F.tsx:642-655` — the only `removeEventListener` in the file is the keydown
  one at `:1082`).
- **Failure scenario:** a regression in the component's context-loss handling cannot turn this test
  red; the "unmount removes both handlers" assertion (`viewerContextLoss.test.ts:122-138`) tests a
  copy that is not verbatim (the harness cleans up; the source does not). Context loss remains an
  untested state end-to-end.

### P2 — Standard 3D-suite command is machine-flaky (evidence reproducibility)
- **Where:** `npx vitest run src/components/3d` → exit 1 with 27 fork-start timeouts on this box; the
  same suite is 509/509 green under `--no-file-parallelism` with a temp-dir override.
- **Failure scenario:** any agent or engineer treating the plain command as the gate records a false
  red (or an agent with a shorter timeout records a false green from the 4 files that did run —
  56 of 509 tests). The repo's gate docs do not mention the isolation flags.

### P2 — GLB budget exists; the 2.5 MB Earth texture set is un-gated
- **Where:** CI gates `public/models/**/*.glb` at 300 KiB and `*.onnx` at 800 KiB
  (`.github/workflows/ci.yml:410-432`). `public/textures/earth/` is 2.5 MB total
  (clouds 1,020,712 B; atmos 512,606 B; lights 410,160 B; normal 336,774 B; roughness 316,929 B) and
  fetched onto the 3D scene (`RealisticSpaceEnvironment.tsx:528-561`). Tier gating covers normal maps
  (`:551-556`) but roughness (316,929 B) loads at every tier (`:540-544`), and the procedural
  fallback for the Earth albedo/roughness (`getEarthTexture`/`getEarthRoughnessMap`, `:434-435`)
  still generates regardless — the night-lights/cloud generators ARE tier-gated (`:437-438`).
- **Failure scenario:** a texture re-export doubles the first-load payload of the 3D view (the surface
  users actually wait on) and no gate fires — while the 283 KiB GLB it dwarfs is capped. A low-end
  device on tier 0 still downloads roughness + generates the large CanvasTextures.

### P2 — No reduced-motion handling for three.js motion
- **Where:** the app-wide CSS rule (`src/web/src/index.css:214-221`) kills CSS animation/transition
  only. Nothing in `components/3d/` consults `prefers-reduced-motion` (grep: zero product hits) —
  unlike peer surfaces that do (`LandingView.tsx:13`, `SpacecraftFilm.tsx:35`, `VideoWall.tsx:16`).
  Continuous three.js motion: CinematicRig dolly (`Satellite3DViewerR3F.tsx:189-231`), FollowCam lerp
  (`:64-90`), FrameClampRig 20 s lerp (`:142-185`), ECI orbit sweep (`OrbitalMotionRig.tsx`).
- **Failure scenario:** a vestibular-sensitive operator cannot stop camera/planet motion except by
  avoiding the cinematic toggle; the in-repo precedent (VideoWall) shows the project treats this as
  in scope.

### P2 — LOD1 is a cold fetch on first far zoom
- **Where:** no `useGLTF.preload` for `GLB_LOD1_URL` anywhere; `GltfLod1Layer` mounts hidden after the
  HEAD probe resolves (`SatelliteModelGLTF.tsx:278-284`, `:625-632`), and the zoom-out Suspense
  fallback is `null` (`:630`). Worst case: probe unresolved or LOD0 mounts first and the user zooms
  past 25 units before the 180 KiB LOD1 has loaded — LOD0 is hidden, LOD1 is not yet there, the
  satellite blinks out of view for the fetch+parse window.
- **Mitigation observed:** once the probe resolves the layer mounts hidden, so the fetch usually starts
  before the first zoom — hence P2, not P1.

### P2 — Docs contradict the 300 KiB gate in three places
- `src/web/src/components/3d/README.md:233` says "800 KB CI asset-budget gate" (the GLB budget is
  300 KiB; 800 KiB is the ONNX budget, `ci.yml:431-432`).
- `src/web/src/components/3d/README.md:275` says "Keep the GLB under ~5 MB — it is served eagerly",
  ~17× looser than the real gate.
- `src/web/src/components/3d/README.md:230-239` documents regeneration as export → optimize and never
  mentions `ORBITDECK_LOD_SCALE` or the LOD1 path; `COLLABORATION.md:88-103` still claims "no LOD1"
  and prescribes weld+decimate, which `export-satellite-lod1-glb.mjs:5-21` explains cannot work on
  this asset. `COLLABORATION.md:52-54` cites a nonexistent `STATION_B_TODO.md`.
- **Failure scenario:** an author following the README ships a 4 MB GLB (README-compliant) and meets
  a red CI gate with no warning; or regenerates only LOD0 and silently orphans LOD1.

### P1 — README's "Adding a Camera Preset" recipe is code that will not compile
- **Where:** `src/web/src/components/3d/README.md:186-200` instructs adding `'payload'` to the
  `CameraPreset` union and a branch inside `setCameraPreset`. Reality: the union has no `'payload'`
  (`Satellite3DViewerR3F.tsx:103`), preset positions live in `Record<'default'|'nadir'|'solar'|'adcs'>`
  in `tuning.ts:69-77`, and `setCameraPreset` is branchless (`Satellite3DViewerR3F.tsx:1026-1041`).
- **Failure scenario:** the one onboarding recipe for the most common 3D change points at the wrong
  file and the wrong pattern; an engineer who follows it breaks `tsc -b` and must reverse-engineer the
  real layout. Same class as the budget drift above — the README is the first doc a new 3D contributor
  reads.

### P2 — Other doc drifts confirmed around the 3D twin
- `docs/g1-spacecraft-profile-spec.md:68` calls the ONNX detector set "~10 MB"; the four files total
  2,663,894 B (~2.5 MiB, verified with `du -cb`). Four-fold overstatement of an asset the 3D/anomaly
  views fetch.
- `docs/ARCHITECTURE_REDESIGN.md:116-117` says the GLTF Suspense fallback is `null`; it is a
  lightweight `GltfLoadingFallback` component (`SatelliteModelGLTF.tsx:720`).
- `src/web/src/components/3d/README.md:207` claims all procedural textures are 512²/1024²; carbon
  fibre is 128² (`proceduralTextures.ts:347-351`).
- `docs/g1-spacecraft-profile-spec.md:37` cites `Satellite3DViewerR3F.tsx:442` for `getChannel`
  usage; the call is at `:449`.
- `SatelliteModelGLTF.tsx:57,203` comments say LOD1 is "3,080 tris / 37 % / 178 KiB"; measured
  2,720 tris / 32.9 % / 179.6 KiB.

### P2 — `optimize-satellite-glb.mjs` imports an undeclared dependency
- **Where:** `src/web/scripts/optimize-satellite-glb.mjs:17` imports `meshoptimizer`, not declared in
  `src/web/package.json`; it resolves only as a transitive dependency of `@types/three` (which is
  (mis)declared under `dependencies`, not `devDependencies`).
- **Failure scenario:** a types-package refresh drops its runtime deps, or a production-only install
  prunes them — the next GLB regeneration throws `ERR_MODULE_NOT_FOUND` with nothing in the manifest
  to explain why the package was needed.

### P2 — LOD1 node set already diverges from LOD0 with no test comparing them
- **Where:** LOD1 = LOD0 + 22 nodes, 0 removals (verified by JSON-chunk parse). No test compares the
  two GLBs' node sets; `gltfPipeline.test.ts:381-436` asserts only "12 names present, fewer triangles".
- **Failure scenario:** the next detailing pass adds a node LOD1-only again (as `9e13d3e9` did);
  anything keyed by node name behaves differently at distance with no failing test — the exact
  "two copies, silent divergence" shape the W104 parity test's own header warns about.

### P2 — Frame-rate collapse has no automatic recovery; mode overlays keep animating at 1 Hz
- **Where:** no auto-demotion anywhere in `components/3d` (grep for demote/degrade: zero product hits);
  the frame-budget probe measures p50/p95 but nothing consumes it to change tier. Simultaneously the
  always-on overlays re-render on their own timers under load: `HotspotPins` (~10 Hz telemetry
  store), `RwStatusBar`, `AttitudeCompass` (`Satellite3DViewerR3F.tsx:332-447`), each a `React.memo`
  leaf but still a DOM commit per update.
- **Failure scenario:** a tier-2 laptop hits 20 fps; the UI stays at full detail forever (recovery
  only via `?quality=` or localStorage, undiscoverable for demo users), and the per-tick HUD commits
  add to the same main thread that is already missing frames. A "safe" tier exists but is only
  reachable by a user who knows the URL parameter.

### P2 — No pause control on the orbit speed; replay pause doesn't freeze the ECI rig
- **Where:** speed options are `[1, 60, 300, 900]` only (`tuning.ts:37-46`; select at
  `Satellite3DViewerR3F.tsx:1160-1172`). `OrbitalMotionRig` integrates
  `theta += delta * timeCompression / period` unconditionally (`OrbitalMotionRig.tsx:148-152`) and
  has no paused/isLive input; replay seek commits a frozen state (`twinStore.ts:1016-1023`) the
  Earth and telemetry follow, but the ECI satellite keeps sweeping its ring.
- **Failure scenario:** an operator seeking through a replay to inspect a static attitude gets a
  satellite that keeps orbiting at 60–900× while the telemetry it depicts is paused — the visual
  says motion, the data says frozen.

### P2 — The "sticky" quality override has no writer; LOD1 unreachable in LVLH; three redundant LOD probes
- Speed/tier family, verified in the twin-lead pass: `localStorage.orbitdeck.quality` is only ever
  read (`App.tsx:261`, `qualityTiers.ts:103` — no `setItem` anywhere), so non-developers cannot
  choose reduced/safe quality. LOD1 can never render in the default LVLH frame at all: threshold 25
  (`satelliteGltfPipeline.ts:49`) exceeds the LVLH zoom cap 14 (`tuning.ts:84`), so the 8,266-tri
  hero model always draws up close and the 180 KiB LOD1 is dead weight outside ECI. And three LOD
  `useFrame` callbacks each recompute the same camera distance every frame
  (`SatelliteModelGLTF.tsx:179-189`, `:222-230`, `:613-618`) — correct but redundant.
- **Failure scenario:** (a) a low-end user cannot opt into the cheaper tier; (b) a tier-0 device
  still renders the hero model in every close-up; (c) three distance probes × 60 Hz is measurable
  but small — the value is that a single shared probe would remove a class of drift bugs.

### P2 — Canvas a11y: interactive surface labelled `role="img"`; 2 Hz `aria-live` chip
- The R3F canvas is a drag-orbit/zoom/click surface (`onSelect('Satellite')`,
  `Satellite3DViewerR3F.tsx:621`) presented to AT as a static image (`role="img"`,
  `aria-label="3D satellite digital twin viewport"`, `:616-617`); the toolbar is properly labelled,
  the GL surface itself is not described as interactive or as to what it currently renders. And
  under `?perf=1` the frame-budget chip (`role="status" aria-live="polite"`,
  `FrameBudgetOverlay.tsx:163-169`) rebuilds its label every 500 ms — a queued screen-reader
  announcement every half second for as long as the overlay is on.
- **Failure scenario:** screen-reader users get either an unnamed "image" where they could
  manipulate the twin, or (perf mode) an endless polite-announcement stream. Dev/CI-only for the
  chip; the canvas label affects everyone.

### P2 — No Escape/cancel binding for the viewer's popover or flyover
- The keymap binds `1-4/t/w/f/c` only (`viewerKeymap.ts:76-89`); the shortcuts disclosure popover
  (`<details>`, `Satellite3DViewerR3F.tsx:1217-1219`) has no Escape-to-close handler, and a
  cinematic started with `C` cancels only with `C`. The MCC chrome owns Escape elsewhere
  (`AlarmHistoryModal.tsx:126`, `WindowFrame.tsx:215`), so this is a local gap in the same app.
- **Failure scenario:** a keyboard-only operator who opens the disclosure cannot dismiss it without
  tabbing out; Escape — the conventional cancel — does nothing.

### P3 — Keymap fires without viewer focus (noted, deliberately low)
- Document-level `keydown` (`Satellite3DViewerR3F.tsx:1069-1083`) with a typing-surface guard but no
  focus scoping; `t/w/f/c/1-4` toggles the viewer while the user is driving another console control.
  The module documents this as deliberate (`:1043-1053`); residual risk only.

### P3 — Renderer parity parser tolerates a prefix-collision regression
- `parseRendererBoundNames` accepts any `StartsWith("X")` as satisfying X; replacing `case "DISH"`
  with `StartsWith("DISH")` would still pass parity while binding `DISH_GIMBAL` first at runtime.
- The parity test's canonical `EXPECTED_W104_NODES` is itself another copy; if it and copy 1 drift
  together, only `gltfPipeline.test.ts` catches it for LOD0.

---

## What checked out (verified, no finding)

- CI asset gate is real and correctly split: GLB ≤ 300 KiB (satellite.glb 289,656 B — 11.1 KiB
  headroom; satellite-lod1.glb 183,892 B), ONNX ≤ 800 KiB (`.github/workflows/ci.yml:410-432`).
- LOD chain is real: HEAD probe → GLB LOD1 → procedural proxy fallback with its own error boundary
  and inner Suspense (`SatelliteModelGLTF.tsx:625-632`); swap helpers allocation-free and pinned
  (`showLod0At`/`showLod1At`, `satelliteGltfPipeline.ts:459-477`; boundary + NaN semantics pinned in
  `satelliteModelFrameContract.test.ts:370-398`).
- Frame-loop allocation contracts cover the GLTF model's `useFrame` too
  (`satelliteModelFrameContract.test.ts:1-30`), with anti-vacuity sentinels.
- Keyboard grammar is pure, unit-tested, typing-surface- and modifier-guarded (`viewerKeymap.ts`).
- WebGL context loss/restore handled with a remount generation bump
  (`Satellite3DViewerR3F.tsx:642-663`, `:1085-1100`).
- A11y on the viewer is substantial: `role="img"` + label on the Canvas, toolbar `aria-pressed`/
  `aria-label`, `role="status"` live regions, the frame-budget chip's full sentence-grammar
  `aria-label` (FrameBudgetOverlay.tsx:147-161).
- e2e perf gate exists and is honest about degradation (`tests/e2e/perf.spec.ts` — p95 budget,
  `budgetEvaluated` acknowledgement, runs via `npm run e2e:ci` in CI).
- W104: all known declarations agree today; both GLBs bind all 12 names exactly once; manifest
  node list equals the GLB node set.

---

## Top 5

1. **P0-class** Thermal toggle is a one-way latch on the production (GLB) path: after `T`, `T`
   the bus and radiator stay FLIR-painted until remount —
   [SatelliteModelGLTF.tsx:559](src/web/src/components/3d/SatelliteModelGLTF.tsx:559) (no `else`)
   vs the restore branch the procedural sibling has at
   [SatelliteModel.tsx:629](src/web/src/components/3d/SatelliteModel.tsx:629).
2. **P1** LOD swap at 25 units drops thermal, wireframe and fault-tint rendering (fires every ECI
   switch, ~94 units) — [SatelliteModelGLTF.tsx:167](src/web/src/components/3d/SatelliteModelGLTF.tsx:167)
   (LOD1 layers) vs [:336](src/web/src/components/3d/SatelliteModelGLTF.tsx:336) (LOD0-only shading).
3. **P1** W104 contract has ~12 declarations; the parity test reads 5, leaving six unread (two of them
   live Unity gates) — [w104ContractParity.test.ts:4](src/web/tests/unit/w104ContractParity.test.ts:4),
   e.g. [SrdSceneSmokeGate.cs:53](unity-srd-viewer/Assets/Editor/SceneBuilder/SrdSceneSmokeGate.cs:53).
4. **P1** LOD1 is not reproducible: its 22 detailing nodes exist in no source file, the export needs
   Blender (absent from CI), and the LOD1 validator test never runs — [satellite-lod1.glb](src/web/public/models/satellite/satellite-lod1.glb)
   vs [build_satellite.py:619](tools/blender/build_satellite.py:619) and
   [vite.config.ts:126](src/web/vite.config.ts:126).
5. **P1** `altitudeKm` in the "static" store slice defeats the no-rerender contract and rebuilds the
   Earth orbit ring continuously — [twinStoreHooks.ts:284](src/web/src/state/twinStoreHooks.ts:284)
   vs [RealisticSpaceEnvironment.tsx:926](src/web/src/components/3d/RealisticSpaceEnvironment.tsx:926).

## Deliberately left out

- **Fixing anything** — Wave 1 is read-only by instruction; every finding above is report-only.
- **Unity-side verification** — no batchmode/EditMode gate was executed (no Unity run in this wave);
  the Unity copies were verified by source parse only.
- **`docs/audits/` and `src/models/twin/shared/`** — excluded by the standing constraint.
- **Re-running the Blender export** — Blender is not installed on this machine, so LOD1
  reproducibility is proven by absence-of-source, not by a fresh build.
- **The user's ~184 uncommitted redesign files** — read around, never touched, never reverted.
- **CI-e2e execution** — the Playwright perf spec was audited by source, not run (no gateway/server
  stack in this session).
- **ConstellationFleetView / GroundStationBeams / GuidanceVectors internals** — only touched where
  they intersect LOD, keymap or budget; a full pass on each is a separate wave.
- **The twin-lead's four unverified items** — three.js matrix cost for hidden LOD layers, GPU-probe
  accuracy on real drivers, the (currently unreachable) dual-viewer geometry hazard, and heap-trend
  soak — were left unranked rather than asserted; each needs a runtime harness or real device.
- **INDEPENDENT REVIEW** — an od-reviewer pass over this report was requested; see
  `review-3d.md` in the shared notes folder for its verdicts. Findings it refutes should be struck
  before any fix wave acts on them.