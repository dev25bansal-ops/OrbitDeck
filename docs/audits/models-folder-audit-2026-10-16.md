# `src/models/` (C++ Twin & Python ML) — Issues, Enhancements & Verification Strategy

**Target folders:** `src/models/twin/` (C++ digital twin library) and `src/models/ml/` (Python ML training & export)
**File count & LOC:** 15 files, ~4,368 LOC total (C++ twin: 6 files, ~1,500 LOC; Python ML: 9 files, ~2,868 LOC).
**Audit basis:** exhaustive inspection of C++ header/implementation/verification harness (`orbitdeck_twin_model.h`, `orbitdeck_twin_model.cpp`, `verify_twin.cpp`, `CMakeLists.txt`, `parity_golden.txt`), Python pipelines (`train_on_real_data.py`, `convert_esaadb.py`), TypeScript honesty layer (`mlMetadataHonesty.ts`), and all 5 Python test suites.
**Test suite:** 59 Python tests (100% pass), 5 vitest parity tests (`tsCppParity.test.ts`), CTest verification harness (G1–G5, G7 pass; G6 intentionally descoped).
**Date:** 2026-10-16

---

## PART 1 — Issues & Required Fixes

### MOD-01 · Python ML unit test suite completely omitted from CI workflow
**Category:** CI / Automated quality assurance
**Severity:** **High** | **Priority:** **P1** | **Effort:** 1–2 hours | **Dependencies:** None
**Reproduction / evidence:** Inspect `.github/workflows/ci.yml:598-640` (`ml-parity` job). The job checks out code, sets up Python 3.12, verifies deployed ONNX models against parity artifacts via `tools/sync_onnx_to_public.py --check`, installs dependencies, and runs `train_on_real_data.py --subsystem ADCS --no-eval` to assert clean skipping when datasets are absent.
However, **`pytest` is never invoked in CI**. None of the 59 unit tests in `src/models/ml/` (`test_convert_esaadb.py`, `test_convert_valuecolumn_bug.py`, `test_train_nan_channel.py`, `test_train_nan_guard_extended.py`, `test_train_pipeline_helpers.py`) run in automated CI checks.
**Expected:** The 59 unit tests run on every pull request and push to master, guarding pickle refusal (C5 security), NaN channel skipping (K7-25), uniform stride decimation (MLF-7), and value-column extraction (K7-24/W60).
**Actual:** Python tests are run manually by developers only.
**Measurable impact:** A regression in Python security contracts (such as accidental pickle deserialization) could be committed and merged without triggering CI failure.
**Fix:** Add `pytest` execution to the `ml-parity` job in `.github/workflows/ci.yml`:
```yaml
- name: Run Python ML unit tests
  run: python -m pytest src/models/ml/ -v
```

---

### MOD-02 · Python test files failed `pytest` collection when executed from `src/models/ml/`
**Category:** Developer experience / test infrastructure
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 30 minutes | **Dependencies:** None
**Reproduction / evidence:** When running `cd src/models/ml && python -m pytest`, both `test_convert_esaadb.py` and `test_convert_valuecolumn_bug.py` threw `ModuleNotFoundError: No module named 'src'`, failing test collection with 14 errors.
In contrast, `test_train_pipeline_helpers.py`, `test_train_nan_channel.py`, and `test_train_nan_guard_extended.py` already included `REPO_ROOT` path resolution.
**Expected:** All test files can be executed either from repo root (`pytest src/models/ml`) or directly within the directory (`cd src/models/ml && pytest`).
**Actual:** Direct directory execution failed.
**Fix:** (Executed in this iteration) Added standard `REPO_ROOT` path injection to `test_convert_esaadb.py` and `test_convert_valuecolumn_bug.py`. All 59 tests now pass cleanly in both contexts.

---

### MOD-03 · Outdated doc comments in `orbitdeck_twin_model.h` contradicted working C++ implementation
**Category:** Code quality / documentation accuracy
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 15 minutes | **Dependencies:** None
**Reproduction / evidence:** In `src/models/twin/orbitdeck_twin_model.h`:
- Line 71 stated: `bool in_eclipse; /* eclipse flag — not modeled yet, fixed false */`
- Line 92 stated: `double cell_temperatures[4]; /* deg C — thermal ODE not implemented (TWN-3) */`
However, `orbitdeck_twin_model.cpp` lines 122–155 fully implement the geometric umbra eclipse test (beta angle and solar declination), and lines 237–250 implement the full nonlinear Stefan-Boltzmann thermal balance ODE (`m·Cp·dT/dt = I²R − hA·(T⁴ − T_env⁴)`).
**Expected:** Header comments accurately describe the implemented physics.
**Actual:** Stale comments claimed implemented physics were unmodeled.
**Fix:** (Executed in this iteration) Updated header comments to reflect the TWN-3 geometric umbra test and nonlinear thermal balance ODE.

---

### MOD-04 · TypeScript ↔ C++ numerical parity gate (G6) remains formally descoped
**Category:** Architectural / cross-language parity
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1–2 weeks | **Dependencies:** ARCH-02
**Reproduction / evidence:** In `src/models/twin/parity_golden.txt` and `verify_twin.cpp:495-577`, gate G6 compares the C++ FNV-1a hash (`8834ee2acbb4375e`) against the TypeScript hash (`369edbd5274d6fe2`). G6 fails by value mismatch by design.
The divergence stems from two root causes:
1. *Spare-switch semantics*: C++ `ADCS_SWITCH_WHEEL_SPARE` snaps friction to 0.011 and current to 0.0 A instantaneously, whereas TypeScript `clearFault` schedules an exponential recovery tail ($\tau = 2.5\text{ s}$).
2. *Noise model*: TypeScript injects seeded $\pm 0.04\text{ A}$ Mulberry32 noise; C++ has no noise model.
**Expected:** Either achieve numerical parity by aligning recovery semantics and noise flags for a designated parity mode, or permanently maintain the C++ twin as reference-only.
**Actual:** Documented as an open owner decision with CMake descope option (`-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`).
**Fix:** Documented in README.md and CMakeLists.txt; formal parity reconciliation scheduled for roadmap Phase 3.

---

### MOD-05 · `train_on_real_data.py` lack of validation split stratification
**Category:** ML model quality / generalization
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 3–4 hours | **Dependencies:** None
**Reproduction / evidence:** In `train_on_real_data.py`, Telemanom channels are evaluated on the benchmark's pre-labeled test sequences. While event-level recall is high (e.g. 0.967 on SENSOR_SOLAR, 0.882 on POWER_EPS), point-level precision is low (~0.02–0.05). The current script does not support k-fold cross-validation or threshold tuning over the training split.
**Expected:** Automated threshold optimization maximizing F1 on a held-out validation split before final test evaluation.
**Actual:** Static contamination parameter (`contamination=0.03`).
**Fix:** Add grid-search threshold tuning option in `train_on_real_data.py`.

---

## PART 2 — Enhancements & Modifications

### ENH-MOD-01 · Integrate Pytest into CI `ml-parity` Pipeline
- **Approach:** Add `pip install pytest` and `pytest src/models/ml/ -v` to `.github/workflows/ci.yml`.
- **Benefit:** Prevents silent regressions in dataset converters, security filters, and featurization math.
- **Effort:** 30 minutes.

### ENH-MOD-02 · Harmonize Path Resolution across Python Scripts
- **Approach:** All Python test files and tools scripts use standard `REPO_ROOT` resolution via `pathlib.Path(__file__).resolve().parents[...]`.
- **Benefit:** Immune to working directory changes when invoked from IDEs, root, or subdirectories.
- **Effort:** Completed in this iteration for `src/models/ml/`.

### ENH-MOD-03 · Parity Mode Configuration Flag in TypeScript and C++
- **Approach:** Add a `parityMode: boolean` flag to `SatelliteDigitalTwin` constructor that suppresses stochastic noise and aligns recovery tails with the C++ step model during validation runs.
- **Benefit:** Allows G6 to turn GREEN for parity certification without compromising live simulator realism.
- **Effort:** 3–4 days.

---

## PART 3 — Advanced Features

### ADV-MOD-01 · Real-Time C++ Digital Twin Node.js Addon (N-API / WebAssembly)
- **Concept:** Compile `orbitdeck_twin_model.cpp` to WebAssembly via Emscripten and as an N-API native Node addon.
- **Value proposition:** Benchmark C++ 100 Hz integration directly against TypeScript in the browser and on the server gateway, delivering 5–10× throughput for multi-satellite constellation physics.
- **Effort:** 2 weeks.

### ADV-MOD-02 · Unsupervised Deep Anomaly Detection (Temporal Convolutional Autoencoder)
- **Concept:** Supplement IsolationForest with an ONNX-exported 1D Temporal Convolutional Network (TCN) Autoencoder trained on multi-channel correlation windows.
- **Value proposition:** Detects multivariate inter-subsystem anomalies (e.g. battery temperature rise coupled with solar array current drop) that univariate channel isolation misses.
- **Effort:** 2–3 weeks.

---

## PART 4 — New Additions

### NEW-MOD-01 · Python Wheel Packaging (`pip install orbitdeck-twin`)
- **Addition:** `setup.py` / `pyproject.toml` wrapping the `extern "C"` C++ library via `ctypes` / `cffi`.
- **Value:** Allows aerospace data scientists to run the digital twin directly within Jupyter notebooks for mission planning and reinforcement learning research.
- **Effort:** 2–3 days.

### NEW-MOD-02 · Automated ML Benchmark Evaluation Summary Generator
- **Addition:** A CLI tool generating markdown/HTML evaluation tables comparing model precision, recall, and detection latency across Telemanom and OPSSAT-AD datasets.
- **Value:** Audit-ready evidence for qualification and regulatory review.
- **Effort:** 1–2 days.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- **Python ML:** 5 test files, **59 passed tests** (100% pass) in ~2.8s.
- **C++ Twin:** CTest harness verifying G1 (nominal), G2 (fault ramp), G3 (ground track), G4 (determinism), G5 (facade), and G7 (thermal/wheel pins).
- **TypeScript Parity:** `tsCppParity.test.ts` (5 tests passing in `src/web/tests/unit/`).

### Gaps to Close
| Gap | Test Description | Priority |
|---|---|---|
| CI Python Execution | Add pytest step in GitHub Actions CI workflow | P1 |
| Eclipse Umbra C++ test | Add G8 gate in `verify_twin.cpp` asserting `in_eclipse` transitions | P2 |
| TCN Model Export Parity | Add unit test verifying autoencoder ONNX export vs PyTorch/Keras | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | MOD-02, MOD-03 | Standardize Python test imports and fix stale C++ header comments (EXECUTED) |
| **Phase 2** | MOD-01, ENH-MOD-01 | Add pytest execution to GitHub Actions CI workflow |
| **Phase 3** | ENH-MOD-03 | Implement unified parity mode in TS & C++ twins |
| **Phase 4** | ADV-MOD-01, NEW-MOD-01 | WebAssembly compilation and Python wheel packaging |
