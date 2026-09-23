---
tags: [audit, codebase-map, scenarios]
---

# Scenarios Folder Audit (F9) 2026-09-23

**Scope:** `src/scenarios/` (repo-side spec YAMLs), `src/web/src/scenarios/` (runtime library + loader/pack code), `src/campaigns/`, with the runtime DSL `src/shared/scenarioSchema.ts`, the command vocabulary `src/shared/commandVocabulary.ts`, the FOD Malfunction Rulebook (`OrbitDeckVault/40 Build/FOD Malfunction Rulebook.md`), and the twin `src/web/src/sim/physicsEngine.ts` as cross-references.

**Baseline:** HEAD `52824ac` (2026-09-23), working tree clean apart from other folder-audit docs. Read-only audit — no code was modified.

**One-paragraph verdict:** The scenario pipeline is in good structural shape — YAML is the single canonical source, validation is shared between web and server, packs fail closed on schema errors, and a physics-grounded "flight test" already performs inject-then-detect e2e on the bundled library. The weaknesses are *semantic*: fault-tree thresholds drift across three authorities (rulebook ↔ YAML `telemetry_signatures` ↔ physics-engine constants), `telemetry_signatures` and `inject.parameters` are decoration that nothing enforces or consumes, scenario steps cite at least one command that is not in the flight-qualified vocabulary, and the console path ignores the authored fault onset time. The FOD rulebook itself has no comms/thermal sections, so the 8-scenario expansion must extend the rulebook first.

---

## 1. Issues & Required Fixes

### I-1 — EPS battery temperature thresholds disagree across all three authorities (HIGH)

| | |
|---|---|
| Severity | High (training teaches thresholds the rulebook doesn't state) |
| Priority | P1 |
| Effort | S (one rulebook edit + one YAML line + engine constant swap) |
| Dependencies | None |
| Timeline | 1–2 days |

- Rulebook: nominal `15.0–25.0 °C`; emergency `T > 45.0 °C AND V < 3.20 V` — `OrbitDeckVault/40 Build/FOD Malfunction Rulebook.md:44-45`.
- Scenario YAML (both copies): nominal envelope `[18.0, 26.0]`, `critical_threshold: 45.0`, `emergency_threshold: 55.0` — `src/web/src/scenarios/library/02_EPS-BAT-002.yaml:26-29` and `src/scenarios/eps/EPS-BAT-002.yaml:25-29`. Upper nominal bound 26.0 vs rulebook 25.0; the 55.0 "emergency" tier exists nowhere in the rulebook.
- Physics engine: alarm tiers are warn `>35 °C`, critical/emergency `>55 °C`, with **no voltage conjunct** — `src/web/src/sim/physicsEngine.ts:940-951`. The shared `THRESHOLDS.batteryCell2Temp { warnC: 35, critC: 45 }` (`physicsEngine.ts:28`) is never read by the handler.
- Result: three different answers (45 AND 3.2V / 45 / 55) for "when is the battery cell an emergency".

Fix: settle one number set in the rulebook, mirror it in `THRESHOLDS`, make the fault handler read `THRESHOLDS` (it currently inlines), and make the 55 °C burst tier explicit in the rulebook if kept.

### I-2 — PROP overpressure thresholds are unmoored and self-contradictory (HIGH)

| | |
|---|---|
| Severity | High |
| Priority | P1 |
| Effort | S |
| Dependencies | None |
| Timeline | 1–2 days |

- YAML declares `warning_threshold: 21.0`, `critical_threshold: 23.5` (`04_PROP-VALVE-004.yaml:24-28`) but the rulebook defines **only** the 21.0 Bar warning (`FOD Malfunction Rulebook.md:70-71`).
- Engine triggers critical at `> 23.0` Bar inline (`physicsEngine.ts:992`); shared `THRESHOLDS.tankPressure.critBar: 23.0` (`physicsEngine.ts:29`). YAML says 23.5 — nowhere enforced (see I-6).
- Authored ramp terminal: YAML `terminal_pressure_bar: 22.5`, `burst_threshold_bar: 25.0` (`04_...yaml:20-22`) vs engine pressure cap `24.5` (`physicsEngine.ts:979`). The 24.5 cap matches neither the terminal nor the burst number.

Fix: define crit/burst in the rulebook, align one value in `THRESHOLDS`, engine, and YAML, and add a threshold-consistency check (category 5).

### I-3 — Scenario/rulebook cite `EPS_ENABLE_EMERGENCY_SHEDDING`, which is not a flight-qualified command (HIGH)

| | |
|---|---|
| Severity | High (scenario teaches a command that isn't in the vocabulary; trainee seats cannot run most recovery steps) |
| Priority | P1 |
| Effort | S–M |
| Dependencies | None |
| Timeline | 2–3 days |

- Scenario step 3 (`02_EPS-BAT-002.yaml:68`) and FOD-EPS-01 step 2 (`Rulebook.md:48`) both cite `EPS_ENABLE_EMERGENCY_SHEDDING`.
- `FLIGHT_COMMANDS` contains `EPS_SHED_NONESSENTIAL_LOADS` instead — `src/shared/commandVocabulary.ts:25-34`. The twin accepts both spellings as aliases (`physicsEngine.ts:571-575`), and the comment at `commandVocabulary.ts:8-11` documents the superset, but every client surface that filters on `FLIGHT_COMMANDS` (console completions, AI copilot schema, room uplink picker) hides the spelling the scenario and rulebook teach.
- Compounding: `TRAINEE_ALLOWED_COMMANDS` permits only `TELEMETRY_QUERY_ADCS_SUBSYSTEM` and `ADCS_SWITCH_SECONDARY_STAR_TRACKER` (`commandVocabulary.ts:47-50`). Under the server RBAC telecommand gate (`src/server/src/server.ts:2755`, import at `:49`) a trainee seat cannot execute the recovery command of 3 of 4 scenarios (RW spare switch, EPS isolate/shed, PROP purge) — only ADCS-ST-003 (switch to ST-2) is trainee-completable.

Fix: reconcile the EPS shedding name in one direction (rulebook+scenario+vocabulary), and either scenario-gate by seat role or extend the trainee whitelist for the scenario recovery set.

### I-4 — `inject.parameters` are decorative: the engine ignores them (HIGH)

| | |
|---|---|
| Severity | High (authored physics is silently not honored) |
| Priority | P1 |
| Effort | M (pass `injectParams` into the four fault handlers) |
| Dependencies | None |
| Timeline | 3–5 days |

- `compileInjectBlock` keeps only finite numeric leaves (`src/web/src/scenarios/faultRouting.ts:82-86`) and `resolveScenarioFault` forwards only `intensity` (`faultRouting.ts:126-145`). The twin's ramps are hardcoded constants that *happen* to equal the YAML numbers: friction `0.0015 /s` cap `0.085` (`physicsEngine.ts:900`), cell heat `0.8 °C/s` cap `88` (`:931`), prop `0.12 bar/s` (`:978`). Nothing verifies the agreement, so an author who edits `exothermic_heating_rate_c_per_sec: 0.8` to `3.0` changes nothing at runtime.
- Star-tracker parameters are lost entirely: `corrupted_pattern_matching: true` is boolean (dropped), and `tracked_stars_drop_to` / `quaternion_noise_sigma` (`03_ADCS-ST-003.yaml:19-22`) are unused — the engine hardcodes `trackedStars = 1`, `locked = false` (`physicsEngine.ts:956-965`).
- RW params `motor_torque_constant_kt`, `thermal_coupling_c_per_amp` (`01_ADCS-RW-001.yaml:24-25`) and EPS `internal_short_resistance_ohm` (`02_...yaml:20`) are never read.

Fix: thread `injectParams` into the handlers so the YAML is the single source of ramp physics, keeping the Mulberry32 determinism contract (params are plain state).

### I-5 — Console path ignores the authored fault onset (MEDIUM)

| | |
|---|---|
| Severity | Medium |
| Priority | P2 |
| Effort | S |
| Dependencies | None |
| Timeline | 1–2 days |

- `handleSelectScenario` injects immediately on selection (`src/web/src/state/twinStore.ts:579-589`). `trigger_time_s: 5` / `inject.onset_time_s` is honored only by the campaign path (`campaignOrchestrator.ts:679`) and the flight-test harness (`packFlightTest.ts:150-153`). On the live console the fault starts at T+0 regardless of the authored 5 s.

Fix: a delayed inject timer on scenario selection (the campaign path already shows the pattern, incl. pause/clear handling).

### I-6 — `telemetry_signatures` and `recommended_telemetry_lookups` are dead data (MEDIUM)

| | |
|---|---|
| Severity | Medium — this is the root cause of I-1/I-2 going unnoticed |
| Priority | P2 |
| Effort | M |
| Dependencies | I-1, I-2 cleanup first or in parallel |
| Timeline | 3–5 days |

- `telemetry_signatures` appears in all 8 YAMLs, is typed in `scenario.schema.json:42-55`, but is **ignored by the shared validator** (`scenarioSchema.ts:158-243` never inspects it) and has **zero runtime consumers** (repository-wide grep finds no `telemetry_signatures`/`telemetrySignatures` usage in any `.ts`/`.tsx`).
- `recommendedTelemetryLookups` is compiled (`loader.ts:139-141`) but no component reads it (only tests and the authoring modal's template).
- Consequently thresholds in YAML (23.5 crit, 55 emergency, 22.5 terminal) can — and do — contradict the engine forever with no test failing.

Fix: either (a) wire signatures to alarm generation so the YAML is authoritative, or (b) demote them to documentation and add a validator check against a telemetry-name registry plus a threshold-vs-rulebook consistency check (category 5).

### I-7 — RW warn/crit temperature drift and missing persistence rule (MEDIUM)

| | |
|---|---|
| Severity | Medium |
| Priority | P2 |
| Effort | S |
| Dependencies | None |
| Timeline | 1–2 days |

- Engine warns when `current > 0.55 OR temp > 32` (`physicsEngine.ts:910`) but `THRESHOLDS.rw2Temp.warnC` is `35` (`physicsEngine.ts:27`); the rulebook defines no temperature warn at all — its critical is `current > 0.85 OR temp > 45` (`Rulebook.md:17-18`), which the engine matches (`physicsEngine.ts:906`), yet the YAML lists no warning threshold for temperature (`01_ADCS-RW-001.yaml:34-36`).
- The rulebook's "`> 0.55 A` for **> 3 consecutive frames**" persistence condition (`Rulebook.md:17`) is not modeled — the engine compares single ticks (`physicsEngine.ts:906-914`).

Fix: align `THRESHOLDS` with handler logic; add a debounce counter if the 3-frame rule is to be honored.

### I-8 — Fault vocabulary covers only 4 of the rulebook's 5 malfunctions; comms/thermal are empty across the board (MEDIUM)

| | |
|---|---|
| Severity | Medium (portfolio gap, not a defect) |
| Priority | P2 |
| Effort | L — see category 4 |
| Dependencies | Rulebook extension (R-0 in category 4) |
| Timeline | 2–4 weeks total |

- `SUPPORTED_FAULT_TYPES` = 4 entries — `src/shared/faultNames.ts:13-18`. FOD-EPS-02 (28 V bus undervoltage, `Rulebook.md:55-62`) has no scenario, no fault type, no telemetry signature.
- `src/scenarios/comms/` and `src/scenarios/thermal/` are empty directories; no comms or thermal scenario exists in the library, although `SCHEMA_SUBSYSTEMS` already accepts both (`scenarioSchema.ts:51`).
- The campaign's 10 entries cycle only the same 4 faults (`src/campaigns/pslv-c59.yaml:23-104`).

### I-9 — Campaign `inject.fault` strings are unvalidated (MEDIUM)

| | |
|---|---|
| Severity | Medium (fail-open, silent) |
| Priority | P2 |
| Effort | S |
| Dependencies | None |
| Timeline | 1–2 days |

- `validateCampaignAgainstSchema` requires `inject.fault` to be a non-empty string only (`campaignOrchestrator.ts:236-241`); `firePendingInject` passes it raw to `twin.injectFault` (`campaignOrchestrator.ts:684-692`). A typo'd fault name lands in `activeFaults` with no handler — no physics change, no alarm, no error: a scenario slot that silently trains nothing.

Fix: normalize campaign fault names through `normalizeFaultType` (or validate against `SUPPORTED_FAULT_TYPES`) at `loadCampaign`, mirroring D-25's entry-rejection pattern.

### I-10 — Stale code documentation and loose id validation (LOW)

| | |
|---|---|
| Severity | Low |
| Priority | P3 |
| Effort | XS |
| Dependencies | None |
| Timeline | 1 day |

- `scenarioSchema.ts:16-22` (D-26 handoff) claims the server "STILL duplicates these rules inline at server.ts:2130-2196". At HEAD the server delegates to the shared `validateScenarioDocument` (`src/server/src/server.ts:2365-2373`). The handoff comment is outdated.
- `code` (`ADCS-RW-001`) has no format validation, and `SCENARIO_ID_PATTERN` accepts any subsystem token — `SCN-XYZ-01` passes (`scenarioSchema.ts:68`), a looseness pinned by `scenarioSchemaDepth.test.ts:122-124`. Consider constraining the token to `SCHEMA_SUBSYSTEMS` names plus an explicit escape hatch.

### I-11 — Pack-list endpoint degradation notice (LOW)

| | |
|---|---|
| Severity | Low |
| Priority | P3 |
| Effort | XS |
| Dependencies | None |
| Timeline | 1 day |

- `fetchScenarioPacks` returns `[]` on any non-OK response (`scenarioPackService.ts:43-51`). When the server 500s, instructor packs silently vanish from the merged library (bundled base remains). A console warning or toast distinguishes "no packs" from "pack fetch failed".

---

## 2. Enhancements & Modifications

### E-1 — Make `inject.parameters` the engine's single source of ramp physics
Approach: thread `injectParams` from `resolveScenarioFault` into `injectFault(fault, intensity, params)` and have the four handlers read rate/terminal constants from params with today's literals as defaults. Benefits: authored scenarios actually control physics; authoring-UI sliders become real; resolves I-4. Trade-off: engine must defensively sanitize params (reuse the existing clamp/sanitize conventions); determinism unaffected since params are fixed state per run.

### E-2 — Promote `telemetry_signatures` to active behavior (or formally demote it)
Option A (active): generate/verify the twin's warn/crit alarm thresholds from the scenario's signatures, so packs can author escalated thresholds and the engine alarms stay provably consistent with the YAML. Option B (passive, cheaper): keep signatures as documentation but add a build/test-time checker (category 5) that diffs them against `THRESHOLDS` and the rulebook tables. Benefits: ends the three-way drift documented in I-1/I-2/I-7 either way. Trade-off: Option A needs a telemetry-parameter → engine-field registry (the YAML names `ADCS_RW2_CURRENT_AMPS`, `EPS_BAT_CELL2_TEMP_C`, `PROP_CHAMBER_TEMP_C` etc. differ from the engine's field names); Option B costs close to nothing but keeps the YAML non-authoritative.

### E-3 — Machine-readable FOD thresholds module in `src/shared`
Approach: move the rulebook's threshold tables into a `src/shared/fodThresholds.ts` consumed by the engine, the YAML validator, and (via a small update to the rulebook doc) the human rulebook — exactly the pattern already proven by `commandVocabulary.ts` and `faultNames.ts`. Benefits: the rulebook stops drifting (it currently disagrees with both the YAML and the engine in three places); SARASWATI's rulebook tool and the scenario author can quote the same numbers. Trade-off: the vault markdown becomes a rendered artifact of the code table (or keeps a manual sync checklist).

### E-4 — Honor `onset_time_s`/`trigger_time_s` on the console path
Approach: mirror the campaign's delayed-inject timer (with pause/restart clearing) in `handleSelectScenario`. Benefits: authored scenarios behave identically in console, campaign, and flight test; resolves I-5. Trade-off: a 5 s delay is imperceptible but the state machine needs the same re-arm/clear care the campaign path already received (BUG-06 class hazards).

### E-5 — Schema-level command-reference and fault-reference validation
Approach: extend `validateScenarioDocument` to check `steps[].command_snippet` parses and resolves to `FLIGHT_COMMANDS` (plus the documented engine superset alias list), and extend `validateCampaignAgainstSchema` to normalize `inject.fault` through `normalizeFaultType`. Benefits: out-of-band packs with garbage commands fail closed at compile instead of at runtime CMD REJ; resolves I-9 and closes the last fail-open hole in the pack pipeline. Trade-off: the shared validator imports the vocabulary (a new shared→shared dependency, harmless); engine-superset commands (`EPS_ENABLE_EMERGENCY_SHEDDING`, `EPS_RESTORE_PAYLOAD_POWER`, `SET_ATTITUDE_MODE`) must be admitted via an explicit alias table so scenario authors can keep the FOD spellings.

### E-6 — Machine-checkable `success_criteria`
Approach: today criteria are free strings only displayed (`FDIRChecklistPanel.tsx:422-430`), and verify-phase steps auto-tick on a 2-tick "subsystem nominal" debounce (`FDIRChecklistPanel.tsx:231-272`). Add an optional predicate layer (e.g. `success_criteria_check: { field: rw4.speedRpm, predicate: '>=' , value: 1800 }`) evaluated by the twin at completion to stamp the AAR. Benefits: "RW-4 successfully commanded to 1800 RPM" becomes true verification instead of theater; the AAR gains objective pass/fail. Trade-off: predicate vocabulary must stay small to keep packs reviewable; keep string criteria for the legacy 4 packs.

### E-7 — Tighten scenario/campaign identity validation
Approach: constrain the `SCENARIO_ID_PATTERN` subsystem token to `SCHEMA_SUBSYSTEMS` (with named exceptions), validate `code` against a `<SUBSYS>-<COMPONENT>-<NNN>` pattern, and fix the stale D-26 handoff comment (`scenarioSchema.ts:16-22`). Benefits: drift-resistant ids; honest comments. Trade-off: the loosened-pattern test pin must change deliberately (`scenarioSchemaDepth.test.ts:122-124`).

---

## 3. Advanced Features

### A-1 — Parametric / randomized fault injection (seeded)
Same scenario, variable runs: onset jitter, intensity draw, ramp-rate spread declared in YAML (`inject.variation: { intensity: [0.8, 1.4], onset_s: [3, 12] }`). The engine is already replay-deterministic (Mulberry32 seeded noise, `physicsEngine.ts:900-904`) and `resolveInjectIntensity` already clamps, so this is a parameter-space extension, not new physics. Benefits: repeat-drill value, no scenario-author duplication, AAR fairness via recorded draw. Trade-off: scenario difficulty becomes a distribution — flight-test needs to sample the extremes (min/max draws) not one point.

### A-2 — Adaptive difficulty progression
Use the AAR scoring models (`scoring.ts` — 'campaign' and 'console' formulas) to pick the next campaign entry (skip a repeat drill above a score; insert an extra drill below). The orchestrator already centralizes advancement (`scheduleNext`, `campaignOrchestrator.ts:574-630`). Benefits: individualized training without authoring N campaigns. Trade-off: requires a scoring threshold policy and careful AAR latency (score only after completion).

### A-3 — Multi-fault cascades
DSL extension `inject.faults: [primary, { fault, at_offset_s, intensity }]`; the engine already carries a multi-fault `activeFaults` map (`physicsEngine.ts:112`, handlers at `:894+`) and `clearAllFaults` bridles it, so only scheduling and AAR attribution are new. Benefits: scenario 12 (category 4) becomes expressible; cascade training (SAA SEU → battery heater demand) is the realistic FDIR shape. Trade-off: health-penalty summing must stay capped; flight test needs stepwise fault-injection support.

### A-4 — Student vs instructor scenario variants
One YAML, two surfaces: instructor variant hides `recommended_telemetry_lookups`, suppresses the checklist auto-tick debounce, and mutes alarm suggestions; student variant exposes them. The FDIR panel already has the auto-tick machinery (`FDIRChecklistPanel.tsx:231-272`) and the field is already compiled (`loader.ts:139-141`). Benefits: same pack serves assessment and training. Trade-off: variant flag must round-trip through the pack pipeline and rooms.

### A-5 — Decision-tree AAR branches on step failure
When a step's uplink is rejected or its time limit blows, branch the debrief into a consequence sim (the ADV-01 branch simulation in the twin store already replays counterfactuals). Benefits: "consequences_if_skipped" becomes playable instead of prose. Trade-off: branch explosion needs pruning and the branch-sim worker budget (`FLIGHT_TEST_WORKER_TIMEOUT_MS`) discipline.

---

## 4. New Additions — 8-scenario expansion plan

**R-0 (pre-requisite): extend the FOD rulebook.** It currently covers only ADCS×2, EPS×2, PROP×1 (`Rulebook.md:12-76`). Comms and thermal malfunctions have no rulebook sections, so every comms/thermal scenario below must first be grounded by new rulebook entries (FOD-COMMS-01/02, FOD-THERM-01/02, FOD-PROP-02, FOD-ADCS-03). Without R-0 the scenarios would lack an authoritative fault tree, violating the "grounded in the FOD rulebook" requirement.

| # | Scenario | Rulebook anchor | Fault (new type) | Key telemetry | Procedure / commands | Twin readiness |
|---|---|---|---|---|---|---|
| 05 | COMMS-TX-001 — S-Band HPA over-temp | FOD-COMMS-01 (new) | HPA_TEMP_RAMP | TX_S_BAND node temp (couples to carrierLock, `physicsEngine.ts:1016-1017`), rf.snrDb | Detect temp >X °C → `COMMS_REDUCE_TX_POWER` (new cmd) → verify SNR recovers above link margin | Thermal node + RF state exist; new fault + command needed |
| 06 | COMMS-UPLINK-002 — Uplink carrier loss / receiver desense | FOD-COMMS-02 (new) | COMMS_UPLINK_DESENSE | rf.carrierLock, rf.snrDb (state exists, `physicsEngine.ts:843-860`) | Detect LOS → switch ground station (existing pass/GroundPassPlanner data) → verify reacquisition | RF state exists; fault + AOS interplay needed |
| 07 | THERM-BAT-001 — Battery heater stuck-on during eclipse | FOD-THERM-01 (new) | BATTERY_HEATER_STUCK | BAT thermal node (`heaterActive` field exists, `physicsEngine.ts:337`), cell temps | Detect slow rise above 35 °C → `EPS_DISABLE_BATTERY_HEATER`/commanded heater off (new cmd) → verify decay | Node + coupling loop exist (`:1005-1021`); no heater logic today — small handler addition |
| 08 | THERM-PL-002 — Payload radiator/MLI degradation | FOD-THERM-02 (new) | PAYLOAD_THERMAL_DRIFT | PAYLOAD node (load-shed cooling path exists, `physicsEngine.ts:576-577, 1089-1092`) | Detect payload rise above 30 °C → payload safe standby (existing shedding) → verify fall to <22 °C | Near-fully supported; new fault type only |
| 09 | EPS-BUS-003 — 28 V regulated bus undervoltage | FOD-EPS-02 (**already in rulebook**, `:55-62`) | BUS_UNDERVOLTAGE | battery.busVoltageV (state exists) | Detect <24.5 V for >1.5 s → `EPS_ENABLE_EMERGENCY_SHEDDING` → OBC low-power safe hold → verify >26.5 V (`Rulebook.md:57-60`) | Easiest new scenario — rulebook and bus state ready; new fault + handlers only |
| 10 | ADCS-MAG-004 — Sun-pointing loss / tumble entry (magnetorquer anomaly) | FOD-ADCS-03 (new) | MAGNETORQUER_DESAT | magnetorquers state (`physicsEngine.ts:555` B-Dot safe hold exists), attitude rates | Detect pointing error growth → `ADCS_ENTER_SAFE_HOLD` → `SET_ATTITUDE_MODE SunPointing` → verify rates damped | Attitude propagation + both commands exist |
| 11 | PROP-LEAK-005 — Cold-gas thruster leak (downstream decay) | FOD-PROP-02 (new) | PROPULSION_LEAK | tankPressureBar (decay), chamberTempC | Detect slow pressure decay below 12 Bar → isolate branch valve (new cmd or purge inverse) → verify pressure stable | Pressure state + purge exist; inverse ramp + new branch-valve command needed |
| 12 | Multi-fault campaign — SAA SEU + battery heater demand (eclipse) | FOD-ADCS-02 + FOD-THERM-01 | ST_LOCK_LOSS + BATTERY_HEATER_STUCK (cascade, A-3) | both telemetry sets | Detect double signature → prioritize (ST-2 switch vs heater off) → verify both recovered; campaign entry with two injects | Requires A-3 multi-fault DSL; both single faults exist/planned |

Shipment mechanics: repo-side spec YAML in `src/scenarios/<subsys>/`, runtime copy in `src/web/src/scenarios/library/` (compile gate), plus `SCENARIO_LIBRARY_FAULTS`/`LIBRARY_SCENARIO_FAULTS` entries (`faultNames.ts:26-31`), the `scenarioTemplates.test.ts` file pin (`:31-41`), the `libraryPacksFlightTest` coverage pin (`libraryPacksFlightTest.test.ts:45-52`) and optionally campaign entries.

**Thermal feasibility specifically asked about:** the engine's thermal model already covers 6 nodes with τ=20 s coupling to live hardware (`physicsEngine.ts:335-345, 999-1021`), and the batch of couplings is exactly the machinery a thermal scenario needs. Gaps: OBC node has no coupling target (static seed), eclipse cooling reaches solar panels only (not nodes, `physicsEngine.ts:869`), `heaterActive` is inert, and there is no thermal fault type/alarm/command. Adding scenario 07/08 therefore costs: 1 new fault type each + a small ramp handler + alarm + one command — not a physics rewrite.

---

## 5. Verification & Testing

### How correctness is (and isn't) verified today

| Layer | Mechanism | Evidence |
|---|---|---|
| Schema (both shapes) | Shared `validateScenarioDocument` — required fields, enums, id patterns, per-step fields, intensity bounds `[0.1, 2]` | `src/shared/scenarioSchema.ts:158-243`; unit-pinned `scenarioSchemaDepth.test.ts`, `loader.test.ts` |
| Repo-side templates | FS-walking test compiles every `src/scenarios/**` YAML | `src/web/tests/unit/scenarioTemplates.test.ts:19-54` |
| Library YAMLs | Compile at module import; failures logged + excluded | `scenarioLibrary.ts:10-25`, bounded diagnostics `loader.ts:47-66` |
| Pack pipeline | Server 422 pre-persist, GET re-validation, client compile gate, ownership delete | `server.ts:2405-2432, 2384-2398`; `persistence.ts:260-308, 359-378`; `scenarioPacks.test.ts`, `scenarioPacksWeb.test.ts` |
| Command reachability (e2e) | ADV-06 flight test replays snippets through the twin via the product parser (`packFlightTest.ts:118-265`, D-56 single parser) | `libraryPacksFlightTest.test.ts` — all 4 packs must pass at authored intensity |
| Campaign parity | YAML ↔ both JSON copies deep-compared | `campaignYamlParity.test.ts:78-101` |

Not verified anywhere: (1) thresholds vs the FOD rulebook (no machine-readable rulebook — I-1/I-2/I-7 found precisely because of this), (2) schema-level command-reference checks (only the modal flight test + runtime ACK/REJ), (3) campaign `inject.fault` validity, (4) `success_criteria` against end-state, (5) `telemetry_signatures` against real telemetry names or engine constants.

### Proposed validation harness
1. **Command-reference validator** — `validateScenarioDocument` checks each `command_snippet` via the shared parser against `FLIGHT_COMMANDS` + an engine-superset alias table (E-5). CI-only rule for the legacy spellings already shipped.
2. **Threshold-vs-rulebook checker** — a test that reads the vault rulebook's tables (YAML-frontmatter-able subset or a `src/shared/fodThresholds.ts` mirror per E-3) and diffs against `THRESHOLDS`, engine inline handlers, and all 8 YAMLs' `telemetry_signatures`. This alone would have caught I-1, I-2, and I-7.
3. **Inject-then-detect e2e (existing, extended)** — keep `libraryPacksFlightTest` as the gate for all library packs AND extend `FlightTestReport` with (a) end-state assertions against machine-checkable success criteria (E-6) and (b) sample the intensity/onset variation extremes for randomized packs (A-1).
4. **Server-side pack flight test** — port or spawn the flight test on POST (or run it in CI over persisted packs) so out-of-band data-dir packs cannot bypass the physics gate that the authoring modal enforces client-side.
5. **Campaign harness** — validate/normalize `inject.fault` at `loadCampaign` (I-9) and add a campaign-level flight test that runs the campaign fault list headlessly.
6. **CI wiring** — the suites above are unit-level today; a dedicated `scenarios:` CI job grouping loader, templates, schema-depth, parity, flight-test and the new threshold checker would keep the whole pipeline green on every YAML edit.

---

## 6. Beyond-category findings

- **Scenario pack fetch path (end-to-end, verified).** Web boot → `twinStore.refreshScenarioPacks` (`twinStore.ts:653-668`) → `loadScenarioPacks` (`scenarioPackService.ts:59-83`) → GET `/api/scenarios/packs` (public, `server.ts:2384-2398`) → `listScenarioPacks` over the serialized persistence queue (`persistence.ts:277-308`, files under `<ORBITDECK_DATA_DIR>/scenario-packs/`). Each pack is recompiled by the same shared loader the bundled library uses; valid packs merge over the base library keyed by scenario id.
- **Does a malformed pack fail closed? Mostly yes.** Schema-invalid packs: rejected at POST with full error list (`server.ts:2419-2422`), re-flagged on every GET (`:2391`), and excluded by the client compile gate with a user-visible toast (`scenarioPackService.ts:66-80`, `twinStore.ts:661-663`). Residual fail-open holes: (a) command-snippet names are not schema-checked — an out-of-band pack with garbage commands compiles and only fails mid-run as CMD REJ (flight test exists only client-side in the authoring modal); (b) campaign `inject.fault` strings are unvalidated and degrade to a silent no-op fault (I-9); (c) a GET 500 silently drops all instructor packs (I-11). Write-path safety is strong: instructor JWT + 403 role gate (`server.ts:2406-2410`), body caps (96 kb route limit `:276`; zod 64 kiB `:2401-2404`), pack-id sanitization (`persistence.ts:231-239`), atomic ownership-guarded delete (`persistence.ts:359-378`).
- **RBAC vs scenario content tension.** The trainee whitelist (2 commands, `commandVocabulary.ts:47-50`) makes EPS-BAT-002, ADCS-RW-001, and PROP-VALVE-004 impossible to complete end-to-end on a trainee seat in a room — the recovery command of each is instructor-only. Only ADCS-ST-003 is trainee-completable.
- **Three-copy campaign maintenance.** `pslv-c59` exists as YAML + two JSON copies (`src/campaigns/pslv-c59.yaml`, `src/campaigns/pslv-c59.json`, `src/web/src/data/pslv-c59.json`). Parity is now pinned byte-for-byte (`campaignYamlParity.test.ts:88-101`), so this is a maintenance cost, not drift — but every campaign edit touches three files.
- **Legacy/current split handled honestly.** The repo-side `src/scenarios/**` files are deliberately "historical reference templates" (`README.md:3-6`) in the legacy flight-data shape, accepted by the shared validator as a named variant (`scenarioSchema.ts:86-96`), and compile to the same `FDIRScenario` (`loader.ts:109-125`). Runtime truth is `src/web/src/scenarios/library/` only. Content parity between repo-side and runtime YAMLs holds at HEAD except where noted (I-1/I-2 threshold numbers appear in both).