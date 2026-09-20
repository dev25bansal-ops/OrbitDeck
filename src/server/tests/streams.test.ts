/**
 * D04 — Unit suite for the server live-streams layer.
 *
 * Covers:
 *  - spaceWeatherParser: both documented NOAA Kp shapes plus edge cases
 *    (empty/short arrays, missing 'Kp' header column, non-numeric values,
 *    object-form `.kp` lowercase fallback, null returns), classifyXray
 *    class boundaries, and parseXrayLatest flux preference/fallback.
 *  - liveStreams: poll-driven cache population through startStreamPolling()
 *    with a stubbed global fetch (no network, fake timers), snapshot shape
 *    from getStreamData(), failure semantics (lastError set, previous cache
 *    retained), fresh()/health windows, and sync-throw vs rejecting fetch.
 *
 * FINDINGS (documented, NOT fixed here — test-depth ticket is read-only on
 * src/). liveStreams.pollKp only handles the object-array response shape and
 * even then with two deviations from the parser's documented contract:
 *  - BUG-1: the primary documented string[][] (header-row) shape parses to
 *    kp=0 for every row (array rows have no .Kp property → parseFloat('0')).
 *  - BUG-2: slice(1) drops the FIRST sample of object-shape responses (it
 *    assumes a header row that does not exist in the object form).
 *  - BUG-3: the `raw.length > 1` guard rejects legitimate single-sample
 *    object arrays (cache stays null for a one-row NOAA payload).
 *  - BUG-4: spaceWeatherParser.parseKpLatest shares the same `length < 2`
 *    guard, so a legitimate one-sample Form 2 payload parses to null.
 * Each bug has an explicit "documents current behavior" test below so a
 * future fix will trip a red test rather than silently change semantics.
 *
 * Cache isolation: liveStreams keeps a MODULE-LEVEL cache, so every
 * liveStreams test re-imports the module via vi.resetModules() to start
 * from a clean slate. The module under test only schedules work when
 * startStreamPolling() is called, so all liveStreams tests run under
 * vi.useFakeTimers with DISABLE_STREAMS stubbed to '' (global setup sets
 * it to '1').
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

type Parser = typeof import('../src/streams/spaceWeatherParser.js');
type Streams = typeof import('../src/streams/liveStreams.js');

let parser: Parser;

beforeAll(async () => {
  parser = await import('../src/streams/spaceWeatherParser.js');
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------ */
/* spaceWeatherParser — parseKpLatest                                  */
/* ------------------------------------------------------------------ */

describe('parseKpLatest — Form 1 (string[][] with header row)', () => {
  it('reads the Kp column from the latest data row', () => {
    const data = [
      ['time_tag', 'Kp', 'a_running'],
      ['2026-08-27 11:00', '2', '12'],
      ['2026-08-27 12:00', '3.33', '18'],
    ];
    expect(parser.parseKpLatest(data)).toBe(3.33);
  });

  it('accepts numeric Kp cells', () => {
    const data = [['time_tag', 'Kp'], ['2026-08-27 12:00', 4]];
    expect(parser.parseKpLatest(data)).toBe(4);
  });

  it('finds Kp even when the column is not at index 1', () => {
    const data = [
      ['Kp', 'time_tag', 'a_running'],
      ['5', '2026-08-27 12:00', '90'],
    ];
    expect(parser.parseKpLatest(data)).toBe(5);
  });

  it('falls back to column index 1 when the header has no Kp column', () => {
    const data = [
      ['time_tag', 'estimated_kp', 'a_running'],
      ['2026-08-27 12:00', '2.67', '16'],
    ];
    expect(parser.parseKpLatest(data)).toBe(2.67);
  });

  it('returns null for a non-numeric Kp cell in Form 1', () => {
    const data = [
      ['time_tag', 'Kp'],
      ['2026-08-27 12:00', 'not-a-number'],
    ];
    expect(parser.parseKpLatest(data)).toBeNull();
  });
});

describe('parseKpLatest — Form 2 (array of objects)', () => {
  it('reads the .Kp property (case-sensitive NOAA convention)', () => {
    const data = [
      { time_tag: '2026-08-27 11:00', Kp: '1.33' },
      { time_tag: '2026-08-27 12:00', Kp: '2.00' },
    ];
    expect(parser.parseKpLatest(data)).toBe(2);
  });

  it('BUG-4 (documents current behavior): single-sample object array returns null', () => {
    // The `data.length < 2` guard is designed for the header-row Form 1,
    // but it also rejects a LEGITIMATE one-sample Form 2 payload — the
    // parser answers null where 3.67 is the honest read.
    const data = [{ time_tag: '2026-08-27 12:00', kp: 3.67 }];
    expect(parser.parseKpLatest(data)).toBeNull();
  });

  it('reads lowercase .kp from a multi-row object array when .Kp is absent', () => {
    const data = [
      { time_tag: '2026-08-27 11:00', kp: 1.33 },
      { time_tag: '2026-08-27 12:00', kp: 3.67 },
    ];
    expect(parser.parseKpLatest(data)).toBe(3.67);
  });

  it('returns null when neither .Kp nor .kp is numeric', () => {
    const data = [{ time_tag: '2026-08-27 12:00', Kp: 'n/a' }];
    expect(parser.parseKpLatest(data)).toBeNull();
  });

  it('returns null when the object has no Kp/kp fields at all', () => {
    const data = [{ time_tag: '2026-08-27 12:00', other: 1 }];
    expect(parser.parseKpLatest(data)).toBeNull();
  });
});

describe('parseKpLatest — malformed inputs', () => {
  it('returns null for an empty array', () => {
    expect(parser.parseKpLatest([])).toBeNull();
  });

  it('returns null for a single-element array (header only)', () => {
    expect(parser.parseKpLatest([['time_tag', 'Kp']])).toBeNull();
  });

  it('returns null for non-array input', () => {
    expect(parser.parseKpLatest(null)).toBeNull();
    expect(parser.parseKpLatest('nope')).toBeNull();
    expect(parser.parseKpLatest({ Kp: '2' })).toBeNull();
  });
});

describe('classifyXray', () => {
  it('classifies class boundaries exactly', () => {
    expect(parser.classifyXray(1e-4)).toBe('X');
    expect(parser.classifyXray(9.9e-5)).toBe('M');
    expect(parser.classifyXray(1e-5)).toBe('M');
    expect(parser.classifyXray(1e-6)).toBe('C');
    expect(parser.classifyXray(1e-7)).toBe('B');
    expect(parser.classifyXray(1e-8)).toBe('A');
    expect(parser.classifyXray(0)).toBe('A');
  });
});

describe('parseXrayLatest', () => {
  it('prefers flux over observed_flux', () => {
    const sample = parser.parseXrayLatest([{ time_tag: 't1', observed_flux: 5e-6, flux: 2e-6 }]);
    expect(sample).toEqual({ fluxClass: 'C', fluxMagnitude: 2e-6 });
  });

  it('falls back to observed_flux when flux is missing', () => {
    const sample = parser.parseXrayLatest([{ observed_flux: 5e-5 }]);
    expect(sample).toEqual({ fluxClass: 'M', fluxMagnitude: 5e-5 });
  });

  it('defaults to the 1e-7 B-class baseline when both fields are missing', () => {
    const sample = parser.parseXrayLatest([{ time_tag: 't1' }]);
    expect(sample).toEqual({ fluxClass: 'B', fluxMagnitude: 1e-7 });
  });

  it('returns null for empty or non-object arrays', () => {
    expect(parser.parseXrayLatest([])).toBeNull();
    expect(parser.parseXrayLatest([null])).toBeNull();
    expect(parser.parseXrayLatest('nope')).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* liveStreams — cache, snapshot, failure semantics, health windows    */
/* ------------------------------------------------------------------ */

const KP_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';
const XRAY_URL = 'https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json';
const SW_URL = 'https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json';
const F107_URL = 'https://services.swpc.noaa.gov/json/f107_cm_flux.json';
const TLE_URL = 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE';

/** Fresh module instance per test — liveStreams caches at module scope. */
async function freshStreams(): Promise<Streams> {
  vi.resetModules();
  return (await import('../src/streams/liveStreams.js')) as Streams;
}

/** Route each URL to a canned response; string routes are served as TEXT
 *  (TLE endpoints answer plain text), everything else as JSON. Unmatched → 500. */
function okForRoutes(routes: Record<string, unknown>) {
  return (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : (input as Request).url ?? String(input);
    const match = Object.keys(routes).find((k) => url.startsWith(k));
    if (!match) return Promise.resolve(new Response('nope', { status: 500 }));
    const v = routes[match];
    const body = typeof v === 'string' ? v : JSON.stringify(v);
    return Promise.resolve(new Response(body, { status: 200 }));
  };
}

/** Drain the fire-and-forget poll chains (TLE polls 6 sequential fetches). */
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

/** pollKp's ONLY supported shape today: array of objects (see BUG-1). */
const kpRows = (
  ...rows: Array<[string, string | number]>
): Array<{ time_tag: string; Kp: string | number }> =>
  rows.map(([time_tag, Kp]) => ({ time_tag, Kp }));

describe('liveStreams — successful polls populate the cache', () => {
  it('kp object-shape poll: first sample dropped (BUG-2), negatives filtered', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T00:00:00Z'));
    // Row order: A(1.33) B(2.67) C(-1). slice(1) drops A — BUG-2 finding;
    // C is dropped by the kp>=0 filter. Only B survives.
    const streams = await startPolling({ [KP_URL]: kpRows(['t-A', '1.33'], ['t-B', '2.67'], ['t-C', '-1']) });

    const data = streams.getStreamData();
    expect(data.kp).not.toBeNull();
    expect(data.kp!.latest).toEqual({ kp: 2.67, timestamp: 't-B' });
    expect(data.kp!.history).toEqual([{ kp: 2.67, timestamp: 't-B' }]);
    expect(data.kp!.fetchedAt).toBe('2026-09-19T00:00:00.000Z');
  });

  it('kp history is capped at 48 samples in the snapshot', async () => {
    vi.useFakeTimers();
    const many = Array.from({ length: 60 }, (_, i) => ({
      time_tag: `t${i}`,
      Kp: String(i % 9),
    }));
    const streams = await startPolling({ [KP_URL]: many });

    const history = streams.getStreamData().kp!.history;
    expect(history).toHaveLength(48);
    expect(history[history.length - 1].kp).toBe(59 % 9);
  });

  it('BUG-1 (documents current behavior): string[][] kp payload parses to kp=0 rows', async () => {
    vi.useFakeTimers();
    // The parser's Form-1 shape is what NOAA's planetary-k-index historically
    // served; pollKp reads .Kp off ARRAY rows → undefined → parseFloat('0').
    const streams = await startPolling({
      [KP_URL]: [
        ['time_tag', 'Kp'],
        ['2026-08-27 11:00', '2'],
        ['2026-08-27 12:00', '3.33'],
      ],
    });
    const data = streams.getStreamData();
    expect(data.kp).not.toBeNull();
    expect(data.kp!.latest.kp).toBe(0); // NOT 3.33 — the BUG-1 symptom
    expect(data.kp!.history.every((r) => r.kp === 0)).toBe(true);
  });

  it('BUG-3 (documents current behavior): single-sample object array leaves cache null', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: kpRows(['only', '3.5']) });
    // `raw.length > 1` rejects a legitimate one-row response — BUG-3.
    expect(streams.getStreamData().kp).toBeNull();
  });

  it('xray rows are classified and solar wind null fields are preserved', async () => {
    vi.useFakeTimers();
    const xray = [{ time_tag: 't1', flux: 4.2e-5 }, { time_tag: 't2', observed_flux: 3e-6 }];
    const wind = [
      { time_tag: 'w1', proton_speed: 412.5, proton_density: null, proton_temperature: 100000 },
      { time_tag: 'w2', proton_speed: null, proton_density: 5.2, proton_temperature: null },
    ];
    const streams = await startPolling({ [XRAY_URL]: xray, [SW_URL]: wind });

    const data = streams.getStreamData();
    expect(data.xray!.latest).toEqual({ fluxClass: 'C', fluxMagnitude: 3e-6, timestamp: 't2' });
    expect(data.xray!.history).toHaveLength(2);
    expect(data.solarWind!.latest).toEqual({ density: 5.2, speed: null, temperature: null, timestamp: 'w2' });
  });

  it('a header-only (length<=1) kp response leaves the cache null', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: [['time_tag', 'Kp']] });
    expect(streams.getStreamData().kp).toBeNull();
  });

  it('unparsed endpoints do not corrupt unrelated caches', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: kpRows(['t1', '1'], ['t2', '2']) });
    const data = streams.getStreamData();
    expect(data.kp!.latest.kp).toBe(2);
    expect(data.xray).toBeNull();
    expect(data.solarWind).toBeNull();
    expect(data.f107).toBeNull();
    expect(data.tles).toBeNull();
  });
});

describe('liveStreams — failure semantics', () => {
  it('fetch rejection sets lastError and retains the previous cache', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: kpRows(['t1', '1'], ['t2', '2']) });
    expect(streams.getStreamData().kp!.latest.kp).toBe(2);

    // Now every fetch rejects; the kp interval (60s) re-polls and fails.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network down'))));
    await vi.advanceTimersByTimeAsync(61_000);

    const data = streams.getStreamData();
    expect(data.kp).not.toBeNull();
    expect(data.kp!.latest.kp).toBe(2); // previous data retained — no wipe
    expect(streams.getStreamHealth().kp.error).toContain('network down');
  });

  it('HTTP error status (res.ok false) sets lastError without touching data', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: kpRows(['t1', '1'], ['t2', '2']) });
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('boom', { status: 503 }))));
    await vi.advanceTimersByTimeAsync(61_000);

    expect(streams.getStreamHealth().kp.error).toContain('HTTP 503');
    expect(streams.getStreamData().kp!.latest.kp).toBe(2);
  });

  it('a synchronously-throwing fetch is caught (no unhandled rejection)', async () => {
    vi.useFakeTimers();
    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    const boom = vi.fn(() => {
      throw new Error('sync throw before promise');
    });
    vi.stubGlobal('fetch', boom as unknown as typeof fetch);
    expect(() => streams.startStreamPolling()).not.toThrow();
    await flush();
    await vi.advanceTimersByTimeAsync(61_000);

    expect(boom).toHaveBeenCalled();
    expect(streams.getStreamHealth().kp.error).toContain('sync throw');
    expect(streams.getStreamData().kp).toBeNull();
  });

  it('unparseable JSON body (res.json() rejects) sets lastError, cache untouched', async () => {
    vi.useFakeTimers();
    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{not json', { status: 200 })) as unknown as typeof fetch,
    );
    streams.startStreamPolling();
    await flush();
    expect(streams.getStreamHealth().kp.error).not.toBeNull();
    expect(streams.getStreamData().kp).toBeNull();
  });
});

describe('liveStreams — fresh()/health windows', () => {
  const TLE_TEXT =
    'ISS (ZARYA)\n1 25544U 98067A   26250.50000000  .00000000  00000+0  00000-0 0  9990\n2 25544  51.6400 200.0000 0000000 000.0000 000.0000 15.50000000    10';

  it('sources are fresh right after a poll and stale past their TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T00:00:00Z'));
    const streams = await startPolling({
      [KP_URL]: kpRows(['t1', '1'], ['t2', '2']),
      [XRAY_URL]: [{ time_tag: 't1', flux: 1e-6 }],
      [SW_URL]: [{ time_tag: 'w1', proton_speed: 400 }],
      [F107_URL]: [{ time_tag: 'f1', flux: 142 }],
      [TLE_URL]: TLE_TEXT,
    });

    let health = streams.getStreamHealth();
    expect(health.kp).toMatchObject({ fresh: true, error: null });
    expect(health.xray.fresh).toBe(true);
    expect(health.solarWind.fresh).toBe(true);
    expect(health.f107.fresh).toBe(true);
    expect(health.tles.fresh).toBe(true);
    expect(health.anyFresh).toBe(true);
    expect(streams.getStreamData().tles!.satellites).toHaveLength(1);

    // Silence the network, then cross the 10-min fresh window for kp/xray/sw
    // (f107 TTL is 2h, tles TTL is 6h — they stay fresh).
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('down'))));
    await vi.advanceTimersByTimeAsync(11 * 60_000);

    health = streams.getStreamHealth();
    expect(health.kp.fresh).toBe(false);
    expect(health.xray.fresh).toBe(false);
    expect(health.solarWind.fresh).toBe(false);
    expect(health.f107.fresh).toBe(true);
    expect(health.tles.fresh).toBe(true);
    expect(health.anyFresh).toBe(true);
  });

  it('anyFresh is false when no source was ever fetched (ts = 0)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T00:00:00Z'));
    const streams = await freshStreams();
    const health = streams.getStreamHealth();
    expect(health.kp.fresh).toBe(false);
    expect(health.tles.fresh).toBe(false);
    expect(health.anyFresh).toBe(false);
  });
});
