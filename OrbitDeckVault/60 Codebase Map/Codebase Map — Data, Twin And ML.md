---
tags: [codebase-map, architecture, ml, telemetry, anomaly-detection]
updated: 2026-09-21
---

# Codebase Map — Data, Twin And ML

> The browser's side of the product: a 6-DOF physics model in a worker, a module-singleton store fanning snapshots out to React, a procedural + GLB 3D twin, and four ONNX IsolationForest anomaly detectors. Verified 2026-09-21.

## 1 · Physics

`physicsEngine.ts:57 SatelliteDigitalTwin.update(dtSeconds = 0.1)` (`:638`) computes per tick:

```
SGP4 lat/lon/alt/velocity        :652-673   fallback groundTrackLatitudeDeg,
                                            lon rate = 360/T − 360/86400
eclipse from solar beta          :700-721   vs Earth angular radius
JB2008 density proxy              :720
wing incidence from beta          :729-737
pass countdowns + look angles     :741-796   2 full forEach passes / tick
RF link budget vs slant range     :804-814
4 fault ramps + recovery tails    :848-951, :396-454
thermal node relaxation, τ = 20 s :959-975
small-angle attitude + P-loop     :986-1020  orbital disturbance
load-side power + SOC integration :1038-1065
health                            :1070-1072
```

**Units** km, °, °/s, A, V, W, Wh, bar, °C, dBm, kg, s. **Frames**: ECI-ish lat/lon/alt plus a LVLH attitude triple stored as Euler with X=pitch, Y=yaw, Z=roll (`:227-235`). No quaternions are propagated — `targetQuat`/`estimatedQuat` (`:233-234`) are static seeds.

**Assumed rather than declared** — these constants are load-bearing and undocumented at the point of use: 1361 W/m² (`:817`), 28.12 V bus (`:276`), 14.8 V pack (`:47`), 105 W base load (`:45`), 0.93 A/cell (`:48`), 20 Ah (`:280`), the −20…+100 °C FLIR window hard-coded as `(-20)/120` (`proceduralTextures.ts:1276`), the SAA band (`physicsEngine.ts:676`), 15°/hour sun drift (`RealisticSpaceEnvironment.tsx:203`), `EARTH_RADIUS_KM = 6371` and `SCENE_EARTH_RADIUS = 36` (`tuning.ts:71-72`).

`THRESHOLDS` (`:27-28`) is documented as the "single source of truth" for engine, FOD rulebook and co-pilot output. It is not: the alarm handlers use different numbers than the constants, and two independent consumers use independent literals. See [[Codebase Map — Defect Register]] D-19.

## 2 · Store map

| store | owns | public API | subscription | mutation ordering |
|---|---|---|---|---|
| `twinStore.ts:91` | snapshot `{version, state, alarms, history, isLive, playbackIndex}`, ring buffer, journal, scenario/AAR, host/follow | `subscribe:405`, `subscribeThrottled:411`, `getSnapshot:434`, `startTicker:452`, `injectFault:583`, `executeCommand:571` | 13 hooks; `useTwinStateRef:347` gives a ref with **zero renders** | `ingestSnapshot:354` → ring push → 1 Hz history → `commit:440`, per-listener try/catch; `frameCoalescedSubscribe` folds to ≤1 rAF |
| `missionClock.ts:218` | TET/MET/T−, phase, hold ledger | `subscribe:230`, `startMission/startCountdown/hold/resume/markLiftoff/setPhase/reset` | `hooks/useMissionClock.ts:39` | pure `advanceClock:127`, 1 Hz ref-counted driver `:389`, `sameTick:200` gate, **token-wrapped subs** `:230-241` |
| `pollSequencer.ts:268` | GO/NO-GO round state | `subscribe:274`, `startPoll/respond/autoRespondNext/abortPoll/resetPoll/isAllGo` | `usePollSequencer.ts:16` | pure reducers return the same object; `apply:309` notifies only on identity change; mulberry32 seeded by `roundId` |
| `windowManager.ts:748` | windows, z-order, per-desk stash, viewport, persistence | `subscribe:763` + 20 actions, `saveToStorage:934`/`loadFromStorage:956` | `WindowManagerShell.tsx:201` | pure ops `:176-565` → identity-gated `apply:1012` |
| `trendRecorder.ts:262` | 9 × `TrendRing`, 1800 samples @ 1 Hz | `ingestSnapshot:273`, `getSeries:344`, `stats:355`, `startTrendRecorder:428` | `useTrendRecorder.ts:33` | dedupe on newest frame timestamp (`:294`); allocation-free push |
| `telemetryStore.ts:45` | kp / xray / solarWind / f107 / tles @ 5 s | zustand selectors, `refreshTelemetrySnapshot:82` | `SatelliteModel.tsx:458` | in-flight guard `:83`, `version` bump forces null→value renders |
| `modalStore.ts:54` | 17 modal flags + fork preselect | `openModal/closeModal/toggleModal/isModalOpen:71` | App, ModalLayer, ModalChrome, MissionHeader | zustand, no-op short-circuit `:57` |

**Store convention:** pure reducer returning the *same* object for a no-op, module-singleton class with `Set<Listener>` + `subscribe`/`getSnapshot`, a `version`-bumped snapshot, actions delegate then `apply()`, jsdom-safe try/catch around `localStorage`, and tests drive `nowMs` directly.

**Known trap:** raw-function `Set` subscriptions in `twinStore.ts:405`, `windowManager.ts:763`, `pollSequencer.ts:274`, `trendRecorder.ts:384` collapse two components sharing one module-level callback into a single entry, so the first unsubscribe silently kills the other's feed. `missionClock` already fixed exactly this with tokens (`:230-241`, tested at `missionClock.test.ts:411-424`); the other four did not.

## 3 · 3D scene

An R3F `<Canvas>` (`Satellite3DViewerR3F.tsx`) painting a procedural **and** a GLB satellite over a textured Earth with live sun/terminator, ground-station footprint discs, guidance arrows and command-echo pulses. A one-shot GPU probe (`gpuCapabilities.ts`) selects one of three quality tiers (`qualityTiers.ts:62,79,91` → star counts 1500/800/400).

| object | file:line | cost |
|---|---|---|
| Earth globe, r=36, 64×64, albedo+roughness+normal+city lights | `RealisticSpaceEnvironment.tsx:520-535` | 5 NASA 2K textures (`:272-304`) + procedural fallbacks |
| Cloud shell + Rayleigh limb (BackSide custom GLSL) | `:538-594` | +8.3k tris transparent overdraw, 1 shader |
| Sun key/fill/ambient + glare sprite | `:475-496` | 1× 1024² texture |
| ECI orbit ring, tilt = π/2 − i | `:503-513` | 256 tris |
| Footprint discs ×15, one shared `CircleGeometry` | `GroundStationCones.tsx:181-199` | 15 draws, 1 geometry, 15 stations from `data/groundStations.ts:50` |
| Procedural satellite, ~45 primitives | `SatelliteModel.tsx:474-873` | ~6 CanvasTextures, 10 materials |
| GLB satellite, cloned scene, materials re-skinned by name | `SatelliteModelGLTF.tsx:162-281` | 283 KB asset `(unverified)` |
| Guidance arrows (6 `ArrowHelper`), command-echo rings | `GuidanceVectors.tsx:44-56`, `CommandEchoLayer.tsx:65-81` | 12 geometries; **one geometry + material + pointLight per echo** |
| PMREM IBL environment | `proceduralTextures.ts:1392-1458` | 1 render target per renderer, **never disposed** |

**Convention for new 3D objects:** mount inside `OrbitalMotionRig`'s children if it rides the spacecraft, inside `earthSpinRef`'s group if it is a geographic feature (`Satellite3DViewerR3F.tsx:355`). Read live data only through `stateRef.current` inside `useFrame`, never as a prop. Hoist colours and tuning to `tuning.ts`, use `texUnitVector` for every lat/lon→scene conversion, share geometries and dispose them, keep hooks above the tier guard and return `null` below it, and never call `Date.now()`/`Math.random()` in a frame loop — accumulate phase instead (`:339-341`).

## 4 · Data assets

| file | holds | loaded by | provenance |
|---|---|---|---|
| `data/channelCatalog.ts` | 34 MCC channels + 31 twin extractors | `ConsoleLayout`, `trendRecorder`, `stripMath` | authored |
| `data/groundStations.ts` | 15 stations, 4 agencies | 11 importers incl. `sim/groundStationSeed.ts:19`, `utils/passLut.ts:18` | authored |
| `data/mccCoastlines.ts` | 20 closed rings, 350 `[lon,lat]` | ground wall | authored; vertex count verified exact |
| `data/mlTrainedModelsMetadata.json` | 4 detectors × scaler/threshold/normalisation/eval + ONNX digests, 3,092 lines | `mlAnomalyDetectorService.ts`, `MLAnomalyMonitorModal`, `server.ts:3239`, `onnxDeployedDigests.test.ts` | generated |
| `data/pslv-c59.json` | 10-scenario campaign | `CampaignRunner.tsx:8`, `MissionTimeline.tsx:6` | generated from YAML, pinned only by parity test |
| `data/vault-snapshot/*.md` (5) | research notes compiled into the SPA | `VaultViewerModal.tsx:10-14` via `?raw` | copied by `scripts/copy-vault-docs.mjs` |
| `src/models/ml/*.joblib`, `onnx/*.onnx` | 4 scaler+IsolationForest bundles | training-side / browser respectively | generated |
| `src/models/twin/*` | C++ twin + `extern "C"` FFI facade + 33-CHECK harness | **no JS consumer** (MATLAB Production Server roadmap) | authored |

## 5 · ML pipeline

`train_on_real_data.py`: `load_telemanom()` (`:141`) reads 82 `train/*.npy` channels (count verified), takes col 0, z-normalises per channel (`:162`), chunk-mean decimates to 4,000 rows. `featurize()` (`:96`) builds 26 dims; `load_opssat()` (`:178`) adds 20,000 rows to ADCS only. `train_subsystem()` (`:198`) fits `StandardScaler` + `IsolationForest(n_estimators=100, contamination=0.03, random_state=42)`. `export_onnx()` (`:233`) pipelines through skl2onnx with `score_samples` enabled, then re-checks parity with onnxruntime on **100 real featurised rows** at `1e-5`. `evaluate_subsystem()` (`:305`) scores the labeled **test** split.

Discovery is **not** dynamic: `mlAnomalyDetectorService.ts:267-272` hard-codes the four filenames rather than reading `subsystems[sub].onnxPath`.

## 6 · Model ↔ metadata parity — verified independently

Digest parity genuinely holds. For each of the four detectors, `onnx.deployedDigests` matches the SHA-256 of both `src/models/ml/onnx/*.onnx` **and** `src/web/public/models/onnx/*.onnx`, declared byte sizes match actual bytes, `featuresCount: 26` matches the graph input dim, output names match onnxruntime's, opset matches `target_opset={"":17,"ai.onnx.ml":3}`, `threshold == evaluation.thresholdUsed`, the 82 `trainedChannel` records verify 82/82 against real `.npy` shapes, and `featurize()` (`:100-123`) maps index-for-index onto `buildFeatures()` (`:509-527`) — 18 real dims plus 8 zero pads, matching 8 trailing `scaler_mean=0.0`/`scaler_scale=1.0`. The CI gate is real: `tools/sync_onnx_to_public.py --check` passes, wired at `ci.yml:291`.

**But byte parity is not semantic correctness.** Two defects sit underneath it, and neither is caught by any test:

**(a) Zero-variance channels break normalisation.** `ADCS / A-1` and `SENSOR_SOLAR / R-1` both carry `mean 0.999`, `std 1.1102230246251565e-16` — the channels are *perfectly constant* in the training data, and 1.11e-16 is the float subtraction residue. The loader guard is `Number.isFinite(c.std) && c.std > 0` (`:165`, applied at `:496`), which **passes** for a denormal-small std. The browser then computes `(v − 0.999) / (1.1102e-16 + 1e-9)` (`:500`), so a nominal 1.2 A reaction-wheel current becomes a z-score of order 10⁸ and the detector reads maximally anomalous regardless of physics. 15 of 82 trained channels are zero-variance and 32,493 / 211,125 training rows (15.4 %) come from them, so this is not one stray column — two of those fifteen simply have a std that is tiny instead of exactly zero, and those are the two that slip through.

**(b) POWER_EPS metrics are internally inconsistent.** `datasets/raw/nasa_telemanom_labeled_anomalies.csv` has **two conflicting `P-2` rows**. `evaluate_subsystem` iterates rows (`:326`) so both feed `pointLevel`, but writes `per_channel[chan]` by key (`:366`) so the first is silently overwritten. Measured: Σ`perChannel` TP/FP = 4,596 / 16,182 against `pointLevel` 5,822 / 17,952; Σ labeledEvents 33 vs 34; Σ detected 29 vs 30. All other arithmetic in all four subsystems verifies to 1e-9.

**(c) Provenance governance.** `datasets/LICENSE_NOTE.md` correctly flags the CC BY-NC-SA vs CC BY 4.0 conflict on "The OPS-SAT case" imagery and forbids commercial use; `provenance.yaml` records role/source/license per corpus; `convert_esaadb.py` refuses pickle from Zenodo archives. But `.gitignore:17` ignores `datasets/` wholesale, so the license note, the provenance file and the labels CSV that the published metrics depend on are **not in version control** — `git ls-files datasets/` returns nothing. The diligence artifact exists only on this workstation.

## 7 · Conventions

Read twin state from snapshots only; every twin access goes through `getTwinTransport()`, never `SatelliteDigitalTwin` directly (`twinTransport.ts:2-3`). Services never import a store — they hand data *to* `twinStore`. One file per service in `services/`, module-scope singleton plus named pure helpers for the testable core. Relative `/api/...` paths with `API_BASE = ''`; anything on `/api` authenticates through `getApiToken()` and clears on 401/403. Lazy-import anything pulling three.js or charts so the entry chunk stays inside budget.

Related: [[Codebase Map — System Overview]] §4, [[Codebase Map — Defect Register]] D-09 … D-20, [[MOC - Anomaly Detection & ML]].
