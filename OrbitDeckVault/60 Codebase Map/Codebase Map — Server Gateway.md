---
tags: [architecture, codebase-map, security, backend]
updated: 2026-09-21
---

# Codebase Map — Server Gateway

> `src/server/src/server.ts` is a single 3,763-line Express + Socket.IO gateway: identity, room seats, RBAC relay, telemetry data plane, persistence, and metrics. Read in full 2026-09-21.

## 1 · Module purpose

It mints JWTs, owns mission-room session state, and enforces the instructor/trainee/observer boundary for anomaly injection, fault clearing and telecommand uplink. It is also the data plane for public telemetry (ESA OPS-SAT, NASA Telemanom, ESA-ADB byte-indexed CSV paging), NOAA/Celestrak live-stream caching, a demo federated-learning surface, AAR + scenario-pack persistence, and a hand-rolled Prometheus `/metrics`. It relays host-authoritative physics mirrors **without interpreting them** — relay, not simulation, is the security model.

## 2 · HTTP routes

| route | line | authz | does |
|---|---|---|---|
| `GET /api/health` | 1085 | none | liveness, session count, redis state |
| `GET /metrics` | 3616 | none | Prometheus 0.0.4, 13 families |
| `GET /.well-known/jwks.json` | 1757 | none | file/PEM-derived JWKS |
| `POST /api/auth/token` | 1847 | 20/min/IP | mint JWT; privileged role needs `TOKEN_REGISTRATION_SECRET` |
| `GET /api/admin/jwks-rotation-status` | 1817 | instructor JWT | key algo/mtime |
| `POST /api/rooms` | 1909 | instructor, 8/operator | create session + genesis journal |
| `GET /api/rooms/:roomId/journal` | 1970 | JWT + `journalReaders` | hash-chained journal |
| `GET /api/tle/:noradId` | 1253 | 10/min/IP | allowlisted TLE, Celestrak + bundled fallback |
| `GET /api/spaceweather` | 1316 | 30/min/IP | SWPC proxy, 60 s cache + single-flight |
| `GET /api/streams/{live,health,tles}` | 1105,1114,1119 | none | cached poller output |
| `GET /api/telemetry/opssat[/channels]` | 3085,3115 | none | 5000-row TTL-cached paged slice |
| `GET /api/telemetry/nasa-telemanom[/summary]` | 3136,3161 | none | 2000-row **re-stream per request**, no cache |
| `GET /api/telemetry/datasets` | 3182 | none | catalog; 4 CSV passes + sync `readdir` |
| `GET /api/telemetry/esaadb/*` | 3557,3570,3597 | none | manifest, byte-indexed page, labels |
| `GET /api/ml/models` | 3290 | none | detector catalog (`readdirSync` per request) |
| `GET /api/ml/federated/global` | 1537 | none | read-only global means |
| `POST /api/ml/federated/weightUpdate` | 1464 | JWT + role, 12/min/op | FedAvg the global store |
| `POST /api/ml/federated/roundContribution` | 1613 | JWT + room seat | per-operator contribution |
| `POST /api/ml/federated/closeRound/:roomId` | 1690 | seat + creator/host/instructor | signed FedAvg receipt |
| `GET /api/ml/federated/rounds/:roomId` | 1714 | JWT + seat | open round + receipt |
| `POST /api/ai/saraswati` | 1402 | JWT + role | **simulated** co-pilot, SSE/JSON |
| `POST/GET /api/aar`, `/:id`, `/:id/verify` | 2011,2045,2071,2262 | JWT, `ownerOperatorId` | JSONL store + cert-hash verify |
| `GET/POST /api/scenarios/packs`, `DELETE /:id` | 2174,2195,2225 | GET none; writes instructor | YAML pack CRUD + schema validation |

## 3 · Socket.IO events

Handshake: `io.use` at 2291, JWT in `handshake.auth.token`, `ALLOW_GUEST` mints `GUEST-<sockprefix>` trainees (`:2302`, production-blocked at import `:67`).

| event | line | gate |
|---|---|---|
| `join_room` | 2373 | 10/60s + `canJoinRoom` + seat |
| `inject_anomaly` | 2454 | instructor + 5/10s + seated + cap 16 |
| `clear_faults` | 2507 | instructor + 5/10s + seated |
| `telecommand_uplink` | 2541 | `authorizeCommandAction` + 5/10s + seated + live host |
| `host_state` | 2605 | 130/10s + seated + instructor/trainee + `HOST_TAKEN` |
| `host_command` | 2697 | 20/10s + `authorizeCommandAction` + seated + host live |
| `host_release` | 2769 | 10/10s + seated |
| `disconnect` | 2810 | resets 7 limiters, de-rosters, GCs empty room |

Emitted: `session_state_update` (2380), `anomaly_triggered` (2496), `anomaly_broadcast` (2499), `telecommand_executed` (2584), `mirror_state` (2668), `host_command` (2740), `error`.

## 4 · Authorization boundary

Identity is one JWT claim, `operatorId` (`:389`). Verification is centralised in `verifyAuthHeader` (`:1787`) and `io.use` (`:2309`) with pinned algorithm, issuer, audience and `maxAge` (`:182-192`). Seating is `socketRoomMap` (`:756`), treated as authoritative — `isSocketSeatedInRoom` (`:1029`) gates **every** mutating event, so a payload `roomId` cannot reach another room. RBAC is deny-by-default via `authorizeCommandAction` (`:1013`). Registration-secret comparison is constant-time (`:1805`).

Three properties of this design are worth stating plainly, because they bound what the rest of the model can guarantee:

1. **The registration secret is one global credential** (`:1082`, `:1867-1878`). Whoever holds it mints a token for *any* `operatorId` with any privileged role — including an existing instructor, which then reads their journal (`:1979`), closes their rounds (`:1696`), or deletes their packs (`:2240`). No per-identity credential, no `jti`, no revocation.
2. **Trainee minting needs no secret** (`:1867`), so every per-operator budget keyed on `claims.operatorId` is bypassable by minting fresh identities — `federatedUpdateRateLimiter` (`:1479`) and `journalReaders` growth (`:2443`).
3. **`role` is only truthiness-checked** after signature verification (`:1792`); there is no `MissionRole` enum validation, so a bogus role falls through `canJoinRoom` (`:2347`) into the trainee path.

Rate limiting is layered correctly overall: global 120/min/IP (`:329`), auth 20/min (`:338`), spaceweather 30/min (`:1308`), per-socket `RateLimiter` instances (`:343-367`) pruned by `pruneRateLimiters` (`:371`). It honestly warns that `TRUST_PROXY_HOPS>0` without `ORBITDECK_BEHIND_PROXY=true` permits X-Forwarded-For spoofing (`:145`).

## 5 · Persistence

| data | where | shape | read path |
|---|---|---|---|
| AARs | `<ORBITDECK_DATA_DIR>/aar.jsonl` | append-only envelope `{storedAt, record}` (`persistence.ts:88-100`) | **full file parse per call** (`:102-126`); `getAar` full-scans (`:149-155`); malformed lines skipped |
| Scenario packs | one `<id>.yaml` + `<id>.owner` sidecar (`:223-233`) | `storedAt` = file mtime (`:280`) | whole-directory listing (`:259-286`) |
| Sessions | `InMemorySessionStore` (`:508`) or `RedisSessionStore` (`:628`) | `serializeSession`, `journalReaders` Set→array (`:587`), 24 h `EX` (`:720`), optional PG upsert (`:727`) | read-through, 15 s freshness + in-flight dedup (`:669-704`) |
| Journals / receipts | **memory only** | `journalArchive` cap 64 (`:797`), `roundReceiptArchive` cap 64 (`:803`) | no disk |
| Federated globals | process memory (`:1454`) | — | never persisted, never reset |
| Datasets, metadata, `.joblib` | disk, read-only | mtime-cached (`:3251`, `:3321`, `:3055`) | — |

A UUID id and the `ownerOperatorId` are both server-stamped at `:2027-2031`, so a client cannot claim another operator's AAR — subject to §4 point 1.

## 6 · Conventions to follow

- Error shape: `{ error }`, plus `details: parsed.error.flatten()` on zod failures, plus a machine `code` — `ROOM_QUOTA`, `FORBIDDEN`, `NOT_IN_ROOM`, `RATE_LIMITED`, `VALIDATION_ERROR`, `HOST_TAKEN`, `NO_HOST`, `FAULTS_FULL`, `CAPACITY`, `ROOM_NOT_FOUND`, `NO_INSTRUCTOR`, `NOT_FOUND`.
- JSON-only 404/5xx contract registered **last** (`:3730-3741`) — route order is load-bearing.
- Every external shape is a module-scope zod schema; `roomId` is `min(1).max(64).regex(/^[a-zA-Z0-9-_]+$/)` everywhere.
- Vocabulary allowlists come from `src/shared/*` and are never re-declared (`:35-55`).
- Adding a socket rate limit: declare the limiter, add an `isXRateLimited` accessor (`:870-889`), **add it to `pruneRateLimiters`**, and `reset()` it in `disconnect`. The guard test does not currently catch a miss — see [[Codebase Map — Defect Register]] D-14.
- Tests reach server internals only through the single `__test__` export (`:3743`), and must freeze JWT env **before** importing the server.

## 7 · Structural constraint

`server.ts` is 3,763 lines and is declared **lead-only** by [`FLEET_OPS.md`](../../FLEET_OPS.md). Three fleet tickets sit permanently blocked behind that rule, and the split (W43) has been deferred three weeks. The ownership rule that keeps the fleet from merging-conflicting itself has become the ceiling on throughput here — see [[Codebase Map — Governance And Fleet]].

Related: [[Codebase Map — Defect Register]] D-01 … D-08, [[Codebase Map — Testing And Gates]] §5.
