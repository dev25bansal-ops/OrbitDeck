# A 90-day adoption plan for a mission team

You have a spacecraft, an FMECA spreadsheet, and a team that has never rehearsed a failure together. OrbitDeck is a browser-based FDIR rehearsal and training platform: it will not fly your spacecraft, command it, or replace your mission control system. What it will do is let your team practise detect-isolate-recover against a simulated twin and review the run from evidence. This plan is for a small-sat team or university lab that wants to be running its own scenarios, not the demo ones, inside one quarter.

## What you need

- Docker Compose, or Node.js 20+ for the development path (`docs/installation.md`:5-11).
- A `TOKEN_REGISTRATION_SECRET` before first boot; without it instructor token issuance returns 403 (`docs/installation.md`:34).
- One named owner for the scenario YAML, and an extract of your FMECA.
- A seat decision up front: trial seats are anonymous `op-<uuid>` identities that do not survive a reload; only a named account seat is durable (`docs/pricing.md`:50-54).

## Step 1 — Weeks 1-2: stand it up and fly the bundled library

```bash
JWT_SECRET=$(openssl rand -hex 32) \
TOKEN_REGISTRATION_SECRET=$(openssl rand -hex 32) \
  docker compose up --build
```

That is the shipped path (`docs/installation.md`:121-127); the app comes up at `http://localhost:8080`. Only nginx is published to the host, on 8080 and 8443 (`docker-compose.yml`:48-54); the gateway on port 4000 is reachable only through the proxy. Then fly the ten bundled packs in `src/web/src/scenarios/library/`, compiled by an eager glob at import (`src/web/src/scenarios/scenarioLibrary.ts`:10-21) and registered in `LIBRARY_SCENARIO_FAULTS` (`src/shared/faultNames.ts`:50-61).

**Deliverable:** a running stack, one instructor and one trainee seat, and a note on which pack your team found hardest.

**Go/no-go:** no `[scenarioLoader] failed to compile` warning in the console (`scenarioLibrary.ts`:22-25), all ten packs listed, and at least one run ending with an AAR status and score. If nobody can finish a bundled pack with an instructor prompting, fix seating before authoring anything.

## Step 2 — Weeks 3-4: map your channels, then declare them as a profile

There is no telemetry ingest **from your own spacecraft**: your downlink cannot be loaded, and CCSDS support is a synthetic frame generator, not a parser. Real published telemetry does ship — ESA OPS-SAT and NASA Telemanom are viewable under Tools → Real ingest feeds — but that is demonstration data, not your vehicle's. For a rehearsal, the twin's own state is the source. What changed with G1 is how your channel set is declared. The deliverable is now a spacecraft profile — a YAML file under `public/profiles/` that declares your `ChannelDef`s, selected at boot with `?profile=<name>` (`docs/g1-spacecraft-profile-spec.md`). `public/profiles/example-cubesat.yaml` is a worked 3U CubeSat example to copy, and `public/profiles/default.yaml` re-serialises the bundled catalog as a profile you can compare against.

The mapping table is still the first artefact and still needed, because a profile can only point at signals the twin already telemeters. Write it — your mnemonic, the nearest shipped id (for example `eps-batt-t2`, the cell-2 temperature strip), and a verdict of telemetered, NO DATA, or absent — and then let the table become the profile. A re-labelled channel keeps its shipped `id` and `extractor` and takes your `title`, `range` and `limits`. An absent signal becomes a dark declaration with **no** `extractor` key, which renders an honest NO DATA stub exactly as the three bundled science channels do (`src/web/src/data/channelCatalog.ts`:25-74, `:183-186`).

**Deliverable:** the mapping table plus the profile YAML it produced. A gap you cannot close in YAML — a signal the twin does not produce at all — is a vendor build, not a config edit: `extractor` names a closed registry of the 32 shipped extractors, so a profile re-labels and re-ranges but cannot add a 33rd telemetered signal.

**Go/no-go:** every scenario you plan to write uses only channels your profile marks telemetered, or you accept in writing that the strip reads NO DATA. See [connect-your-telemetry](connect-your-telemetry.md) and [ccsds-integration](ccsds-integration.md).

## Step 3 — Weeks 5-8: author your FMECA scenarios

A pack is one YAML file with exactly 11 required top-level keys: `scenario_id`, `code`, `title`, `subsystem`, `difficulty`, `summary`, `historical_analog`, `trigger_time_s`, `inject`, `steps`, `success_criteria` (`src/shared/scenarioSchema.ts`:38-50). There is no `procedure` key; `steps` is the only step container. `scenario_id` must match `/^SCN-[A-Z0-9]+-[0-9]{2,}$/` (`:69`). `difficulty` is case-sensitive — `Standard | Elevated | Critical` (`:56`) — while `subsystem` is lowercased and must be one of `adcs|eps|propulsion|thermal|comms` (`:52`). Each step needs `id`, `phase`, `label`, `description`, `action_required`, `consequences_if_skipped`, `time_limit_s`, with `phase` in `detect|isolate|recover|verify` (`:58-66`).

Triage the FMECA against the seven supported faults before writing: `RW2_BEARING_DEGRADATION`, `BATTERY_CELL2_THERMAL_RUNAWAY`, `STAR_TRACKER_LOCK_LOSS`, `PROPULSION_OVERPRESSURE`, `COMMS_LINK_LOSS`, `POWER_RAIL_FAILURE`, `SENSOR_RAIL_DROPOUT`, plus accepted aliases (`src/shared/faultNames.ts`:26-101). An unknown fault name excludes the whole pack. Record the unmapped lines; do not rename them to fit.

**Deliverable:** one pack per mapped line, plus a register of unmapped lines with reasons. Every pack must pass the authoring modal's flight test before publishing: a headless twin injects the declared fault and replays your command snippets (`src/web/src/sim/packFlightTest.ts`:1-34).

**Go/no-go:** each pack compiles; publishing returns success rather than a 422 with an error array (`src/server/src/server.ts`:3334-3355); and any pack used in a room has its `scenario_id` in `LIBRARY_SCENARIO_FAULTS`, because room creation validates against that map (`src/server/src/server.ts`:1293). That is the check teams miss.

## Step 4 — Weeks 9-12: run team rehearsals and review evidence

Three roles run over Socket.IO with JWT auth and role-gated commands: instructor, trainee, observer (`src/shared/roomEvents.ts`:25-28). Any member seat can host physics and stream 10 Hz mirrors while others follow (`README.md`:35-41). Rotate the host seat so hosting is not one person's tacit skill.

**Deliverable:** four rehearsals covering your highest-severity lines, one AAR per run, and a one-page decision on where records live. Two scoring models exist, campaign and console, documented in `src/web/src/scenarios/scoring.ts`:7-24 and selected by `FdirScoringModel` (`scoring.ts`:26); the certificate hash is a real SHA-256 over a fixed canonical field order (`src/shared/aarCanonicalization.ts`:161-204).

**Go/no-go:** each run ends with a status and score; the debrief panel shows a stored id when the run reached the server store (`src/web/src/state/twinStore.ts`:1220); you can reproduce a certificate hash through `GET /api/aar/:id/verify` with the same `certNumber`, and hand a reviewer who holds no account a signed bundle (`POST /api/aar/:id/export-signed`) they verify at the public `GET /api/aar/verify-signed`; and you know where the record is stored. A deployment with no gateway cannot store the record and the panel says so ("Not stored (offline)"), so confirm persistence in your build. See [aar-post-anomaly](aar-post-anomaly.md) and [assessment-grading](assessment-grading.md).

## Honest limits

- **Not flight control.** Rehearsal only; not a command authority, and it does not fly anyone's spacecraft ([what-orbitdeck-is-not](what-orbitdeck-is-not.md)).
- **Seven faults, narrowly tunable.** Of the 23 allow-listed `inject.parameters` keys, ten are read by the physics engine: `friction_rate_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, the comms arm's `drop_rate_db_per_sec` and `link_down_to_db`, and the power-rail arm's `rail_drop_rate_v_per_sec` and `bus_voltage_floor_v`; the other 13 are inert, and `inject.target_component` is never read (`src/web/src/scenarios/faultRouting.ts`:121-152).
- **No ingest.** CCSDS support is a synthetic frame generator and inspector, not a parser or telecommand encoder.
- **Journals are in-memory.** Hash-chained and membership-gated, but the archive is bounded and a gateway restart clears it (`README.md`:50-59).
- **Determinism is split.** The JS engine is primary; the C++ twin is reference-only, and JS↔C++ parity is not established — gate G6 is red by design, differing in exactly three fields per step (`README.md`:103-114).
- **Plan ceilings are not enforced.** Every account gets the platform caps: 8 live rooms per operator (`src/server/src/server.ts`:1073), 16 trainees per room (`src/server/src/roomAdmission.ts`:51), and an AAR store capped at 10,000 records or 32 MiB (`src/server/src/persistence.ts`:144).
- **"Flight-tested" is narrow.** It means the pack compiled and the headless twin ran the procedure without a command rejection — not that a human can execute it in tempo (`src/web/src/sim/packFlightTest.ts`:31-33).
- **Licence.** MIT; plan pricing describes account features (durable identity, roster, retained records), not software rights ([licensing-costs](licensing-costs.md)).

## Worked example: one FMECA line to one pack

The shipped pack `src/web/src/scenarios/library/09_EPS-CELL-009.yaml` is a battery cell-2 thermal runaway written to teach isolate-first ordering. It declares `parameters: {}` and states in a comment that the battery arm reads no parameters key at all and that `intensity` is the one honest knob. Copy that discipline rather than filling in knobs that do nothing. A minimal skeleton with the required shape (replace ids and step text with yours):

```yaml
scenario_id: SCN-EPS-21
code: TEAM-EPS-021
title: "Cell 2 Thermal Runaway — Your Bus"
subsystem: eps
difficulty: Elevated
summary: "Cell 2 temperature ramp, FMECA line EPS-21."
historical_analog: "FMECA EPS-21 (internal)"
trigger_time_s: 30
inject:
  fault_type: BATTERY_CELL2_THERMAL_RUNAWAY
  intensity: 1.0
steps:
  - id: detect
    phase: detect
    label: "Acknowledge cell-2 over-temperature"
    description: "Confirm the EPS-BATT-T2 strip and the annunciator."
    action_required: "Acknowledge the alarm."
    consequences_if_skipped: "Delayed isolation lets the cell heat further."
    time_limit_s: 45
success_criteria:
  - "Cell 2 isolated before temperature reaches 45 C"
```

Before publishing, run it through the authoring modal's flight test (`src/web/src/components/scenarios/ScenarioAuthoringModal.tsx`:18-19). Publishing is `POST /api/scenarios/packs` with an instructor JWT and a body of `{id, yaml}`, capped at 64 characters for the id and 64,000 for the YAML; a rejected pack returns HTTP 422 with the full error array (`src/server/src/server.ts`:3334-3355). For the wider campaign view see [leop-campaign-rehearsal](leop-campaign-rehearsal.md); for authoring itself, [fmeca-to-scenario](fmeca-to-scenario.md).