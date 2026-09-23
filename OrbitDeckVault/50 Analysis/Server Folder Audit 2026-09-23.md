---
title: "Server Folder Audit — src/server (F6)"
date: 2026-09-23
verified_at_commit: 52824ac223b79dc8e879d6ddf34e040b503adb2d
tags: [audit, codebase-map, server]
scope: "src/server/ — Express + Socket.IO gateway: rooms/seats/RBAC, host relay, telemetry proxy, AAR + scenario-pack persistence, RS256 federated rounds, JWT (jti revocation), /metrics"
prior_audits_note: >
  Prior audits "ISSUES_CATALOG_v4_2026-09-17.md" (SEC-01..10, QL-01, PERF-04) and
  "COMPREHENSIVE_ANALYSIS_2026-09-17.md" (BUG-07, SEC-11..19, PERF-13) exist at the
  repo root and were re-verified item-by-item against HEAD 52824ac before citation.
  Fixed since those passes: SEC-01/02/03/04/06/07/08/09/10, PERF-04, and the
  Wave-38 mint budget / jti revocation / per-identity credential work — all
  excluded from the open-issue list and recorded in the re-verification ledger
  (§1.6). Every finding below was re-derived from source with file:line.
---

# Server Folder Audit 2026-09-23 (F6: src/server)

Read-only audit against HEAD `52824ac`. Test suite re-run during this audit: **32 files / 381 tests, all passing** (36.99 s, exit 0).

**Scope correction:** the brief cited `server.ts ~17.8k lines`. The lead file `src/server/src/server.ts` is **4,054 LOC** (the only `server.ts` in the tree, verified by find). Total source under `src/server/src` is ~4,965 LOC (server.ts 4,054 + persistence.ts 458 + rateLimiter.ts 138 + streams/ 315). The 17.8k figure does not exist at this commit — the monolith finding (QL-01) stands, but at ~4k lines, not ~18k.

## Folder map (verified at 52824ac)

| File | LOC | Role |
|---|---|---|
| src/server/src/server.ts | 4054 | Single-file gateway: REST routes, all socket handlers, auth, rooms, journals, federated rounds, telemetry, metrics, shutdown |
| src/server/src/persistence.ts | 458 | JSONL AAR store, scenario-pack files + owner sidecars, federated store, credential registry; serialized promise queue |
| src/server/src/rateLimiter.ts | 138 | Sliding-window per-key limiter (LRU maxKeys, prune, rejection counters) |
| src/server/src/streams/liveStreams.ts | 229 | NOAA SWPC / CelesTrak polling caches (1 min–2 h cadence) |
| src/server/src/streams/spaceWeatherParser.ts | 86 | Canonical NOAA parsers (shared with web) |
| src/server/package.json / tsconfig / vitest.config | — | ESM NodeNext; vitest forks, serial files, 15 s timeout / 60 s hook |
| src/server/k6-load.js | 278 | Real Socket.IO-framing k6 load script (hand-rolled EIO frames) |
| src/server/tests/ | 32 files | 381 tests (full-green rerun this audit) |
| src/server/keys/ | — | RS256 pair; `jwt_private.pem` NOT git-tracked (verified `git ls-files`), public key + jwks.json are |
| src/server/.env | — | Untracked; gitignored (`src/server/.env`, .gitignore:16) |

---

# 1. Issues & Required Fixes

Severity **H/M/L**, priority **P0–P3**, effort **d** = dev-days / **h** = hours.

## 1.1 Bugs

### B-1 — AAR list pagination applied BEFORE the owner filter
- **Location:** `server.ts:2313-2323` — `listAars(limit, offset)` slices the newest-first window, THEN `.filter(e => e.record.ownerOperatorId === claims.operatorId)`.
- **Repro:** operator A posts 60 new AARs; operator B (1 older record) calls `GET /api/aar` → default limit 50 covers only A's records → `aars: []`, `returned: 0`, while `total` reports the store-wide count. B's record is reachable only by guessing offsets; pages silently shrink or empty despite records existing.
- **Expected vs actual:** owner-scoped pagination must slice after filtering (or use an owner index). **M · P2 · 0.5 d · none · next sprint.**

### B-2 — `POST /api/ai/saraswati` with JSON body `null` + valid JWT crashes the process
- **Location:** `server.ts:1537` (`const { query, stateSnapshot } = req.body as {...}`) inside an **async** handler. `express.json()` parses a literal `null` body to `null`; destructuring `null` throws inside the async handler → rejected promise → Express 4 does not catch it. No `process.on('unhandledRejection')` exists anywhere in server.ts (grep-verified) → Node ≥15 default kills the process.
- **Repro:** mint any trainee token (POST /api/auth/token is free), then `POST /api/ai/saraswati` with `Content-Type: application/json` and body `null`.
- **Expected vs actual:** 400 JSON; actual: process exit — DoS on an endpoint gated only by a freely-mintable token.
- **H · P1 · 1 h · none · before next demo.** Same pass: `POST /api/ml/federated/weightUpdate` (`:1623`) and `roundContribution` (`:1771`) also destructure `req.body` unguarded, but they are **sync** handlers → TypeError lands in the error middleware → 500 instead of 400. Fix with `req.body ?? {}` or zod.

### B-3 — `GET /api/telemetry/esaadb/:channel` open failure still crashes the process (BUG-07 residual)
- **Location:** `readEsaAdbLines` awaits `fs.promises.open(filePath, 'r')` at `server.ts:3763` with no try/catch; called from the async route `server.ts:3843-3867` (no route-level guard). `fs.existsSync` (`:3848`) passes, then the file becomes unreadable/vanishes → `open` rejects → unhandled rejection → process exit. The 2026-09-17 analysis flagged this at the old sync-read site; the sync carve-out was fixed (index build is guarded via `getEsaAdbIndex`'s `.catch`) but the async read path never got the guard.
- **Repro:** request a channel once (index built), `chmod 000` the channel CSV, request again.
- **Expected vs actual:** 503 JSON; actual: gateway dies. **H · P1 · 1 h · none · this week.** Systemic close = enhancement E-3.

### B-4 — Out-of-order PG upserts can persist stale room state across instances
- **Location:** `server.ts:775-790` — `RedisSessionStore.set()` fires `redis.set(...)` and `pool.query('INSERT ... ON CONFLICT (room_id) DO UPDATE')` without awaiting or sequencing. Concurrent upserts for one `room_id` can complete out of order → older snapshot wins `DO UPDATE` → durable PG copy diverges (Redis SETs are ordered per client; PG queries are not).
- **Expected vs actual:** durable copy converges to newest snapshot; actual: silent last-completer-wins race. **M · P2 · 0.5-1 d (per-room chain or version column) · next sprint.**

### B-5 — Graceful shutdown does not drain persistence backends
- **Location:** `server.ts:4039-4050`. Chain: `io.close(cb → server.close(cb → closePersistenceResources(); process.exit(0)))` + `setTimeout(() => process.exit(1), 8000).unref()`.
- **Verified facts:** (a) socket.io v4 `Server.close(fn)` already closes `this.httpServer` (verified in `node_modules/socket.io/dist/index.js:501`) — the nested `server.close(cb)` re-closes the same server, so its callback either receives `ERR_SERVER_NOT_RUNNING` or never meaningfully runs; the "Closing persistence backends..." branch is broken by construction. (b) Even when reached, `closePersistenceResources()` (`:4026-4037`) is fire-and-forget (`void` promises, never awaited) and `process.exit(0)` follows immediately — Redis `quit()` and PG `end()` get no drain window, so the last in-flight `set()` writes of active rooms are dropped. (c) The 8 s watchdog is `unref()`'d and forces exit code 1 only on stall.
- **Expected vs actual:** D-21 comments claim an 8 s drain window; actual: sockets close cleanly, persistence writes are not drained, and the happy path can exit without closing Redis/PG. **M · P1 · 0.5 d · none · this week** (simplest: `io.close(() => { await closePersistenceResources(); ... })`, drop the nested `server.close`).

### B-6 — Any instructor can seat and take over another instructor's room
- **Location:** `canJoinRoom` instructor branch `server.ts:2554-2558` checks only `session.instructorSocketId` (seat busy?) — it never compares `session.createdBy` to the joining operatorId. A foreign instructor JWT joins a created-but-unseated room, then `journalReaders.add(...)` at `:2657` grants journal/federated-round rights and they inherit inject/clear/closeRound authority (`:2668-2716`, `:1842-1863`).
- **Repro:** instructor X creates a room, disconnects; instructor Y joins the same roomId → full control, journal reads, round close. Room isolation holds for trainees (NO_INSTRUCTOR gate, `:2561`) but not between instructor identities.
- **Expected vs actual:** room ownership (SEC-04 style) should require `createdBy === operatorId` or an explicit invite. **H · P1 · 0.5-1 d · ownership policy decision · this week.** (Creator re-join via seat-match already works.)

### B-7 — SSE echo of unbounded `stateSnapshot` (folder note; fold into B-2 fix)
- **Location:** `server.ts:1537-1555` — `stateSnapshot` accepted up to the 16 kb parser limit and echoed into SSE framing. **L · P3 · 0.25 d · with B-2.**

## 1.2 Performance

### PERF-1 — Journal write amplification: full-session re-serialization per mutation (O(n²) over a session)
- **Location:** every `journalRoomEvent` ends in `persistSession` (`server.ts:543`), and `serializeSession` (`:648-650`) `JSON.stringify`s the ENTIRE RoomSession — journal up to 10,000 events + 7,200 mirror samples (`:479`, `:2232`). `RedisSessionStore.set()` ships that whole payload to Redis (24 h TTL) AND re-upserts it into PG on every mutation (`:781-788`). Mirror sampling persists only at 1 Hz (`:2892-2908`) — good — but per-EVENT writes alone grow to multi-hundred-KB serializations; total serialized bytes over a session are O(n²) (a 5,000-event journal ≈ 5,000 × ~250 KB ≈ 1.2 GB CPU-side JSON work + network per room).
- **Assessment asked for (10 Hz telemetry):** per-mirror writes are already throttled to the 1 Hz gate; the residual cost is per-EVENT snapshot writes and the growing snapshot size. **M · P2 · 1-2 d (append-only WAL + periodic snapshot; `journalSeq` already orders the chain) · with E-2 · sprint 2.**

### PERF-2 — AAR store: unbounded file, full re-parse on every read (SEC-13 residual)
- **Location:** `persistence.ts:120-173` — `readAllAars` re-reads and re-parses the entire `aar.jsonl` for every `GET /api/aar`, `GET /api/aar/:id` and `/verify`. No size cap, rotation, or index. **M · P2 · 1 d (owner+id index or SQLite; see E-1) · sprint 2.**

### PERF-3 — Synchronous FS on request paths
- **Location:** `fs.existsSync` at `server.ts:3848` (esaadb channel), `:3872` (labels); `readdirSync` inside 30 s TTL caches at `:3331-3336` and `:3345-3349`; `readFileSync(keys/jwks.json)` per request at `:1915`; `statSync` at `:1991`. Small individually, but on the request path. **L · P3 · 0.5 d · fold into monolith split.**

### PERF-4 — Cold-cache row counts scan 18 MB on the main thread
- **Location:** `getFastCsvTotalRows` `server.ts:3131-3162` counts newlines in a 1 MiB `binary` stream — tens of ms of main-thread CPU per cold mtime. Pre-warmed at boot (`:3295-3298`) but re-runs on dataset mtime change. **L · P3 · 0.5 d (worker thread or size estimation) · whenever.**

### PERF-5 — 4,054-line monolith (QL-01 open)
- **Location:** `server.ts` whole file; `__test__` exports ~80 internals (`:4016`) to keep 32 test files afloat. Maintainability, not a runtime hot spot. **M · P2 · 2-3 d decomposition (see E-5 map) · sprint 2-3.**

### PERF-6 — No per-IP socket handshake limiter; relays byte-capped only by socket.io's default 1 MB
- **Location:** `Server` options `server.ts:970-981` set no `maxHttpBufferSize`; handshake (`:2502-2531`) has no connection-rate budget. `HostStateSchema` (`:1129-1133`) accepts `state: z.record(z.string(), z.unknown())` with no byte cap — a ~1 MB mirror relayed to 16 seats at ≤13 Hz worst case. Rate limits cover frequency, not bytes. **M · P2 · 1 d (set maxHttpBufferSize ~128 kb; validate mirror payload ≤ ~256 kb) · sprint 2.**

## 1.3 Security

### SEC-open-1 — `/metrics` is anonymous
- **Location:** `server.ts:3889` — no auth. Discloses session/socket counts, rejection rates, event-loop lag, RSS, cache ages (SEC-12, still open). **M · P2 · 0.5 h (scrape-token bearer or admin-only) · monitoring config · before external deployment.**

### SEC-open-2 — `GET /api/scenarios/packs` anonymous and ships raw instructor YAML
- **Location:** `server.ts:2375-2398` — a comment documents the exposure as intentional (logged-out app boot), but intent is not closure: instructor-authored fault routing/thresholds are enumerable by any caller (SEC-11). Either accept with a written risk note, or split public metadata from private raw YAML. **M · P2 · 0.5-1 d · product decision · week 1.**

### SEC-open-3 — X-Forwarded-For spoofing remains fail-open by default
- **Location:** `server.ts:152-162` — `TRUST_PROXY_HOPS` defaults to 1; direct exposures get only a `log.warn` unless `TRUST_PROXY_HOPS=0` is set. docker-compose sets `ORBITDECK_BEHIND_PROXY: "true"`, but bare `npm start` keeps spoofable per-IP limiter buckets (SEC-15, mitigated-by-config only). **M · P2 · 1 h (fail-closed in production without explicit topology) · week 1.**

### SEC-open-4 — Revocation and credentials are per-instance in-memory (multi-instance gap)
- **Location:** `revokedTokenIds` (`server.ts:1196-1204`) and `operatorCredentials` (`:1181-1182`; file-backed at `persistence.ts:446-457` but loaded once at boot). With the Redis adapter enabled, a revoke on instance A does not block handshakes on instance B for up to 90 m. **M · P2 · Redis-backed revocation (see §3) or runbook statement · with multi-instance work.**

### SEC-open-5 — Any instructor can rotate/revoke ANY registered identity
- **Location:** register/rotate `server.ts:2087-2126` and revoke `:2135-2162` require only an instructor JWT — no ownership constraint. Policy gap; pair with B-6 for a coherent instructor-authority policy. **L · P3 · policy · 0.5 d if scoping chosen · week 2.**

### SEC-open-6 — Bootstrap secret can still mint NEW instructor identities forever
- **Location:** `server.ts:2043-2056` and `:2096-2109`. Documented D-03 trade-off (registered names reject the secret), but the shared secret keeps unbounded ability to create/register fresh names. Recommend a one-time bootstrap flag + audit-log the secret path. **M · P2 · 0.5 d · auth policy · week 2.**

### SEC-open-7 — 503 responses leak absolute server paths
- **Location:** `server.ts:3362` — `path: OPS_SAT_CSV` in an anonymous 503 body (SEC-19 residual). **L · P3 · 0.25 h · with B-3 pass.**

### SEC-open-8 — `journalReaders` membership is never pruned on seat departure
- **Location:** join adds readers (`server.ts:2657`); disconnect removes seats but not readers. A departed operatorId retains journal READ until room teardown (bounded by 90 m token + room lifetime). Document or prune on disconnect once rejoin semantics are pinned. **L · P3 · note.**

### SEC-open-9 — Trainee seat squatting in rooms with guessable ids
- **Location:** `server.ts:2560-2567` — any valid (freely mintable) trainee token joins any existing room with a live instructor and <16 trainees. Existing mitigations: mint budget 10/10 min/IP (`:394`) and join budget 10/60 s/socket (`:364`). Consider invite codes or allowed-operator lists for sensitive rooms. **L · P3 · product decision · week 3.**

## 1.6 Verified-fixed security ledger (excluded from the open list — re-verified this audit)

- **SEC-01 operatorId spoofing → FIXED.** Server-minted `randomUUID` unless secret/credential-authenticated (`server.ts:2015-2070`; tests/sec01OperatorIdSpoofing.test.ts). SRV-H1: client `role` removed from join payload, role always from JWT (`:1031-1037`, `:2598`).
- **SEC-02 relay authorization → FIXED.** Deny-by-default `authorizeCommandAction` on `telecommand_uplink` (`:2763`) and `host_command` (`:2936`); observer cannot host (`:2848`); hostRelay.test.ts covers the matrix.
- **SEC-03 membership → FIXED.** `isSocketSeatedInRoom` on inject/clear/uplink (`:2693`, `:2744`, `:2784`); host relays derive roomId from `socketRoomMap`, never the payload (`:2831`, `:2941`, `:2999`).
- **SEC-04 host ownership → FIXED.** Live-host guard `HOST_TAKEN` (`:2861-2864`), release on disconnect (`:3048-3051`), explicit `host_release` (`:2984-3020`).
- **SEC-06 guest-in-prod → FIXED.** Boot throw (`:60-63`).
- **SEC-07 AAR owner scoping → FIXED.** Server stamp (`:2291-2295`), list filter (`:2320`), foreign-id 404 incl. `/verify` (`:2339-2344`, `:2479-2483`) + s2Hygiene cross-owner tests. Residuals: B-1, PERF-2.
- **SEC-08 limiter lifecycle → FIXED.** `PRUNED_RATE_LIMITERS` array (`:398-417`), reset on disconnect, maxKeys on insertion (rateLimiter.ts:77-90).
- **SEC-09 token context → FIXED.** issuer/audience/maxAge pinned (`:183-206`); jti revocation (`:1196-1204`; checked `:1946`, `:2523`). Residual: SEC-open-4 multi-instance.
- **SEC-10 identity randomness → FIXED.** `randomUUID()` (`:2067-2070`).
- **Wave-38 mint budget → FIXED.** `tokenMintRateLimiter` 10/10 min/IP (`:394`, `:2004`).
- **PERF-04 sync ESA-ADB IO → FIXED.** async 1 MiB `fd.read` loops (`:3634-3694`).

## Targeted assessments (the four asked-for checks)

1. **Client-supplied host/role claims:** FIXED. Role derives exclusively from the verified JWT in every socket handler; host seat claims (`hostedBy`) use the JWT operatorId and are live-host-guarded. Residual: the instructor JOIN path does not check `createdBy` (B-6), so a *different* instructor identity can still take an unseated room.
2. **AAR reads owner-scoped NOW:** YES — stamped server-side, filtered on list, foreign reads/verify return 404. Residuals: pagination-before-filter (B-1) and O(file) full re-parse per request (PERF-2).
3. **Persistence write amplification at 10 Hz telemetry:** the mirror stream itself persists only at the 1 Hz sample gate (`:2892-2908`), so 10 Hz is not written through directly. The real amplification is per-EVENT full-session snapshot writes (Redis SET + PG upsert of the whole journal on every join/inject/clear/uplink/host event) = O(n²) total serialization over a session (PERF-1).
4. **Graceful shutdown:** sockets/HTTP close cleanly, but persistence is not drained — nested `server.close` after `io.close` is redundant (socket.io v4 closes the http server itself), and `closePersistenceResources` is fire-and-forget before an immediate `process.exit(0)` (B-5).

## 1.4 Code quality / architecture / tech debt

- **QL-1 (monolith):** 4,054-line single file; split map in E-5. P2, 2-3 d.
- **QL-2 (test-only export bag):** `__test__` at `server.ts:4016` exports ~80 symbols — disappears with the split.
- **QL-3 (unqueued config writes):** `saveFederatedStore`/`saveOperatorCredentials` (`persistence.ts:424-426`, `:456-457`) fire unqueued `writeFile`s — concurrent writes to `federated-global.json` can interleave/corrupt; the loader silently falls back to seeds. **L · P3 · 0.5 d (route through the store queue) · sprint 3.**
- **QL-4 (zod gaps):** `TelecommandSchema.parameters` values are `z.unknown()` (nested objects relay raw); several REST routes skip zod (`weightUpdate`, `roundContribution`, `saraswati`). Fold into the B-2 pass.
- **QL-5 (CORS methods incomplete):** `cors({ methods: ['GET','POST'] })` (`server.ts:268`) while `DELETE /api/scenarios/packs/:id` exists and the web client calls it (`scenarioPackService.ts:111`). Latent today because the SPA is same-origin (relative `/api` behind Vite/nginx); breaks if the SPA ever ships from another origin. **L · P3 · 5 min (add DELETE) · next sprint.**
- **QL-6 (archive caps are counts, not bytes):** journal archive 64 × up-to-10k-event journals (`:875-899`) — byte-unbounded (PERF-13 residual). **L · P3 · note.**

## 1.5 Architecture: monolith split plan (concrete)

Mirrors the 2026-09-17 recommendation, adjusted to current imports:
1. `config.ts` — zod/env parsing: keys, JWT, origins, proxy hops, quotas (`:112-220`).
2. `observability.ts` — metrics registries + /metrics renderer (`:281-418`, `:3883-3977`).
3. `auth.ts` — verifyAuthHeader, credential registry, revocation, secretEqual (`:1170-1204`, `:1939-1968`).
4. `sessions.ts` — SessionStore, Redis/PG backends, serialization, GC (`:559-967`).
5. `routes/` — auth, rooms+aar+packs, federated, telemetry, streams, tle, ml (`:1206-2500`, `:3086-3881`).
6. `sockets/` — one module per handler (join, inject/clear/uplink, host relays, disconnect) (`:2502-3084`).
7. `app.ts` — `createApp(deps)` composition + shutdown (`:3969-4054`).
Migrate in that order; each step moves its matching test file. 2-3 d total.

---

# 2. Enhancements & Modifications

- **E-1 — Indexed AAR storage (kills B-1 + PERF-2 together):** keep JSONL appends; add an mtime-keyed owner→id in-memory index, or move to SQLite with an `owner_id` column. list/get become O(owner records) and pagination runs post-filter. Trade-off: a new dep (better-sqlite3) or index-sync code.
- **E-2 — Append-only journal WAL + periodic snapshot:** persist journal entries as deltas (the `journalSeq` chain already orders them); snapshot every N events / 30 s. Converts PERF-1's O(n²) into O(n); replay merges on `seq` (the verifier already merges on it). Trade-off: replay-on-hydrate complexity.
- **E-3 — Async-route + process-level crash guards:** add `unhandledRejection`/`uncaughtException` handlers (log loudly, exit for the supervisor to restart) or an async wrapper middleware. Systemically closes the B-2/B-3 class. Trade-off: must not swallow — exit, don't continue.
- **E-4 — Tighten socket transport:** set `maxHttpBufferSize` (~128 kb) and byte-cap `host_state.state`/`alarms` in zod. Bounds relay amplification (PERF-6). Trade-off: needs a legit mirror-size survey first.
- **E-5 — Module split** (see §1.5).
- **E-6 — Metrics ergonomics:** precompute `injectAlarmLatencySamples` quantiles on push (drop the 3× re-sort per scrape at `:296-306`), add per-route latency histograms, Redis/PG health gauges, per-room journal-size gauge. Cheap; opens Grafana doors.
- **E-7 — `/readyz` + `/healthz` split:** readiness probes Redis, PG, dataset dirs; keep `/api/health` for liveness.
- **E-8 — Per-instructor pack quota (SEC-17):** count/byte cap on `scenario-packs/` keyed by `createdBy` (owner sidecars already exist). 0.5 d.
- **E-9 — Scrape-token /metrics:** anonymous locally; require `Authorization: Bearer <scrape token>` when `METRICS_SCRAPE_TOKEN` is set.
- **E-10 — Shutdown drain (part of B-5):** stop accepting → `io.close` → await store flush (ioredis `quit()` awaits pending; PG `end()`) → exit.

---

# 3. Advanced Features

1. **Redis-backed revocation + credential registry (multi-instance):** move `revokedTokenIds` to a Redis SET with TTL = token lifetime and the credential registry to Redis (or reload-on-read) — closes SEC-open-4 and makes day-2 ops correct across nodes. M (2-3 d).
2. **Rooms without sticky sessions:** the W44 read-through store converges lazily (15 s TTL), but handshakes and REST round state (`openRounds`/`closedRoundReceipts` — process-memory at `server.ts:1700-1705`) still require LB stickiness. Options: session-affinity-aware rooms via the adapter, or move round state into the session document (it already round-trips). L (4-6 d).
3. **Persistent rooms/journals:** stream the E-2 WAL into the JSONL store — rooms and journals survive restarts fully (today only optional Redis/PG session snapshots persist). M (2-3 d after E-2).
4. **Operator session recording:** the journal already records events + 1 Hz mirror samples; add `/api/rooms/:id/replay` that deterministically re-emits the chain for debriefing and exports into the AAR pipeline. M (2-3 d).
5. **Cross-instance federated rounds:** publish round contributions over the Redis adapter so `closeRound` works from any node. S after #2.

---

# 4. New Additions

1. **Yamcs/OpenC3 ingest endpoint:** `POST /api/ingest/yamcs` (or WS bridge) accepting TM packets (CCSDS/USP) with signature validation, feeding room telemetry channels — the "train on yesterday's real pass" capability. M-L (5-8 d); pairs with the CCSDS inspector tooling.
2. **S3-backed AAR storage:** one object per record + index manifest — retention, cross-process sharing, signed-URL certificates (fits the cert-PDF flow at `persistence.ts:180-193`). M (3-4 d); keep local JSONL as fallback.
3. **Prometheus depth:** process metrics (heap/GC), per-route latency, Redis/PG health, AAR volume, per-limiter key counts (`RateLimiter.size()` exists) + a Grafana dashboard JSON in `deploy/`. S (1-2 d).
4. **Space-Track credentialed TLE:** extend the `ALLOWED_NORAD_IDS` pattern (`server.ts:1279-1286`) with an authenticated Space-Track client for arbitrary catalog ids (instructor-gated). M (2-3 d).
5. **CCSDS frame-replay proxy:** accept pass archives and re-serve via the existing byte-index machinery (`server.ts:3614-3794`) — the strongest infra already in the file. M (3-4 d).

---

# 5. Verification & Testing

## What the 32 files cover (all 381 tests green at HEAD, rerun this audit)

| Area | Files | Notes |
|---|---|---|
| Auth / JWT | jwt, authNegative, authorization, operatorCredentials, sec01OperatorIdSpoofing | RS256/HS256, negative paths, per-identity credentials, spoof rejection |
| Rooms & sockets | rooms, socketHandlers (88), gateCodes, wave13RoleGates | join gates, error-code matrix, role gates |
| Host relay | hostRelay (81), liveStreams | seat claim/HOST_TAKEN, relay RBAC, release, rate caps — strongest single area |
| Rate limiting | rateLimiter (73), rateLimiterDepth (69), sec08LimiterPrune | LRU eviction, prune coverage, rejection metrics |
| Persistence | aar (24), persistenceDepth (38), scenarioPacks (50), s2Hygiene (33), federatedStorePersistence, redisReadThrough, journalParamCaps, missionJournal | AAR + pack ownership, queue semantics, JSONL, Redis read-through (injected client) |
| Federated rounds | federatedRounds, federatedRoundsDepth | round lifecycle, RS256 receipts |
| Shared-contract depth | commandVocabularyDepth, faultNamesDepth, scenarioSchemaDepth | drift guards against `src/shared` |
| Telemetry/TLE/metrics | telemetryRoutes, esaAdbIndex (24), tleRoute (26), metrics (25), streams (75) | byte-offset scanner hooks, fallback honesty, metric lines, parser canonicals |

## Gaps (none of these gate CI today)

- **No coverage enforcement:** `vitest.config.ts` has no coverage block; the "80%+" aspiration is unmeasured. Add `@vitest/coverage-v8` with thresholds (suggest ≥70% lines) as a hard CI gate.
- **Load/soak is orphaned:** `k6-load.js` is a correct rewrite (real Socket.IO framing, honest metrics) but is unreferenced — no npm script, no CI job, no stored baselines. Wire a smoke lane (non-blocking → blocking on budget breach).
- **No chaos/TLS/multi-instance tests:** no SIGTERM/SIGINT shutdown test (B-5 would have been caught); no test that Redis/PG close cleanly; redisReadThrough covers store logic with an injected client but no real-Redis integration; no two-instance convergence test; TLS terminates at nginx and is untested.
- **No security-negative automation:** no handshake-flood test, no oversized-mirror test, no XFF-spoof test, no cross-origin CORS matrix.
- **No property-based tests:** zod schemas (scenario DSL, room payloads) are exercised by example, not by `fast-check`.
- **Specific untested semantics:** AAR pagination-after-filter (B-1), `body: null` on async routes (B-2), asset-deletion crash windows (B-3), revocation cross-instance (SEC-open-4), `aarCanonicalization` hash drift is covered by aar.test but only server-side.

---

# Beyond the requested categories

- **Brief-vs-tree discrepancy:** the audit brief's "17.8k-line server.ts" matches nothing at HEAD — the file is 4,054 lines, and the whole `src/server` folder is ~14k lines including tests (source ~5k). The line-count premise of the monolith critique is overstated, but QL-01 stands at ~4k.
- **Evidence governance:** all file:line anchors in this document were read from HEAD `52824ac` during this audit; runtime claims (B-2, B-3) are code-path certainties but were not live-crashed against a running server (read-only audit — do reproduce in isolation before citing severity numbers).
- **Operational readiness:** no AAR backup/rotation, no restore drill, no data-deletion procedure for `data/` (AARs, credentials, packs) — define before hosting customer records; `credentials.json` holds live credential hashes and has no backup story.
- **Prior-audit reconciliation:** SEC-01..10 (v4 catalog) and the comprehensive-list BUG-07/SEC-11..19/PERF-13 items are individually tracked in §1.3/§1.6 above. The two reconciliations disagree on SEC-15 only: the v4 catalog could not reconcile it, the comprehensive list described it — this audit re-derived it from `server.ts:152-162` and finds it mitigated-by-config, open-by-default.