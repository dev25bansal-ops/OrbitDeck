/**
 * RECON-1: the proactive-refresh path (ENH-06) and its 3-strike budget.
 *
 * Contract, from the module header and getApiToken(): a cached token inside the
 * 5-minute margin is re-minted transparently; after 3 consecutive failed
 * refreshes the module STOPS re-minting and keeps serving the last good token,
 * letting the 401 path (clearApiToken) force recovery.
 *
 * The defect: getApiToken() dropped `cachedToken` before minting, and the
 * settlement handler also dropped `cachedExpiryAtMs` on failure. Both together
 * meant the next call saw `expiringSoon === false` and minted again, forever —
 * so the budget never engaged and a token-endpoint outage (a 429 from
 * /api/auth/token) turned every UI call into a token request until the
 * 10-per-10-minute budget was gone.
 *
 * These tests complement `tests/unit/scenarioPacksWeb.test.ts`, which pins the
 * plateau from above (it counts 4 mints). Here the plateau is pinned from
 * below — it must HOLD indefinitely, not decay back into a re-mint on the next
 * call — and recovery is pinned to the 401 path.
 *
 * `SHORT_LIVED_SECONDS` keeps every later call inside the refresh margin
 * without waiting 85 minutes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { clearApiToken, getApiToken, getApiTokenExpiresInMs } from './apiAuth';

const SHORT_LIVED_SECONDS = 30;
const LONG_LIVED_SECONDS = 60 * 60 * 24;

const ok = (token: string, expiresInSeconds = SHORT_LIVED_SECONDS) => ({
  ok: true,
  json: async () => ({ token, expiresInSeconds }),
});
const denied = () => ({ ok: false, json: async () => ({}) });

/** Mint #1 succeeds short-lived; every later mint is refused, as a 429 would be. */
function shortLivedThenOutage(firstToken: string) {
  let calls = 0;
  return vi.fn(async () => {
    calls += 1;
    return calls === 1 ? ok(firstToken) : denied();
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearApiToken();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearApiToken();
});

describe('getApiToken — first mint', () => {
  it('mints once and serves the cache on later calls', async () => {
    fetchMock.mockImplementation(vi.fn(async () => ok('mint-1', LONG_LIVED_SECONDS)));

    expect(await getApiToken()).toBe('mint-1');
    expect(await getApiToken()).toBe('mint-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports remaining lifetime only while a token is cached', async () => {
    fetchMock.mockImplementation(vi.fn(async () => ok('mint-1', LONG_LIVED_SECONDS)));

    expect(getApiTokenExpiresInMs()).toBeNull();
    await getApiToken();
    expect(getApiTokenExpiresInMs()).toBeGreaterThan(0);
  });
});

describe('getApiToken — proactive refresh inside the margin', () => {
  it('re-mints before expiry instead of serving a token that is about to die', async () => {
    let n = 0;
    fetchMock.mockImplementation(async () => ok(`mint-${(n += 1)}`));

    expect(await getApiToken()).toBe('mint-1');
    expect(await getApiToken()).toBe('mint-2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('getApiToken — token-endpoint outage after a proactive refresh', () => {
  it('spends the budget on 3 refresh attempts, then stops', async () => {
    fetchMock.mockImplementation(shortLivedThenOutage('cached-token'));

    expect(await getApiToken()).toBe('cached-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // P1 residual (silent-failures audit): a refused refresh now returns the
    // STILL-VALID cached token instead of null. The old null turned a benign
    // token-endpoint outage into "not signed in" while the cached token was
    // still good for minutes; the 401 path (clearApiToken) owns recovery. The
    // budget accounting is unchanged — each refusal still counts one strike,
    // and the cached token is served ONLY while still within its own validity.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await getApiToken(), `refresh ${attempt + 1} returns the still-valid cached token`).toBe('cached-token');
    }

    // 1 initial mint + MAX_CONSECUTIVE_REFRESH_FAILURES (3) refreshes.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('holds the plateau instead of decaying back into a re-mint', async () => {
    fetchMock.mockImplementation(shortLivedThenOutage('cached-token'));

    await getApiToken();
    for (let i = 0; i < 20; i += 1) await getApiToken();

    // The regression this pins: dropping the cached expiry on the first failure
    // made the plateau a one-shot — the next call saw a "fresh" token, returned
    // it, and every later call minted again.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('serves the last good token once the budget is spent', async () => {
    fetchMock.mockImplementation(shortLivedThenOutage('cached-token'));

    await getApiToken();
    for (let i = 0; i < 3; i += 1) await getApiToken();

    for (let call = 0; call < 10; call += 1) {
      expect(await getApiToken(), 'must keep serving the last good token').toBe('cached-token');
    }
  });

  it('recovers through the 401 path, not by spending more refreshes', async () => {
    fetchMock.mockImplementation(shortLivedThenOutage('cached-token'));

    await getApiToken();
    for (let i = 0; i < 3; i += 1) await getApiToken();
    expect(await getApiToken()).toBe('cached-token');

    // The endpoint is healthy again, but the budget is spent and the token is
    // not yet past its own expiry, so the cached value stands. That is the
    // documented design: recovery belongs to clearApiToken() on a 401/403.
    fetchMock.mockImplementation(async () => ok('fresh-token'));
    expect(await getApiToken()).toBe('cached-token');

    clearApiToken();
    expect(await getApiToken()).toBe('fresh-token');
  });
});

describe('clearApiToken', () => {
  it('abandons the cached token immediately', async () => {
    fetchMock.mockImplementation(shortLivedThenOutage('cached-token'));

    await getApiToken();
    clearApiToken();
    expect(getApiTokenExpiresInMs()).toBeNull();

    fetchMock.mockImplementation(async () => ok('after-clear', LONG_LIVED_SECONDS));
    expect(await getApiToken()).toBe('after-clear');
  });
});