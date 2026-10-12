/**
 * Adversarial defects in src/streams/liveStreams.ts — pollTles `failed`
 * accounting and pollN2yoTle request construction.
 *
 * STR-1  pollTles computes `const failed = FLEET_TLE_GROUPS.length - results.length`.
 *        FLEET_TLE_GROUPS has 6 entries (one per GROUP), but `results` is a
 *        COUNT OF TLEs, not a count of successful groups. Each group's fetch
 *        is wrapped in its own try/catch and `firstError` is only set when a
 *        fetch THROWS. Two deterministic breakdowns:
 *
 *          (a) MISSED ERROR on a dead leg. The parse loop strides the body
 *              by 3 (`i += 3`), so the code is written to ingest MULTIPLE TLE
 *              triples from one group. If one group answers with 3 TLEs and
 *              another group genuinely 503s, results.length = 3 + 4 (the other
 *              healthy groups) = 7 > 6, so `failed = 6 - 7 = -1`. `failed > 0`
 *              is false, so lastError === null — a partially-dead round (a real
 *              HTTP 503 on TERRA) is reported HEALTHY. Pre-fix: null.
 *
 *          (b) FABRICATED ERROR kind. When every group fetches successfully
 *              (HTTP 200) but returns an EMPTY body, fetchText('') does not
 *              throw, so firstError stays null and results.length = 0. Then
 *              `failed = 6 - 0 = 6 > 0` routes into the "total failure" branch
 *              with firstError === null, so classifyStreamError(null) serves
 *              'unknown' — a failure kind for a round in which NO fetch failed
 *              (every response was HTTP 200). The sibling pollSatnogsTle maps
 *              "answered but zero usable TLEs" to 'parse'; the fleet poller
 *              should too, not invent 'unknown'. Pre-fix: 'unknown'.
 *
 *        RED-ON-REVERT: (a) asserts lastError === 'http' (a real 503 must be
 *        surfaced, not null); (b) asserts lastError === 'parse' (the honest
 *        bucket for an answered-but-empty round, not a fabricated 'unknown').
 *        Both are RED on the pre-fix bytes, GREEN with the per-group fix.
 *
 * STR-2  pollN2yoTle builds `${N2YO_ISS_TLE_URL}&apiKey=...` where
 *        N2YO_ISS_TLE_URL carries NO query string. The FIRST separator in the
 *        resulting URL is '&', so the key lands in the PATH, not the query —
 *        N2YO's REST v1 contract is `?apiKey=...`. The keyed feed is dead by
 *        construction: every request is keyless and N2YO answers 403. The
 *        canned fake below mirrors that documented contract (key must be a
 *        query parameter; otherwise 403) and the test pins the exact request
 *        URL.
 *        RED-ON-REVERT: pre-fix the request is
 *        `https://api.n2yo.com/rest/v1/satellite/tle/25544&apiKey=test-key`,
 *        the fake 403s, and health reports 'http'; post-fix it is
 *        `?apiKey=test-key`, the feed populates, and error is null.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Streams = typeof import('../src/streams/liveStreams.js');

async function freshStreams(): Promise<Streams> {
  vi.resetModules();
  return (await import('../src/streams/liveStreams.js')) as Streams;
}

const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

const CELESTRAK_PREFIX = 'https://celestrak.org/NORAD/elements/gp.php';
const N2YO_BASE = 'https://api.n2yo.com/rest/v1/satellite/tle/25544';

/** One TLE triple; the epoch field (line1 chars 19-32) doubles as a round tag
 *  so tests can tell round-1 entries from round-2 entries. */
const fleetTle = (norad: string, name: string, epoch: string) =>
  `${name}\n1 ${norad}U 98067A   ${epoch}  .00000000  00000+0  00000-0 0  9990\n2 ${norad}  51.6400 200.0000 0000000 000.0000 000.0000 15.50000000    10`;

const FLEET = [
  { norad: '25544', name: 'ISS (ZARYA)' },
  { norad: '40697', name: 'SENTINEL-2A' },
  { norad: '39084', name: 'LANDSAT 8' },
  { norad: '25994', name: 'TERRA' },
  { norad: '35943', name: 'RESOURCESAT-2' },
  { norad: '37486', name: 'CARTOSAT-2' },
] as const;

const fleetUrl = (norad: string) => `${CELESTRAK_PREFIX}?CATNR=${norad}&FORMAT=TLE`;

const R1 = '26000.90000000'; // round-1 epoch tag
const R2 = '26250.90000000'; // round-2 epoch tag
const epochOf = (s: { line1: string }) => s.line1.substring(18, 26); // -> '26000.90' / '26250.90'

/** Deterministic CelesTrak stand-in. `routes` maps a fleet norad to a text
 *  body or an HTTP status. Unlisted (incl. non-fleet) URLs 503. */
function celestrakFetch(routes: Record<string, string | number>) {
  return vi.fn((input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : (input as Request).url ?? String(input);
    const entry = FLEET.find((f) => url === fleetUrl(f.norad));
    const v = entry ? routes[entry.norad] : undefined;
    if (v === undefined) return Promise.resolve(new Response('boom', { status: 503 }));
    if (typeof v === 'number') return Promise.resolve(new Response('boom', { status: v }));
    return Promise.resolve(new Response(v, { status: 200 }));
  }) as unknown as typeof fetch;
}

async function startWith(routes: Record<string, string | number>): Promise<Streams> {
  const streams = await freshStreams();
  vi.stubEnv('DISABLE_STREAMS', '');
  vi.stubGlobal('fetch', celestrakFetch(routes));
  streams.startStreamPolling();
  await flush();
  return streams;
}

/** Full healthy round: every group answers with exactly one TLE. */
const fullRound = (epoch: string): Record<string, string> =>
  Object.fromEntries(FLEET.map((f) => [f.norad, fleetTle(f.norad, f.name, epoch)]));

const sats = (streams: Streams) => streams.getStreamData().tles!.satellites;

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('STR-1 pollTles failure accounting is per-GROUP, not a TLE count', () => {
  it('(a) a real 503 is still surfaced when another group answers with extra TLEs', async () => {
    vi.useFakeTimers();
    // Round 1: healthy six (epoch tag R1).
    const streams = await startWith(fullRound(R1));
    expect(sats(streams)).toHaveLength(6);
    expect(streams.getStreamHealth().tles.error).toBeNull();

    // Round 2: the ISS group answers with THREE TLEs (the parse loop strides
    // the body by 3 precisely to accept multi-triple responses), TERRA
    // hard-503s, the other four groups answer one TLE each.
    // results.length = 3 + 4 = 7 > 6 groups, so pre-fix `failed = 6 - 7 = -1`
    // and lastError is null — TERRA's real 503 is reported healthy.
    vi.stubGlobal('fetch', celestrakFetch({
      '25544': [
        fleetTle('25544', 'ISS (ZARYA)', R2),
        fleetTle('25545', 'ISS DEBRIS CHILD A', R2),
        fleetTle('25546', 'ISS DEBRIS CHILD B', R2),
      ].join('\n'),
      '40697': fleetTle('40697', 'SENTINEL-2A', R2),
      '39084': fleetTle('39084', 'LANDSAT 8', R2),
      '25994': 503,
      '35943': fleetTle('35943', 'RESOURCESAT-2', R2),
      '37486': fleetTle('37486', 'CARTOSAT-2', R2),
    }));
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);

    // The 503 is a real partial failure and must be surfaced, not null.
    // Pre-fix: null (results.length 7 deflates `failed` below zero).
    expect(streams.getStreamHealth().tles.error).toBe('http');

    // The failed satellite is RETAINED from round 1 (merge) and still carries
    // the OLD epoch — proof it was preserved, not dropped and not refreshed.
    const terra = sats(streams).find((s) => s.noradId === '25994');
    expect(terra, 'TERRA must be retained from the previous round').toBeDefined();
    expect(epochOf(terra!)).toBe('26000.90');
    // The healthy groups' TLEs are the fresh round-2 ones.
    for (const fresh of ['25544', '40697', '39084', '35943', '37486']) {
      const entry = sats(streams).find((s) => s.noradId === fresh)!;
      expect(epochOf(entry)).toBe('26250.90');
    }
  });

  it('(b) a fleet-wide empty-200 round reports a parse-family signal, never a fabricated "unknown"', async () => {
    vi.useFakeTimers();
    // Round 1: all six groups healthy (epoch tag R1).
    const streams = await startWith(fullRound(R1));
    expect(sats(streams)).toHaveLength(6);
    expect(streams.getStreamHealth().tles.error).toBeNull();

    // Round 2: every group fetches successfully (HTTP 200) but returns an
    // EMPTY body. fetchText('') does not throw, so firstError stays null and
    // results.length = 0. Pre-fix: `failed = 6 - 0 = 6 > 0` routes into the
    // total-failure branch and classifyStreamError(null) fabricates 'unknown'
    // for a round in which NO fetch failed.
    vi.stubGlobal('fetch', celestrakFetch(
      Object.fromEntries(FLEET.map((f) => [f.norad, ''])),
    ));
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);

    const data = streams.getStreamData();
    const health = streams.getStreamHealth();
    // The six valid round-1 TLEs survive (merge): an empty-but-ok response is
    // absence of data for that group, not permission to wipe the fleet.
    expect(data.tles!.satellites).toHaveLength(6);
    expect(data.tles!.satellites.map((s) => s.noradId).sort()).toEqual(
      FLEET.map((f) => f.norad).sort(),
    );
    // Honest error kind for "answered, zero usable entries" = 'parse' (the
    // pollSatnogsTle precedent), NOT the fabricated 'unknown'.
    // Pre-fix: 'unknown'.
    expect(health.tles.error).toBe('parse');
  });
});

describe('STR-2 pollN2yoTle sends the API key as a real query parameter', () => {
  it('puts apiKey in the query string (after "?") so N2YO accepts the keyed feed', async () => {
    vi.useFakeTimers();
    vi.stubEnv('N2YO_API_KEY', 'test-key');
    const L1 = '1 25544U 98067A   26250.50000000  .00000000  00000+0  00000-0 0  9990';
    const L2 = '2 25544  51.6400 200.0000 0000000 000.0000 000.0000 15.50000000    10';
    let n2yoUrl: string | null = null;
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : (input as Request).url ?? String(input);
      if (!url.startsWith(N2YO_BASE)) {
        return Promise.resolve(new Response('nope', { status: 500 }));
      }
      n2yoUrl = url;
      // N2YO REST v1 contract: the key is a QUERY PARAMETER. N2YO_ISS_TLE_URL
      // has no pre-existing query string, so in a correct request the first
      // separator is '?'. A request whose key rides on a leading '&' has no
      // query at all — the key lands in the path — and the service answers
      // 403 exactly as it does for a keyless call.
      const valid = url === `${N2YO_BASE}?apiKey=test-key`;
      return Promise.resolve(
        valid
          ? new Response(JSON.stringify({ info: { msg: 'success', status_code: 200 }, tle: `${L1}\n${L2}` }), { status: 200 })
          : new Response(JSON.stringify({ info: { msg: 'apiKey missing', status_code: 403 } }), { status: 403 }),
      );
    }) as unknown as typeof fetch;

    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal('fetch', fetchMock);
    streams.startStreamPolling();
    await flush();

    // The key must actually reach the query string (pre-fix: '&apiKey=...').
    expect(n2yoUrl).toBe(`${N2YO_BASE}?apiKey=test-key`);
    // And the feed must populate — not report a 403-class 'http' error caused
    // by its own malformed request.
    expect(streams.getStreamHealth().n2yo.error).toBeNull();
    expect(streams.getStreamData().n2yo!.satellites).toHaveLength(1);
    expect(streams.getStreamData().n2yo!.satellites[0]).toMatchObject({
      name: 'ISS (ZARYA)',
      noradId: '25544',
    });
    expect(streams.getStreamHealth().n2yo.fresh).toBe(true);
  });

  it('an absent key is still skipped silently (no request, no error)', async () => {
    vi.useFakeTimers();
    vi.stubEnv('N2YO_API_KEY', '');
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : (input as Request).url ?? String(input);
      return Promise.resolve(new Response(JSON.stringify({ tle: '' }), { status: 200 }));
    }) as unknown as typeof fetch;

    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal('fetch', fetchMock);
    streams.startStreamPolling();
    await flush();

    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('n2yo'))).toBe(false);
    expect(streams.getStreamData().n2yo).toBeNull();
    expect(streams.getStreamHealth().n2yo.error).toBeNull();
  });
});
