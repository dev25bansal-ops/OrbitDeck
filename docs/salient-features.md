# OrbitDeck — Salient Features

Each feature below is implemented in this repository; the pointer tells you
where to find it. Suggested screenshots are listed (as placeholders) at the end
and are to be captured per the submission guideline.

## 1. Browser 3D satellite twin with fault-driven material states

An interactive React Three Fiber / three.js satellite model reacts to the
simulation: injected faults change subsystem materials and highlights (for
example a degrading reaction wheel drives the ADCS state), with orbital context
and camera controls around the bus. A GPU capability probe detects software
rasterisers and drops image-based lighting and normal maps gracefully instead
of losing the WebGL context.
Where: `src/web/src/components/3d/Satellite3DViewerR3F.tsx`, `gpuCapabilities.ts`, `ViewerContext.tsx`.

## 2. FDIR checklist with auto-verification and rejected-command tracking

The trainee works a detect → isolate → recover checklist per scenario. Steps
auto-verify against the simulation (the expected alarm/telemetry condition is
checked, not self-declared), and every rejected uplink (rulebook-violating or
invalid commands) is counted and carried into the after-action review as real
per-step timing data.
Where: `src/web/src/components/fdir/FDIRChecklistPanel.tsx`, FOD rulebook under `src/web/src/components/fod/`.

## 3. Scenario authoring studio compiling to runtime faults

Instructors author scenarios as YAML (id, subsystem, difficulty, fault inject
block, telemetry effects, FDIR steps) inside the app. The inject block is
compiled to the runtime fault engine via a fault-routing module, so an authored
scenario drives the same fault pipeline as the built-in library.
Where: `src/web/src/components/scenarios/ScenarioAuthoringModal.tsx`, `src/web/src/scenarios/faultRouting.ts`, canonical YAML library in `src/web/src/scenarios/library/`.

## 4. PSLV-C59 Proba-3 campaign with real AAR metrics

A 10-scenario campaign rehearses the PSLV-C59 / Proba-3 dual-satellite LEOP on a
compressed 12-hour timeline (real-time mode behind a flag), chaining ADCS, EPS
and propulsion drills with increasing pressure. After-action reviews use the
operator's actual elapsed time, per-step timings and rejected-command counts,
compared against the baseline recorded in the campaign file (expert 95 s vs
average operator 165 s — a planning estimate self-reported in the YAML; no
measurement artifact in the repo backs the 95 s / 165 s figures).
Where: `src/web/src/components/campaign/CampaignRunner.tsx`, `src/web/src/scenarios/campaignOrchestrator.ts`, `src/campaigns/pslv-c59.yaml`.

## 5. ML anomaly monitor with trained-model evidence and human-gated commands

Four IsolationForest detectors (ADCS, POWER_EPS, THERMAL, SENSOR_SOLAR), trained
on NASA Telemanom channels + ESA OPSSAT-AD segments and exported to ONNX, score
the live telemetry in-browser via onnxruntime-web. The metadata embedded with
the models records the labeled-test evaluation (for example SENSOR_SOLAR
detected 29 of 30 labeled events on the Telemanom test split). The SARASWATI
assistant surfaces anomaly explanations and suggests telecommands, but a
suggested command executes only when the human operator presses the uplink
button — the interlock is the operator.
Where: `src/web/src/components/ml/`, `src/web/src/services/saraswatiToolUseService.ts`, `src/web/src/components/ai/AICoPilotModal.tsx`, `src/web/src/data/mlTrainedModelsMetadata.json`.

## 6. CCSDS packet inspector with real CRC-16 verification

The inspector frames packets per the CCSDS Space Packet Protocol and computes
CRC-16-CCITT (polynomial 0x1021) over frame bytes, flagging pass/fail per frame;
corrupted frames are injected at a small rate so trainees see genuine CRC
failures and learn to distrust unverified frames.
Where: `src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx`.

## 7. Space-weather HUD from NOAA SWPC feeds

A HUD shows Kp index, GOES X-ray flux (A/B/C/M/X classification), solar wind and
F10.7, polled and cached server-side from the public NOAA SWPC endpoints with
per-feed freshness and error reporting; the South Atlantic Anomaly and storm
conditions factor into scenario context.
Where: `src/web/src/components/spaceweather/SpaceWeatherHUDModal.tsx`, `src/server/src/streams/liveStreams.ts`, `src/server/src/streams/spaceWeatherParser.ts`.

## 8. Multi-user instructor/trainee rooms with RBAC

Socket.IO rooms separate instructor, trainee and observer roles. Fault injection
and privileged telecommands are instructor-only; trainees are limited to an
allowlisted command set; rooms must be created by an authenticated instructor
via a dedicated endpoint with per-operator room quotas. JWT auth (RS256 with
HS256 fallback) is enforced on every socket handshake.
Where: `src/server/src/server.ts` (rooms, role checks, `/api/auth/token`, `/api/rooms`), `src/web/src/components/instructor/InstructorControlPanel.tsx`.

## 9. After-action review with SHA-256 certificate and PDF export

Each completed run produces an AAR with the real recorded metrics, and a
qualification certificate whose SHA-256 digest is computed from the run record
via the Web Crypto API — rendered as "unavailable" until the digest resolves,
never a fabricated value — and exported as a text-based PDF client-side via
jsPDF. AAR retention is bounded: the store holds at most 10,000 records /
32 MiB, oldest dropped first, so older records are not kept indefinitely.
Where: `src/web/src/components/aar/AfterActionReviewModal.tsx`, `QualificationCertificateModal.tsx`.

## 10. C++ digital twin with verification harness

A compiled twin (`extern "C"` POD-state API: init/reset/step/fault
injection/telecommand) integrates orbit kinematics, a friction→current/temperature
wheel-fault mapping and EPS state at a fixed 100 Hz step, with FNV-1a-hash
determinism between identical C++ runs. A harness (registered with CTest)
gates nominal currents, the documented fault ramp, ground-track bounds and
facade contracts, exiting non-zero on any violation. Its two determinism
gates are not the same claim: one hashes two identical C++ runs
(self-consistency of the compiled engine), the other compares that run
against a golden vector captured from the TypeScript engine and is currently
RED. The engines differ in step cadence, noise model and live-feed coupling,
so JS↔C++ numerical parity is NOT established. See `docs/technical-stack.md`
and the PARITY note in `verify_twin.cpp`. The header
documents model fidelity honestly, including what is not yet implemented (J2,
RK4, full wheel dynamics).
Where: `src/models/twin/orbitdeck_twin_model.{h,cpp}`, `verify_twin.cpp`, `CMakeLists.txt`.

## 11. Live telemetry streaming from public datasets

Server endpoints stream paginated telemetry from the downloaded public datasets
(OPSSAT-AD segments, Telemanom channels) with mtime-based cache invalidation,
so monitors plot real spacecraft data rather than synthetic waves. Where
datasets are not installed the endpoints return a documented 503 instead of
failing.
Where: `src/server/src/server.ts` (telemetry data endpoints, `DATASETS_DIR`), `src/web/src/services/liveTelemetryService.ts`, `src/web/src/components/live/RealDataStreamingModal.tsx`.

## 12. WebXR AR inspection and hands-free commands (capability-gated)

A WebXR manager supports immersive-AR sessions with hit-testing to overlay
thermal states on the physical model, plus Web Speech command recognition, and
reports support state explicitly so unsupported browsers get a clean
degradation rather than a broken button. VR/AR is capability-gated behind the
same probing discipline as the rest of the 3D stack.
Where: `src/web/src/utils/webxrManager.ts`, wired in `src/web/src/components/3d/Satellite3DViewerR3F.tsx`.

---

## Screenshots to be captured per submission guideline — suggested shots

1. **MCC console with 3D twin** — full workspace: console panels, telemetry
   strips, annunciator and the satellite twin viewport mid-scenario.
2. **Fault injection moment** — instructor panel injecting RW-2 bearing
   degradation while the twin highlights the ADCS subsystem and the wheel-current
   strip reacts.
3. **FDIR checklist in progress** — auto-verified steps ticked, a rejected
   uplink counter visible, time budget bar running.
4. **PSLV-C59 campaign view** — scenario chain with progress log and an AAR
   entry showing operator time vs the 95 s expert baseline.
5. **ML anomaly monitor** — anomaly score chart crossing threshold with the
   trained-model card showing the recorded evaluation metrics.
6. **CCSDS inspector** — decoded frame fields with CRC pass rows and at least
   one flagged CRC-failure frame.
7. **Space-weather HUD** — Kp/X-ray/solar-wind/F10.7 tiles with freshness
   indicators, next to the ground track / pass planner.
8. **Qualification certificate + AAR** — certificate with the SHA-256 digest
   rendered and the PDF export, over the AAR replay scrubber.
