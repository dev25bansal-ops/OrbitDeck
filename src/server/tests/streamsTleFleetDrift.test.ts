/**
 * FLEET-DRIFT — pollTles merge retains a cached satellite that disappears from
 * EVERY upstream body.
 *
 * The Backlog-7 merge (streamsTleMergeDefect.test.ts / streams.test.ts pin)
 * exists so a satellite whose group FAILS a round keeps its last known-good
 * TLE. But that merge is purely additive and keyless:
 *
 *     const merged = new Map(results.map(r => [r.noradId, r]));
 *     for (const prev of cache.tles.data ?? [])
 *       if (!merged.has(prev.noradId)) merged.set(prev.noradId, prev);
 *
 * Every id in the previous cache is re-adopted unconditionally. The cache is
 * never evicted: a TLE that enters once (decommissioned satellite, CelesTrak id
 * change, or a spoofed/renamed upstream line whose line1 carries a foreign
 * CATNR) survives every subsequent round forever, even when its id appears in
 * no upstream body at all. The mission console then shows a ghost satellite
 * that no feed is tracking.
 *
 * The correct filter source is FLEET_TLE_GROUPS ITSELF — the in-module const
 * that drives the poll loop. NOT the shared tleRegistry
 * (src/shared/tleRegistry.ts): that registry carries the DEMO fleet
 * (59112/59113/59120/59121/59122 + ISS 25544, "NEVER fetched, Celestrak would
 * 404") and does NOT contain 5 of the 6 real CelesTrak objects this poller
 * polls (SENTINEL-2A 40697, LANDSAT-8 39084, TERRA 25994, RESOURCESAT-2 35943,
 * CARTOSAT-2 37486). Filtering to the shared registry would drop 5 of 6 live
 * TLEs. Deriving the allowed set from FLEET_TLE_GROUPS keeps a single source:
 * a group added to the fleet is automatically allowed, no third list to drift.
 *
 * TWO reviewer traps this fix must avoid:
 *   (a) FLEET_TLE_GROUPS entries carry key/name/url ONLY — the NORAD id lives
 *       INSIDE the url as `CATNR=<digits>`. Deriving the allowed set from
 *       g.key ('iss','sentinel2a'…) or g.name yields ZERO matches against the
 *       parsed numeric noradId → silent no-op. The fix derives it from the
 *       url: FLEET_TLE_GROUPS.map(g => /CATNR=(\d+)/.exec(g.url)?.[1]).
 *   (b) The filter applies ONLY to the retain-previous step, never to the
 *       freshly-parsed results. streamsTleMergeDefect.test.ts deliberately
 *       feeds the ISS group THREE TLEs (25544 + debris children 25545/25546)
 *       and the design comment says "a group can legitimately answer with MORE
 *       than one TLE". Filtering the whole merged output would drop 25545/
 *       25546 — a behavior change no assertion catches. Filtering only the
 *       cache-re-adoptions orphans stale ids without dropping live child
 *       objects, so that pin stays green.
 *
 * FIX: the merge re-adopts a previous entry only when its noradId is in the
 * FLEET_TLE_GROUPS-derived CATNR set; anything else is dropped with a
 * log.warn line naming the dropped id(s).
 *
 * RED-ON-REVERT: the canned upstream answers the ISS group with two triples —
 * the real ISS TLE (25544) and a forged "DEBRIS OBJ X" whose line1 carries
 * NORAD 99999 (a foreign id: no group polls it and it is not a legitimate
 * child of any polled group). Pre-fix the merge re-adopts 99999 from the
 * previous cache on every round and the served snapshot keeps containing it;
 * post-fix it is dropped, the snapshot holds the six real fleet ids only, and
 * the warn line names 99999.
 *
 * Determinism: canned global fetch (no network), vi.useFakeTimers (no real
 * timers). The log line is asserted by stubbing the `pino` MODULE (hoisted
 * vi.mock) so liveStreams' module-level logger writes to a temp FILE — pino's
 * default destination writes to fd 1 via fs.write, which bypasses
 * process.stdout.write, so a stdout spy neither captures pino lines nor
 * isolates them from vitest's own logging. A file is read back verbatim, so
 * the assertion is exact and cross-test clean.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Streams = typeof import('../src/streams/liveStreams.js');

/** Mutable sink the hoisted pino mock writes to; each test points it at a
 *  fresh temp file so assertions read back exactly this test's lines. */
let pinoSink: string | null = null;

vi.mock('pino', () => {
  const write = (prefix: string, args: unknown[]) => {
    if (!pinoSink) return;
    const msg = typeof args[0] === 'string'
      ? args[0]
      : (typeof args[1] === 'string' ? args[1] : JSON.stringify(args[0]));
    try { appendFileSync(pinoSink, `${prefix}${msg}\n`); } catch { /* ignore */ }
  };
  const factory = (..._args: unknown[]) => ({
    info: (...a: unknown[]) => write('', a),
    warn: (...a: unknown[]) => write('WARN ', a),
    error: (...a: unknown[]) => write('ERR ', a),
    fatal: (...a: unknown[]) => write('FATAL ', a),
    debug: () => {},
    trace: () => {},
  });
  return { default: factory, __esModule: true };
});

const CELESTRAK_PREFIX = 'https://celestrak.org/NORAD/elements/gp.php';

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

/** Canned CelesTrak stand-in; unlisted fleet URLs 503. */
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

const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

const tmpDir = mkdtempSync(join(tmpdir(), 'srvbl3-tledrift-'));

async function freshStreams(): Promise<Streams> {
  vi.resetModules();
  return (await import('../src/streams/liveStreams.js')) as Streams;
}

afterEach(() => {
  pinoSink = null;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('FLEET-DRIFT pollTles merge drops ids absent from every FLEET_TLE_GROUPS upstream', () => {
  it('a cached satellite that vanished from all upstream bodies is dropped with a log line', async () => {
    vi.useFakeTimers();
    const pinoFile = join(tmpDir, 'drift.log');
    pinoSink = pinoFile;

    // Round 1: the ISS group answers with the real ISS TLE PLUS a forged
    // triple (NORAD 99999) whose id no group polls and is not a legitimate
    // child of any polled group. The other five groups answer one real TLE
    // each. The forged triple makes it into the round-1 results, so it is
    // cached now; pre-fix nothing can ever evict it.
    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal('fetch', celestrakFetch({
      '25544': [fleetTle('25544', 'ISS (ZARYA)', '26000.90000000'), fleetTle('99999', 'DEBRIS OBJ X', '26000.90000000')].join('\n'),
      '40697': fleetTle('40697', 'SENTINEL-2A', '26000.90000000'),
      '39084': fleetTle('39084', 'LANDSAT 8', '26000.90000000'),
      '25994': fleetTle('25994', 'TERRA', '26000.90000000'),
      '35943': fleetTle('35943', 'RESOURCESAT-2', '26000.90000000'),
      '37486': fleetTle('37486', 'CARTOSAT-2', '26000.90000000'),
    }));
    streams.startStreamPolling();
    await flush();
    expect(streams.getStreamData().tles!.satellites.map((s) => s.noradId)).toContain('99999');

    // Round 2: the forged triple is GONE — every upstream body now contains
    // only real fleet TLEs. The cache still holds 99999 from round 1.
    vi.stubGlobal('fetch', celestrakFetch({
      '25544': fleetTle('25544', 'ISS (ZARYA)', '26250.90000000'),
      '40697': fleetTle('40697', 'SENTINEL-2A', '26250.90000000'),
      '39084': fleetTle('39084', 'LANDSAT 8', '26250.90000000'),
      '25994': fleetTle('25994', 'TERRA', '26250.90000000'),
      '35943': fleetTle('35943', 'RESOURCESAT-2', '26250.90000000'),
      '37486': fleetTle('37486', 'CARTOSAT-2', '26250.90000000'),
    }));
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);
    await flush();

    const ids = streams.getStreamData().tles!.satellites.map((s) => s.noradId).sort();
    // The ghost is NOT served — only the six real fleet ids survive.
    // Pre-fix: 99999 is present (merge re-adopts it unconditionally).
    expect(ids).toEqual(FLEET.map((f) => f.norad).sort());
    expect(ids).not.toContain('99999');

    // The drop is LOUD: a warn line names the evicted id.
    // Pre-fix: no such line is ever written.
    const logs = readFileSync(pinoFile, 'utf8');
    expect(logs).toContain('TLE merge');
    expect(logs).toContain('99999');
  });

  it('a failed group still retains its TLE (the merge exists for that, no false-positive)', async () => {
    vi.useFakeTimers();
    const pinoFile = join(tmpDir, 'retain.log');
    pinoSink = pinoFile;

    const full = Object.fromEntries(FLEET.map((f) => [f.norad, fleetTle(f.norad, f.name, '26000.90000000')]));
    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal('fetch', celestrakFetch(full));
    streams.startStreamPolling();
    await flush();
    expect(streams.getStreamData().tles!.satellites).toHaveLength(6);

    // Round 2: TERRA hard-503s. Its TLE must SURVIVE (it is a fleet id), and
    // NO drop line may be written — the filter must not fire on a failed leg.
    vi.stubGlobal('fetch', celestrakFetch({
      '25544': fleetTle('25544', 'ISS (ZARYA)', '26250.90000000'),
      '40697': fleetTle('40697', 'SENTINEL-2A', '26250.90000000'),
      '39084': fleetTle('39084', 'LANDSAT 8', '26250.90000000'),
      '25994': 503,
      '35943': fleetTle('35943', 'RESOURCESAT-2', '26250.90000000'),
      '37486': fleetTle('37486', 'CARTOSAT-2', '26250.90000000'),
    }));
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);
    await flush();

    const terra = streams.getStreamData().tles!.satellites.find((s) => s.noradId === '25994');
    expect(terra, 'TERRA must be retained from the previous round').toBeDefined();
    expect(terra!.line1.substring(18, 26)).toBe('26000.90'); // old epoch: retained, not refreshed
    expect(streams.getStreamData().tles!.satellites).toHaveLength(6);
    // No spurious drop line: TERRA is a fleet id, the filter left it alone.
    expect(readFileSync(pinoFile, 'utf8')).not.toContain('TLE merge');
  });

  it('live child objects from a multi-TLE group round are NOT dropped by the filter (trap b)', async () => {
    vi.useFakeTimers();
    const pinoFile = join(tmpDir, 'children.log');
    pinoSink = pinoFile;

    // Round 1: the ISS group answers THREE TLEs (25544 + children 25545/25546)
    // — the documented "a group can legitimately answer with MORE than one
    // TLE" case. The filter must NOT drop the children in a later round even
    // though their ids are not CATNRs of any polled group, because they are
    // LIVE results of the polled ISS group, not stale cache re-adoptions.
    const streams = await freshStreams();
    vi.stubEnv('DISABLE_STREAMS', '');
    vi.stubGlobal('fetch', celestrakFetch({
      '25544': [
        fleetTle('25544', 'ISS (ZARYA)', '26000.90000000'),
        fleetTle('25545', 'ISS DEBRIS CHILD A', '26000.90000000'),
        fleetTle('25546', 'ISS DEBRIS CHILD B', '26000.90000000'),
      ].join('\n'),
      '40697': fleetTle('40697', 'SENTINEL-2A', '26000.90000000'),
      '39084': fleetTle('39084', 'LANDSAT 8', '26000.90000000'),
      '25994': fleetTle('25994', 'TERRA', '26000.90000000'),
      '35943': fleetTle('35943', 'RESOURCESAT-2', '26000.90000000'),
      '37486': fleetTle('37486', 'CARTOSAT-2', '26000.90000000'),
    }));
    streams.startStreamPolling();
    await flush();
    const afterR1 = streams.getStreamData().tles!.satellites.map((s) => s.noradId).sort();
    expect(afterR1).toEqual(['25544', '25545', '25546', '25994', '35943', '37486', '39084', '40697']);

    // Round 2: the ISS group now answers ONE TLE (children gone upstream),
    // every other group healthy. The children are stale re-adoptions now —
    // they ARE dropped (correct: no live source), and a log line records it.
    vi.stubGlobal('fetch', celestrakFetch({
      '25544': fleetTle('25544', 'ISS (ZARYA)', '26250.90000000'),
      '40697': fleetTle('40697', 'SENTINEL-2A', '26250.90000000'),
      '39084': fleetTle('39084', 'LANDSAT 8', '26250.90000000'),
      '25994': fleetTle('25994', 'TERRA', '26250.90000000'),
      '35943': fleetTle('35943', 'RESOURCESAT-2', '26250.90000000'),
      '37486': fleetTle('37486', 'CARTOSAT-2', '26250.90000000'),
    }));
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 1000);
    await flush();

    const afterR2 = streams.getStreamData().tles!.satellites.map((s) => s.noradId).sort();
    // Six real fleet ids remain; the stale children are evicted + logged.
    expect(afterR2).toEqual(FLEET.map((f) => f.norad).sort());
    const logs = readFileSync(pinoFile, 'utf8');
    expect(logs).toContain('TLE merge');
    expect(logs).toContain('25545');
    expect(logs).toContain('25546');
  });
});
