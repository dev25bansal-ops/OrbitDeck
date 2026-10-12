/**
 * SRV-H6 (ESA-ADB beyond-EOF, multi-bucket): readEsaAdbLines must return an
 * empty array when startLine >= index.lineCount.
 *
 * DEFECT: in readEsaAdbLines (telemetry.ts:595-616) `startByte` is clamped to
 * the last recorded stride offset (`index.offsets[min(bucket, len-1)]`), but
 * `lineNo` is initialised to the UNCLAMPED `bucket * STRIDE`. For a file with
 * more than one stride bucket, a `startLine` beyond EOF whose bucket exceeds
 * the number of recorded offsets therefore:
 *   - begins reading at a REAL in-file byte position (the last offset), and
 *   - labels those tail rows with lineNo values >= startLine,
 * so the `lineNo >= startLine` filter lets them through — the route returns
 * up to `limit` rows of the file's tail instead of the empty page that
 * `pagination.totalRows` (lineCount - 1) promises. This is the same class of
 * lie the opssat slice route already fixed (SRV-M11) and that the green
 * beyond-EOF opssat test pins.
 *
 * Reachable via HTTP: GET /api/telemetry/esaadb/:channel?offset=N has no
 * upper bound on N; dataStart = N + 1. A 150k-line channel file is well within
 * the real dataset (channel_1 is 10.5M lines), so N = 200000 on it is a
 * legitimate beyond-EOF request that returns stale tail rows.
 *
 * Deterministic: small temp CSVs, index built via the real getEsaAdbIndex,
 * reader driven through the real readEsaAdbLines. No network.
 */

import { describe, it, beforeAll, beforeEach, afterEach, expect } from 'vitest';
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

let mod: typeof import('../src/server.js');
let getEsaAdbIndex: typeof mod.__test__.getEsaAdbIndex;
let readEsaAdbLines: typeof mod.__test__.readEsaAdbLines;
let esaAdbIndexCache: typeof mod.__test__.esaAdbIndexCache;
let esaAdbIndexInFlight: typeof mod.__test__.esaAdbIndexInFlight;

const STRIDE = 50_000; // ESA_ADB_INDEX_STRIDE, re-stated for the assertion math

describe('SRV-H6: ESA-ADB beyond-EOF (multi-bucket) must return empty', () => {
  let tmpDir: string;
  let lineCount: number;

  beforeAll(async () => {
    mod = await import('../src/server.js');
    getEsaAdbIndex = mod.__test__.getEsaAdbIndex;
    readEsaAdbLines = mod.__test__.readEsaAdbLines;
    esaAdbIndexCache = mod.__test__.esaAdbIndexCache;
    esaAdbIndexInFlight = mod.__test__.esaAdbIndexInFlight;
  });

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srvh6-beyond-'));
    // 150_500 lines = 3 full stride buckets (0, 50_000, 100_000) plus a
    // partial fourth (line 150_000 .. 150_499). Offsets recorded at
    // 0 / 50_000 / 100_000 / 150_000 -> 4 offsets, last one at a REAL line.
    lineCount = 150_500;
  });

  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function makeFile(name: string, ch: string): Promise<string> {
    const p = path.join(tmpDir, `${name}.csv`);
    const rows: string[] = [];
    rows.push('time,value');
    for (let i = 1; i < lineCount; i++) rows.push(`t${i},1`);
    fs.writeFileSync(p, Buffer.from(rows.join('\n') + '\n', 'utf8'));
    await getEsaAdbIndex(ch, p);
    return p;
  }

  it('in-range read at the last partial bucket still works (guard is not over-broad)', async () => {
    const ch = 'srvh6_inrange';
    const p = await makeFile('srvh6_inrange', ch);
    // startLine 150_000 is a valid line; expect its row, not empty.
    const rows = await readEsaAdbLines(ch, 150_000, 3, p);
    expect(rows).toEqual(['t150000,1', 't150001,1', 't150002,1']);
  });

  it('startLine beyond EOF in a clamped bucket returns [] (not the tail)', async () => {
    const ch = 'srvh6_beyond';
    const p = await makeFile('srvh6_beyond', ch);
    const index = esaAdbIndexCache.get(ch)!;
    expect(index.lineCount).toBe(lineCount);
    expect(index.offsets).toHaveLength(4); // 0 / 50k / 100k / 150k

    // startLine 200_000 -> bucket 4 (>= offsets.length 4). Without the fix,
    // startByte clamps to offsets[3] (line 150_000) while lineNo starts at
    // 200_000, so rows t150000.. are mislabeled 200000.. and returned.
    const beyond = await readEsaAdbLines(ch, 200_000, 100, p);
    expect(beyond).toEqual([]);
  });

  it('startLine == lineCount returns []', async () => {
    const ch = 'srvh6_eof_exact';
    const p = await makeFile('srvh6_eof_exact', ch);
    const rows = await readEsaAdbLines(ch, lineCount, 100, p);
    expect(rows).toEqual([]);
  });
});
