# Limits register

Every limitation the adoption guide states, collected in one place. Each entry is
taken verbatim from the "Honest limits" subsection of the section it belongs to, so
this page cannot drift from the sections. If a claim in the guide is not backed by a
file in the repository, that is a defect — report it.

Sections contributing: 30.

## After-action review for a real anomaly your team had

**Most real anomalies will not map onto seven faults.** This is the central limitation of reconstructing real events, and no amount of scenario-authoring skill avoids it. Marking an anomaly out of scope is the honest outcome, and it is a legitimate finding to report upward: "our two worst events from last year cannot be rehearsed in this platform".

**The model is not your spacecraft, so the physics diverges.** Even a well-mapped fault runs against the modelled bus, not yours. Thresholds and timings that matched the real event in scenario design may diverge in execution.

**A real procedure often contains commands the engine does not accept.** The scenario's `command_snippet` must name a command in the accepted set; where the real procedure differs, the rehearsal is testing an approximation.

**The AAR grades against the scenario's criteria, not against hindsight.** A team that made a defensible decision that turned out badly will score worse than one that got lucky. Read the timeline, not only the score.

**You cannot import your real telemetry to replay it.** There is no ingest path; the exercise is a reconstruction, not a replay.

## Accessibility and low-end lab hardware

**The 3D twin wants a GPU, and software rasterisation is a fallback, not a substitute.** On a machine without usable graphics the app still runs, but the twin is slower and the visual coupling between the model and the telemetry is weaker. A course that grades on visual diagnosis should not be run on such machines.

**Accessibility has been worked on, not certified.** The repository's audit records a passing accessibility suite and specific fixes (skip link, `aria-pressed` state, labelled controls), but there is no third-party WCAG audit and no conformance statement. If your institution requires an accessibility conformance report, this platform does not have one.

**Voice input is Chromium-first and English-only.** Speech recognition is not available everywhere, and where it is absent the microphone control degrades to a disabled state. Do not make voice the only way to complete an exercise.

**Nothing here is optimised for small screens.** The console is a dense mission-control layout; it is designed for a desktop-sized display. A student on a laptop with a small screen will spend time scrolling rather than operating.

**Screen-reader coverage of the 3D canvas is inherently limited.** A 3D model of a spacecraft is not a thing a screen reader can describe usefully; the console's text surfaces are where accessibility investment actually pays off.

## Assessment: scoring, after-action review and certificates

**A trial seat's history is not durable, and this is the single biggest trap for a graded module.** The anonymous token is minted per request, the client holds it in memory only, and it expires after 90 minutes. Reload the page and the student is a different operator with an empty history. A twelve-week gradebook is impossible on trial seats.

**The certificate is not an accreditation.** It verifies that a specific run produced a specific result. It does not certify competence, it is not recognised by any regulator, and a university issuing it as a formal qualification would be misrepresenting what it is.

**A stored AAR is only reachable by the identity that stored it.** Server reads are owner-scoped: `GET /api/aar` returns only records where `record.ownerOperatorId === claims.operatorId` (`src/server/src/server.ts:2862`), and `GET /api/aar/:id` answers 404 rather than disclosing another owner's record (`:2989-2991`). The durable store accumulates a record for a stable identity; it does not by itself give an instructor or an organisation a pooled view across students.

**The score is a rubric match, not a measure of skill.** It reflects whether the declared steps were executed inside their time limits. A thoughtful operator who deviates for a good reason can score lower than a fast one who follows the checklist. Grade with that in mind.

**Nothing here is anonymised for you.** If students enter names into seat identities, those names are in the record. Decide your institution's policy before the first session rather than after.

**Session records live in the server's store and the `/data` volume, and journals are in-memory.** The precise split is in [student data](student-data-privacy); a gateway restart clears the in-memory parts.

## Using OrbitDeck as the rehearsal layer for a student CubeSat

Read these before you quote OrbitDeck to anyone.

- **It never replaces flatsat or MCS testing.** All 32 channel extractors read the simulator's own `SatelliteState`; no external telemetry ingest exists. CCSDS support is a synthetic frame generator and inspector — 28-octet TM space packets with CRC-16-CCITT — not a parser: no transfer frames, no ingest, no telecommand encoding (src/web/src/components/ccsds/ccsdsFrameRules.ts).
- **The fault vocabulary is seven.** A gyro bias, payload latch-up or deployment switch cannot be injected without editing the physics engine. Ten of the 23 fault parameters are live; the rest are accepted and inert. Plan FMECA coverage around that.
- **No per-spacecraft channel set ships in the box — you declare one as a profile.** The bundled default is one registry, and your spacecraft's missing fields read NO DATA. Since G1 you write a spacecraft profile (YAML under `public/profiles/`, selected with `?profile=<name>`) that re-labels, re-ranges and re-limits the 32 shipped signals and adds unlimited dark channels without a rebuild; a genuinely new telemetered signal is still a vendor build. `public/profiles/example-cubesat.yaml` is a worked example (docs/g1-spacecraft-profile-spec.md).
- **Numbers are not flight dynamics.** The JS engine is the primary runtime; the C++ twin in src/models/twin is reference-only, and JS-to-C++ parity is not established — gate G6 is red by design, differing in three fields per step (rw_current[1], rw_speed[1], battery_soc_pct) even though fault physics is bit-identical.
- **Records are durable only where a gateway is reachable.** A completed rehearsal now writes its AAR to the server store (`POST /api/aar`); the debrief panel tells you whether that write landed and, if so, the id a reviewer can look up. On a deployment with no gateway (a static preview, an offline demo) the record is real but not durable, and the panel says "not stored (offline)" rather than implying otherwise — a trial seat in that situation still vanishes on reload. The journal archive is a bounded in-memory store (64 rooms) cleared by a gateway restart. AAR rows persist on the `orbitdeck-data` volume, but the store is globally capped at 10,000 records / 32 MB.
- **The certificate says what it is.** An automated evaluation, not an external accreditation; the senior baseline numbers are planning estimates.

Related sections: `what-orbitdeck-is-not`, `fmeca-to-scenario`, `fault-taxonomy-mapping`, `leop-campaign-rehearsal`, `aar-post-anomaly`, `ccsds-integration`, `connect-your-telemetry`, `integration-with-existing-mcs`, `lab-deployment`, `licensing-costs`.

## Bringing your CCSDS downlink into the packet inspector

**The name "packet inspector" oversells what ships.** What exists is a synthetic frame generator plus an inspector — no CCSDS parser, no transfer frames, no telecommand encoding. **Separately**, the console can replay a recorded **CSV** you provide (see "Loading your own recording" above); that is a data-file import, not downlink decoding, and the two must not be confused.

**No mission's specific downlink is supported.** The APIDs and packet contents are synthetic; nothing about the tool is parameterised by a real mission's ICD.

**A team that needs downlink replay should look elsewhere for that step.** The rehearsal platform can rehearse an operator's response to an anomaly, but it cannot be the system that decodes the telemetry that anomaly produced.

**This is not a standards-compliance claim.** The inspector demonstrates Space Packet structure and CRC-16-CCITT behaviour. It is not certified against any CCSDS standard.

## Connecting your spacecraft telemetry onto the channel catalog

**You can only extract what the engine models.** The registry's extractors read fields produced by `src/web/src/sim/physicsEngine.ts` and the `SatelliteState` type. A channel for a sensor your bus does not have — an accelerometer, a magnetometer you do not model, a payload detector — has no source and stays dark until the engine grows that field.

**A profile re-labels and re-ranges; it does not add a signal.** The `extractor` names are a closed registry of the 32 shipped signals (`docs/g1-spacecraft-profile-spec.md` §2, limit 1). You can rename, re-range, re-limit and add unlimited dark channels without a rebuild — but a genuinely new telemetered signal, a 33rd extractor, is still a vendor build: compile it into `channelCatalog.ts` and the registry. A profile that names an extractor the build does not ship fails to compile with `profile/unknown-extractor` rather than silently reading NO DATA.

**The bundled default catalog still has three deliberately dark definitions.** `default.yaml` carries the 35 bundled definitions and 32 extractors; the three science payload channels exist as definitions so the consoles can show an honest `NO DATA` stub. A team used to a dashboard that fakes a trace will find this strange and should keep it: a fabricated line is worse than an empty one when an operator is diagnosing.

**The default profile is pinned to the catalog.** `public/profiles/default.yaml` is provably equivalent to `channelCatalog.ts` field for field, and the equivalence test fails if either side drifts. Changing an id in the default profile is not a local edit; your own profile is free to use whatever ids it likes, but the shipped default is not.

**A profile is a build artefact, not an upload.** v1 loads the file baked into the image or mounted read-only under `public/profiles/`; there is no per-account profile store or upload route yet (`docs/g1-spacecraft-profile-spec.md` §1, §6).

## Contributing back and getting help

**There is no support contract, no SLA and no paid support tier for the open repository.** An account tier exists for durable identity, an organisation roster and retained records, not for a support line. If you need a supported deployment, that is a commercial conversation; if you need the code to change, the issue tracker is the route.

**Nothing in this guide is a commitment from the maintainers.** It describes the platform as it is at the version you are reading, and the repository moves.

**The seven-fault limit is the single most common thing teams want changed**, and it is a shared-package change with test implications in both web and server. Expect it to take longer than a first contribution suggests. G2's `COMMS_LINK_LOSS` is the worked precedent: one engine arm, one recovery command, one registry entry, both sides of the vocabulary.

**The gates are strict on purpose and some of them will reject a change that looks correct.** The loader's allow-list, the digest gate on the vault snapshot, and the adoption registry/content parity check all exist because the failure mode they prevent — a silently wrong artifact — is worse than the error they produce.

## Counterfactual debrief: what if the operator had done otherwise

**The model is not your spacecraft.** A deterministic model answers "what would the *model* have done", which is a useful proxy and not a flight prediction. Presenting a counterfactual as evidence about the real vehicle would be overreach.

**A branch is only as meaningful as its fidelity.** If the model diverges from your bus in the interval you are branching — for example in the recovery tail — the comparison inherits that divergence.

**The JS engine is the authoritative runtime, and the C++ twin does not agree with it numerically.** If you are branching to compare against a C++-based tool, the two engines differ in exactly three fields per step (`rw_current[1]`, `rw_speed[1]`, `battery_soc_pct`), so a cross-engine comparison is not a controlled experiment. See [digital twin library](digital-twin-library).

**Determinism depends on the branch running in the same engine version.** A checkpoint taken before a code change will not restore identically after it.

**A counterfactual does not replace a procedure review.** It tells you what the model would do; whether the alternative decision was *better* is still a human judgement about risk, not a score.

## Six ready lab exercises from the bundled scenario library

**Only seven faults exist, and some labs reuse a scenario deliberately.** Labs 1 and 5 use the same scenario file with a different pre-injection; that is honest reuse, not padding. If you need eight *distinct* faults you will be authoring.

**The "correct answer" is the scenario's checklist, not ground truth about your spacecraft.** The library scenarios encode a defensible procedure against the modelled bus. A student who does something else and can justify it is not necessarily wrong — a lecturer should grade the reasoning the AAR exposes, not just the score.

**Labs 2 and 4 depend on time limits declared inside the YAML.** If you shorten a lab's wall-clock time by pausing, the AAR's time-limit judgement still reflects the scenario's declared limits, not your pause.

**None of these labs teach telecommand syntax beyond the modelled command set.** The console accepts the commands the engine implements; a real procedure will have commands OrbitDeck does not model.

## Fitting OrbitDeck into a space systems engineering curriculum

**The platform models seven faults, not a curriculum's worth.** The supported vocabulary is exactly `RW2_BEARING_DEGRADATION`, `BATTERY_CELL2_THERMAL_RUNAWAY`, `STAR_TRACKER_LOCK_LOSS`, `PROPULSION_OVERPRESSURE`, `COMMS_LINK_LOSS`, `POWER_RAIL_FAILURE` and `SENSOR_RAIL_DROPOUT`, plus a set of accepted aliases documented in `src/shared/faultNames.ts`. A module that needs a different failure mode — a gyro drift, a software watchdog reset — has to either extend the engine or teach that topic another way.

**The scenario library is small, and the twelve-week plan reuses it deliberately.** Weeks 3, 5 and 7 reuse `ADCS-RW-001` with different constraints rather than pretending ten drills are twelve. A lecturer who wants twelve distinct faults will be authoring.

**Nothing here substitutes for a real operations course's content.** OrbitDeck provides the rehearsal surface; the subsystem lectures, the maths and the standards are yours. The platform assumes the student is being taught the underlying engineering elsewhere.

**Assessment grading depends on seat durability.** If your institution provisions anonymous trial seats, AAR history disappears on reload and a twelve-week gradebook is impossible. Confirm named seats before promising a graded module.

## Embedding the C++ twin library in your own toolchain

**JS↔C++ numerical parity is NOT established.** Any claim that the two engines agree is false today. The disagreement is narrow and documented, and it is still a disagreement.

**The three differing fields are the ones a recovery-tail analysis cares about.** `battery_soc_pct` in particular is a state variable teams often depend on; if your application does, the divergence matters more than the "three fields" summary suggests.

**"Reference-only" is the shipped posture.** The JavaScript engine is the primary runtime; the C++ library exists for embedding, not as a replacement path.

**A committed dev keypair and the ADRs are not the library.** Do not assume the surrounding authentication and deployment work transfers to your embedding.

**No numerical characterisation of the divergence beyond the three named fields is published.** If you need to know how the recovery tail differs, you are measuring it yourself.

## Mapping your FDIR to the supported fault taxonomy

**Seven faults is the whole vocabulary.** A realistic small-satellite FMECA has dozens of failure modes. Most of yours will not map, and the ones that do map through an alias will map with a changed modelling assumption. Plan for that before you promise a rehearsal programme.

**Thirteen of twenty-three fault parameters are accepted but inert.** This is the trap that costs teams the most time: a well-tuned-looking YAML file that behaves exactly like the default because the engine only reads ten keys.

**`inject.target_component` is schema-declared but never read.** It is documentation metadata; setting it changes nothing.

**Aliasing is not modelling.** Mapping `SEU_RADIATION_BIT_FLIP` onto a supported fault gives you a rehearsal of *something*, not of a bit flip. Be explicit with your team about which rehearsal they are actually doing.

**Extending the vocabulary is a code change, not a configuration change.** The fault list is compiled into the shared package and consumed by both the web client and the server's room validation.

**The gap is measurable, and it is measured against real spacecraft.** ESA's Anomaly Dataset is 200 annotated anomaly types from a real mission, tagged on four axes. Against the seven univariate, local, single-component faults this engine models, the published distribution is:

- **153 types (78% of the 196 fully tagged rows) are multivariate subsequences** — several channels drifting together over a span of time, 91 of them plain `Anomaly` and 62 a `Rare Event`.
- **31 types (16%) are univariate subsequences** — one channel, over time.
- **12 types (6%) are point events**, a single sample going wrong.
- **4 carry the category `Communication Gap`** and no shape at all.

`Category` over the full 200 splits 118 Anomaly, 78 Rare Event, 4 Communication Gap; `Locality` is 113 global against 83 local.

The modelling implication is direct: **roughly four fifths (78%) of what actually went wrong on ESA's spacecraft is multivariate and evolving, while each shipped fault drives one component down one dimension.** This is not a guess. `physicsEngine.ts` arms each fault on a single quantity and gives it a matching single-quantity recovery tail: `COMMS_LINK_LOSS` ramps TX power (with BER and data rate riding along), `POWER_RAIL_FAILURE` ramps the bus, `SENSOR_RAIL_DROPOUT` ramps cell-1 temperature. They are *coherent* multivariate — an operator sees several readings move — but they are not *independent* multivariate faults, which is what the ESA distribution is full of. That distinction is the honest shape of the gap, and the 78% is the number to quote when you argue for engine work rather than scenario work.

Reading the anomaly *labels* is a shipped feature (see `ccsds-integration`); reading the *taxonomy* into a view of its own is not yet.

## Federated anomaly detection across partner teams

**This is explicitly NOT formal differential privacy.** The system uses privacy-noised weight deltas, and there is **no differential-privacy budget accounting**. No epsilon is tracked, consumed or guaranteed. Calling this "DP" in a paper, a proposal or a procurement document would be a false claim, and the repository labels it honestly as not-DP for that reason.

**Only the latest receipt per room is retained**, and receipts survive room teardown only through a bounded archive of 64 rooms, in-memory. A gateway restart clears them — capture a receipt at close time.

**The demo global-aggregate path still ships alongside**, and its honesty label remains "demo purposes only". Do not confuse it with the room-scoped federated path.

**FedAvg is not a strong privacy mechanism on its own.** Noised weight deltas raise the cost of inference; they do not make it impossible, and there is no formal bound in this implementation.

**Aggregation is deterministic, which helps reproducibility and does not help privacy.** A bit-reproducible round is easier to verify and easier to reason about; neither property protects a contributor.

**Cross-team rounds are only as useful as the models are similar.** Two teams with different spacecraft learn different things; FedAvg over mismatched models can produce something worse than either local model.

## Turning your FMECA into scenario YAML

**There is no `procedure` key, and this trips people who learned the DSL from prose rather than the schema.** Use `steps`.

**Thirteen of twenty-three fault parameters are inert.** The loader accepts them; the engine ignores them. Only `friction_rate_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, `drop_rate_db_per_sec`, `link_down_to_db`, `rail_drop_rate_v_per_sec`, `bus_voltage_floor_v`, `sensor_temp_drop_c_per_sec` and `sensor_temp_floor_c` change behaviour.

**A pack that fails validation is excluded, not degraded.** The loader records a path-qualified diagnostic and leaves the scenario out of the library. Nothing is silently half-loaded. Server-published packs return HTTP 422 with the full error array, while the in-app editor shows only the first error.

**The flight-test gate proves the pack compiles and the headless twin ran the procedure without a command rejection.** It does not prove a human can execute the procedure in tempo, and it does not prove the procedure is wise. Those are your judgement.

**`telemetry_signatures` is compiled onto the scenario but does not drive alarm thresholds.** It records what an operator should watch; the engine's alarm thresholds are its own. Do not assume the thresholds you write become the ones the console uses.

**A custom `scenario_id` is not automatically usable in a multiplayer room** — room creation validates against a compiled list in `src/shared/faultNames.ts`. Run the room without a bound scenario and select the pack on the console, or add the id in source.

## Authoring your own scenarios as an instructor

**There is no `procedure` key.** The only step container is `steps`; the authoring modal rejects the legacy `fdir_checklist` shape with "Legacy DSL — migrate to steps" (`src/web/src/components/scenarios/ScenarioAuthoringModal.tsx:141-143`).

**Every allow-listed fault parameter is read by the physics engine.** `src/web/src/scenarios/faultRouting.ts` lists 16 keys across the seven faults, and all sixteen are consumed by their engine arms: `friction_coeff_initial`, `friction_rate_per_sec`, `friction_coeff_terminal`, `exothermic_heating_rate_c_per_sec`, `terminal_temperature_c`, `voltage_decay_rate_v_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, `burst_threshold_bar`, `drop_rate_db_per_sec`, `link_down_to_db`, `rail_drop_rate_v_per_sec`, `bus_voltage_floor_v`, `sensor_temp_drop_c_per_sec` and `sensor_temp_floor_c`. (Seven keys that were allow-listed but never read — the RW-2 torque/noise keys, the battery short resistance, and two star-tracker keys — were descoped from the allow-list in December 2026 rather than left as decoration; a pack declaring one is now rejected at load instead of silently ignoring it.) `inject.target_component` is schema-declared and never read.

**Only seven faults exist**, so much of an FMECA will not map directly; see [fault taxonomy mapping](fault-taxonomy-mapping).

**A custom `scenario_id` cannot be selected in a multiplayer room** until it is added to `LIBRARY_SCENARIO_FAULTS` in source (`src/server/src/server.ts:1293`, map at `src/shared/faultNames.ts:50-61`). The room's `scenarioId` is optional, so run without one and choose the pack on the console.

**The in-app editor shows only the first schema error** (`ScenarioAuthoringModal.tsx:145`); the server returns the array.

**Three of the 35 channel definitions have no extractor** (`src/web/src/data/channelCatalog.ts:25-181`) and their surfaces show an honest NO DATA stub, never a fabricated trace; check `isTelemetered` before sending students to a strip chart. "Flight-tested" means the headless replay met the criteria above, not that a human can execute it in tempo (`src/web/src/sim/packFlightTest.ts:31-33`).

## Where rehearsal sits next to your existing mission control system

**There is no integration path to your MCS.** No telemetry ingest, no command relay, no shared database. Everything crossing the boundary is manual: files, exports, and people.

**CSV exports are session telemetry, not flight data.** They are useful for analysis and for a research appendix; they are not a substitute for your own MCS archive and should not be treated as one.

**A rehearsed procedure is not a flight procedure.** The model is not your spacecraft, the seven-fault vocabulary is not your FMEA, and a procedure that works against the model may not work on the vehicle. Change control exists for exactly this reason.

**The counterfactual is a model answer, not a prediction.** Using a branch result to justify a real operational change would be overreach; the right use is to inform a discussion.

**A hash-chained journal captured at close is evidence of the rehearsal, not of the mission.** Keep the two sets of records distinct in any review board submission.

## Deploying OrbitDeck for a lab or a team

**What survives a restart.** The named volume `orbitdeck-data` mounted at `/data` preserves: AARs in `aar.jsonl`, scenario packs under `scenario-packs/`, `federated-global.json`, `credentials.json`, `commercial/accounts.json`, and the shutdown session checkpoint (`docker-compose.yml:89-90, 123-128`; `src/server/src/persistence.ts:302-303, 599-600, 663-664, 729-730`; `src/server/src/commercial/accounts.ts:29`).

**What does not.** Live room sessions are a plain in-memory Map by default (`src/server/src/server.ts:1017`). A graceful SIGTERM writes `session-checkpoint.json` and awaits it before exit, but `docker compose kill` or SIGKILL skips the checkpoint (`src/server/src/server.ts:3931-3958`). Session journals are SHA-256 hash-chained and membership-gated, but live in a bounded in-memory archive capped at 64 rooms — a gateway restart clears them (`src/server/src/server.ts:1099-1100`). Datasets are in no image, and telemetry caches live only in process memory, re-polled every boot (`Dockerfile:28-32`). Trial seats are anonymous (`op-<uuid>`), so a page reload makes a student a different operator with an empty history (`src/server/src/server.ts:2702-2711`; `src/shared/commercial.ts:57-63`). Keep anything you need to grade under a named instructor identity.

**The installation guide's persistence line is stale.** `docs/installation.md:151-155` says "no volumes are mounted, so nothing persists." `docker-compose.yml:89-90` mounts `orbitdeck-data`. The compose file and the code writing to `/data` win; do not plan around the doc line.

**Liveness is not readiness.** `/api/health` always answers 200 `OPERATIONAL` once the listener is up, with no 503 path (`src/server/src/server.ts:1574-1585`). It will not tell you the stream caches are cold.

**One host only, as shipped.** There is no Kubernetes/Helm/Terraform in the repo. Multi-instance mode requires sticky sessions at the load balancer (`src/server/src/server.ts:1272-1277`), and `PG_URL` is write-through only — the read path is Redis and no `CREATE TABLE` for the sessions table ships, so an operator enabling Postgres must provision it (`src/server/src/server.ts:808-866`).

## Rehearsing LEOP with a campaign, not a single drill

**The shipped campaign is one mission's LEOP, not yours.** The phases, timings and fault placement reflect PSLV-C59. Treat it as a structural template, not a template of your operations.

**Ten scenarios is not a full LEOP.** A real early-orbit campaign has many more decision points than ten. The shipped campaign is a representative sequence, not a complete one.

**The seven-fault vocabulary constrains campaign design.** You cannot place a fault the engine does not model. A campaign that wants a gyro problem or a software reset in phase two is out of luck until the engine grows; a comms fade, however, is representable as `COMMS_LINK_LOSS` (recovered by `COMMS_REACQUIRE_SIGNAL`, observable on the TX POWER strip), and a bus-wide power loss as `POWER_RAIL_FAILURE` (recovered by `EPS_RESTORE_BUS_SEGMENT`, observable on `eps-bus-v`).

**The baselines are recorded, not live.** Comparing against them is meaningful only if the scenario files are unchanged. Editing a campaign scenario invalidates the comparison.

**A campaign does not change what the AAR tells you.** Each phase produces its own after-action record; the campaign sequences runs, it does not produce a single consolidated judgement.

## Licensing and cost for a university or a small team

**Plan-level room and trainee ceilings are not enforced in the running product.** `checkRoomLimit` and `checkTraineeLimit` exist in `src/server/src/commercial/entitlements.ts:439` and `:486`, but their only callers are unit tests. Room creation enforces the platform cap `MAX_ROOMS_PER_OPERATOR = 8` (`src/server/src/server.ts:601`, used at `:2588`) and admission enforces `MAX_TRAINEES = 16` (`src/server/src/roomAdmission.ts:51`). A University account therefore gets the same eight live rooms per operator and sixteen trainees per room as a trial seat. What *is* enforced: the named-seat count at provisioning (`PLAN_LIMIT_SEATS`, HTTP 403, `src/server/src/commercial/accounts.ts:693-699`) and two feature gates, `GET /api/commercial/usage` requiring `apiAccess` and `GET /api/commercial/audit` requiring `auditExport` (`src/server/src/routes/commercial.ts:416-421`, `:453-458`).

**The organisation-wide after-action view does not exist yet.** `orgAarVisibilityDays` is defined and rendered but enforced nowhere, and there is no pooled view to enforce it on: `GET /api/aar` returns only records where `record.ownerOperatorId === claims.operatorId` (`src/server/src/server.ts:3247`). Treat "shared room history" as catalogue intent, not shipped behaviour.

**No retention duration is promised.** The after-action store is globally bounded at 10,000 records and a 32 MiB byte budget, oldest dropped first, for every customer alike (`src/server/src/persistence.ts`). A SQLite owner-scoped index (`src/server/src/aarIndex.ts`, added 2026-11-30) keeps each organisation's own records queryable independently of that file cap, so one busy customer cannot push another's records out of the readable window — but the underlying log file still drops oldest-first once the global budget is reached, and no retention duration is committed until a durable store ships.

**Trial history does not persist.** An anonymous mint issues `op-<randomUUID>` per request, so a page reload makes you a different operator with an empty history; only a named seat is durable (`src/shared/commercial.ts:57-63`).

**Enterprise's label does not match its integers.** The catalogue comment and `docs/pricing.md` call the band "₹1–2 cr", but the integer fields the pricing surface actually renders are 1,000,000 to 2,000,000 rupees — ₹10 lakh to ₹20 lakh. Quote the integers.

**There is no route to add a second seat.** `provisionSeat` is called exactly once in the server, from `POST /api/commercial/account`, which creates the first seat (`src/server/src/routes/commercial.ts:339`). No endpoint provisions seats 2 through 25, so a University roster cannot be filled through the shipped API today.


**The training SKU is not purchasable.** `TRAINING_SKU` is ₹5,39,500 / $6,500 per delivery day with `available: false` (`src/shared/commercial.ts:521-539`); it is a services line, not a plan.

**`docs/pricing.md` §8.4 is stale.** It claims no commercial directory or routes exist; the tree contains `src/server/src/commercial/{accounts,billing,entitlements}.ts` and the routes are registered at `src/server/src/server.ts:3707`.

**MIT covers the code, not the datasets.** Dependencies and datasets keep their own licences (`README.md:330-332`); check `docs/open-source-licenses.md` before redistributing a built image.

## Mission Theater: evidence you can hand to a review board

**Journals live in a bounded, in-memory archive and a gateway restart clears them.** Capture a copy at close time if you need it beyond the session. This is the single most important thing to understand about Mission Theater: it is tamper-evident evidence with a retention horizon measured in a server's uptime, not an archive.

**Only the latest receipt per room is retained** for federated rounds, and journals are bounded to 64 rooms in the archive. Old rooms fall out.

**A hash chain proves integrity, not truth.** It proves nobody edited the record after it was written. It does not prove the recorded events were correct, complete or wise.

**Membership-gated access is not the same as sealed evidence.** A seat with room membership can read the journal. If your review board needs independent custody, copy it out and hash it yourself at close time.

**The journal has no signed export of its own.** The RS256-signed bundle and public verification this platform ships cover the **after-action record**, not the room journal (`POST /api/aar/:id/export-signed`, `GET /api/aar/verify-signed`). For the journal you are exporting the JSON and its verification output yourself; capture the AAR's signed bundle alongside it if the board wants both.

## Training anomaly detectors on your own telemetry

**IsolationForest on a small labelled corpus is a weak evaluator.** If you have three labelled anomalies, you cannot measure a false-positive rate meaningfully, and the metadata will say so if you record it honestly.

**The shipped detectors were trained on public research datasets, not on your spacecraft.** Their fine-tuning and evaluation tell you the pipeline works, not that the model is right for your bus.

**Federated rounds are not formal differential privacy.** If you are tempted to pool learning across partner teams, understand first that the room-scoped federated path uses privacy-noised weight deltas with no differential-privacy budget accounting. It is not a DP guarantee and should not be described as one.

**Drift is not handled for you.** A model trained on last year's nominal will silently score this year's nominal as anomalous if the bus changes — new payload, new thermal environment, new operational mode. Retraining is your responsibility.

**The browser is not a training environment.** Training happens offline; the browser serves inference. There is no path to retrain in the console.

## Running a multi-seat classroom session

- **A whole lab shares per-IP budgets.** `/api/auth/*` allows 20 requests per 60 s per IP (src/server/src/rateLimiting.ts:63), and token mints are capped at 120 per 10 minutes per IP (rateLimiting.ts:132-134). Log thirty students behind one NAT in waves.
- **The room window hard-codes the instructor name.** It mints instructors as operator id `ROOM-INSTRUCTOR` (socketService.ts:157), so several instructors using the window share one identity — and therefore the 8-room quota and room ownership. Mint tokens with distinct registered identities (`POST /api/auth/register`, server.ts:2742) if that matters.
- **One instructor cannot supervise two rooms.** Joining a second room detaches the socket from the first (server.ts:3579-3611). Thirty students in five rooms need five instructor or TA seats present at once.
- **Observers look like trainees.** They are admitted into the same non-instructor list and render as TRAINEE in the roster (src/web/src/hooks/useSeatOccupancy.ts:24-28).
- **Student history is not durable.** A trial seat is anonymous and reload-fragile; named seats, rosters and retained records are what an account adds (src/shared/commercial.ts:57-72). The catalogue's University row exists in src/shared/commercial.ts, but plan-level room and trainee ceilings are not enforced in the running code — the effective caps are 8 rooms per operator and 16 per room.
- **Rooms and journals live in memory.** A gateway restart clears live rooms and the bounded 64-room journal archive (server.ts:1099-1101) unless you configure Redis and accept the graceful-shutdown checkpoint (server.ts:4454-4489).
- **Your own authored scenario cannot be selected for a room** until its id is added to `LIBRARY_SCENARIO_FAULTS` (server.ts:1293) — a source change, not a setting. See instructor-authoring.

Related: lab-deployment, course-labs, assessment-grading, student-data-privacy, licensing-costs, accessibility-classroom.

## Configuring orbit and ground stations for your mission

**The propagation is SGP4 from a TLE when you supply one, and a circular approximation otherwise.** A circular approximation is fine for a ground-track picture and wrong for anything that depends on eccentricity. If your orbit is meaningfully elliptical, supply a TLE.

**The ground-station registry is a source file, not a configuration service.** Adding a station is a code change and a rebuild, not an admin screen.

**A pass LUT is a planning aid, not a scheduling tool.** It tells you when a station *could* see the spacecraft; it does not account for your station's other commitments, its hardware, or its operators.

**The shipped constellation registry is demo data.** The fleet view is explicitly labelled as a sample snapshot, and its orbital parameters are illustrative. Do not derive your mission's geometry from it.

**Time systems are the classic source of error and are not configurable.** Check what epoch your TLE uses and how the console's mission clock relates to it before trusting a pass prediction to the minute.

## Security review: what your IT and security team will ask

**The Content-Security-Policy is declared but unverified.** `deploy/nginx.conf:75` (and each `location` block) sets a CSP header built for the WASM and blob-worker requirements, but its `TODO(CSP-VERIFY)` comment records that the policy is config-only: the Docker daemon was down when it was edited, so no `docker build`/`curl -I`/browser-console pass has confirmed it yet. A team that needs a proven CSP must run that verification against their own build.

**There is no third-party security audit and no certification.** The repository shows its security work — fail-closed authentication, header hygiene, allow-listed metrics, body caps — but none of it has been independently reviewed.

**The development keypair exists in the repo.** It is excluded from the Docker build context, but if you build the server outside Docker you must confirm it is not bundled. Treat any committed key as compromised by definition.

**Rate limiting and session storage depend on deployment choices.** The server supports Redis-backed sessions when `REDIS_URL` is set and in-memory sessions otherwise; an in-memory deployment loses sessions on restart, which is a availability property your team should know.

**Guest access is off by default and must stay off in a shared network.** The `ALLOW_GUEST` flag exists; enabling it on a publicly reachable deployment is a decision your security team should make explicitly, not inherit.

**No statement is made here about your regulatory obligations.** This is a description of the code's behaviour, not a compliance claim.

## Student data: what is stored, where, and for how long

**A completed run's AAR is durable where a gateway is reachable — the journals are not.** A rehearsal now writes its after-action record to the server store and the debrief panel shows whether that write landed and, if so, the stored id (`src/web/src/state/twinStore.ts:1220`, `src/web/src/components/aar/AfterActionReviewModal.tsx:232-240`). That store is globally capped at 10,000 records / 32 MiB, oldest dropped first, so a record can still be evicted (`src/server/src/persistence.ts:161`, `:167`). Session journals and room state remain in-memory, and a trial seat's history is not durable at all. The records that survive are the ones written to the `/data` volume or exported by the user.

**There is no built-in retention policy, no data-export endpoint for a student, and no right-to-erasure workflow.** If your institution requires GDPR-style subject access or erasure, you are implementing it at the deployment level, not using a feature.

**In-memory does not mean anonymous.** A named seat's identity is in the record for as long as the record lives. Choosing in-memory storage limits *duration*, not *identifiability*.

**The server does not serve static files, and the store is server-side state.** This matters for a data-protection review because it means the record lives in one service you can point at, not in a distributed set of browser caches — but it also means the store's durability is a deployment decision you own.

**Nothing here has been reviewed by a data-protection authority, and this section is not legal advice.** It is what the code does.

## A 90-day adoption plan for a mission team

- **Not flight control.** Rehearsal only; not a command authority, and it does not fly anyone's spacecraft ([what-orbitdeck-is-not](what-orbitdeck-is-not.md)).
- **Seven faults, narrowly tunable.** Of the 23 allow-listed `inject.parameters` keys, ten are read by the physics engine: `friction_rate_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, the comms arm's `drop_rate_db_per_sec` and `link_down_to_db`, and the power-rail arm's `rail_drop_rate_v_per_sec` and `bus_voltage_floor_v`; the other 13 are inert, and `inject.target_component` is never read (`src/web/src/scenarios/faultRouting.ts`:121-152).
- **No ingest.** CCSDS support is a synthetic frame generator and inspector, not a parser or telecommand encoder.
- **Journals are in-memory.** Hash-chained and membership-gated, but the archive is bounded and a gateway restart clears it (`README.md`:50-59).
- **Determinism is split.** The JS engine is primary; the C++ twin is reference-only, and JS↔C++ parity is not established — gate G6 is red by design, differing in exactly three fields per step (`README.md`:103-114).
- **Plan ceilings are not enforced.** Every account gets the platform caps: 8 live rooms per operator (`src/server/src/server.ts`:1073), 16 trainees per room (`src/server/src/roomAdmission.ts`:51), and an AAR store capped at 10,000 records or 32 MiB (`src/server/src/persistence.ts`:144).
- **"Flight-tested" is narrow.** It means the pack compiled and the headless twin ran the procedure without a command rejection — not that a human can execute it in tempo (`src/web/src/sim/packFlightTest.ts`:31-33).
- **Licence.** MIT; plan pricing describes account features (durable identity, roster, retained records), not software rights ([licensing-costs](licensing-costs.md)).

## Using OrbitDeck as a research instrument

- **There is no JavaScript–C++ numerical parity.** The C++ twin in `src/models/twin` is reference-only; the TS engine is the primary runtime, and gate G6 is red by design (TS `d9fc6b24cd4adac0` vs C++ `8834ee2acbb4375e`) (`README.md:103-114`). Exactly three fields differ per step — `rw_current[1]`, `rw_speed[1]`, `battery_soc_pct` — while fault physics is bit-identical (`rw_friction[1]` differs zero times). The C++ library is deterministic on two toolchains: GCC and MSVC both produce `8834ee2acbb4375e` (`docs/twin-srd-audit-2026-10-17.md:16-18`), but the re-baseline that would close G6 (TWIN-03) is verified and uncommitted (`:47`). Cite two-toolchain self-determinism; do not claim cross-engine agreement. See [digital twin library](digital-twin-library).

- **Journals do not survive a restart.** They are hash-chained and membership-gated, but held in a bounded in-memory archive: 10,000 events per room (`src/server/src/server.ts:386`), 7,200 mirror samples (2 h at 1 Hz, `:3105`), and 64 retired rooms (`:1099`). A gateway restart clears them.

- **AAR records are durable only against a gateway, and only an unsigned PDF is client-rendered.** A completed run now writes its AAR to the server store, and the debrief panel shows the stored id or "Not stored (offline)" (`src/web/src/state/twinStore.ts:1220`, `src/web/src/components/aar/AfterActionReviewModal.tsx:232-240`); an owner can export an RS256-signed bundle and a third party verifies it at the public `GET /api/aar/verify-signed` (`src/server/src/server.ts:2911-2968`). What remains true and must be stated in a citation bundle: the signature proves integrity and issuance, not that the underlying claims are true (`:2979`); a deployment without an RSA key pair returns `501 NO_RS256_KEYS` rather than a verifiable bundle; and the store is globally capped at 10,000 records / 32 MiB, oldest dropped first (`src/server/src/persistence.ts:161`, `:167`). Certificates state on their face that they are not an external accreditation (`src/web/src/components/aar/QualificationCertificateModal.tsx:445`), and the senior baseline is a self-reported planning estimate (`basis: planning_estimate`), not a measured standard. See [assessment and grading](assessment-grading).

- **Only 10 of the 23 allow-listed inject parameters are read by the physics engine** — `friction_rate_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, `drop_rate_db_per_sec`, `link_down_to_db`, `rail_drop_rate_v_per_sec`, `bus_voltage_floor_v`, `sensor_temp_drop_c_per_sec`, `sensor_temp_floor_c` (`src/web/src/scenarios/faultRouting.ts`:121-166; reads at `src/web/src/sim/physicsEngine.ts`:1265,1363,1383-1384,1411-1412,1450-1451,1488-1489). The other 13 are accepted and inert, and `inject.target_component` is never read. A parameter sweep over, say, `internal_short_resistance_ohm` measures nothing.

- **The physics model is self-consistent, not flight-validated.** Gates G1–G7 check nominal behaviour, a hand-derived friction-ramp pin, ground track, self-determinism, facade contracts and two model pins (`src/models/twin/README.md:70-93`). None compares the model against measured flight telemetry, and the shipped ML detectors were trained on NASA Telemanom and ESA OPS-SAT corpora with hardcoded paths, not your data (`src/models/ml/train_on_real_data.py:75-91`; see [ML on your telemetry](ml-on-your-telemetry)).

- **CCSDS is a synthetic frame generator, not ingest.** It builds 28-octet SPP frames with a real CRC-16-CCITT check (`src/web/src/components/ccsds/ccsdsFrameRules.ts`); there is no parser and no telemetry ingest (see [CCSDS integration](ccsds-integration)).

## What OrbitDeck is not

**CCSDS support is a generator, not an ingest path.** The web client builds synthetic 28-octet Space Packet frames and verifies their CRC-16-CCITT, but there is no parser, no transfer-frame layer, **no ingest of your own downlink** and no telecommand encoding; the only directly reusable artifacts are `crc16Ccitt` and `nextSequenceCount` in `src/web/src/components/ccsds/ccsdsFrameRules.ts:16`, `:31-36`. (Real *published* telemetry is a separate shipped feature — ESA OPS-SAT and NASA Telemanom under Tools → Real ingest feeds — but that is demonstration data, not your spacecraft's.) See [CCSDS integration](ccsds-integration) before planning around it.

**The two engines do not agree numerically.** The C++ twin in `src/models/twin` is reference-only, and the JS-to-C++ parity gate is red by design: TypeScript hashes `d9fc6b24cd4adac0` against C++ `8834ee2acbb4375e`, differing in exactly three fields per step while the fault physics is bit-identical (`README.md:103-114`). Embed the C++ library for its two-toolchain self-determinism; do not promise parity with the browser.

**Trial seats are not durable identity.** An anonymous token mints `op-<uuid>` per request, so a page reload makes you a different operator with an empty history (`src/shared/commercial.ts:57-63`). Do not build assessment records on trial seats.

**Journals are in-memory and bounded.** Session journals are hash-chained and membership-gated, but the journal store caps a room at 10,000 events (`src/server/src/server.ts:383-392`) and a gateway restart clears them. Export anything you need to keep.

**Federated rounds are not formal differential privacy.** Weight deltas are privacy-noised, but there is no DP budget accounting (`README.md:87-89`). Do not describe a round as differentially private in a paper.

**Exclusion is explicit, not silent.** A pack that fails validation is dropped from the library with a path-qualified diagnostic, bounded at 200 entries (`src/web/src/scenarios/loader.ts:51`, `:436-456`), and a server-published pack returns HTTP 422 with the full error array (`src/server/src/server.ts:3354`). That is a strength — but it means a typo in `difficulty` or an unknown `fault_type` costs you the whole pack, not one field.

## Why rehearse on OrbitDeck at all

**OrbitDeck is a rehearsal and training platform, not a mission control system.** It does not connect to your spacecraft, it does not command anything, and no telemetry you see comes from orbit unless you explicitly load a recorded dataset. Every number in the console is produced by a model.

**The model is a generic small-satellite bus, not yours.** It models reaction wheels, a battery, solar arrays, a star tracker, thermal nodes and a propulsion tank with the dynamics in `src/web/src/sim/physicsEngine.ts`. If your spacecraft has a failure mode the engine does not model, you cannot rehearse it here until the engine is extended — see [fault taxonomy mapping](fault-taxonomy-mapping) for exactly which seven faults exist today.

**The scenario library is small on purpose.** Four drills and one campaign is enough to evaluate and to teach with, and it is not a catalogue. Teams should expect to author.

**A trial seat's history is not durable; a completed run against a gateway is.** The anonymous identity a browser gets by default is minted per request, so after-action history does not follow you across a reload — but on a deployment with a reachable gateway each completed run now writes its AAR to the server store, and the debrief panel shows the stored id or "Not stored (offline)" (`src/web/src/state/twinStore.ts:1220`, `src/web/src/components/aar/AfterActionReviewModal.tsx:232-240`). A named account seat is what makes that history accumulate against a stable identity. If you are grading a cohort, read [assessment and grading](assessment-grading) before your first session.

## A classroom with no server at all

**Software rasterisation is slower, not equal.** The 3D viewer degrades gracefully on a machine without a usable GPU, but frame rate suffers and the visual coupling between the model and the telemetry is weaker. Prefer the `?view=mcc` path for those machines rather than pretending the twin is fine.

**There is no authentication, so there is no access control.** Anyone who can reach the served files gets the console. This is fine on an isolated lab machine and not fine on a network.

**The browser build has no memory limit you control.** A long session's telemetry ring buffer lives in browser memory. Very long runs on a low-RAM machine may be slow or unstable; restart the browser between long exercises.

**This path is for teaching, not for evidence.** If your team needs an audit trail a review board would accept, use the server deployment — the hash-chained journal and durable records need a gateway.
