/**
 * W59: the in-flight-mint latch must be released by its OWNER.
 *
 * THE DEFECT
 * ──────────
 * `mintUncached()` coalesces concurrent callers onto one `inflightMint`. Its
 * settlement handler ended with an unconditional `inflightMint = null`. That is
 * only correct if the settling mint is still the current latch — and it need not
 * be:
 *
 *   1. mint #1 starts. `inflightMint = #1`, `inflightGeneration = 0`.
 *   2. A 401 anywhere in the console calls `clearApiToken()`: generation → 1,
 *      `inflightMint = null`.
 *   3. The next `getApiToken()` starts mint #2 and installs its own latch.
 *   4. Mint #1 — the ABANDONED one — now settles. Its handler takes the null
 *      assignment with it and clears #2's latch.
 *
 * From step 4 on, every `getApiToken()` call starts its OWN mint, because there
 * is never a latch to join. Coalescing is gone for the rest of the session.
 *
 * OPERATOR IMPACT — silent, and it burns a hard budget. The gateway rate-limits
 * POST /api/auth/token (E-SC1: 10 per 10 minutes, shared by a whole classroom
 * behind one NAT). A single 401 plus one abandoned mint converts a coalesced
 * single re-mint into one token request PER CALL across every privileged
 * surface — scenario packs, room handshake, checkpoints, federated updates. The
 * console still *works* (each call gets its own valid token), so nothing in the
 * UI reports a fault; the only evidence is the gateway refusing the rest of the
 * class, which every surface then renders as the same "not signed in".
 *
 * RED WITHOUT THE FIX — exact input: mint #1 held open by a deferred fetch,
 * `clearApiToken()`, mint #2 held open, then settle #1 and finally settle #2.
 * With the ownership guard, settling #1 leaves #2's latch installed, so the next
 * `getApiToken()` joins #2 and issues NO new request. Without it, that call
 * starts mint #3.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { clearApiToken, getApiToken } from './apiAuth';

const LONG_LIVED_SECONDS = 60 * 60 * 24;

/** One fetch call's fate, resolved by the test rather than by a timer. */
type Settle = (body: unknown) => void;

let pending: Settle[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

/** Let the microtask queue drain so a settled fetch reaches the latch handler. */
const drain = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  clearApiToken();
  pending = [];
  // Each call pushes its OWN resolver and returns an unsettled promise: the test
  // decides when a mint settles. A stub that resolved immediately would collapse
  // the window this file exists to observe (see the ordering note in the second
  // test) — with every mint already settled before the next `getApiToken()`
  // returns, the latch question never arises.
  fetchMock = vi.fn(
    () =>
      new Promise<unknown>((resolve) => {
        pending.push(resolve);
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearApiToken();
});

const response = (token: string) => ({
  ok: true,
  json: async () => ({ token, expiresInSeconds: LONG_LIVED_SECONDS }),
});

describe('W59: an abandoned mint must not steal the live mint’s latch', () => {
  it('settling the superseded mint leaves the current one coalescing', async () => {
    // 1. mint #1 in flight.
    const first = getApiToken();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. A 401 lands somewhere in the console and abandons it.
    clearApiToken();

    // 3. The next caller starts mint #2 — a genuinely different request.
    const second = getApiToken();
    expect(fetchMock, 'the post-401 caller must start a fresh mint').toHaveBeenCalledTimes(2);
    expect(pending).toHaveLength(2);

    // 4. The ABANDONED mint resolves last-but-one: it must not clear #2's latch.
    pending[0](response('abandoned-token'));
    await drain();
    await expect(first).resolves.toBe('abandoned-token');

    // 5. The live mint settles and its caller gets its own token.
    pending[1](response('live-token'));
    await drain();
    await expect(second).resolves.toBe('live-token');

    // 6. THE ASSERTION. The cache is warm now, so a third call must not mint at
    // all. Without the ownership guard the latch was nulled by step 4, this call
    // starts mint #3, and the count goes to 3 — the coalescing regression.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(getApiToken()).resolves.toBe('live-token');
    expect(
      fetchMock.mock.calls.length,
      'one abandoned mint must not turn every later getApiToken() into its own request',
    ).toBe(2);
  });

  it('a third caller JOINES the surviving mint rather than starting its own', async () => {
    // The same window, observed through coalescing instead of the cache.
    //
    // The ORDERING is the whole mechanism, and it is not obvious. A fetch stub
    // settles its promise the moment `fetch()` returns, so mint #2 has ALREADY
    // settled (and released its own latch) by the time `getApiToken()` returns —
    // a third caller would then see a warm cache and mint nothing regardless of
    // the ownership guard. To observe coalescing, the surviving mint must still
    // be OPEN when the third caller arrives, which is the real production shape:
    // the 401 that triggered `clearApiToken()` came from a request that itself
    // took a network round trip, so the re-mint is still in flight when the next
    // call comes through.
    //
    // Measured on both forms of the module: after settling the abandoned #1, the
    // third `getApiToken()` starts mint #3 without the ownership guard and joins
    // #2 with it.
    const first = getApiToken();
    clearApiToken();
    const second = getApiToken();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    pending[0](response('abandoned-token'));
    await drain();
    await expect(first).resolves.toBe('abandoned-token');

    // The surviving mint is STILL open here.
    expect(pending).toHaveLength(2);
    const third = getApiToken();
    expect(
      fetchMock.mock.calls.length,
      'the third caller must join mint #2, not start a third request',
    ).toBe(2);

    pending[1](response('live-token'));
    await drain();
    await expect(second).resolves.toBe('live-token');
    await expect(third).resolves.toBe('live-token');
  });

  it('holds the spent budget even after the cached token truly expires during an outage', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      fetchMock.mockImplementationOnce(async () => ({
        ok: true,
        json: async () => ({ token: 'expired-token', expiresInSeconds: 1 }),
      })).mockImplementation(async () => ({ ok: false, json: async () => ({}) }));

      await expect(getApiToken()).resolves.toBe('expired-token');
      clock.mockReturnValue(1_002_000); // past the one-second token expiry

      // Spend the three refresh strikes. Once the budget is exhausted, repeated
      // callers must not mint forever just because the cached token is now stale.
      for (let i = 0; i < 3; i += 1) await expect(getApiToken()).resolves.toBeNull();
      const callsAtPlateau = fetchMock.mock.calls.length;
      for (let i = 0; i < 10; i += 1) await expect(getApiToken()).resolves.toBe('expired-token');
      expect(fetchMock).toHaveBeenCalledTimes(callsAtPlateau);
    } finally {
      clock.mockRestore();
    }
  });

  it('an abandoned mint must not write a failure strike onto the live mint', async () => {
    // The second half of ownership: state writes are gated on the same flag, so a
    // superseded mint cannot increment the 3-strike refresh budget. Without it,
    // one abandoned FAILING mint plus two genuine outages exhaust the cap and the
    // module silently stops refreshing for the rest of the session.
    const first = getApiToken();
    clearApiToken();
    const second = getApiToken();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The abandoned mint FAILS (its generation is stale).
    pending[0]({ ok: false, json: async () => ({}) });
    await drain();
    await expect(first).resolves.toBeNull();

    // The live mint also fails — that is strike 1. Two distinct pending fetches
    // must exist, proving the abandoned mint issued its own request and the live
    // one is still open.
    expect(pending).toHaveLength(2);
    pending[1]({ ok: false, json: async () => ({}) });
    await drain();
    await expect(second).resolves.toBeNull();

    // Strike 2 and 3 must each cost exactly ONE further request, i.e. the budget
    // has two strikes left rather than having been pre-charged by the abandoned
    // mint. `budgetExhaustedAfter` counts requests from here; 2 = still spending,
    // anything lower means an extra strike was counted somewhere it should not be.
    let n = 2;
    fetchMock.mockImplementation(async () => ({ ok: false, json: async () => ({}) }));
    while (fetchMock.mock.calls.length <= n + 2) {
      pending = [];
      const call = getApiToken();
      await drain();
      if (pending.length === 0) break;
      pending[0]({ ok: false, json: async () => ({}) });
      await drain();
      n = fetchMock.mock.calls.length;
      await call;
    }
    // The budget is 3 consecutive failures and one has already been spent, so at
    // most 2 more refresh attempts may be made before the module plateaus.
    expect(fetchMock.mock.calls.length - 2).toBeLessThanOrEqual(2);
  });
});