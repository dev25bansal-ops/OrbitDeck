# OrbitDeck — Technical Stack

Versions are read from `src/web/package.json`, `src/server/package.json`,
`src/models/ml/train_on_real_data.py` and `src/models/twin/` (resolved versions in
the installed lockfiles are given where they differ from the declared range).

## L1 — 3D web frontend (`src/web`)

| Package | Version | Why |
|---|---|---|
| react / react-dom | ^19.2.8 | Component model for the console UI; concurrent rendering keeps telemetry updates off the interaction path. |
| three | ^0.185.1 | Scene graph, PBR materials and shaders for the satellite twin; the de facto WebGL standard with the widest hardware coverage. |
| @react-three/fiber | ^9.7.0 | Declarative three.js inside React so the twin shares state with the console instead of living in a parallel imperative world. |
| @react-three/drei | ^10.7.8 | Camera controls, loaders and helpers that would otherwise be hand-rolled around the R3F scene. |
| onnxruntime-web | ^1.29.0 | Runs the IsolationForest detectors in the browser — anomaly scores stay client-side with no model server to host or pay for. |
| zustand | 5.0.15 (installed) | Minimal store for the 10 Hz telemetry state; a central store avoids prop-drilling values that update every frame. |
| satellite.js | ^7.1.0 | SGP4 propagation and ground-track maths for orbital context and pass planning. |
| socket.io-client | ^4.8.3 | Room events and telemetry deltas from the session server, with automatic reconnection for flaky training-room Wi-Fi. |
| recharts | ^3.10.1 | Telemetry strip charts and AAR plots; React-native composition keeps charts in the normal render tree. |
| jspdf | ^4.2.1 | Client-side PDF export of the qualification certificate. |
| yaml | ^2.9.0 | Parse and author scenario YAML in the browser (authoring studio + campaign import). |
| tailwindcss | ^4.3.3 | Utility styling for dense console layouts without maintaining a parallel CSS system. |
| canvas-confetti | ^1.9.4 | Scenario-completion feedback cue. |
| lucide-react | ^1.34.0 | Consistent icon set across consoles and modals. |
| clsx + tailwind-merge | ^2.1.1 / ^3.6.0 | Conditional class composition for the component library. |
| vite | ^8.2.2 | Dev server and bundler; native ESM keeps HMR fast on the large 3D dependency tree. |
| typescript | ~6.0.2 | Type safety across scenario DSL, telemetry schemas and the physics layer. |
| vitest | ^4.1.11 | Unit runner sharing the Vite pipeline; suite size and pass counts: `docs/continuous-build/health.json` `web` fields (generated — link, don't restate). |
| @playwright/test | ^1.62.1 | Real-browser E2E for the FDIR loop and console workflows — specs/tests: `health.json` `e2e` fields; run as a real chromium CI job with 1 retry (Wave 34). |
| oxlint | ^1.79.0 | Fast lint feedback in development. |
| @testing-library/react + jsdom | ^16.3.2 / ^30.0.1 | DOM-level component tests for console behaviour. |

## L2 — Session and scenario orchestration (`src/server`)

| Package | Version | Why |
|---|---|---|
| express | ^4.19.2 (4.22.3 installed) | REST surface for auth, rooms, health and telemetry endpoints; smallest framework that does the job. |
| socket.io | ^4.7.5 (4.8.3 installed) | Instructor/trainee rooms with per-socket auth and reconnection semantics built in. |
| zod | ^4.4.3 | Runtime validation of every socket payload and REST body — untrusted client input never reaches the engine. |
| jsonwebtoken | ^9.0.2 (9.0.3 installed) | JWT issuance/verification; RS256 when PEM keys are configured, HS256 otherwise. |
| helmet | ^8.3.0 | Sensible secure-header defaults for the API. |
| cors | ^2.8.5 | Origin allowlist for the browser client. |
| express-rate-limit | ^8.6.2 | Per-route rate limits, including auth and room-creation quotas. |
| ioredis + @socket.io/redis-adapter | ^5.3.2 / ^8.3.0 | Optional shared session store and Socket.IO adapter when scaling past one node. |
| pg | ^8.12.0 (8.23.0 installed) | Optional Postgres persistence for sessions, users and scores. |
| csv-parse | ^7.0.2 | Streams large public telemetry CSVs (OPSSAT-AD) with pagination instead of loading them whole. |
| pino | ^10.3.1 | Structured JSON logging with request IDs and `LOG_LEVEL` control (W45). |
| dotenv | ^16.4.5 | Environment configuration for secrets and topology. |
| tsx | ^4.15.0 | TypeScript execution for `npm run dev` without a separate watch-compile loop. |
| vitest | ^4.1.11 | Server unit/integration suite — counts: `docs/continuous-build/health.json` `server` fields; run with `--no-file-parallelism` (port 4000 collision). |
| supertest + msw | ^7.2.2 / ^2.15.0 | HTTP integration tests and mocked upstream feeds for deterministic CI. |

## L3 — Digital twin engine

| Component | Stack | Why |
|---|---|---|
| JS physics engine | TypeScript, `src/web/src/sim/physicsEngine.ts` (sole authoritative engine; the former WebGPU stub path was deleted as dead code — W58/ARCH-07) | Authoritative in-browser twin for training runs; zero-install for trainees and lets faults/recovery tails be scripted against scenario events. |
| C++ twin | C++ with `extern "C"` facade, `src/models/twin/`, built with CMake | Fixed-step (100 Hz) deterministic reference engine (reference-only — JS↔C++ numerical parity not yet proven by a golden-vector gate, ARCH-02); the C ABI makes it consumable from Node, Python or any FFI. |
| Verify harness | `verify_twin.cpp`, `CHECK` assertions, registered with CTest | Gates physics behaviour (nominal currents, fault ramp, ground-track bounds, C++-internal run-to-run determinism via FNV-1a, facade contracts) with a non-zero exit on violation. A separate G6 gate replays the same run against a golden vector captured from the TypeScript engine; it is RED until that vector is capturable, which is the honest state of the parity claim. |
| MATLAB/Simulink path | Planned (Phase 2 per build plan): Production Server vs Simulink Coder compiled library | The build plan keeps the MathWorks relationship as a strategic option; the C++ twin is the already-working compiled-twin path. The in-app Simulink model viewer is currently a static preview stub. |

## L4 — ML and data pipeline (`src/models/ml`)

| Tool | Version basis | Why |
|---|---|---|
| Python | 3.12 (pinned in CI) | Matches the sklearn/skl2onnx toolchain version used to produce the shipped ONNX graphs. |
| scikit-learn (IsolationForest, 100 trees, contamination 0.03) | CI install | Unsupervised detection that trains per-subsystem on real agency telemetry without hand-labelled training data. |
| numpy + pandas | CI install | Featurisation (value, lags, diffs, rolling stats) over large channel arrays. |
| joblib | CI install | Persists the fitted sklearn pipelines alongside their scaler constants. |
| skl2onnx + onnxruntime | CI install | Converts the fitted pipelines to ONNX for browser inference and verifies sklearn↔ONNX score parity. |
| Train/eval script | `train_on_real_data.py` | Loads Telemanom + OPSSAT-AD from `datasets/raw/`, writes joblib + ONNX + a metadata JSON containing normalization constants, thresholds and labeled-test evaluation; skips cleanly (exit 0) when datasets are absent, which CI asserts. |

## CI gates (`.github/workflows/ci.yml`)

1. Server: `tsc --noEmit` → vitest suite → `tsc` build → dist-parity gate
   (the constant-time `TOKEN_REGISTRATION_SECRET` secure-compare AND the
   fail-closed 403 branch must both survive into the built
   `dist/server/src/server.js` — the tsconfig `rootDir: ".."` emit path —
   not just the source).
2. Web: `tsc -b` → vitest suite → `vite build` → preload-set gate (no
   heavy lazy-only vendor chunk — three-vendor, recharts, jspdf/html2canvas,
   ORT — may sit in the entry's static-import closure or modulepreload set) →
   bundle-budget gate (largest `dist/assets/index-*.js` ≤ 700 KB; current
   entry-chunk bytes: `docs/continuous-build/health.json` `web.artifacts`) →
   asset-budget gate, split by file class since A14/L9: GLB ≤ 300 KiB /
   ONNX ≤ 800 KiB (current largest sizes: `health.json` `assets`).
3. ML: the training script must take the graceful dataset-absent path
   (`SKIP <name>: no training data`) and exit 0 on a fresh clone.
4. Docker-smoke job (build the compose stack and probe `/api/health`):
   landed in `ci.yml` (A14/M2), alongside an ONNX deployed-vs-parity
   digest check (A12/H1).
