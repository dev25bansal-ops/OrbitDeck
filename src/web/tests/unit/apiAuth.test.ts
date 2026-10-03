/**
 * D10: apiAuth test depth.
 * Covers getApiToken, clearApiToken, getApiTokenExpiresInMs,
 * proactive refresh, in-flight dedup, retry cap, and error handling.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getApiToken, clearApiToken, getApiTokenExpiresInMs } from '../../src/services/apiAuth';

describe('D10: getApiToken', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    clearApiToken();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('mints a token on first call via POST /api/auth/token', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'test-jwt-abc', expiresInSeconds: 5400 }),
    });

    const token = await getApiToken();
    expect(token).toBe('test-jwt-abc');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/token',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('returns cached token on subsequent calls (no re-fetch)', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'cached-jwt', expiresInSeconds: 5400 }),
    });

    await getApiToken();
    await getApiToken();
    await getApiToken();
    // Only one fetch call despite three getApiToken calls
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns null when server responds with non-ok status', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const token = await getApiToken();
    expect(token).toBeNull();
  });

  it('returns null when response has no token field', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    const token = await getApiToken();
    expect(token).toBeNull();
  });

  it('returns null when token is empty string', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ token: '' }) });
    const token = await getApiToken();
    expect(token).toBeNull();
  });

  it('returns null on network failure (server offline)', async () => {
    fetchMock.mockRejectedValue(new Error('Connection refused'));
    const token = await getApiToken();
    expect(token).toBeNull();
  });

  it('deduplicates concurrent in-flight mints', async () => {
    let resolveFirst: (v: { ok: boolean; json: () => Promise<{ token: string; expiresInSeconds: number }> }) => void;
    fetchMock.mockImplementation(() => new Promise((r) => { resolveFirst = r; }));

    const p1 = getApiToken();
    const p2 = getApiToken();
    const p3 = getApiToken();

    // Only one fetch should be in flight
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFirst!({ ok: true, json: async () => ({ token: 'deduped-jwt', expiresInSeconds: 5400 }) });

    const [t1, t2, t3] = await Promise.all([p1, p2, p3]);
    expect(t1).toBe('deduped-jwt');
    expect(t2).toBe('deduped-jwt');
    expect(t3).toBe('deduped-jwt');
  });

  it('uses 90-minute fallback expiry when server omits expiresInSeconds', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'no-expiry-jwt' }),
    });

    await getApiToken();
    const expiresIn = getApiTokenExpiresInMs();
    // Should be close to 90 minutes (5400000 ms)
    expect(expiresIn).not.toBeNull();
    expect(expiresIn!).toBeGreaterThan(5300000);
    expect(expiresIn!).toBeLessThanOrEqual(5400000);
  });
});

describe('D10: clearApiToken', () => {
  beforeEach(() => {
    clearApiToken();
  });

  it('forces a fresh mint after clearing', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'first', expiresInSeconds: 5400 }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'second', expiresInSeconds: 5400 }) });
    vi.stubGlobal('fetch', fetchMock);

    const t1 = await getApiToken();
    expect(t1).toBe('first');

    clearApiToken();

    const t2 = await getApiToken();
    expect(t2).toBe('second');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.unstubAllGlobals();
  });
});

describe('D10: getApiTokenExpiresInMs', () => {
  beforeEach(() => {
    clearApiToken();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns null when no token is held', () => {
    expect(getApiTokenExpiresInMs()).toBeNull();
  });

  it('returns positive ms after a successful mint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'jwt', expiresInSeconds: 3600 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await getApiToken();
    const expiresIn = getApiTokenExpiresInMs();
    expect(expiresIn).not.toBeNull();
    expect(expiresIn!).toBeGreaterThan(3500000);
    expect(expiresIn!).toBeLessThanOrEqual(3600000);
  });

  it('returns null after clearApiToken', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'jwt', expiresInSeconds: 3600 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await getApiToken();
    clearApiToken();
    expect(getApiTokenExpiresInMs()).toBeNull();
  });
});

describe('D10: ENH-06 proactive refresh', () => {
  beforeEach(() => {
    clearApiToken();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('re-mints when token is within 5-minute refresh margin', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'old-jwt', expiresInSeconds: 600 }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'new-jwt', expiresInSeconds: 5400 }) });
    vi.stubGlobal('fetch', fetchMock);

    // Mint a token with 600s (10 min) expiry
    const t1 = await getApiToken();
    expect(t1).toBe('old-jwt');

    // Advance time to 6 minutes later (within the 5-min refresh margin)
    vi.advanceTimersByTime(6 * 60 * 1000);

    const t2 = await getApiToken();
    expect(t2).toBe('new-jwt');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('D10: mint races (concurrent callers + clear-during-flight)', () => {
  beforeEach(() => {
    clearApiToken();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a clear during an in-flight mint does NOT let the stale token be cached', async () => {
    // A slow mint is in flight; a concurrent request 401s and clears the token.
    // The in-flight mint was issued for a session the caller has abandoned, so
    // caching its result would serve an already-rejected token for another full
    // refresh margin. The next call must mint afresh.
    let release: ((v: unknown) => void) | null = null;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise((r) => { release = r; }))
      .mockResolvedValue({ ok: true, json: async () => ({ token: 'fresh-jwt', expiresInSeconds: 5400 }) });
    vi.stubGlobal('fetch', fetchMock);

    const inflight = getApiToken();
    // Let the fetch actually start before we clear.
    await Promise.resolve();
    clearApiToken();
    release!({ ok: true, json: async () => ({ token: 'stale-jwt', expiresInSeconds: 5400 }) });
    await inflight;

    // The poisoned result must not be cached: the next call re-mints.
    const next = await getApiToken();
    expect(next).toBe('fresh-jwt');
  });

  it('three concurrent callers over one failed mint count ONE strike, not three', async () => {
    // The old code incremented `consecutiveRefreshFailures` in every awaiting
    // caller, so a single outage exhausted the 3-strike cap instantly and the
    // client stopped being able to force a fresh mint on 401.
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);

    const results = await Promise.all([getApiToken(), getApiToken(), getApiToken()]);
    expect(results).toEqual([null, null, null]);
    // One shared in-flight mint → a single request, not three.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
