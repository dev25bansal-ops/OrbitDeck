# Fleet Agent "models" — Raw Report (2026-10-17, round 2)

**Agent:** models · **Scope:** `src/models` (ml/ + twin/), `src/campaigns`, `src/scenarios` (adcs/ eps/ propulsion/), `src/shared`, `datasets/` (LICENSE_NOTE.md; E5 owns new dataset files).
**Method:** every gate below was executed live this session (not read from a prior log). Round-1 (models-audit, section 9 of `FOLDER-SWEEP-REPORT-2026-10-17-round1.md`) was audit-only with 0 edits, so its three in-scope report items (ADCS-RW-001.yaml DOI, campaign "must mirror library" comment, LICENSE_NOTE.md:25 stale ref) are re-checked against the working tree below.
**House rules honored:** no ONNX/GLB regenerated; no git add/commit/push/reset; claims cite file:line or command output; the intentionally-red G6 parity gate is recorded verbatim, not forced green.

---

## GATES — exact output

| # | Command | Result |
|---|---|---|
| G-ML | `python -m pytest src/models/ml/ -v --tb=short` | **59 passed in 22.19s** (re-run: 59 passed in 17.02s). 0 failed, 0 skipped. 5 files: test_convert_esaadb, test_convert_valuecolumn_bug, test_train_nan_channel, test_train_nan_guard_extended, test_train_pipeline_helpers. |
| G-ONNX | `python tools/sync_onnx_to_public.py --check` | **`A12/H1 check passed: all deployed ONNX byte-match the parity ONNX and recorded digests.`** 4 OK lines (ADCS 642322 B, POWER_EPS 730199 B, SENSOR_SOLAR 614773 B, THERMAL 676600 B), each "deployed == parity == metadata". |
| G-TOOLCHAIN | `which cmake; which g++; which clang` | all `no ... in PATH` / `command not found`. **A compiler does exist off-PATH:** `C:\Program Files\LLVM\bin\clang++.exe` (clang version 22.1.5, target `x86_64-pc-windows-msvc`). |
| G-BUILD | (no cmake, so direct clang++) `clang++ -std=c++17 -Wall -Wextra -Wpedantic -O2 -DORBITDECK_TWIN_STATIC -I. verify_twin.cpp orbitdeck_twin_model.cpp -o verify_twin_fresh.exe` | **exit 0**, 1 warning: `verify_twin.cpp:506: 'fopen' is deprecated ... use fopen_s` (Windows CRT deprecation, non-fatal). |
| G-TWIN | `./build/verify_twin.exe parity_golden.txt` (committed 120 KB binary) **and** freshly-built `verify_twin_fresh.exe parity_golden.txt` | **`verify_twin summary: 49 assertions passed, 1 failed` / `GATE VIOLATIONS DETECTED` / exit 1** (identical for both binaries and for the no-args run). G1–G5 and G7 PASS. **G6 FAILS by value mismatch:** `FNV-1a c++ 8834ee2acbb4375e vs golden 369edbd5274d6fe2 -> MISMATCH`. |
| G-SHARED | `npx vitest run tests/successCriteria.test.ts tests/federatedRounds.test.ts tests/federatedRoundsDepth.test.ts tests/missionJournal.test.ts` (src/server) | **4 passed (4) files, 57 passed (57) tests** — covers the three in-tree-modified `src/shared/` modules. |
| G-CAMP | `npx vitest run tests/unit/campaignYamlParity.test.ts` (src/web) | **1 passed (1) file, 5 passed (5) tests** — `src/campaigns/pslv-c59.yaml` deep-equals BOTH JSON copies (`src/campaigns/pslv-c59.json`, `src/web/src/data/pslv-c59.json`); in sync after the K7-19 comment edits. |

G6 detail (verbatim, from G-TWIN golden run): `8834ee2acbb4375e` (C++, re-measured 2026-10-14 after nodal precession) vs `369edbd5274d6fe2` (TS vector, corrected 2026-10-17 from stale `d9fc6b24cd4adac0` — TWN-DRIFT). The two engines intentionally diverge on (1) recovery semantics (TS `clearFault()` runs a 10 s exponential tail, τ=2.5 s; C++ snaps) and (2) a seeded ±0.04 A RW-2 noise band the C++ engine omits. `verify_twin.cpp:560` carries the `ORBITDECK_DESCOPE_TS_CPP_PARITY` escape hatch; `CMakeLists.txt:44` defaults `ORBITDECK_REQUIRE_TS_CPP_PARITY` ON.

---

## (2) ISSUES & REQUIRED FIXES

### MOD-I1 — G6 TS/C++ parity is RED by value mismatch; the "re-baseline" (pursue-vs-descope) decision is not consistently expressed
- **Description:** G6 is the only gate that is RED on a clean checkout, and it is RED *by design*. But the state of the "honest re-baseline" sub-item is split: `CMakeLists.txt:44` defaults the parity gate ON (so a default `ctest` run fails), CI descopes it with `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF` + `ctest -LE parity` (ci.yml:693,707), and the committed golden now *exists* (holding the TS vector). No doc yet states the final pursue-vs-descope call, and the CI narrative comment contradicts the committed state (see MOD-I2).
- **Repro / deterministic signal:** `./build/verify_twin.exe parity_golden.txt` → `49 passed, 1 failed`, exit 1; `FNV-1a c++ 8834ee2acbb4375e vs golden 369edbd5274d6fe2 -> MISMATCH`. (Grade **V** — observed run, both committed and freshly-built binaries.)
- **Expected vs actual:** Expected: a single coherent posture (either the engines are driven to bit-identity, or parity is formally descoped in every doc + CI + flag). Actual: golden exists and is correct, CI descopes, verify_twin enforces by default, docs still say the claim is "not yet provable" — coherent in substance but the decision is never stated as final.
- **Severity:** Low (by-design, documented, descoped in CI). **Priority:** P2 (owner decision; unblocks the CI comment fix).
- **Location:** `src/models/twin/verify_twin.cpp:496-560` (gate + descope branch); `src/models/twin/CMakeLists.txt:44,73-77` (option + descope message); `.github/workflows/ci.yml:656-727` (job — **out of scope**).
- **Evidence:** V (ran it). **Business impact:** a customer or investor reading "the twins are numerically identical" would be wrong; the claim must be either proven or formally walked back in one place. **Effort:** 0.5–1 day (docs + one owner call; no code if descope is chosen). **Dependencies:** owner decision. **Timeline:** this quarter, before any pilot that quotes twin fidelity.

### MOD-I2 — `datasets/raw/telemanom/` is an empty, unregistered directory
- **Description:** `datasets/raw/telemanom/` exists but contains **0 files / 0 bytes** (verified with `ls` + `du`: 0). It is the only `raw/` path with no entry in `datasets/provenance.yaml`. Round-1 (`FOLDER-SWEEP-REPORT-2026-10-17.md:228`) recommended deleting it (and the `opssat_segments.csv` duplicate) and adding a parquet provenance entry; the parquet entry was added, the deletions were not done, and the sweep also notes it "inflates an already 38.77 GB corpus" (`ENGINEERING-ASSESSMENT-2026-10-17.md:181`).
- **Repro / deterministic signal:** `ls datasets/raw/telemanom/ | wc -l` → `0`; `du -sh` → `0`. (Grade **V**.)
- **Expected vs actual:** Expected: every `datasets/raw/` path is either a registered corpus or absent. Actual: an empty unregistered dir sits alongside the six registered paths.
- **Severity:** Low. **Priority:** P3.
- **Location:** `datasets/raw/telemanom/`; manifest gap at `datasets/provenance.yaml` (no entry).
- **Evidence:** V. **Business impact:** trivial — a diligence artifact (the provenance manifest) should not point at a phantom footprint; an empty dir also can't be tracked by git, so this is a local-only cleanup. **Effort:** minutes (delete the empty dir; no git impact). **Dependencies:** none. **Timeline:** with next datasets/ touch. (Not edited this session — deletion is a filesystem cleanup, not a doc fix, and round-1 already owns the recommendation.)

### MOD-I3 — EPS cell-thermal ODE has no live thermal source; "full nonlinear thermal" is inert in every run
- **Description:** The thermal ODE `m·Cp·dT/dt = I²R − hA·(T⁴ − T_env⁴)` is implemented in full nonlinear form (`orbitdeck_twin_model.cpp:237-250`), but its only live source term is `I²R = total_current_a² · CELL_INTERNAL_R_OHM` (line 245). `total_current_a` is initialized to `0.0` in the ctor (line 81) and **never written to any other value anywhere in the TU** — so `I²R = 0` for every step of every scenario. The cell therefore sits at `T_env = 21.6 °C` forever (it starts there, so `dT/dt = 0`). The "nonlinear" T⁴ term only does anything when `I²R ≠ 0`, which never happens.
- **Repro / deterministic signal:** `orbitdeck_twin_model.cpp:81` (`eps.total_current_a = 0.0;`) is the only assignment; grep of the TU confirms no other write. G7 pins the zero-load equilibrium at 21.6 °C (correct for the *no-load* case), which is exactly why the inertness is invisible to the gate. (Grade **S** — source-confirmed; the equilibrium is also **V**-confirmed via G7 passing.)
- **Expected vs actual:** Expected: a "full nonlinear thermal" model that can actually produce a thermal excursion. Actual: the ODE form is present and correct, but it has no live source, so the C++ twin's cell temperature never moves — the EPS-BAT-002 "cell #2 thermal runaway" is a TypeScript-engine behavior, not something the C++ reference twin produces.
- **Severity:** Medium (fidelity / claim-honesty; not a crash). **Priority:** P2.
- **Location:** `src/models/twin/orbitdeck_twin_model.cpp:245` (I²R source), `:81` (only `total_current_a` write); header `orbitdeck_twin_model.h:217-223` (documents "zero in the parity/nominal scenarios").
- **Evidence:** S (source) + V (G7). **Business impact:** if a doc claims "the compiled twin models battery thermal," that is true in form but false in dynamics — the twin cannot reproduce the thermal-runaway scenario it is meant to back. **Effort:** ~1 day (wire I²R to a per-cell discharge/SOC-derivative current, add a G8 that asserts a *loaded* run heats the cell, keep the zero-load G7 pin intact). **Dependencies:** a decision on which current drives cell heating (bus load vs per-cell discharge). **Timeline:** next twin-fidelity wave.

### Confirmed REMEDIATED this round (recorded, NOT open)
- **ADCS-RW-001.yaml:114 DOI** (round-1 flag): `git diff HEAD` shows `10.5281/zenodo.15108715` → **`10.5281/zenodo.12588358`** with a "SETTLED" concept-DOI comment. Done in-tree. (R)
- **Campaign "must mirror library"** (round-1 flag): `pslv-c59.yaml` K7-19 comments updated 2026-10-17; G-CAMP (5/5) confirms the YAML still equals both JSON copies. Done. (R/V)
- **datasets/LICENSE_NOTE.md:25 stale ref** (round-1 flag): **fixed this session** — see edits below. (R)
- **MOD-01 pytest gate in CI** (round-1 "appears closed"): **confirmed closed** — `ci.yml:626` runs `python -m pytest src/models/ml/ -v` and G-ML is 59/59. (V)
- **Non-vacuous wheel torque ODE** (open sub-item): the vacuous `T = J·dω/dt + μ·ω` ODE (which computed `dω/dt = 0` structurally) was **removed** and replaced with the honest setpoint-held + friction-droop model, pinned by G7 (`orbitdeck_twin_model.cpp:157-198`, `README.md:362`). Resolved by removal + pin, not by adding a torque ODE. (S)
- **I = T/Kt motor current** (open sub-item): **resolved by documented decision** — the web twin (authoritative) uses the same empirical friction→current map, not a T/Kt derivation, so there is nothing to port (`README.md:362`; `ADCS-RW-001.yaml:34-41` marks `motor_torque_constant_kt` "SCENARIO-NARRATIVE ONLY … drives nothing"). (S/D)

---

## (3) ENHANCEMENTS & MODIFICATIONS

- **MOD-E1 — Give the EPS thermal ODE a live source.** Approach: replace the constant `total_current_a` in the `I²R` term with a per-cell discharge current derived from the SoC time-derivative (or a commanded bus load), so a loaded/eclipse run actually heats a cell; add a **G8** gate that runs a short *loaded* scenario and asserts a cell rises above `T_env` by a pinned amount, while keeping the existing zero-load G7 equilibrium pin. Benefit: the "nonlinear thermal" claim becomes live and the C++ twin can back the EPS-BAT-002 scenario. Trade-off: adds a state coupling and one more gate; must not perturb G2 (fault) or G7 (equilibrium) pins. Effort: ~1 day.
- **MOD-E2 — Detector baseline-delta harness.** Approach: a small `src/models/ml/benchmark_detectors.py` (new) that loads the 4 `.joblib` + 4 deployed ONNX detectors, runs each on a fixed held-out OPS-SAT slice, and emits AUC / F1 / per-inference latency into a JSON table for `docs/audits/`. Reuse `featurize()` from `train_on_real_data.py` (already pinned by `test_train_pipeline_helpers.py`). Benefit: turns the sweep's "our detectors are ahead of the public HF shelf" (a negative result) into a *measured, dated* delta vs the arXiv P2/P3 baselines. Trade-off: adds a data-load dependency to a test; must stay under the pytest budget. Effort: ~1 day. Gate-covered by pytest.
- **MOD-E3 — Export the feature pipeline as a versioned contract.** Approach: `featurize()` (slots 0–25: value, 5 lags, 4 diffs, rolling stats, strict-zero padding) currently lives in the training script and is unit-tested but is **not** pinned against the deployed ONNX input shape by any gate — `sync_onnx_to_public.py --check` byte-matches the *weights*, not the feature contract. Add a tiny contract file (slot names + widths + padding) that both the training path and a future on-board/C++ port read, plus a pytest that asserts the ONNX `Input` shape equals the contract. Benefit: the 4 detectors' feature contract becomes single-sourced and port-safe. Trade-off: a new shared constant to keep in sync. Effort: ~0.5 day.

---

## (4) ADVANCED FEATURES (with sweep competitor differentiation)

- **MOD-A1 — JPL agentic-DSN AD framing (arXiv 2508.21111).** Capability: position OrbitDeck's 4 detectors + FDIR rehearsal as the "train-the-operator" half of the agentic-AD arc JPL published for the Deep Space Network. Value: a citable, dated state-of-the-art anchor for the pitch. Techniques: literature fold into deck/docs; a demo where the detector flags and explains a DSN-class fault and the trainee must supervise it. Effort: docs low, demo medium. Differentiation (sweep C3/P1): JPL does detect+explain on DSN; **no competitor sells subsystem FDIR rehearsal on a digital twin** — Leanspace/Quindar/OpenC3/Yamcs sell C2, Constellation Space (YC W26) sells federated RF-link prediction; none rehearse the human.
- **MOD-A2 — ESA-ADB "deployable AD" benchmark (arXiv 2607.07335) as the standard for the ONNX-in-browser detectors.** Capability: run the 4 IsolationForest detectors against the P2 deployable benchmark and publish the delta. Value: the "deployable" framing matches OrbitDeck's browser/ONNX story exactly; it is the closest academic cousin to the product claim. Techniques: reuse MOD-E2 harness; add the P2 metrics. Effort: medium. Differentiation: sweep §4 "Relevant negative — our trained ONNX detectors remain ahead of the public shelf"; Constellation/Leanspace/ATLAS have no published subsystem-AD benchmark, so a dated delta is a moat.
- **MOD-A3 — PhiSat-2 cross-validation (HF `sirbastiano94/anomaly-detection`, sweep S3).** Capability: a 3rd independent on-orbit AD corpus (newest public, 1,147 DL) beyond OPS-SAT/SMAP for detector cross-validation. Value: de-risks the "validated on real on-orbit telemetry" claim against a single-dataset overfit. Techniques: license-triage first (card says "not confirmed" — must be checked before any training use, per `datasets/LICENSE_NOTE.md` triage), then a held-out eval reusing MOD-E2. Effort: low-medium. Differentiation: none of the tracked competitors publish multi-corpus AD cross-validation.

---

## (5) NEW ADDITIONS

- **MOD-N1 — `src/models/ml/benchmark_detectors.py` (new module).** Rationale: the sweep's detector-AD findings (P2, P3, S3) are only as strong as a measured delta, which does not exist in-repo. Integration point: sits beside `convert_esaadb.py` / `train_on_real_data.py`, reuses `featurize()`, outputs to `docs/audits/`, gated by pytest (MOD-E2). Effort: ~1 day.
- **MOD-N2 — Space-weather scenario triggers from the 3 HF datasets (sweep S2: NOAA SWPC, ESA DONKI, CelesTrak).** Rationale: the sweep recommends a "Drishti-class storm" pack built on real dated DONKI CME/storm events, wired into the space-weather HUD as triggers. Integration point: `datasets/provenance.yaml` entries + a `src/scenarios/` space-weather trigger + (web-owned) HUD wiring. **Note: E5 owns new dataset files, so this is proposed here, not created; license-triage the 3 "not confirmed" cards first.** Effort: medium (mostly web/E5).
- **MOD-N3 — "Supervise the AI" FDIR scenario pack (new scenario).** Rationale: as operators field AI co-pilots (sweep S6 Project Suncatcher, P6 ASTREA ISS thermal LLM supervisor), they must rehearse *supervising* one; this extends ADV-03 voice co-pilot into a fault-injecting AI-agent seat. Integration point: a new `src/scenarios/` archival template + a `src/web/src/scenarios/library/` copy (web agent owns the library copy — coordinate); the AI seat calls MOD-A1's detector. Effort: medium.

---

## (6) VERIFICATION & TESTING STRATEGY

**What I actually ran (exact):** see the GATES table. Net: G-ML 59/59, G-ONNX 4/4 byte-match, G-BUILD exit 0 (clang 22.1.5, 1 CRT-deprecation warning), G-TWIN 49/50 (G6 red by design, exit 1, reproduced on both the committed and a freshly-built binary), G-SHARED 57/57, G-CAMP 5/5.

**Unit:** strong in-scope coverage. `src/models/ml/` 59 tests (pickle-refusal, value-column bug, NaN guards, featurize contract). `src/shared/` modules covered by 57 server tests. Gaps:
- **Feature/ONNX contract not gate-pinned** (weights yes, feature input shape no) → MOD-E3.
- **Twin thermal source inert** (MOD-I3): G7 pins only the zero-load equilibrium, so the inertness is invisible to the gate.

**Integration:** the campaign YAML↔JSON parity gate (G-CAMP) is the model for the one missing integration gate: **the 4 archival `src/scenarios/*/…yaml` templates are NOT validated against their `src/web/src/scenarios/library/` copies** — the "must mirror library" contract (K7-19) is enforced only by hand-written comments, so a silent drift is possible. (The library copies *are* gate-covered by `scenarioLoader.test.ts`/`scenarioPacks.test.ts`; the archival templates are the ungated half.) Recommend a scenario-mirror gate (see BEYOND).

**Perf:** no gate pins `SatelliteTwinEngine::Step()` timing or per-detector inference latency. The 100 Hz / `dt=0.01 s` grid is asserted by construction, not by a timing bound. A light perf pin (Step() < N µs over 1000 steps; detector inference < M ms) would guard the "real-time in browser" claim.

**Security:** the ESA-ADB converter's pickle-refusal contract (C5/K7-22/K7-23) is well-tested (magic bytes + extensions + `_pick_member`). No gap found in-scope.

**UAC / RBAC:** out of scope for the model code (lives in `src/server`); the in-tree `src/shared/federatedRounds.ts` integer-samples change is consistent with the server's `validateFederatedContribution` (verified by G-SHARED passing).

---

## (7) BEYOND

- **Round-1 models-audit items are now remediated in-tree** (DOI, campaign mirror, LICENSE_NOTE). I fixed only the LICENSE_NOTE stale ref this session; the other two were already done by prior agents and I verified them rather than re-doing them.
- **ci.yml:656 stale narrative (out of scope, report only):** the comment "golden vector still does not exist, so `verify_twin` exits non-zero by design" is now false — `parity_golden.txt` *exists* (committed, holding `369edbd5274d6fe2`). The same job's self-check step 30 lines later (ci.yml:715) correctly detects the golden's existence and prints "::notice::parity_golden.txt now exists — G6 can be ENFORCED." The job is internally contradictory; a one-line comment fix + the MOD-I1 owner decision resolves it. I could not edit ci.yml (outside scope).
- **Scenario archival templates are ungated** (see Integration above) — the highest-leverage missing gate in the whole scope, and the cleanest to add (the campaignYamlParity pattern applied to the 4 scenario packs).
- **`datasets/raw/telemanom/`** empty dir (MOD-I2) — trivial local cleanup.
- **Twin `build/` binaries are local artifacts:** `src/models/twin/build/verify_twin.exe` + `verify_twin_static.exe` are gitignored; CI builds fresh, so nothing is stale — but the committed 120 KB `.exe` is a build product, not source (do not treat it as a deliverable).

---

## EDITS APPLIED THIS SESSION (before/after)

**1. `datasets/LICENSE_NOTE.md` (in scope; doc-only, no code impact; verified against source before editing).**
The round-1-flagged stale reference (`:25`/`:27`) pointed at `orbitdeck_extracted.txt:592` as claiming "OPS-SAT still flying." Verified that line is now Meta Quest 3/WebXR copy and that no "still flying" claim for OPS-SAT remains anywhere in the archive (grep: absent; the live OPS-SAT framing is the neutral line at `orbitdeck_extracted.txt:323`).

- BEFORE:
  `- Archive note: `orbitdeck_extracted.txt:592` claimed OPS-SAT still flying — correct to archived May 22 2024 reentry.`
- AFTER:
  `- Archive note: OPS-SAT deorbited 2024-05-22 (archived). The prior pointer here cited
     `orbitdeck_extracted.txt:592` as claiming "OPS-SAT still flying", but that line is now
     Meta Quest 3/WebXR copy and no "still flying" claim remains in the archive (verified
     2026-10-17); the archive's live OPS-SAT framing is the neutral "Experimental micro-satellite
     with public telemetry and anomaly datasets" at `orbitdeck_extracted.txt:323`. No archive
     edit needed — the cited claim no longer exists.`

No other files were edited. (No ONNX/GLB touched; no git operations performed.)
