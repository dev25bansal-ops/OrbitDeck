/**
 * W59: the two invariants apiAuth's existing suite does not cover — the abort
 * deadline on the mint, and the non-finite wall clock.
 *
 * src/services/apiAuth.test.ts pins the ENH-06 refresh plateau (3 strikes, then
 * keep serving the cached token) and the 401 recovery path. Neither reaches the
 * transport itself, so this file covers:
 *
 *  1. THE DEADLINE. `getApiToken()` is awaited by `authedFetch` (scenario packs),
 *     by `createRoom`, by both checkpoint calls, by `sendUpdate`, and by
 *     `getRoomConnection()` — the whole room handshake. A token endpoint that
 *     accepts the connection and never answers used to leave all of them awaiting
 *     forever, with no error anywhere.
 *  2. THE CLOCK GUARD. Every expiry comparison in this module is of the form
 *     `Date.now() > expiry - MARGIN`. Every NaN comparison is FALSE, so a NaN
 *     clock read as "not expiring soon, not expired" — the module would serve a
 *     token it believed to be fresh for another full 90 minutes. That is the
 *     exact inverse of the ENH-06 guarantee, from a single broken reading.
 *
 * Both are read here through the OBSERVABLE cache surface (what getApiToken
 * returns and when it mints again), not by poking module internals.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { clearApiToken, getApiToken, getApiTokenExpiresInMs } from './apiAuth';

const LONG_LIVED_SECONDS = 60 * 60 * 24;

const ok = (token: string, expiresInSeconds = LONG_LIVED_SECONDS) => ({
  ok: true,
  json: async () => ({ token, expiresInSeconds }),
});

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearApiToken();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearApiToken();
});

describe('apiAuth — the mint carries an abort deadline (W59)', () => {
  it('sends a live AbortSignal that has not already fired', async () => {
    // RED WITHOUT THE FIX — exact input: a single `getApiToken()`. Bare `fetch()`
    // passed no signal, so `init.signal` was undefined and a hung gateway left
    // every consumer above awaiting forever.
    fetchMock.mockImplementation(async () => ok('mint-1'));
    await getApiToken();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal!.aborted).toBe(false);
  });

  it('the abort signal is a real one-shot deadline, so a hung mint cannot wedge a caller', async () => {
    // Observable proof of the deadline, without waiting the real 10 s: `fetch` is
    // stubbed to behave like the browser does on an abort signal — reject with a
    // TimeoutError once `init.signal` fires. If `init.signal` were missing or
    // already spent, nothing would ever reject and `getApiToken()` would stay
    // pending forever, which is precisely the pre-fix behaviour.
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      const signal = init?.signal;
      if (!signal) return new Promise<Response>(() => undefined); // hangs forever
      return new Promise<Response>((_resolve, reject) => {
        const timer = setTimeout(() => {
          const err = new Error('This operation was aborted');
          err.name = 'TimeoutError';
          reject(err);
        }, 10);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('This operation was aborted');
          err.name = 'TimeoutError';
          reject(err);
        });
      });
    });
    // Resolves (not rejects, not hangs) — the documented "unauthenticated" degrade.
    await expect(getApiToken()).resolves.toBeNull();
  });
});

describe('apiAuth — a non-finite wall clock is not a healthy one (W59)', () => {
  const withClock = async (read: number, fn: () => unknown) => {
    const spy = vi.spyOn(Date, 'now').mockReturnValue(read);
    try {
      return await fn();
    } finally {
      spy.mockRestore();
    }
  };

  it('does not serve a cached token as fresh when the clock is NaN', async () => {
    // RED WITHOUT THE FIX — exact input: `Date.now()` → NaN after a successful
    // long-lived mint. `NaN > expiry - MARGIN` and `NaN >= expiry` are both
    // false, so the pre-fix code took the "still valid" branch and served the
    // cached token without re-minting, for as long as the clock stayed broken.
    // With the guard the mint path is taken, so the MINT COUNT is what changes.
    fetchMock.mockImplementation(async () => ok('mint-1'));
    expect(await getApiToken()).toBe('mint-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await withClock(Number.NaN, () => getApiToken());
    expect(fetchMock, 'a NaN clock must not be read as a healthy, un-expiring one').toHaveBeenCalledTimes(2);
  });

  it('reports remaining lifetime as null, not NaN, on a broken clock', async () => {
    // A NaN here is worse than null: a caller doing `expiresIn > 0` reads false by
    // luck, but a caller rendering it displays "NaNm" and a caller computing a
    // refresh deadline from it produces NaN. null is the honest answer.
    fetchMock.mockImplementation(async () => ok('mint-1'));
    await getApiToken();
    expect(getApiTokenExpiresInMs()).toBeGreaterThan(0);
    const value = await withClock(Number.NaN, () => getApiTokenExpiresInMs());
    expect(value).toBeNull();
  });

  it('never caches a token stamped from an unusable clock', async () => {
    // A NaN `expiryAtMs` poisons every later comparison (they are all false), so
    // the cache would serve a token whose lifetime nobody knows. The mint
    // succeeds and is returned to THIS caller; nothing is cached.
    fetchMock.mockImplementation(async () => ok('mint-1'));
    await withClock(Number.NaN, () => getApiToken());
    expect(getApiTokenExpiresInMs()).toBeNull();
    // …and a fresh long-lived mint is served to the next caller.
    expect(await getApiToken()).toBe('mint-1');
    expect(getApiTokenExpiresInMs()).toBeGreaterThan(0);
  });

  it('a server expiry of NaN/Infinity falls back to the documented 90-minute contract', async () => {
    // `expiresInSeconds: NaN` used to produce `Date.now() + NaN * 1000` = NaN,
    // which every later comparison reads as "valid forever".
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ token: 'mint-1', expiresInSeconds: Number.NaN }),
    }));
    await getApiToken();
    const remaining = getApiTokenExpiresInMs();
    expect(remaining).not.toBeNull();
    expect(Number.isFinite(remaining!)).toBe(true);
    // ~90 minutes, not infinite.
    expect(remaining!).toBeGreaterThan(80 * 60 * 1000);
    expect(remaining!).toBeLessThanOrEqual(90 * 60 * 1000);
  });
});

describe('apiAuth — an unreadable body degrades instead of throwing (W59)', () => {
  /**
   * The `.json()` guard is asserted THROUGH a synchronous throw, not by rejecting
   * `json()`.
   *
   * `mintToken` wraps the whole body in one `try`, so any throw — including the
   * `SyntaxError` from an unparseable body — is already caught, and the pre-fix
   * bare `await res.json()` degraded to `null` WITHOUT this file noticing. A
   * test that only checks the resolved value is therefore vacuous for this fix.
   *
   * The observable difference the guard makes is this: the path reaches the
   * `no usable token` WARN rather than the outer `catch`'s generic warn. Both
   * return `{ token: null }`, so the resolution is identical — what changes is
   * WHICH diagnosis the console records, and that is what is pinned below.
   */
  it('an unparseable 2xx body is diagnosed as "no usable token", not as a network failure', async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    }));
    await expect(getApiToken()).resolves.toBeNull();
    expect(getApiTokenExpiresInMs()).toBeNull();
    const messages = (console.warn as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(messages.some((m) => m.includes('no usable token')), `warned: ${JSON.stringify(messages)}`).toBe(true);
    expect(messages.some((m) => m.includes('unreachable')), 'must not be reported as an outage').toBe(false);
  });

  it('a genuine network failure IS reported as an outage (the other diagnosis)', async () => {
    // The pair to the test above: without it, a fix that simply warned "no usable
    // token" on every failure would satisfy the previous test while destroying the
    // distinction an operator relies on.
    fetchMock.mockRejectedValue(new Error('connection refused'));
    await expect(getApiToken()).resolves.toBeNull();
    const messages = (console.warn as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(messages.some((m) => m.includes('unreachable'))).toBe(true);
  });

  it('a 200 with a non-string token is rejected the same way', async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ token: { nested: 'object' }, expiresInSeconds: 5400 }),
    }));
    await expect(getApiToken()).resolves.toBeNull();
  });
});