/**
 * REVIEW-1/REVIEW-2 fix: shared cached-mint JWT for first-party API calls that now
 * require authentication server-side (POST /api/ml/federated/weightUpdate — SRV-M6,
 * POST /api/ai/saraswati — SRV-L8).
 *
 * The token is minted ONCE per session via POST /api/auth/token with role 'trainee'.
 * Per the server contract (server.ts S-01), only privileged roles (instructor/observer)
 * require TOKEN_REGISTRATION_SECRET — a trainee token needs no shared secret, so the
 * client can self-register a service identity. The token is cached in-module;
 * call sites attach it as `Authorization: Bearer <token>` and call clearApiToken()
 * on a 401/403 so the next request mints a fresh one (tokens expire after 90m).
 *
 * ENH-06: proactive refresh. The mint response carries expiresInSeconds; the
 * module records the absolute expiry and getApiToken() transparently re-mints
 * when < 5 minutes remain — a 2-hour rehearsal never surfaces a mid-drill 401.
 * Silent re-mint is retry-capped (3 consecutive failures force a fresh mint
 * attempt on the next call rather than looping).
 */

// Same-origin API root (vite dev proxy / same-host reverse proxy), matching the
// relative '/api/...' paths already used by every other client service.
const API_BASE = '';

interface TokenResponse {
  token?: string;
  expiresInSeconds?: number;
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000; // re-mint when < 5 min remain
const MAX_CONSECUTIVE_REFRESH_FAILURES = 3;

let cachedToken: string | null = null;
let cachedExpiryAtMs: number | null = null;
let inflightMint: Promise<string | null> | null = null;
/** The generation `inflightMint` was started under, so a clearApiToken() during
 *  a slow mint invalidates that mint's result instead of resurrecting it. */
let inflightGeneration = 0;
let mintGeneration = 0;
let consecutiveRefreshFailures = 0;

async function mintToken(): Promise<{ token: string | null; expiryAtMs: number | null }> {
  try {
    // SEC-01: 'trainee' is a non-privileged role, so no registrationSecret is
    // required or sent. We deliberately do NOT send an operatorId — since SEC-01
    // the gateway mints a server-side identity for every non-secret (trainee)
    // mint and ignores any client-supplied name (a client-asserted identity
    // would have let a trainee pose as another operator for journal/room
    // ownership). The callsign is display-only and safe to keep.
    const res = await fetch(`${API_BASE}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'trainee', callsign: 'ml-service' }),
    });
    if (!res.ok) return { token: null, expiryAtMs: null };
    const data = (await res.json()) as TokenResponse;
    if (typeof data.token !== 'string' || data.token.length === 0) return { token: null, expiryAtMs: null };
    // ENH-06: record absolute expiry so proactive refresh can kick in before
    // the server would start rejecting the token (90 m default).
    const expiryAtMs =
      typeof data.expiresInSeconds === 'number' && data.expiresInSeconds > 0
        ? Date.now() + data.expiresInSeconds * 1000
        : Date.now() + 90 * 60 * 1000; // server didn't report expiry → documented contract
    return { token: data.token, expiryAtMs };
  } catch {
    // Server unreachable / offline — caller treats the endpoint as unavailable.
    return { token: null, expiryAtMs: null };
  }
}

/**
 * Return the cached session token, minting one on first use and transparently
 * re-minting when < 5 minutes remain (ENH-06). Returns null when minting fails
 * (e.g. server offline). Concurrent callers share one in-flight mint.
 */
export async function getApiToken(): Promise<string | null> {
  // ENH-06: proactive refresh — a token inside the refresh margin behaves as
  // expired. After 3 consecutive failed refreshes, keep serving the cached token
  // (it may still be valid server-side) and let the 401 path force recovery.
  const expiringSoon =
    cachedToken !== null &&
    cachedExpiryAtMs !== null &&
    Date.now() > cachedExpiryAtMs - REFRESH_MARGIN_MS;
  // While the refresh budget remains, mint PROACTIVELY but keep the cached token
  // readable. Dropping it here made the plateau below a one-shot: on the very next
  // call `expiringSoon` was false, so the service returned the expired token and
  // the cap never engaged.
  const refreshBudgetLeft = consecutiveRefreshFailures < MAX_CONSECUTIVE_REFRESH_FAILURES;
  // Trips once the budget is spent: the token is no longer merely stale but the
  // only one left, so it is served as-is until the 401 path calls clearApiToken().
  const expired = cachedToken !== null && cachedExpiryAtMs !== null && Date.now() >= cachedExpiryAtMs;
  if (cachedToken && (!expiringSoon || !refreshBudgetLeft) && !expired) {
    return cachedToken;
  }
  // A mint started before a clearApiToken() is poisoned: its token belongs to a
  // session the caller has already abandoned. Do not await or share it.
  if (inflightMint && inflightGeneration !== mintGeneration) inflightMint = null;
  if (!inflightMint) {
    const generation = mintGeneration;
    inflightGeneration = generation;
    const pending = mintToken();
    // The cache write, the failure counter AND the latch release all happen in
    // ONE settlement step. Two consequences, both load-bearing:
    //
    //  - Single owner of the counter: concurrent callers awaiting the same
    //    promise must not each count the same failure (3 callers = 3 strikes
    //    from one outage, which used to exhaust the cap instantly).
    //  - The latch is cleared synchronously here rather than in a separate
    //    `.finally()` chain. A `.finally()` lands one microtask AFTER the
    //    caller's `await` resumes, so a caller arriving in that window awaited
    //    the already-settled promise and got the STALE token back — which is
    //    exactly how the 5-minute proactive refresh silently stopped working.
    inflightMint = pending.then(
      (r) => {
        if (generation === mintGeneration) {
          if (r.token) {
            cachedToken = r.token;
            cachedExpiryAtMs = r.expiryAtMs;
            consecutiveRefreshFailures = 0;
          } else {
            // A failed refresh must not leave a stale expiry behind, or the next
            // call reads `expiringSoon === false` and hands out the expired token
            // without ever counting the failure. A FAILED REFRESH, though, must keep
            // the cached token's expiry: that is what keeps the token expiring-soon,
            // which is what lets the cap plateau here instead of silently recovering.
            // Dropping the expiry instead made the plateau a one-shot — on the very
            // next call the token looked fresh, was returned to the caller, and the
            // 'keep serving the cached token' promise never held.
            if (cachedToken === null) cachedExpiryAtMs = null;
            consecutiveRefreshFailures += 1;
          }
        }
        inflightMint = null;
        return r.token;
      },
      () => {
        // mintToken() swallows its own errors, so this is belt-and-braces: never
        // leave a permanently-settled latch wedged in place.
        inflightMint = null;
        return null;
      },
    );
  }
  return await inflightMint;
}

/** Drop the cached token so the next getApiToken() mints a fresh one (call on 401/403). */
export function clearApiToken(): void {
  cachedToken = null;
  cachedExpiryAtMs = null;
  consecutiveRefreshFailures = 0;
  // Invalidate any in-flight mint: its result belongs to a session the caller
  // has abandoned, and caching it would serve an already-rejected token for
  // another full refresh margin.
  mintGeneration += 1;
  inflightMint = null;
}

/** ENH-06: milliseconds until the cached token expires; null when no token is held. */
export function getApiTokenExpiresInMs(): number | null {
  if (cachedToken === null || cachedExpiryAtMs === null) return null;
  return Math.max(0, cachedExpiryAtMs - Date.now());
}
