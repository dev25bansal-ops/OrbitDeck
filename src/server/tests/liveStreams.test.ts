import { afterEach, describe, expect, it, vi } from 'vitest';
import { startStreamPolling } from '../src/streams/liveStreams.js';

const KP_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';
const XRAY_URL = 'https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json';
const SW_URL = 'https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json';
const F107_URL = 'https://services.swpc.noaa.gov/json/f107_cm_flux.json';
const TLE_URL = 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE';

const TLE_TEXT =
  'ISS (ZARYA)\n1 25544U 98067A   26250.50000000  .00000000  00000+0  00000-0 0  9990\n2 25544  51.6400 200.0000 0000000 000.0000 000.0000 15.50000000    10';

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------ */
/* helpers — liveStreams caches at MODULE scope, so every cache-reading   */
/* test re-imports it through vi.resetModules() to start from a clean      */
/* slate. tests/setup.ts sets DISABLE_STREAMS=1 globally, so each test     */
/* stubs it to '' to actually enable polling.                              */
/* ------------------------------------------------------------------ */

interface StreamSnapshot {
  [feed: string]: unknown;
}

interface XrayHistoryRow {
  fluxClass: string;
  fluxMagnitude: number;
  timestamp: string;
}

interface Streams {
  startStreamPolling(): void;
  getStreamData(): StreamSnapshot;
  getStreamHealth(): Record<string, unknown> & { anyFresh: boolean };
}

async function freshStreams(): Promise<Streams> {
  vi.resetModules();
  return (await import('../src/streams/liveStreams.js')) as unknown as Streams;
}

/** Route each URL to a canned response; string routes are served as TEXT
 *  (the CelesTrak TLE endpoints answer plain text). Unmatched URLs 500. */
function okForRoutes(routes: Record<string, unknown>) {
  return (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : (input as Request).url ?? String(input);
    const match = Object.keys(routes).find((k) => url.startsWith(k));
    if (!match) return Promise.resolve(new Response('nope', { status: 500 }));
    const v = routes[match];
    return Promise.resolve(new Response(typeof v === 'string' ? v : JSON.stringify(v), { status: 200 }));
  };
}

/** Drain the fire-and-forget poll chains (TLE polls 6 satellites in series). */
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
};

const xrayHistory = (streams: Streams): XrayHistoryRow[] => {
  const xray = streams.getStreamData().xray as { history: XrayHistoryRow[] } | null;
  if (xray === null) throw new Error('expected a cached xray snapshot, got null');
  return xray.history;
};

describe('external stream polling configuration', () => {
  it('DISABLE_STREAMS=1 prevents initial requests and periodic polling', () => {
    vi.useFakeTimers();
    vi.stubEnv('DISABLE_STREAMS', '1');
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    startStreamPolling();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
/* ------------------------------------------------------------------ */
/* NEW-XRAY-1 — pollXray must not invent a B-class reading             */
/*                                                                       */
/* The removed expression was                                         */
/*   (typeof r.flux === 'number' ? r.flux : r.observed_flux) ?? 1e-7   */
/* and 1e-7 is EXACTLY the classifyXray B-class boundary, so every      */
/* unusable row was cached as a real "quiet B" measurement.             */
/* The fix drops unusable rows and leaves the previous cache untouched   */
/* when a window contains nothing usable.                               */
/* ------------------------------------------------------------------ */

describe('NEW-XRAY-1 pollXray drops unusable X-ray samples instead of fabricating 1e-7', () => {
  /**
   * EXACT INPUT THAT TURNS THIS RED against the pre-fix bytes:
   *   [{time_tag:'t-ok', flux:4.2e-5},
   *    {time_tag:'t-na', flux:'n/a'},
   *    {time_tag:'t-missing'},
   *    {time_tag:'t-null', flux:null, observed_flux:null}]
   * Pre-fix the last THREE rows became 1e-7 / 'B' (a real-looking quiet
   * reading), so the snapshot carried 4 rows and `latest` was the
   * fabricated t-null sample. Post-fix only the one measured row survives.
   */
  it('keeps only samples whose flux is a finite number', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [XRAY_URL]: [
        { time_tag: 't-ok', flux: 4.2e-5 },
        { time_tag: 't-na', flux: 'n/a' },
        { time_tag: 't-missing' },
        { time_tag: 't-null', flux: null, observed_flux: null },
      ],
    });

    expect(xrayHistory(streams)).toEqual([
      { fluxClass: 'M', fluxMagnitude: 4.2e-5, timestamp: 't-ok' },
    ]);
    const xray = streams.getStreamData().xray as { latest: XrayHistoryRow };
    expect(xray.latest).toEqual({ fluxClass: 'M', fluxMagnitude: 4.2e-5, timestamp: 't-ok' });
  });

  /**
   * EXACT INPUT THAT TURNS THIS RED: an X-ray window in which NO cell is
   * numeric ([{time_tag:'a',flux:'n/a'},{time_tag:'b'},{time_tag:'c',observed_flux:null}]).
   * Pre-fix that produced a 3-row cache of fabricated 1e-7 B-class samples,
   * so getStreamData().xray was NOT null. Post-fix nothing is invented, so
   * the cache stays null rather than serving measurements that never existed.
   */
  it('serves no xray cache at all when every upstream cell is unusable', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [XRAY_URL]: [
        { time_tag: 'a', flux: 'n/a' },
        { time_tag: 'b' },
        { time_tag: 'c', observed_flux: null },
        { time_tag: 'd', flux: null, observed_flux: 'err' },
      ],
    });

    expect(streams.getStreamData().xray).toBeNull();
  });

  /**
   * EXACT INPUT THAT TURNS THIS RED: a full 360-row window where only the
   * FIRST row carries a flux number. This is the blast radius named in the
   * finding - pre-fix one bad response fabricated up to 360 samples, and the
   * 180-row snapshot window was entirely invented. Post-fix exactly one
   * measured sample survives.
   */
  it('does not let one malformed response fabricate a whole window', async () => {
    vi.useFakeTimers();
    const window = Array.from({ length: 360 }, (_, i) =>
      i === 0 ? { time_tag: 't-real', flux: 1.5e-6 } : { time_tag: `t-bad-${i}` },
    );
    const streams = await startPolling({ [XRAY_URL]: window });

    const history = xrayHistory(streams);
    expect(history).toHaveLength(1);
    expect(history[0]).toEqual({ fluxClass: 'C', fluxMagnitude: 1.5e-6, timestamp: 't-real' });
  });

  /**
   * EXACT INPUT THAT TURNS THIS RED: [{flux:1e-7},{time_tag:'t-bad'}]. A genuine
   * B-class baseline sits next to a malformed row; pre-fix the snapshot had 2
   * rows and the fabricated t-bad row won `latest`. This also pins that the
   * fix did NOT over-correct: a real 1e-7 reading is still classified 'B'.
   */
  it('still classifies a genuine 1e-7 reading as B while dropping its neighbour', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [XRAY_URL]: [{ flux: 1e-7 }, { time_tag: 't-bad' }],
    });

    const history = xrayHistory(streams);
    expect(history).toEqual([{ fluxClass: 'B', fluxMagnitude: 1e-7, timestamp: expect.any(String) }]);
  });

  /**
   * EXACT INPUT THAT TURNS THIS RED: [{observed_flux:3e-6}] - observed_flux is
   * the documented NOAA fallback and must survive the new gate. This guards
   * the fix against dropping legitimate readings as collateral damage.
   */
  it('accepts observed_flux when flux is absent, and classifies it', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [XRAY_URL]: [{ time_tag: 'w1', observed_flux: 3e-6 }],
    });

    expect(xrayHistory(streams)).toEqual([
      { fluxClass: 'C', fluxMagnitude: 3e-6, timestamp: 'w1' },
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* K6R-36 — the rest of the liveStreams layer                           */
/*                                                                       */
/* The file previously held a single DISABLE_STREAMS=1 case, so a whole   */
/* layer of production code had no home. These are the valuable cases      */
/* folded in from tests/streams.test.ts (read-only reference; that file   */
/* is NOT edited or deleted here) plus the xray window bounds that only   */
/* this file exercised.                                                   */
/* ------------------------------------------------------------------ */

describe('liveStreams — poll-driven cache population', () => {
  it('kp object-shape poll keeps the first sample and drops out-of-range readings', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T00:00:00Z'));
    const streams = await startPolling({
      [KP_URL]: [
        { time_tag: 't-A', Kp: '1.33' },
        { time_tag: 't-B', Kp: '2.67' },
        { time_tag: 't-C', Kp: '-1' },
        { time_tag: 't-D', Kp: '42' },
      ],
    });

    const kp = streams.getStreamData().kp as { latest: { kp: number }; history: { kp: number }[]; fetchedAt: string };
    expect(kp.latest).toEqual({ kp: 2.67, timestamp: 't-B' });
    expect(kp.history.map((r) => r.kp)).toEqual([1.33, 2.67]);
    expect(kp.fetchedAt).toBe('2026-09-19T00:00:00.000Z');
  });

  it('a header-only kp response leaves the cache null', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: [['time_tag', 'Kp']] });
    expect(streams.getStreamData().kp).toBeNull();
  });

  it('caps the kp snapshot history at 48 samples', async () => {
    vi.useFakeTimers();
    const many = Array.from({ length: 60 }, (_, i) => ({ time_tag: `t${i}`, Kp: String(i % 9) }));
    const streams = await startPolling({ [KP_URL]: many });

    const kp = streams.getStreamData().kp as { history: { kp: number }[] };
    expect(kp.history).toHaveLength(48);
    expect(kp.history[47].kp).toBe(59 % 9);
  });

  it('caps the xray snapshot history at 180 samples', async () => {
    vi.useFakeTimers();
    const window = Array.from({ length: 240 }, (_, i) => ({ time_tag: `t${i}`, flux: 1e-6 }));
    const streams = await startPolling({ [XRAY_URL]: window });

    const xray = streams.getStreamData().xray as { history: XrayHistoryRow[] };
    expect(xray.history).toHaveLength(180);
    expect(xray.history[179].timestamp).toBe('t239');
  });

  it('solar wind preserves null fields rather than coercing them to zero', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [SW_URL]: [
        { time_tag: 'w1', proton_speed: 412.5, proton_density: null, proton_temperature: 100000 },
        { time_tag: 'w2', proton_speed: null, proton_density: 5.2, proton_temperature: null },
      ],
    });

    const sw = streams.getStreamData().solarWind as { latest: Record<string, unknown> };
    expect(sw.latest).toEqual({ density: 5.2, speed: null, temperature: null, timestamp: 'w2' });
  });

  it('a missing/unreadable endpoint does not corrupt the other caches', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [KP_URL]: [{ time_tag: 't1', Kp: '1' }, { time_tag: 't2', Kp: '2' }],
    });

    const data = streams.getStreamData();
    expect((data.kp as { latest: { kp: number } }).latest.kp).toBe(2);
    expect(data.xray).toBeNull();
    expect(data.solarWind).toBeNull();
    expect(data.f107).toBeNull();
    expect(data.tles).toBeNull();
    // Each unpolled feed reports its own bounded error kind, never raw text.
    const health = streams.getStreamHealth();
    expect((health.xray as { error: string }).error).toBe('http');
    expect((health.solarWind as { error: string }).error).toBe('http');
  });

  it('parses a CelesTrak TLE triplet into a satellite record', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [TLE_URL]: TLE_TEXT });

    const tles = streams.getStreamData().tles as { satellites: { name: string; noradId: string }[] } | null;
    expect(tles).not.toBeNull();
    expect(tles!.satellites).toHaveLength(1);
    expect(tles!.satellites[0]).toMatchObject({ name: 'ISS (ZARYA)', noradId: '25544' });
  });
});

describe('liveStreams — failure semantics', () => {
  /**
   * EXACT INPUT THAT TURNS THIS RED if the cache were wiped on failure: prime
   * kp, then make every fetch reject and cross the 60 s poll interval.
   * A retained cache still answers with kp=2 AND a bounded 'network' error,
   * so a stale feed is never silently indistinguishable from a wiped one.
   */
  it('retains the previous cache and records a bounded error when a poll fails', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [KP_URL]: [{ time_tag: 't1', Kp: '1' }, { time_tag: 't2', Kp: '2' }],
    });
    expect((streams.getStreamData().kp as { latest: { kp: number } }).latest.kp).toBe(2);

    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network down'))));
    await vi.advanceTimersByTimeAsync(61_000);

    const kp = streams.getStreamData().kp as { latest: { kp: number } };
    expect(kp.latest.kp).toBe(2);
    const health = streams.getStreamHealth();
    expect((health.kp as { error: string }).error).toBe('network');
    expect(String((health.kp as { error: string }).error)).not.toContain('network down');
  });

  it('an unparseable JSON body leaves the cache null and records a parse error', async () => {
    vi.useFakeTimers();
    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{not json', { status: 200 })) as unknown as typeof fetch,
    );
    streams.startStreamPolling();
    await flush();

    expect((streams.getStreamHealth().kp as { error: string }).error).toBe('parse');
    expect(streams.getStreamData().kp).toBeNull();
  });

  it('anyFresh is false when no feed was ever polled', async () => {
    vi.useFakeTimers();
    const streams = await freshStreams();
    const health = streams.getStreamHealth();
    expect(health.anyFresh).toBe(false);
    for (const feed of ['kp', 'xray', 'solarWind', 'f107', 'tles']) {
      expect((health[feed] as { fresh: boolean }).fresh).toBe(false);
    }
  });
});
