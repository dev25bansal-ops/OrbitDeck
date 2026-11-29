# What OrbitDeck is not

## Why this matters to you

You are about to put OrbitDeck in front of students, a review board or a thesis committee. The failure mode is a slide that says "mission control" and gets corrected in public. OrbitDeck is a browser-based satellite FDIR rehearsal and training platform (`README.md:3-7`). It is not a flight mission control system, not a command authority, and it does not fly anyone's spacecraft. This page states each boundary plainly, says what to use instead, and points at the code that proves it.

## What you need

- Nothing running to read this page. Every boundary below is checkable in the repository.
- A lab checkout if you want to follow the worked example; see [lab deployment](lab-deployment).
- Your own procedures, bus documentation and test plan, because the point of this page is what OrbitDeck does not replace.

## Step by step: place OrbitDeck correctly in your programme

1. **It is not a flight mission control system.** It is a rehearsal console wrapped around a simulated twin: the physics is a JavaScript engine in the browser (`src/web/src/sim/physicsEngine.ts`), and the shipped stack is nginx serving the single-page app and reverse-proxying `/api/` and `/socket.io/` to a Node gateway (`deploy/nginx.conf:165-166`, `:216-217`). Nothing in that path talks to a spacecraft. Use instead: your real MCS, or an MCS testbed pointed at a flatsat, for anything that touches the actual mission.

2. **It is not a command authority.** A telecommand in a room is checked server-side by a deny-by-default gate (`authorizeCommandAction`, `src/server/src/server.ts:1370`) against a training vocabulary of ten `FLIGHT_COMMANDS` plus three `ENGINE_ONLY_COMMANDS` (`src/shared/commandVocabulary.ts:38-81`), then executed inside the simulated twin. The command is real to the exercise and to the after-action review; it means nothing to hardware. Use instead: your documented command-authority chain and your operator's approved commanding system, signed off by whoever is accountable for the vehicle.

3. **It is not a high-fidelity simulator of your specific bus.** The spacecraft registry holds five hardcoded models — Pixxel Firefly-01/02, GalaxEye Drishti-01, Dhruva P-30 and ISRO IMS-1 (`src/web/src/sim/spacecraftModels.ts:25-97`). The channel catalog is one global registry of 35 definitions and 32 extractors (`src/web/src/data/channelCatalog.ts:25-74`, `:183-186`); since G1 you overlay your own channel set as a YAML profile under `public/profiles/` (`?profile=<name>`), but that profile can only re-label, re-range and re-limit the shipped signals and add dark declarations — a new telemetered signal is still a vendor build (`docs/g1-spacecraft-profile-spec.md`). Seven faults are modelled (`src/shared/faultNames.ts:26-33`), and of the 23 allow-listed `inject.parameters` keys only ten are actually read by the engine — `friction_rate_per_sec`, `tracked_stars_drop_to`, `pressure_ramp_rate_bar_per_sec`, `terminal_pressure_bar`, `drop_rate_db_per_sec`, `link_down_to_db`, `rail_drop_rate_v_per_sec`, `bus_voltage_floor_v` (`src/web/src/scenarios/faultRouting.ts`:121-152). `inject.target_component` is schema-declared but never read (`src/web/src/scenarios/scenario.schema.json:35`). Use instead: your own bus simulator or vendor tool for performance, thermal, power and link-budget analysis, and see [fault taxonomy mapping](fault-taxonomy-mapping) before promising that an FMECA line will map onto a drill.

4. **It is not a substitute for flatsat testing.** There is no hardware interface in the source: a search of `src/` for `navigator.serial`, WebUSB, `serialport` or SocketCAN returns no matches, and all 32 channel extractors read the simulator's `SatelliteState` object (`src/web/src/data/channelCatalog.ts`; `src/web/src/types/satellite.ts`). Use instead: a flatsat with your real OBC, harness and ground modem for anything electrical, timing-critical or interface-related.

5. **It is not certified.** The qualification certificate is a client-rendered PDF titled "Certificate of FDIR Operational Competency" that states on its face it is "Automated evaluation of the recorded training run — not an external accreditation" (`src/web/src/components/aar/QualificationCertificateModal.tsx:344`). Its certificate number is derived from the last six digits of `Date.now()` (`:196-201`), and its SHA-256 hash is computed client-side (`src/web/src/components/aar/certificateHash.ts:25-34`); server-side verification only works for a record that was actually POSTed and stored. Use instead: your university's assessment board for grades, and an accredited certification body for any qualification you intend to put on a CV or a contract.

6. **It is not a source of flight procedures.** A scenario pack is a training YAML, and the publish-time "flight test" proves only that the pack compiled, that the headless twin ran its command snippets without rejection, that the fault crossed an alarm threshold, and that the steps fit their time limits (`src/web/src/sim/packFlightTest.ts:170`, `:331`). The README says outright that this is not evidence a human operator can execute the procedure in tempo (`README.md:100-102`). Use instead: your controlled flight-procedure or SOP document system, with your own review and sign-off. Rehearse from OrbitDeck; certify in your document tree.

## Honest limits

**CCSDS support is a generator, not an ingest path.** The web client builds synthetic 28-octet Space Packet frames and verifies their CRC-16-CCITT, but there is no parser, no transfer-frame layer, **no ingest of your own downlink** and no telecommand encoding; the only directly reusable artifacts are `crc16Ccitt` and `nextSequenceCount` in `src/web/src/components/ccsds/ccsdsFrameRules.ts:16`, `:31-36`. (Real *published* telemetry is a separate shipped feature — ESA OPS-SAT and NASA Telemanom under Tools → Real ingest feeds — but that is demonstration data, not your spacecraft's.) See [CCSDS integration](ccsds-integration) before planning around it.

**The two engines do not agree numerically.** The C++ twin in `src/models/twin` is reference-only, and the JS-to-C++ parity gate is red by design: TypeScript hashes `369edbd5274d6fe2` against C++ `8834ee2acbb4375e`, differing in exactly three fields per step while the fault physics is bit-identical (`README.md:103-114`). Embed the C++ library for its two-toolchain self-determinism; do not promise parity with the browser.

**Trial seats are not durable identity.** An anonymous token mints `op-<uuid>` per request, so a page reload makes you a different operator with an empty history (`src/shared/commercial.ts:57-63`). Do not build assessment records on trial seats.

**Journals are in-memory and bounded.** Session journals are hash-chained and membership-gated, but the journal store caps a room at 10,000 events (`src/server/src/server.ts:383-392`) and a gateway restart clears them. Export anything you need to keep.

**Federated rounds are not formal differential privacy.** Weight deltas are privacy-noised, but there is no DP budget accounting (`README.md:87-89`). Do not describe a round as differentially private in a paper.

**Exclusion is explicit, not silent.** A pack that fails validation is dropped from the library with a path-qualified diagnostic, bounded at 200 entries (`src/web/src/scenarios/loader.ts:51`, `:436-456`), and a server-published pack returns HTTP 422 with the full error array (`src/server/src/server.ts:3354`). That is a strength — but it means a typo in `difficulty` or an unknown `fault_type` costs you the whole pack, not one field.

## Worked example: read a bundled pack for what it is

Open `src/web/src/scenarios/library/04_PROP-VALVE-004.yaml`. Its inject block declares `fault_type: thermal_overpressure_ramp` — an alias that resolves to `PROPULSION_OVERPRESSURE` (`src/shared/faultNames.ts:73`). Its `target_component: "propulsion.tankPressureBar"` is never read by any consumer (`src/web/src/scenarios/scenario.schema.json:35`). Of its two parameters, `pressure_ramp_rate_bar_per_sec` and `terminal_pressure_bar` happen to be two of the four keys the engine actually reads (`src/web/src/sim/physicsEngine.ts:1498-1499`); most keys you could write would be accepted and inert. Its recovery step carries `command_snippet: "PROPULSION_PURGE_VALVE"`, which executes in the simulated twin (`src/web/src/sim/physicsEngine.ts:1094`).

This file is excellent teaching material and an unacceptable flight procedure. If you want it in a procedure binder, rewrite it in your own controlled template and route it through your own review; the platform's own evidence chain is described in [why adopt](why-adopt), and the boundary to a real MCS is covered in [integration with an existing MCS](integration-with-existing-mcs).