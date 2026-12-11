# OrbitDeck — Installation Guide

## Prerequisites

| Requirement | When it is needed |
|---|---|
| Node.js 20+ and npm | Always (web and server packages) |
| Python 3.12+ | Only to retrain the ML detectors (the repo ships pre-trained `.joblib` + `.onnx` models) |
| Docker + Docker Compose | Only for the containerised deployment path |
| CMake + a C++ compiler | Only to build/run the C++ twin verify harness (`src/models/twin`) |
| Public datasets | Only for live telemetry endpoints and ML retraining — see "Datasets" below |

## 1. Development setup

### 1.1 Server (`src/server`)

```bash
cd src/server
cp .env.example .env
npm install
npm run dev          # tsx — Express + Socket.IO on http://localhost:4000
```

Edit `src/server/.env` before running. The variables and what they do:

| Variable | Purpose |
|---|---|
| `PORT` | Server port (default `4000`). The web dev proxy and tests expect this. |
| `JWT_SECRET` | Secret for HS256 session tokens. Set a long random string (256-bit) for anything beyond a throwaway run. If `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY` (PEM) are set instead, RS256 is used automatically and takes precedence. Production refuses the known insecure fallback. |
| `NODE_ENV` | Standard Node environment. `production` activates the fail-fast refusals (insecure JWT fallback, `ALLOWED_ORIGINS=*`, `ALLOW_GUEST=true` all abort boot); `test` (or `ORBITDECK_TEST=1`) silences logs. |
| `LOG_LEVEL` | pino log level for the structured stdout logs (`fatal\|error\|warn\|info\|debug\|trace`, default `info`). Forced to `silent` under vitest. |
| `TOKEN_REGISTRATION_SECRET` | Shared secret required to mint **privileged** (instructor/observer) tokens. Unset or empty = privileged issuance is disabled and the server fail-closes with 403; trainee tokens still work. |
| `ALLOW_GUEST` | When `true`, socket logins may proceed without a JWT. Never ship `true` in production — it disables socket auth for unauthenticated trainees. Default `false`. |
| `ALLOWED_ORIGINS` | Comma-separated browser origins allowed by CORS and Socket.IO (dev: `http://localhost:5173,http://localhost:3000`). Production forbids `*`. |
| `TRUST_PROXY_HOPS` | Number of reverse-proxy hops in front of the server, used by express-rate-limit to resolve the real client IP. Too high lets clients spoof their IP. |
| `ORBITDECK_BEHIND_PROXY` | Set `true` when deployed behind the shipped nginx/compose topology. With `TRUST_PROXY_HOPS > 0` and this unset, the server logs a loud X-Forwarded-For spoofing warning; a directly exposed process must set `TRUST_PROXY_HOPS=0`. |
| `REDIS_URL` | Optional. Enables the Redis session store and Socket.IO adapter; empty = in-memory (sessions lost on restart). |
| `PG_URL` | Optional Postgres connection for session persistence. |
| `ORBITDECK_DATA_DIR` | Directory for server-persisted runtime data — AARs POSTed to `/api/aar` append as JSON lines to `<dir>/aar.jsonl`. Default `<repo-root>/data/` (created lazily, gitignored). |
| `DISABLE_STREAMS` | Set `1` to skip the live-telemetry dataset stream warm-up at boot. |
| `ORBITDECK_TEST` | Set `1` to force test mode (silent logs) outside `NODE_ENV=test`. |
| `ORBITDECK_REPO_ROOT` | Optional absolute path to the directory containing `datasets/`. The server auto-detects it by walking up from its own location; set it when running a copied `dist/`. |
| `TWIN_RUNTIME` | **Dead variable — not read by any code.** Listed in `.env.example` from the build-plan roadmap (`js-fallback`/`mps`/`compiled`); setting it has no effect. `.env.example` carries the same disclosure and points at `src/models/twin/README.md`, which is what reserves the value — so it stays documented rather than silently deleted. |

### 1.2 Minting an instructor token

Privileged roles are fail-closed: without a matching secret the endpoint returns 403.

```bash
# .env holds TOKEN_REGISTRATION_SECRET=<your-secret>
curl -X POST http://localhost:4000/api/auth/token \
  -H "Content-Type: application/json" \
  -d '{"operatorId":"FC-INSTR-01","role":"instructor","callsign":"INSTRUCTOR-1","registrationSecret":"<your-secret>"}'
```

Response: `{ "token": "<jwt>", "operatorId": "...", "role": "instructor", "expiresInSeconds": 5400, "algo": "HS256" }`.

- Trainee tokens need no secret (omit `registrationSecret` and pass `"role":"trainee"`, or omit the role entirely — it defaults to trainee).
- Tokens expire after 90 minutes.
- Only instructors may create rooms: `POST /api/rooms` with the Bearer token and a
  body like `{"roomId":"demo-room-1"}`. Trainees then `join_room` over Socket.IO.

### 1.3 Web client (`src/web`)

```bash
cd src/web
npm install
npm run dev          # Vite dev server on http://localhost:5173
```

Open http://localhost:5173. Optional Vite flag: `VITE_CAMPAIGN_REALTIME=true`
runs the campaign timeline in real time instead of compressed (12 h → ~120 s).

To enable the optional pilot email link, set `VITE_PILOT_CONTACT_EMAIL` to an
approved public inbox when starting Vite or building the static site. From
`src/web`, use a reserved example address for local testing:

```bash
VITE_PILOT_CONTACT_EMAIL=pilot@example.org npm run dev
VITE_PILOT_CONTACT_EMAIL=pilot@example.org npm run build
```

These are separate commands; stop the dev server before building. Vite reads
the value at startup for dev and embeds it in the static bundle at build time.
Restart Vite or rebuild and republish the static bundle after a change. This
address is public, not a credential or server setting. If it is unset, empty,
or invalid, the pilot section shows no email link and the coverage check still
works locally. When configured, the link only opens a draft on click; the app
does not send email or add coverage inputs or exports to the draft.

### 1.4 Datasets (optional)

Live telemetry endpoints stream from public datasets under `datasets/raw/`
(OPSSAT-AD CSV/segments, Telemanom `.npy`). They are **not committed** to the
repository. When the datasets are absent, the telemetry endpoints respond
**503 with an explanatory error** rather than failing — everything else keeps
working. To enable them, download the datasets listed in
`docs/open-source-licenses.md` into `datasets/raw/` (see
`datasets/LICENSE_NOTE.md` for the expected layout).

### 1.5 Production key permissions & secrets management (SEC-03)

In production deployments (e.g. Linux / Kubernetes), ensure the private signing
key is strictly protected with POSIX permissions:
```bash
chmod 600 src/server/keys/jwt_private.pem
```
Alternatively, inject the PEM contents directly into the `JWT_PRIVATE_KEY`
environment variable via your production secrets manager (AWS Secrets Manager,
HashiCorp Vault, Kubernetes Secrets) to eliminate key files from the container
filesystem. `src/server/.env` must never be committed to source control and is
already covered by `.gitignore`.

## 2. Running the tests

| Suite | Command | Expected |
|---|---|---|
| Web unit (vitest) | `cd src/web && npx vitest run` (or `npm run test:json` to refresh the evidence) | counts and sizes: `docs/continuous-build/health.json` `web` fields — generated from a real run, never restated here |
| Server (vitest) | `cd src/server && npx vitest run --no-file-parallelism` (or `npm run test:json`) | counts: `health.json` `server` fields |
| Typecheck web | `cd src/web && npx tsc -b` | exit 0 |
| Typecheck server | `cd src/server && npx tsc --noEmit` | exit 0 |
| E2E (Playwright) | `cd src/web && npx playwright test` | specs/tests: `health.json` `e2e` fields; runs as a real chromium CI job with 1 retry (`ci.yml` web-e2e job, landed Wave 34) |
| C++ twin harness | `cd src/models/twin && cmake -S . -B build && cmake --build build --config Release && ctest --test-dir build` | C++ gates pass; the TS↔C++ parity gate is RED until a golden vector is captured. Add `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF` only to formally descope the parity claim. |

Notes:

- Server tests **must** use `--no-file-parallelism` — parallel workers each bind
  port 4000 and collide. The package's `npm test` script already includes the flag.
- Playwright starts its own Vite dev server on port 5173 if none is listening
  (`reuseExistingServer: true` means it reuses one you already have running).
  It runs with one worker by design (the app has global audio/socket state).
- Playwright browsers must be installed once: `cd src/web && npx playwright install chromium`.

## 3. Docker Compose deployment

```bash
JWT_SECRET=$(openssl rand -hex 32) \
TOKEN_REGISTRATION_SECRET=$(openssl rand -hex 32) \
  docker compose up --build

# App:    https://localhost:8443   (self-signed dev cert — the browser will warn)
# Health: https://localhost:8443/api/health
# Demo only (plaintext — never on a public network):
#   docker compose --profile demo up   →   http://localhost:8080
```

Topology: nginx (port 8443, HTTPS) serves the built SPA and proxies `/api/*` and
`/socket.io/*` to the Node server; plaintext on 8080 exists only under
`docker compose --profile demo` (the profile-gated `web-demo` service). The server is reachable ONLY through that
proxy — its `ports:` mapping is commented out in `docker-compose.yml`, so port
4000 is deliberately NOT published on the host. (An earlier revision of this
document claimed otherwise; `README.md` and the compose file's own comment were
already correct.) Only
`TOKEN_REGISTRATION_SECRET` is compose-mandatory (`:?` in `docker-compose.yml`)
so privileged token issuance can never ship silently disabled. `JWT_SECRET` is
optional (`:-`) because an RS256 PEM keypair may be supplied instead. For
RS256, explicitly pass `JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEY` to the server
container (their Compose environment mappings are commented out by default).
The server refuses to boot in production when neither form of JWT secret is
configured.

Optional Redis-backed sessions (survive server restarts):

```bash
JWT_SECRET=... TOKEN_REGISTRATION_SECRET=... REDIS_URL=redis://redis:6379 \
  docker compose --profile full up
```

Honest limitations (also documented in `docker-compose.yml`): the server has
a named data volume, but Redis sessions are ephemeral and in-memory state is
lost on server restart. Verify writes and restart persistence before relying on
the volume. Datasets are not baked into the images, and `/api/health` checks
liveness only, not data or feature readiness. The default port mappings and
self-signed certificate are for demos, not public deployment; use trusted TLS,
do not expose the plaintext port, and set `ALLOWED_ORIGINS` to the actual web
origin before staging for public use.

### Pilot contact: build, smoke test, and rollback

For an existing Compose stack, keep its server configuration (including the
required `TOKEN_REGISTRATION_SECRET`) in the shell or project `.env`. Set the
approved public inbox as `VITE_PILOT_CONTACT_EMAIL` in the project `.env` or pass
it as a build argument when building the **web** image. For a local smoke
test:

```bash
docker compose build --build-arg VITE_PILOT_CONTACT_EMAIL=pilot@example.org web
docker compose up -d --no-deps web
```

The argument is consumed only during the Vite build. Changing the environment
of a running container, or restarting it without rebuilding, will not change
the link. On a new stack use `docker compose up --build` with the build input and
the server settings described above.

Open `/#pilot` in the rebuilt app in a fresh tab. Check that **Email about a
pilot** targets the expected inbox and opens a draft only on click. Review the
draft without sending it: it should contain no coverage entries or export.
Check that **Check fault coverage** still works using sample faults only. With
an invalid value, repeat the build and confirm that the email link is absent and
the coverage check still works.

To disable email, remove the setting from the project `.env` and any launch
configuration, then rebuild and recreate only the web service. Pass an
explicitly empty build argument for this rebuild:

```bash
docker compose build --build-arg VITE_PILOT_CONTACT_EMAIL= web
docker compose up -d --no-deps web
```

Refresh `/#pilot` and verify the link is gone and coverage still works. For a
non-container static deployment, rebuild with an empty value
(`VITE_PILOT_CONTACT_EMAIL= npm run build` in `src/web`), republish the bundle,
and repeat the same checks.

## 4. ML retraining (optional)

```bash
pip install numpy pandas scikit-learn joblib skl2onnx onnxruntime
cd src/models/ml
python train_on_real_data.py --subsystem ADCS          # or all subsystems
```

The script reads `datasets/raw/telemanom_full/` and `datasets/raw/opssat_ad_full/`,
writes joblib + ONNX models and a metadata JSON (normalization constants,
thresholds, labeled-test evaluation, sklearn↔ONNX parity). Without datasets it
prints `SKIP <subsystem>: no training data` and exits 0 — CI asserts exactly this
behaviour on a fresh clone.

## 5. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Server tests fail with `EADDRINUSE` / port 4000 errors | Parallel vitest workers collide on port 4000. Run `npx vitest run --no-file-parallelism` (the `npm test` script already does), and stop any dev server still listening on 4000. |
| `403 Privileged role issuance disabled` when minting an instructor token | `TOKEN_REGISTRATION_SECRET` is unset on the server, or the request's `registrationSecret` does not match it. Set it in `.env` and restart `npm run dev`. |
| `403 Invalid registrationSecret` | The secret sent in the request body differs from `TOKEN_REGISTRATION_SECRET`. Copy it exactly from `src/server/.env`. |
| Telemetry endpoints return `503` | Datasets are not installed under `datasets/raw/` (or the server cannot find the repo root — set `ORBITDECK_REPO_ROOT`). This is the designed graceful path; the rest of the app works. `/api/health` itself is liveness-only and always answers 200 `OPERATIONAL` once the listener is up (`server.ts` `/api/health` has no 503 path); the warming-up 503s belong to `/api/streams/live` and `/api/streams/tles`. |
| Socket connects but commands are rejected | Check the JWT role: trainees may only send a trainee-allowlisted command set; fault injection and privileged uplinks require an instructor token minted with the registration secret. |
| 3D viewer shows a blank scene on a virtual machine / CI runner | The GPU capability probe detected a software rasteriser (SwiftShader, llvmpipe, etc.) and disabled image-based lighting and normal maps to keep the context alive. Run on real hardware for the full fidelity stack. |
| Vite dev server port busy | Another Vite instance (often a Playwright webServer) is on 5173; stop it or let Playwright reuse the running server. |
