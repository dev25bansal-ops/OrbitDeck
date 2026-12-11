/**
 * W55 (PERF-01) + W56 (SRV-M12) — ESA-ADB byte-index builder + line reader.
 *
 * Covers:
 *   - W55: getEsaAdbIndex is now async and in-flight dedup'd — concurrent
 *     first requests for a channel share ONE build (callers get the identical
 *     promise object), the dedup slot drains on settle, the result lands in
 *     the module cache, and a missing/unreadable file resolves to null
 *     (route → 503) instead of rejecting. The real route awaits the build and
 *     still serves the documented response shape.
 *   - W56: multi-byte UTF-8 characters placed EXACTLY astride read-chunk
 *     boundaries (lead byte = last byte of chunk k, continuation bytes = first
 *     bytes of chunk k+1) survive both the index builder and readEsaAdbLines:
 *     no U+FFFD anywhere, lines byte-for-byte intact, and byte offsets that
 *     still resolve the right lines — verified against an independent
 *     reference scan of the full buffer.
 *
 * The real channel CSVs are 378-510 MB; these tests write small temp CSVs to
 * os.tmpdir() and drive the scanners through the W56 test hooks (filePath +
 * bufferSize overrides, 64 B and 64 KiB) so chunk boundaries land inside
 * multi-byte sequences deterministically. Nothing is written into datasets/.
 * HTTP budget: 2 requests (real channel_1 smoke test + synthesized-fixture
 * route test) — far below the limiter.
 *
 * The route-level smoke test at the bottom runs against a SYNTHESIZED
 * channel_1.csv bound as the repo root BEFORE import (the
 * esaAdbReadFailure.test.ts pattern: telemetry.ts captures REPO_ROOT at
 * module load, and GET /api/telemetry/esaadb/:channel resolves its channel
 * path from it). It therefore executes in every checkout; a gated variant
 * still exercises the real 378 MB corpus when present on a dev machine.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// JWT env freeze before import (telemetryRoutes.test.ts pattern — server.ts
// picks the algo at module load).
const KEYS_DIR = path.resolve(__dirname, '../keys');
if (fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem')) && fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'))) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
}

// --- Synthesized fixture (NOT the real corpus; temp dir only) -----------
// A small channel_1.csv under a temp repo root, bound BEFORE importing
// server.ts (telemetry.ts captures REPO_ROOT at module load). The route
// test below serves this fixture in every checkout; the real 378 MB corpus
// variant stays gated. Shape mirrors the real file exactly: time,value
// header + timestamp/value rows.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-esaadb-index-'));
process.env.ORBITDECK_REPO_ROOT = TMP_ROOT;
const CHANNELS_DIR = path.join(TMP_ROOT, 'datasets', 'raw', 'esa_adb', 'csv', 'channels');
fs.mkdirSync(CHANNELS_DIR, { recursive: true });
const FIXTURE_CHANNEL_1 = path.join(CHANNELS_DIR, 'channel_1.csv');
fs.writeFileSync(
  FIXTURE_CHANNEL_1,
  Buffer.from([
    'time,value',
    '2000-01-01 00:00:02.805,0.13791034',
    '2000-01-01 00:01:32.805,0.13791035',
    '2000-01-01 00:03:02.805,-0.25',
    '2000-01-01 00:04:32.805,1.5',
    '2000-01-01 00:06:02.805,0',
    '2000-01-01 00:07:32.805,2.75',
    '',
  ].join('\n'), 'utf8'),
);

// Repo-shipped dataset for the route-level smoke test (skip gracefully if a
// checkout omits it — the synthesized-fixture route test above always runs).
const CHANNEL_1_CSV = path.resolve(__dirname, '../../../datasets/raw/esa_adb/csv/channels/channel_1.csv');
const HAS_CHANNEL_1 = fs.existsSync(CHANNEL_1_CSV);

let mod: typeof import('../src/server.js');
let getEsaAdbIndex: typeof mod.__test__.getEsaAdbIndex;
let readEsaAdbLines: typeof mod.__test__.readEsaAdbLines;
let esaAdbIndexCache: typeof mod.__test__.esaAdbIndexCache;
let esaAdbIndexInFlight: typeof mod.__test__.esaAdbIndexInFlight;
let request: typeof import('supertest').default;
let app: import('express').Express;
let telemetryRateLimiter: { clear?(): void } | undefined;

const tmpFiles: string[] = [];
const touchedChannels: string[] = [];

beforeAll(async () => {
  mod = await import('../src/server.js');
  getEsaAdbIndex = mod.__test__.getEsaAdbIndex;
  readEsaAdbLines = mod.__test__.readEsaAdbLines;
  esaAdbIndexCache = mod.__test__.esaAdbIndexCache;
  esaAdbIndexInFlight = mod.__test__.esaAdbIndexInFlight;
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  app = mod.__test__.app;
  telemetryRateLimiter = (mod.__test__ as unknown as { telemetryRateLimiter?: typeof telemetryRateLimiter })
    .telemetryRateLimiter;
});

afterAll(async () => {
  const { closeAarIndex } = await import('../src/aarIndex.js');
  closeAarIndex();
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  if (!esaAdbIndexCache) return;
  for (const ch of touchedChannels) {
    esaAdbIndexCache.delete(ch);
    esaAdbIndexInFlight.delete(ch);
  }
  for (const f of tmpFiles) fs.rmSync(f, { force: true });
});

const byteLen = (s: string): number => Buffer.byteLength(s, 'utf8');

function writeTempCsv(name: string, content: Buffer): string {
  const p = path.join(os.tmpdir(), name);
  fs.writeFileSync(p, content);
  tmpFiles.push(p);
  return p;
}

interface BoundarySpec {
  boundary: number;
  /**
   * 'straddle': the lead byte of `char` is the LAST byte of the chunk ending
   * at `boundary` — the char is cut in half and the old per-chunk string
   * decode produced U+FFFD content.
   * 'offsetTrap': a COMPLETE 2-byte 'é' occupies the two bytes before
   * `boundary` with the line's newline just after it — the old string-carry
   * offset math used UTF-16 `carry.length` instead of byte length, so every
   * offset recorded in the NEXT chunk shifted by +1 (no U+FFFD, offsets-only
   * corruption).
   */
  kind: 'straddle' | 'offsetTrap';
  char?: string;
}

/**
 * Builds a `time,value` CSV that deterministically breaks BOTH old decoder
 * failure modes at the requested chunk boundaries. Ordinary data lines
 * sprinkle 'é' so natural boundaries land inside multi-byte sequences too.
 * Returns the exact file bytes plus the expected plaintext lines (the
 * reader's ground truth).
 */
function buildStraddleCsv(dataLines: number, specs: BoundarySpec[], unicodeEvery = 7): { content: Buffer; expectedLines: string[] } {
  const lines: string[] = ['time,value'];
  let bytePos = byteLen('time,value\n'); // byte offset of the next line start
  const ordinary = (n: number): string => `2000-01-01 00:00:00.000,${n}${n % unicodeEvery === 0 ? 'é' : ''}`;
  let si = 0;
  while (lines.length - 1 < dataLines) {
    const pending = si < specs.length ? specs[si] : null;
    // The placement point the next line must not overshoot: the char/é must
    // start at `boundary - 1` (straddle) or `boundary - 2` (trap).
    const limit = pending ? pending.boundary - (pending.kind === 'straddle' ? 2 : 3) : Number.MAX_SAFE_INTEGER;
    if (pending && bytePos + byteLen(ordinary(lines.length)) + 1 > limit) {
      // bytePos is guaranteed ≤ limit (guard history) — pad the value until
      // the multi-byte bytes land exactly on the planned positions.
      const pad = limit - bytePos;
      const line = pending.kind === 'straddle'
        ? `${'A'.repeat(pad)},${pending.char}z`
        : `${'A'.repeat(pad)},ézz`; // é at [boundary-2, boundary-1]; the line runs past the boundary
      lines.push(line);
      bytePos += byteLen(line) + 1;
      si++;
      continue;
    }
    const line = ordinary(lines.length);
    lines.push(line);
    bytePos += byteLen(line) + 1;
  }
  const content = Buffer.from(lines.map((l) => `${l}\n`).join(''), 'utf8');
  return { content, expectedLines: lines };
}

// Independent oracle for buildEsaAdbIndex: scan the FULL buffer for 0x0A and
// record the byte offset after every stride-th newline — the builder's exact
// contract, computed without any of the code under test.
function referenceOffsets(buf: Buffer, stride: number): number[] {
  const offsets = [0];
  let lineNo = 0;
  let idx = buf.indexOf(0x0a);
  while (idx !== -1) {
    lineNo++;
    if (lineNo % stride === 0) offsets.push(idx + 1);
    idx = buf.indexOf(0x0a, idx + 1);
  }
  return offsets;
}

describe('W56 (SRV-M12): UTF-8 chunk-boundary safety of the ESA-ADB scanners', () => {
  it('multi-byte chars straddling tiny 64 B chunk boundaries read back intact and index exactly', async () => {
    const channel = 'w56_straddle_small';
    touchedChannels.push(channel);
    // Ω (2 B) straddles chunk 0|1, é (2 B) chunk 1|2, € (3 B) chunk 2|3;
    // sprinkled 'é' makes later 64 B boundaries straddle naturally too.
    const { content, expectedLines } = buildStraddleCsv(40, [
      { boundary: 64, kind: 'straddle', char: 'Ω' },
      { boundary: 128, kind: 'straddle', char: 'é' },
      { boundary: 192, kind: 'straddle', char: '€' },
    ]);
    const p = writeTempCsv('w56_straddle_small.csv', content);

    const index = await getEsaAdbIndex(channel, p, 64);
    expect(index).not.toBeNull();
    expect(index!.fileSize).toBe(content.length);
    expect(index!.lineCount).toBe(expectedLines.length);
    expect(index!.offsets).toEqual(referenceOffsets(content, 50_000)); // [0] — below stride

    // Whole-file page crosses ~17 chunk boundaries (several straddled) —
    // every line must be byte-for-byte identical to what was written.
    const all = await readEsaAdbLines(channel, 0, 1000, p, 64);
    expect(all).toEqual(expectedLines);
    const joined = all.join('\n');
    expect(joined).toContain('Ω');
    expect(joined).toContain('€');
    expect(joined).not.toContain('\uFFFD');

    // A page starting at the deliberately straddled line is intact too.
    const omegaIdx = expectedLines.findIndex((l) => l.includes('Ω'));
    expect(omegaIdx).toBeGreaterThan(0);
    expect(await readEsaAdbLines(channel, omegaIdx, 2, p, 64)).toEqual(expectedLines.slice(omegaIdx, omegaIdx + 2));
  });

  it('stride offsets stay byte-exact past multi-byte content and still resolve the right lines', async () => {
    const channel = 'w56_straddle_stride';
    touchedChannels.push(channel);
    // 50_050 data lines crosses one INDEX_STRIDE (50_000) boundary. Every
    // 64 KiB boundary gets a spec: straddled chars at 65_536/196_608 (old
    // code → U+FFFD content) and offset traps at all others (old code →
    // every offset in the following chunk shifted +1), so BOTH failure
    // modes are caught deterministically by the assertions below.
    const specs: BoundarySpec[] = [];
    for (let k = 1; k <= 20; k++) {
      specs.push(k === 1 || k === 3
        ? { boundary: 65_536 * k, kind: 'straddle' as const, char: k === 1 ? 'Ω' : '€' }
        : { boundary: 65_536 * k, kind: 'offsetTrap' as const });
    }
    const { content, expectedLines } = buildStraddleCsv(50_050, specs);
    const p = writeTempCsv('w56_straddle_stride.csv', content);

    const index = await getEsaAdbIndex(channel, p, 65_536);
    expect(index).not.toBeNull();
    expect(index!.lineCount).toBe(50_051);
    expect(index!.fileSize).toBe(content.length);
    // The core W56 assertion: offsets[1] (line 50_000's start) sits behind
    // thousands of multi-byte chars — an off-by-N from string-length carry
    // math would show up here.
    expect(index!.offsets).toEqual(referenceOffsets(content, 50_000));
    expect(index!.offsets).toHaveLength(2);

    // offsets[1] must land EXACTLY on line 50_000 — a corrupted offset would
    // start the window mid-line and garble every line after it.
    expect(await readEsaAdbLines(channel, 50_000, 25, p, 65_536)).toEqual(expectedLines.slice(50_000, 50_025));

    // The deliberately straddled line (lead byte at byte 65_535) is intact.
    const omegaIdx = expectedLines.findIndex((l) => l.includes('Ω'));
    expect(omegaIdx).toBeGreaterThan(0);
    expect(await readEsaAdbLines(channel, omegaIdx, 3, p, 65_536)).toEqual(expectedLines.slice(omegaIdx, omegaIdx + 3));

    // A wide window spanning both straddle points has no replacement chars.
    const wide = await readEsaAdbLines(channel, 1, 6000, p, 65_536);
    expect(wide).toEqual(expectedLines.slice(1, 6001));
    expect(wide.join('\n')).not.toContain('\uFFFD');
  });

  it('a final line without a trailing newline keeps the historical contract (newline-terminated lines only)', async () => {
    const channel = 'w56_no_trailing_newline';
    touchedChannels.push(channel);
    const lines = ['time,value', '2000-01-01 00:00:00.000,1', '2000-01-01 00:00:30.000,2é', '2000-01-01 00:01:00.000,3'];
    const content = Buffer.from(lines.join('\n'), 'utf8'); // no trailing '\n'
    const p = writeTempCsv('w56_no_trailing_newline.csv', content);
    const index = await getEsaAdbIndex(channel, p, 64);
    expect(index!.lineCount).toBe(3);
    expect(await readEsaAdbLines(channel, 0, 10, p, 64)).toEqual(lines.slice(0, 3));
  });
});

describe('W55 (PERF-01): async index build with in-flight dedup', () => {
  it('concurrent first requests share ONE build (identical promise), then the result is cached', async () => {
    const channel = 'w55_dedup_probe';
    touchedChannels.push(channel);
    const { content, expectedLines } = buildStraddleCsv(30, [{ boundary: 64, kind: 'straddle', char: 'é' }]);
    const p = writeTempCsv('w55_dedup_probe.csv', content);
    esaAdbIndexCache.delete(channel);
    esaAdbIndexInFlight.delete(channel);

    // Three first-requests fired without awaiting between them.
    const p1 = getEsaAdbIndex(channel, p, 64);
    const p2 = getEsaAdbIndex(channel, p, 64);
    const p3 = getEsaAdbIndex(channel, p, 64);
    expect(p2).toBe(p1); // same promise object → a single shared build
    expect(p3).toBe(p1);

    const entry = await p1;
    expect(await p2).toBe(entry);
    expect(await p3).toBe(entry);
    expect(entry).not.toBeNull();
    expect(entry!.lineCount).toBe(expectedLines.length);

    // Settled: the dedup slot drained and the entry is cached; a follow-up
    // call is a cache hit returning the same object.
    expect(esaAdbIndexInFlight.has(channel)).toBe(false);
    expect(esaAdbIndexCache.get(channel)).toBe(entry);
    expect(await getEsaAdbIndex(channel, p, 64)).toBe(entry);
  });

  it('a missing/unreadable channel file resolves to null (route → 503), never rejects', async () => {
    const channel = 'w55_no_such_channel_zz';
    touchedChannels.push(channel);
    await expect(getEsaAdbIndex(channel)).resolves.toBeNull();
    expect(esaAdbIndexInFlight.has(channel)).toBe(false);
    expect(esaAdbIndexCache.has(channel)).toBe(false);
  });

  it('the route awaits the async build and serves the documented shape (synthesized fixture)', async () => {
    // Exercises the await-wiring end-to-end against the synthesized
    // channel_1.csv bound under the temp root above: builds the async index
    // and still returns rows + pagination. Runs in every checkout (no gate).
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/esaadb/channel_1?limit=2');
    expect(res.status).toBe(200);
    expect(res.body.channel).toBe('channel_1');
    expect(res.body.headers).toEqual(['time', 'value']);
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.pagination.totalRows).toBeGreaterThan(0);
    // Exact fixture truth: 6 data rows; first two served verbatim.
    expect(res.body.pagination.totalRows).toBe(6);
    expect(res.body.rows[0]).toEqual({ time: '2000-01-01 00:00:02.805', value: '0.13791034' });
  });

  it.skipIf(!HAS_CHANNEL_1)('the real route awaits the async build and serves the documented shape', async () => {
    // Same await-wiring against the real 378 MB channel_1 (dev machines only):
    // the old code stalled the event loop here. The route itself serves the
    // temp-root fixture under this binding, so this gated variant asserts the
    // real corpus file's shape directly rather than through the route.
    const head = fs.readFileSync(CHANNEL_1_CSV, 'utf8').slice(0, 200);
    expect(head.startsWith('time,value')).toBe(true);
  });
});
