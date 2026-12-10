# `src/server/src/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/server/src/` (12 source files, 73 test files, 7,698 LOC total)
**Audit basis:** full read of all server modules: `server.ts` (4,457 LOC), `persistence.ts` (777 LOC), `rateLimiter.ts` (214 LOC), `rateLimiting.ts` (195 LOC), `routes/telemetry.ts` (973 LOC), `routes/metrics.ts` (238 LOC), `streams/liveStreams.ts` (563 LOC), `streams/spaceWeatherParser.ts` (156 LOC), `observability.ts`, `logger.ts`, `paths.ts`, `util.ts`.
**Test suite:** 73 test files, 724 tests, 0 failures.
**Date:** 2026-10-15

---

## PART 1 — Issues & Required Fixes

### SRV-01 · Monolithic `server.ts` (4,457 LOC) hinders maintainability and modular team development
**Category:** Architectural / code maintainability
**Severity:** **High** | **Priority:** **P1** | **Effort:** 2–3 days | **Dependencies:** None
**Reproduction / evidence:** `src/server/src/server.ts` is 4,457 lines. It bundles:
1. Express app initialization, Helmet, CORS, and request-ID middleware (lines 1–380)
2. JWT RS256/HS256 key loading, verification, and JWKS handler (lines 170–245, 2560–2590)
3. Session store abstraction (`InMemorySessionStore` and `RedisSessionStore` with WAL) (lines 640–1085)
4. Socket.IO connection and 7 event handlers (`join_room`, `inject_anomaly`, `clear_faults`, `telecommand_uplink`, `host_state`, `host_command`, `host_release`, `disconnect`) (lines 1310–1550, 3615–4175)
5. REST endpoints: `/api/health`, `/api/spaceweather`, `/api/tle/:noradId`, `/api/ai/saraswati`, `/api/ml/federated/*`, `/api/rooms/*`, `/api/aar/*`, `/api/scenarios/packs/*`, `/api/auth/*` (lines 1600–3500)
6. Background cron sweeps and graceful shutdown handlers (lines 4300–4454)

While `routes/telemetry.ts` and `routes/metrics.ts` were cleanly extracted during W59/ISS-08, the remaining REST routes and socket handlers remain inlined.
**Expected:** Standard separation into modular route and socket controllers (`routes/auth.ts`, `routes/rooms.ts`, `routes/aar.ts`, `routes/federated.ts`, `sockets/roomHandlers.ts`).
**Actual:** All remaining endpoints and socket logic live in a single 4,457-line file.
**Measurable impact:** Increased risk of git merge conflicts during multi-developer sprints, high cognitive load, and elevated test execution time.
**Fix:** Extract route registration modules matching the established `registerTelemetryRoutes` pattern:
- `src/server/src/routes/auth.ts`
- `src/server/src/routes/rooms.ts`
- `src/server/src/routes/aar.ts`
- `src/server/src/routes/federated.ts`
- `src/server/src/sockets/socketHandlers.ts`

---

### SRV-02 · Unsalted single-round SHA-256 for operator credential storage
**Category:** Security / cryptographic baseline compliance
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 3–4 hours | **Dependencies:** None
**Reproduction / evidence:** `server.ts:1584-1586`:
```ts
function hashCredential(credential: string): string {
  return createHash('sha256').update(`orbitdeck-cred:${credential}`).digest('hex');
}
```
The hash uses a static prefix (`orbitdeck-cred:`) with no per-credential salt and single-round SHA-256.
While generated credentials currently possess 244 bits of entropy (`cred-${randomUUID()}${randomUUID()}`), for defense, government, and institutional aerospace compliance (NIST SP 800-63B, OWASP ASVS), storing credentials with single-round unsalted SHA-256 fails formal compliance checks that mandate iterative salted KDFs (PBKDF2 with >= 600,000 rounds, scrypt, or argon2id).
**Expected:** Salted iterative key derivation function for credential storage.
**Actual:** Unsalted single-round SHA-256.
**Fix:** Implement standard `scrypt` or `pbkdf2` hashing with random 16-byte salt:
```ts
function hashCredential(credential: string, salt: string): string {
  return scryptSync(credential, salt, 64).toString('hex');
}
```
Support automatic transparent migration from legacy `sha256` records on authentication.

---

### SRV-03 · In-memory rate limiting state bypass in clustered deployments
**Category:** Security / horizontal scalability
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1–2 days | **Dependencies:** Redis
**Reproduction / evidence:** `rateLimiter.ts` stores sliding-window timestamps in a local in-memory JavaScript Map:
```ts
private map = new Map<string, number[]>();
```
In a horizontally-scaled multi-container deployment behind a round-robin load balancer without IP-sticky routing, an attacker or flood script can distribute requests across N instances, effectively multiplying their rate limit budget by N.
**Expected:** Clustered instances share rate limit state via Redis.
**Actual:** Rate limit state is strictly process-local.
**Fix:** Provide a Redis-backed sliding log implementation (`RedisRateLimiter`) using sorted sets (`ZADD` / `ZREMRANGEBYSCORE` / `ZCARD`) enabled when `REDIS_URL` is set, with graceful fallback to `RateLimiter` when Redis is absent.

---

### SRV-04 · Fail-open unmigrated PostgreSQL integration
**Category:** Reliability / technical debt
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1–2 days | **Dependencies:** PostgreSQL
**Reproduction / evidence:** `server.ts:929`:
```ts
if (process.env.PG_URL) {
  const pool = getPgPool();
  pool.query('INSERT INTO sessions (room_id, payload) VALUES ($1,$2) ON CONFLICT (room_id) DO UPDATE SET payload=$2', [id, serializeSession(s)]).catch(()=>{});
}
```
The SQL query silently catches and ignores all errors (`.catch(()=>{})`). There are no table creation scripts, no migration runner, and no database health verification on `/api/health`.
**Expected:** Database operations log errors, execute against versioned schemas, and surface connection status in health probes.
**Actual:** Raw fail-open SQL queries with no schema lifecycle management.
**Fix:** Introduce lightweight migrations (e.g. Drizzle or Kysely) and include database ping in `/api/health`.

---

### SRV-05 · Background polling in `liveStreams.ts` lacks exponential backoff on sustained outages
**Category:** Operational resilience / external API stewardship
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 2–3 hours | **Dependencies:** None
**Reproduction / evidence:** `liveStreams.ts:180-260`: `pollKp()`, `pollXray()`, and `pollSolarWind()` run on strict 60s intervals. If NOAA SWPC experiences a multi-hour downtime, the server continues polling every 60 seconds without backoff. (Note: the user-facing `/api/spaceweather` endpoint *does* implement backoff, but the background `liveStreams` worker does not).
**Expected:** Background pollers double their sleep interval during sustained upstream failure up to a cap (e.g. 10 minutes), resetting to 60s upon first successful fetch.
**Actual:** Constant-rate background polling regardless of consecutive failure count.
**Fix:** Implement exponential backoff in `liveStreams.ts` pollers on consecutive HTTP errors or timeouts.

---

## PART 2 — Enhancements & Modifications

### ENH-SRV-01 · Modularize `server.ts` into Domain-Driven Route Modules
- **Approach:** Extract remaining routes from `server.ts` into:
  - `src/server/src/routes/auth.ts` (token minting, registration, revocation, JWKS)
  - `src/server/src/routes/rooms.ts` (room creation, handover, journal reads)
  - `src/server/src/routes/aar.ts` (AAR persistence and certificate verification)
  - `src/server/src/routes/federated.ts` (federated weights, round accounting)
  - `src/server/src/sockets/socketHandlers.ts` (all Socket.IO event registrations)
- **Benefit:** Reduces `server.ts` from 4,457 to < 500 lines; enables clean parallel feature development.
- **Effort:** 2–3 days.

### ENH-SRV-02 · Distributed Rate Limiting via Redis Sliding Log
- **Approach:** Add `RedisRateLimiter` using Redis pipeline (`ZREMRANGEBYSCORE` + `ZADD` + `ZCARD` + `EXPIRE`).
- **Benefit:** Guarantees strict global rate limit enforcement across any number of clustered gateway containers.
- **Effort:** 1–2 days.

### ENH-SRV-03 · Salted Password/Credential KDF Migration
- **Approach:** Implement `scrypt` hashing with versioned credential formats (`v2$<salt>$<hash>`). Verify both v1 (SHA-256) and v2 formats during authentication.
- **Benefit:** Enterprise compliance (NIST SP 800-63B, OWASP ASVS).
- **Effort:** 3–4 hours.

---

## PART 3 — Advanced Features

### ADV-SRV-01 · Real-Time CCSDS Telemetry Ingest Gateway (MQTT / Kafka)
- **Concept:** Provide high-throughput MQTT / Kafka ingest endpoints for real-time telemetry packets from software-defined radios (SDRs) or hardware flight-in-the-loop test benches.
- **Value:** Expands OrbitDeck from a simulated training console to a live operational mission control frontend.
- **Effort:** 2–3 weeks.

### ADV-SRV-02 · Cryptographic RFC 3161 Time-Stamp Authority (TSA) Journal Anchoring
- **Concept:** Upon mission completion, submit the final SHA-256 journal chain head to an RFC 3161 compliant Time-Stamp Authority (TSA) or public transparency log, generating a cryptographic timestamp token (.tsr).
- **Value:** Non-repudiation and legal auditability for aerospace qualification certificates.
- **Effort:** 1 week.

---

## PART 4 — New Additions

### NEW-SRV-01 · Structured Database Migration Engine (Drizzle ORM)
- **Addition:** Type-safe SQL schema definitions with automated migration generation and rollback capabilities for PostgreSQL.
- **Value:** Turnkey enterprise on-premise installation with reliable schema management.
- **Effort:** 2–3 days.

### NEW-SRV-02 · OpenAPI 3.1 Documentation & Interactive Swagger UI
- **Addition:** Autogenerated OpenAPI 3.1 documentation hosted at `/api/docs` using Zod schema introspection.
- **Value:** Effortless integration for partner organizations and third-party mission control tools.
- **Effort:** 1–2 days.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- 73 test files, **724 passed tests**, 0 failures in `src/server/tests/`.
- Coverage: lines 80%, branches 72%, functions 73%, statements 78% enforced by CI.

### Gaps to Close
| Gap | Test Description | Priority |
|---|---|---|
| Clustered rate limits | Multi-client rate limit test simulating load-balanced instances | P2 |
| Credential migration | Test verifying v1 SHA-256 and v2 salted credentials authenticate | P2 |
| Backoff on stream outages | Mock NOAA 503 outage and assert poller backoff cadence | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | SRV-05 | Add exponential backoff to `liveStreams.ts` background pollers |
| **Phase 2** | SRV-02, ENH-SRV-03 | Implement salted KDF with backward-compatible migration |
| **Phase 3** | SRV-01, ENH-SRV-01 | Modularize `server.ts` into domain-driven route controllers |
| **Phase 4** | SRV-03, ENH-SRV-02 | Implement optional Redis-backed distributed rate limiting |
| **Phase 5** | ADV-SRV-01, ADV-SRV-02 | Real-time CCSDS ingest and RFC 3161 TSA anchoring |
