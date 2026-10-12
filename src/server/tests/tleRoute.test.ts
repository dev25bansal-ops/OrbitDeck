/**
 * W48 — GET /api/tle/:noradId tests.
 *
 * The global `fetch` is STUBBED for every case — this file never touches the
 * network. Covers:
 *   - 404 for ids outside the explicit NORAD allowlist (no fetch attempted)
 *   - demo fleet ids (59112…, the fictional catalog numbers baked into the
 *     bundled spacecraftModels.ts TLEs) are served from the bundled store with
 *     source 'bundled-fallback' and NEVER fetched
 *   - success path for the one real id (ISS 25544): source 'celestrak', the
 *     3-line FORMAT=TLE body is parsed, and the upstream URL is
 *     celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE
 *   - cache: a second call within the 2h TTL does not re-fetch
 *   - in-flight dedup: two concurrent cold-cache calls share ONE fetch
 *   - honest fallback: fetch rejection AND a 200-with-empty-body both serve
 *     the bundled ISS snapshot as 'bundled-fallback'
 *   - 10/min/IP rate limit (dedicated X-Forwarded-For IP per test keeps the
 *     RateLimiter buckets isolated)
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { BUNDLED_TLE_REGISTRY } from '../../shared/tleRegistry.js';

interface FetchCall { url: string; init?: unknown }
let fetchCalls: FetchCall[] = [];
let fetchImpl: (url: string, init?: unknown) => Promise<unknown> = async () => {
  throw new Error('fetch not stubbed for this test');
};

function stubFetch(): void {
  vi.stubGlobal('fetch', async (url: string, init?: unknown) => {
    fetchCalls.push({ url, init });
    return fetchImpl(url, init);
  });
}

// Minimal 3-line Celestrak FORMAT=TLE body (the ISS snapshot bundled in
// server.ts is reused so the stub stays realistic).
const CELESTRAK_ISS_BODY = [
  'ISS (ZARYA)',
  '1 25544U 98067A   24001.50000000  .00016717  00000-0  30777-3 0  9993',
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50000000429770',
  '',
].join('\n');

// The bundled demo element set for 59112 — DERIVED from the shared registry
// rather than hand-copied. W59/A14-dupe: this fixture previously hard-coded
// the server's drifted values (canned mean motion 14.85000000 and invalid
// checksum `...9991`) with a comment claiming they were "copied verbatim from
// SPACECRAFT_MODELS". They were not — so the test was pinning the bug,
// asserting that the gateway serves the exact elements the web client does
// NOT use. Deriving from the registry makes a genuine mismatch a failure.
const BUNDLED_59112 = (() => {
  const tle = BUNDLED_TLE_REGISTRY.get(59112);
  if (!tle) throw new Error('shared registry is missing the 59112 fixture');
  return { name: tle.name, line1: tle.line1, line2: tle.line2 };
})();

// The bundled offline ISS snapshot (shared registry entry 25544).
const BUNDLED_25544 = (() => {
  const tle = BUNDLED_TLE_REGISTRY.get(25544);
  if (!tle) throw new Error('shared registry is missing the 25544 fixture');
  return { name: tle.name, line1: tle.line1, line2: tle.line2 };
})();

function celestrakResponse(body: string, ok = true, status = 200): unknown {
  return { ok, status, text: async () => body };
}

let request: typeof import('supertest').default;
let app: import('express').Express;
let testState: typeof import('../src/server.js')['__test__'];

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  testState = mod.__test__;
  app = testState.app;
});

beforeEach(() => {
  fetchCalls = [];
  fetchImpl = async () => { throw new Error('upstream unreachable (default stub)'); };
  stubFetch();
  // Fresh cache per test so TTL/dedup assertions are deterministic.
  testState.tleCache.clear();
  testState.tleInFlight.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  testState.tleCache.clear();
  testState.tleInFlight.clear();
});

// Unique X-Forwarded-For IP per test — trust proxy is 1 hop, so req.ip (and
// therefore the per-IP tleRateLimiter bucket) follows this value.
function get(path: string, ip: string) {
  return request(app).get(path).set('X-Forwarded-For', ip);
}

describe('W48: GET /api/tle/:noradId', () => {
  it('404s for ids outside the allowlist without attempting any fetch', async () => {
    const unknown = await get('/api/tle/99999', '10.60.0.1');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toMatch(/allowlist/);
    const garbage = await get('/api/tle/not-a-number', '10.60.0.2');
    expect(garbage.status).toBe(404);
    expect(fetchCalls).toHaveLength(0);
  });

  it('serves demo fleet ids (59112) from the bundled store and never fetches', async () => {
    const res = await get('/api/tle/59112', '10.60.1.1');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('bundled-fallback');
    expect(typeof res.body.fetchedAt).toBe('string');
    expect(res.body.tle).toEqual(BUNDLED_59112);
    expect(fetchCalls).toHaveLength(0); // demo ids must not touch Celestrak
  });

  it('success path: fetches 25544 from Celestrak and parses the 3-line body', async () => {
    fetchImpl = async () => celestrakResponse(CELESTRAK_ISS_BODY);
    const res = await get('/api/tle/25544', '10.60.2.1');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('celestrak');
    expect(res.body.tle).toEqual({
      name: 'ISS (ZARYA)',
      line1: CELESTRAK_ISS_BODY.split('\n')[1],
      line2: CELESTRAK_ISS_BODY.split('\n')[2],
    });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe('https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE');
  });

  it('cache: a second call within the 2h TTL does not re-fetch', async () => {
    fetchImpl = async () => celestrakResponse(CELESTRAK_ISS_BODY);
    const first = await get('/api/tle/25544', '10.60.3.1');
    expect(first.status).toBe(200);
    expect(fetchCalls).toHaveLength(1);

    const second = await get('/api/tle/25544', '10.60.3.2');
    expect(second.status).toBe(200);
    expect(second.body.source).toBe('celestrak');
    expect(fetchCalls).toHaveLength(1); // still one upstream call
    expect(second.body.fetchedAt).toBe(first.body.fetchedAt); // original fetch time preserved
    expect(second.body.tle).toEqual(first.body.tle);
  });

  it('in-flight dedup: concurrent cold-cache callers share one fetch', async () => {
    fetchImpl = async () => {
      await new Promise((r) => setTimeout(r, 25)); // keep the promise in-flight
      return celestrakResponse(CELESTRAK_ISS_BODY);
    };
    const [a, b] = await Promise.all([
      get('/api/tle/25544', '10.60.4.1'),
      get('/api/tle/25544', '10.60.4.2'),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.source).toBe('celestrak');
    expect(b.body.source).toBe('celestrak');
    expect(fetchCalls).toHaveLength(1);
  });

  it('honest fallback: a failed upstream fetch serves the bundled ISS snapshot', async () => {
    fetchImpl = async () => { throw new Error('ECONNREFUSED (stub)'); };
    const res = await get('/api/tle/25544', '10.60.5.1');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('bundled-fallback');
    expect(typeof res.body.fetchedAt).toBe('string');
    expect(res.body.tle).toEqual(BUNDLED_25544);
    expect(fetchCalls).toHaveLength(1);
  });

  it('honest fallback: an empty 200 body (unknown CATNR) also falls back', async () => {
    fetchImpl = async () => celestrakResponse('', true, 200);
    const res = await get('/api/tle/25544', '10.60.6.1');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('bundled-fallback');
    expect(res.body.tle).toEqual(BUNDLED_25544);
  });

  it('rate limits to 10 requests per minute per IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await get('/api/tle/59112', '10.60.7.7');
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(statuses[10]).toBe(429);
    expect(fetchCalls).toHaveLength(0); // demo id — all 10 served from the bundle
  });
});
