# Using OrbitDeck as the rehearsal layer for a student CubeSat

**Why this matters to you.** Between CDR and launch, a student team holds three awkward things at once: a FMECA full of single-point failures, a procedures document nobody has executed against a clock, and a flatsat queue too short to rehearse every "what if". OrbitDeck targets that gap. It is a browser-based FDIR rehearsal and training platform: a declared fault is injected into a simulated spacecraft, an operator works a detect / isolate / recover / verify checklist under time pressure, and the run yields a scored after-action record. It is not a flight mission control system or a command authority — no telecommand path leaves the simulation. Treat every drill as supplementary evidence; your flatsat campaign and real MCS remain the authority.

## What you need

- A host. The shipped deployment is a two-service compose stack; `TOKEN_REGISTRATION_SECRET=$(openssl rand -hex 32) docker compose up --build` is the documented start (docs/installation.md). Only nginx publishes a host port (8443, HTTPS; plaintext 8080 only under `docker compose --profile demo`); the Node gateway on 4000 is compose-internal (docker-compose.yml). In production the server fail-closes at boot without `JWT_SECRET` or an RS256 keypair (src/server/src/auth.ts).
- An instructor seat. Named instructor identities require that same `TOKEN_REGISTRATION_SECRET` (src/server/src/server.ts); anonymous seats are `op-<uuid>` trial seats that do not survive a page reload.
- Your FMECA export and your pass procedure as plain text, split into detect, isolate, recover and verify phases.
- A template to copy: `src/web/src/scenarios/library/01_ADCS-RW-001.yaml`.

## Step by step

1. **Triage the FMECA against the fault vocabulary.** OrbitDeck injects seven faults: `RW2_BEARING_DEGRADATION`, `BATTERY_CELL2_THERMAL_RUNAWAY`, `STAR_TRACKER_LOCK_LOSS`, `PROPULSION_OVERPRESSURE`, `COMMS_LINK_LOSS`, `POWER_RAIL_FAILURE` and `SENSOR_RAIL_DROPOUT`, plus accepted aliases such as `FRICTION_RAMP` and `PROP_TANK_LEAK` (src/shared/faultNames.ts). An unknown fault name excludes the pack. Put every FMECA row into one of two columns: expressible today, or needs an engine branch you must write.

2. **Map each expressible row to a subsystem and to telemetry you expect to move.** `subsystem` must be one of `adcs`, `eps`, `propulsion`, `thermal`, `comms` (lowercased before comparison; src/shared/scenarioSchema.ts). The channel catalog in src/web/src/data/channelCatalog.ts declares 35 channels and 32 live extractors — a channel without an extractor is deliberately untelemetered and renders a NO DATA stub, never a fabricated trace.

3. **Write the pack as one YAML file.** There are exactly 11 required top-level keys and no `procedure` key — the only step container is `steps` (src/shared/scenarioSchema.ts). Each step needs `id`, `phase`, `label`, `description`, `action_required`, `consequences_if_skipped`, `time_limit_s`; an optional `command_snippet` must name a command in `ACCEPTED_SCENARIO_COMMANDS` (src/shared/commandVocabulary.ts). A compact real example, adapted from the shipped library:

   ```yaml
   scenario_id: SCN-ADCS-21        # /^SCN-[A-Z0-9]+-[0-9]{2,}$/
   code: CUBESAT-FMECA-ADCS-03
   title: "RW-2 Bearing Friction During the First Imaging Pass"
   subsystem: adcs
   difficulty: Elevated            # Standard | Elevated | Critical, case-sensitive
   summary: "FMECA row ADCS-03: bearing lubrication loss on RW-2."
   historical_analog: "FMECA ADCS-03; Hubble RW-3 friction rise (1999)."
   trigger_time_s: 5
   inject:
     fault_type: RW2_BEARING_DEGRADATION
     intensity: 0.25
     parameters:
       friction_rate_per_sec: 0.00016
   steps:
     - id: step_detect
       phase: detect
       label: "Acknowledge the RW-2 current warning"
       description: "..."
       action_required: "..."
       consequences_if_skipped: "..."
       time_limit_s: 45
   success_criteria:
     - "Spacecraft body rates < 0.005 deg/s"
   ```

4. **Tune only the parameters that do something.** Of the 16 allow-listed keys under `inject.parameters`, all sixteen are read by the physics engine (`src/web/src/scenarios/faultRouting.ts`); `inject.target_component` is schema-declared but never read. (Seven keys that were once allow-listed but never read — the RW-2 torque/noise keys, the battery short resistance, and two star-tracker keys — were descoped in December 2026: a pack declaring one is now rejected at load instead of silently ignoring it. The battery fault's three thermal-curve keys are live like the rest.) Do the arithmetic: the library pack 10_ADCS-FOD-010.yaml sets `friction_rate_per_sec: 0.00016` at `intensity: 0.25`, an effective ramp of 4.0e-5 per second that crosses the 0.55 A warning line near T+150 and reaches 0.85 A around T+310. Check your own pack's timing so the first alarm lands where your pass plan says it should.

5. **Flight-test the pack before publishing.** The authoring studio runs a headless twin over the declared fault and procedure; a pack whose telecommands are rejected, whose fault never crosses an alarm threshold, or whose procedure cannot fit its time limits is refused with the failing criterion, and publish is blocked without a verdict (src/web/src/sim/packFlightTest.ts, src/web/src/components/scenarios/ScenarioAuthoringModal.tsx). That report is the artefact a review board can read: steps reachable, alarms observed, tempo feasible.

6. **Rehearse in a room, and consider a campaign.** Instructor, trainee and observer roles run over Socket.IO with JWT auth and role-based command gating; any member seat can host physics and stream 10 Hz mirrors while others follow (src/shared/roomEvents.ts). Rooms admit at most 16 trainees per instructor seat. If you want a whole pass timeline rather than one drill, src/campaigns/pslv-c59.yaml chains ten scenarios across orbital days, each pinned to a ground-station AOS/LOS window, with one AAR baseline — copy its shape. One gotcha: room creation and join validate the scenario id against `Object.keys(LIBRARY_SCENARIO_FAULTS)` (src/server/src/server.ts:1293), so a custom `scenario_id` must also be added to src/shared/faultNames.ts before rooms accept it.

7. **Capture evidence the same day.** A failed validation is never silent: an excluded pack leaves a path-qualified diagnostic (bounded at 200 entries), and a server-published pack returns HTTP 422 with the full error array. Successful runs leave an AAR record whose certificate hash covers a fixed canonical key order (src/shared/aarCanonicalization.ts). The session journal is SHA-256 hash-chained and membership-gated via `GET /api/rooms/:roomId/journal` (src/server/src/server.ts).

8. **Feed the result back into the FMECA.** A step that ran out of time needs a tighter procedure or pass plan; a fault that never alarmed means your detection-threshold story is wrong — the finding you want before launch, not after.

## Honest limits

Read these before you quote OrbitDeck to anyone.

- **It never replaces flatsat or MCS testing.** All 32 channel extractors read the simulator's own `SatelliteState`; no external telemetry ingest exists. CCSDS support is a synthetic frame generator and inspector — 28-octet TM space packets with CRC-16-CCITT — not a parser: no transfer frames, no ingest, no telecommand encoding (src/web/src/components/ccsds/ccsdsFrameRules.ts).
- **The fault vocabulary is seven.** A gyro bias, payload latch-up or deployment switch cannot be injected without editing the physics engine. All 16 allow-listed fault parameters are live. Plan FMECA coverage around that.
- **No per-spacecraft channel set ships in the box — you declare one as a profile.** The bundled default is one registry, and your spacecraft's missing fields read NO DATA. Since G1 you write a spacecraft profile (YAML under `public/profiles/`, selected with `?profile=<name>`) that re-labels, re-ranges and re-limits the 32 shipped signals and adds unlimited dark channels without a rebuild; a genuinely new telemetered signal is still a vendor build. `public/profiles/example-cubesat.yaml` is a worked example (docs/g1-spacecraft-profile-spec.md).
- **Numbers are not flight dynamics.** The JS engine is the primary runtime; the C++ twin in src/models/twin is reference-only, and JS-to-C++ parity is not established — gate G6 is red by design, differing in three fields per step (rw_current[1], rw_speed[1], battery_soc_pct) even though fault physics is bit-identical.
- **Records are durable only where a gateway is reachable.** A completed rehearsal now writes its AAR to the server store (`POST /api/aar`); the debrief panel tells you whether that write landed and, if so, the id a reviewer can look up. On a deployment with no gateway (a static preview, an offline demo) the record is real but not durable, and the panel says "not stored (offline)" rather than implying otherwise — a trial seat in that situation still vanishes on reload. The journal archive is a bounded in-memory store (64 rooms) cleared by a gateway restart. AAR rows persist on the `orbitdeck-data` volume, but the store is globally capped at 10,000 records / 32 MB.
- **The certificate says what it is.** An automated evaluation, not an external accreditation; the senior baseline numbers are planning estimates.

Related sections: `what-orbitdeck-is-not`, `fmeca-to-scenario`, `fault-taxonomy-mapping`, `leop-campaign-rehearsal`, `aar-post-anomaly`, `ccsds-integration`, `connect-your-telemetry`, `integration-with-existing-mcs`, `lab-deployment`, `licensing-costs`.