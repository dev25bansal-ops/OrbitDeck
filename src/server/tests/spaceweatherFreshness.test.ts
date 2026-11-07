/**
 * LANE-4 (web-spaceweather) — defect 2: /api/spaceweather re-stamped `fetchedAt`.
 *
 * ── The defect ─────────────────────────────────────────────────────────────
 * The route's live-streams branch built its payload as:
 *
 *     fetchedAt: new Date().toISOString(),
 *
 * — a FRESH timestamp on every response, regardless of the age of the
 * `getStreamData()` cache entry it was serving. Combined with the client's 5 s
 * poll, a NOAA upstream that died hours ago produced an unbroken run of payloads
 * that all looked newly fetched. Nothing downstream could tell a live reading
 * from a frozen one, which is how the HUD came to claim "NOAA GOES-18 Live Sync"
 * over a dead feed (see the companion client tests in
 * src/web/src/components/spaceweather/SpaceWeatherHUDModal.lane4.test.tsx).
 *
 * ── Why this is asserted STRUCTURALLY ───────────────────────────────────────
 * `liveStreams`' `cache` is module-private with no test seam, so the only way to
 * put a known-old entry in front of the route would be to add an export that
 * exists solely for tests, or to fetch NOAA for real and wait out a window. Both
 * are worse than pinning the source: a mock would only prove the mock agrees
 * with itself, which is precisely the reasoning `noaaFetchDedup.test.ts` records
 * for choosing the same approach on the sibling W59/ISS-12 fix. The property
 * that must not regress is a property of the SOURCE — the stamp site and the
 * pass-through reads — so that is what is asserted.
 *
 * Assertions are scoped to the live-streams branch by slicing between its
 * opening statement and the backoff comment that follows it, so unrelated edits
 * elsewhere in a 4,000-line server.ts cannot make them pass or fail by accident.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Anchored to THIS file's location, not process.cwd(): a wrong-cwd read fails
// with a confusing ENOENT instead of a clear assertion.
// `new URL(...).pathname` is percent-encoded, so a repo under a path containing
// spaces resolves to a nonexistent `...%20...`; fileURLToPath decodes it.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_TS = path.resolve(HERE, '../src/server.ts');

const serverSrc = readFileSync(SERVER_TS, 'utf8');

/**
 * Drop full-line `//` comments from a slice.
 *
 * The LANE-4 comment in the route QUOTES the old code verbatim
 * (`fetchedAt: new Date().toISOString()`) to record what the defect was. A
 * regex over raw source therefore matches the documentation of the bug, not
 * the bug — the mirror image of the "a source scan that silently matched
 * nothing would pass vacuously" hazard this repo's test headers warn about.
 *
 * Only whole-line comments are removed, deliberately: a naive `//` strip would
 * also eat the `//` in `https://services.swpc.noaa.gov/...` and corrupt the
 * fallback branch. Trailing comments are left in place; none of them carry the
 * strings these assertions look for.
 */
function withoutLineComments(src: string): string {
  return src
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
}

/**
 * The body of GET /api/spaceweather.
 *
 * Anchored on the route registration, NOT on `getStreamData()`: that call
 * appears twice in this file (another route reads the same stream cache), so
 * anchoring on it would silently slice the wrong handler.
 */
function routeBody(): string {
  const start = serverSrc.indexOf("app.get('/api/spaceweather'");
  expect(start, 'the /api/spaceweather route must exist').toBeGreaterThan(-1);
  return serverSrc.slice(start);
}

/** The live-streams branch of that route, and nothing else. */
function liveStreamsBranch(): string {
  const body = routeBody();
  const start = body.indexOf('const streams = getStreamData();');
  expect(start, 'the live-streams read of getStreamData() must exist').toBeGreaterThan(-1);
  // The branch ends where the backoff handling begins.
  const end = body.indexOf('// Backoff: if upstream recently failed', start);
  expect(end, 'the backoff marker must still follow the live-streams branch').toBeGreaterThan(start);
  return withoutLineComments(body.slice(start, end));
}

/** The direct-NOAA fallback branch, and nothing else. */
function directFetchBranch(): string {
  const body = routeBody();
  const start = body.indexOf('const doFetch = (async () => {');
  expect(start, 'the direct-fetch fallback must exist').toBeGreaterThan(-1);
  const end = body.indexOf('swInFlight = doFetch', start);
  expect(end, 'the doFetch assignment must follow its definition').toBeGreaterThan(start);
  return withoutLineComments(body.slice(start, end));
}

describe('LANE-4 — /api/spaceweather reports the age of the data, not the response', () => {
  it('does NOT stamp fetchedAt with the current time in the live-streams branch', () => {
    // The defect verbatim. A fresh stamp here is what made a dead feed look live.
    const branch = liveStreamsBranch();
    expect(branch).not.toMatch(/fetchedAt:\s*new Date\(\)/);
  });

  it('dates the payload from the stream cache entries it is serving', () => {
    // `fetchedAt` now has to mean "when was this DATA fetched". With two feeds
    // of different ages in one payload the honest answer for a single field is
    // the OLDEST, so the branch reduces over the two stamps.
    const branch = liveStreamsBranch();
    expect(branch).toMatch(/streams\.kp\?\.fetchedAt/);
    expect(branch).toMatch(/streams\.xray\?\.fetchedAt/);
    expect(branch).toMatch(/const fetchedAt\s*=/);
    expect(branch).toMatch(/reduce\(/);
  });

  it('passes the gateway per-feed freshness through instead of re-deriving it', () => {
    // `withFreshness()` in liveStreams.ts is the single source of truth for the
    // freshness windows (FRESH_WINDOWS_MS). This route must read its verdict,
    // not compute a second, divergent one.
    const branch = liveStreamsBranch();
    expect(branch).toMatch(/streams\.kp\?\.ageMs/);
    expect(branch).toMatch(/streams\.kp\?\.stale/);
    expect(branch).toMatch(/streams\.xray\?\.ageMs/);
    expect(branch).toMatch(/streams\.xray\?\.stale/);
  });

  it('types the four freshness fields on the payload, so they cannot silently vanish', () => {
    expect(serverSrc).toMatch(/kpAgeMs:\s*number \| null/);
    expect(serverSrc).toMatch(/kpStale:\s*boolean/);
    expect(serverSrc).toMatch(/xrayAgeMs:\s*number \| null/);
    expect(serverSrc).toMatch(/xrayStale:\s*boolean/);
  });

  it('reports the direct-NOAA leg as fresh, because it genuinely just fetched', () => {
    // The opposite failure: stamping the direct leg stale/unknown would make a
    // truly-live reading indistinguishable from a cached one — the same class of
    // lie, pointed the other way.
    const branch = directFetchBranch();
    expect(branch).toMatch(/kpStale:\s*false/);
    expect(branch).toMatch(/xrayStale:\s*false/);
  });
});
