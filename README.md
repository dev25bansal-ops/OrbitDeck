# OrbitDeck

OrbitDeck lets CubeSat and small-satellite teams practise recovering from
faults before launch. It runs a simulated failure in a browser, you work the
recovery procedure, and you review how you did against the scenario's
criteria. Nothing is commanded on a real spacecraft.

**Who it is for**

- University CubeSat labs preparing for a design review or integration milestone.
- Small-satellite startups rehearsing a fault-response procedure before flight.
- Mission integrators and institutions — a later audience, not a current pipeline.

**What you do in it**

1. Pick a modeled fault and a scenario.
2. Work the recovery procedure at the mission-control console.
3. Review the scored debrief, and decide what to change next time.

**What makes it different:** one physics model sits behind the web console,
the server, the C++ twin and the Unity viewer, so the same rehearsal runs
everywhere. The C++ twin is a reference re-implementation, and full parity
with the web engine is not claimed (see "What is in the box" below).

**What it is not:** not flight software, not a mission-control system, and
not a substitute for testing real hardware. It is for training and rehearsal
before launch.

**Start here:** read the two-minute explainer in
[docs/builder-one-pager.md](docs/builder-one-pager.md). To run it, follow the
[Quickstart](#quickstart-development) below and choose **Run a sample drill**.
To scope a pilot, open `/#pilot` and choose **Check fault coverage** — see the
[launch brief](docs/startup-launch.md) and [demo runbook](docs/startup-demo.md).

Instructor-led rooms need the gateway. A local debrief is not a stored record;
stored runs can be signed where RSA keys are configured. Signing verifies the
record's hash and issuance, not flight readiness.

## The problem

Small-satellite operators must staff mission control around the clock, but there is
no cheap, safe way to rehearse failure response: flying hardware cannot be faulted on
demand, and classical flight-controller training is a long classroom process. Human
error accounted for 38% of the 1,580 Incident Surprise Anomaly (ISA) reports
across JPL's Voyager and Magellan missions, 1977–1991 (Bruno et al. 1993,
NTRS 19940007062).

The failures are quantifiable and they are integration failures. In the first 100
CubeSats (1999–2012), **two-thirds of mission failures were failures in functional
integration** — a configuration or interface failure between communications hardware
(27%), the power subsystem (14%) and the flight processor (6%); a third of failed
missions were never contacted after launch (Swartwout 2013, *Journal of Small
Satellites* 2(2), [PDF](https://jossonline.com/storage/2021/08/0202-Swartwout-The-First-One-Hundred-Cubesats.pdf)).
Those are the exact faults OrbitDeck ships packs for — comms dropout, power-rail
brownout, sensor-rail loss — and university-led missions are where the gap is widest
(40% mission-failure rate vs under 20% industry-led, Swartwout & Jayne 2016).

The *practice* of rehearsing fault response before launch is institutional for large
missions: NASA's Fault Management Handbook (NASA-HDBK-1002) mandates exercising fault
management through "realistic scenarios performed at the highest level of
integration," and the NASA State-of-the-Art report describes pre-launch rehearsals
"with all personnel at their stations" using "simulated telemetry with inserted
anomalies." What the public record does not show is a *product*: NASA's CubeSat 101
contains no FDIR rehearsal content at all, and peer review records CubeSats with "poor
or no FDIR functions" (Stesina & Corpino 2020). OrbitDeck is that product: scenario
drills run in a browser, faults are injected safely in software, and every run is
measured, reviewed, and accountably recorded.

## Where OrbitDeck sits

OrbitDeck is **not** a flight-software simulator and does not claim to out-simulate
one. NASA's [NOS3](https://nos3.readthedocs.io/en/latest/) runs real cFS/F´ flight
software against hardware-bus simulators and ships COSMOS/YAMCS ground software out
of the box — it simulates more of the vehicle. But NOS3's docs contain no instructor
role, no gated procedure execution for a trainee, and no scored after-action record
(its operator SOP section is "TBD"). The category difference is the product: NOS3 is a
developer/V&V tool; OrbitDeck is the training-and-accountability layer on top of the
same class of rehearsal.

Honest limits, stated up front (the full register is in-app at `?view=adopt`):

- **Seven modelled faults, not your FMECA.** Coverage is real but partial, and the
  first pilot deliverable is the honest list of which of *your* lines are unmapped.
- **CSV playback, not live downlink.** You can replay mapped telemetry from a
  CSV recording. The CCSDS inspector uses synthetic packets; it does not decode
  a spacecraft downlink.
- **The AAR store is durable but evictable** (10,000 records / 32 MiB, oldest first) —
  export what a review board must keep. Journals are in-memory: a gateway restart
  clears them.
- **The certificate proves integrity and issuance, not that the underlying claims are
  true.** The senior baseline is a self-reported planning estimate, not a measured
  standard.
- **The physics model is self-consistent, not flight-validated.** No gate compares it
  against measured flight telemetry.


## What is in the box (verified)

- Browser 3D satellite twin — React 19 + React Three Fiber + three.js, with
  fault-driven subsystem material states and a GPU capability probe that degrades
  gracefully on software rasterisers.
- Bundled fault scenarios in a YAML DSL (`src/web/src/scenarios/library/`) plus
  the PSLV-C59 Proba-3 LEOP campaign (`src/campaigns/pslv-c59.yaml`). Its expert
  and average-operator comparison times are planning estimates, not measurements.
- IsolationForest anomaly detectors (100 trees) trained on NASA Telemanom channels
  and ESA OPSSAT-AD segments, exported to ONNX and served in-browser via
  onnxruntime-web; evaluation against the labeled test split is recorded in the
  model metadata (`src/web/src/data/mlTrainedModelsMetadata.json`).
- CCSDS Space Packet framing with CRC-16-CCITT verification in a packet inspector.
- Multi-user instructor/trainee Socket.IO rooms with JWT auth (RS256 with HS256
  fallback) and role-based command gating. ENH-07: the client room console
  (Room button) wires this into the product — instructor/observer seats mint
  rooms and inject/uplink through the RBAC-gated server events; any member
  seat can HOST PHYSICS (its browser runs the authoritative twin and streams
  10 Hz mirrors to the room) while other seats FOLLOW the mirrored stream.
  Contract single-sourced in `src/shared/roomEvents.ts`.
- ADV-01 deterministic counterfactual branching (Mission Debrief): fork a
  "what-if" from any replay frame, edit the branch timeline (faults/clears/
  telecommands from the shared vocabulary), and run it against a re-simulated
  baseline with the deterministic physics (checkpoint/restore verified
  against the determinism suite; runs in a one-off physics worker so the
  console stays interactive). The branch timeline includes the mission's real
  journaled events, so an empty edit means "do nothing different" and verdicts
  compare what the operator changed — nothing else.
- ADV-02 Mission Theater: the gateway journals room mutations (inject /
  clear / uplink / host command / seat and host-seat changes) plus a 1 Hz
  sample of the host mirror stream into a SHA-256 hash-chained session
  journal sealed in true append order — any insertion, drop, or alteration is
  detectable via `verifyJournalChain` (WebCrypto with a pure-JS SHA-256
  fallback for non-secure contexts). `GET /api/rooms/:id/journal` serves the
  evidence bundle to the mission's seats (membership-gated; journals survive
  room teardown in a bounded in-memory archive — a gateway restart clears
  them, in-memory v1); the Theater modal scrubs the recorded timeline with
  event markers.
- ADV-03 voice I/O co-pilot: spoken alarm callouts (opt-in toggle;
  `speechSynthesis` announces each new unacknowledged alarm once, with the
  severity prefix spoken naturally) and push-to-talk telecommand uplink
  (hold the mic button or Shift+V). Recognition is constrained to the closed
  flight-command grammar — free dictation is discarded, never executed. A
  match is ambiguous only when a runner-up command is phonetically close;
  those ask for a spoken "confirm" (confirmation words are deliberately
  outside the grammar and resolve through the no-match path), and every
  voice uplink executes through the same `executeCommand` path as the
  keyboard (result toasts included). Voice is an input method, never a
  bypass. Speech recognition is Chromium-first and English-only; where
  unavailable the mic button degrades to an accessible disabled state while
  spoken callouts remain available.
- ADV-05 federated anomaly detection: real room-scoped rounds over the
  multiplayer layer. Each seat trains on its own telemetry ring (L2-clipped,
  privacy-noised weight deltas — never raw telemetry) and contributes to the
  room's open round; the instructor/host closes the round and the gateway
  aggregates with deterministic FedAvg (sorted-operatorId order — rounds
  are bit-reproducible, asserted by tests; per-seat influence is capped at
  median×4 sample weight) and signs the result into a round receipt (RS256
  when the gateway has keypairs installed, HMAC-over-JWT-secret dev fallback
  otherwise). Every seat sees the round accounting (who contributed, when,
  sample counts). Retention is honest: only the latest receipt per room, and
  receipts survive room teardown via a bounded archive (64 rooms, in-memory)
  — capture a receipt at close time if you need it beyond that. The demo
  global-aggregate path (4.3 panel → `POST /api/ml/federated/weightUpdate`)
  still ships alongside; its honesty label remains "demo purposes only".
  The round label is upgraded: authenticated participants, non-private
  updates — still NOT formal differential privacy (no DP budget accounting);
  formal DP is out of scope.
- ADV-06 flight-tested packs: before an instructor publishes a scenario
  pack, the authoring studio flight-tests it — a headless twin simulates the
  declared fault at its declared onset/intensity and replays the procedure's
  command snippets sequentially. A pack whose steps' telecommands are
  rejected by the engine (or whose fault never crosses an alarm threshold at
  the declared intensity, or whose procedure can't fit its time limits) is
  rejected with the exact failing criterion; the publish flow requires a
  passing flight test. Deterministic (fixed epoch, no harness RNG) and
  time-bounded (sim cap + frozen-simulation watchdog — a pathological pack
  cannot hang the modal); run in a one-off worker so the UI stays
  interactive. Honest scope: "flight-tested" means the pack compiled and the
  headless twin ran its procedure without a command rejection — not that a
  human operator can execute it in tempo.
- C++ digital-twin library (`src/models/twin`) with an `extern "C"` API and a
  verification harness run through CMake/CTest (reference-only: the
  JS physics engine is the primary runtime; JS↔C++ numerical parity is
  DESCOPED pending owner reconcile — see `docs/twin-srd-audit-2026-10-17.md`
  G6/ISS-05. The only green build is
  `cmake -S src/models/twin -B build -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`;
  with the default ON the G6 gate is RED by design and the CMake default is
  deliberately not flipped until the reconcile is green. The harness carries
  two separate determinism gates — one proving the compiled engine
  reproduces itself, one comparing it against a golden vector from the
  TypeScript engine, which is currently RED because the two differ in step
  cadence, noise model and live-feed coupling. ARCH-02).
- MCC console mode (2026-09-18 fleet): dark flight-console theme (Tailwind v4
  `@theme` tokens), MET/TET mission clock with T− countdown and HOLD
  (`src/web/src/state/missionClock.ts`), master-alarm 3-light annunciator with
  aural tones (`components/mcc/MasterAlarmPanel`), ISTRAC/DSN ground-station
  registry with a coastline ground-track wall and computed pass LUT
  (`data/groundStations.ts`, `utils/passLut.ts`, `components/mcc/GroundTrackWall`),
  ECG-style telemetry strip charts with caution/redline bands
  (`components/mcc/StripChart`), six console positions
  (FLIGHT/GNC/EPS/TTC/COMMS/SCI — `components/mcc/consolePositions.ts`),
  GO/NO-GO status poll with deterministic simulated rosters + manual FLIGHT
  override (`state/pollSequencer.ts`), PSLV launch/LEOP sequencer with
  auto-hold at HOLD_POINTs (`components/mcc/LaunchSequencer`), A/G voice loop
  with scripted ISRO callouts and 30 s PTT cutoff
  (`components/mcc/VoiceLoop`), and a video-wall big-screen mode
  (`?view=wall`). Deep links: `?view=mcc&console=eps`, `?view=wall`.
  Wave 4 adds an OS-like WINDOW MODE in the MCC workspace (▣ WINDOWS toggle):
  draggable/resizable/snappable (left/right/maximize) floating console windows
  with z-order focus, minimize-to-taskbar, a START panel menu, and per-seat
  layouts persisted to localStorage (`state/windowManager.ts`,
  `components/mcc/WindowManagerShell.tsx`) — plus a NASA-TCC-style telecommand
  console with Tab completion over the shared flight-command vocabulary
  (`components/mcc/CommandConsole.tsx`) and SGP4-driven ground tracks when the
  selected bus carries a TLE (`utils/mccTrack.ts`).
  Waves 5–7 extend the window mode with snap layouts, tiling and keyboard
  window management, virtual desks with cross-desk window moves, seat
  occupancy badges, a mission-timeline Gantt with REV lanes and click-to-seek,
  a telemetry trend recorder, teletype hardcopy with PDF export, and a
  seat-aware TCC console with gateway-routed uplinks.
  Fleet ledger: [`GRAND_FLEET.md`](GRAND_FLEET.md) (active) ·
  [`MCC_FLEET.md`](MCC_FLEET.md) (waves 1–6 archive).
- Tests: web unit suite (vitest), server unit/integration suite (vitest),
  Playwright E2E (chromium — runs as the CI `web-e2e` job). Current pass
  counts, suite sizes, coverage and bundle bytes live in
  [`docs/continuous-build/health.json`](docs/continuous-build/health.json)
  — GENERATED from a real run by `tools/generate_health.cjs`; prose links
  that file, never restates it (Doc Accuracy Register §6, enforced by
  `python tools/validate_issue_catalog.py --facts`). CI workflow
  (`.github/workflows/ci.yml`) runs:
  app + test-project typecheck, oxlint, web/server unit suites, coverage
  thresholds (lines 68 / branches 58), campaign YAML compile parity
  (3-way, normalization-compared) plus JSON byte parity, build with
  vault-doc snapshot copy + digest gate, dist-parity guard checks,
  bundle-budget and preload-set gates, asset budgets, a dataset-absent ML
  parity check, an ONNX deployed-vs-parity digest check, a docker-smoke job
  (builds both image targets and probes `/api/health`), and Playwright E2E.
  There is no Unity EditMode gate in CI: the Unity tests run locally only
  (the `srd-protocol` harness is Node-only).
- Docker Compose deployment (nginx-served web + Node server, optional Redis).

## Commercial

The annual catalogue is per organisation, with named seats as roster limits
rather than per-seat prices. Enterprise is quote-only. See
[`src/shared/commercial.ts`](src/shared/commercial.ts) for current catalogue
values; they are not pilot quotes or evidence of sales. Use the
[launch brief](docs/startup-launch.md) to scope a pilot. For technical support,
open a public issue only with non-sensitive details.

First run (5 steps):

1. **mint-token** — `POST /api/auth/token` (trainee tokens mint anonymously;
   instructor/observer issuance requires `TOKEN_REGISTRATION_SECRET`).
2. **create-room** — mint a room via the instructor room console (Room button).
3. **claim-seat** — join the room as a trainee seat (Socket.IO, JWT handshake).
4. **run-scenario** — the instructor injects faults; work the FDIR checklist.
5. **export-AAR** — file the after-action record (`POST /api/aar`) and export
   the PDF certificate.

## Architecture

Four layers, as defined in the build plan. Items marked *(planned)* are on the
roadmap; everything else is implemented in this repository.

```
┌─────────────────────────────────────────────────────────────────────┐
│ L1  3D WEB FRONTEND (src/web)                                       │
│     React 19 + React Three Fiber + three.js                         │
│     MCC console · satellite twin viewport · alarms                  │
│     FDIR checklist · AAR replay + certificate · CCSDS inspector     │
│     ML anomaly monitor (onnxruntime-web) · space-weather HUD        │
│     Socket.IO client · WebXR manager behind a capability probe      │
├─────────────────────────────────────────────────────────────────────┤
│ L2  SESSION & SCENARIO ORCHESTRATION (src/server)                   │
│     Node.js + Express + Socket.IO rooms (instructor/trainee/        │
│     observer) · JWT auth (RS256, HS256 fallback) · zod validation   │
│     YAML scenario → fault-injection routing · rate limiting         │
│     In-memory sessions, optional Redis (REDIS_URL) / Postgres       │
├─────────────────────────────────────────────────────────────────────┤
│ L3  DIGITAL TWIN ENGINE                                             │
│     JS physics engine (src/web/src/sim/physicsEngine.ts) +          │
│     C++ twin library (src/models/twin, extern "C", 100 Hz Euler,    │
│     verify harness; TS/C++ parity NOT established)                  │
│     MATLAB/Simulink Production Server path: planned (Phase 2)       │
├─────────────────────────────────────────────────────────────────────┤
│ L4  TELEMETRY & CONTEXT                                             │
│     Telemetry endpoints over public datasets (OPSSAT-AD, Telemanom; │
│     503 with a clear error when datasets are not installed)         │
│     Space weather: NOAA SWPC feeds (Kp, GOES X-ray, solar wind,     │
│     F10.7) polled and cached server-side · satellite.js propagation │
│     MQTT/Kafka + InfluxDB ingest: planned                           │
└─────────────────────────────────────────────────────────────────────┘
```

## Quickstart (development)

Prerequisites: Node 20+, npm. Python 3.12+ is only needed to retrain the ML
detectors; Docker is optional.

```bash
# 1. Server (terminal 1)
cd src/server
cp .env.example .env        # then edit JWT_SECRET and TOKEN_REGISTRATION_SECRET
npm install
npm run dev                 # Express + Socket.IO on http://localhost:4000

# 2. Web client (terminal 2)
cd src/web
npm install
npm run dev                 # Vite dev server on http://localhost:5173
```

`JWT_SECRET` signs session tokens (HS256 by default; RS256 is used automatically if
`JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY` are set). `TOKEN_REGISTRATION_SECRET` is required
to mint instructor/observer tokens — without it the server issues trainee tokens only
(fail-closed). See `docs/installation.md` for every variable and how to mint an
instructor token.

## Quickstart (Docker Compose)

```bash
JWT_SECRET=<random-256-bit> TOKEN_REGISTRATION_SECRET=<another-random> \
  docker compose up
# App:   https://localhost:8443   (nginx serves the SPA, proxies /api and /socket.io; self-signed dev cert)
# Health: https://localhost:8443/api/health
# Demo only (plaintext http://localhost:8080 — never on a public network): docker compose --profile demo up
# For the HTTPS listener set ALLOWED_ORIGINS=https://localhost:8443 (compose's default is still http://localhost:8080, the demo origin).
# Optional Redis-backed sessions:
JWT_SECRET=... TOKEN_REGISTRATION_SECRET=... REDIS_URL=redis://redis:6379 \
  docker compose --profile full up
```

Only `TOKEN_REGISTRATION_SECRET` is hard-mandatory — compose fails fast
without it (`${TOKEN_REGISTRATION_SECRET:?}`); `JWT_SECRET` is an optional
pass-through (`${JWT_SECRET:-}`, so RS256-only deployments work) and the
server itself refuses to boot in production when neither `JWT_SECRET` nor an
RS256 keypair is set (fail-closed).

## Repository layout

| Path | Contents |
|---|---|
| `src/web/` | Browser client: Vite + React 19 + R3F, FDIR console, 3D twin, ML monitor, AAR |
| `src/server/` | Session gateway: Express + Socket.IO, auth, rooms, telemetry/space-weather endpoints |
| `src/web/src/scenarios/library/` | Canonical runtime YAML fault scenarios (`01_ADCS-RW-001`, etc.) |
| `src/scenarios/` | Reference/archived scenario templates |
| `src/campaigns/` | PSLV-C59 Proba-3 campaign (YAML canonical + JSON copy) |
| `src/models/ml/` | Python training pipeline (`train_on_real_data.py`), joblib models, ONNX exports |
| `src/models/twin/` | C++ twin library, `extern "C"` header, `verify_twin.cpp` harness, CMakeLists |
| `datasets/` | Downloaded public datasets (OPSSAT-AD, Telemanom, ESA-ADB) — not committed; see `datasets/LICENSE_NOTE.md` |
| `.github/workflows/ci.yml` | CI: typecheck (app + tests), oxlint, both unit suites, coverage 68/58, campaign-parity, builds + vault-doc digest, dist-parity, bundle + per-class asset budgets, preload-set gate, ML parity, ONNX digest check, docker-smoke, Playwright E2E |
| `Dockerfile`, `docker-compose.yml` | Production-shaped two-service deployment (+ optional Redis profile) |
| `OrbitDeckVault/` | Design and research vault (concept note, build plan, claims register, analyses) |
| `docs/` | Submission documentation: stack, licences, installation, salient features |

## Tests and verification

| Suite | Command (from package root) | Expected |
|---|---|---|
| Web unit (vitest) | `cd src/web && npx vitest run` (or `npm run test:json` to refresh the evidence) | counts: `docs/continuous-build/health.json` `web` fields — generated, never restated |
| Server unit/integration (vitest) | `cd src/server && npx vitest run --no-file-parallelism` (or `npm run test:json`) | counts: `health.json` `server` fields |
| Browser E2E (Playwright) | `cd src/web && npx playwright test` | specs/tests: `health.json` `e2e` fields; chromium — the CI `web-e2e` job (1 worker, 1 retry) |
| C++ twin harness | `cmake -S . -B build -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF && cmake --build build && ctest --test-dir build -LE parity` (in `src/models/twin`) | C++ gates pass; the TS↔C++ parity gate (G6) is DESCOPED pending owner reconcile (audit G6/ISS-05) — the OFF build is the only green build; parity is NOT established |

Server tests must run with `--no-file-parallelism` because parallel workers collide
on port 4000. The CI workflow runs both typechecks (app + tests project), oxlint,
both unit suites, coverage thresholds in both jobs (web lines 68 / branches 58 in
`vite.config.ts`; server lines 80 / branches 72 / functions 73 / statements 78 in
`src/server/vitest.config.ts`, run with `--coverage` in the merged single pass;
current measured coverage: `health.json`). Both builds, a campaign-parity
check (authoritative: `tests/unit/campaignYamlParity.test.ts` compiles the
canonical YAML and 3-way-normalization-compares it against both JSON copies,
with a byte-compare between the two JSON files as the backup gate), a
dist-parity grep (the privileged-token fix must be present in the built
output), a bundle-budget gate (budget: 700 KB max on the largest
`dist/assets/index-*.js` chunk; current entry size: `health.json`
`web.artifacts`), per-class asset-budget gates (budgets: GLB ≤ 300 KiB,
ONNX ≤ 800 KiB; current largest sizes: `health.json` `assets`),
a preload-set gate (no heavy lazy-only vendor chunk may sit in the entry's
static-import closure), an ML parity job
that verifies the training script exits cleanly when datasets are absent, an
ONNX deployed-vs-parity digest check, and a docker-smoke job that builds both
image targets and probes `/api/health`.

## Scenario and ML evidence

- Scenarios are YAML files carrying fault injection parameters, telemetry effects,
  an FDIR checklist and scoring weights; `src/web/src/scenarios/faultRouting.ts`
  compiles the `inject:` block to runtime faults. The PSLV-C59 campaign chains 10
  scenarios across a compressed 12-hour LEOP timeline and records an
  expert (95 s) vs average-operator (165 s) baseline for AAR comparison —
  a planning estimate self-reported in the campaign YAML; no measurement
  artifact in the repo backs the 95 s / 165 s figures.
- The four IsolationForest detectors (ADCS, POWER_EPS, THERMAL, SENSOR_SOLAR) are
  trained on NASA Telemanom channels and ESA OPSSAT-AD segments (26-feature lag/
  diff/rolling window vector), exported to ONNX, and evaluated on the labeled
  Telemanom test split with results recorded in the model metadata. Example
  event-level recall from that evaluation: SENSOR_SOLAR detected 29 of 30 labeled
  events (0.967), POWER_EPS 30 of 34 (0.882), THERMAL 20 of 23 (0.870), ADCS 11 of
  17 (0.647). Point-level precision is lower and channel-dependent; the full
  per-channel tables are in `src/web/src/data/mlTrainedModelsMetadata.json`.

## Licences and data attribution

Code dependencies are MIT/Apache-2.0/BSD/ISC licensed — see
`docs/open-source-licenses.md` for the per-package table. Datasets used:

- **OPSSAT-AD** — ESA OPS-SAT anomaly-detection telemetry, Zenodo,
  DOI [10.5281/zenodo.15108715](https://doi.org/10.5281/zenodo.15108715), CC BY 4.0.
- **NASA Telemanom** — JPL SMAP/MSL anomaly benchmark data and code,
  [github.com/khundman/telemanom](https://github.com/khundman/telemanom), Apache-2.0;
  Hundman et al., "Detecting Spacecraft Anomalies Using LSTMs and Nonparametric
  Dynamic Thresholding", KDD 2018.
- **ESA-ADB** — anomaly-detection benchmark, Zenodo records 12528696 / 15237121,
  no licence declared (publicly available research benchmark; do not describe
  as open data — see `datasets/LICENSE_NOTE.md`).

See `datasets/LICENSE_NOTE.md` for the full triage. The repository application code
itself is released under the MIT License — see [`LICENSE`](LICENSE) at the
repository root; third-party components and datasets keep their own licences
(per `docs/open-source-licenses.md`).

## Documentation

| Document | Contents |
|---|---|
| [`docs/technical-stack.md`](docs/technical-stack.md) | Per-layer stack with versions and rationale |
| [`docs/open-source-licenses.md`](docs/open-source-licenses.md) | Dependency licences and dataset attribution |
| [`docs/installation.md`](docs/installation.md) | Prerequisites, env vars, tests, Docker, troubleshooting |
| [`docs/salient-features.md`](docs/salient-features.md) | Feature list with repository pointers and screenshot plan |
| [`ax.md`](ax.md) | XR + MathWorks + AI integration and developer learnings |
