---
tags: [audit, codebase-map, models, ml, twin]
scope: src/models/ml/ + src/models/twin/
verifiedAt: 2026-09-23
head: 52824ac
---

# Models Folder Audit 2026-09-23 (F8)

Read-only audit of the ML training pipeline (`src/models/ml/`) and the C++ compiled twin (`src/models/twin/`), verified against HEAD `52824ac`. Prior catalogs (Issue Catalog 2026-09-05, Comprehensive Analysis 2026-09-05) only cited where re-verified below.

## 0. Map of the pipeline (as verified)

- `src/models/ml/train_on_real_data.py` (646 lines): loads NASA Telemanom train/test .npy + labels CSV + OPS-SAT-AD segments.csv; per-channel z-normalization → chunk-mean decimation (MLF-7) → 26-dim featurize → StandardScaler+IsolationForest(100, contamination=0.03, random_state=42) → joblib + skl2onnx export with 100-row numeric parity check (tol 1e-5) → metadata JSON → `tools/sync_onnx_to_public.py` digest sync.
- Artifacts: 4 joblib bundles (`detector_{adcs,power_eps,sensor_solar,thermal}.joblib`, tracked in git), 4 ONNX files under `onnx/` (627–713 KB), mirrored byte-identically to `src/web/public/models/onnx/` with SHA256 digests in `src/web/src/data/mlTrainedModelsMetadata.json` → `onnx.deployedDigests` (verified present: ADCS 642,322 B, sha256 93b8ef80…).
- Consumer: `src/web/src/services/mlInference.worker.ts` (ONNX Runtime Web WASM, session cache, batch protocol, label-domain probe). Protocol contract in `src/web/src/services/mlWorkerProtocol.ts:29-31` mirrors `featurize()` ordering.
- Twin: `orbitdeck_twin_model.{h,cpp}` — extern "C" facade + `OrbitDeck::SatelliteTwinEngine`; Euler 100 Hz; J2 declared unused; wheel speeds telecommand-only. `verify_twin.cpp` = 34 CHECK() assertions across gates G1–G5, registered as CTest (`CMakeLists.txt:44-46`). No JS consumer yet; README:45 names `apps/web/src/sim/physicsEngine.ts` as pilot authority.

## 1. ISSUES & REQUIRED FIXES

### I-1 — SENSOR_SOLAR "recall 29/30" headline masks near-zero point-level precision (accuracy/claims)
- Severity: High | Priority: P1 | Effort: 0.5 d | Deps: none
- Evidence: `src/web/src/data/mlTrainedModelsMetadata.json` — SENSOR_SOLAR point-level precision **0.418**, recall 0.812; event-level precision **0.164** (29/30 events detected but 146 predicted runs → 9.4 FP/event). ADCS is worse: point precision **0.025**, recall 0.035; event recall 11/17. The 29/30 event-recall claim is true but cherry-picks the friendliest metric. The event-level recall definition (any predicted point inside the labeled interval, tolerance 0, gap-merge 3 — `train_on_real_data.py:416-418, 361-364`) is generous; with FP rates this high, "detected" is weak evidence.
- Fix: publish PR-AUC and per-metric gates per detector (already computed, `pointLevel.prAuc` exists but is not surfaced anywhere user-facing or gated in CI).

### I-2 — No class-imbalance handling beyond a global contamination constant (bug-adjacent)
- Severity: High | Priority: P1 | Effort: 1–2 d | Deps: I-1
- Evidence: `train_on_real_data.py:253` — `contamination=0.03` for all four detectors; threshold is a train-score percentile (`:261`). Anomalous points in the test splits are <1% of points (e.g. THERMAL point recall 0.098 vs event recall 0.87 — the model flags broad runs, hitting the event but missing most points). There is no per-subsystem calibration, no threshold sweep on a held-out labeled split (the test split is used both to pick nothing and to report — threshold comes from train contamination prior, `:257-262`, so no leakage, but also no optimization).
- Fix: threshold sweep maximizing F_beta (β≈2) per subsystem on a labeled validation subset, or systematic per-detector contamination; persist `thresholdTuned` flag in metadata.

### I-3 — featurize() is O(n²) in training and O(n) per timestep in browser — perf
- Severity: Medium | Priority: P2 | Effort: 1 d | Deps: none
- Evidence: `train_on_real_data.py:96-124` — inner loop recomputes `series[:t+1]` slices and windows each t (rolling mean/std/min/max re-derived per step). With ~200k decimated rows total across detectors this is the dominant train cost; a cumulative-sum/rolling implementation would cut it ~10–50×. The same contract must be replicated in JS (`mlWorkerProtocol.ts:29`), so any change must stay a documented mirror change.
- Also: `load_labels()` is re-read per subsystem (called inside `evaluate_subsystem`, `train_on_real_data.py:375`) — 4× CSV parse + full validation per run; hoist to main().

### I-4 — Metadata is machine-readable but generate_health.cjs does NOT consume it (fact-check gap)
- Severity: Medium | Priority: P2 | Effort: 0.5 d | Deps: none
- Evidence: `tools/generate_health.cjs:157-177` reads only largest `.glb`/`.onnx` under `src/web/public/models`; it never reads `mlTrainedModelsMetadata.json`. The recall/precision claims ARE machine-readable (structured JSON with `pointLevel`/`eventLevel`/`parityPass`), and digests are CI-gated via `python tools/sync_onnx_to_public.py --check` (`train_on_real_data.py:14`) plus a unit test (`src/web/tests/unit/onnxDeployedDigests.test.ts` exists). But no tool cross-checks the metadata metrics against a fresh run — `retrainedOn` is `2026-09-05` and `computedAt` fields are stale by 18 days with no freshness gate.
- Fix: extend generate_health.cjs (or a new tool) to assert `subsystems[*].evaluation.pointLevel` against committed values and flag `computedAt` older than N days.

### I-5 — Non-deterministic metadata fields (reproducibility)
- Severity: Medium | Priority: P2 | Effort: 0.25 d | Deps: none
- Evidence: `train_on_real_data.py:495` — `computedAt` uses `datetime.now()`; `:521` `retrainedOn` uses `date.today()`. Training itself is deterministic (fixed `random_state=42` at `:253`, sorted directory iteration `:204`, decimation is pure arithmetic), so the only drift is timestamps — but that defeats byte-diffing the metadata between runs. convert_esaadb.py IS deterministic (sorted listing `:140,164`, fixed truncation `[:50]`, no RNG/timestamps except none) — verified no nondeterminism there.
- Fix: make timestamps injectable (`--as-of` flag) or move them out of the diff path.

### I-6 — convert_esaadb.py only converts the first member of each zip, silently (data loss)
- Severity: Medium | Priority: P2 | Effort: 0.25 d | Deps: none
- Evidence: `convert_esaadb.py:102-106` — `inner = [n for n in zf.namelist() ...]; data = zf.read(inner[0])`. Multi-member archives silently drop members 2..n with no manifest note (manifest only records converted rows). Same at `:169-173` for telecommands, where a skipped zip also doesn't appear in `failed`. Manifest lacks a count of zips seen vs converted, so completeness is unverifiable.
- Fix: iterate all members (or assert 1 member per zip) and record `seenZips` in the manifest.

### I-7 — ONNX export failure is swallowed; joblib stays truth but web already deployed (error handling)
- Severity: Medium | Priority: P3 | Effort: 0.25 d | Deps: none
- Evidence: `train_on_real_data.py:339-341` — `except Exception` prints and returns None; metadata gets no `onnx[subsystem]` entry but the (possibly stale) ONNX file on disk and deployed copy remain. A stale ONNX that no longer matches the retrained joblib would still pass digest sync (which only compares src/models vs public copies, not vs the joblib). Similarly the auto-sync failure is a print-only warning (`:639-641`).
- Fix: on export failure, delete/quarantine the stale onnx file and fail the run; make sync return a hard error when parity-verified bytes exist but sync fails.

### I-8 — Architecture: no JS consumer for the C++ twin; least-cost bridge shape
- Severity: Medium (roadblock for twin ROI) | Priority: P2 | Effort: 2–5 d | Deps: CMake/CI
- Evidence: `README.md:10-14` — MPS path unlicensed (`Startup Tier $3,500/yr`); compiled path consumed via "gRPC/ctypes" but no binding exists; the pilot authority remains `apps/web/src/sim/physicsEngine.ts` (`README.md:45`). The extern "C" facade + standard-layout PODs (`orbitdeck_twin_model.h:110-130`, static_asserts `orbitdeck_twin_model.cpp:24-32`) were designed exactly for FFI, so the least costly bridge is **a thin N-API/node-addon C++ shim compiled by the same CMakeLists into `orbitdeck_twin.node`** (ctypes is Python-only; a server-side gRPC adds an extra process + serialization for a 100 Hz stepper). For the browser, a WASM build of the same TU via Emscripten reuses everything.
- Wire-up missing pieces: (a) `target_link_libraries` + `add_library(... MODULE)` node target in CMakeLists.txt; (b) struct serialization (PODs → JS objects) — layout is fixed and documented so it is mechanical; (c) a determinism cross-test: run the same G4 scenario in JS physicsEngine.ts and the addon, diff output vectors (the FNV-1a harness in `verify_twin.cpp:86-114` gives the exact recipe); (d) for MPS later: a MATLAB function wrapper calling the facade, deployed as a `.ctf` — but that requires the license, hence compiled-first.

### I-9 — Model supply-chain: joblib bundles are pickle and are git-tracked (security)
- Severity: Medium | Priority: P3 | Effort: 0.5 d | Deps: none
- Evidence: `joblib.dump` (`train_on_real_data.py:256`) uses pickle under the hood; 4 `.joblib` files are committed (`git ls-files` verified). Loading happens in `--eval-only` (`:568`). Pickle refusal discipline exists for ESA data (C5, `convert_esaadb.py:61-79` — good), but the same class of risk applies to anyone loading the joblibs after any repo compromise. ONNX exports (the deployable artifacts) are protobuf and not executable — good. Low realistic risk since artifacts are self-produced, but note it and pin/verify scikit-learn+skl2onnx versions in a lockfile (none found in the folder; parity result `parityMaxAbsDiff≈1.4e-7` is version-sensitive, see `train_on_real_data.py:313-316` comment "validated on skl2onnx 1.20 / scikit-learn 1.8").

### I-10 — Twin: `orbitdeck_twin_init` has no failure path / no OOM guard; `ExecuteTelecommand` accepts null (code quality)
- Severity: Low | Priority: P3 | Effort: 0.25 d
- Evidence: `orbitdeck_twin_model.cpp:160-162` — `new` may throw across the C ABI (should be `noexcept` with a null return via `new (std::nothrow)`); `:188-190` — `ExecuteTelecommand(nullptr)` reaches `std::strcmp(nullptr,...)` → UB, unlike every other facade function which null-checks the handle but not the string. `verify_twin.cpp` does not test a null command string.
- Also `Step()` is not marked `noexcept`/`const`-safe issues none; minor.

### I-11 — Twin fidelity gaps are honestly documented but SoC integration is dimensionally odd (tech debt)
- Severity: Low | Priority: P4
- Evidence: `orbitdeck_twin_model.cpp:121-122` — `net_power/3600 * dt * 0.5`: W→Wh conversion assumes hours but dt is seconds; the 0.5 fudge factor is unexplained (README:43 states the formula). With zero load/panel it is exactly conserved (verified G1 assertion `verify_twin.cpp:142`), so it is inert, but any future panel model will inherit the broken units. J2 declared-unused (`orbitdeck_twin_model.h:171-173`), RK4 not implemented, wheel dynamics not integrated — all honestly flagged (README:36-45, good practice).

## 2. ENHANCEMENTS & MODIFICATIONS

- E-1 — Surface PR-AUC + event-level precision in the ML modal and health report (P1, 0.5 d). Data already in metadata (`pointLevel.prAuc`); prevents I-1-style cherry-picking.
- E-2 — Dataset integrity: record SHA256 of `nasa_telemanom_labeled_anomalies.csv`, each train/test .npy and `segments.csv` into metadata (`MLF-5` records file paths/rows at `train_on_real_data.py:219-224` but no hashes). Adds artifact provenance; ~0.5 d.
- E-3 — CI gate for model artifacts: run `python tools/sync_onnx_to_public.py --check` (exists) + `--eval-only` refresh (exists, `train_on_real_data.py:509-587`) on schedule, diffing evaluation numbers; alerts on drift without retraining. ~1 d.
- E-4 — ONNX opset pinned at 17/ai.onnx.ml 3 (`train_on_real_data.py:300`) — good; add INT8/float16 quantization exploration (onnxruntime quantizer) to shrink 627–713 KB files; parity harness already exists to validate (extend tolerance report per-quantized model). ~1 d, trade-off: possible accuracy loss, keep float32 as default.
- E-5 — Replace per-timestep featurize with vectorized rolling ops (fixes I-3) while keeping the JS mirror contract and adding a golden-vector test shared by Python and JS (`tests/unit/mlWorkerProtocol.test.ts` already guards MAX_FEATURES drift — extend to full feature vector).
- E-6 — convert_esaadb: iterate all zip members + add `seenZips`/`skipped` to manifest (I-6).
- E-7 — Make verify_twin's measured values (i_fault 2.9704 A, temp 71.6 °C) emitted to a machine-readable stdout/JSON block so generate_health.cjs can ingest twin-gate numbers like it does vitest counts (`tools/generate_health.cjs:58-70` pattern).

## 3. ADVANCED FEATURES

- A-1 — C++ twin ↔ JS engine determinism-delta dashboard (Effort 3–5 d). Both engines run the same scripted scenario (G4 fault + telecommand); compare per-step snapshots; display max|Δ| per field. verify_twin's snapshot()/FNV-1a (`verify_twin.cpp:100-114, 86-98`) is the reference serialization; once the N-API bridge (I-8) lands this is a small worker + UI panel. Highest-value use of the 34-assertion harness.
- A-2 — MATLAB Production Server bridge design (Effort 2 d design + license). Wrap the extern "C" facade in a MATLAB MEX/function (`twinStep(handle)`), package as .ctf for MPS; the compiled path (I-8) is the fallback and should ship first since MPS is unlicensed (README:6-8).
- A-3 — Ensemble/online detection: add a second detector family (e.g. MatrixProfile or sliding-window kNN) per subsystem and vote; IsolationForest alone plateaus at the measured F1s (ADCS 0.029 point F1). Online variant: rolling re-fit on a sliding window with the same featurize contract.
- A-4 — Streaming eval harness: score Telemanom test channels incrementally (chunked featurize) to mirror browser cadence and measure real per-tick latency, feeding a perf budget into the worker protocol.

## 4. NEW ADDITIONS

- N-1 — Comms and propulsion subsystem detectors: prefixes C-* (MSL Comms) currently map to SENSOR_SOLAR (`train_on_real_data.py:90`), and there is no PROPULSION; splitting C-* into a dedicated COMMS detector is a pure remap + retrain. B-1 is unmapped and honestly reported (`metadata.labeledChannelsUnmappedToDetectors = ["B-1"]`).
- N-2 — Drift monitor: per-detector KS/PSI test of live feature distributions vs training feature stats (scaler.mean_/scale_ already persisted); surface a drift score in the ML modal.
- N-3 — Dataset versioning (DVC-style): track datasets/raw/ hashes + labels-CSV revision in metadata (extends E-2); enables reproducing "recall 29/30" from an exact data snapshot.
- N-4 — Thermal/Power event-threshold tuner as a tool (`tools/tune_thresholds.py`) emitting a threshold-sweep CSV per subsystem.

## 5. VERIFICATION & TESTING

Current state:
- ONNX numeric round-trip: YES at training time — 100 real featurized rows, both `score_samples` and `scores` outputs vs sklearn, tol 1e-5, recorded as `parityMaxAbsDiff`/`parityPass` (measured 1.4e-7–1.9e-7, all pass; `train_on_real_data.py:307-338`). Deployed-copy byte identity: gated by `tools/sync_onnx_to_public.py --check` + `src/web/tests/unit/onnxDeployedDigests.test.ts`. So the ONNX parity story is solid.
- Twin: 34 CHECK() assertions across G1–G5 registered in CTest (`CMakeLists.txt:44-46`); determinism via per-field compare + FNV-1a (`verify_twin.cpp:259-271`). Gates G2/G3 exercise 5,934 and 571,200 steps respectively — real coverage.

Gaps:
- T-1 — No JS-side numeric parity test of the ONNX models against sklearn outputs (parity exists only in Python at export time; the browser worker is tested for protocol behavior, not numbers). A small vitest running the deployed ONNX via onnxruntime-web on 3–5 golden feature vectors with expected scores recorded in metadata would close the loop (Effort 1 d).
- T-2 — Feature-vector contract between Python `featurize()` and `mlWorkerProtocol.ts:29` is comment-enforced; no golden-vector test proves JS featurization (if any exists client-side) equals Python's. (Effort 0.5 d.)
- T-3 — verify_twin has no negative-path test for `orbitdeck_twin_execute_telecommand(twin, nullptr)` (I-10) and no test that `init` with dt<=0 behaves defined.
- T-4 — No CI wiring found for CTest in this folder (the CMake target exists; whether CI runs it is outside this scope — flag for the CI folder-owner to confirm; the twin README:47-48 explicitly asks CI to keep it building).
- T-5 — Evaluation freshness: `computedAt` 2026-09-05 vs HEAD 2026-09-23; no staleness gate (ties to I-4).
- T-6 — Dataset integrity: no checksums anywhere in the chain (E-2/N-3).

## Beyond-category findings
- `__pycache__` directories are committed under src/models/ml (`git ls-files` shows `convert_esaadb.cpython-314.pyc`) — build artifacts in git; remove + .gitignore. (Severity Low, effort trivial.)
- `train_on_real_data.py` is 646 lines — within the 800 absolute cap but over the 400-line guideline; the eval block (~200 lines) is a clean extraction candidate.
- Positive: the honesty discipline here is unusually good — D-07 label aggregation asserts, MLF-5/7/8 lineage notes, TWN-2/3 "not implemented" documentation, and C5 pickle refusal are all verified real in code, not just prose.
