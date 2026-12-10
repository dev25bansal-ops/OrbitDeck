# Atlas 30 — src/models, src/shared, src/scenarios, src/campaigns

Scope: `src/models/**`, `src/shared/**`, `src/scenarios/**`, `src/campaigns/**` on branch `spike/g2-fault-contribution`, working tree (not HEAD).

Enumeration: `git ls-files` (53 tracked) + `git status --porcelain` (1 untracked: `src/models/twin/shared`) = **54 enumerated files**. Ignored build products (`src/models/twin/build/`, `build-fresh/`, `tools/node_modules/`, `src/models/ml/.pytest_cache/`) are excluded by `.gitignore` and are not enumerated; structurally mentioned where load-bearing. **Atlas entries below: 54** (one per enumerated file; binaries get structural entries). Counts re-verified with `grep -c '^### '`.

Reading status: every text/source file read in full (all ≤ 829 lines). `.joblib`, `.onnx`, `.pyc`, `.exe` described structurally from magic bytes and embedded strings.

---

## src/models/twin

### src/models/twin/CMakeLists.txt (83 lines) [tracked]
- Purpose: build the compiled twin shared library (`orbitdeck_twin`) and the `verify_twin` harness, registering CTest with the parity gate.
- Key exports/symbols: targets `orbitdeck_twin` (SHARED, `orbitdeck_twin_model.cpp`), `verify_twin` (links the lib); options `ORBITDECK_TWIN_STATIC`, `ORBITDECK_BUILD_TESTS` (ON), `ORBITDECK_REQUIRE_TS_CPP_PARITY` (ON); compile definitions `ORBITDECK_TWIN_EXPORTS` / `ORBITDECK_TWIN_STATIC` / `ORBITDECK_DESCOPE_TS_CPP_PARITY`; CTest test `verify_twin` labelled `determinism;parity`, invoked as `verify_twin "${CMAKE_CURRENT_SOURCE_DIR}/parity_golden.txt"`.
- Contracts/invariants: default build ENFORCES G6, so ctest is red-by-value-mismatch on a clean checkout by design; the only supported green configure is `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`, which descopes the parity CLAIM (not a convenience); test TU includes the header only, never the .cpp (duplicate-definition history, CMakeLists.txt:44-47). C++17, `/W4` or `-Wall -Wextra -Wpedantic -O2`.
- Cross-refs: `verify_twin.cpp`, `orbitdeck_twin_model.{h,cpp}`, `parity_golden.txt`; CI job `verify-compiled-twin` per README:63-65.
- Observations: `ORBITDECK_TWIN_STATIC` sets a PUBLIC compile definition (CMakeLists.txt:24-31) while the header treats it as an opt-out macro — consistent, but a consumer linking the shared lib in a static define would silence dllimport. No toolchain pin in-repo (README says none pinned).

### src/models/twin/README.md (244 lines) [tracked]
- Purpose: operator documentation for the compiled fallback twin — build, consumption, gates G1–G7, parity measurement history.
- Key exports/symbols: consumption via extern "C" facade (`orbitdeck_twin_init/reset/destroy/step/inject_rw_bearing_fault/execute_telecommand/get_*`); gates G1 nominal, G2 bearing fault, G3 ground track, G4 C++ self-determinism, G5 facade, G6 TS↔C++ parity, G7 model pins; hashes `d9fc6b24cd4adac0` (TS), `8834ee2acbb4375e` (pre-TWIN-01 C++), `00fff8b8c443fbd3` (post-TWIN-01 C++ re-measure 2026-11-25).
- Contracts/invariants: the TS twin (`src/web/src/sim/physicsEngine.ts`) remains authoritative; the C++ library proves single-process determinism only; G6 is red by value mismatch on purpose; never write the C++ hash into `parity_golden.txt`; "no document may claim numerical identity". Assertion census: 62 `CHECK` invocations, 61 executed in a default run (60 pass + G6 fail), 60 in a descope no-arg run.
- Cross-refs: CMakeLists.txt, verify_twin.cpp, parity_golden.txt, `.github/workflows/ci.yml`, `docs/twin-srd-audit-2026-10-17.md`.
- Observations: README:72 states G1 "measured max 0.38 A" — stale since TWIN-01 added the `T_motor/Kt` additive current term (orbitdeck_twin_model.cpp:208-209; nominal RW-1 current is now ≈0.4364 A at μ=0.011, 2450 RPM). README:122/138 carry the current C++ hash while parity_golden.txt:12/25/36 still call `8834ee2acbb4375e` "current" — the golden's comment block predates TWIN-01. README:95-112's assertion-count narrative is internally consistent (61/62) but parity_golden.txt:36 says "49 of 50 assertions", a third, older count.

### src/models/twin/orbitdeck_twin_model.h (259 lines) [tracked]
- Purpose: single public header — POD state structs (FFI/ABI contract), extern "C" facade, and the C++ `OrbitDeck::SatelliteTwinEngine` class with every model constant.
- Key exports/symbols: structs `orbitdeck_orbit_state_t`, `orbitdeck_adcs_state_t`, `orbitdeck_eps_state_t`; opaque `orbitdeck_twin_engine_t`; facade functions listed above; class `SatelliteTwinEngine` with `Step`, `InjectReactionWheelBearingFault`, `ExecuteTelecommand`, getters; constants `MU_EARTH=398600.4418`, `R_EARTH=6378.137`, `R_W_DROOP_KNEE=0.03`, `R_W_DROOP_RPM_PER_FRIC=12000`, `RW_INERTIA_J=0.002`, `RW_TORQUE_CONSTANT_KT=0.05`, `RW_REGULATOR_TAU_S=3.0`, `CELL_THERMAL_MASS_CP=45`, `CELL_EMISSIVITY_EPS=0.8`, `SIGMA_SB=5.670373e-8`, `CELL_RAD_AREA_A=0.01`, `CELL_INTERNAL_R_OHM=0.002`, `CELL_ENV_TEMP_K=21.6+273.15`, `NODE_THERMAL_TAU_S=20`; `ThermalNode`/`ThermalNodeId` (OBC, BAT, PAYLOAD, RW_BOX, TX_S_BAND, PROPULSION).
- Contracts/invariants: structs are standard-layout, trivially-copyable PODs (static_asserted in the .cpp) — field layout is the FFI ABI; every field documents a nominal default; nominals `alt 520, lat 12.9716, lon 77.5946`, RW speeds `{2450,1800,2100,0}`, μ `0.011`, currents `0.38 A`, temps `23.5 C`, bus `28.12 V`, SoC `91.25 %`, cells `4.12 V / 21.6 C`. Windows export macro triple (`ORBITDECK_TWIN_EXPORTS`/`ORBITDECK_TWIN_STATIC`/dllimport).
- Cross-refs: orbitdeck_twin_model.cpp, verify_twin.cpp, CMakeLists.txt; Python ctypes / Node FFI consumers per header doc block (header:13-24).
- Observations: header:190-199 states J2 nodal precession "is not" modelled and "precession is a documented roadmap item" — contradicted by orbitdeck_twin_model.cpp:116-129 (RAAN drift implemented) and README:234 ("now implemented"). A future editor trusting the header would delete the J2 line as an unbacked claim. Header:122 calls `orbitdeck_twin_step` "one 100 Hz Euler step" while the class doc (header:149) and .cpp correctly say RK4 for the SoC ODE — stale wording.

### src/models/twin/orbitdeck_twin_model.cpp (403 lines) [tracked]
- Purpose: the model implementation — Step() physics (orbit kinematics, ADCS wheel regulator with droop + fault maps, RK4 battery SoC, nonlinear cell thermal ODE, TS-authority thermal-node relaxation), fault injection, telecommand, and the extern "C" facade.
- Key exports/symbols: `SatelliteTwinEngine::SatelliteTwinEngine` (explicit per-field nominals, no memset), `Step`, `InjectReactionWheelBearingFault` (adds `friction_rate*dt` to `rw_frictions[wheel]`, ids 0–3 only), `ExecuteTelecommand("ADCS_SWITCH_WHEEL_SPARE")` (RW-2→0 setpoint/current/μ=0.011, RW-4→1800), getters; facade definitions incl. value-semantic `orbitdeck_twin_reset` (`*twin = orbitdeck_twin_engine(...)`).
- Contracts/invariants: fixed dt=0.01; `omega_orbit=360/(95.2*60)`, Earth rate, `j2_node_rate=0.9856/86400 deg/s`; latitude `asin(sin(inc)*sin(phase))` with inc hard-coded 97.4° (ctor `inc_deg` ignored); eclipse geometric umbra test mirroring physicsEngine.ts; wheel law `w_tgt = setpoint − max(0, μ−0.03)·12000`, `T = J(w_tgt−w)/τ + μ·0.001·w`, `I = 0.38+(μ−0.011)·35 + T/Kt`, `Ttemp = min(78, 23.5+(μ−0.011)·650)`, wheels <10 RPM de-energized (I=0); SoC RK4 `(P_solar − 0.4·V·I)/3600·0.5` clamped [10,100]; cell thermal `mCp·dT/dt = I²R − εσA(T⁴−T_env⁴)` Euler with T_env 21.6 °C; thermal nodes relax τ=20 s, rounded to 3dp via floor(x·1000+0.5), targets OBС 28.5, BAT max active cell (floor 21.0), PAYLOAD 18.2, RW_BOX max active wheel temp (floor 19.5), TX 34.2, PROPULSION 21.0; NULL-tolerant facade.
- Cross-refs: header; verify_twin.cpp replays `parity_run()` (1000 steps, RW-2 inject every step s<500 at rate 0.0015, spare telecommand at s=250); TS authority references physicsEngine.ts:655/855/1239-1241/1440-1456.
- Observations: `inc_deg` is accepted by constructor/facade but silently unused (orbitdeck_twin_model.cpp:36-39) — a caller initialising a 53° craft gets a 97.4° ground track with no warning. Thermal node array is computed every Step but not included in `snapshot()` (so it never affects the G6 hash) — documented at cpp:282-283. `Step` §2 comment (cpp:175-188) still describes map+torque accurately; nominal current with the additive term is ≈0.42–0.44 A, not the README's 0.38.

### src/models/twin/parity_golden.txt (78 lines) [tracked]
- Purpose: the committed TypeScript parity vector G6 compares the C++ hash against — prose header plus ONE hex value line.
- Key exports/symbols: value `d9fc6b24cd4adac0` (TS, generated by `src/web/tests/unit/tsCppParity.test.ts`); recorded C++ values `8834ee2acbb4375e` (current in this file, post-J2, GCC 16.2.0 / clang 22.1.5) and `24a84f74c1490bb3` (pre-J2, superseded).
- Contracts/invariants: the VALUE LINE must remain the TypeScript vector — writing the C++ value here makes G6 pass trivially (the engine matching itself), explicitly forbidden at parity_golden.txt:62-66; verify_twin parses only lines starting with a hex digit and fails on zero or multiple hashes; two pinned divergences: TS recovery tail (clearFault, τ=2.5 s, 10 s) and TS seeded ±0.04 A RW-2 noise band.
- Cross-refs: verify_twin.cpp G6 parser; CMakeLists.txt passes this path to ctest; README parity table.
- Observations: parity_golden.txt:12 records C++ `8834ee2acbb4375e` as the comparison value and :36 says "G1-G5 and G7 pass (49 of 50 assertions)" — both stale: README.md:122 re-measured `00fff8b8c443fbd3` on 2026-11-25 (TWIN-01 T/Kt term changes current samples) and the assertion count is now 61/62. The file self-dates its status block 2026-11-04, before TWIN-01 landed (2026-11-25).

### src/models/twin/parity_golden_ts.txt (6 lines) [tracked]
- Purpose: compact second copy of the TS parity vector with its scenario description.
- Key exports/symbols: `tsHash = d9fc6b24cd4adac0`; scenario "1000 steps @ 100 Hz, RW-2 bearing fault (rate 0.0015) from step 0, spare switch at step 250"; hash defined as 64-bit FNV-1a over 21 doubles/step in C++ `snapshot()` order.
- Contracts/invariants: must equal parity_golden.txt's value line and `tsCppParity.test.ts`; generated, not hand-edited.
- Cross-refs: parity_golden.txt, ts_parity_dump.test.ts, `src/web/tests/unit/tsCppParity.test.ts`.
- Observations: none beyond duplication risk — two files now carry the same vector with no mechanism shown here that pins them together (CMake passes only parity_golden.txt); a drift between the two would be caught only by whichever consumer reads this file.

### src/models/twin/tools/ts_parity_dump.test.ts (44 lines) [tracked]
- Purpose: vitest "test" that dumps the TS twin's per-step vector to a CSV for C++ comparison.
- Key exports/symbols: constants `PARITY_STEPS=1000`, `PARITY_DT=0.01`, `PARITY_EPOCH_MS=Date.UTC(2026,0,1)`, `FAULT_RATE=0.0015`, `SPARE_SWITCH_STEP=250`, `OUT` default `D:/OrbitDeck/.tmp-models-build/dump/parity_ts.csv`; injects `RW2_BEARING_DEGRADATION` once at s=0 with `friction_rate_per_sec`, commands `ADCS_SWITCH_WHEEL_SPARE` at s=250, writes 21 values/step at `toPrecision(17)`.
- Contracts/invariants: column order must match C++ `snapshot()` (lat, lon, vel, busV, soc, 4 speeds, 4 currents, 4 temps, 4 frictions) and length must be 21 (throws otherwise); mirrors `parity_run()` exactly.
- Cross-refs: `src/web/src/sim/physicsEngine.ts` (`SatelliteDigitalTwin`), `src/web/src/sim/spacecraftModels.ts` (`SPACECRAFT_MODELS[0]`), `vitest.parity-dump.config.ts`.
- Observations: hard-coded absolute output path `D:/OrbitDeck/...` (line 11) — non-portable inside a tracked tool; it is a dump generator living in a `describe/it` block with no assertion, so `vitest` "passes" by writing a file.

### src/models/twin/tools/ts_parity_fallback.test.ts (44 lines) [tracked]
- Purpose: same dump as above but forces the TS sine-fallback orbit path (`orbitPropagator = null`) — a diagnostic for the pre-SGP4 parity divergence.
- Key exports/symbols: duplicate constants; `dump(twin, out)` helper; output `D:/OrbitDeck/.tmp-models-build/dump/parity_ts_fallback.csv`.
- Contracts/invariants: same 21-field order; deliberately produces a DIFFERENT vector from the SGP4 path, so its output must never be confused with `parity_golden.txt`.
- Cross-refs: ts_parity_dump.test.ts, vitest.parity-dump.config.ts (includes both files).
- Observations: near-duplicate of the dump test (constants and dump body copied) — a column-order change must be made twice; hard-coded D: path at line 40.

### src/models/twin/tools/vitest.parity-dump.config.ts (15 lines) [tracked]
- Purpose: standalone vitest config so the parity dump tests can run without the web suite.
- Key exports/symbols: `defineConfig` with root/dir = tools dir, alias `@shared → ../../../shared`, `server.fs.allow: ['D:/OrbitDeck']`, test environment jsdom, include exactly the two dump tests, timeout 60 s.
- Contracts/invariants: resolves `@shared` for physicsEngine imports; the `fs.allow` absolute path is what lets vitest read files outside the tools root.
- Cross-refs: both dump tests; web tsconfig alias convention.
- Observations: `server.fs.allow: ['D:/OrbitDeck']` (line 8) hard-codes the machine's checkout path — the config silently breaks on any other drive/layout, and it is a tracked file.

### src/models/twin/verify_twin.cpp (741 lines) [tracked]
- Purpose: assertion harness for the compiled twin — gates G1–G7 with non-zero exit on violation.
- Key exports/symbols: `CHECK` macro (62 invocations), `state_finite`, `fnv1a` (FNV-1a 64 over IEEE-754 bytes, offset 14695981039346656037, prime 1099511628211), `snapshot` (21 doubles), `parity_run` (the canonical replay); gate bodies G1 (nominal currents <0.5 A, SoC == 91.25 exactly, cell temp band), G2 (μ ramp 0.011→0.085 at 0.0015/s = 4934 steps; pin map current 2.970350 ±0.01, total ≥ map−0.01 and total−map<0.5, temp 71.6065 ±0.1), G3 (|lat|≤90 over 571,200 steps, swing ±>80), G4 (self-determinism + hash equality), G5 (reset nominals, telecommand accept/reject/null, K7-05 de-energize, injection guard), G7 (droop pin 2450→2210 RPM ±1; TWIN-01 five pins: 2449.16 ±0.01, formula-consistent ±1e-5, no-snap ≥0.5, I_torque −0.090164 ±1e-4, 5000-step convergence to 2198 ±0.01; cell equilibrium 21.6 ±1e-6), G6 (strict golden parser: 1..16 hex digits, one value, skip prose/box-drawing lines).
- Contracts/invariants: golden vector is exactly ONE hash — anything else (missing/empty/prose/non-hex) is ABSENT and hard-fails unless `ORBITDECK_DESCOPE_TS_CPP_PARITY`; G6 compares against whatever `parity_golden.txt` holds, and the PARITY NOTE forbids fabricating or hand-tuning the hash; the two execution branches of G6 mean exactly one of its two CHECKs runs per invocation; G4 proves self-determinism only.
- Cross-refs: orbitdeck_twin_model.h (header-only include), CMakeLists.txt (ctest passes parity_golden.txt), README gate documentation, `src/web/tests/unit/tsCppParity.test.ts`.
- Observations: G2's hold loop re-reads `i_fault` every step and the final `rw_frictions[1]` is asserted `< 0.086` (verify_twin.cpp:257) — consistent with 0.085010. G5 asserts post-telecommand `rw_frictions[1] == 0.011` (line 407), which is a model CHOICE (switch resets the fault) not a TS-parity claim. The PARITY NOTE (lines 704-732) is the authoritative statement that G6 is red by design; comment text is dated 2026-10-14 and still quotes `8834ee2acbb4375e` as the C++ hash while the README's later measurement is `00fff8b8c443fbd3` — the note itself says it was re-measured "after nodal precession landed", i.e. pre-TWIN-01.

### src/models/twin/verify_twin.exe (121,727 bytes) [tracked]
- Purpose: committed Windows PE build of the harness (structural read: `MZ` DOS header, PE offsets; no source-level content).
- Key exports/symbols: none recorded beyond it being the compiled `verify_twin`; mtime 2026-10-20 10:15, i.e. predates TWIN-01 (2026-11-25) and the 2026-11-26 model edits.
- Contracts/invariants: none it can uphold — it is a STALE binary of a source file whose gates changed since; running it can produce verdicts the current source would not.
- Cross-refs: verify_twin.cpp, CMakeLists.txt, README build instructions.
- Observations: a build artifact is tracked in git (121 KB binary), and it is stale relative to `verify_twin.cpp` (which gained TWIN-01 pins and the G6 parser rework after this binary was produced). This is the same class as the tracked `.pyc` files below.

### src/models/twin/shared (1 line, 27 bytes) [untracked] (PROTECTED — read only, never modified)
- Purpose: none functional — the file contains the single CRLF-terminated line `[1/3] compile model - lib`, a fragment of CMake/Ninja build output.
- Key exports/symbols: none.
- Contracts/invariants: protected path per task instructions; nothing imports or references it (`git status` shows it as untracked `??` only). Its name collides with the concept of a shared directory, but no consumer resolves `src/models/twin/shared`.
- Cross-refs: none found.
- Observations: almost certainly an accidental shell redirect (`... > shared`) from a build session, left in the tree; since it is untracked and protected, it can only be cleaned up by the user. It is the sole untracked entry in the whole scope.

---

## src/models/ml

### src/models/ml/train_on_real_data.py (829 lines) [tracked]
- Purpose: retraining pipeline — trains four IsolationForest detectors (ADCS, POWER_EPS, THERMAL, SENSOR_SOLAR) on NASA Telemanom + ESA OPS-SAT data, exports joblib bundles, ONNX graphs, and the frontend metadata JSON, then syncs deployed ONNX copies.
- Key exports/symbols: `find_repo_root()` (bounded 6-level walk-up to a dir containing `datasets`, `ORBITDECK_ROOT` override); path constants `TELEMANOM_TRAIN/TEST`, `LABELS_CSV`, `OPSSAT_SEGMENTS`, `MODELS_OUT`, `ONNX_OUT`, `META_OUT` (`src/web/src/data/mlTrainedModelsMetadata.json`); `CHANNEL_MAP` (A/G→ADCS; P/E→POWER_EPS; T/F→THERMAL; M/S/D/R/C→SENSOR_SOLAR); `MAX_FEATURES=26`, `MAX_ROWS_PER_CHANNEL=4000`; `featurize` (value, lags 1/2/3/5/10, diffs 1/2/3/5, rolling stats w=20 and w=60, median, pads slots 18–25 with 0.0), `decimate_chunk_mean` (fixed-stride chunk mean, drops partial tail), `label_sequences` (validates `anomaly_sequences`), `load_labels` (one row per channel, fail-fast), `load_telemanom`, `load_opssat`, `train_subsystem` (StandardScaler + IsolationForest(100 trees, contamination=0.03, random_state=42); threshold = (1−contamination) percentile of TRAIN scores), `export_onnx` (skl2onnx, `score_samples` option keyed by the IF `id`, opset 17 / ai.onnx.ml 3, parity on 100 real rows < 1e-5), `_merge_runs` (gap ≤3), `evaluate_subsystem` (labeled TEST split, train-time z-score constants, point- and event-level P/R/F1/PR-AUC, per-channel dict, D-07 aggregation asserts), `main` with `--no-eval`, `--subsystem`, `--eval-only`.
- Contracts/invariants: metadata `thresholdDefinition` — app score = `−IsolationForest.score_samples(scaled)`; ONNX `scores` output = `decision_function` = score_samples − offset_ (different scale, documented in `parityScoreTransform`); normalization constants are full-series train-split statistics persisted under `normalization.channels`; a `--no-eval` retrain must CARRY FORWARD the prior `evaluation` block and mark it `evaluationCarriedOver`; `labeledChannelsUnmappedToDetectors` survives non-eval runs; `retrainedOn` stamped only when something actually trained; `deployedDigests` never carried across runs; non-finite channel/corpus values are skipped (Telemanom, loudly) or refused (OPS-SAT, ValueError); a test npy with any non-finite value becomes a per-channel `error`, excluded from aggregates; D-07 asserts per-channel TP/FP/FN and event counts sum EXACTLY to the point/event totals.
- Cross-refs: consumes `datasets/raw/**`; writes `src/models/ml/*.joblib`, `src/models/ml/onnx/*.onnx`, `src/web/src/data/mlTrainedModelsMetadata.json`; calls `tools/sync_onnx_to_public.py`; metadata consumed by `src/web/src/components/ml/MLAnomalyMonitorModal.tsx` and `mlMetadataHonesty.ts`; pinned by the `test_train_*.py` suite, `src/server/tests/mlMetadataHonesty.test.ts`, and the CI step `train_on_real_data.py --subsystem ADCS --no-eval`.
- Observations: `load_opssat` returns norms under the key `"opssat_segments"` (line 262) while `evaluate_subsystem` looks norms up by Telemanom `chan_id` — harmless (OPS-SAT has no labelled channels) but the two lookup spaces silently differ. `export_onnx` wraps the already-fitted scaler+model in a Pipeline (line 318) and relies on skl2onnx output names (`score_samples`, `scores`) — the parity check is the only guard against a version drift renaming them. `evaluate_subsystem` computes `average_precision_score` on the concatenated set (line 495) without an all-one-class guard (per-channel guards exist at line 468) — a pathological corpus would warn rather than raise.

### src/models/ml/convert_esaadb.py (447 lines) [tracked]
- Purpose: ESA-ADB Mission 1 channel/telecommand converter — safe-format archive extraction to `time,value` CSVs + manifest, with pickle refusal (C5), member selection by extension (K7-22), and a `--register-existing` manifest rebuild mode.
- Key exports/symbols: `find_repo_root()`, `SRC`/`OUT`/`CHANNELS_OUT`, `PICKLE_REFUSAL`, module `manifest` (`converted`, `failed`, `refusedPickle`, `source`), `load_dataframe_safely` (refuses pickle magic `0x80` + protocol ≤5 and `.p/.pkl/.pickle`; NPZ via `allow_pickle=False`; CSV/JSON otherwise), `_pick_member` (extension priority `.csv`→`.json`→`.npz`, else None), `convert_channel` (time-column detection incl. strict ISO-8601 probe; `index`-named numeric columns excluded; prefers a column literally named `value`), `register_existing_csvs`, `_main` (channel sweep + telecommand sweep capped at 50 with truncation recorded).
- Contracts/invariants: NEVER `pickle.load` on untrusted archives (arbitrary code execution; no hardened mode exists); a channel with no numeric value column, no timestamp column, no data rows, or only a row-id `index` column must FAIL LOUDLY and never be registered as converted (K7-24); the injected DataFrame position must never become `value`; timestamps must not be silently dropped; telecommand sweep filters `.zip` BEFORE applying the cap and records `telecommandsAvailable/Skipped/Truncated`.
- Cross-refs: output consumed by server `/api/telemetry/esaadb` endpoints; pinned by `test_convert_esaadb.py` and `test_convert_valuecolumn_bug.py`; sibling of the MLF-1 repo-root anchoring fix.
- Observations: `convert_channel` catches nothing itself; a ragged-row `ParserError` propagates to the `_main` catch-all (line 376), and the test at test_convert_valuecolumn_bug.py:400-403 documents/drives that same try/except. The sweep is behind `__main__` (line 436), so importing the module has no filesystem side effects — but the fixture docstring in test_convert_valuecolumn_bug.py:49-55 still claims the opposite.

### src/models/ml/mlMetadataHonesty.ts (422 lines) [tracked]
- Purpose: honesty layer over the generated ML metadata — metric summaries that always travel with their counterweight, plus a fail-closed freshness gate.
- Key exports/symbols: `MlEvaluationBlock`, `MlMetricBlock`, `ML_METADATA_FRESHNESS_BUDGET_DAYS = 180`, `MlMetricSummary`, `summarizeMetrics` (event recall FIRST with caveats; ADCS 0.647 event recall vs 0.0249 point precision / 15,579 FP documented in-file), `MlFreshness` (`current|stale|undated`), `assessMetadataFreshness` (injected `now`; missing/unparseable `computedAt` = `undated`, NOT current; future-dated clamps `ageDays` to 0 and names the anomaly), `isPresentableAsCurrent`, `distinctEvaluationDates` (full-timestamp comparison), `buildMlHonestyReport`.
- Contracts/invariants: `undated` and `stale` are never presentable as current; no branch may emit a negative `ageDays` (single clamp at line 295); the `MlFreshness` enum is fixed at three values by consumer compatibility; `distinctEvaluationDates` compares full timestamp strings (shipped metadata carries four distinct timestamps over three calendar days).
- Cross-refs: `src/web/src/components/ml/MLAnomalyMonitorModal.tsx` imports `distinctEvaluationDates` (documented production caller); the staleness half is consumed only by `src/server/tests/mlMetadataHonesty.test.ts`; reads the shape of `src/web/src/data/mlTrainedModelsMetadata.json` but never edits it.
- Observations: `allPresentableAsCurrent` (lines 413-421) requires zero date spread, which the shipped staggered retrains make permanently false — correct per contract but the flag is effectively unreachable until all four models are evaluated together. The module cannot detect a MISSING `evaluation` block (only its date) — that gap is owned by `test_train_evaluation_preservation.py`.

### src/models/ml/test_convert_esaadb.py (145 lines) [tracked]
- Purpose: unit tests for the converter's C5 / K7-22 / K7-23 safety contracts and the `--register-existing` path.
- Key exports/symbols: `test_refuses_pickle_magic_bytes`, `test_refuses_pickle_extensions_even_without_magic` (incl. `.PKL`), `test_accepts_valid_csv_payload`, `test_accepts_valid_json_payload`, `test_accepts_valid_npz_payload_without_pickle`, `test_refuses_unsupported_binary_payload`, `test_pick_member_prefers_safe_extensions`, `test_register_existing_csvs_validates_header_and_counts_rows`.
- Contracts/invariants: pickle refused by magic bytes AND by extension; CSV/JSON/NPZ accepted; `_pick_member` returns None when no safe member exists; `register_existing_csvs` accepts only a `time,value` header with ≥1 data row and writes a manifest.
- Cross-refs: `convert_esaadb.py` (imports `load_dataframe_safely`, `_pick_member`, `PICKLE_REFUSAL` — the message is a contract).
- Observations: imports `src.models.ml.convert_esaadb` package-style and does NOT insert the repo root on `sys.path` (unlike the other three test modules) — it depends on pytest rootdir/conftest supplying it; running it standalone from another cwd will ImportError.

### src/models/ml/test_convert_valuecolumn_bug.py (408 lines) [tracked]
- Purpose: K7-24 RED→GREEN audit tests driving the real `convert_channel` against an isolated `ORBITDECK_ROOT`.
- Key exports/symbols: `_make_zip`, `isolated_root` fixture (env var + fresh import + monkeypatched output constants), `_run_channel`; tests `test_value_column_is_telemetry_not_row_index`, `test_value_column_when_value_is_not_first_data_column`, `test_no_value_column_uses_first_numeric_not_row_index`, `test_real_index_column_is_not_masked_by_injected_position`, `test_reviewer_p1_shape_time_index_reading`, `test_row_id_only_channel_fails_loudly`, `test_bom_prefix_does_not_corrupt_value`, `test_iso8601_timestamp_column_not_named_time_is_detected`, `test_numeric_column_is_never_misread_as_time`, `test_mixed_timestamp_column_fails_loudly`, `test_truncated_final_line_dropped_honestly`, `test_header_only_channel_fails_loudly`, `test_ragged_row_fails_loudly_not_silent`.
- Contracts/invariants: telemetry `value` must be the measurement ([1.5,2.5,3.5]) never row positions ([0,1,2]) or row ids ([5,6]); a row-id-only channel fails with the column named; UTF-8 BOM stripped; an ISO-8601 column is detected only when EVERY non-null value parses (strict mode rejects plain numbers); mixed timestamp columns fail; a truncated final row drops as NaN with an honest count.
- Cross-refs: `convert_esaadb.py` (`convert_channel`, `_pick_member`, module constants); fixture monkeypatches `CHANNELS_OUT`, `OUT`, `manifest`.
- Observations: the `isolated_root` docstring (lines 49-55) claims the module runs its sweep at import with no `__main__` guard — stale; `convert_esaadb.py:436-447` now guards it. The fixture remains correct because it sets `ORBITDECK_ROOT` before import regardless.

### src/models/ml/test_train_evaluation_preservation.py (194 lines) [tracked]
- Purpose: K7-28 regression tests — a `--no-eval` retrain must not destroy the published `evaluation` block or the unmapped-channels honesty field.
- Key exports/symbols: `_preserve_prior_evaluation` helper mirroring production; class `TestEvaluationIsNotDestroyedByANoEvalRetrain` (5 tests, incl. a source-scan asserting `evaluationCarriedOver`, `prior_eval`, and the wholesale overwrite still exist in train_on_real_data.py) and `TestShippedMetadataRetainsEveryEvaluationBlock` (every subsystem has `evaluation`; ADCS event recall 0.6470588235294118, FP 15579, point precision 0.024910809288352005; `labeledChannelsUnmappedToDetectors` is a non-empty array).
- Contracts/invariants: shipped metadata numbers are pinned at exact values; an unmarked stale evaluation is forbidden; preservation must be marked with `evaluationCarriedOver` naming the original `computedAt` and `--no-eval`.
- Cross-refs: `train_on_real_data.py`, `src/web/src/data/mlTrainedModelsMetadata.json`, `src/server/tests/mlMetadataHonesty.test.ts`.
- Observations: line 100's ternary (`... if ... else True`) is a no-op that always passes — a dead assertion. The source-scanning test (lines 124-140) fails on a marker-string reword even if behaviour is intact (brittle by design, stated).

### src/models/ml/test_train_nan_channel.py (129 lines) [tracked]
- Purpose: defect audit for zero-/partial-NaN Telemanom channels poisoning the detector and the published normalization constants.
- Key exports/symbols: `telemanom_root` fixture; `test_all_nan_channel_is_skipped_not_poisoning`, `test_channel_with_partial_nan_is_skipped`, `test_decimate_final_partial_chunk_dropped_not_padded`.
- Contracts/invariants: a channel with ANY non-finite value is skipped entirely — absent from norms, X, and records; X stays finite; `decimate_chunk_mean` drops the final partial chunk (len 10, target 4 → [1,4,7]); len ≤ target returns the input object untouched (`is` identity pinned).
- Cross-refs: `train_on_real_data.py` (`load_telemanom`, `decimate_chunk_mean`, `MAX_FEATURES`).
- Observations: the docstring records two NEGATIVE audit answers (no off-by-one in decimation; no train/val leakage) so they are not re-litigated — useful provenance, no defect found.

### src/models/ml/test_train_nan_guard_extended.py (150 lines) [tracked]
- Purpose: K7-25 extended guard tests — the OPS-SAT corpus and the evaluation test split share the Telemanom NaN-poisoning exposure.
- Key exports/symbols: `opssat_csv` fixture, `_bundle_for_feats`, `_write_labels_csv`; `test_opssat_all_nan_corpus_refuses_to_train`, `test_opssat_partial_nan_corpus_refuses_to_train`, `test_opssat_finite_corpus_still_trains`, `test_opssat_non_adcs_subsystem_ignores_file`, `test_corrupted_test_npy_is_not_silently_scored`.
- Contracts/invariants: `load_opssat` raises ValueError naming the non-finite count; a finite corpus still trains (regression guard); non-ADCS subsystems never read the corpus; a corrupted test npy becomes a per-channel `error` and contributes nothing to `pointLevel.totalPoints` / `scoredChannels`.
- Cross-refs: `train_on_real_data.py`; the D-07 per-channel assertion contract.
- Observations: `_bundle_for_feats` fits a real (tiny) IsolationForest per test — the threshold is a median of random-feature scores, so the test asserts only aggregate exclusion, never detection quality (correctly scoped).

### src/models/ml/test_train_pipeline_helpers.py (390 lines) [tracked]
- Purpose: unit tests for the preprocessing contracts — decimation, featurization, label parsing.
- Key exports/symbols: `TestDecimateChunkMean` (9 tests incl. a uniform-stride proof and per-chunk exact-mean loop), `TestFeaturize` (shape (n,26) float64; slot 0 value; slots 1–5 lags 1/2/3/5/10 with `series[t]` fallback; slots 6–9 diffs with 0.0 fallback; padding slots 18–25 strictly 0.0; short series 1…59; single-element slot-by-slot values; empty series; rolling-stat values at t=25), `TestLabelSequences` (valid intervals, empty list, single-point, boundary [0, num_values−1], pandas Series input, ten malformed shapes, negative/inverted/end==n/end>n/mixed-invalid).
- Contracts/invariants: the 26-slot layout and the 18–25 zero-padding block are the model's feature contract — the ONNX input width (`FloatTensorType([None, 26])`) and the browser's z-score fallback both depend on it; `label_sequences` bounds are `0 <= s <= e < num_values`.
- Cross-refs: `train_on_real_data.py`; `MAX_FEATURES`.
- Observations: none — this file is the canonical prose-free spec for feature semantics.

### src/models/ml/detector_adcs.joblib (842,504 bytes) [tracked]
- Purpose: trained ADCS detector bundle (structural: pickle protocol 5 opening `0x80 0x05`, embedding `sklearn.preprocessing._data.StandardScaler` and `IsolationForest`).
- Key exports/symbols: dict `{"scaler": StandardScaler, "model": IsolationForest}` per `train_subsystem`; loaded by `--eval-only` and by serve-side scoring.
- Contracts/invariants: scoring must use the metadata's stored `threshold` and `normalization.channels`; the ONNX counterpart `onnx/detector_adcs.onnx` must agree with it (parity < 1e-5 at export time, 100 real rows).
- Cross-refs: `train_on_real_data.py`; `src/web/src/data/mlTrainedModelsMetadata.json` (ADCS entry); `onnx/detector_adcs.onnx`.
- Observations: pickle format — carries the same deserialization hazard class as the ESA-ADB archives (safe only because it is a committed artifact); mtime 2026-10-20 08:34, later than the other three (all 2026-09-05), matching the ADCS re-evaluation/staleness discussion.

### src/models/ml/detector_power_eps.joblib (1,016,920 bytes) [tracked]
- Purpose: trained POWER_EPS detector bundle (pickle: StandardScaler + IsolationForest).
- Key exports/symbols / Contracts / Cross-refs: as `detector_adcs.joblib`, for POWER_EPS.
- Observations: mtime 2026-09-05 13:21 (oldest bundle); no scikit-learn version pin accompanies it, so a library upgrade that changes pickle internals surfaces only at load time.

### src/models/ml/detector_sensor_solar.joblib (787,064 bytes) [tracked]
- Purpose: trained SENSOR_SOLAR detector bundle (pickle: StandardScaler + IsolationForest).
- Key exports/symbols / Contracts / Cross-refs: as `detector_adcs.joblib`, for SENSOR_SOLAR (event recall 0.967 per mlMetadataHonesty.ts).
- Observations: mtime 2026-09-05 13:25.

### src/models/ml/detector_thermal.joblib (910,616 bytes) [tracked]
- Purpose: trained THERMAL detector bundle (pickle: StandardScaler + IsolationForest).
- Key exports/symbols / Contracts / Cross-refs: as `detector_adcs.joblib`, for THERMAL (evaluation `computedAt 2026-10-08T08:28:23Z` per mlMetadataHonesty.ts).
- Observations: mtime 2026-09-05 13:23 — older than the evaluation timestamp recorded for THERMAL, consistent with a later eval-only/retrain metadata refresh touching only the JSON.

### src/models/ml/onnx/detector_adcs.onnx (642,322 bytes) [tracked]
- Purpose: browser-inference ONNX graph for the ADCS detector (structural: protobuf header `skl2onnx 1.20.0`, `ai.onnx` domain, graph begins with a `Scale` node; output names `label`, `scores`, `score_samples`; `variable` string ×101).
- Key exports/symbols: one input `input: float[N, 26]`; outputs `label`, `scores` (= decision_function), `score_samples` (= sklearn score_samples).
- Contracts/invariants: app anomaly score = `−score_samples` = `−(onnx 'scores' + offset_)`; export-time parity against sklearn < 1e-5 on 100 real feature rows; the deployed copy under `src/web/public/models/onnx/` must be byte-identical (sha256 recorded in metadata `onnx.deployedDigests`; CI gate `python tools/sync_onnx_to_public.py --check`).
- Cross-refs: `train_on_real_data.py` `export_onnx`; web `mlAnomalyDetectorService.ts`; metadata `onnx.ADCS`.
- Observations: mtime 2026-10-20 08:35, one minute after its joblib — the pair was regenerated together.

### src/models/ml/onnx/detector_power_eps.onnx (730,199 bytes) [tracked]
- Purpose: ONNX graph for POWER_EPS (same skl2onnx 1.20.0 / opset structure and output naming as the ADCS graph).
- Key exports/symbols / Contracts / Cross-refs: as `detector_adcs.onnx`, for POWER_EPS.
- Observations: mtime 2026-09-05 13:22.

### src/models/ml/onnx/detector_sensor_solar.onnx (614,773 bytes) [tracked]
- Purpose: ONNX graph for SENSOR_SOLAR (same structure).
- Key exports/symbols / Contracts / Cross-refs: as `detector_adcs.onnx`, for SENSOR_SOLAR.
- Observations: mtime 2026-09-05 13:25.

### src/models/ml/onnx/detector_thermal.onnx (676,600 bytes) [tracked]
- Purpose: ONNX graph for THERMAL (same structure).
- Key exports/symbols / Contracts / Cross-refs: as `detector_adcs.onnx`, for THERMAL.
- Observations: mtime 2026-09-05 13:24.

### src/models/ml/__pycache__/convert_esaadb.cpython-314.pyc (16,500 bytes) [tracked]
- Purpose: Python 3.14 bytecode cache of `convert_esaadb.py` (structural: CPython magic `2b0e 0d0a`, flags 0, embedded source mtime).
- Key exports/symbols: compiled module object — not a source contract.
- Contracts/invariants: NONE. `.gitignore:81-85` records that `src/models/ml/__pycache__/*.pyc` "were tracked by accident and showed as modified on every interpreter run" and ignores `__pycache__/` + `*.pyc` going forward — but ignoring does not untrack, so these two files remain in the index.
- Cross-refs: `convert_esaadb.py` is the source of truth.
- Observations: tracked generated bytecode, compiled by CPython 3.14 (newer than anything the training scripts document); every interpreter run dirties the working tree for anyone who stages it.

### src/models/ml/__pycache__/train_on_real_data.cpython-314.pyc (46,642 bytes) [tracked]
- Purpose: Python 3.14 bytecode cache of `train_on_real_data.py` (same magic `2b0e 0d0a`).
- Key exports/symbols: compiled module object.
- Contracts/invariants: NONE — see the sibling entry; ignored by policy, tracked by accident.
- Cross-refs: `train_on_real_data.py`.
- Observations: 46 KB of bytecode in version control that no diff can review against its source; same class as the tracked `verify_twin.exe`.

---

## src/shared

### src/shared/aarCanonicalization.ts (204 lines) [tracked]
- Purpose: the single implementation of the AAR certificate-hash canonicalization, shared by server (`persistence.ts` buildCertificateHashInput) and client (`QualificationCertificateModal.tsx`), so JSON key order cannot silently diverge.
- Key exports/symbols: `CertificateHashRecord` (scenarioId, scenarioTitle, startTime, endTime, durationSeconds, status, score, reactionTimeSeconds, stepsCompleted, totalSteps, telemetryLogCount, certNumber, successAssessment?, seniorBaselineComparison?); `buildCertificateHashInput(record, certNumber = record.certNumber)`; internal `normalizeHashField`, `canonicalDeep`.
- Contracts/invariants: top-level key order is the backward-compatibility contract — new fields (`successAssessment` S1/W56, `seniorBaselineComparison` W59/ISS-18) are added LAST and absent fields must stay `undefined` (JSON.stringify omits them) so every previously-issued certificate hash stays verifiable; `NaN/±Infinity` in any numeric field THROWS (fail-closed; no sentinel that could collide), `-0` collapses to `0`; object-valued `seniorBaselineComparison` is deep-canonicalised with SORTED keys at every depth (the client builds it expert-first, the server's zod parse reorders it — without sorting, every baseline-bearing AAR failed `matchesClientHash`); the whole baseline object (incl. `basis`) is hashed so an estimate cannot be relabelled as a measurement without changing the digest.
- Cross-refs: `src/server/src/persistence.ts`, `src/web/src/components/aar/certificateHash.ts`, `QualificationCertificateModal.tsx`, `src/web/src/scenarios/campaignOrchestrator.ts`; `successCriteriaWiring.ts` `canonicalAssessment` feeds `successAssessment`.
- Observations: only the outer object's ordering is frozen; any future FIELD added before an existing one would invalidate historical hashes — the "add last" rule is comment-enforced, not type-enforced. K7-30 applied the non-finite guard to startTime/endTime after they were initially skipped (lines 174-175).

### src/shared/commandVocabulary.ts (136 lines) [tracked]
- Purpose: single-sourced flight-qualified telecommand vocabulary, trainee RBAC whitelist, and voice recognition grammar.
- Key exports/symbols: `FLIGHT_COMMANDS` (12: ADCS_SWITCH_WHEEL_SPARE, ADCS_ENTER_SAFE_HOLD, EPS_ISOLATE_BATTERY_CELL, EPS_SHED_NONESSENTIAL_LOADS, PROPULSION_PURGE_VALVE, ADCS_RESET_STAR_TRACKER, TELEMETRY_QUERY_ADCS_SUBSYSTEM, ADCS_SWITCH_SECONDARY_STAR_TRACKER, EPS_ENABLE_EMERGENCY_SHEDDING, COMMS_REACQUIRE_SIGNAL, EPS_RESTORE_BUS_SEGMENT, EPS_CYCLE_SENSOR_RAIL); `FlightCommand`; `ENGINE_ONLY_COMMANDS` (EPS_DISABLE_EMERGENCY_SHEDDING, EPS_RESTORE_PAYLOAD_POWER, SET_ATTITUDE_MODE); `ACCEPTED_SCENARIO_COMMANDS` (union); `TRAINEE_ALLOWED_COMMANDS` (3: TELEMETRY_QUERY_ADCS_SUBSYSTEM, ADCS_SWITCH_SECONDARY_STAR_TRACKER, COMMS_REACQUIRE_SIGNAL); `VOICE_COMMAND_PHRASES` (Record<FlightCommand, readonly string[]>).
- Contracts/invariants: every uplink picker enumerates FLIGHT_COMMANDS only, so a command a scenario cites must be IN it or it is unreachable (S7 dead-end lesson); every `TRAINEE_ALLOWED_COMMANDS` entry must be a member of `FLIGHT_COMMANDS` (asserted by shared-invariants tests); `VOICE_COMMAND_PHRASES` is a `Record<FlightCommand,…>` so a new command fails to compile until a voice phrase exists; `ADCS_SWITCH_WHEEL_SPARE` is deliberately instructor-only; the file header's claimed count "9 commands" (line 33-34) is superseded by G2 additions.
- Cross-refs: `src/server/src/server.ts` (RBAC telecommand_uplink gate), `MultiplayerRoomModal.tsx`, `MissionDebriefModal.tsx`, `AICoPilotModal.tsx`, `TelemetryDashboard.tsx`, `CommandConsole.tsx`, `VoiceIOButton.tsx`; `scenarioSchema.ts` builds its command allow-list from `ACCEPTED_SCENARIO_COMMANDS`; `commandVocabularyValidation.ts`.
- Observations: header comment at lines 33-36 says "The vocabulary is now 9 commands" while the array holds 12 — the G2 contributed-fault commands (COMMS_REACQUIRE_SIGNAL, EPS_RESTORE_BUS_SEGMENT, EPS_CYCLE_SENSOR_RAIL) landed after that sentence and were not counted. `commandVocabularyDepth.test.ts` is cited as pinning the count at 9; if it still does, it is stale (depth test not in this scope — flag for the web-tests reader).

### src/shared/commandVocabularyValidation.ts (145 lines) [tracked]
- Purpose: scenario-command-reference uplink-surface audit — enumerates engine-reachable commands that no uplink surface offers, and which packs cite them.
- Key exports/symbols: `UPLINK_SURFACE_GAPS` (literal array: EPS_DISABLE_EMERGENCY_SHEDDING, EPS_RESTORE_PAYLOAD_POWER, SET_ATTITUDE_MODE); `hasUplinkSurface(command)`; `CommandUplinkAuditEntry`, `CommandUplinkAudit`; `auditCommandUplinkSurface(scenarios)`; `parseCommandReference(snippet)` (delegates to `parseScenarioCommandReference`).
- Contracts/invariants: `UPLINK_SURFACE_GAPS` is a hand-maintained LITERAL, not computed from ENGINE_ONLY_COMMANDS, so a promotion/removal requires editing both lists deliberately; the audit is fail-closed — any gap is always reported and `ok` is false when the entry set is non-empty; cited gaps sort above uncited; the reference grammar is single-sourced from `scenarioSchema.ts:SCENARIO_COMMAND_REFERENCE_PATTERN`.
- Cross-refs: `scenarioSchema.ts` (parseScenarioCommandReference), `commandVocabulary.ts`, `src/server/tests/commandVocabularyValidation.test.ts`.
- Observations: none functional; the long header is a provenance record of the S7 promotion (EPS_ENABLE_EMERGENCY_SHEDDING) and the deliberately-unfixed residual.

### src/shared/commercial.ts (690 lines) [tracked]
- Purpose: the commercial contract — single-sourced plan catalogue, limits, feature flags, entitlement shapes and codes, so server enforcement and client paywall cannot drift.
- Key exports/symbols: `PLAN_IDS` (`community, university, starter, pro, enterprise`); `BASELINE_FEATURES` (scenarioAuthoring, aarCertificateExport, federatedMl); `FEATURE_KEYS` (apiAccess, auditExport); `CONTRACT_FEATURES` (sso, onPremise); `FEATURE_ENFORCEMENT_SITES` (each flag → the route that delivers it); `COMMERCIAL_ENDPOINTS` (`/api/commercial/{plans,entitlements,account,session,usage,audit,billing/webhook}`); `PlanLimits` (maxRooms, maxTraineesPerRoom, maxNamedSeats, orgAarVisibilityDays); `PRICE_BASES` (`free|annual|contact`); `PlanDefinition`; `USD_PLANNING_RATE_INR = 83`; `PLANS` (Community free / seats 2 / 30-day org view; University ₹200,000/yr, 25 seats; Starter ₹600,000/yr, 100 seats; Pro ₹1,800,000/yr, unlimited seats; Enterprise contact, ₹10–20L indicative band, sso+onPremise); `HARD_MAX_ROOMS_PER_OPERATOR = 8`, `HARD_MAX_TRAINEES_PER_ROOM = 16`, `HARD_MAX_SEATS_PER_ACCOUNT = 500`; `TRAINING_SKU` (₹539,500 / $6,500 per day, `available: false`); `getPlan`, `DEFAULT_PLAN_ID = 'community'`, `TRIAL_LIMITS`, `COMMERCIAL_PLAN_IDS_AGREE` (compile-time proof), `ENTITLEMENT_CODES` (ENTITLEMENT_DENIED, PLAN_LIMIT_ROOMS/SEATS/TRAINEES, PLAN_FEATURE_REQUIRED, PLAN_INACTIVE, ACCOUNT_REQUIRED), `ACCOUNT_STATUSES` (`active|suspended|cancelled`), `EntitlementSet`, `LimitDecision`, `plansWithFeature`.
- Contracts/invariants: plan catalogue must be IDENTICAL server and client (it is public pricing-page data); which plan an account is on is server-only (never in the client); trial = absence of an account, NOT a rung on the ladder; the commercial unit is the NAMED SEAT / ORGANISATION — never per-room, never per-spacecraft; `maxRooms`/`maxTraineesPerRoom` are CONCURRENCY bounds and must never be marketed as quotas; `orgAarVisibilityDays` is a visibility window, not retention; hard ceilings live here and MUST match server constants (`MAX_ROOMS_PER_OPERATOR=8` in server.ts, `MAX_TRAINEES=16` in roomAdmission.ts — asserted server-side at import/test time); a plan can only LOWER a ceiling; refusal codes must be drawn from `ENTITLEMENT_CODES` so the client's join-failure classifier recognises them.
- Cross-refs: `src/server/src/auth.ts`, `src/server/src/commercial/{accounts,billing,entitlements}.ts`, `src/server/src/routes/commercial.ts`, `src/web/src/components/commercial/planBadge.test.tsx` / `PricingModal.tsx`; the repo is MIT and the physics engine is the product (selling identity/org/records, not software rights).
- Observations: `COMMERCIAL_PLAN_IDS_AGREE` (lines 590-592) is a real compile-time guard, but the HARD_* ceiling agreement with server constants is enforced outside this file (entitlements.ts / server.ts), so a ceiling drift is only caught where those asserts live. `TRAINING_SKU.available: false` is the honest not-yet-deliverable flag — do not flip without a delivery team.

### src/shared/faultNames.ts (107 lines) [tracked]
- Purpose: single source of truth for the twin fault vocabulary and the authored-name → engine-fault alias normalization.
- Key exports/symbols: `SUPPORTED_FAULT_TYPES` (7: RW2_BEARING_DEGRADATION, BATTERY_CELL2_THERMAL_RUNAWAY, STAR_TRACKER_LOCK_LOSS, PROPULSION_OVERPRESSURE, COMMS_LINK_LOSS, POWER_RAIL_FAILURE, SENSOR_RAIL_DROPOUT); `SupportedFaultType`; `DEFAULT_FALLBACK_FAULT = 'RW2_BEARING_DEGRADATION'`; `LIBRARY_SCENARIO_FAULTS` (SCN-ADCS-01/06/10→RW2_BEARING_DEGRADATION, SCN-EPS-02/05/09→BATTERY_CELL2_THERMAL_RUNAWAY, SCN-ADCS-03/08→STAR_TRACKER_LOCK_LOSS, SCN-PROP-04/07→PROPULSION_OVERPRESSURE); `normalizeFaultType(raw)` (trim + uppercase through the private alias table, unknown → null).
- Contracts/invariants: `LIBRARY_SCENARIO_FAULTS` keys are the server's room `ALLOWED_SCENARIOS` allowlist — a shipped library pack with no entry here cannot be selected when a room is created; aliases (BAT_CELL2_THERMAL_RUNAWAY, STAR_TRACKER_BLIND, PROP_TANK_LEAK, FRICTION_RAMP, EXOTHERMIC_THERMAL_RUNAWAY, SEU_RADIATION_BIT_FLIP, THERMAL_OVERPRESSURE_RAMP, CARRIER_LOCK_LOSS, TRANSPONDER_FAILURE, RAIL_FAILURE, BUS_UNDERVOLTAGE, SENSOR_POWER_LOSS, THERMISTOR_RAIL_LOSS) must cover every string the canonical YAMLs use; the header explicitly corrects an old claim that the server imports an `InjectAnomalySchema` enum from here — it does NOT (server.ts validates STRUCTURE only, twin no-ops unknown faults, SRV-L9).
- Cross-refs: `scenarioSchema.ts` (validates `inject.fault_type` through `normalizeFaultType`), `src/web/src/scenarios/faultRouting.ts` (re-exports and compiles against these), `src/server/src/server.ts` (imports LIBRARY_SCENARIO_FAULTS only), `src/web/src/sim/physicsEngine.ts` (raw-string switch, imports nothing from here), `src/scenarios/validate_archival_packs.ts`.
- Observations: the two-sided drift guarantee holds only for the WEB compile paths (header lines 21-23) — physicsEngine matches raw strings, so a vocabulary addition must also touch physicsEngine's switch or the twin no-ops silently.

### src/shared/federatedRounds.ts (237 lines) [tracked]
- Purpose: federated anomaly-detection round contract — contribution/result/receipt shapes, deterministic FedAvg aggregation, and the canonical round digest.
- Key exports/symbols: `FederatedSubsystem` (`adcs|eps|thermal|sensor_solar`); `FEDERATED_SUBSYSTEMS`; `RoundContribution` (operatorId, samples, subsystem, weightDelta length-6, receivedAt); `RoundResult`; `l2ClipUnit`; `weightDeltaNormIsBounded` (≤1+1e-9); `aggregateRound` (sorted-operatorId FedAvg, per-subsystem sample cap = median×4, throws on invalid sample counts / width mismatch / over-norm deltas); `roundResultCanonical` (sorted subsystem keys, no wall-clock inside); `RoundReceipt` (result, hex digest, RS256/HS256 signature).
- Contracts/invariants: contributions are NEVER raw telemetry (L2-clipped, noisy deltas); participants are authenticated operatorIds but updates are NON-PRIVATE — no formal DP claim is permitted; determinism: sorted-operatorId addition order + no randomness + median caps (order-independent) make a round bit-reproducible; the server MUST enforce the unit-norm bound (FED-2) and width match (FED-1) because a pure exported function cannot rely on callers; `totalSamples` reports RAW counts, not capped weights (the cap must not deflate the signed receipt).
- Cross-refs: `src/server/src/server.ts` (HTTP weightUpdate path), `src/web/src/services/federatedLearningService.ts`, `src/server/tests/federatedRounds.test.ts`, `federatedRoundsDepth.test.ts`, `src/web/tests/unit/federatedRounds.test.ts`.
- Observations: `l2ClipUnit` returns non-finite components as 0 rather than throwing — a NaN-safe choice, but it means a corrupted delta is silently zeroed and then accepted; the norm bound is the real guard and it rejects the pre-clip vector, so callers must clip first (torque/contract documented).

### src/shared/fodThresholds.ts (103 lines) [tracked]
- Purpose: frozen FOD rulebook threshold table plus the predicate functions the engine and UI evaluate against.
- Key exports/symbols: `FOD_THRESHOLDS` (frozen: adcs.rw2Friction baseline 0.011 / max 0.085 / ratePerSec 0.0015; adcs.rwCurrent nominal 0.35–0.45 A, warning 0.55 A / 3 frames, critical 0.85 A / 45 °C; eps.batteryCell nominal 15–25 °C, warning 35 °C, emergency 45 °C / 3.2 V; eps.bus nominal 27.5–28.5 V, critical 24.5 V / 1.5 s; propulsion.tankPressure nominal 14–18 bar, warning 21 bar); `isFodAdcsWarning(currentAmps, consecutiveFrames)` (`>` warning AND `>=` frames — boundary pinned); `isFodAdcsEmergency`, `isFodBatteryEmergency` (temp AND voltage), `isFodBatteryWarning` (FOD-1, previously a bare 35 literal), `isFodPropulsionWarning`; `ADCS_FAULT_TRIP_CURRENT_AMPS = 0.6` (S6, deliberately NOT a rulebook threshold — sits between 0.55 warning and 0.85 critical).
- Contracts/invariants: this table is asserted FIELD-FOR-FIELD by `src/web/tests/unit/fodThresholds.test.ts` — do not inject non-rulebook numbers into it (hence ADCS_FAULT_TRIP_CURRENT_AMPS lives OUTSIDE); the friction constants are the ones the engine actually uses (`min(0.085, 0.011 + elapsed·rate·intensity)`), and the deck's old "0.08" was unreachable; `warningConsecutiveFrames` with `>` would require 4 frames — `>=` is load-bearing.
- Cross-refs: `successCriteria.ts` (imports FOD_THRESHOLDS + isFodAdcsEmergency), `AICoPilotModal.tsx`, `CCSDSPacketInspectorModal.tsx`, `TelemetryDashboard.tsx`, `src/web/src/services/saraswatiToolUseService.ts` (`isRw2Fault` uses 0.6 A).
- Observations: `isFodBatteryEmergency` uses AND (both hot AND low voltage) while `isFodAdcsEmergency` uses OR — different semantics, intentional per the rulebook but easy to misread. `ADCS_FAULT_TRIP_CURRENT_AMPS` consumers are named in comments; a rename would be caught only by those call sites, not by the frozen table's test.

### src/shared/missionJournal.ts (459 lines) [tracked]
- Purpose: Mission Theater room-journal contract — event and mirror-sample shapes, per-room seq, SHA-256 hash chain, RS256 head signing/verification, and the chain verifier.
- Key exports/symbols: `JournalEvent` (seq, ts, kind `inject|clear|command|session`, actor, role, faultType?, intensity?, commandName?, parameters?, label?); `JournalMirrorSample` (seq, t, wallClockMs, channels, alarms); `RoomJournal` (roomId, scenarioId, spacecraftId, startedAt, lastActivityAt, events, mirrors, chainHead, chainHeadSig?, chainHeadSigAlgorithm?); `ChainVerdict` (reason union: tampered | webcrypto-unavailable | malformed | unsigned-head | bad-signature | gateway-key-unavailable); `journalEntryCanonical(payload, kind, prevHead)`; `sha256Hex` (WebCrypto → pure-JS FIPS 180-4 fallback with the K table); `verifyJournalHeadSignature`; `JournalHeadSignOutcome` (`signed|no-crypto|failed`); `signJournalHeadSignatureOutcome`, `signJournalHeadSignature` (legacy), `resetJournalHeadSignWarningsForTest`; `verifyJournalChain(j, publicKey?)`, `verifySignedJournal(j, publicKey)`; `sampleChannels(state)` (globalHealth, socPct, busVoltageV, rw2CurrentAmps, rw4CurrentAmps).
- Contracts/invariants: every entry (event OR mirror) carries a `seq` from ONE per-room counter in true append order, and `seq` is INSIDE the hashed payload (reordering is tamper-evident); the chain starts at `'GENESIS'`; verification merges events+mirrors on seq and requires integer strictly-increasing seq PER LIST plus globally unique seqs; a present signature verified WITHOUT a publicKey is `gateway-key-unavailable` (fail-closed, K6-04) — "cannot verify" is never "verified"; `webcrypto-unavailable` is distinct from `bad-signature` (JOURNAL-1); signing failures warn ONCE per reason (process-global set); SHA-256 digests are runtime-identical (WebCrypto or pure-JS).
- Cross-refs: `src/server/src/rooms/sessionStore.ts` (journaler), `src/server/src/server.ts` (GET journal/JWKS), `src/web/src/components/theater/MissionTheaterModal.*` tests, MissionTheaterModal UI.
- Observations: `warnedSignFailureReasons` is module-global mutable state — deliberate (warn once), but a long-lived gateway that recovers and re-breaks the same key will not re-warn. `sampleChannels` reads RW ids 2 and 4 only — a journal mirror cannot show RW-1/RW-3 current; deliberate (debrief overlay set) but a constraint for any new Theater chart. Typo-level: a stray duplicated `/**` at lines 246-247 leaves `/**` inside a block comment (harmless).

### src/shared/roomEvents.ts (263 lines) [tracked]
- Purpose: typed socket contract between web seats and the session gateway — event name unions, payload maps, and the room broadcast shape.
- Key exports/symbols: `MissionRole` (`instructor|trainee|observer`); `ClientToServerEvent` / `ServerToClientEvent` name unions; `MirrorStatePayload`; `HostCommandKind` (`inject|clear|command`); `HostCommandPayload`; `RemoteEffect`; `RoomSessionView` (client projection: instructorPresent, traineeCount, activeFaults; `hostMode?` deprecated); `RoomErrorPayload`; `RoomSessionBroadcast` (structural wire shape: roomId, scenarioId, spacecraftId, createdBy, sessionStartTime, createdAt, traineeSocketIds, instructorSocketId?, hostSocketId?, hostedBy?, activeFaults, `[k: string]: unknown`); `ServerToClientEventMap`, `ClientToServerEventMap`; `HostCommandIntentShape`; `ROOM_EVENT_NAMES_AGREE` (compile-time proof the legacy name unions equal the map keys).
- Contracts/invariants: single-writer rule — exactly one hosting console per room applies physics; the gateway stamps from/role/ts from the JWT (clients send intents only); `session_state_update` carries `RoomSessionBroadcast` (NOT `RoomSessionView` — the client derives instructorPresent/traineeCount); `hostMode` is a deprecated pass-through that new code must NOT read (use hostedBy / twinStore.isHosting); journal internals (`journal`, `journalSeq`, `journalReaders`, `lastMirrorSampleAtMs`) are deliberately omitted from the broadcast; the `[k: string]: unknown` catch-all exists so future wire fields do not falsely reject.
- Cross-refs: `src/server/src/server.ts` (typed `new Server<…>`), `src/web/src/services/socketService.ts` (typed `Socket<…>`; produces RoomSessionView), `MultiplayerRoomModal.tsx`, `useSeatOccupancy.ts`, `src/server/src/auth.ts`, `src/server/src/commercial/accounts.ts`.
- Observations: `_NamesAgree`/`_ClientNamesAgree` guard the NAMES only — a payload-shape drift between a map entry and the actual emit is unchecked at the type level. `RoomSessionView.activeFaults`/`sessionStartTime` have no doc comment while the count fields do — minor.

### src/shared/scenarioSchema.ts (283 lines) [tracked]
- Purpose: THE scenario DSL schema — vocabulary AND validation rules, single-sourced for web loader and server pack validator, plus the legacy flight-data template variant.
- Key exports/symbols: `SCHEMA_REQUIRED` (scenario_id, code, title, subsystem, difficulty, summary, historical_analog, trigger_time_s, inject, steps, success_criteria); `SCHEMA_SUBSYSTEMS` (`adcs|eps|propulsion|thermal|comms`); `SCHEMA_PHASES` (`detect|isolate|recover|verify`); `SCHEMA_DIFFICULTIES` (`Standard|Elevated|Critical`); `STEP_REQUIRED` (id, phase, label, description, action_required, consequences_if_skipped, time_limit_s); `SCENARIO_ID_PATTERN = /^SCN-[A-Z0-9]+-[0-9]{2,}$/`; `FLIGHT_DATA_TEMPLATE_REQUIRED`, `FLIGHT_DATA_TEMPLATE_STEP_REQUIRED`, `FLIGHT_DATA_TEMPLATE_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*-\d{3}$/`; `SCHEMA_INTENSITY_MIN = 0.1`, `SCHEMA_INTENSITY_MAX = 2`; `SCENARIO_COMMAND_REFERENCE_PATTERN = /^([A-Z][A-Z0-9_]*)(?:\([^)]*\))?$/`; `parseScenarioCommandReference`; `validateScenarioDocument(raw): string[]`.
- Contracts/invariants: `validateScenarioDocument` is the ONE rule set — server and web loaders both delegate to it (D-26); `inject.fault_type` must `normalizeFaultType` to a supported fault (K6R-12 — an invented name used to validate clean and silently fall back); intensity is bounded [0.1,2] on both `/inject/intensity` and `/inject/parameters/intensity` (the compileInjectBlock fallback path); step ids must be unique; time_limit_s must be positive; the flight-data variant is recognised ONLY when `fdir_checklist` exists and `steps` does not (D-28), and it validates `acceptance_criteria` / `consequence_if_delayed` instead; command snippets are validated via the shared reference grammar.
- Cross-refs: `src/web/src/scenarios/loader.ts` (`compileScenario` imports `validateScenarioDocument`; the live loader path), `src/server/src/server.ts` (`validateScenarioPack`), `ScenarioAuthoringModal.tsx`, `adoptionRegistry.ts`, `campaignOrchestrator.ts`, `commandVocabularyValidation.ts`, `src/scenarios/validate_archival_packs.ts`.
- Observations: `validateScenarioDocument` checks fault vocabulary but NOT `telemetry_signatures` (stated in validate_archival_packs.ts header) — that rule set is `compileTelemetrySignatures` in the web loader, unimportable from plain scripts, so the only gate is the web contract test. Required-key errors short-circuit (line 197 `if (errors.length) return errors`) — later rules never run on a doc missing a required key; callers get incomplete error lists by design.

### src/shared/successCriteria.ts (445 lines) [tracked]
- Purpose: the plain-language `success_criteria` evaluator — a regex-rule compiler turning authored criterion text into pass/fail/unevaluable verdicts against telemetry.
- Key exports/symbols: `CriteriaState` (structural view: timestamp, attitude.ratesDegS?, reactionWheels, starTrackers, battery, propulsion, rf.carrierLock?); `CriterionVerdict` (`pass|fail|unevaluable`); `CriterionContext` (state, history?, elapsedSeconds?, initialPropellantKg?, sustainedSeconds?); `CRITERION_RULES` (~19 `[RegExp, Rule]` pairs — RW-2 current drops, RW-4 commanded RPM, body rates, total recovery under N s, battery cell 2 isolated, bus voltage maintained, payload de-powered [hard-coded unevaluable], recovery completed within N s, ST-2 switch, ST-1 restored above N stars, ST-1 >N stars, attitude errors bounded [unevaluable], RF link maintained, tank pressure stabilized under N Bar, tank pressure envelope, PROP_VALVE_STATE Open|Closed, pressure below warning, no delta-V perturbation, propellant loss); `evaluateCriterion(text, ctx)`; `CriterionResult`, `ScenarioCriteriaResult`; `evaluateScenario(criteria, ctx)`; `isCriterionEvaluable(text)`; internal `threshold(m,label)` (non-finite capture → unevaluable, never fabricated fail), `maxAbs`; constants `ATTITUDE_DIVERGENCE_RATE_DEG_S = 0.05`, `ATTITUDE_PERTURBATION_RATE_DEG_S = 0.005`.
- Contracts/invariants: `unevaluable` is NOT a pass and never a fabricated fail; non-finite telemetry → unevaluable; non-finite THRESHOLD → unevaluable (a malformed `0.0.5` capture used to drive the fail branch into a signed certificate); the tank-pressure "stabilized" window is selected by WALL CLOCK (`sustainedSeconds` in seconds, K6R-14) not by sample count, and an insufficient history span is `unevaluable`; "drops to X" is an equality-style claim (`<= v`) so a deselected 0.000 A wheel passes a "0.0 A" target — BUT a dead/faulted/emergency/stalled wheel must FAIL (K6R-15); rules read their own thresholds out of the authored text, so a pack's number and the predicate cannot drift.
- Cross-refs: `successCriteriaWiring.ts` (assessMissionSuccess), `fodThresholds.ts`, `src/web/src/state/twinStore.ts`, `src/web/src/scenarios/epsStPackCriteria.test.ts`, `propPackCriteria.test.ts`, `src/web/tests/unit/archivalPropPackSatisfiable.test.ts`, `src/server/tests/successCriteria.test.ts`.
- Observations: two criteria are structurally `unevaluable` by design ("Payload safely de-powered…" — no payload-power field; "Attitude errors bounded < 0.02 deg" — no attitude-error field), and the src/scenarios README acknowledges these remain display-grade. The RW-4 "commanded to RPM" rule reads `speedRpm >= v` (actual speed), not a commanded target — a naming/behaviour mismatch worth noting for anyone editing the rule (successCriteria.ts:191-200).

### src/shared/successCriteriaWiring.ts (196 lines) [tracked]
- Purpose: the missing link from evaluated criteria to a single honest mission-success outcome that the certificate hash can cover.
- Key exports/symbols: `CriteriaAssessableRecord` (successCriteria?, scenarioId?); `MissionSuccessOutcome` (`verified|not-met|not-assessed|indeterminate`); `MissionSuccessAssessment` (scenarioId, outcome, verified, counts, results, reasons); `assessMissionSuccess(record, ctx)`; `canonicalAssessment(assessment)` (fixed key order, sorted `criterion=status` list, reasons EXCLUDED).
- Contracts/invariants: `unevaluable` is not a pass; NO criteria = `not-assessed`, NEVER a pass (an empty array would otherwise trivially satisfy "all passed"); any unevaluable criterion downgrades an otherwise-perfect run to `indeterminate`; a non-array `successCriteria` is `indeterminate` (broken record, not "no criteria"); `verified` is the single boolean a certificate may claim; `canonicalAssessment` excludes human prose so a wording edit cannot invalidate issued hashes.
- Cross-refs: `successCriteria.ts`, `aarCanonicalization.ts` (`successAssessment` field), `src/web/src/state/twinStore.ts`, `src/web/tests/unit/twinStoreSuccessAssessment.test.ts`, `src/server/tests/successCriteriaWiring.test.ts`.
- Observations: outcome precedence is failed > unevaluable > allPassed (lines 147-156) — a run with both a failure and an unevaluable is `not-met`, which is the stricter honest verdict; fine.

### src/shared/tleRegistry.ts (158 lines) [tracked]
- Purpose: single source of truth for the bundled orbital element sets, shared by the web client and the session gateway.
- Key exports/symbols: `BundledTle` (noradId, name, line1, line2, provenance `representative|real-stale`); `validateTleChecksum(line)` (NORAD mod-10: digits add value, `-` adds 1, last char excluded); `FLEET_TLES` (5 representative craft: 59112 Pixxel Firefly-01 SSO 97.4°, 59113 Firefly-02, 59120 GalaxEye Drishti-01 53°, 59121 Dhruva P-30 98.2°, 59122 ISRO IMS-1 98.0°); `ISS_FALLBACK_TLE` (25544, real-stale); `BUNDLED_TLE_REGISTRY` (Map); `TLE_CHECKSUM_VALID_IDS`; `TLE_STALE_IDS`.
- Contracts/invariants: these are REPRESENTATIVE demo TLEs, not live tracking (only ISS is real and deliberately stale); every bundled line must pass the NORAD checksum (all six were checksum-invalid in the server copy this replaced — the W59/A14-dupe drift that motivated the file); clients must treat `bundled-fallback` as offline reference and prefer a `celestrak` response; the server derives `BUNDLED_TLES` from this registry, so a new craft must be added HERE only.
- Cross-refs: `src/web/src/sim/spacecraftModels.ts`, `src/server/src/server.ts`, `src/web/tests/unit/tleRegistrySingleSource.test.ts`, `thermalPaletteParity.test.ts`, `unityTuningParity.test.ts`, `src/server/tests/streamsTleFleetDrift.test.ts`; the campaign YAML `spacecraft: isro-ims1-01` corresponds to 59122.
- Observations: `TLE_CHECKSUM_VALID_IDS` and `TLE_STALE_IDS` are computed from the same arrays, so a malformed new entry is caught by the exported set but nothing THROWS at import — the gate is the test, not the module.

### src/shared/package.json (3 lines) [tracked]
- Purpose: marks `src/shared` as an ES-module package (`{"type":"module"}`) so consumers can import its `.js`-suffixed TS paths.
- Key exports/symbols: `type: module`.
- Contracts/invariants: `"type": "module"` is why every shared import uses explicit `.js` extensions (source is `.ts`); changing it breaks Node/tsx resolution across server and scripts.
- Cross-refs: `tsconfig.json` below; every consumer in `src/server`, `src/web`, `src/scenarios/validate_archival_packs.ts`.
- Observations: no `dependencies` block on purpose — shared must stay dependency-free (it is imported by Docker server builds that never ship `src/web`).

### src/shared/tsconfig.json (12 lines) [tracked]
- Purpose: strict no-emit TypeScript config for the shared package.
- Key exports/symbols: `target ES2022`, `module ESNext`, `moduleResolution bundler`, `strict`, `skipLibCheck`, `forceConsistentCasingInFileNames`, `noEmit`, include `["*.ts"]`.
- Contracts/invariants: `strict` is required — every shared module's honesty contracts rely on it; `noEmit` means shared is always consumed as source by each package's bundler/tsc.
- Cross-refs: `package.json`, consumers' tsconfig path aliases (`@shared/*`).
- Observations: `moduleResolution: bundler` + explicit `.js` import specifiers is the combination that lets both vite and Docker-side tsc resolve the same files — subtle but load-bearing; changing the resolution mode would break one side or the other.

---

## src/scenarios

### src/scenarios/README.md (30 lines) [tracked]
- Purpose: states that the runtime-canonical scenario packs live in `src/web/src/scenarios/library/`, and that the subdirectories here are historical reference templates kept for provenance.
- Key exports/symbols: reconciliation record (2026-09-30 / 2026-10-08): recovery time budgets synchronised with the runtime copies; ADCS-RW-001 current thresholds resolve to `FOD_THRESHOLDS` (0.55 A warning); EPS-BAT-002 budget 240 s; 2026-10-13: PROP-VALVE-004 criteria aligned exactly with runtime twin (two unsatisfiable criteria removed).
- Contracts/invariants: "edits to runtime scenarios should be made in `src/web/src/scenarios/library/`"; "synchronized" is claimed per pack only on criteria that actually GRADE — ADCS-ST-003 and EPS-BAT-002 archival copies still carry two display-grade criteria with no machine predicate; do NOT read this README as claiming every archival criterion is machine-evaluable.
- Cross-refs: `src/web/src/scenarios/library/*`, `src/shared/scenarioSchema.ts` (flight-data variant, D-28), `src/scenarios/validate_archival_packs.ts`.
- Observations: this README's honest caveat is accurate against `successCriteria.ts` today (two rules return `unevaluable` by construction). No defect.

### src/scenarios/adcs/ADCS-RW-001.yaml (115 lines) [tracked]
- Purpose: archival flight-data template for reaction-wheel bearing degradation (runtime twin is `library/01_ADCS-RW-001.yaml`).
- Key exports/symbols: `scenario_id: adcs-rw2-bearing-degradation-001`, `code: ADCS-RW-001`, difficulty Standard; inject `target_component: reaction_wheel[2]`, `fault_type: friction_ramp` (aliases to RW2_BEARING_DEGRADATION), `onset_time_s: 5.0`; parameters friction_coeff_initial 0.011 / rate 0.0015 / terminal 0.085, plus `motor_torque_constant_kt: 0.035` and `thermal_coupling_c_per_amp: 18.5` (narrative only); telemetry signatures ADCS_RW2_CURRENT_AMPS (0.35/0.45/0.55/0.85), ADCS_RW2_TEMPERATURE_C (20–26, critical 45), ADCS_PITCH_RATE_DEGS; 4-step fdir_checklist (detect/isolate/isolate/verify, budgets 45+60+90+60); acceptance_criteria: "RW-2 current draw drops to 0.0 A", "RW-4 successfully commanded to 1800 RPM", "Spacecraft body rates < 0.005 deg/s", "Total recovery executed under 300 seconds (step budgets sum to 255 s + 45 s margin)".
- Contracts/invariants: current thresholds pinned to `FOD_THRESHOLDS.adcs.rwCurrent`; the completion deadline must be derivable from step budgets (K7-06 — old 180 s was arithmetically unsatisfiable); `motor_torque_constant_kt`/`thermal_coupling_c_per_amp` are SCENARIO-NARRATIVE ONLY (K7-18) — do not read them as twin configuration; command snippets must be in the shared vocabulary (TELEMETRY_QUERY_ADCS_SUBSYSTEM, ADCS_SWITCH_WHEEL_SPARE).
- Cross-refs: `validate_archival_packs.ts` (validates the flight-data variant), `scenarioSchema.ts` (D-28), runtime twin in `src/web/src/scenarios/library/`.
- Observations: none — this pack is the most-reconciled archival copy; the 300 s deadline (255 s + 45 s) is consistent.

### src/scenarios/adcs/ADCS-ST-003.yaml (86 lines) [tracked]
- Purpose: archival template for primary star-tracker optical lock loss and attitude drift (runtime twin `library/03_ADCS-ST-003.yaml`).
- Key exports/symbols: `adcs-star-tracker-lock-loss-003`, Critical; inject `star_trackers[1]`, `fault_type: seu_radiation_bit_flip` (alias → STAR_TRACKER_LOCK_LOSS), parameters corrupted_pattern_matching true / tracked_stars_drop_to 1 / quaternion_noise_sigma 0.25; telemetry ADCS_ST1_TRACKED_STARS (12–20, critical 3), ADCS_ST1_LOCKED_FLAG, ADCS_YAW_RATE_DEGS; 4 steps (detect/recover/recover/verify, 40+60+60+45); criteria: "Navigation switched to ST-2 without attitude divergence", "ST-1 rebooted and restored to >14 tracked stars (ST-2 holding >12)", "Attitude errors bounded < 0.02 deg" (display-grade), "Downlink RF link maintained throughout sequence".
- Contracts/invariants: K7-17 — the two tracked-star numbers bound DIFFERENT trackers (ST-1 must clear 14, ST-2 holds 12), not one contradictory threshold; the verify-step number and the criterion number are unified at 0.02 deg.
- Cross-refs: `successCriteria.ts` (ST-1/ST-2 rules, RF-link rule), `validate_archival_packs.ts`; commands ADCS_SWITCH_SECONDARY_STAR_TRACKER, ADCS_RESET_STAR_TRACKER(trackerId=1) are in the shared vocabulary.
- Observations: "Attitude errors bounded < 0.02 deg" has no telemetry field in `SatelliteState` → `evaluateCriterion` returns `unevaluable` (successCriteria.ts:282-285), so under `assessMissionSuccess` this pack can never reach `verified`, only `indeterminate` — consistent with the README caveat but worth stating for any editor.

### src/scenarios/eps/EPS-BAT-002.yaml (84 lines) [tracked]
- Purpose: archival template for Li-Ion battery cell #2 thermal runaway (runtime twin `library/02_EPS-BAT-002.yaml`).
- Key exports/symbols: `eps-bat-thermal-runaway-002`, Elevated; inject `battery.cells[2]`, `fault_type: exothermic_thermal_runaway` (alias → BATTERY_CELL2_THERMAL_RUNAWAY), parameters internal_short_resistance_ohm 0.08 / exothermic_heating_rate_c_per_sec 0.8 / terminal_temperature_c 88 / voltage_decay_rate_v_per_sec 0.03; telemetry EPS_BAT_CELL2_TEMP_C (15–25, critical 45), EPS_BAT_CELL2_VOLTAGE_V (3.8–4.15, critical 3.20), EPS_BUS_VOLTAGE_V (27.5–28.5, critical 24.5); steps 30+60+60+45; criteria: "Battery Cell #2 isolated and current drops to 0 A", "Bus voltage maintained > 26.5 V", "Payload safely de-powered without bus surge" (display-grade), "Recovery completed within 240 seconds (step budgets sum to 195 s + 45 s margin)".
- Contracts/invariants: K7-06 — 240 s deadline derived from 195 s sum + 45 s margin (old 150 s unsatisfiable); step 3 cites `EPS_ENABLE_EMERGENCY_SHEDDING` — the command promoted in commandVocabulary.ts:61 precisely because this pack orders it.
- Cross-refs: `commandVocabulary.ts` (promoted command), `successCriteria.ts` (cell-2 isolated rule, bus-voltage rule, payload-power rule → unevaluable), `validate_archival_packs.ts`.
- Observations: the "Payload safely de-powered" criterion is the other display-grade one — `evaluateCriterion` hard-codes unevaluable (successCriteria.ts:240-243), so this pack too can only be `indeterminate`, never `verified`. Both archival ADCS-ST-003 and EPS-BAT-002 therefore cannot mint a verified certificate today — the README says "do not read this as claiming every criterion is evaluable", and this is the concrete consequence.

### src/scenarios/propulsion/PROP-VALVE-004.yaml (93 lines) [tracked]
- Purpose: archival template for RCS cold-gas manifold overpressure and pneumatic purge (runtime twin `library/04_PROP-VALVE-004.yaml`).
- Key exports/symbols: `prop-manifold-overpressure-004`, Standard; inject `propulsion.tankPressureBar`, `fault_type: thermal_overpressure_ramp` (alias → PROPULSION_OVERPRESSURE), parameters pressure_ramp_rate_bar_per_sec 0.12 / terminal_pressure_bar 22.5; telemetry PROP_TANK_PRESSURE_BAR (14–18, warning 21), PROP_VALVE_STATE (nominal Closed); 3 steps (45+60+40); criteria: "Tank pressure stabilized under 18 Bar", "Tank pressure back inside the nominal envelope [14.0, 18.0] Bar".
- Contracts/invariants: criteria set is EXACTLY aligned with the runtime twin; the two former replacements were measured UNSATISFIABLE on the compiled twin and removed — "PROP_VALVE_STATE reports the purge valve Open" (engine never sets valveState 'Open'; purge handler never touches it) and "Pressure remains below the 21.0 Bar warning level with no re-excursion" (peak-over-history predicate vs an alarm that only fires ABOVE 21.0, and step 1 tells the operator to wait to 21.8 Bar → measured peak 21.92); K7-19 — "No delta-V attitude perturbation" and "Propellant loss < 0.15 kg" removed because no engine models propellant mass/tank inventory/delta-V.
- Cross-refs: `successCriteria.ts` (tank-pressure stabilized rule with wall-clock window, envelope rule), `validate_archival_packs.ts`, runtime twin `04_PROP-VALVE-004.yaml`; command PROPULSION_PURGE_VALVE.
- Observations: the file's own comments (lines 69-93) are the most detailed unsatisfiability analysis in the tree — they pin that the shared predicate takes the PEAK over the history window and that this pack's detect-first flow guarantees a ≥21.0 sample, making re-excursion criteria structurally unpassable. No defect in the current criteria pair.

### src/scenarios/validate_archival_packs.ts (287 lines) [tracked]
- Purpose: CLI validator that runs the shared scenario validator (and the per-fault inject-parameter contract) over every archival YAML under `src/scenarios/`.
- Key exports/symbols: `REPO_ROOT`; `SUPPORTED_FAULT_PARAMETERS` (mirror of faultRouting.ts's table for all 7 faults: RW2_BEARING_DEGRADATION, BATTERY_CELL2_THERMAL_RUNAWAY, STAR_TRACKER_LOCK_LOSS, PROPULSION_OVERPRESSURE, COMMS_LINK_LOSS [drop_rate_db_per_sec, link_down_to_db], POWER_RAIL_FAILURE [rail_drop_rate_v_per_sec, bus_voltage_floor_v], SENSOR_RAIL_DROPOUT [sensor_temp_drop_c_per_sec, sensor_temp_floor_c]); `ALWAYS_ALLOWED_INJECT_PARAM_KEYS` (`intensity`); `unknownFaultParameterKeys(faultType, injectParams)`; `PackIssue`; `collectScenarioYamls(dir)`; `validateArchivalPack(fileLabel, doc)`; `validateArchivalTree(rootDir)`; `ASSUMED_FAULTS`; YAML loaded via `createRequire(<root>/src/server/package.json)('yaml')`.
- Contracts/invariants: the schema check delegates VERBATIM to `validateScenarioDocument` (no second rule set); per-fault parameter contract: every `inject.parameters` key must appear in its resolved fault's list (a fault absent from the table gets an EMPTY allow-list); `onset_time_s` must be a finite non-negative NUMBER (type check, not coercion — matches the loader's strict gate); the flight-data id's 3-digit suffix must equal the `code`'s suffix (incl. the code-has-no-suffix failure case); `telemetry_signatures` is deliberately NOT checked here (the web package's `compileTelemetrySignatures` owns it); run via `npx tsx`, and the `.js` extensions on `../shared/*` imports are intentional.
- Cross-refs: `../shared/scenarioSchema.ts`, `../shared/faultNames.ts`, `src/web/src/scenarios/faultRouting.ts` (the authoritative table mirrored here), `src/web/tests/unit/faultParameterContract.test.ts` (believe it over this mirror if they disagree), `src/web/tests/unit/telemetrySignaturesContract.test.ts`.
- Observations: the mirror of `SUPPORTED_FAULT_PARAMETERS` is hand-synced; the header itself says "if the two ever disagree, that test is the one to believe and this file is the one wrong" — a known, accepted drift surface. The G2 comment (lines 127-132) records that the three contributed faults were missing from this table long after they shipped, and were latent only because no shipped pack uses them yet.

---

## src/campaigns

### src/campaigns/pslv-c59.yaml (155 lines) [tracked]
- Purpose: multi-mission campaign definition — 10 scenarios chained across a 12-hour PSLV-C59 / ISRO IMS-1 LEOP rehearsal with a planning-estimate senior baseline.
- Key exports/symbols: `campaign_id: pslv-c59-proba3-2026` (legacy token, pinned by `campaignYamlParity.test.ts`), title "PSLV-C59 ISRO IMS-1 MicroSat — 12-Hour LEOP Rehearsal", `spacecraft: isro-ims1-01`, ground stations `[istrac-blr, svalbard-norway, kiruna-sweden]`, `aar_baseline {basis: planning_estimate, expert_time_seconds: 95, average_operator_time_seconds: 165}`; 10 scenario entries with `at` T+ times, `scenario_id`, `inject {fault, intensity, onset_s}`, `pass {station, aos, los, max_elevation_deg}`, `fdir_phase`, `time_limit_s`, `success_criteria`; last entry `aar_briefing: true` (display flag only).
- Contracts/invariants: `aar_baseline.basis` is ESTIMATE-ONLY — self-reported planning figures, no measured AAR artifact; never cite as measured performance; the campaign MIRRORS the library scenarios verbatim, including their known inconsistencies ("< 0.05 deg" here vs library's own verify-step "< 0.02 deg" — fix belongs in the library file, K7-17); K7-05 — criteria use the library's real 0.0 A bar (a frozen 0.38 A reading could not detect a still-energized wheel); K7-07 — a scenario's TITLE must describe the fault it actually injects (bearing recurrence, not "momentum saturation"; battery runaway, not "bus undervoltage"; overpressure, not "valve stiction"); K7-19 — the two unmeasurable propulsion criteria are deliberately NOT mirrored; `aar_briefing: true` gates NOTHING at runtime (AAR is computed for every completed scenario).
- Cross-refs: `campaignOrchestrator.ts` (loads this YAML), `GroundPassPlanner.ts`, `CampaignRunner.tsx`, `campaignYamlParity.test.ts`, `faultNames.ts` (`LIBRARY_SCENARIO_FAULTS` ids SCN-ADCS-01/02/03/04), `successCriteria.ts` rule set.
- Observations: the campaign repeats SCN-ADCS-01/EPS-02/ADCS-03/PROP-04 across its 10 entries with varied intensity (0.6–1.5) and onset (5–10 s) — deliberate "recurrence" framing, not copy-paste. The SCN-ADCS-03 entries carry "Attitude errors bounded < 0.05 deg", which matches the `Attitude errors bounded < ([\d.]+)` rule and returns `unevaluable` (no attitude-error field in `SatelliteState`, successCriteria.ts:282-285) — so those campaign scenarios are structurally non-verifiable for the same reason as their library source.

### src/campaigns/pslv-c59.json (247 lines) [tracked]
- Purpose: JSON mirror of `pslv-c59.yaml` for consumers that cannot parse YAML — must be value-identical.
- Key exports/symbols: identical `campaign_id`, title, description, spacecraft, ground_stations, `aar_baseline`, and all 10 scenario objects; same intensities/onsets/criteria; last scenario carries `"aar_briefing": true`.
- Contracts/invariants: every field must match the YAML (parity pinned by `campaignYamlParity.test.ts`); the same estimate-only baseline and mirroring rules apply.
- Cross-refs: `pslv-c59.yaml`, `campaignOrchestrator.ts` (or its tests), `campaignYamlParity.test.ts`.
- Observations: a hand-maintained duplicate — a YAML edit that is not mirrored here fails the parity test (good), but nothing generates one from the other, so dual maintenance is required. Spot-checked: all 10 entries, intensities (1, 1, 1, 1, 1.2, 0.8, 1, 1, 1.5, 0.6) and onsets match the YAML exactly; JSON formatting of `max_elevation_deg` (68.2 vs 68.2, 55 vs 55.0) is numerically identical.

---

## Findings

Ranked by severity × blast radius. Each has a concrete failure scenario and a file:line citation.

1. **C++ twin header contradicts the implementation on J2 precession** — `src/models/twin/orbitdeck_twin_model.h:190-199` states J2 nodal precession is "not modelled" and "a documented roadmap item… restore it together with the integration step that uses it — not before", while `src/models/twin/orbitdeck_twin_model.cpp:116-129` and `src/models/twin/README.md:234` say it IS implemented (RAAN drift 0.9856 deg/day). A future editor following the header's W59/ISS-17 rule ("delete the unbacked claim") would DELETE the live J2 line and silently change the parity hash. The header is the file a consumer reads first; this is a correctness trap, not a typo.

2. **Parity documentation is split across three stale generations** — `src/models/twin/parity_golden.txt:12,25,36` still records C++ `8834ee2acbb4375e` as "current" and "49 of 50 assertions"; `src/models/twin/README.md:122,138` records the post-TWIN-01 re-measure `00fff8b8c443fbd3` and 61/62 assertions; `src/models/twin/verify_twin.cpp:704-732` (PARITY NOTE) still describes the pre-TWIN-01 measurement. Failure scenario: an owner closing G6 reads parity_golden.txt, believes the C++ side is `8834ee2a…`, and either records a wrong baseline or "fixes" the golden to match a hash the engine no longer produces. Three files, three claim sets, no single authority.

3. **Vocabulary count comments are stale (the test is current)** — `src/shared/commandVocabulary.ts:33-36` says "The vocabulary is now 9 commands … `commandVocabularyDepth.test.ts` pins the count at 9", but `FLIGHT_COMMANDS` (lines 38-77) contains **12** after the three G2 contributed-fault commands. The depth test's ASSERTION was updated to 12 (`src/server/tests/commandVocabularyDepth.test.ts:34`, with the "was 9/10/11" history in comments) but its test TITLE still reads "contains exactly 9 flight-qualified commands" (line 14) — so the failure is confined to comments/titles, but an editor grepping for the count is still told the wrong contract in two places.

4. **Two archival packs can never reach `verified`** — `src/scenarios/adcs/ADCS-ST-003.yaml:85` ("Attitude errors bounded < 0.02 deg") and `src/scenarios/eps/EPS-BAT-002.yaml:78` ("Payload safely de-powered without bus surge") match `CRITERION_RULES` entries that hard-code `unevaluable` (`src/shared/successCriteria.ts:282-285` and `240-243`). Under `assessMissionSuccess` (`src/shared/successCriteriaWiring.ts:147-156`) any unevaluable criterion forces `indeterminate`, so a perfect operator run of either pack can never mint a verified certificate. This is honestly documented in `src/scenarios/README.md:26-30`, but the README's "synchronized" framing (line 8) and the campaign that mirrors them (`src/campaigns/pslv-c59.yaml:56,109`) do not surface that consequence.

5. **Tracked build artifacts are stale and unreviewable** — `src/models/twin/verify_twin.exe` (121,727 bytes, mtime 2026-10-20) predates TWIN-01 (2026-11-25) and the 2026-11-26 model edits, yet is tracked; running it yields gate verdicts the current `verify_twin.cpp` would not. `src/models/ml/__pycache__/*.pyc` (two files, CPython 3.14) are tracked although `.gitignore:81-85` explicitly records they "were tracked by accident" — ignoring does not untrack, so every interpreter run dirties the tree and 63 KB of bytecode sits in the index that no diff can review. Same class, same fix needed (`git rm --cached`).

6. **The compiled-twin constructor silently ignores inclination** — `src/models/twin/orbitdeck_twin_model.cpp:36-39`: `inc_deg` is accepted by `SatelliteTwinEngine` and the `orbitdeck_twin_init` facade but explicitly unused; latitude uses a hard-coded 97.4° (`cpp:136`). A caller initialising the twin for the 53° GalaxEye craft (a bundled TLE, `src/shared/tleRegistry.ts:92-97`) gets a 97.4° SSO ground track with no warning and no error — the API implies a parameter the model does not honour.

7. **ONNX/joblib artifacts carry no version pin** — the graph header embeds `skl2onnx 1.20.0` (`src/models/ml/onnx/detector_adcs.onnx`, first bytes) and the joblib bundles are raw pickle protocol 5; nothing in `src/models/ml` records the scikit-learn/onnxruntime versions that produced them (`train_on_real_data.py` imports the libs without pinning). A dependency upgrade that changes pickle internals or skl2onnx output naming surfaces only at load/export time, and the parity check (`train_on_real_data.py:346-352`) only runs during an export, not at serve time.

8. **Hard-coded machine paths in tracked twin tooling** — `src/models/twin/tools/ts_parity_dump.test.ts:11` and `ts_parity_fallback.test.ts:40` write to `D:/OrbitDeck/.tmp-models-build/…`, and `vitest.parity-dump.config.ts:8` allows `D:/OrbitDeck` in `server.fs.allow`. On any other drive/layout the dump tests cannot write and vitest cannot read the imported engine, so the parity-dump pipeline silently fails exactly on the machines where it would be most useful to run.

9. **`convert_esaadb.py` test docstring is stale about import side effects** — `test_convert_valuecolumn_bug.py:49-55` says the module "runs its full sweep at import time (no `__main__` guard)", but `convert_esaadb.py:436-447` now guards it. The fixture still works (it sets `ORBITDECK_ROOT` first), but an editor trusting the docstring could remove the guard as "already absent" and reintroduce a real import-time filesystem sweep.

10. **Campaign JSON/YAML dual maintenance** — `src/campaigns/pslv-c59.json` is a hand-kept mirror of `pslv-c59.yaml` with no generator. The parity test catches divergence (good), but every campaign edit is a two-file edit and a missed mirror turns a routine scenario tweak into a red gate. Current values were spot-checked identical.

11. **`mlMetadataHonesty.allPresentableAsCurrent` is structurally unreachable** — `src/models/ml/mlMetadataHonesty.ts:404-421` requires zero evaluation-date spread, but the shipped four models carry four distinct timestamps by design (documented in the same file). The flag can never be true until all four are evaluated in one run; any UI branching on it will always take the "not all current" path.

12. **`load_opssat` norms key never matches the evaluation lookup space** — `src/models/ml/train_on_real_data.py:262` stores norms under `"opssat_segments"` while `evaluate_subsystem` looks norms up by Telemanom `chan_id` (line 436-441). Harmless today (OPS-SAT has no labelled channels), but if an OPS-SAT channel is ever labelled, its norm constants will be silently missed and it will fall back to test-split statistics — the exact K7-10 leakage class the code elsewhere excludes.

## Fault & scenario catalogue

**The 7 fault types** (`src/shared/faultNames.ts:26-34`, `SUPPORTED_FAULT_TYPES`), with their authored aliases and engine arms:

| # | Fault (engine string) | Aliases (faultNames.ts:70-102) | Physics arm |
|---|---|---|---|
| 1 | `RW2_BEARING_DEGRADATION` | FRICTION_RAMP | reaction-wheel μ ramp → current/temp maps, droop |
| 2 | `BATTERY_CELL2_THERMAL_RUNAWAY` | BAT_CELL2_THERMAL_RUNAWAY, EXOTHERMIC_THERMAL_RUNAWAY | cell-2 thermal runaway |
| 3 | `STAR_TRACKER_LOCK_LOSS` | STAR_TRACKER_BLIND, SEU_RADIATION_BIT_FLIP | ST-1 tracked-stars collapse |
| 4 | `PROPULSION_OVERPRESSURE` | PROP_TANK_LEAK, THERMAL_OVERPRESSURE_RAMP | tank-pressure ramp |
| 5 | `COMMS_LINK_LOSS` | CARRIER_LOCK_LOSS, TRANSPONDER_FAILURE | TT&C carrier lock loss (G2) |
| 6 | `POWER_RAIL_FAILURE` | RAIL_FAILURE, BUS_UNDERVOLTAGE | bus/rail electrical failure (G2) |
| 7 | `SENSOR_RAIL_DROPOUT` | SENSOR_POWER_LOSS, THERMISTOR_RAIL_LOSS | SENSOR supply rail only (G2) |

Recovery commands added with the G2 faults: `COMMS_REACQUIRE_SIGNAL`, `EPS_RESTORE_BUS_SEGMENT`, `EPS_CYCLE_SENSOR_RAIL` (commandVocabulary.ts:62-76; only the first is trainee-allowed).

**The 10 scenarios** (`LIBRARY_SCENARIO_FAULTS`, `src/shared/faultNames.ts:52-63` — the runtime library ids, which are also the server's room allowlist):

| Scenario id | Fault | Campaign uses (pslv-c59) |
|---|---|---|
| `SCN-ADCS-01` | RW2_BEARING_DEGRADATION | T+00:00 (1.0), T+05:00 (1.2), T+10:30 (1.5) |
| `SCN-EPS-02` | BATTERY_CELL2_THERMAL_RUNAWAY | T+01:15 (1.0), T+06:30 (0.8), T+12:00 (0.6) |
| `SCN-ADCS-03` | STAR_TRACKER_LOCK_LOSS | T+02:30 (1.0), T+07:45 (1.0) |
| `SCN-PROP-04` | PROPULSION_OVERPRESSURE | T+03:45 (1.0), T+09:00 (1.0) |
| `SCN-EPS-05` | BATTERY_CELL2_THERMAL_RUNAWAY | — |
| `SCN-ADCS-06` | RW2_BEARING_DEGRADATION | — |
| `SCN-PROP-07` | PROPULSION_OVERPRESSURE | — |
| `SCN-ADCS-08` | STAR_TRACKER_LOCK_LOSS | — |
| `SCN-EPS-09` | BATTERY_CELL2_THERMAL_RUNAWAY | — |
| `SCN-ADCS-10` | RW2_BEARING_DEGRADATION | — |

**Archival flight-data templates** (`src/scenarios/**`, provenance-only; runtime twins in `src/web/src/scenarios/library/`): `ADCS-RW-001` (`adcs-rw2-bearing-degradation-001`), `ADCS-ST-003` (`adcs-star-tracker-lock-loss-003`), `EPS-BAT-002` (`eps-bat-thermal-runaway-002`), `PROP-VALVE-004` (`prop-manifold-overpressure-004`).

**Campaign** (`src/campaigns/`): `pslv-c59-proba3-2026` — 10 entries drawn from the four `SCN-*-01/02/03/04` ids above, spacecraft `isro-ims1-01` (NORAD 59122), baseline `planning_estimate` 95 s expert / 165 s average, never measured.