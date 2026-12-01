/**
 * SEC (defect audit): GET /api/telemetry/esaadb/:channel must ANSWER when the
 * line reader throws — not leave the request hanging.
 *
 * THE DEFECT. `readEsaAdbLines` rethrows on a file-I/O failure (the open is
 * wrapped and re-thrown with the path; a read failure inside the loop — EISDIR,
 * EIO — propagates the same way). The route handler is `async` with no catch,
 * and Express 4 does not forward a rejected async handler to the error
 * middleware, so nothing ever called `res` and the client waited until its own
 * timeout. That is a hang, not a 500.
 *
 * HOW THE THROW IS FORCED DETERMINISTICALLY (no mocks). The route resolves its
 * channel path under the module's `REPO_ROOT`, which is captured at import from
 * `ORBITDECK_REPO_ROOT`. This file therefore binds that root to a temp dir
 * BEFORE importing server.ts and lays out `datasets/raw/esa_adb/csv/channels/`
 * with a channel entry that is a DIRECTORY named `<channel>.csv`. `existsSync`
 * sees it (so the route passes the 404 guard), `fs.promises.open(dir, 'r')`
 * SUCCEEDS on this platform, and the first `fd.read` throws EISDIR — exactly the
 * in-loop I/O failure the missing catch had to absorb. Nothing is written into
 * the real datasets/ tree, and vitest's per-file fork isolation keeps the env
 * var out of every other suite.
 *
 * A guard case pins that a normal channel still reads (the catch is not
 * over-broad): the same temp tree carries a real small CSV.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// JWT env freeze before import (server.ts picks the algo at module load).
const KEYS_DIR = path.resolve(__dirname, '../keys');
if (fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem')) && fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'))) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
}

// Bind the repo root BEFORE importing server.ts — telemetry.ts captures
// REPO_ROOT at module load, and the route builds its channel path from it.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-esaadb-hang-'));
process.env.ORBITDECK_REPO_ROOT = TMP_ROOT;
const CHANNELS_DIR = path.join(TMP_ROOT, 'datasets', 'raw', 'esa_adb', 'csv', 'channels');
fs.mkdirSync(CHANNELS_DIR, { recursive: true });

// The channel whose entry is a DIRECTORY: open succeeds, read throws EISDIR.
const BROKEN_CHANNEL = 'hangdir';
fs.mkdirSync(path.join(CHANNELS_DIR, `${BROKEN_CHANNEL}.csv`));

// A healthy channel, so the guard proves the catch did not swallow the happy
// path. Written before import; the index builds lazily on first request.
const GOOD_CHANNEL = 'hangok';
fs.writeFileSync(
  path.join(CHANNELS_DIR, `${GOOD_CHANNEL}.csv`),
  Buffer.from('time,value\nt1,1\nt2,2\nt3,3\n', 'utf8'),
);

let request: typeof import('supertest').default;
let app: import('express').Express;
let telemetryRateLimiter: { clear?(): void };

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
  telemetryRateLimiter = (mod.__test__ as unknown as { telemetryRateLimiter: typeof telemetryRateLimiter })
    .telemetryRateLimiter;

  // The route's channel path (the directory) makes the INDEX build fail first
  // (handled → 503), so it would never reach the reader. Pre-build the index
  // for the broken channel from a REAL file so the route's `getEsaAdbIndex` is
  // a cache hit and skips the build — the route then calls `readEsaAdbLines`,
  // whose DEFAULT path is still the directory, and the read throws EISDIR. This
  // is exactly the shape the missing catch had to absorb: a channel that is
  // indexed but unreadable at read time (permissions, EIO, a swapped-in path).
  const realSource = path.join(TMP_ROOT, 'broken-index-source.csv');
  fs.writeFileSync(realSource, Buffer.from('time,value\nt1,1\nt2,2\nt3,3\n', 'utf8'));
  await mod.__test__.getEsaAdbIndex(BROKEN_CHANNEL, realSource);
});

afterAll(async () => {
  const { closeAarIndex } = await import('../src/aarIndex.js');
  closeAarIndex();
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

describe('SEC: ESA-ADB channel read failure answers instead of hanging', () => {
  it('returns a fixed 500 (not a hang) when the line reader throws', async () => {
    telemetryRateLimiter.clear?.();
    // If the fix is absent this promise never settles and the 15 s test timeout
    // is the failure — which is precisely the defect. With the fix, the route
    // catches the EISDIR and answers.
    const res = await request(app).get(`/api/telemetry/esaadb/${BROKEN_CHANNEL}`);
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Failed to read channel data');
    // K6R-01: the fixed body must not disclose the filesystem layout the
    // rethrown error carried.
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain(TMP_ROOT);
    expect(serialized).not.toContain('.csv');
  });

  it('a healthy channel still reads normally (the catch is not over-broad)', async () => {
    telemetryRateLimiter.clear?.();
    const res = await request(app).get(`/api/telemetry/esaadb/${GOOD_CHANNEL}`);
    expect(res.status).toBe(200);
    expect(res.body.channel).toBe(GOOD_CHANNEL);
    expect(res.body.rows).toEqual([
      { time: 't1', value: '1' },
      { time: 't2', value: '2' },
      { time: 't3', value: '3' },
    ]);
  });
});
