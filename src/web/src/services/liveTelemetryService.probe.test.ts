/**
 * ENH-09 / A-05d + WEB-B21: the dataset-presence probe and the unified-stream /
 * ESA-ADB fetchers, exercised for real (not mocked at the consumer).
 *
 * WHY A NEW FILE (house organization)
 * ───────────────────────────────────
 * Each colocated suite here pins ONE defect theme: `liveTelemetryService.esaAdb.test.ts`
 * pins the W59 channel-walk stride, `liveTelemetryService.outage.test.ts` pins
 * W59/A-05b outage visibility + TTL. This suite pins the ENH-09 probe contract
 * (A-05d memo discipline) and the degrade-to-null response shapes of the
 * 565–833 fetch block — a different theme, so it gets its own file rather than
 * blurring the W59 pins. `tests/unit/liveTelemetryService.test.ts` already
 * covers Kp/X-ray/ISS-coordinate boundary validation; nothing here duplicates it.
 *
 * CONTRACTS PINNED (as-read from production, liveTelemetryService.ts)
 * ──────────────────────────────────────────────────────────────────
 * probeDatasetPresence (:933-977):
 *   - server answers, dataset present  → boolean true, `probed: true`, no reason
 *   - server answers, dataset absent   → boolean false + DATASET_ABSENT_REASON
 *     (verbatim string below — the buyer-facing honesty claim rides on it)
 *   - server down (!ok or fetch throws) → all false, `probed: false`, and
 *     `reasons: {}` — deliberately NO install hint, so a restarting server is
 *     never misreported as a missing dataset (A-05d)
 *   - a successful probe is memoised for the session; a FAILED probe is not
 *     (the `.finally` memo-drop), so the next caller retries
 *   - `__resetDatasetPresenceProbe()` (:980) clears the memo so a stubbed
 *     fetch can re-run the probe
 *
 * fetchLiveStreams (:600-625) / fetchFleetTles (:628-650) /
 * fetchEsaAdbCatalog|Channel|Labels|Taxonomy (:670-833):
 *   - success returns the parsed body verbatim (no validation — a cast)
 *   - `!res.ok` AND a thrown fetch both degrade to `null` (never an empty
 *     object/array stand-in), with ONE console.warn per method per outage:
 *     the latch is set on the first failure, cleared on the next success,
 *     so a recovered-then-broken cycle warns again
 *   - fetchIssMirror / fetchSatnogsTles read through fetchLiveStreams and
 *     return `null` (not a defaulted fix) when the snapshot field is absent
 *
 * getCorpusMetadata (:566-597): both legs settle independently — one leg
 * failing nulls only its own field; the canonical 4-name `dataSourceNames`
 * list survives a double failure. The short fallback name list is reachable
 * ONLY when a `res.json()` throws into the catch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  liveTelemetryService,
  probeDatasetPresence,
  __resetDatasetPresenceProbe,
} from './liveTelemetryService';
import type { LiveStreamData } from './liveTelemetryService';

type WarnLatchState = {
  liveStreamsWarned: boolean;
  fleetTlesWarned: boolean;
  esaAdbCatalogWarned: boolean;
  esaAdbChannelWarned: boolean;
  esaAdbLabelsWarned: boolean;
  esaAdbTaxonomyWarned: boolean;
};

const state = liveTelemetryService as unknown as WarnLatchState;
const realFetch = globalThis.fetch;

const jsonResponse = (body: unknown) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

const errorResponse = (status: number) =>
  ({ ok: false, status, json: async () => ({}) }) as unknown as Response;

/** Verbatim from production (:920-921) — pinned so a copy edit is a test failure. */
const DATASET_ABSENT_REASON =
  'Dataset not installed — see docs/installation.md §5, then run: python tools/convert_esaadb.py --download';

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  __resetDatasetPresenceProbe();
  state.liveStreamsWarned = false;
  state.fleetTlesWarned = false;
  state.esaAdbCatalogWarned = false;
  state.esaAdbChannelWarned = false;
  state.esaAdbLabelsWarned = false;
  state.esaAdbTaxonomyWarned = false;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  globalThis.fetch = realFetch;
  __resetDatasetPresenceProbe();
  vi.restoreAllMocks();
});

const warnsWith = (fragment: string) =>
  warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes(fragment));

// ─── ENH-09 / A-05d: probeDatasetPresence ────────────────────────────────────

describe('probeDatasetPresence — present / absent / error shapes (ENH-09)', () => {
  it('reports all three datasets present when the server says so', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/telemetry/datasets')) {
        return jsonResponse({
          opssat: { available: true, totalRows: 18987 },
          telemanom: { available: true, totalRows: 100 },
          esaAdb: { available: true, channels: 76 },
        });
      }
      throw new Error(`unexpected fetch: ${String(input)}`);
    }) as typeof fetch;

    await expect(probeDatasetPresence()).resolves.toEqual({
      opssat: true, telemanom: true, esaadb: true, probed: true, reasons: {},
    });
  });

  it('reports a dataset absent (available but 0 rows) with the install reason, per-field', async () => {
    globalThis.fetch = (async () =>
      jsonResponse({
        opssat: { available: true, totalRows: 0 },
        telemanom: { available: true, totalRows: 100 },
        esaAdb: { available: false, channels: 76 },
      })) as typeof fetch;

    const presence = await probeDatasetPresence();
    expect(presence).toEqual({
      opssat: false,
      telemanom: true,
      esaadb: false,
      probed: true,
      reasons: { opssat: DATASET_ABSENT_REASON, esaadb: DATASET_ABSENT_REASON },
    });
    // The verbatim buyer-facing string, character for character.
    expect(presence.reasons.opssat).toBe(
      'Dataset not installed — see docs/installation.md §5, then run: python tools/convert_esaadb.py --download',
    );
  });

  it('treats a wholly empty datasets body as probed-but-absent (all reasons attached)', async () => {
    globalThis.fetch = (async () => jsonResponse({})) as typeof fetch;

    await expect(probeDatasetPresence()).resolves.toEqual({
      opssat: false,
      telemanom: false,
      esaadb: false,
      probed: true,
      reasons: {
        opssat: DATASET_ABSENT_REASON,
        telemanom: DATASET_ABSENT_REASON,
        esaadb: DATASET_ABSENT_REASON,
      },
    });
  });

  it('memoises a successful probe: concurrent and later callers share one fetch', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return jsonResponse({
        opssat: { available: true, totalRows: 10 },
        telemanom: { available: true, totalRows: 10 },
        esaAdb: { available: true, channels: 3 },
      });
    }) as typeof fetch;

    const [a, b] = await Promise.all([probeDatasetPresence(), probeDatasetPresence()]);
    const c = await probeDatasetPresence();
    expect(calls).toBe(1);
    expect(a).toBe(b); // same memoised promise, same object
    expect(c).toBe(a);
  });

  it('__resetDatasetPresenceProbe clears the memo so the next call re-fetches', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return jsonResponse({
        opssat: { available: true, totalRows: 10 },
        telemanom: { available: true, totalRows: 10 },
        esaAdb: { available: true, channels: 3 },
      });
    }) as typeof fetch;

    await probeDatasetPresence();
    await probeDatasetPresence();
    expect(calls).toBe(1);

    __resetDatasetPresenceProbe();
    await probeDatasetPresence();
    expect(calls).toBe(2);
  });

  it('non-ok (server restarting): probed:false, all false, NO install reasons — and not memoised', async () => {
    let calls = 0;
    let healthy = false;
    globalThis.fetch = (async () => {
      calls++;
      if (!healthy) return errorResponse(503);
      return jsonResponse({
        opssat: { available: true, totalRows: 10 },
        telemanom: { available: true, totalRows: 10 },
        esaAdb: { available: true, channels: 3 },
      });
    }) as typeof fetch;

    // Down: probed stays false and reasons stay EMPTY — a restarting server
    // must not be reported to the operator as a missing dataset.
    await expect(probeDatasetPresence()).resolves.toEqual({
      opssat: false, telemanom: false, esaadb: false, probed: false, reasons: {},
    });

    // A-05d: the failure was NOT pinned; the next caller retries and succeeds.
    healthy = true;
    const up = await probeDatasetPresence();
    expect(up.probed).toBe(true);
    expect(up.opssat).toBe(true);
    expect(calls).toBe(2);
  });

  it('fetch throws (server unreachable): probed:false, empty reasons, and the next call retries', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      if (calls === 1) throw new Error('connect ECONNREFUSED 127.0.0.1:4000');
      return jsonResponse({
        opssat: { available: true, totalRows: 10 },
        telemanom: { available: true, totalRows: 10 },
        esaAdb: { available: true, channels: 3 },
      });
    }) as typeof fetch;

    await expect(probeDatasetPresence()).resolves.toEqual({
      opssat: false, telemanom: false, esaadb: false, probed: false, reasons: {},
    });
    const up = await probeDatasetPresence();
    expect(up.probed).toBe(true);
    expect(calls).toBe(2);
  });
});

// ─── fetchLiveStreams (WEB-B21): pass-through + degrade-to-null ─────────────

describe('fetchLiveStreams — unified snapshot pass-through and null degrade', () => {
  const snapshot: LiveStreamData = {
    status: 'ok',
    kp: { latest: { kp: 3, timestamp: '2026-12-10T00:00:00Z' }, history: [], fetchedAt: '2026-12-10T00:00:00Z' },
    xray: null,
    solarWind: null,
    f107: null,
    tles: null,
    iss: {
      latest: { latitude: 41.2, longitude: 190.5, altitudeKm: 420, velocityKmS: 7.66, timestamp: 't', fetchedAt: 'f' },
      fetchedAt: 'f', ageMs: 1200, stale: false,
    },
    satnogs: {
      satellites: [{ name: 'SATNOGS-1', line1: '1 25544U', line2: '2 25544', noradId: '25544', fetchedAt: 'f' }],
      fetchedAt: 'f', ageMs: 1200, stale: false,
    },
  };

  it('returns the parsed snapshot verbatim on success and hits /api/streams/live', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return jsonResponse(snapshot);
    }) as typeof fetch;

    await expect(liveTelemetryService.fetchLiveStreams()).resolves.toEqual(snapshot);
    expect(urls).toEqual(['/api/streams/live']);
    expect(warnsWith('Unified live streams')).toHaveLength(0);
  });

  it('degrades to null on !ok, warns ONCE per outage, and re-arms after a success', async () => {
    let mode: 'fail' | 'ok' = 'fail';
    globalThis.fetch = (async () =>
      mode === 'fail' ? errorResponse(503) : jsonResponse(snapshot)) as typeof fetch;

    expect(await liveTelemetryService.fetchLiveStreams()).toBeNull();
    expect(await liveTelemetryService.fetchLiveStreams()).toBeNull();
    expect(await liveTelemetryService.fetchLiveStreams()).toBeNull();
    expect(warnsWith('Unified live streams request failed (HTTP 503)')).toHaveLength(1);

    mode = 'ok';
    await expect(liveTelemetryService.fetchLiveStreams()).resolves.toEqual(snapshot);

    mode = 'fail';
    expect(await liveTelemetryService.fetchLiveStreams()).toBeNull();
    expect(warnsWith('Unified live streams request failed (HTTP 503)')).toHaveLength(2);
  });

  it('degrades to null when the fetch itself throws (hung/refused backend)', async () => {
    globalThis.fetch = (async () => {
      throw new Error('socket hang up');
    }) as typeof fetch;

    expect(await liveTelemetryService.fetchLiveStreams()).toBeNull();
    expect(warnsWith('Unified live streams fetch failed (socket hang up)')).toHaveLength(1);
  });

  it('fetchIssMirror / fetchSatnogsTles read through the snapshot and null when the field is absent', async () => {
    globalThis.fetch = (async () => jsonResponse(snapshot)) as typeof fetch;
    await expect(liveTelemetryService.fetchIssMirror()).resolves.toEqual(snapshot.iss?.latest);
    await expect(liveTelemetryService.fetchSatnogsTles()).resolves.toEqual(snapshot.satnogs?.satellites);

    // Snapshot without the optional hub feeds: null, never a defaulted fix.
    const bare: LiveStreamData = { status: 'ok', kp: null, xray: null, solarWind: null, f107: null, tles: null };
    globalThis.fetch = (async () => jsonResponse(bare)) as typeof fetch;
    expect(await liveTelemetryService.fetchIssMirror()).toBeNull();
    expect(await liveTelemetryService.fetchSatnogsTles()).toBeNull();

    // Snapshot fetch itself fails: still null.
    globalThis.fetch = (async () => errorResponse(502)) as typeof fetch;
    expect(await liveTelemetryService.fetchIssMirror()).toBeNull();
    expect(await liveTelemetryService.fetchSatnogsTles()).toBeNull();
  });
});

// ─── fetchFleetTles ──────────────────────────────────────────────────────────

describe('fetchFleetTles — satellites array or null', () => {
  it('returns data.satellites on success', async () => {
    const satellites = [{ name: 'ISS', line1: '1', line2: '2', noradId: '25544', fetchedAt: 'f' }];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('/api/streams/tles');
      return jsonResponse({ satellites });
    }) as typeof fetch;

    await expect(liveTelemetryService.fetchFleetTles()).resolves.toEqual(satellites);
  });

  it('returns null (not []) when the body carries no satellites field', async () => {
    globalThis.fetch = (async () => jsonResponse({})) as typeof fetch;
    expect(await liveTelemetryService.fetchFleetTles()).toBeNull();
  });

  it('degrades to null on !ok and on a thrown fetch', async () => {
    globalThis.fetch = (async () => errorResponse(500)) as typeof fetch;
    expect(await liveTelemetryService.fetchFleetTles()).toBeNull();
    expect(warnsWith('Fleet TLEs request failed (HTTP 500)')).toHaveLength(1);

    state.fleetTlesWarned = false;
    globalThis.fetch = (async () => {
      throw new Error('dns failed');
    }) as typeof fetch;
    expect(await liveTelemetryService.fetchFleetTles()).toBeNull();
    expect(warnsWith('Fleet TLEs fetch failed (dns failed)')).toHaveLength(1);
  });
});

// ─── ESA-ADB fetchers: happy shapes + one failure path each ─────────────────

describe('fetchEsaAdbCatalog — verbatim body or null', () => {
  const catalog = {
    source: 'ESA-ADB',
    license: 'CC-BY-3.0 IGO',
    totalChannels: 2,
    totalRows: 12345,
    channels: [
      { channel: 'battery_temp', rows: 6000, columns: ['time', 'value'], startTime: '2020-01-01', endTime: '2020-12-31' },
      { channel: 'gyro_rate', rows: 6345, columns: ['time', 'value'], startTime: null, endTime: null },
    ],
  };

  it('returns the catalog verbatim on success', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('/api/telemetry/esaadb/catalog');
      return jsonResponse(catalog);
    }) as typeof fetch;

    await expect(liveTelemetryService.fetchEsaAdbCatalog()).resolves.toEqual(catalog);
  });

  it('degrades to null (not an empty catalog) on !ok and on a thrown fetch', async () => {
    globalThis.fetch = (async () => errorResponse(404)) as typeof fetch;
    expect(await liveTelemetryService.fetchEsaAdbCatalog()).toBeNull();
    expect(warnsWith('ESA-ADB catalog request failed (HTTP 404)')).toHaveLength(1);

    state.esaAdbCatalogWarned = false;
    globalThis.fetch = (async () => {
      throw new Error('connection reset');
    }) as typeof fetch;
    expect(await liveTelemetryService.fetchEsaAdbCatalog()).toBeNull();
    expect(warnsWith('ESA-ADB catalog fetch failed (connection reset)')).toHaveLength(1);
  });
});

describe('fetchEsaAdbChannel — paginated page, encoded channel, offset/limit defaults', () => {
  it('returns the page verbatim and URL-encodes the channel with default offset/limit', async () => {
    const urls: string[] = [];
    const page = {
      source: 'ESA-ADB',
      license: 'CC-BY-3.0 IGO',
      channel: 'battery temp/x',
      pagination: { offset: 0, limit: 100, returned: 1, totalRows: 42 },
      headers: ['time', 'value'],
      rows: [{ time: '2020-01-01T00:00:00Z', value: 41.2 }],
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return jsonResponse(page);
    }) as typeof fetch;

    await expect(liveTelemetryService.fetchEsaAdbChannel('battery temp/x')).resolves.toEqual(page);
    expect(urls).toEqual(['/api/telemetry/esaadb/battery%20temp%2Fx?offset=0&limit=100']);
  });

  it('forwards explicit offset/limit into the URL', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return jsonResponse({ channel: 'gyro_rate', pagination: { offset: 5, limit: 1, returned: 0, totalRows: 9 }, rows: [] });
    }) as typeof fetch;

    await liveTelemetryService.fetchEsaAdbChannel('gyro_rate', 5, 1);
    expect(urls).toEqual(['/api/telemetry/esaadb/gyro_rate?offset=5&limit=1']);
  });

  it('degrades to null on !ok and on a thrown fetch, naming the channel in the warn', async () => {
    globalThis.fetch = (async () => errorResponse(500)) as typeof fetch;
    expect(await liveTelemetryService.fetchEsaAdbChannel('gyro_rate')).toBeNull();
    expect(warnsWith("ESA-ADB channel 'gyro_rate' request failed (HTTP 500)")).toHaveLength(1);

    state.esaAdbChannelWarned = false;
    globalThis.fetch = (async () => {
      throw new Error('timed out');
    }) as typeof fetch;
    expect(await liveTelemetryService.fetchEsaAdbChannel('gyro_rate')).toBeNull();
    expect(warnsWith("ESA-ADB channel 'gyro_rate' fetch failed (timed out)")).toHaveLength(1);
  });
});

describe('fetchEsaAdbLabels — verbatim body or null', () => {
  const labels = {
    totalLabels: 1,
    rows: [{ ID: '1', Channel: 'battery_temp', StartTime: '2020-01-01T00:00:00Z', EndTime: '2020-01-01T01:00:00Z' }],
  };

  it('returns the labels body verbatim on success', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('/api/telemetry/esaadb-labels');
      return jsonResponse(labels);
    }) as typeof fetch;

    await expect(liveTelemetryService.fetchEsaAdbLabels()).resolves.toEqual(labels);
  });

  it('degrades to null on !ok and on a thrown fetch', async () => {
    globalThis.fetch = (async () => errorResponse(503)) as typeof fetch;
    expect(await liveTelemetryService.fetchEsaAdbLabels()).toBeNull();
    expect(warnsWith('ESA-ADB labels request failed (HTTP 503)')).toHaveLength(1);

    state.esaAdbLabelsWarned = false;
    globalThis.fetch = (async () => {
      throw new Error('aborted');
    }) as typeof fetch;
    expect(await liveTelemetryService.fetchEsaAdbLabels()).toBeNull();
    expect(warnsWith('ESA-ADB labels fetch failed (aborted)')).toHaveLength(1);
  });
});

describe('fetchEsaAdbTaxonomy — verbatim body or null', () => {
  const taxonomy = {
    source: 'ESA-ADB',
    license: 'CC-BY-3.0 IGO',
    doi: '10.5281/zenodo.12588358',
    totalTypes: 9,
    fullyTagged: 7,
    byCategory: { Point: 3, Subsequence: 6 },
    byDimensionality: { Univariate: 9 },
    byLocality: { Local: 9 },
    byLength: { Short: 2, Long: 7 },
    shape: { multivariateSubsequence: 4, univariateSubsequence: 2, point: 3 },
  };

  it('returns the taxonomy verbatim on success', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('/api/telemetry/esaadb-taxonomy');
      return jsonResponse(taxonomy);
    }) as typeof fetch;

    await expect(liveTelemetryService.fetchEsaAdbTaxonomy()).resolves.toEqual(taxonomy);
  });

  it('degrades to null on !ok and on a thrown fetch', async () => {
    globalThis.fetch = (async () => errorResponse(502)) as typeof fetch;
    expect(await liveTelemetryService.fetchEsaAdbTaxonomy()).toBeNull();
    expect(warnsWith('ESA-ADB taxonomy request failed (HTTP 502)')).toHaveLength(1);

    state.esaAdbTaxonomyWarned = false;
    globalThis.fetch = (async () => {
      throw new Error('network unreachable');
    }) as typeof fetch;
    expect(await liveTelemetryService.fetchEsaAdbTaxonomy()).toBeNull();
    expect(warnsWith('ESA-ADB taxonomy fetch failed (network unreachable)')).toHaveLength(1);
  });
});

// ─── getCorpusMetadata: independent legs, canonical names survive ────────────

describe('getCorpusMetadata — per-leg degrade, canonical source names', () => {
  const CANONICAL_NAMES = [
    'ESA OPS-SAT On-Orbit Telemetry (Zenodo DOI: 10.5281/zenodo.12588358) — CC-BY-4.0',
    'NASA JPL Telemanom Labeled Spacecraft Telemetry (SMAP / MSL) — Apache-2.0',
    'NOAA Space Weather Prediction Center (GOES-18 Primary X-Ray) — Public Domain',
    'Live NORAD Two-Line Element (TLE) LEO Orbit Tracker — CelesTrak',
  ];

  it('maps datasets.opssat → esa and the summary body → nasa when both legs succeed', async () => {
    const opssatMeta = { available: true, totalRows: 18987 };
    const summary = { policy: 'SMAP', totalAnomalies: 69 };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/telemetry/datasets')) return jsonResponse({ opssat: opssatMeta });
      if (url.includes('/api/telemetry/nasa-telemanom/summary')) return jsonResponse(summary);
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    const meta = await liveTelemetryService.getCorpusMetadata();
    expect(meta.esa).toEqual(opssatMeta);
    expect(meta.nasa).toEqual(summary);
    expect(meta.dataSourceNames).toEqual(CANONICAL_NAMES);
  });

  it('nulls only the failed leg (datasets down, summary up) and keeps the canonical names', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/telemetry/datasets')) return errorResponse(503);
      if (url.includes('/api/telemetry/nasa-telemanom/summary')) return jsonResponse({ ok: true });
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    const meta = await liveTelemetryService.getCorpusMetadata();
    expect(meta.esa).toBeNull();
    expect(meta.nasa).toEqual({ ok: true });
    expect(meta.dataSourceNames).toEqual(CANONICAL_NAMES);
  });

  it('both legs rejecting still returns the canonical names (allSettled, not the catch branch)', async () => {
    globalThis.fetch = (async () => {
      throw new Error('server down');
    }) as typeof fetch;

    const meta = await liveTelemetryService.getCorpusMetadata();
    expect(meta.esa).toBeNull();
    expect(meta.nasa).toBeNull();
    // The catch branch's SHORT names are NOT what a double rejection yields —
    // Promise.allSettled absorbs both rejections before the try can throw.
    expect(meta.dataSourceNames).toEqual(CANONICAL_NAMES);
  });

  it('the short fallback names appear only when a res.json() throws into the catch', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('invalid JSON');
      },
    })) as unknown as typeof fetch;

    const meta = await liveTelemetryService.getCorpusMetadata();
    expect(meta.esa).toBeNull();
    expect(meta.nasa).toBeNull();
    expect(meta.dataSourceNames).toEqual([
      'ESA OPS-SAT On-Orbit Telemetry (backend streaming)',
      'NASA JPL Telemanom (backend streaming)',
      'NOAA Space Weather Prediction Center',
      'Live LEO Orbit Coordinates',
    ]);
  });
});
