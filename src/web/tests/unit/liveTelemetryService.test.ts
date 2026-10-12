import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  parseKpFromNoaa,
  liveTelemetryService,
  probeDatasetPresence,
  __resetDatasetPresenceProbe,
} from '../../src/services/liveTelemetryService';

// B-08: NOAA SWPC has served the planetary-K-index response in TWO different
// shapes over the years. This test pins down both so we don't regress to the
// "always null" bug that was fixed in C-2 of the analysis report.
//
// Form A — string-tuple (legacy SWPC JSON):
//   [["time_tag","Kp","a_running",...],["2026-08-27 12:00","2","12",...]]
//
// Form B — object (some mirrors + the newer SWPC surface):
//   [{Kp: 2, time_tag: "2026-08-27 12:00", a_running: "12", ...}]

describe('parseKpFromNoaa — NOAA Kp parser (B-08)', () => {
  it('parses the string-tuple form (legacy SWPC)', () => {
    const data = [
      ['time_tag', 'Kp', 'a_running', 'station_count'],
      ['2026-08-27 00:00', '1', '5', '8'],
      ['2026-08-27 03:00', '3', '17', '8'],
      ['2026-08-27 06:00', '5', '48', '8'], // latest
    ];
    expect(parseKpFromNoaa(data)).toBe(5);
  });

  it('parses the object form (newer mirrors / proxies)', () => {
    const data = [
      { time_tag: '2026-08-27 00:00', Kp: 1, a_running: 5, station_count: 8 },
      { time_tag: '2026-08-27 03:00', Kp: 3, a_running: 17, station_count: 8 },
      { time_tag: '2026-08-27 06:00', Kp: 4, a_running: 32, station_count: 8 },
    ];
    expect(parseKpFromNoaa(data)).toBe(4);
  });

  it('handles object form with lowercase "kp" key', () => {
    const data = [
      { time_tag: '2026-08-27 00:00', kp: 2 },
      { time_tag: '2026-08-27 03:00', kp: 6 },
    ];
    expect(parseKpFromNoaa(data)).toBe(6);
  });

  it('handles object form with string-encoded Kp', () => {
    const data = [
      { time_tag: '2026-08-27 00:00', Kp: '2.67' },
      { time_tag: '2026-08-27 03:00', Kp: '4.33' },
    ];
    expect(parseKpFromNoaa(data)).toBeCloseTo(4.33, 5);
  });

  it('defaults to column index 1 if header row has no "Kp"', () => {
    const data = [
      ['time_tag', 'value'],
      ['2026-08-27 00:00', '2'],
      ['2026-08-27 03:00', '7'],
    ];
    expect(parseKpFromNoaa(data)).toBe(7);
  });

  it('returns null for an empty / single-row array', () => {
    expect(parseKpFromNoaa([])).toBeNull();
    expect(parseKpFromNoaa([['time_tag', 'Kp']])).toBeNull();
  });

  it('returns null for non-numeric Kp values', () => {
    const data = [
      { Kp: 'not-a-number', time_tag: '2026-08-27 00:00' },
      { Kp: 'still-not', time_tag: '2026-08-27 03:00' },
    ];
    expect(parseKpFromNoaa(data)).toBeNull();
  });

  it('falls back to column index 1 when no "Kp" column is in the header (legacy order)', () => {
    // Real-world NOAA payloads always include "Kp" in the header, but the
    // legacy fallback (column 1) is exercised here for defence-in-depth.
    const data = [
      ['time_tag', 'value'],
      ['2026-08-27 00:00', '2'],
      ['2026-08-27 03:00', '7'],
    ];
    expect(parseKpFromNoaa(data)).toBe(7);
  });

  it('handles a single-column tuple where Kp is column 0', () => {
    // Defensive: if NOAA ever trims the response to a single value column
    const data = [['Kp'], ['3'], ['6']];
    // headerRow.indexOf('Kp') returns 0 → column 0 → latest row value '6' → 6
    expect(parseKpFromNoaa(data)).toBe(6);
  });
});

describe('liveTelemetryService — fetchRealKpIndex end-to-end (B-08)', () => {
  it('caches and returns the parsed Kp value across calls', async () => {
    const realFetch = globalThis.fetch;
    const fakeTuple = [
      ['time_tag', 'Kp', 'a_running'],
      ['2026-08-27 00:00', '1', '5'],
      ['2026-08-27 03:00', '4', '37'],
    ];
    globalThis.fetch = (async () =>
      ({
        ok: true,
        json: async () => fakeTuple,
      } as unknown as Response)) as typeof fetch;
    try {
      // Reset internal rate-limit gate
      (liveTelemetryService as unknown as { lastKpFetch: number }).lastKpFetch = 0;
      const v1 = await liveTelemetryService.fetchRealKpIndex();
      expect(v1).toBe(4);
      // Subsequent call within the 30s window should hit the cache and return the same value
      (liveTelemetryService as unknown as { lastKpFetch: number }).lastKpFetch = Date.now();
      const v2 = await liveTelemetryService.fetchRealKpIndex();
      expect(v2).toBe(4);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

// ─── D-09 sibling site: unvalidated upstream JSON becomes NaN physics ───────
// fetchLiveSatelliteCoordinates() is the upstream boundary that
// physicsEngine.pollLiveExternalFeeds() writes straight into the twin:
// `Math.abs(liveCoords.altKm - modelAlt) < 150` then `state.latitudeDeg =
// liveCoords.lat` / `state.longitudeDeg = (liveCoords.lng + 360) % 360`
// (physicsEngine.ts:128-139). physicsEngine is not this file's to change, so the
// contract those lines depend on is "non-null ⇒ every field is a usable number".
// Every rejected shape below therefore has to come back as the documented `null`
// — never a partially-populated object.
//
// JSON has no `NaN` literal, but it does have exponents: `1e400` is *valid* JSON
// and decodes to Infinity, which both `typeof x === 'number'` and
// `!Number.isNaN(x)` let through. Cases marked "JSON 1e400" parse a real body so
// the suite does not lean on a hand-crafted Infinity to make its point.

type LiveCoords = { lat: number; lng: number; altKm: number; velKmS: number };

const VALID_ORBIT_PAYLOAD = {
  latitude: 41.2,
  longitude: -102.5,
  altitude: 420.5,
  velocity: 27580,
};

/** Stub the wheretheiss.at proxy and clear the service's own 4 s cadence gate. */
const readOrbitFrame = async (payload: unknown): Promise<LiveCoords | null> => {
  (liveTelemetryService as unknown as { lastOrbitFetch: number }).lastOrbitFetch = 0;
  global.fetch = (async () =>
    ({ ok: true, json: async () => payload } as unknown as Response)) as typeof fetch;
  return liveTelemetryService.fetchLiveSatelliteCoordinates();
};

const stubJsonResponse = (payload: unknown, ok = true) => {
  global.fetch = (async () =>
    ({ ok, json: async () => payload } as unknown as Response)) as typeof fetch;
};

const everyFieldIsFinite = (frame: LiveCoords | null): boolean =>
  frame !== null && Object.values(frame).every((n) => Number.isFinite(n));

const REJECTED_ORBIT_PAYLOADS: { name: string; payload: unknown }[] = [
  { name: 'an empty object ({})', payload: {} },
  { name: 'a bare "lat" key instead of "latitude"', payload: { lat: 41.2 } },
  { name: 'a JSON null body', payload: null },
  { name: 'an array body', payload: [41.2, -102.5] },
  { name: 'a string body', payload: 'latitude=41.2' },
  { name: 'missing longitude', payload: { latitude: 41.2, altitude: 420.5, velocity: 27580 } },
  { name: 'missing altitude', payload: { latitude: 41.2, longitude: -102.5, velocity: 27580 } },
  { name: 'missing velocity', payload: { latitude: 41.2, longitude: -102.5, altitude: 420.5 } },
  { name: 'a null latitude', payload: { ...VALID_ORBIT_PAYLOAD, latitude: null } },
  { name: 'a null longitude', payload: { ...VALID_ORBIT_PAYLOAD, longitude: null } },
  { name: 'a null altitude', payload: { ...VALID_ORBIT_PAYLOAD, altitude: null } },
  { name: 'a string-number latitude', payload: { ...VALID_ORBIT_PAYLOAD, latitude: '41.2' } },
  { name: 'a non-numeric longitude', payload: { ...VALID_ORBIT_PAYLOAD, longitude: 'abc' } },
  { name: 'a non-numeric velocity', payload: { ...VALID_ORBIT_PAYLOAD, velocity: 'fast' } },
  { name: 'an object-valued altitude', payload: { ...VALID_ORBIT_PAYLOAD, altitude: { km: 420 } } },
  { name: 'an array-valued velocity', payload: { ...VALID_ORBIT_PAYLOAD, velocity: [27580] } },
  {
    name: 'an infinite latitude (JSON 1e400 — the value that reaches state.latitudeDeg)',
    payload: JSON.parse('{"latitude":1e400,"longitude":-102.5,"altitude":420.5,"velocity":27580}'),
  },
  { name: 'a negative-infinite altitude', payload: { ...VALID_ORBIT_PAYLOAD, altitude: Number.NEGATIVE_INFINITY } },
  { name: 'an infinite velocity (JSON 1e400)', payload: JSON.parse('{"latitude":41.2,"longitude":-102.5,"altitude":420.5,"velocity":1e400}') },
  { name: 'a NaN longitude', payload: { ...VALID_ORBIT_PAYLOAD, longitude: Number.NaN } },
  { name: 'a latitude past the pole (90.5)', payload: { ...VALID_ORBIT_PAYLOAD, latitude: 90.5 } },
  { name: 'a latitude below the pole (-91)', payload: { ...VALID_ORBIT_PAYLOAD, latitude: -91 } },
  { name: 'a longitude beyond 360', payload: { ...VALID_ORBIT_PAYLOAD, longitude: 361 } },
  { name: 'a longitude below -180', payload: { ...VALID_ORBIT_PAYLOAD, longitude: -181 } },
  { name: 'a zero altitude', payload: { ...VALID_ORBIT_PAYLOAD, altitude: 0 } },
  { name: 'a negative altitude', payload: { ...VALID_ORBIT_PAYLOAD, altitude: -420.5 } },
  { name: 'a negative velocity', payload: { ...VALID_ORBIT_PAYLOAD, velocity: -27580 } },
];

describe('liveTelemetryService — fetchLiveSatelliteCoordinates boundary validation (D-09 sibling)', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it.each(REJECTED_ORBIT_PAYLOADS)('rejects $name with null, never a partial frame', async ({ payload }) => {
    expect(await readOrbitFrame(payload)).toBeNull();
  });

  it('accepts a valid frame and keeps every consumed field finite', async () => {
    const frame = await readOrbitFrame(VALID_ORBIT_PAYLOAD);
    expect(frame).not.toBeNull();
    expect(everyFieldIsFinite(frame)).toBe(true);
    expect(frame).toEqual({
      lat: 41.2,
      lng: 257.5, // (-102.5 + 360) % 360 — the 0..360 form the twin stores
      altKm: 420.5,
      velKmS: 27580 / 3600, // km/h → km/s
    });
  });

  it('accepts the boundary values that are real positions (poles, equator, 0/180)', async () => {
    expect(await readOrbitFrame({ ...VALID_ORBIT_PAYLOAD, latitude: 90 })).not.toBeNull();
    expect(await readOrbitFrame({ ...VALID_ORBIT_PAYLOAD, latitude: -90 })).not.toBeNull();
    expect(await readOrbitFrame({ ...VALID_ORBIT_PAYLOAD, latitude: 0, longitude: 0 })).not.toBeNull();
    expect(await readOrbitFrame({ ...VALID_ORBIT_PAYLOAD, longitude: -180 })).not.toBeNull();
  });

  it('accepts a 0..360 longitude from proxies that publish that convention', async () => {
    const frame = await readOrbitFrame({ ...VALID_ORBIT_PAYLOAD, longitude: 257.5 });
    expect(frame?.lng).toBeCloseTo(257.5, 9);
  });

  it('rejects a non-2xx response', async () => {
    (liveTelemetryService as unknown as { lastOrbitFetch: number }).lastOrbitFetch = 0;
    stubJsonResponse(VALID_ORBIT_PAYLOAD, false);
    expect(await liveTelemetryService.fetchLiveSatelliteCoordinates()).toBeNull();
  });

  it('rejects a thrown fetch without leaking an exception to the poll loop', async () => {
    (liveTelemetryService as unknown as { lastOrbitFetch: number }).lastOrbitFetch = 0;
    global.fetch = (async () => {
      throw new Error('upstream offline');
    }) as typeof fetch;
    expect(await liveTelemetryService.fetchLiveSatelliteCoordinates()).toBeNull();
  });

  it('rejects a body that is not JSON', async () => {
    (liveTelemetryService as unknown as { lastOrbitFetch: number }).lastOrbitFetch = 0;
    global.fetch = (async () =>
      ({
        ok: true,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      } as unknown as Response)) as typeof fetch;
    expect(await liveTelemetryService.fetchLiveSatelliteCoordinates()).toBeNull();
  });

  it('keeps the documented 4 s cadence: a second call inside the window is null', async () => {
    await readOrbitFrame(VALID_ORBIT_PAYLOAD);
    expect(await liveTelemetryService.fetchLiveSatelliteCoordinates()).toBeNull();
  });
});

describe('liveTelemetryService — Kp / X-ray feeds reject non-finite values (D-09 sibling)', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  // cachedKpValue / cachedXrayValue are the "keep serving the last good value"
  // caches; a poisoned upstream must not land in either, so they are reset per
  // case and asserted afterwards.
  const readKp = async (payload: unknown): Promise<number | null> => {
    const internals = liveTelemetryService as unknown as { lastKpFetch: number };
    internals.lastKpFetch = 0;
    (liveTelemetryService as unknown as { cachedKpValue: number | null }).cachedKpValue = null;
    stubJsonResponse(payload);
    return liveTelemetryService.fetchRealKpIndex();
  };

  const readXray = async (payload: unknown) => {
    const internals = liveTelemetryService as unknown as { lastXrayFetch: number };
    internals.lastXrayFetch = 0;
    (liveTelemetryService as unknown as {
      cachedXrayValue: { fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null;
    }).cachedXrayValue = null;
    stubJsonResponse(payload);
    return liveTelemetryService.fetchRealXrayFlux();
  };

  it('parseKpFromNoaa rejects an infinite Kp served as a numeric string (parseFloat("1e999") === Infinity)', () => {
    expect(parseKpFromNoaa([['time_tag', 'Kp'], ['2026-08-27 12:00', '1e999']])).toBeNull();
  });

  it('parseKpFromNoaa rejects an infinite Kp decoded from a valid JSON body', () => {
    expect(parseKpFromNoaa(JSON.parse('[["time_tag","Kp"],["2026-08-27 12:00",1e400]]'))).toBeNull();
  });

  it('parseKpFromNoaa rejects a Kp outside the documented 0..9 domain', () => {
    expect(parseKpFromNoaa([['time_tag', 'Kp'], ['2026-08-27 12:00', 999]])).toBeNull();
    expect(parseKpFromNoaa([['time_tag', 'Kp'], ['2026-08-27 12:00', -3]])).toBeNull();
  });

  it('parseKpFromNoaa still parses the in-domain values (no regression)', () => {
    expect(parseKpFromNoaa([['time_tag', 'Kp'], ['2026-08-27 12:00', '0']])).toBe(0);
    expect(parseKpFromNoaa([['time_tag', 'Kp'], ['2026-08-27 12:00', '9']])).toBe(9);
    expect(parseKpFromNoaa([{ Kp: 1.0 }, { Kp: 8.67 }])).toBe(8.67);
  });

  it('fetchRealKpIndex neither returns nor caches an infinite Kp', async () => {
    expect(await readKp(JSON.parse('[["time_tag","Kp"],["2026-08-27 12:00",1e400]]'))).toBeNull();
    expect(liveTelemetryService.getCachedKp()).toBeNull();
  });

  it('fetchRealKpIndex still caches a valid Kp', async () => {
    expect(await readKp([['time_tag', 'Kp'], ['2026-08-27 12:00', '5.33']])).toBeCloseTo(5.33, 5);
    expect(liveTelemetryService.getCachedKp()).toBeCloseTo(5.33, 5);
  });

  it('fetchRealXrayFlux rejects a non-numeric flux instead of classifying it as A', async () => {
    expect(await readXray([{ time_tag: '2026-08-27 12:00', flux: 'abc' }])).toBeNull();
    expect(liveTelemetryService.getCachedXray()).toBeNull();
  });

  it('fetchRealXrayFlux rejects an infinite flux decoded from a valid JSON body', async () => {
    expect(await readXray(JSON.parse('[{"flux":1e400}]'))).toBeNull();
  });

  it('fetchRealXrayFlux rejects an object-valued flux (the old `as number` cast was a lie)', async () => {
    expect(await readXray([{ flux: { value: 2e-6 } }])).toBeNull();
  });

  it('fetchRealXrayFlux rejects a non-object row instead of fabricating the 1e-7 default', async () => {
    expect(await readXray(['goes-18', 'xrs-b'])).toBeNull();
  });

  it('fetchRealXrayFlux rejects a row with no flux field instead of inventing a quiet-sun reading', async () => {
    expect(await readXray([{ time_tag: '2026-08-27 12:00', a_running: 12 }])).toBeNull();
  });

  it('fetchRealXrayFlux rejects a zero or negative flux', async () => {
    expect(await readXray([{ flux: 0 }])).toBeNull();
    expect(await readXray([{ flux: -2e-6 }])).toBeNull();
  });

  it('fetchRealXrayFlux accepts numeric and numeric-string flux (no regression)', async () => {
    expect(await readXray([{ flux: 2.5e-5 }])).toEqual({ fluxClass: 'M', fluxMagnitude: 2.5e-5 });
    expect(await readXray([{ observed_flux: '2.5e-5' }])).toEqual({ fluxClass: 'M', fluxMagnitude: 2.5e-5 });
  });
});

// ─── D-51: a deadline on every public-internet fetch ───────────────────────
// The three upstreams below are reached across the public internet. Without a
// signal a hung TCP connection keeps the await pending forever, and the 30 s
// pollers in physicsEngine queue behind it, so one silent NOAA turns "live" data
// into no data at all. The contract this pins: each external call passes an
// AbortSignal that has not already fired (a pre-aborted signal would fail every
// request, which is the failure mode of a mistyped guard).

const EXTERNAL_UPSTREAMS = [
  {
    name: 'NOAA planetary K index',
    url: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json',
    payload: [['time_tag', 'Kp'], ['2026-09-22T00:00:00', '5']],
    invoke: () => liveTelemetryService.fetchRealKpIndex(),
  },
  {
    name: 'NOAA GOES X-ray flux',
    url: 'https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json',
    payload: [{ flux: 2.5e-5 }],
    invoke: () => liveTelemetryService.fetchRealXrayFlux(),
  },
  {
    name: 'wheretheiss.at orbit proxy',
    url: 'https://api.wheretheiss.at/v1/satellites/25544',
    payload: VALID_ORBIT_PAYLOAD,
    invoke: () => liveTelemetryService.fetchLiveSatelliteCoordinates(),
  },
];

interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

/** Route every fetch this module makes to `payload`, recording (url, init) per call. */
const recordFetches = (payload: unknown): RecordedCall[] => {
  const calls: RecordedCall[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return { ok: true, json: async () => payload } as unknown as Response;
  }) as typeof fetch;
  return calls;
};

const callFor = (calls: RecordedCall[], url: string): RecordedCall | undefined =>
  calls.find((c) => c.url === url);

const resetUpstreamGates = (): void => {
  const internals = liveTelemetryService as unknown as {
    lastKpFetch: number; lastXrayFetch: number; lastOrbitFetch: number;
  };
  internals.lastKpFetch = 0;
  internals.lastXrayFetch = 0;
  internals.lastOrbitFetch = 0;
};

describe('liveTelemetryService — public-internet fetches carry a deadline (D-51)', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it.each(EXTERNAL_UPSTREAMS)('$name is fetched with a live AbortSignal', async ({ url, payload, invoke }) => {
    resetUpstreamGates();
    const calls = recordFetches(payload);
    await invoke();

    const call = callFor(calls, url);
    expect(call, `${url} should have been fetched`).toBeDefined();
    const signal = call!.init?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal!.aborted).toBe(false);
  });

  it('a deadline that fires resolves as no data instead of throwing at the poll loop', async () => {
    // When AbortSignal.timeout fires, fetch rejects with a TimeoutError — that is
    // the whole point of D-51. The rejection must land in this module's no-data
    // path, not reach the 30 s poller. (The timer itself cannot be advanced in a
    // test: Node's AbortSignal.timeout does not use the JS timer queue vitest
    // fakes, so a real 8 s wait is the only way to observe the abort.)
    //
    // FLAKE FIX (this audit): this case used to seed ONLY `cachedKpValue = 3.5`
    // and relied on an EARLIER test in this file having already set
    // `cachedKpSetAtMs` — the "keep serving the last good value" gate is
    // `cachedKpSetAtMs !== 0 && Date.now() - cachedKpSetAtMs < TTL`, so a seeded
    // value with a zero write-stamp is NOT servable. `resetUpstreamGates()` above
    // does not clear it either. Under `--sequence.shuffle` the seeding test ran
    // after this one and the assertion failed:
    //   AssertionError: expected null to be 3.5
    // PROVEN in isolation: with `cachedKpSetAtMs = 0` the fetch returns null; with
    // it stamped the same case returns 3.5. Both halves are now seeded here.
    resetUpstreamGates();
    resetCachedFeedState();
    (liveTelemetryService as unknown as { cachedKpValue: number | null }).cachedKpValue = 3.5;
    (liveTelemetryService as unknown as { cachedKpSetAtMs: number }).cachedKpSetAtMs = Date.now();
    global.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const reject = new Error('This operation was aborted');
      reject.name = 'TimeoutError';
      void init?.signal; // the call must carry the signal this rejection stands in for
      throw reject;
    }) as typeof fetch;

    await expect(liveTelemetryService.fetchRealKpIndex()).resolves.toBe(3.5);
  });
});

describe('liveTelemetryService — OPS-SAT backend fetches carry deadlines', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('uses a live AbortSignal for channel and row refresh requests', async () => {
    resetReaderState();
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes('/opssat/channels')) return jsonResponse({ channels: ['battery_temp'] });
      if (url.includes('/opssat?')) {
        return jsonResponse({ rows: [{ channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: 41.2, anomaly: 0 }], pagination: { returned: 1, totalRows: 1, offset: 0 } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    await liveTelemetryService.getNextEsaTelemetryFrame();

    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.some((call) => call.url.includes('/opssat/channels'))).toBe(true);
    expect(calls.some((call) => call.url.includes('/opssat?'))).toBe(true);
    for (const call of calls) {
      expect(call.init?.signal, call.url).toBeInstanceOf(AbortSignal);
      expect(call.init?.signal?.aborted, call.url).toBe(false);
    }
  });
});

// Both readers used `parseFloat(String(v)) || 0`. That converts a dead channel
// into 0 — a value a healthy sensor also produces — so the failure was
// indistinguishable from a real reading, and parseFloat's prefix parsing turned
// '41.2deg' into 41.2. Each reader now falls back to the no-data shape it already
// documents (NODATA / null) and a genuine zero still reads as a zero.

interface ReaderState {
  opssatChannelCache: string[];
  opssatRowsCache: unknown[];
  opssatFrameIndex: number;
  opssatCacheOffset: number;
  opssatCacheTotal: number;
  opssatCacheSetAtMs: number; // FIFTH INPUT: freshness stamp (TRAP 1)
  esaAdbChannels: string[];
  esaAdbChannelIdx: number;
  esaAdbRowOffset: number;
  opssatRefreshInFlight: Promise<void> | null;
  lastKpFetch: number;
  lastXrayFetch: number;
  cachedKpValue: number | null;
  cachedKpSetAtMs: number;
  cachedXrayValue: { fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null;
  cachedXraySetAtMs: number;
}

/** The singleton is shared across suites; every reader test starts from empty caches. */
const resetReaderState = (): void => {
  const s = liveTelemetryService as unknown as ReaderState;
  s.opssatChannelCache = [];
  s.opssatRowsCache = [];
  s.opssatFrameIndex = 0;
  s.opssatCacheOffset = 0;
  s.opssatCacheTotal = 0;
  s.opssatCacheSetAtMs = 0; // FIFTH INPUT: reset TTL stamp (TRAP 1)
  s.esaAdbChannels = [];
  s.esaAdbChannelIdx = 0;
  s.esaAdbRowOffset = 0;
  s.opssatRefreshInFlight = null;
};

/** The Kp/X-ray fetch-gates are module singletons too; clear them so a test's
 *  own fetch is not short-circuited by the 30 s window an earlier test opened. */
const resetCachedFeedState = (): void => {
  const s = liveTelemetryService as unknown as ReaderState;
  s.lastKpFetch = 0;
  s.lastXrayFetch = 0;
  s.cachedKpValue = null;
  s.cachedKpSetAtMs = 0;
  s.cachedXrayValue = null;
  s.cachedXraySetAtMs = 0;
};

const jsonResponse = (payload: unknown) =>
  ({ ok: true, json: async () => payload }) as unknown as Response;

const stubOpssatRows = (rows: unknown[]): void => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/opssat/channels')) return jsonResponse({ channels: ['battery_temp'] });
    if (url.includes('/opssat?')) {
      return jsonResponse({ rows, pagination: { returned: rows.length, totalRows: rows.length, offset: 0 } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
};

const stubEsaAdbRows = (rows: unknown[]): void => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/esaadb/catalog')) {
      return jsonResponse({ channels: [{ channel: 'wheel_rpm', rows: rows.length, columns: ['value'] }] });
    }
    if (url.includes('/esaadb/')) return jsonResponse({ channel: 'wheel_rpm', rows, pagination: { returned: rows.length, totalRows: rows.length, offset: 0 } });
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
};

const UNUSABLE_CELLS: { name: string; cell: unknown }[] = [
  { name: 'a non-numeric string', cell: 'not-a-number' },
  { name: 'a unit-suffixed number (parseFloat read 41.2)', cell: '41.2deg' },
  { name: 'an empty string', cell: '' },
  { name: 'a whitespace-only string', cell: '   ' },
  { name: 'a missing field', cell: undefined },
  { name: 'a JSON null', cell: null },
  { name: 'an object', cell: { value: 41.2 } },
  { name: 'an array', cell: [41.2] },
  { name: 'a true boolean', cell: true },
  { name: 'a NaN (the value that poisons every downstream sum)', cell: Number.NaN },
  { name: 'an infinite reading (JSON 1e400)', cell: JSON.parse('1e400') },
];

describe('liveTelemetryService — OPSSAT frame reader (D-52)', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it.each(UNUSABLE_CELLS)('reports the NODATA shape, not channel $name', async ({ cell }) => {
    resetReaderState();
    stubOpssatRows([{ channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: cell, anomaly: 0 }]);
    const frame = await liveTelemetryService.getNextEsaTelemetryFrame();
    expect(frame.channel).toBe('NODATA');
    expect(frame.value).toBe(0);
  });

  it('passes through a numeric and a numeric-string reading (no regression)', async () => {
    resetReaderState();
    stubOpssatRows([{ channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: 41.2, anomaly: 0 }]);
    expect(await liveTelemetryService.getNextEsaTelemetryFrame()).toEqual({
      channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: 41.2, isAnomaly: false,
    });

    resetReaderState();
    stubOpssatRows([{ channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: '41.2', anomaly: 1 }]);
    expect(await liveTelemetryService.getNextEsaTelemetryFrame()).toEqual({
      channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: 41.2, isAnomaly: true,
    });
  });

  it('keeps a genuine zero as a reading on its own channel — only unusable is NODATA', async () => {
    resetReaderState();
    stubOpssatRows([{ channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: 0, anomaly: 0 }]);
    const frame = await liveTelemetryService.getNextEsaTelemetryFrame();
    expect(frame.channel).toBe('battery_temp');
    expect(frame.value).toBe(0);
  });
});

describe('liveTelemetryService — ESA-ADB frame reader (D-52)', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it.each(UNUSABLE_CELLS)('returns null for $name, the reader\'s documented no-data value', async ({ cell }) => {
    resetReaderState();
    stubEsaAdbRows([{ time: '2026-09-22T00:00:00Z', value: cell }]);
    expect(await liveTelemetryService.getNextEsaAdbFrame()).toBeNull();
  });

  it('passes through a numeric reading and keeps a genuine zero', async () => {
    resetReaderState();
    stubEsaAdbRows([{ time: '2026-09-22T00:00:00Z', value: 1024 }]);
    expect(await liveTelemetryService.getNextEsaAdbFrame()).toEqual({
      channel: 'wheel_rpm', timestamp: '2026-09-22T00:00:00Z', value: 1024,
    });

    resetReaderState();
    stubEsaAdbRows([{ time: '2026-09-22T00:00:00Z', value: 0 }]);
    expect(await liveTelemetryService.getNextEsaAdbFrame()).toEqual({
      channel: 'wheel_rpm', timestamp: '2026-09-22T00:00:00Z', value: 0,
    });
  });

  describe('liveTelemetryService — A-05 regressions (wedge, in-flight, TTL, probe memo)', () => {
    afterEach(() => {
      __resetDatasetPresenceProbe();
      vi.useRealTimers();
    });

    it('A-05c: a short final page wraps the cursor instead of wedging on an empty page', async () => {
      resetReaderState();
      // totalRows 250 with a 50-row tail: the boundary request past the end
      // returns ZERO rows. The old offset arithmetic never advanced on a
      // zero-length page, so the offset stayed pinned and every later tick
      // re-fetched the same empty page forever (2 req/s, zero telemetry).
      let calls = 0;
      global.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/opssat/channels')) return jsonResponse({ channels: ['battery_temp'] });
        if (url.includes('/opssat?')) {
          calls++;
          const offset = Number(/offset=(\d+)/.exec(url)?.[1] ?? 0);
          if (offset >= 250) {
            // exhausted: an empty page with returned:0
            return jsonResponse({ rows: [], pagination: { returned: 0, totalRows: 250, offset } });
          }
          const rows = Array.from({ length: Math.min(200, 250 - offset) }, (_, i) => ({
            channel: 'battery_temp', timestamp: `t${offset + i}`, value: 1,
          }));
          return jsonResponse({ rows, pagination: { returned: rows.length, totalRows: 250, offset } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }) as typeof fetch;

      // Cycle well past the dataset end; the stream must keep producing frames.
      for (let i = 0; i < 900; i++) {
        const frame = await liveTelemetryService.getNextEsaTelemetryFrame();
        expect(frame.channel).not.toBe('NODATA');
      }
      // The cursor must have wrapped rather than parked on the dead offset.
      expect(calls).toBeGreaterThan(1);
    });

    it('A-05c: an empty page never destroys a populated cache', async () => {
      resetReaderState();
      let phase: 'good' | 'empty' = 'good';
      global.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/opssat/channels')) return jsonResponse({ channels: ['battery_temp'] });
        if (url.includes('/opssat?')) {
          if (phase === 'empty') return jsonResponse({ rows: [], pagination: { returned: 0, totalRows: 400, offset: 0 } });
          const rows = Array.from({ length: 200 }, (_, i) => ({ channel: 'battery_temp', timestamp: `t${i}`, value: 5 }));
          return jsonResponse({ rows, pagination: { returned: 200, totalRows: 400, offset: 0 } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }) as typeof fetch;

      const first = await liveTelemetryService.getNextEsaTelemetryFrame();
      expect(first.value).toBe(5);
      phase = 'empty';
      // The cache still holds 200 good rows, so frames keep flowing.
      expect((await liveTelemetryService.getNextEsaTelemetryFrame()).value).toBe(5);
    });

    it('A-05c: concurrent refreshes collapse into ONE request', async () => {
      resetReaderState();
      let opssatCalls = 0;
      let release: (() => void) | null = null;
      const gate = new Promise<void>((r) => { release = r; });
      global.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/opssat/channels')) return jsonResponse({ channels: ['battery_temp'] });
        if (url.includes('/opssat?')) {
          opssatCalls++;
          await gate;
          const rows = Array.from({ length: 200 }, (_, i) => ({ channel: 'battery_temp', timestamp: `t${i}`, value: 9 }));
          return jsonResponse({ rows, pagination: { returned: 200, totalRows: 200, offset: 0 } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }) as typeof fetch;

      const inflight = Promise.all([
        liveTelemetryService.getNextEsaTelemetryFrame(),
        liveTelemetryService.getNextEsaTelemetryFrame(),
        liveTelemetryService.getNextEsaTelemetryFrame(),
      ]);
      release!();
      await inflight;
      expect(opssatCalls).toBe(1);
    });

    it('A-05b: a cached Kp/X-ray stops being served past its TTL', async () => {
      resetCachedFeedState();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-25T00:00:00Z'));
      global.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('noaa-planetary-k-index')) {
          return jsonResponse([['time_tag', 'Kp'], ['2026-09-25 00:00', '5']]);
        }
        if (url.includes('xrays-6-hour')) {
          return jsonResponse([{ flux: '2.5e-5', time_tag: '2026-09-25 00:00' }]);
        }
        throw new Error(`unexpected fetch: ${url}`);
      }) as typeof fetch;

      expect(await liveTelemetryService.fetchRealKpIndex()).toBe(5);
      expect(await liveTelemetryService.fetchRealXrayFlux()).toEqual({ fluxClass: 'M', fluxMagnitude: 2.5e-5 });
      expect(liveTelemetryService.getCachedKp()).toBe(5);

      // 11 minutes later the upstream is dead. The values must stop being
      // served rather than render as a live reading forever.
      vi.setSystemTime(new Date('2026-09-25T00:11:00Z'));
      expect(liveTelemetryService.getCachedKp()).toBeNull();
      expect(liveTelemetryService.getCachedXray()).toBeNull();
      // A 30s-gated refetch inside the TTL still serves the cache.
      vi.setSystemTime(new Date('2026-09-25T00:00:30Z'));
      expect(liveTelemetryService.getCachedKp()).toBe(5);
    });

    // NEW-LTS-1: the t0 / t0+11min pair that the finding was filed with, asserted
    // on BOTH axes — the served value and the staleness verdict — at every
    // instant. This module deliberately exposes no `version` counter (the A-05
    // `cached*Version` fields and getCachedData() were deleted as dead surface and
    // are not re-added: a counter that moves only on WRITE cannot show an EXPIRY),
    // so staleness is read through the per-field gates behind the accessors.
    // The discriminating input is the kp-fresh / xray-expired instant at
    // 00:11:00Z: a COMBINED gate (the deleted cachedValuesFresh(), which ANDed the
    // two ages) blanks the healthy Kp field there too — that is the wiring this
    // test exists to keep out, and the RED run in report-W3-ltsver.md proves it.
    it('NEW-LTS-1: expiry moves value AND staleness per field, never the healthy feed', async () => {
      resetCachedFeedState();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-25T00:00:00Z'));
      const KP_PAYLOAD = [['time_tag', 'Kp'], ['2026-09-25 00:00', '5']];
      const XRAY_PAYLOAD = [{ flux: '2.5e-5', time_tag: '2026-09-25 00:00' }];
      global.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('noaa-planetary-k-index')) return jsonResponse(KP_PAYLOAD);
        if (url.includes('xrays-6-hour')) return jsonResponse(XRAY_PAYLOAD);
        throw new Error(`unexpected fetch: ${url}`);
      }) as typeof fetch;

      expect(await liveTelemetryService.fetchRealKpIndex()).toBe(5);
      expect(await liveTelemetryService.fetchRealXrayFlux()).toEqual({ fluxClass: 'M', fluxMagnitude: 2.5e-5 });

      // t0 — both feeds written now: value served, staleness gate open per field.
      expect(liveTelemetryService.getCachedKp()).toBe(5);
      expect(liveTelemetryService.getCachedXray()).toEqual({ fluxClass: 'M', fluxMagnitude: 2.5e-5 });

      // t0+9min — Kp is refetched, so its clock restarts; the X-ray upstream is silent.
      vi.setSystemTime(new Date('2026-09-25T00:09:00Z'));
      expect(await liveTelemetryService.fetchRealKpIndex()).toBe(5);

      // t0+11min — the pair. X-ray (written at t0) has EXPIRED: value goes null.
      // Kp (written at +9min) is still inside its TTL and must keep serving.
      vi.setSystemTime(new Date('2026-09-25T00:11:00Z'));
      expect(liveTelemetryService.getCachedXray()).toBeNull();
      expect(liveTelemetryService.getCachedKp()).toBe(5);

      // t0+20min — both clocks are past CACHED_VALUE_TTL_MS; each field goes
      // stale on its own, which is the property the ANDed helper destroyed.
      vi.setSystemTime(new Date('2026-09-25T00:20:00Z'));
      expect(liveTelemetryService.getCachedKp()).toBeNull();
      expect(liveTelemetryService.getCachedXray()).toBeNull();
    });

    it('A-05d: a failed dataset probe is not memoised for the session', async () => {
      let healthy = false;
      global.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/telemetry/datasets')) {
          if (!healthy) return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
          return jsonResponse({ opssat: { available: true, totalRows: 18987 }, telemanom: { available: true, totalRows: 100 }, esaAdb: { available: true, channels: 76 } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }) as typeof fetch;

      const down = await probeDatasetPresence();
      expect(down.probed).toBe(false);
      // The server came back: the memo must NOT have pinned the failure.
      healthy = true;
      const up = await probeDatasetPresence();
      expect(up.probed).toBe(true);
      expect(up.opssat).toBe(true);
    });
  });
});