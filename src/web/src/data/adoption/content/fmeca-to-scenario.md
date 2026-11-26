# Turning your FMECA into scenario YAML

## Why this matters to you

An FMECA is a risk artefact; a scenario is a rehearsal artefact. They share a spine — failure mode, cause, effect, detection, recovery — and the translation between them is mechanical once you know the schema. This section walks one FMECA row all the way to a scenario that passes the platform's own flight-test gate.

## What you need

- One FMECA row you actually care about.
- `src/shared/scenarioSchema.ts` — the validator, which is the authority on what a scenario may contain.
- `src/web/src/scenarios/library/01_ADCS-RW-001.yaml` — a complete, working example to copy.
- `src/web/src/scenarios/loader.ts` — the compiler, for when an error message needs context.

## The mapping

| FMECA column | Scenario field | Notes |
|---|---|---|
| Failure mode | `inject.fault_type` | must resolve to one of the seven supported faults or an alias |
| Severity / rate | `inject.intensity`, `inject.parameters` | only six parameter keys do anything |
| Effect | `steps` and `success_criteria` | what a correct response looks like |
| Detection | `telemetry_signatures` | the parameters and thresholds an operator should watch |
| Recovery | `steps[].command_snippet` | must name a command the engine accepts |
| When it happens | `trigger_time_s` | when the fault is scheduled |

## The eleven required keys

A canonical scenario has exactly these top-level keys, and all are required: `scenario_id`, `code`, `title`, `subsystem`, `difficulty`, `summary`, `historical_analog`, `trigger_time_s`, `inject`, `steps`, `success_criteria`.

There is **no `procedure` key**. The only step container is `steps`. A team that writes `procedure:` will be rejected by the validator, and the fix is to rename the block, not to add a second one.

## Step by step

1. **Start from the library example.** Copy `01_ADCS-RW-001.yaml` and change the fields, rather than writing from an empty file. The schema is strict about required keys and the example demonstrates all of them.

2. **Give it an id that validates.** `scenario_id` must match `SCN-<SUBSYSTEM>-<NN>` — for example `SCN-ADCS-01`. `difficulty` is case-sensitive (`Standard`, `Elevated`, `Critical`), and `subsystem` is lowercased (`adcs`, `eps`, `propulsion`, `thermal`, `comms`).

3. **Choose the fault and its parameters.** Map the FMECA failure mode through the taxonomy, and only set the parameters the engine reads: `friction_rate_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, `drop_rate_db_per_sec`, `link_down_to_db`. Setting the other thirteen is harmless and useless.

4. **Write the steps.** Each step needs `id`, `phase`, `label`, `description`, `action_required`, `consequences_if_skipped` and `time_limit_s`. `phase` must be one of `detect`, `isolate`, `recover`, `verify`, and `time_limit_s` must be a positive finite number. If a step issues a telecommand, put it in `command_snippet` and make sure the command is in the accepted set.

5. **Write success criteria as sentences a reviewer could grade.** They are rendered in the checklist and used by scoring.

6. **Let the flight-test gate judge it.** Before publishing, the platform runs a headless twin through the fault and the procedure. A pack whose telecommands are rejected, whose fault never crosses an alarm threshold at the declared intensity, or whose procedure cannot fit its own time limits is rejected with the failing criterion named.

## Honest limits

**There is no `procedure` key, and this trips people who learned the DSL from prose rather than the schema.** Use `steps`.

**Thirteen of twenty-three fault parameters are inert.** The loader accepts them; the engine ignores them. Only `friction_rate_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, `drop_rate_db_per_sec`, `link_down_to_db`, `rail_drop_rate_v_per_sec`, `bus_voltage_floor_v`, `sensor_temp_drop_c_per_sec` and `sensor_temp_floor_c` change behaviour.

**A pack that fails validation is excluded, not degraded.** The loader records a path-qualified diagnostic and leaves the scenario out of the library. Nothing is silently half-loaded. Server-published packs return HTTP 422 with the full error array, while the in-app editor shows only the first error.

**The flight-test gate proves the pack compiles and the headless twin ran the procedure without a command rejection.** It does not prove a human can execute the procedure in tempo, and it does not prove the procedure is wise. Those are your judgement.

**`telemetry_signatures` is compiled onto the scenario but does not drive alarm thresholds.** It records what an operator should watch; the engine's alarm thresholds are its own. Do not assume the thresholds you write become the ones the console uses.

**A custom `scenario_id` is not automatically usable in a multiplayer room** — room creation validates against a compiled list in `src/shared/faultNames.ts`. Run the room without a bound scenario and select the pack on the console, or add the id in source.

## Worked example: a thermal-runaway row

The FMECA row: *"Battery cell internal short → exothermic heating → pack voltage sag and bus undervoltage → detected by cell temperature → recover by shedding non-essential load."* It maps to `BATTERY_CELL2_THERMAL_RUNAWAY`, which reads no per-fault parameter key at all, so intensity is the only lever you have. Write `trigger_time_s` to a point your exercise can react to, put a `detect` step for the temperature climb, an `isolate` step for the load shed, a `recover` step for confirming the bus recovers, and a `verify` step for checking the cell is no longer rising. `success_criteria` should name the load shed before the declared terminal temperature. Publish it and let the gate tell you whether the fault actually crossed the alarm threshold at your chosen intensity — if it did not, the pack is rejected and you will know why.