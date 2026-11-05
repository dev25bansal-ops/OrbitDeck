# Deploying OrbitDeck for a lab or a team

## Why this matters to you

OrbitDeck is a browser-based satellite FDIR rehearsal and training platform. It is not a flight mission control system, it holds no command authority, and it does not fly anyone's spacecraft. What it is: two containers on one Docker host, MIT-licensed, reachable from a browser. This is the path for a lecturer or systems engineer who wants it running next week — what to install, which secrets are mandatory, what IT must open, and exactly what survives a restart.

## What you need

- A Docker host with Docker Compose (`docs/installation.md:5-11`).
- Two secrets: `TOKEN_REGISTRATION_SECRET` (compose-mandatory) and either `JWT_SECRET` or an RS256 PEM keypair (`docker-compose.yml:65-70`).
- Inbound firewall openings for 8080/tcp and 8443/tcp only (`docker-compose.yml:99-106`).
- Outbound egress allowlisting (step 6 below).
- Optionally, a real TLS certificate chain mounted at `/etc/nginx/certs` (`docker-compose.yml:101-106`).
- Nothing else: no licence key, because the repository is MIT-licensed (`LICENSE:1-3`).

## Step by step

1. **Know the two services.** `docker-compose.yml` defines `server` (Node 20-alpine on port 4000, running as the non-root `node` user) and `web` (nginx). Only nginx publishes host ports: `8080:80` and `8443:443`; the server's `4000:4000` mapping is deliberately commented out (`docker-compose.yml:41-112`; `Dockerfile:100-107`). nginx serves the built SPA and reverse-proxies `/api/`, `/socket.io/`, `/.well-known/jwks.json` and `/metrics` to port 4000, because the Node server does not serve static files (`Dockerfile:4-16`; `deploy/nginx.conf:165-232`). There is no Kubernetes or Helm manifest in the repo.

2. **Choose HS256 or RS256.** HS256 signs and verifies with one shared `JWT_SECRET`. RS256 signs with `JWT_PRIVATE_KEY` and verifies with `JWT_PUBLIC_KEY`, publishing the public half at `/.well-known/jwks.json` (`deploy/nginx.conf:181-188`), and is used automatically when both PEMs are present (`src/server/src/auth.ts:119-121`). Pick HS256 for a single lab server; pick RS256 if another service must verify tokens without being able to mint them. Two caveats: the PEM pass-through lines are commented out in the committed compose (`docker-compose.yml:66-67`), so RS256 needs them uncommented or an override; and the server fail-closes either way — in production it calls `process.exit(1)` at boot when neither form is set (`src/server/src/auth.ts:124-134`).

3. **Set the registration secret.** `TOKEN_REGISTRATION_SECRET` is the only variable compose hard-requires: `${TOKEN_REGISTRATION_SECRET:?...}` makes `docker compose up` fail fast (`docker-compose.yml:70`). It is what allows instructor and observer tokens to be minted; without it, privileged issuance answers 403 and only trainee tokens work (`src/server/src/server.ts:2691-2695`; `docs/installation.md:34`).

4. **Start the stack.** From the repository root:

   ```bash
   JWT_SECRET=$(openssl rand -hex 32) \
   TOKEN_REGISTRATION_SECRET=$(openssl rand -hex 32) \
     docker compose up --build
   ```

   The app is at `http://localhost:8080`; health is at `/api/health` (`docs/installation.md:121-127`). If the host has a DNS name, set `ALLOWED_ORIGINS` to that exact page origin — compose defaults it to `http://localhost:8080` (`docker-compose.yml:73`) and production refuses a wildcard (`src/server/src/server.ts:1248-1251`).

5. **Provision TLS.** The web image bakes a self-signed certificate at build time — CN `orbitdeck.local`, SANs `localhost`, `orbitdeck.local`, `127.0.0.1`, 3650 days — because nginx will not start without certificate files at `/etc/nginx/certs` (`Dockerfile:113-125`; `deploy/nginx.conf:52-53`). Browsers will warn. For a real chain, mount your organisation's certificate over `/etc/nginx/certs`; the mount exists as a commented example in `docker-compose.yml:103-105`. On a shared network, drop the `8080:80` mapping or serve a 301 to HTTPS there, as the nginx comment advises (`deploy/nginx.conf:33-38`).

6. **Give IT the short list.** Inbound: 8080/tcp and 8443/tcp only. Do not open 4000 — it is compose-internal (`docker-compose.yml:48-54, 99-106`). Outbound from the server: `services.swpc.noaa.gov`, `celestrak.org`, `db.satnogs.org`, `api.wheretheiss.at`, and `api.n2yo.com` only with `N2YO_API_KEY` (`src/server/src/streams/liveStreams.ts:31-39, 117-122`). Browsers also call `services.swpc.noaa.gov` and `api.wheretheiss.at` directly; the server CSP `connectSrc` allows exactly those plus self/ws/wss (`src/server/src/server.ts:189`). `GET /metrics` is proxied but allowlisted to loopback and RFC 1918 ranges (`deploy/nginx.conf:201-213`). If egress is blocked, drills still run; live-stream endpoints answer 503 while caches are cold (`src/server/src/server.ts:1594-1610`) — put that in the risk register before term starts.

7. **Create the teaching room.** Mint an instructor token with the registration secret, then create a room — instructors only (`src/server/src/server.ts:2965-2970`). Roles and the 16-trainee seat cap are covered in [multiseat classroom](multiseat-classroom).

8. **Decide about Redis with clear eyes.** `docker compose --profile full up` plus `REDIS_URL=redis://redis:6379` moves sessions into Redis (`docker-compose.yml:114-121`; `src/server/src/server.ts:1017`). But the shipped redis service runs with persistence off (`--save "" --appendonly no`), so a Redis restart wipes sessions too (`docker-compose.yml:120`). It buys survival of a server-container restart, not durability.

## Honest limits

**What survives a restart.** The named volume `orbitdeck-data` mounted at `/data` preserves: AARs in `aar.jsonl`, scenario packs under `scenario-packs/`, `federated-global.json`, `credentials.json`, `commercial/accounts.json`, and the shutdown session checkpoint (`docker-compose.yml:89-90, 123-128`; `src/server/src/persistence.ts:302-303, 599-600, 663-664, 729-730`; `src/server/src/commercial/accounts.ts:29`).

**What does not.** Live room sessions are a plain in-memory Map by default (`src/server/src/server.ts:1017`). A graceful SIGTERM writes `session-checkpoint.json` and awaits it before exit, but `docker compose kill` or SIGKILL skips the checkpoint (`src/server/src/server.ts:4454-4489`). Session journals are SHA-256 hash-chained and membership-gated, but live in a bounded in-memory archive capped at 64 rooms — a gateway restart clears them (`src/server/src/server.ts:1099-1100`). Datasets are in no image, and telemetry caches live only in process memory, re-polled every boot (`Dockerfile:28-32`). Trial seats are anonymous (`op-<uuid>`), so a page reload makes a student a different operator with an empty history (`src/server/src/server.ts:2702-2711`; `src/shared/commercial.ts:57-63`). Keep anything you need to grade under a named instructor identity.

**The installation guide's persistence line is stale.** `docs/installation.md:151-155` says "no volumes are mounted, so nothing persists." `docker-compose.yml:89-90` mounts `orbitdeck-data`. The compose file and the code writing to `/data` win; do not plan around the doc line.

**Liveness is not readiness.** `/api/health` always answers 200 `OPERATIONAL` once the listener is up, with no 503 path (`src/server/src/server.ts:1574-1585`). It will not tell you the stream caches are cold.

**One host only, as shipped.** There is no Kubernetes/Helm/Terraform in the repo. Multi-instance mode requires sticky sessions at the load balancer (`src/server/src/server.ts:1272-1277`), and `PG_URL` is write-through only — the read path is Redis and no `CREATE TABLE` for the sessions table ships, so an operator enabling Postgres must provision it (`src/server/src/server.ts:808-866`).

## Worked example: a 12-seat lab, one afternoon

Start the stack with fresh secrets (step 4), then mint the instructor seat. Because the request carries the registration secret, the server honours the `operatorId` you supply instead of minting a throwaway anonymous one (`src/server/src/server.ts:2698-2711`):

```bash
curl -s -X POST http://localhost:8080/api/auth/token \
  -H "Content-Type: application/json" \
  -d '{"operatorId":"FC-INSTR-01","role":"instructor","callsign":"INSTRUCTOR-1",
       "registrationSecret":"<your TOKEN_REGISTRATION_SECRET>"}'
```

Create a room (instructor JWT required):

```bash
curl -s -X POST http://localhost:8080/api/rooms \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{"roomId":"lab-week-3"}'
```

Run the drill, then prove persistence: record the AAR, run `docker compose restart server`, and fetch `GET /api/aar` with a token minted for `FC-INSTR-01` again. The record is still there because AARs are scoped to `ownerOperatorId` and the named id is stable across restarts (`src/server/src/server.ts:3247`). The room itself is not — the restart consumed the shutdown checkpoint, which only restores what the clean path captured. Plan the lesson around that: records survive, live seats do not.

For the procurement paperwork, see [security and procurement](security-procurement); for what an account adds over self-hosting, see [licensing and costs](licensing-costs); before students log in, read [student data privacy](student-data-privacy). And keep the frame honest in the syllabus: this platform rehearses procedures, it does not fly hardware — see [what OrbitDeck is not](what-orbitdeck-is-not).