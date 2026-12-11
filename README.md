# OrbitDeck

OrbitDeck lets CubeSat and small-satellite teams practise recovering from
faults before launch. It runs a simulated failure in a browser, you work the
recovery procedure at a mission-control console, and you review how you did
against the scenario's criteria. Nothing is commanded on a real spacecraft.

**Who it is for**

- University CubeSat labs preparing for a design review or integration milestone.
- Small-satellite startups rehearsing a fault-response procedure before flight.
- Mission integrators and institutions — a later audience, not a current pipeline.

**What you do in it**

1. Pick a modeled fault and a scenario.
2. Work the recovery procedure at the mission-control console.
3. Review the scored debrief, and decide what to change next time.

**What makes it different:** one physics model sits behind the web console,
the gateway server, the C++ reference twin, and the Unity trainee-seat viewer,
so the same rehearsal runs everywhere. The C++ twin is a reference
re-implementation; full numerical parity with the web engine is descoped and
not claimed (see "What is in the box").

**What it is not:** not flight software, not a mission-control system, and not
a substitute for testing real hardware. It is for training and rehearsal
before launch.

**Start here:** read the two-minute explainer in
[docs/builder-one-pager.md](docs/builder-one-pager.md). To run it locally,
follow the [Quickstart](#quickstart-development) below and choose **Run a
sample drill**. To scope a pilot, open `/#pilot` and choose **Check fault
coverage** — see the [launch brief](docs/startup-launch.md) and
[demo runbook](docs/startup-demo.md).

Instructor-led rooms need the gateway. A local debrief is not a stored record;
stored runs can be signed where RSA keys are configured. Signing verifies the
record's hash and issuance, not flight readiness.

## The problem

Small-satellite operators must staff mission control around the clock, but
there is no cheap, safe way to rehearse failure response: flying hardware
cannot be faulted on demand, and classical flight-controller training is a
long classroom process. Human error accounted for 38% of the 1,580 Incident
Surprise Anomaly (ISA) reports across JPL's Voyager and Magellan missions,
1977–1991 (Bruno et al. 1993, NTRS 19940007062).

The failures are quantifiable, and they are integration failures. In the first
100 CubeSats (1999–2012), **two-thirds of mission failures were failures in
functional integration** — a configuration or interface failure between
communications hardware (27%), the power subsystem (14%) and the flight
processor (6%); a third of failed missions were never contacted after launch
(Swartwout 2013, *Journal of Small Satellites* 2(2),
[PDF](https://jossonline.com/storage/2021/08/0202-Swartwout-The-First-One-Hundred-Cubesats.pdf)).
Those are the exact faults OrbitDeck ships packs for — comms dropout,
power-rail brownout, sensor-rail loss — and university-led missions are where
the gap is widest (40% mission-failure rate vs under 20% industry-led,
Swartwout & Jayne 2016).

The *practice* of rehearsing fault response before launch is institutional for
large missions: NASA's Fault Management Handbook (NASA-HDBK-1002) mandates
exercising fault management through "realistic scenarios performed at the
highest level of integration," and the NASA State-of-the-Art report describes
pre-launch rehearsals "with all personnel at their stations" using "simulated
telemetry with inserted anomalies." What the public record does not show is a
*product*: NASA's CubeSat 101 contains no FDIR rehearsal content at all, and
peer review records CubeSats with "poor or no FDIR functions" (Stesina &
Corpino 2020). OrbitDeck is that product: scenario drills run in a browser,
faults are injected safely in software, and every run is measured, reviewed,
and accountably recorded.

## Where OrbitDeck sits

OrbitDeck is **not** a flight-software simulator and does not claim to
out-simulate one. NASA's [NOS3](https://nos3.readthedocs.io/en/latest/) runs
real cFS/F′ flight software against hardware-bus simulators and ships
COSMOS/YAMCS ground software out of the box — it simulates more of the
vehicle. But NOS3's docs contain no instructor role, no gated procedure
execution for a trainee, and no scored after-action record (its operator SOP
section is "TBD"). The category difference is the product: NOS3 is a
developer/V&V tool; OrbitDeck is the training-and-accountability layer on top
of the same class of rehearsal.

Honest limits, stated up front (the full register is in-app at `?view=adopt`):

- **Seven modelled faults, not your FMECA.** Coverage is real but partial,
  and the first pilot deliverable is the honest list of which of *your* lines
  are unmapped.
- **CSV playback, not live downlink.** You can replay mapped telemetry from a
  CSV recording. The CCSDS inspector uses synthetic packets; it does not
  decode a spacecraft downlink.
- **The AAR store is durable but evictable** (10,000 records / 32 MiB, oldest
  first) — export what a review board must keep. Journals are in-memory: a
  gateway restart clears them.
- **The certificate proves integrity and issuance, not that the underlying
  claims are true.** The senior baseline is a self-reported planning
  estimate, not a measured standard.
- **The physics model is self-consistent, not flight-validated.** No gate
  compares it against measured flight telemetry.
- **The Unity viewer and C++ twin are reference surfaces.** The Unity SRD
  viewer mirrors live room state; it is not compiled or run in CI. The C++
  twin is a re-implementation whose parity gate is descoped (below).

## What is in the box

- **Browser 3D satellite twin** — React 19 + React Three Fiber + three.js,
  with fault-driven subsystem material states, a GPU capability probe that
  degrades gracefully on software rasterisers, LOD1 fallback for the bundled
  GLB, and a neighbourhood starfield backdrop driven by a web worker.
- **Bundled fault scenarios** in a YAML DSL
  (`src/web/src/scenarios/library/`, 10 packs) plus the PSLV-C59 Proba-3 LEOP
  campaign (`src/campaigns/pslv-c59.yaml`). Its expert and average-operator
  comparison times are planning estimates, not measurements. A G2 fault
  registry (`faultModels.ts`) keeps every fault parameter live; injection is
  gated at a single choke point in the store, fault aliases are canonicalized
  before transport/ledger/journal, and the scenario authoring studio
  flight-tests packs headlessly before publish.
- **Mission-control console (MCC)** — dark flight-console theme (Tailwind v4
  tokens), MET/TET mission clock with T− countdown and HOLD, master-alarm
  annunciator, ISTRAC/DSN ground-station registry with a coastline ground-track
  wall and computed pass LUT, ECG-style telemetry strip charts with
  caution/redline bands, six console positions (FLIGHT/GNC/EPS/TTC/COMMS/SCI),
  GO/NO-GO poll, PSLV launch/LEOP sequencer, A/G voice loop, a video-wall mode
  (`?view=wall`), and a draggable/resizable OS-like window mode with virtual
  desks, per-seat persisted layouts, a NASA-TCC-style command console with Tab
  completion, and SGP4-driven ground tracks when the selected bus carries a TLE.
- **Instructor-led multiplayer rooms** — Socket.IO rooms with JWT auth (RS256,
  HS256 fallback) and role-based command gating. Instructors/observers mint
  rooms and inject/uplink through server events; any member seat can HOST
  PHYSICS (its browser runs the authoritative twin and streams mirrors) while
  others FOLLOW. The contract is single-sourced in `src/shared/roomEvents.ts`;
  session-token revalidation guards every mutating handler.
- **Evidence chain** — persisted after-action records with owner-scoped
  indexed paging, a byte-budgeted journal snapshot projector, step-completion
  and rejected-command accounting, scenario-source identity stamping, and
  hash-signed qualification certificates (v2 marker-gated; legacy hashes stay
  byte-identical forever). The gateway journals room mutations plus a 1 Hz
  mirror sample into a SHA-256 hash-chained session journal for the Mission
  Theater replay modal.
- **Counterfactual debrief** — fork a "what-if" from any replay frame, edit
  the branch timeline, and run it against a re-simulated baseline in a
  one-off physics worker.
- **Voice co-pilot** — spoken alarm callouts and push-to-talk telecommand
  uplink constrained to the closed flight-command grammar; free dictation is
  discarded, never executed. Chromium-first, English-only, gracefully
  degrading.
- **Federated anomaly detection** — room-scoped rounds where each seat trains
  on its own telemetry ring and contributes privacy-noised weight deltas;
  the gateway aggregates with deterministic FedAvg and signs a round receipt.
  Not formal differential privacy (no DP budget accounting) — labelled so.
- **ML anomaly monitoring** — IsolationForest detectors trained on NASA
  Telemanom channels and ESA OPSSAT-AD segments, exported to ONNX and served
  in-browser via onnxruntime-web; evaluation is recorded in the model
  metadata (`src/web/src/data/mlTrainedModelsMetadata.json`).
- **CCSDS Space Packet inspector** — framing with CRC-16-CCITT verification
  and an XTCE telemetry exporter.
- **C++ reference twin** (`src/models/twin`) — `extern "C"` library with a
  CMake/CTest verification harness. Reference-only: the TypeScript engine is
  the primary runtime and JS↔C++ numerical parity is **descoped** pending
  owner reconcile (`docs/twin-srd-audit-2026-10-17.md`, G6/ISS-05). The only
  green build is
  `cmake -S src/models/twin -B build -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`;
  with the default ON the parity gate is red **by design** — the default is
  deliberately not flipped until the reconcile is green.
- **Unity SRD trainee-seat viewer** (`unity-srd-viewer/`) — a Unity viewer
  that mirrors live room state over Socket.IO for trainee seats. Read-only
  against the live stream; not part of CI (see `unity-srd-viewer/REVIEW.md`).
- **Tests** — web unit suite (vitest), server unit/integration suite
  (vitest, serial — see below), Playwright E2E (CI `web-e2e` job). Pass
  counts, suite sizes, coverage, and bundle bytes are generated into
  [`docs/continuous-build/health.json`](docs/continuous-build/health.json) by
  `tools/generate_health.cjs` from a real run; prose links that file and
  never restates it (enforced by `python tools/validate_issue_catalog.py
  --facts`). CI (`.github/workflows/ci.yml`) runs app + test-project
  typecheck, oxlint, both unit suites, coverage floors, campaign YAML parity,
  build + vault-doc digest gates, dist-parity and bundle/asset budget gates,
  an ML dataset-absent check, a docker-smoke job, and Playwright E2E. There
  is no Unity compile gate in CI.
- **Docker Compose deployment** — nginx-served web + Node gateway, optional
  Redis profile.

## Commercial

The annual catalogue is per organisation, with named seats as roster limits
rather than per-seat prices. Enterprise is quote-only. See
[`src/shared/commercial.ts`](src/shared/commercial.ts) for current catalogue
values; they are not pilot quotes or evidence of sales. Use the
[launch brief](docs/startup-launch.md) to scope a pilot. For technical
support, open a public issue only with non-sensitive details.

First run (5 steps):

1. **mint-token** — `POST /api/auth/token` (trainee tokens mint anonymously;
   instructor/observer issuance requires `TOKEN_REGISTRATION_SECRET`).
2. **create-room** — mint a room via the instructor room console (Room button).
3. **claim-seat** — join the room as a trainee seat (Socket.IO, JWT handshake).
4. **run-scenario** — the instructor injects faults; work the FDIR checklist.
5. **export-AAR** — file the after-action record (`POST /api/aar`) and export
   the PDF certificate.

## Architecture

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
│     JS physics engine (src/web/src/sim/physicsEngine.ts) behind a   │
│     worker boundary · C++ twin library (src/models/twin,            │
│     reference-only; TS/C++ parity descoped, NOT established)        │
├─────────────────────────────────────────────────────────────────────┤
│ L4  TELEMETRY & CONTEXT                                             │
│     Telemetry endpoints over public datasets (OPSSAT-AD, Telemanom; │
│     503 with a clear error when datasets are not installed)         │
│     Space weather: NOAA SWPC feeds (Kp, GOES X-ray, solar wind,     │
│     F10.7) polled and cached server-side · satellite.js propagation │
└─────────────────────────────────────────────────────────────────────┘
```

Shared contracts (room events, scenario schema, fault names, canonicalization,
xAPI statements, TLE registry, commercial catalogue) live in `src/shared/`
and are imported by both web and server via the `@shared` alias.

## Quickstart (development)

Prerequisites: **Node 24+** (matching CI), npm. Python 3.12+ is only needed
to retrain the ML detectors; Docker is optional.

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

`JWT_SECRET` signs session tokens (HS256 by default; RS256 is used
automatically if `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY` are set).
`TOKEN_REGISTRATION_SECRET` is required to mint instructor/observer tokens —
without it the server issues trainee tokens only (fail-closed). See
`docs/installation.md` for every variable and how to mint an instructor token.

> **Windows note:** run web tests from `src/web` (some contract tests resolve
> paths relative to the working directory), and server tests from
> `src/server`. Running vitest from the repo root picks the wrong toolchain.

## Quickstart (Docker Compose)

```bash
JWT_SECRET=<random-256-bit> TOKEN_REGISTRATION_SECRET=<another-random> \
  docker compose up
# App:    https://localhost:8443   (nginx serves the SPA, proxies /api and /socket.io; self-signed dev cert)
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
| `src/web/` | Browser client: Vite + React 19 + R3F, MCC console, 3D twin, ML monitor, AAR |
| `src/server/` | Session gateway: Express + Socket.IO, auth, rooms, telemetry/space-weather endpoints |
| `src/shared/` | Contracts shared by web + server (room events, scenario schema, fault names, xAPI, TLE registry) |
| `src/web/src/scenarios/library/` | Canonical runtime YAML fault scenarios (`01_ADCS-RW-001`, etc.) |
| `src/campaigns/` | PSLV-C59 Proba-3 campaign (YAML canonical + JSON copy) |
| `src/models/ml/` | Python training pipeline (`train_on_real_data.py`), joblib models, ONNX exports |
| `src/models/twin/` | C++ reference twin library, `extern "C"` header, `verify_twin.cpp` harness, CMakeLists |
| `unity-srd-viewer/` | Unity trainee-seat SRD viewer (mirrors live room state; see its `REVIEW.md` / `SETUP.md`) |
| `datasets/` | Downloaded public datasets (OPSSAT-AD, Telemanom, ESA-ADB) — payloads not committed (`raw/`, `processed/` are gitignored); see `datasets/LICENSE_NOTE.md` |
| `.github/workflows/ci.yml` | CI: typecheck (app + tests), oxlint, both unit suites, coverage floors, campaign parity, builds + vault-doc digest, dist-parity, bundle + asset budgets, ML parity, docker-smoke, Playwright E2E |
| `Dockerfile`, `docker-compose.yml` | Production-shaped two-service deployment (+ optional Redis profile) |
| `OrbitDeckVault/` | Design and research vault (concept note, build plan, claims register, analyses) — Obsidian local state is gitignored |
| `docs/` | Documentation: builder one-pager, installation, technical stack, licences, read-atlas, audits |

## Tests and verification

| Suite | Command (from package root) | Expected |
|---|---|---|
| Web unit (vitest) | `cd src/web && npx vitest run` (or `npm run test:json`) | counts in `docs/continuous-build/health.json` `web` fields — generated, never restated |
| Server unit/integration (vitest) | `cd src/server && npx vitest run --no-file-parallelism` (`npm test` does this) | counts in `health.json` `server` fields |
| Browser E2E (Playwright) | `cd src/web && npx playwright test` | specs/tests in `health.json` `e2e` fields; chromium — the CI `web-e2e` job |
| C++ twin harness | `cmake -S . -B build -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF && cmake --build build && ctest --test-dir build -LE parity` (in `src/models/twin`) | C++ gates pass; the TS↔C++ parity gate (G6) is **descoped** — the OFF build is the only green build; parity is NOT established |

Server tests must run with `--no-file-parallelism` because parallel workers
collide on port 4000. CI runs both typechecks (app + tests project), oxlint,
both unit suites, and coverage floors in both jobs: web floors are enforced
against the complete source denominator (`reportOnFailure`, full
`src/**/*.{ts,tsx}` include) with per-directory floors for sim/state/services
in `vite.config.ts`; server floors live in `src/server/vitest.config.ts`.
Current measured numbers are always in `health.json`, never in this file.

Other CI gates: campaign YAML compile parity (canonical YAML compiled and
3-way-normalization-compared against both JSON copies, with a JSON
byte-compare as backup), a dist-parity grep (the privileged-token fix must be
present in built output), a bundle-budget gate (700 KB max on the largest
entry chunk), per-class asset budgets (GLB ≤ 300 KiB, ONNX ≤ 800 KiB), a
preload-set gate, an ML parity job that verifies training exits cleanly when
datasets are absent, an ONNX deployed-vs-parity digest check, and a
docker-smoke job that builds both image targets and probes `/api/health`.
Coverage artifacts are staged even when tests fail (`if: always()`), so a red
run still ships its health evidence.

## Scenario and ML evidence

- Scenarios are YAML files carrying fault injection parameters, telemetry
  effects, an FDIR checklist and scoring weights;
  `src/web/src/scenarios/faultRouting.ts` compiles the `inject:` block to
  runtime faults. Fault injection is gated at the store's `injectFault`
  choke point: a selection the active spacecraft profile does not admit is
  refused with a warning before anything mutates, and aliases are
  canonicalized (`src/shared/faultNames.ts`) so transport, ledger, and
  journal always carry the canonical fault name. The PSLV-C59 campaign
  chains 10 scenarios across a compressed 12-hour LEOP timeline; its expert
  (95 s) vs average-operator (165 s) baseline is a planning estimate
  self-reported in the campaign YAML — no measurement artifact backs it.
- The four IsolationForest detectors (ADCS, POWER_EPS, THERMAL, SENSOR_SOLAR)
  are trained on NASA Telemanom channels and ESA OPSSAT-AD segments
  (26-feature lag/diff/rolling-window vector), exported to ONNX, and evaluated
  on the labeled Telemanom test split with results recorded in the model
  metadata. Example event-level recall: SENSOR_SOLAR 29/30 (0.967),
  POWER_EPS 30/34 (0.882), THERMAL 20/23 (0.870), ADCS 11/17 (0.647).
  Point-level precision is lower and channel-dependent; full per-channel
  tables are in `src/web/src/data/mlTrainedModelsMetadata.json`.

## Licences and data attribution

Code dependencies are MIT/Apache-2.0/BSD/ISC licensed — see
`docs/open-source-licenses.md` for the per-package table. Datasets used:

- **OPSSAT-AD** — ESA OPS-SAT anomaly-detection telemetry, Zenodo,
  DOI [10.5281/zenodo.15108715](https://doi.org/10.5281/zenodo.15108715), CC BY 4.0.
- **NASA Telemanom** — JPL SMAP/MSL anomaly benchmark data and code,
  [github.com/khundman/telemanom](https://github.com/khundman/telemanom),
  Apache-2.0; Hundman et al., "Detecting Spacecraft Anomalies Using LSTMs and
  Nonparametric Dynamic Thresholding", KDD 2018.
- **ESA-ADB** — anomaly-detection benchmark, Zenodo records 12528696 /
  15237121, no licence declared (publicly available research benchmark; do
  not describe as open data — see `datasets/LICENSE_NOTE.md`).

See `datasets/LICENSE_NOTE.md` for the full triage. The repository
application code itself is released under the MIT License — see
[`LICENSE`](LICENSE) at the repository root; third-party components and
datasets keep their own licences (per `docs/open-source-licenses.md`).

## Documentation

| Document | Contents |
|---|---|
| [`docs/builder-one-pager.md`](docs/builder-one-pager.md) | Two-minute explainer — start here |
| [`docs/installation.md`](docs/installation.md) | Prerequisites, env vars, tests, Docker, troubleshooting |
| [`docs/technical-stack.md`](docs/technical-stack.md) | Per-layer stack with versions and rationale |
| [`docs/open-source-licenses.md`](docs/open-source-licenses.md) | Dependency licences and dataset attribution |
| [`docs/salient-features.md`](docs/salient-features.md) | Feature list with repository pointers |
| [`docs/read-atlas/`](docs/read-atlas/) | Line-by-line codebase atlas (309 components files reconciled headed↔disk) |
| [`docs/ax.md`](docs/ax.md) | XR + MathWorks + AI integration and developer learnings |
| [`docs/startup-strategy.md`](docs/startup-strategy.md) | Go-to-market: selling rehearsal to satellite builders |
| [`docs/continuous-build/health.json`](docs/continuous-build/health.json) | Generated test/coverage/bundle evidence — the single source for numbers |
