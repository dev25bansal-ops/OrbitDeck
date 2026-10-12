/**
 * Regression tests for the K6R-26..K6R-29 hardening of src/streams/liveStreams.ts.
 *
 * Each test below was written to FAIL against the pre-fix bytes preserved in
 * outputs/audit-2026-09-30/backup/liveStreams.ts.PREFIX; the "exact input" that
 * turns each one red is stated above it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyStreamError } from '../src/streams/liveStreams.js';

const KP_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';
const F107_URL = 'https://services.swpc.noaa.gov/json/f107_cm_flux.json';

interface Streams {
  startStreamPolling(): void;
  getStreamData(): Record<string, null | { ageMs: number; stale: boolean }>;
  getStreamHealth(): {
    kp: { fresh: boolean; error: string | null };
    anyFresh: boolean;
  };
}

async function freshStreams(): Promise<Streams> {
  vi.resetModules();
  return (await import('../src/streams/liveStreams.js')) as unknown as Streams;
}

function okForRoutes(routes: Record<string, unknown>) {
  return (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : (input as Request).url ?? String(input);
    const match = Object.keys(routes).find((k) => url.startsWith(k));
    if (!match) return Promise.resolve(new Response('nope', { status: 500 }));
    return Promise.resolve(new Response(JSON.stringify(routes[match]), { status: 200 }));
  };
}

const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

async function startPolling(routes: Record<string, unknown>): Promise<Streams> {
  const streams = await freshStreams();
  vi.stubEnv('DISABLE_STREAMS', '');
  vi.stubGlobal('fetch', vi.fn(okForRoutes(routes) as unknown as typeof fetch));
  streams.startStreamPolling();
  await flush();
  return streams;
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/* ---------------------------------------------------------------- K6R-26 */

describe('K6R-26 pollF107 no longer fabricates a solar-flux reading', () => {
  /**
   * EXACT INPUT THAT TURNS THIS RED against the pre-fix bytes:
   *   [{time_tag:'t-ok', flux:210.5}, {time_tag:'t-na', flux:'n/a'},
   *    {time_tag:'t-missing'}, {time_tag:'t-nan', observed_flux:null}]
   * The old line `(typeof r.flux === 'number' ? r.flux : r.observed_flux) ?? 142.5`
   * turned the last THREE rows into 142.5 sfu each (null ?? 142.5 -> 142.5), so the
   * history had 4 entries. The assertion below requires exactly 1.
   */
  it('drops samples whose flux is absent instead of substituting 142.5', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [KP_URL]: [{ time_tag: 't-k', Kp: '3' }],
      [F107_URL]: [
        { time_tag: 't-ok', flux: 210.5 },
        { time_tag: 't-na', flux: 'n/a' },
        { time_tag: 't-missing' },
        { time_tag: 't-nan', observed_flux: null },
      ],
    });

    const data = streams.getStreamData();
    expect(data.f107).not.toBeNull();
    expect((data.f107 as unknown as { history: unknown[] }).history).toEqual([
      { flux: 210.5, timestamp: 't-ok' },
    ]);
  });

  /**
   * EXACT INPUT THAT TURNS THIS RED: an F10.7 window in which NO cell is numeric.
   * Pre-fix this produced 90 rows of 142.5 sfu; post-fix nothing is invented, so the
   * cache stays null rather than serving a fabricated measurement.
   */
  it('serves no f107 cache at all when every upstream cell is unusable', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [KP_URL]: [{ time_tag: 't-k', Kp: '3' }],
      [F107_URL]: [
        { time_tag: 'a', flux: 'n/a' },
        { time_tag: 'b' },
        { time_tag: 'c', observed_flux: 'err' },
        { time_tag: 'd', flux: null },
      ],
    });

    expect(streams.getStreamData().f107).toBeNull();
  });
});

/* ---------------------------------------------------------------- K6R-27 */

describe('K6R-27 getStreamData carries per-feed freshness', () => {
  /**
   * EXACT INPUT THAT TURNS THIS RED: let the 10-minute kp window lapse, then read
   * the snapshot. Pre-fix the snapshot body was {latest, history, fetchedAt} only,
   * so `stale` was `undefined` and `expect(...).toBe(true)` failed.
   */
  it('marks a lapsed feed stale and agrees with getStreamHealth', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: [{ time_tag: 't', Kp: '2' }] });

    const warm = streams.getStreamData().kp as unknown as { stale: boolean; ageMs: number };
    expect(warm.stale).toBe(false);
    expect(warm.ageMs).toBeLessThan(600_000);

    // Silence the network and cross the 10-minute window; the cache is retained.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('down'))));
    await vi.advanceTimersByTimeAsync(700_000);

    const lapsed = streams.getStreamData().kp as unknown as { stale: boolean; ageMs: number };
    expect(lapsed.stale).toBe(true);
    expect(lapsed.ageMs).toBeGreaterThanOrEqual(600_000);
    // The two views must not disagree - that shared window table is the fix.
    expect(streams.getStreamHealth().kp.fresh).toBe(false);
  });

  it('a feed that was never polled is null, not a zero-age stale object', async () => {
    vi.useFakeTimers();
    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    streams.startStreamPolling();
    await flush();

    expect(streams.getStreamData().kp).toBeNull();
  });
});

/* ---------------------------------------------------------------- K6R-28 */

describe('K6R-28 health errors are a bounded enum, not raw upstream text', () => {
  /**
   * EXACT INPUT THAT TURNS THIS RED: a fetch that rejects with
   *   Error("getaddrinfo ENOTFOUND services.swpc.noaa.gov")
   * Pre-fix cache.kp.lastError was String(e), so the unauthenticated
   * /api/streams/health endpoint returned that whole string, hostname included.
   */
  it('never leaks the raw upstream error string to the health payload', async () => {
    vi.useFakeTimers();
    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('getaddrinfo ENOTFOUND services.swpc.noaa.gov'))),
    );
    streams.startStreamPolling();
    await flush();

    const err = streams.getStreamHealth().kp.error;
    expect(err).not.toBeNull();
    expect(['timeout', 'http', 'network', 'parse', 'unknown']).toContain(err);
    expect(String(err)).not.toContain('ENOTFOUND');
    expect(String(err)).not.toContain('swpc.noaa.gov');
  });

  it('classifies each failure mode into its bounded code', () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(classifyStreamError(abort)).toBe('timeout');
    expect(classifyStreamError(new SyntaxError('Unexpected token'))).toBe('parse');
    expect(classifyStreamError(new Error('HTTP 503'))).toBe('http');
    expect(classifyStreamError(new TypeError('fetch failed'))).toBe('network');
    expect(classifyStreamError(new Error('something odd'))).toBe('unknown');
  });
});

/* ---------------------------------------------------------------- K6R-29 */

describe('K6R-29 poller intervals are unref-ed', () => {
  /**
   * EXACT INPUT THAT TURNS THIS RED: just calling startStreamPolling() with a mocked
   * setInterval. Pre-fix the setInterval(...) results were discarded, so .unref()
   * was never called and the count below was 0, not 8 (five original pollers +
   * SatNOGS TLE, ISS mirror, N2YO).
   */
  it('calls .unref() on all eight poller intervals', async () => {
    vi.useFakeTimers();
    const unref = vi.fn();
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => ({
      unref,
      ref: () => undefined,
      hasRef: () => false,
    })) as never);

    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    streams.startStreamPolling();
    await flush();

    expect(unref).toHaveBeenCalledTimes(8);
  });

  it('schedules no intervals at all when streams are disabled', async () => {
    vi.useFakeTimers();
    const unref = vi.fn();
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => ({
      unref,
      ref: () => undefined,
      hasRef: () => false,
    })) as never);

    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '1');
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    streams.startStreamPolling();
    await flush();

    expect(unref).not.toHaveBeenCalled();
  });
});
