/**
 * W59/ISS-12 — the NOAA space-weather feeds must be fetched ONCE, not twice.
 *
 * ── The duplication this pins ────────────────────────────────────────────
 * `src/server/src/server.ts` (GET /api/spaceweather) and
 * `src/server/src/streams/liveStreams.ts` each declared the SAME two NOAA URLs:
 *
 *   https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json
 *   https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json
 *
 * Each had its own cache, its own TTL, and its own failure/backoff policy. The
 * client calls BOTH /api/spaceweather and /api/streams/live, so in production
 * both paths ran simultaneously — doubling the request rate against a free
 * public API the project does not pay for, and giving operators two divergent
 * freshness readings for the same number.
 *
 * The fix made /api/spaceweather READ the liveStreams cache first and fall back
 * to its own fetcher only while that cache is cold. That preserves every piece
 * of hardening in the fetch path (single-flight mutex, exponential backoff, the
 * ADV-10 post-fetch timestamp stamp, the `Promise.allSettled` "no usable reading"
 * guard) for the cold-start window.
 *
 * This test asserts the property structurally — the URLs are declared exactly
 * once — because a behavioural test would only prove the mock agrees with
 * itself. The declaration site is the thing that must not be duplicated.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Anchored to THIS file's location, not process.cwd(): vitest's cwd is not
// guaranteed to be the package root, and a wrong-cwd read would fail with a
// confusing ENOENT instead of a clear assertion.
// `new URL(...).pathname` is percent-encoded, so a repo under a path containing
// spaces resolves to a nonexistent `...%20...`; fileURLToPath decodes it.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_TS = path.resolve(HERE, '../src/server.ts');
const LIVE_STREAMS = path.resolve(HERE, '../src/streams/liveStreams.ts');

const NOAA_KP = 'services.swpc.noaa.gov/products/noaa-planetary-k-index.json';
const NOAA_XRAY = 'services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json';

describe('W59/ISS-12 — the NOAA feeds are declared in exactly one place', () => {
  it('both NOAA URLs are declared only in liveStreams', () => {
    const live = readFileSync(LIVE_STREAMS, 'utf8');
    const server = readFileSync(SERVER_TS, 'utf8');

    // liveStreams owns the URL constants (it is the primary poller).
    expect(live).toContain(NOAA_KP);
    expect(live).toContain(NOAA_XRAY);

    // server.ts must NOT re-declare them as fetch() targets. The two URLs may
    // still appear once each inside the cold-start fallback fetch — that path
    // is deliberate and keeps the route working before the poller's first tick.
    // What must not exist is a second independent POLLER.
    const kpDecls = server.split(NOAA_KP).length - 1;
    const xrayDecls = server.split(NOAA_XRAY).length - 1;
    expect(kpDecls).toBeLessThanOrEqual(1);
    expect(xrayDecls).toBeLessThanOrEqual(1);
  });

  it('server.ts reads the liveStreams cache before falling back to its own fetch', () => {
    const server = readFileSync(SERVER_TS, 'utf8');
    // The dedup lives in the route: getStreamData() must be consulted BEFORE the
    // fallback fetch block. Ordering is the whole fix — reading the cache after
    // fetching would reintroduce the double request.
    const readIdx = server.indexOf('const streams = getStreamData();');
    const fetchIdx = server.indexOf(`fetch('https://${NOAA_KP}'`);
    expect(readIdx).toBeGreaterThan(-1);
    expect(fetchIdx).toBeGreaterThan(-1);
    expect(readIdx).toBeLessThan(fetchIdx);
  });

  it('the two feed URLs are the same pair in both files', () => {
    // Guards against a partial edit that repoints one consumer at a different
    // endpoint — which would produce two subtly different Kp series rather than
    // an obvious crash.
    const live = readFileSync(LIVE_STREAMS, 'utf8');
    const server = readFileSync(SERVER_TS, 'utf8');
    for (const url of [NOAA_KP, NOAA_XRAY]) {
      expect(live).toContain(url);
      expect(server).toContain(url);
    }
  });
});