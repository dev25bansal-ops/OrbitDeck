# Authoring your own scenarios as an instructor

## Why this matters to you

OrbitDeck is a browser-based satellite FDIR rehearsal and training platform. It does not fly anyone's spacecraft and is not mission control: it is where a trainee acknowledges an alarm, works a checklist and is scored. Its teaching value lives in the scenarios, and scenarios are plain YAML compiled at load time against one shared schema, so authoring one is a text-editing job rather than a development project.

## What you need

- OrbitDeck running from a lab checkout; see [lab deployment](lab-deployment).
- The authoring contract, `src/shared/scenarioSchema.ts`, mirrored by `src/web/src/scenarios/scenario.schema.json`.
- An instructor JWT to publish to a shared server; publishing is instructor-only (`src/server/src/server.ts:3341-3343`).
- Node dependencies under `src/web` to run the flight test from the test suite.

## Step by step

1. Read a real pack first. `src/web/src/scenarios/library/01_ADCS-RW-001.yaml` is a complete reaction-wheel pack with every step field and a `telemetry_signatures` block. The loader eager-globs every `*.yaml` in that folder at app start and compiles it (`src/web/src/scenarios/scenarioLibrary.ts:10-21`), so a file dropped there appears in the picker on reload.

2. Supply exactly the 11 required top-level keys: `scenario_id`, `code`, `title`, `subsystem`, `difficulty`, `summary`, `historical_analog`, `trigger_time_s`, `inject`, `steps`, `success_criteria` (`src/shared/scenarioSchema.ts:38-50`). Extra keys are allowed. `scenario_id` must match `/^SCN-[A-Z0-9]+-[0-9]{2,}$/` (`:69`). `difficulty` is case-sensitive: `Standard`, `Elevated`, `Critical` (`:56`). `subsystem` is lowercased and must be `adcs`, `eps`, `propulsion`, `thermal` or `comms` (`:209-211`).

3. Write `inject` against the real fault vocabulary. Seven faults exist: `RW2_BEARING_DEGRADATION`, `BATTERY_CELL2_THERMAL_RUNAWAY`, `STAR_TRACKER_LOCK_LOSS`, `PROPULSION_OVERPRESSURE`, `COMMS_LINK_LOSS`, `POWER_RAIL_FAILURE`, `SENSOR_RAIL_DROPOUT`, plus aliases such as `FRICTION_RAMP`, `PROP_TANK_LEAK` and `CARRIER_LOCK_LOSS` (`src/shared/faultNames.ts`:26-101). An unknown name excludes the pack (`src/shared/scenarioSchema.ts:226-237`). `intensity` is bounded to [0.1, 2] (`:120-121`).

4. Write `steps`. Each requires `id`, `phase`, `label`, `description`, `action_required`, `consequences_if_skipped`, `time_limit_s` (`src/shared/scenarioSchema.ts:58-66`); `phase` is `detect`, `isolate`, `recover` or `verify`, ids must be unique and `time_limit_s` positive. An optional `command_snippet` must resolve in `ACCEPTED_SCENARIO_COMMANDS` — the 10 flight commands (including G2's `COMMS_REACQUIRE_SIGNAL`) plus 3 engine-only commands (`src/shared/commandVocabulary.ts:38-81`, checked at `src/shared/scenarioSchema.ts:132-148`).

5. Declare `telemetry_signatures`, knowing what it does not do. It is optional; each entry needs a non-empty `parameter` with optional `nominal_envelope`, `warning_threshold`, `critical_threshold` and `apid`, and a malformed entry excludes the pack (`src/web/src/scenarios/loader.ts:382-426`). It compiles onto the scenario faithfully (`:538-564`), but the thresholds that actually raise alarms are fixed engine constants — RW-2 current above 0.55 A warns and 0.85 A is critical, tank pressure above 21 bar warns (`src/shared/fodThresholds.ts:25-53`, re-exported at `src/web/src/sim/physicsEngine.ts:26-46`). Declared numbers document intent; they do not tune the twin.

6. Flight-test before publishing. The authoring studio runs a headless twin at a fixed epoch, injects your fault at its declared onset and intensity, and replays your command snippets in order (`src/web/src/sim/packFlightTest.ts:1-34`). It rejects the pack when a telecommand is rejected (`:236-244`), when no alarm fires at the declared intensity (`:331`), when a step overruns its `time_limit_s` (`:309`), or when the simulation freezes. Publishing requires a passing report bound to the exact YAML text (`src/web/src/components/scenarios/ScenarioAuthoringModal.tsx:240-267`). Run the same gate over the bundled packs with `cd src/web && npm test -- tests/unit/libraryPacksFlightTest.test.ts`.

7. Publish and read the diagnostics. `POST /api/scenarios/packs` takes `{id, yaml}` under an instructor token and returns HTTP 422 with the full error array when re-validation fails (`src/server/src/server.ts:3338-3355`). Locally a failing pack is excluded, not silently dropped: it is recorded with a path-qualified diagnostic, bounded at 200 entries (`src/web/src/scenarios/loader.ts:51-70`).

## Honest limits

**There is no `procedure` key.** The only step container is `steps`; the authoring modal rejects the legacy `fdir_checklist` shape with "Legacy DSL — migrate to steps" (`src/web/src/components/scenarios/ScenarioAuthoringModal.tsx:141-143`).

**Every allow-listed fault parameter is read by the physics engine.** `src/web/src/scenarios/faultRouting.ts` lists 16 keys across the seven faults, and all sixteen are consumed by their engine arms: `friction_coeff_initial`, `friction_rate_per_sec`, `friction_coeff_terminal`, `exothermic_heating_rate_c_per_sec`, `terminal_temperature_c`, `voltage_decay_rate_v_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, `burst_threshold_bar`, `drop_rate_db_per_sec`, `link_down_to_db`, `rail_drop_rate_v_per_sec`, `bus_voltage_floor_v`, `sensor_temp_drop_c_per_sec` and `sensor_temp_floor_c`. (Seven keys that were allow-listed but never read — the RW-2 torque/noise keys, the battery short resistance, and two star-tracker keys — were descoped from the allow-list in December 2026 rather than left as decoration; a pack declaring one is now rejected at load instead of silently ignoring it.) `inject.target_component` is schema-declared and never read.

**Only seven faults exist**, so much of an FMECA will not map directly; see [fault taxonomy mapping](fault-taxonomy-mapping).

**A custom `scenario_id` cannot be selected in a multiplayer room** until it is added to `LIBRARY_SCENARIO_FAULTS` in source (`src/server/src/server.ts:1293`, map at `src/shared/faultNames.ts:50-61`). The room's `scenarioId` is optional, so run without one and choose the pack on the console.

**The in-app editor shows only the first schema error** (`ScenarioAuthoringModal.tsx:145`); the server returns the array.

**Three of the 35 channel definitions have no extractor** (`src/web/src/data/channelCatalog.ts:25-181`) and their surfaces show an honest NO DATA stub, never a fabricated trace; check `isTelemetered` before sending students to a strip chart. "Flight-tested" means the headless replay met the criteria above, not that a human can execute it in tempo (`src/web/src/sim/packFlightTest.ts:31-33`).

## Worked example: a slow-ramp RW-2 pack

Save as `src/web/src/scenarios/library/11_ADCS-RW-011.yaml`. It sets the one RW-2 parameter that genuinely changes behaviour, deliberately slower than the shipped 0.0015:

```yaml
scenario_id: SCN-ADCS-11
code: ADCS-RW-011
title: "RW-2 Bearing Friction Ramp — Slow Onset"
subsystem: adcs
difficulty: Elevated
summary: >-
  RW-2 friction ramps slowly: current crosses the 0.55 A warning about 25 s after
  onset and 0.85 A near 67 s. Trainees must act on a trend, not a step.
historical_analog: "Kepler reaction wheel friction rise (2013)"
trigger_time_s: 10
inject:
  fault_type: FRICTION_RAMP
  onset_time_s: 10.0
  parameters:
    friction_rate_per_sec: 0.0002
steps:
  - id: ack_alarm
    phase: detect
    label: "Acknowledge the RW-2 current warning"
    description: "Confirm the 0.55 A annunciator on the ADCS panel."
    action_required: "Acknowledge the alarm."
    consequences_if_skipped: "The bearing heat-soaks toward the 45 C critical."
    time_limit_s: 60
  - id: switch_spare
    phase: recover
    label: "Deselect RW-2 and spin up RW-4"
    description: "Uplink the spare-wheel switch."
    command_snippet: "ADCS_SWITCH_WHEEL_SPARE"
    action_required: "Execute the switch."
    consequences_if_skipped: "RW-2 may seize and induce body rates."
    time_limit_s: 90
  - id: verify_rates
    phase: verify
    label: "Verify body rates damped"
    description: "Confirm rates settle below 0.005 deg/s."
    action_required: "Observe stabilisation."
    consequences_if_skipped: "Unverified recovery risks a tumble."
    time_limit_s: 60
success_criteria:
  - "Spacecraft body rates < 0.005°/s"
```

Raise `friction_rate_per_sec` toward `0.002` for a fast drill, then re-run the flight test; the in-app harness caps the run at 240 simulated seconds (`ScenarioAuthoringModal.tsx:213`), so a ramp configured too slow never crosses the warning and is correctly rejected. Once a pack passes, Publish stores it, and a class meets it through [course labs](course-labs) and is graded through [assessment and grading](assessment-grading); room mechanics are covered in [multi-seat classroom](multiseat-classroom).