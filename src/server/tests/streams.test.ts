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
 * K6R-28: the three failure-semantics assertions below used to expect the RAW
 * upstream error text ("network down", "HTTP 503", "sync throw") on
 * getStreamHealth().error. That leak is exactly what /api/streams/health
 * (registered with no auth guard) was serving. They now assert the bounded
 * StreamErrorKind instead - same subject, tighter contract.
 *
 * HISTORY: this file previously carried four "documents current behavior"
 * tripwires (BUG-1..BUG-4) for known pollKp defects. K6R-25 fixed BUG-1,
 * BUG-2 and BUG-3 by routing pollKp through the shared spaceWeatherParser
 * (parseKpRows), so those three tests now assert the FIXED semantics and are
 * renamed accordingly. BUG-4 was fixed the same way (2026-12-10): the
 * length guard in parseKpLatest is now form-aware, so a legitimate
 * one-sample Form 2 payload reads its value instead of null.
 * K6R-25 also removed the laxer inline rule pollKp used to apply — it accepted
 * out-of-range Kp (e.g. 42) and coerced unparseable cells to a plausible 0.
 * Tests below pin the strict gate; see the "Kp domain gate" describe block.
 * K6R-23 changed parseXrayLatest to return null (not a fabricated 1e-7 B-class
 * reading) when neither flux field is numeric, so the SWPC backoff engages.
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

  it('BUG-4 fixed: single-sample object array returns its Kp value', () => {
    // The Form-1 header guard (`length < 2`) used to reject a LEGITIMATE
    // one-sample Form 2 payload, answering null where 3.67 is the honest
    // read. The guard is now form-aware: object arrays have no header row,
    // so one row is a complete payload (mirrors parseKpRows / BUG-3 fix).
    const data = [{ time_tag: '2026-08-27 12:00', kp: 3.67 }];
    expect(parser.parseKpLatest(data)).toBe(3.67);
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

  it('BUG-4 fixed: single-row Form 1 payload with a data row still reads', () => {
    // Form 1 with exactly header + one data row must keep working — the
    // form-aware guard must not over-tighten the header-form path.
    const data = [
      ['time_tag', 'Kp'],
      ['2026-08-27 12:00', '4.33'],
    ];
    expect(parser.parseKpLatest(data)).toBe(4.33);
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

  it('A6 sweep: falls back to observed_flux when flux is present but non-numeric', () => {
    // BUG-4-class: `obj.flux ?? obj.observed_flux` only falls back when flux is
    // null/undefined, so a row carrying flux:'n/a' (a shape this suite itself
    // documents at the K6R-23 pin below, and liveStreams.test.ts feeds to the
    // pollers) alongside a measured observed_flux was answered null — the valid
    // fallback sample discarded. The sibling pollers (pollXray/pollF107 in
    // liveStreams.ts) already fall back on ANY non-number flux via their
    // `typeof r.flux === 'number' ? r.flux : r.observed_flux` selection, so
    // both readers of the same feed must agree. Genuinely-unusable stays null.
    expect(parser.parseXrayLatest([{ time_tag: 't1', flux: 'n/a', observed_flux: 5e-6 }]))
      .toEqual({ fluxClass: 'C', fluxMagnitude: 5e-6 });
    expect(parser.parseXrayLatest([{ time_tag: 't1', flux: '', observed_flux: 2e-5 }]))
      .toEqual({ fluxClass: 'M', fluxMagnitude: 2e-5 });
    expect(parser.parseXrayLatest([{ time_tag: 't1', flux: 'n/a', observed_flux: 'err' }])).toBeNull();
  });

  it('K6R-23: returns null (NOT a fabricated 1e-7 B-class reading) when neither field is numeric', () => {
    // The old `?? 1e-7` turned "upstream said nothing usable" into "conditions
    // are quiet", and because /api/spaceweather treats null as an unusable leg,
    // it also RESET the SWPC exponential backoff on every malformed response.
    expect(parser.parseXrayLatest([{ time_tag: 't1' }])).toBeNull();
    expect(parser.parseXrayLatest([{ time_tag: 't1', flux: 'n/a' }])).toBeNull();
    expect(parser.parseXrayLatest([{ time_tag: 't1', flux: null, observed_flux: 'x' }])).toBeNull();
    // The genuine B-class baseline is still served when the number IS present.
    expect(parser.parseXrayLatest([{ time_tag: 't1', flux: 1e-7 }])).toEqual({ fluxClass: 'B', fluxMagnitude: 1e-7 });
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
const SATNOGS_URL = 'https://db.satnogs.org/api/tle/?format=json';
const ISS_URL = 'https://api.wheretheiss.at/v1/satellites/25544';
const N2YO_URL = 'https://api.n2yo.com/rest/v1/satellite/tle/25544';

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
  it('kp object-shape poll keeps the FIRST sample (K6R-25/BUG-2 fixed) and filters negatives', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T00:00:00Z'));
    // Row order: A(1.33) B(2.67) C(-1). Form 2 has no header row, so A is real
    // data and must survive; C is negative and the domain gate drops it.
    const streams = await startPolling({ [KP_URL]: kpRows(['t-A', '1.33'], ['t-B', '2.67'], ['t-C', '-1']) });

    const data = streams.getStreamData();
    expect(data.kp).not.toBeNull();
    expect(data.kp!.latest).toEqual({ kp: 2.67, timestamp: 't-B' });
    expect(data.kp!.history).toEqual([
      { kp: 1.33, timestamp: 't-A' },
      { kp: 2.67, timestamp: 't-B' },
    ]);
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

  it('K6R-25/BUG-1 fixed: string[][] kp payload parses through the shared column reader', async () => {
    vi.useFakeTimers();
    // Form 1 is the shape NOAA's planetary-k-index historically served. pollKp
    // used to read .Kp off ARRAY rows → undefined → parseFloat('0') → every row
    // cached as kp=0. It now shares readKpCell with parseKpLatest.
    const streams = await startPolling({
      [KP_URL]: [
        ['time_tag', 'Kp'],
        ['2026-08-27 11:00', '2'],
        ['2026-08-27 12:00', '3.33'],
      ],
    });
    const data = streams.getStreamData();
    expect(data.kp).not.toBeNull();
    expect(data.kp!.latest).toEqual({ kp: 3.33, timestamp: '2026-08-27 12:00' });
    expect(data.kp!.history.map((r) => r.kp)).toEqual([2, 3.33]);
  });

  it('K6R-25/BUG-3 fixed: a single-sample object array now populates the cache', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: kpRows(['only', '3.5']) });
    // The old `raw.length > 1` guard rejected a legitimate one-row response.
    // parseKpRows gates on the DOMAIN, not the row count.
    expect(streams.getStreamData().kp!.latest).toEqual({ kp: 3.5, timestamp: 'only' });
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

/* ------------------------------------------------------------------ */
/* K6R-25 — the Kp domain gate, applied once instead of twice          */
/* ------------------------------------------------------------------ */

describe('parseKpRows — Kp domain gate (K6R-25)', () => {
  it('drops an out-of-range Kp instead of admitting it to the cache', () => {
    // Kp is 0..9. The old inline rule accepted anything >= 0, so a NOAAreply
    // carrying "42" was cached verbatim and served to the operator console.
    const rows = parser.parseKpRows([
      { time_tag: 't1', Kp: '1.67' },
      { time_tag: 't2', Kp: '42' },
      { time_tag: 't3', Kp: '12' },
      { time_tag: 't4', Kp: '9.5' },
      { time_tag: 't5', Kp: '3.33' },
    ]);
    expect(rows).toEqual([
      { kp: 1.67, timestamp: 't1' },
      { kp: 3.33, timestamp: 't5' },
    ]);
    expect(rows.some((r) => r.kp > 9)).toBe(false);
  });

  it('drops an unparseable Kp rather than defaulting it to a plausible 0', () => {
    // The load-bearing case: `parseFloat(x) || 0` used to yield 0, which the
    // kp>=0 filter accepted. A silently-defaulted Kp reads as "conditions are
    // quiet" on a space-weather display when the truth is unknown.
    const rows = parser.parseKpRows([
      { time_tag: 't1', Kp: 'n/a' },
      { time_tag: 't2', Kp: '' },
      { time_tag: 't3', Kp: '   ' },
      { time_tag: 't4' },
      { time_tag: 't5', kp: 'oops' },
      { time_tag: 't6', Kp: '2' },
    ]);
    expect(rows).toEqual([{ kp: 2, timestamp: 't6' }]);
    // Not one fabricated zero escaped.
    expect(rows.some((r) => r.kp === 0)).toBe(false);
  });

  it('returns [] (never a fabricated row) when every sample is unusable', () => {
    expect(parser.parseKpRows([{ time_tag: 't1', Kp: 'n/a' }])).toEqual([]);
    expect(parser.parseKpRows([['time_tag', 'Kp']])).toEqual([]);
    expect(parser.parseKpRows([])).toEqual([]);
    expect(parser.parseKpRows(null)).toEqual([]);
    expect(parser.parseKpRows('nope')).toEqual([]);
  });

  it('keeps the fractional readings NOAA publishes and rejects negatives', () => {
    const rows = parser.parseKpRows([
      ['time_tag', 'Kp'],
      ['2026-08-27 11:00', '3.33'],
      ['2026-08-27 12:00', '-1'],
      ['2026-08-27 13:00', '0'],
    ]);
    expect(rows).toEqual([
      { kp: 3.33, timestamp: '2026-08-27 11:00' },
      { kp: 0, timestamp: '2026-08-27 13:00' },
    ]);
  });
});

describe('liveStreams — the Kp gate reaches the cache, not just the parser', () => {
  it('never caches an out-of-range or defaulted Kp (end-to-end through pollKp)', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [KP_URL]: kpRows(['t-bad', '42'], ['t-worse', 'n/a'], ['t-good', '4.33']),
    });

    const history = streams.getStreamData().kp!.history;
    // Only the in-range reading survives.
    expect(history).toEqual([{ kp: 4.33, timestamp: 't-good' }]);
    expect(streams.getStreamData().kp!.latest.kp).toBe(4.33);
    expect(history.every((r) => r.kp >= 0 && r.kp <= 9)).toBe(true);
  });

  it('leaves the Kp cache null when every upstream sample is unusable (loud, not defaulted)', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: kpRows(['t1', 'n/a'], ['t2', '77']) });
    expect(streams.getStreamData().kp).toBeNull();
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
    expect(streams.getStreamHealth().kp.error).toBe('network');
  });

  it('HTTP error status (res.ok false) sets lastError without touching data', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({ [KP_URL]: kpRows(['t1', '1'], ['t2', '2']) });
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('boom', { status: 503 }))));
    await vi.advanceTimersByTimeAsync(61_000);

    expect(streams.getStreamHealth().kp.error).toBe('http');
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
    expect(streams.getStreamHealth().kp.error).toBe('unknown');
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

describe('liveStreams — SatNOGS / ISS / N2YO feeds (B-plan hub)', () => {
  const L1 = '1 25544U 98067A   26250.50000000  .00000000  00000+0  00000-0 0  9990';
  const L2 = '2 25544  51.6400 200.0000 0000000 000.0000 000.0000 15.50000000    10';

  it('satnogs paginated TLE payload populates the mirror cache', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [SATNOGS_URL]: { results: [{ tle0: 'ISS (ZARYA)', tle1: L1, tle2: L2 }] },
    });
    const data = streams.getStreamData();
    expect(data.satnogs).not.toBeNull();
    expect(data.satnogs!.satellites).toHaveLength(1);
    expect(data.satnogs!.satellites[0]).toMatchObject({ name: 'ISS (ZARYA)', noradId: '25544' });
    expect(data.satnogs!.stale).toBe(false);
    expect(streams.getStreamHealth().satnogs).toMatchObject({ fresh: true, error: null });
  });

  it('satnogs drops invalid TLE pairs instead of caching them', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [SATNOGS_URL]: { results: [{ tle0: 'BOGUS', tle1: 'not a tle', tle2: 'also not' }] },
    });
    expect(streams.getStreamData().satnogs).toBeNull();
    expect(streams.getStreamHealth().satnogs.error).toBe('parse');
  });

  it('iss mirror caches a valid fix and rejects an out-of-range one', async () => {
    vi.useFakeTimers();
    const fix = { latitude: 12.4, longitude: 43.5, altitude: 420.1, velocity: 7.66, timestamp: 1751595300 };
    const streams = await startPolling({ [ISS_URL]: fix });
    expect(streams.getStreamData().iss!.latest).toMatchObject({ latitude: 12.4, longitude: 43.5 });
    expect(streams.getStreamHealth().iss.fresh).toBe(true);

    // Out-of-range fix: dropped, previous fix retained.
    vi.stubGlobal('fetch', vi.fn(okForRoutes({
      [ISS_URL]: { latitude: 120, longitude: 43.5, altitude: 420.1, velocity: 7.66 },
    }) as unknown as typeof fetch));
    await vi.advanceTimersByTimeAsync(16_000);
    expect(streams.getStreamData().iss!.latest.latitude).toBe(12.4);
    expect(streams.getStreamHealth().iss.error).toBe('parse');
  });

  it('iss failure retains the previous fix (negative cache)', async () => {
    vi.useFakeTimers();
    const streams = await startPolling({
      [ISS_URL]: { latitude: 1, longitude: 2, altitude: 420, velocity: 7.6 },
    });
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network down'))));
    await vi.advanceTimersByTimeAsync(16_000);
    expect(streams.getStreamData().iss!.latest.latitude).toBe(1);
    expect(streams.getStreamHealth().iss.error).toBe('network');
  });

  it('n2yo is skipped without a key and populates with one', async () => {
    vi.useFakeTimers();
    vi.stubEnv('N2YO_API_KEY', '');
    const skipped = await startPolling({
      [N2YO_URL]: { tle: `${L1}\r\n${L2}` },
    });
    expect(skipped.getStreamData().n2yo).toBeNull();

    vi.useFakeTimers();
    vi.stubEnv('N2YO_API_KEY', 'test-key');
    const streams = await startPolling({
      [N2YO_URL]: { tle: `${L1}\r\n${L2}` },
    });
    expect(streams.getStreamData().n2yo!.satellites).toHaveLength(1);
    expect(streams.getStreamHealth().n2yo.fresh).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Backlog-7 — pollTles failure semantics                              */
/*                                                                     */
/* Two defects, both confirmed in the shipped `pollTles`:              */
/*   1. The per-satellite `catch` only `log.warn`s and never records   */
/*      `cache.tles.lastError`. Sister pollers (pollKp, pollXray,      */
/*      pollF107) all set `lastError = classifyStreamError(e)` in      */
/*      their catch — this one does not. So a TOTAL TLE failure leaves */
/*      `/api/streams/health` reporting `tles.error: null` while       */
/*      `tles` is also null/stale, i.e. a dead feed reported healthy.  */
/*   2. A partial fleet fetch REPLACES the whole cache with the        */
/*      successful subset (`cache.tles = { data: results, ... }`),     */
/*      silently dropping the satellites that are still perfectly      */
/*      valid from the previous round.                                 */
/* ------------------------------------------------------------------ */
describe('liveStreams — TLE failure semantics (backlog-7)', () => {
  const CELESTRAK_PREFIX = 'https://celestrak.org/NORAD/elements/gp.php';
  // One TLE triple per fleet satellite, matching FLEET_TLE_GROUPS CATNRs so a
  // fully successful poll genuinely populates all six (noradId keys differ).
  const fleetTle = (norad: string, name: string) =>
    `${name}\n1 ${norad}U 98067A   26250.50000000  .00000000  00000+0  00000-0 0  9990\n2 ${norad}  51.6400 200.0000 0000000 000.0000 000.0000 15.50000000    10`;
  const FLEET_URLS: Record<string, { norad: string; name: string }> = {
    [`${CELESTRAK_PREFIX}?CATNR=25544&FORMAT=TLE`]: { norad: '25544', name: 'ISS (ZARYA)' },
    [`${CELESTRAK_PREFIX}?CATNR=40697&FORMAT=TLE`]: { norad: '40697', name: 'SENTINEL-2A' },
    [`${CELESTRAK_PREFIX}?CATNR=39084&FORMAT=TLE`]: { norad: '39084', name: 'LANDSAT 8' },
    [`${CELESTRAK_PREFIX}?CATNR=25994&FORMAT=TLE`]: { norad: '25994', name: 'TERRA' },
    [`${CELESTRAK_PREFIX}?CATNR=35943&FORMAT=TLE`]: { norad: '35943', name: 'RESOURCESAT-2' },
    [`${CELESTRAK_PREFIX}?CATNR=37486&FORMAT=TLE`]: { norad: '37486', name: 'CARTOSAT-2' },
  };
  const allFleetOk: Record<string, unknown> = Object.fromEntries(
    Object.entries(FLEET_URLS).map(([url, { norad, name }]) => [url, fleetTle(norad, name)]),
  );

  it('a TOTAL TLE failure records a classified error and retains previous data', async () => {
    vi.useFakeTimers();
    // First poll: every fleet URL succeeds → 6 satellites, no error.
    const streams = await startPolling(allFleetOk);
    expect(streams.getStreamData().tles!.satellites).toHaveLength(6);
    expect(streams.getStreamHealth().tles.error).toBeNull();

    // Advance past the 2h TLE poll cadence and make EVERY CelesTrak fetch 503.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 503 })) as unknown as typeof fetch);
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);

    const health = streams.getStreamHealth();
    // Failure is surfaced, not silently swallowed (pre-fix: null).
    expect(health.tles.error).toBe('http');
    // Previous data retained — no wipe (pre-fix also retained, but only because
    // a zero-result round wrote nothing; the error is the discriminating pin).
    expect(streams.getStreamData().tles!.satellites).toHaveLength(6);
  });

  it('a PARTIAL fleet fetch merges (retains failed satellites) instead of wiping', async () => {
    vi.useFakeTimers();
    // Seed all six fleet TLEs.
    const streams = await startPolling(allFleetOk);
    expect(streams.getStreamData().tles!.satellites).toHaveLength(6);
    expect(streams.getStreamHealth().tles.error).toBeNull();

    // Second round: only the ISS URL succeeds; every OTHER fleet URL 503s.
    // Pre-fix: cache.tles is REPLACED with the single ISS result — the other
    // five valid TLEs disappear from the fleet view.
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : (input as Request).url ?? String(input);
        const issUrl = `${CELESTRAK_PREFIX}?CATNR=25544&FORMAT=TLE`;
        if (url === issUrl) return Promise.resolve(new Response(fleetTle('25544', 'ISS (ZARYA)'), { status: 200 }));
        if (url.startsWith(CELESTRAK_PREFIX)) return Promise.resolve(new Response('boom', { status: 503 }));
        return Promise.resolve(new Response('nope', { status: 500 }));
      }) as unknown as typeof fetch,
    );
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);

    const data = streams.getStreamData();
    // The five failed satellites were RETAINED from the previous round —
    // the merged cache still holds all six NORAD ids.
    expect(data.tles!.satellites).toHaveLength(6);
    expect(data.tles!.satellites.map((s) => s.noradId).sort()).toEqual(
      ['25544', '25994', '35943', '37486', '39084', '40697'],
    );
    // The partial failure is surfaced, not reported healthy.
    expect(streams.getStreamHealth().tles.error).toBe('http');
  });

  it('a fully successful later round clears the error and refreshes the cache', async () => {
    vi.useFakeTimers();
    const streams = await startPolling(allFleetOk);
    // Partial failure → error recorded.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 503 })) as unknown as typeof fetch);
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);
    expect(streams.getStreamHealth().tles.error).toBe('http');

    // Full success → error cleared, data refreshed.
    vi.stubGlobal('fetch', vi.fn(okForRoutes(allFleetOk) as unknown as typeof fetch));
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);
    expect(streams.getStreamHealth().tles.error).toBeNull();
    expect(streams.getStreamData().tles!.satellites).toHaveLength(6);
  });
});
