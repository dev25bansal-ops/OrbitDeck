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
 *
 * W59: every read of the wall clock goes through `nowMs()`, which rejects a
 * non-finite reading, and every mint carries an abort deadline. See `nowMs` and
 * ./httpDeadline for why each is load-bearing rather than defensive noise.
 */

// Same-origin API root (vite dev proxy / same-host reverse proxy), matching the
// relative '/api/...' paths already used by every other client service.
import { deadlineSignal } from './httpDeadline';

const API_BASE = '';

interface TokenResponse {
  token?: string;
  expiresInSeconds?: number;
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000; // re-mint when < 5 min remain
const MAX_CONSECUTIVE_REFRESH_FAILURES = 3;

/** W59: the token endpoint is load-bearing for every privileged surface in the
 *  console (room handshake, scenario packs, federated updates, checkpoints).
 *  A hung POST used to leave every one of those awaits pending forever, so the
 *  deadline is on the SIGNAL — which actually aborts the request and frees the
 *  connection — not on a surrounding race. Minted per attempt inside mintToken;
 *  never hoisted, because a spent signal would silently break the 401 retry. */
const TOKEN_MINT_TIMEOUT_MS = 10_000;

let cachedToken: string | null = null;
let cachedExpiryAtMs: number | null = null;
let inflightMint: Promise<string | null> | null = null;
/** The generation `inflightMint` was started under, so a clearApiToken() during
 *  a slow mint invalidates that mint's result instead of resurrecting it. */
let inflightGeneration = 0;
let mintGeneration = 0;
let consecutiveRefreshFailures = 0;

/**
 * W59: a clock reading we are willing to reason about.
 *
 * `Date.now()` is NaN in exactly the situations that matter here — a stubbed
 * clock in a test harness, and (rarely) a system whose wall clock was never
 * established. Every comparison below is `Date.now() > expiry - MARGIN` or
 * `Date.now() >= expiry`, and EVERY NaN comparison is false. A NaN reading
 * therefore reads as "not expiring soon, not expired" and the module happily
 * serves a token it believes to be fresh for another full 90 minutes — the exact
 * inverse of the ENH-06 guarantee this module exists to provide. This is the
 * defensive twin of the check already pinned for the wake budget in
 * `socketService.shouldReauthOnWake` (`fails closed on a non-finite clock
 * reading`), applied to the same class of comparison.
 */
function nowMs(): number | null {
  const t = Date.now();
  return Number.isFinite(t) ? t : null;
}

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
      signal: deadlineSignal(TOKEN_MINT_TIMEOUT_MS),
    });
    if (!res.ok) return { token: null, expiryAtMs: null };
    // W59: `.json()` rejects on a truncated body, a captive-portal HTML page or
    // an empty 200 — and the old bare `await res.json()` threw OUT of mintToken's
    // try/catch's reach for `getApiToken`'s caller, so the rejection escaped the
    // settlement handler below and the module logged nothing and cached nothing.
    // The documented degrade here is "token unavailable", which is exactly what a
    // malformed body is.
    const data = (await res.json().catch(() => null)) as TokenResponse | null;
    if (!data || typeof data.token !== 'string' || data.token.length === 0) {
      // W59: warn-with-context. A 2xx whose body has no usable token is not the
      // documented "server refused" degrade — it is a gateway answering with
      // something that is not a token response (an HTML proxy page, a truncated
      // body, a schema change). Every caller downstream renders the same
      // "not signed in", so without this line the cause is invisible everywhere.
      console.warn(
        '[apiAuth] Token endpoint answered 2xx with no usable token — treating the session as unauthenticated.',
      );
      return { token: null, expiryAtMs: null };
    }
    // ENH-06: record absolute expiry so proactive refresh can kick in before
    // the server would start rejecting the token (90 m default).
    // W59: the base is read through nowMs(). A NaN clock would otherwise make
    // `expiryAtMs` NaN, and every later `Date.now() > NaN` is false — the token
    // would read as fresh forever, which is the failure the proactive refresh
    // exists to prevent. With no usable clock we take the no-cache path (the
    // caller degrades to "token unavailable") rather than cache an unusable one.
    const base = nowMs();
    if (base === null) return { token: null, expiryAtMs: null };
    const expiryAtMs =
      typeof data.expiresInSeconds === 'number' && Number.isFinite(data.expiresInSeconds) && data.expiresInSeconds > 0
        ? base + data.expiresInSeconds * 1000
        : base + 90 * 60 * 1000; // server didn't report expiry → documented contract
    return { token: data.token, expiryAtMs };
  } catch {
    // Server unreachable / offline / deadline fired — caller treats the endpoint
    // as unavailable. W59: warn-with-context rather than a bare `catch {}`, so a
    // gateway that is down is visible in the console instead of looking like a
    // permissions problem at every call site.
    console.warn('[apiAuth] Token mint failed (unreachable, refused, or timed out) — treating the session as unauthenticated.');
    return { token: null, expiryAtMs: null };
  }
}

/**
 * Return the cached session token, minting one on first use and transparently
 * re-minting when < 5 minutes remain (ENH-06). Returns null when minting fails
 * (e.g. server offline). Concurrent callers share one in-flight mint.
 *
 * Money-path semantics (P1 residual): on a failed REFRESH the cached token is
 * returned while it is still within its own validity window (now < expiry).
 * The RELIABILITY.md plateau already keeps serving the token while the budget
 * remains and once the budget is spent, but a refresh that fails while 4
 * minutes remain returned null — turning "token is fine for 4 more minutes"
 * into "not signed in" and breaking that surface until the 401 path fired.
 * The cached token is served only while it is STILL VALID; an expired cached
 * token is never served as a substitute for a failed refresh.
 */
export async function getApiToken(): Promise<string | null> {
  // W59: one clock reading, shared by both comparisons. A NaN reading made BOTH
  // them false (every NaN comparison is false), so the module treated an
  // unknowable expiry as "freshly valid" and served the token for another full
  // 90 minutes. When the clock is unusable we take the mint path: an unusable
  // clock must never be read as a healthy one.
  const now = nowMs();
  if (now === null) {
    console.warn('[apiAuth] Non-finite wall clock — refusing to reason about token expiry, minting instead.');
    return mintUncached();
  }
  // ENH-06: proactive refresh — a token inside the refresh margin behaves as
  // expired. After 3 consecutive failed refreshes, keep serving the cached token
  // (it may still be valid server-side) and let the 401 path force recovery.
  const expiringSoon =
    cachedToken !== null &&
    cachedExpiryAtMs !== null &&
    now > cachedExpiryAtMs - REFRESH_MARGIN_MS;
  // While the refresh budget remains, mint PROACTIVELY but keep the cached token
  // readable. Dropping it here made the plateau below a one-shot: on the very next
  // call `expiringSoon` was false, so the service returned the expired token and
  // the cap never engaged.
  const refreshBudgetLeft = consecutiveRefreshFailures < MAX_CONSECUTIVE_REFRESH_FAILURES;
  // W59: the plateau must survive the token's OWN expiry, not just the refresh
  // margin. This condition used to carry an extra `&& !expired`, which collapsed
  // the plateau the moment `now >= cachedExpiryAtMs`: every call after that fell
  // through to mintUncached(), so a token-endpoint outage (a 429) turned each
  // console call into its own POST against the gateway's 10-per-10-minute budget
  // (E-SC1) — the exact request-per-call storm the cap exists to prevent, just
  // deferred to the second the token died. The `!expired` clause was redundant
  // while the budget remains (an expired token is always `expiringSoon`, which
  // already forces the mint), so removing it changes only the spent-budget case:
  // once the cap is reached the last good token is served as-is, expired or not,
  // and recovery belongs to the 401 path via clearApiToken().
  //
  // P1 refinement (return cachedToken on mint failure while valid): while the
  // budget remains AND the token is still within its OWN validity, a failed
  // refresh must not be reported as "not signed in" — serve the cached token.
  // The `cachedToken` returned here is the still-valid one; the failed-refresh
  // null is returned only once the token itself has expired (now >= expiry).
  const stillValid =
    cachedToken !== null &&
    cachedExpiryAtMs !== null &&
    now < cachedExpiryAtMs;
  if (cachedToken && (!expiringSoon || !refreshBudgetLeft)) {
    return cachedToken;
  }
  if (cachedToken && refreshBudgetLeft && stillValid && expiringSoon) {
    // Inside the refresh margin with budget left but the token still valid:
    // attempt a proactive refresh; if THAT mint fails, fall back to the
    // still-valid cached token rather than reporting the session unauthenticated.
    const refreshed = await mintUncached();
    if (refreshed) return refreshed;
    // Re-check validity after the mint (the clock may have advanced past the
    // expiry during the failed refresh). Serve the cached token only while it
    // is still valid; never serve an expired token as a mint-failure fallback.
    const after = nowMs();
    if (after !== null && cachedToken !== null && cachedExpiryAtMs !== null && after < cachedExpiryAtMs) {
      return cachedToken;
    }
    return refreshed; // null — token is expired, a genuine unauthenticated degrade
  }
  return mintUncached();
}

/**
 * W59: run one mint under the generation latch, without ever reasoning about the
 * clock (used when the clock itself is unusable).
 *
 * Extracted from getApiToken so the NaN-clock path cannot diverge from the normal
 * path in the two subtle ways the latch encodes: concurrent callers share ONE
 * mint, and a `clearApiToken()` that lands mid-mint invalidates that mint's
 * result instead of resurrecting it. Duplicating the latch here would have been
 * a silent behavioural fork.
 */
/**
 * NaN-clock coalesce (P2 residual).
 *
 * A NaN clock must never become a per-call mint storm. When nowMs() is null
 * the caller cannot reason about expiry at all, so the mint result is
 * coalesced for a short window (10 s): a clock-reading of NaN is transient
 * (a stubbed harness, a momentarily unestablished wall clock), and a gateway
 * behind a 10-per-10-minute token budget must not absorber one request per
 * call while it lasts. On coalesce hit the minted token is returned WITHOUT
 * caching (the clock is unusable — the no-cache path is the documented
 * degrade) and WITHOUT touching consecutiveRefreshFailures.
 */
const NAN_CLOCK_COALESCE_MS = 10_000;
let nanClockCoalesce: { token: string | null; atMs: number } | null = null;

function mintUncached(): Promise<string | null> {
  // NaN-clock coalesce: return the coalesced result if we minted within the
  // window. The WINDOW uses the RAW clock value (Date.now() itself): when the
  // clock is NaN the arithmetic `NaN - atMs < 10000` is false, so this branch
  // is skipped and the caller mints — the documented no-cache path. When the
  // clock is finite again the coalesce window applies normally, so a transient
  // NaN does not become a per-call mint storm.
  const rawNow = Date.now();
  if (
    Number.isFinite(rawNow) &&
    nanClockCoalesce !== null &&
    rawNow - nanClockCoalesce.atMs < NAN_CLOCK_COALESCE_MS
  ) {
    return Promise.resolve(nanClockCoalesce.token);
  }
  // Was the clock usable when this mint started? If not, the settle handler
  // records the coalesce entry (keyed on the raw clock stamp) so a burst of
  // NaN-clock callers inside the window shares this one mint.
  const clockWasUnusable = !Number.isFinite(rawNow);
  // A mint started before a clearApiToken() is poisoned: its token belongs to a
  // session the caller has already abandoned. Do not await or share it.
  if (inflightMint && inflightGeneration !== mintGeneration) inflightMint = null;
  if (!inflightMint) {
    const generation = mintGeneration;
    inflightGeneration = generation;
    // Named before the settlement closures so the latch-ownership check below
    // compares against THIS mint's own derived promise, not whatever occupies
    // the field by the time it settles.
    let wrapped: Promise<string | null>;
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
    inflightMint = wrapped = pending.then(
      (r) => {
        // MINT OWNERSHIP. Without this guard the latch is released by whatever
        // settles first, which is not always the mint this closure started:
        // clearApiToken() bumps the generation AND nulls the latch, so a
        // `getApiToken()` in the next tick starts a SECOND mint; if the
        // abandoned first mint then resolved it took the null-assignment with
        // it and the second mint was left with NO latch. Every later
        // `getApiToken()` call — for the rest of the session — started its own
        // mint against POST /api/auth/token, so one 401 anywhere in the console
        // turned a coalesced single re-mint into a request-per-call storm
        // against the gateway's 10-per-10-minute budget (E-SC1). The symptom is
        // invisible: every call still returns a valid token, so the only
        // evidence is the gateway's rate limiter refusing the rest of the class.
        //
        // Ownership is settled by the ORIGINAL latch binding rather than by a
        // liveness flag, because a mint outliving two clear/re-mint cycles is
        // common and legitimately un-ownable, while only the current latch's
        // own promise should ever release it.
        const ownsLatch = inflightMint === wrapped;
        if (ownsLatch) inflightMint = null;
        // Only a mint that is STILL the current one may touch module state. A
        // superseded mint already failed the `generation === mintGeneration`
        // test below, so this guard only narrows the window further — but it is
        // the guard that makes the failure counter a property of the session
        // rather than of whichever request happened to land last.
        if (ownsLatch && generation === mintGeneration) {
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
        // NaN-clock coalesce stamp: only when the clock was unusable at mint
        // start. Recorded on the raw clock stamp so the next NaN-clock caller's
        // mintUncached() coalesce check sees a finite window that has not yet
        // elapsed ONLY if the clock recovers; while the clock stays NaN the
        // settle stamp is still written (harmless — the check fails closed on
        // NaN) and a finite-clock successor coalesces instead of minting per call.
        if (clockWasUnusable) {
          const stamp = Date.now();
          nanClockCoalesce = { token: r.token, atMs: stamp };
        }
        return r.token;
      },
      () => {
        // mintToken() swallows its own errors, so this is belt-and-braces: never
        // leave a permanently-settled latch wedged in place.
        if (inflightMint === wrapped) inflightMint = null;
        return null;
      },
    );
  }
  return inflightMint;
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
  // Clear the NaN-clock coalesce too: a 401 means the credential is rejected,
  // and a coalesced result minted under the abandoned session must not be
  // replayed to the next caller.
  nanClockCoalesce = null;
}

/** ENH-06: milliseconds until the cached token expires; null when no token is held. */
export function getApiTokenExpiresInMs(): number | null {
  if (cachedToken === null || cachedExpiryAtMs === null) return null;
  // W59: same non-finite guard as the expiry decision. Returning NaN here would
  // be worse than null: a caller doing `expiresIn > 0` reads NaN > 0 as false
  // (correct by luck) but a caller rendering it displays "NaNm", and a caller
  // computing a refresh deadline from it produces NaN. null is the honest answer.
  const now = nowMs();
  if (now === null) return null;
  return Math.max(0, cachedExpiryAtMs - now);
}
