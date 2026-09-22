import { describe, it, expect, afterEach } from 'vitest';
import { parseKpFromNoaa, liveTelemetryService } from '../../src/services/liveTelemetryService';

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