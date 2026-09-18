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
let consecutiveRefreshFailures = 0;

async function mintToken(): Promise<string | null> {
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
    if (!res.ok) return null;
    const data = (await res.json()) as TokenResponse;
    if (typeof data.token !== 'string' || data.token.length === 0) return null;
    // ENH-06: record absolute expiry so proactive refresh can kick in before
    // the server would start rejecting the token (90 m default).
    if (typeof data.expiresInSeconds === 'number' && data.expiresInSeconds > 0) {
      cachedExpiryAtMs = Date.now() + data.expiresInSeconds * 1000;
    } else {
      // Server didn't report expiry — fall back to the documented 90 m contract.
      cachedExpiryAtMs = Date.now() + 90 * 60 * 1000;
    }
    return data.token;
  } catch {
    // Server unreachable / offline — caller treats the endpoint as unavailable.
    cachedExpiryAtMs = null;
    return null;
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
  if (expiringSoon && consecutiveRefreshFailures < MAX_CONSECUTIVE_REFRESH_FAILURES) {
    cachedToken = null; // force re-mint below
  } else if (cachedToken) {
    return cachedToken;
  }
  if (!inflightMint) {
    inflightMint = mintToken().finally(() => {
      inflightMint = null;
    });
  }
  const token = await inflightMint;
  if (token) {
    cachedToken = token;
    consecutiveRefreshFailures = 0;
  } else if (cachedExpiryAtMs === null) {
    // A failed mint with no expiry recorded counts toward the retry cap so a
    // dead server doesn't trigger an infinite mint-per-call loop.
    consecutiveRefreshFailures += 1;
  }
  return token;
}

/** Drop the cached token so the next getApiToken() mints a fresh one (call on 401/403). */
export function clearApiToken(): void {
  cachedToken = null;
  cachedExpiryAtMs = null;
  consecutiveRefreshFailures = 0;
}

/** ENH-06: milliseconds until the cached token expires; null when no token is held. */
export function getApiTokenExpiresInMs(): number | null {
  if (cachedToken === null || cachedExpiryAtMs === null) return null;
  return Math.max(0, cachedExpiryAtMs - Date.now());
}
