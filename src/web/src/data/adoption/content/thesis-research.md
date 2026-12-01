# Using OrbitDeck as a research instrument

## Why this matters to you

You are a lecturer, a PhD student or a small-sat systems engineer, and the real question is not whether OrbitDeck looks impressive. It is whether a run you do next Tuesday will still be defensible in a thesis chapter or a review board eighteen months from now. Parts of the platform are genuinely instrument-grade: the TypeScript physics engine is deterministic once its epoch is pinned, the twin exposes full-state checkpoint/restore, session journals are SHA-256 hash-chained, and the console exports telemetry as CSV. Parts of it are not instrument-grade, and this section names them so you do not build a result on a demo. Read [what OrbitDeck is not](what-orbitdeck-is-not) first: it is a rehearsal and training platform, not a flight mission control system, and it does not fly anyone's spacecraft.

## What you need

- A checkout pinned to a commit. Record `git rev-parse HEAD`; this draft was written against `2e2f9c74`. The physics file moves between commits, and a hash without a commit is not a citation.
- The web workspace's dependencies (`src/web/package.json`) if you want to run the deterministic harnesses rather than click around the console.
- A scenario pack — the YAML is your experimental protocol, and it must pass the loader in `src/web/src/scenarios/loader.ts`.
- Somewhere durable to put outputs. Nothing in the browser is retained for you.

## Step by step

1. **Freeze the platform and its licence.** The repository is MIT-licensed (`LICENSE:1-3`). Cite the commit hash with every number you publish.

2. **Write the scenario as a file and treat it as the protocol.** A canonical pack has exactly 11 required top-level keys — `scenario_id`, `code`, `title`, `subsystem`, `difficulty`, `summary`, `historical_analog`, `trigger_time_s`, `inject`, `steps`, `success_criteria` (`src/shared/scenarioSchema.ts:38-50`). `scenario_id` must match `/^SCN-[A-Z0-9]+-[0-9]{2,}$/`, `difficulty` is case-sensitive (`Standard | Elevated | Critical`), and the only step container is `steps` — there is no `procedure` key (`src/web/src/scenarios/scenario.schema.json`). A pack that fails validation is excluded with a path-qualified diagnostic, not silently dropped (`src/web/src/scenarios/loader.ts:54-60`). Authoring mechanics are in [instructor authoring](instructor-authoring).

3. **Pin the epoch, or do not claim replay determinism.** The twin's constructor accepts `{ missionStartMs, enableLiveFeeds }` (`src/web/src/sim/physicsEngine.ts:318-335`). Production callers omit it, so a console session seeds from `Date.now()` and eclipse geometry and SGP4 ground tracks differ between runs. The determinism certificate pins `Date.UTC(2026, 0, 1)`, a fixed 0.1 s step and `enableLiveFeeds: false`, then asserts that three independent 1000-tick runs produce identical per-tick hashes across a scripted fault, recovery and telecommand sequence (`src/web/tests/unit/determinismRun.test.ts:83-151`). Reproduce it with `cd src/web && npx vitest run tests/unit/determinismRun.test.ts`. Your method section should say "a headless twin with a pinned epoch", not "the console", unless you record the epoch too.

4. **Use checkpoint/restore to define a fork, not to rewind a live run.** `exportCheckpoint()` deep-clones the full state, active faults, alarm sequence id, debounce counters and drift history (`src/web/src/sim/physicsEngine.ts:1848-1864`); `restoreCheckpoint()` re-seeds a twin from it (`:1873`). The branch simulator behind the Mission Debrief builds headless twins from these checkpoints to produce bit-comparable counterfactual trajectories, with three documented approximations you should quote as error bars: event phase ±0.1 s, `staleHealthPenalty` reset at the fork, and pre-fork divergence not re-simulated (`src/web/src/sim/branchSimulator.ts:2-28`). See [counterfactual mishap](counterfactual-mishap).

5. **Capture telemetry deliberately.** The CSV export writes a `time` column (numeric mission seconds) plus 13 channel-catalog-id columns (`flt-alt` through `eps-batt-t`) — the exact document the console's own recording importer accepts, so an export can be reloaded and drives the strips (`src/web/src/services/telemetryExport.ts` module header lists the channel roster and the round-trip contract). It draws from whichever of two buffers spans longer: the 10 Hz ring (600 frames, about 60 s) or the 1 Hz presentation history (120 frames, about 120 s) (`src/web/src/state/twinStore.ts:74`). A channel a buffer does not carry is an EMPTY cell, never 0. One export is a two-minute window, not a mission log. For longer experiments, take repeated exports or drive the twin in a vitest harness and serialise `getState()` yourself.

6. **Export and verify the journal when more than one person is involved.** The gateway journals every room mutation plus a 1 Hz mirror sample, sealed into one SHA-256 chain over a shared per-room sequence number; `verifyJournalChain` recomputes the head and reports `tampered`, `unsigned-head` or `bad-signature` rather than a bare pass (`src/shared/missionJournal.ts:1-20`, `:419-424`). `GET /api/rooms/:roomId/journal` serves it, membership-gated (`src/server/src/server.ts:3107-3141`). Download the JSON before you tear the room down; see [Mission Theater audit](mission-theater-audit).

7. **Flight-test the pack.** `src/web/src/sim/packFlightTest.ts` runs your declared fault and procedure through a headless twin at a fixed 0.1 s step and pinned epoch, and rejects a pack whose commands are rejected, whose fault never crosses an alarm threshold, or whose procedure overruns its time limits (`:311-335`). Treat it as an instrument self-check.

8. **Decide the citation bundle before you run.** A defensible bundle is: commit hash, scenario YAML verbatim, harness file and test command, exported CSV and journal JSON, and a statement of which limits below applied.

## Honest limits

- **There is no JavaScript–C++ numerical parity.** The C++ twin in `src/models/twin` is reference-only; the TS engine is the primary runtime, and gate G6 is red by design (TS `d9fc6b24cd4adac0` vs C++ `8834ee2acbb4375e`) (`README.md:103-114`). Exactly three fields differ per step — `rw_current[1]`, `rw_speed[1]`, `battery_soc_pct` — while fault physics is bit-identical (`rw_friction[1]` differs zero times). The C++ library is deterministic on two toolchains: GCC and MSVC both produce `8834ee2acbb4375e` (`docs/twin-srd-audit-2026-10-17.md:16-18`), but the re-baseline that would close G6 (TWIN-03) is verified and uncommitted (`:47`). Cite two-toolchain self-determinism; do not claim cross-engine agreement. See [digital twin library](digital-twin-library).

- **Journals do not survive a restart.** They are hash-chained and membership-gated, but held in a bounded in-memory archive: 10,000 events per room (`src/server/src/server.ts:386`), 7,200 mirror samples (2 h at 1 Hz, `:3105`), and 64 retired rooms (`:1099`). A gateway restart clears them.

- **AAR records are durable only against a gateway, and only an unsigned PDF is client-rendered.** A completed run now writes its AAR to the server store, and the debrief panel shows the stored id or "Not stored (offline)" (`src/web/src/state/twinStore.ts:1220`, `src/web/src/components/aar/AfterActionReviewModal.tsx:232-240`); an owner can export an RS256-signed bundle and a third party verifies it at the public `GET /api/aar/verify-signed` (`src/server/src/server.ts:2911-2968`). What remains true and must be stated in a citation bundle: the signature proves integrity and issuance, not that the underlying claims are true (`:2979`); a deployment without an RSA key pair returns `501 NO_RS256_KEYS` rather than a verifiable bundle; and the store is globally capped at 10,000 records / 32 MiB, oldest dropped first (`src/server/src/persistence.ts:161`, `:167`). Certificates state on their face that they are not an external accreditation (`src/web/src/components/aar/QualificationCertificateModal.tsx:445`), and the senior baseline is a self-reported planning estimate (`basis: planning_estimate`), not a measured standard. See [assessment and grading](assessment-grading).

- **Only 10 of the 23 allow-listed inject parameters are read by the physics engine** — `friction_rate_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, `drop_rate_db_per_sec`, `link_down_to_db`, `rail_drop_rate_v_per_sec`, `bus_voltage_floor_v`, `sensor_temp_drop_c_per_sec`, `sensor_temp_floor_c` (`src/web/src/scenarios/faultRouting.ts`:121-166; reads at `src/web/src/sim/physicsEngine.ts`:1265,1363,1383-1384,1411-1412,1450-1451,1488-1489). The other 13 are accepted and inert, and `inject.target_component` is never read. A parameter sweep over, say, `internal_short_resistance_ohm` measures nothing.

- **The physics model is self-consistent, not flight-validated.** Gates G1–G7 check nominal behaviour, a hand-derived friction-ramp pin, ground track, self-determinism, facade contracts and two model pins (`src/models/twin/README.md:70-93`). None compares the model against measured flight telemetry, and the shipped ML detectors were trained on NASA Telemanom and ESA OPS-SAT corpora with hardcoded paths, not your data (`src/models/ml/train_on_real_data.py:75-91`; see [ML on your telemetry](ml-on-your-telemetry)).

- **CCSDS is a synthetic frame generator, not ingest.** It builds 28-octet SPP frames with a real CRC-16-CCITT check (`src/web/src/components/ccsds/ccsdsFrameRules.ts`); there is no parser and no telemetry ingest (see [CCSDS integration](ccsds-integration)).

## Worked example: a reproducible wheel-friction experiment

The shipped pack `src/web/src/scenarios/library/01_ADCS-RW-001.yaml` is a complete, real protocol you can copy:

```yaml
scenario_id: SCN-ADCS-01
code: ADCS-RW-001
subsystem: adcs
difficulty: Standard
trigger_time_s: 5
inject:
  fault_type: friction_ramp        # alias → RW2_BEARING_DEGRADATION
  parameters:
    friction_rate_per_sec: 0.0015  # one of the six parameters the engine reads
steps:
  - id: step_detect
    phase: detect
    time_limit_s: 45
success_criteria:
  - "RW-2 current draw drops to 0.0A"
```

Record the file hash, run the determinism harness with the command in step 3, export the console CSV inside the first two minutes after the fault manifests, and state that `friction_rate_per_sec` is the parameter the engine honours. Cite the commit, the YAML, the test path and the exported artefacts — and [connect your telemetry](connect-your-telemetry) if you later want to compare the run against real housekeeping.