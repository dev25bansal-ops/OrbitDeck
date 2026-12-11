/**
 * Rate limiting — global/auth HTTP layers, per-socket bucket limiters, and the
 * prune sweep.
 *
 * W59/ISS-08 (modularization, step 3): extracted from server.ts.
 *
 * ── What lives here and why ──────────────────────────────────────────────
 * Two different mechanisms that are easy to confuse and deliberately kept
 * together because they answer the same question at different layers:
 *
 *  • **express-rate-limit** (`globalRateLimit`, `authRateLimit`,
 *    `spaceWeatherRateLimit`) — coarse HTTP middleware keyed by IP. `global`
 *    exists so a test needing more than 120 loopback requests to reach a deeper
 *    budget is not blocked by the outer layer first; WAVE-4 added an explicit
 *    resettable `MemoryStore` for exactly that reason.
 *
 *  • **`RateLimiter`** (`./rateLimiter.ts`) — per-socket token buckets with an
 *    LRU prune, keyed by socket id so one noisy seat cannot exhaust another's
 *    budget. `PRUNED_RATE_LIMITERS` is the sweep list.
 *
 * SEC-08 pins the invariant that every declared limiter appears in the sweep,
 * and the pinned COUNT lives in tests/sec08LimiterPrune.test.ts — adding a
 * limiter here without registering it there is deliberately a red test.
 */

import { rateLimit, MemoryStore } from 'express-rate-limit';
import type { Express } from 'express';

import { log } from './logger.js';
import { RateLimiter } from './rateLimiter.js';

// WAVE-4: the global limiter had no reset hook, so any test needing more than
// 120 loopback requests to reach a deeper budget could not — the global layer
// fired first and the deeper assertion became unreachable. The store is now
// explicit and resettable, exactly like authRateLimitStore below.
const globalRateLimitStore = new MemoryStore();

/**
 * The global limiter CONFIG, built once.
 *
 * W59: the original called `rateLimit({...})` inline inside `app.use(...)`, so
 * the middleware instance was constructed as a side effect of module load —
 * which only worked because `app` happened to be in scope. Here the config is
 * module scope and `installGlobalRateLimit` attaches it, so constructing the
 * middleware is no longer entangled with module evaluation order.
 */
const globalRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 120, // SRV-L15 fix: `max` is deprecated in express-rate-limit v8
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, retry in 60s' },
  store: globalRateLimitStore,
});

export function resetGlobalRateLimitForTest(): void {
  for (const key of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) globalRateLimitStore.resetKey(key);
}
// SRV-L15 fix: `max` -> `limit` (express-rate-limit v8 deprecation)
// D-03 tests: v8 does not expose the middleware's store, so we pass an
// explicit MemoryStore and give suites a loopback-key reset hook.
const authRateLimitStore = new MemoryStore();
export const authRateLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, store: authRateLimitStore });
export function resetAuthRateLimitForTest(): void {
  for (const key of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) authRateLimitStore.resetKey(key);
}
// Auth-audit fix: the commercial credential endpoints (POST
// /api/commercial/account, POST /api/commercial/session) took email+password
// with NO dedicated budget — only the global 120/min/IP. A credential-stuffing
// host could try ~120 logins/min. 10/min/IP mirrors the precedent of the other
// narrow credential-scoped budgets (auth 20/min, TLE 10/min) while staying
// above a human signing in and re-signing in. This is an express-rate-limit
// (per-IP HTTP) limiter, NOT a RateLimiter (per-socket bucket) — it therefore
// does NOT go into PRUNED_RATE_LIMITERS, which sweeps only RateLimiter
// instances (sec08LimiterPrune.test.ts counts declarations vs. that array and
// stays green). It gets its own resettable store like the other two HTTP
// layers so suites can reset the loopback bucket.
const commercialAuthRateLimitStore = new MemoryStore();
export const commercialAuthRateLimit = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false, store: commercialAuthRateLimitStore });
export function resetCommercialAuthRateLimitForTest(): void {
  for (const key of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) commercialAuthRateLimitStore.resetKey(key);
}
// T-08: unify three per-socket rate-limit maps into a single RateLimiter class.
// Per-connection semantics preserved (cap/window match the prior constants).
// L-4 fix: bounded cleanup — attacker rotating socketIds (rapid connect without disconnect) could grow map unbounded.
// maxKeys=5000 acts as a soft cap on insertion-order LRU eviction.
export const joinRateLimiter = new RateLimiter({ cap: 10, windowMs: 60_000, maxKeys: 5000 });
/**
 * S1-2(b): per-OPERATOR join budget that survives reconnects.
 *
 * The per-socket joinRateLimiter above is reset on disconnect (SEC-08 contract),
 * and POST /api/auth/token mints unlimited anonymous identities, so a scripted
 * reconnect loop could join/disconnect forever — each socket got a fresh
 * 10-join budget — and spend the room's evidence journal on membership churn.
 * This second bucket is keyed by the VERIFIED operatorId from the handshake and
 * is deliberately NOT reset on disconnect: it is per-operator, like
 * tokenMintRateLimiter, so the sweep (PRUNED_RATE_LIMITERS) ages it out, and
 * a reconnect cannot refill it. Same cap/window as the per-socket bucket —
 * a benign operator was already bounded at 10 joins/60 s, so this adds no new
 * denial to honest traffic; it only removes the disconnect-refund.
 */
export const operatorJoinRateLimiter = new RateLimiter({ cap: 10, windowMs: 60_000, maxKeys: 5000 });
export const injectRateLimiter = new RateLimiter({ cap: 5, windowMs: 10_000, maxKeys: 5000 });
export const clearRateLimiter = new RateLimiter({ cap: 5, windowMs: 10_000, maxKeys: 5000 });
export const telecommandRateLimiter = new RateLimiter({ cap: 5, windowMs: 10_000, maxKeys: 5000 });
// ENH-07: host-authoritative multiplayer relays. Mirrors stream at ~10 Hz
// (host only) — cap 130/10 s = the 10 Hz mirror budget (100) plus reconnect
// burst + mutation headroom (S1 wave, audit A10 M-1); host commands are rare
// but bursty during scenario resets (clear + inject + several uplinks within
// one second).
export const hostStateRateLimiter = new RateLimiter({ cap: 130, windowMs: 10_000, maxKeys: 2000 });
export const hostCommandRateLimiter = new RateLimiter({ cap: 20, windowMs: 10_000, maxKeys: 5000 });
// A-7 fix (Wave 13 audit): host_release had NO rate limiter — a hostile seat
// could spam explicit seat releases (each one journals a session event and
// rebroadcasts session_state to the whole room) to flood the journal and
// churn the host seat. Cap it like the other rare-but-bursty host relays:
// 10 releases / 10 s / socket.
export const hostReleaseRateLimiter = new RateLimiter({ cap: 10, windowMs: 10_000, maxKeys: 5000 });
// SRV-M6 fix: per-operator budget for POST /api/ml/federated/weightUpdate —
// bounds slow-poisoning of the global means to 12 authenticated updates/min.
export const federatedUpdateRateLimiter = new RateLimiter({ cap: 12, windowMs: 60_000, maxKeys: 5000 });
// W48: per-IP budget for GET /api/tle/:noradId — bounds the proxied load on
// Celestrak to 10 fetches/min/IP. The per-id 2h TLE cache absorbs repeat
// callers before this limiter ever sees them; failures fall back to the
// bundled element sets instead of hammering upstream (see the route below).
export const tleRateLimiter = new RateLimiter({ cap: 10, windowMs: 60_000, maxKeys: 5000 });

// W59/ISS-07: anonymous read access to the dataset endpoints.
//
// The `/api/telemetry/*` routes are deliberately UNAUTHENTICATED (documented at
// the K6R-01 note — read-only public-agency data, and the path-disclosure leak
// was fixed by scrubbing the 503 body rather than gating the route). That
// decision is fine. What was missing is a THROTTLE: unlike GET /api/tle/:noradId
// (10/min/IP) and GET /api/spaceweather (30/min), the dataset routes inherited
// only the global 120/min/IP limiter while doing substantially heavier work —
// paging an 18 MB CSV, building a byte-offset index into a 378-510 MB ESA-ADB
// channel file, or reading a 5,000-row slice into the JS heap.
//
// 30/min/IP matches the space-weather precedent: comfortably above the OPS-SAT
// modal's own 500 ms poll cadence's practical need when several seats share a
// NAT egress, and far below the rate at which repeated index builds become a
// denial-of-service on the gateway's own disk.
//
// Deliberately NOT applied to GET /api/telemetry/datasets — that endpoint is the
// presence probe (see liveTelemetryService.probeDatasetPresence), it answers 200
// even when nothing is installed, it does no disk work beyond a stat, and the
// client needs it to tell "backend down" from "datasets absent".
export const telemetryRateLimiter = new RateLimiter({ cap: 30, windowMs: 60_000, maxKeys: 5000 });
// D-04: per-IP budget for ALL token mints (trainee identities are free to
// mint, so every budget keyed on claims.operatorId was bypassable by rotating
// identities ~20/min). 10 mints per 10 min per IP bounds identity rotation
// while leaving demo re-entry comfortable; the per-operator limiters then
// bind to a bounded identity set.
/**
 * WAVE-4: the per-IP mint budget. Sizing, from the shipped classroom
 * deployment (trust proxy = 1, so every student behind one NAT shares a key):
 *   - 30 students x 1 mint on page load           =  30
 *   - 30 students x 1 re-mint per 5-min margin   =  30 per 5 min
 * A 10/10-min cap locked out students 11-30 for ten minutes — an outage, not a
 * throttle. 120/10-min gives 4x headroom over the worst-case burst while still
 * bounding a single abusive host to a finite, recoverable budget.
 */
export const TOKEN_MINT_MAX = 120;
export const TOKEN_MINT_WINDOW_MS = 10 * 60_000;
export const tokenMintRateLimiter = new RateLimiter({ cap: TOKEN_MINT_MAX, windowMs: TOKEN_MINT_WINDOW_MS, maxKeys: 5000 });
/**
 * SEC audit #2: per-operatorId failure backoff for privileged token mints.
 *
 * Distinct errors / fast retries previously let an attacker enumerate
 * operatorIds and brute-force credentials. This Map tracks consecutive
 * auth failures per operatorId supplied in the (validated) mint body and
 * delays each response by an exponential backoff: 100ms × 2^(n-1), capped
 * at 5000ms. A successful mint clears the id; entries expire after a
 * 15-minute window with no failures. The map is hard-capped at 5000 keys
 * (oldest-first eviction) so attacker-rotated ids cannot grow it without
 * bound.
 *
 * Deliberately NOT a RateLimiter instance: sec08LimiterPrune.test.ts pins
 * the PRUNED_RATE_LIMITERS count at 15, and this is a latency mechanism,
 * not a budget — a rejected request still burns its mint budget above.
 * Entries are swept lazily on access; the 60s prune interval below owns
 * the limiter sweep and does not need this map (its expiry is
 * self-enforcing on read/write).
 */
export const AUTH_FAILURE_BACKOFF_BASE_MS = 100;
export const AUTH_FAILURE_BACKOFF_CAP_MS = 5000;
export const AUTH_FAILURE_BACKOFF_WINDOW_MS = 15 * 60_000;
export const AUTH_FAILURE_BACKOFF_MAX_KEYS = 5000;

interface AuthFailureEntry {
  failures: number;
  lastFailureAt: number;
}

const authFailureBackoff = new Map<string, AuthFailureEntry>();

function pruneAuthFailureBackoff(now: number): void {
  for (const [key, entry] of authFailureBackoff) {
    if (now - entry.lastFailureAt > AUTH_FAILURE_BACKOFF_WINDOW_MS) {
      authFailureBackoff.delete(key);
    }
  }
  while (authFailureBackoff.size > AUTH_FAILURE_BACKOFF_MAX_KEYS) {
    const oldest = authFailureBackoff.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    authFailureBackoff.delete(oldest);
  }
}

/**
 * Records one privileged-mint auth failure for `operatorId` and returns the
 * backoff delay (ms) the caller must apply before answering. The response
 * body stays generic — the delay itself is the only signal, and it is keyed
 * on the ATTACKER-SUPPLIED id, so it throttles guessing against one name
 * without leaking whether that name exists. Ids with no entry (or an
 * expired one) start at the base delay.
 */
export function recordAuthFailure(operatorId: string, now: number = Date.now()): number {
  pruneAuthFailureBackoff(now);
  const prior = authFailureBackoff.get(operatorId);
  const failures = prior && now - prior.lastFailureAt <= AUTH_FAILURE_BACKOFF_WINDOW_MS ? prior.failures + 1 : 1;
  authFailureBackoff.set(operatorId, { failures, lastFailureAt: now });
  pruneAuthFailureBackoff(now);
  return Math.min(AUTH_FAILURE_BACKOFF_BASE_MS * 2 ** (failures - 1), AUTH_FAILURE_BACKOFF_CAP_MS);
}

/** Clears the failure history for `operatorId` after a successful mint. */
export function clearAuthFailureBackoff(operatorId: string): void {
  authFailureBackoff.delete(operatorId);
}

/** Test hook: drops every tracked id so suites start from a clean slate. */
export function resetAuthFailureBackoffForTest(): void {
  authFailureBackoff.clear();
}
/**
 * WAVE-4: `/api/ai/saraswati` had NO dedicated limiter — only the global
 * 120/min. It is already authenticated, and each SSE call holds a connection
 * open ~150 ms, so one client could hold 120 simultaneous calls and consume
 * 100% of the global budget, denying /api/health, journal reads and TLEs to
 * every other student in the room.
 */
export const saraswatiRateLimiter = new RateLimiter({ cap: 6, windowMs: 60_000, maxKeys: 5000 });
/**
 * K6R-09: per-operator budget for POST /api/aar. Sizing rationale at the route.
 */
export const aarPostRateLimiter = new RateLimiter({ cap: 30, windowMs: 60_000, maxKeys: 5000 });
/**
 * F3: per-operator budget for GET /api/aar. Reads are cheaper than writes but
 * still hit the store; without a limiter a free anonymous trainee token at the
 * global IP budget could saturate the event loop. Sized 4x the POST budget
 * because listing is a normal, frequent operation (dashboard + review boards).
 */
export const aarReadRateLimiter = new RateLimiter({ cap: 120, windowMs: 60_000, maxKeys: 5000 });
// D-19: the prune sweep derives its limiter list from this array, and the
// sec08 test iterates the SAME exported list — adding a limiter and forgetting
// to prune it is now impossible (the old hand-written sweep covered 6 of 9).
export const PRUNED_RATE_LIMITERS = [
  joinRateLimiter,
  operatorJoinRateLimiter,
  injectRateLimiter,
  clearRateLimiter,
  telecommandRateLimiter,
  federatedUpdateRateLimiter,
  tleRateLimiter,
  hostStateRateLimiter,
  hostCommandRateLimiter,
  hostReleaseRateLimiter,
  tokenMintRateLimiter,
  saraswatiRateLimiter,
  aarPostRateLimiter,
  aarReadRateLimiter,
  telemetryRateLimiter,
] as const;
// Periodic prune — 60s cadence, unref so it doesn't block shutdown.
// SEC-08: extracted so tests can drive the exact sweep the interval runs and
// prove every per-socket limiter is covered (three maps were previously missed).
/**
 * Per-socket join gate. Thin wrapper over the shared limiter so the socket
 * handlers read as intent ("is this seat over its join budget?") rather than
 * each doing its own `.hit()` and choosing its own error shape.
 */
export function isJoinRateLimited(socketId: string): boolean {
  return !joinRateLimiter.hit(socketId);
}

/** S1-2(b): per-operator join gate (survives reconnects — no disconnect reset,
 *  pruned by the 60s sweep). Call with the VERIFIED operatorId only. */
export function isOperatorJoinRateLimited(operatorId: string): boolean {
  return !operatorJoinRateLimiter.hit(operatorId);
}

export function pruneRateLimiters(now: number = Date.now()): void {
  for (const limiter of PRUNED_RATE_LIMITERS) {
    limiter.prune(now);
  }
}
setInterval(() => pruneRateLimiters(), 60_000).unref();

/**
 * Install the global HTTP limiter middleware on `app`.
 *
 * Split from the limiter DECLARATIONS on purpose: the buckets must exist at
 * module scope (so `PRUNED_RATE_LIMITERS` and the test-reset hooks can reach
 * them) but the middleware must be attached to the app instance, which only the
 * composition root has. One call, near the top of the middleware stack where the
 * original sat.
 */
export function installGlobalRateLimit(app: Express): void {
  app.use(globalRateLimit);
}
