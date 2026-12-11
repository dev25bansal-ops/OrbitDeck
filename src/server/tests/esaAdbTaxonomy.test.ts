/**
 * ESA-ADB anomaly-taxonomy aggregation (`GET /api/telemetry/esaadb-taxonomy`).
 *
 * WHY THIS EXISTS. The web coverage panel states "78% of ESA's anomalies are
 * multivariate subsequences" and puts that number in front of a buyer as the
 * measured shape of the modelling gap. The percentage is only trustworthy if
 * the aggregation that produces it is right, and the aggregation has three
 * easy ways to be wrong:
 *
 *   1. COUNTING BLANK CELLS AS A CATEGORY. Four `Communication Gap` rows carry
 *      no Dimensionality or Length. If `''` were counted, every bucket total
 *      would be 200 and the "fully tagged" denominator would be wrong.
 *   2. DIVIDING BY THE WRONG DENOMINATOR. The percentage is over the 196
 *      fully-tagged types, not the 200 raw rows. Using 200 would understate
 *      the gap (153/200 = 77% vs the true 153/196 = 78%) and, more
 *      importantly, would silently mix "untyped" into "typed".
 *   3. MISCLASSIFYING A POINT EVENT. A `Point` row is a different shape from a
 *      subsequence; it must not be folded into either subsequence bucket.
 *
 * WHAT THIS PINS. The route's response is checked against an INDEPENDENT
 * recomputation done here, directly from the CSV, with a different parsing
 * strategy (naive split, no csv-parse). Agreement between two implementations
 * is real evidence; asserting the same hardcoded numbers the server holds
 * would only prove the constant was copied twice.
 *
 * WHAT IT DOES NOT PROVE. It does not check the UI renders these numbers — the
 * web suite does that in RealDataStreamingModal.test.tsx.
 *
 * WHY A SYNTHESIZED FIXTURE. This suite used to gate on the real corpus file
 * (`datasets/.../anomaly_types.csv`), which is gitignored and absent from CI —
 * so these tests never ran there, and the defects above stayed invisible. They
 * now run against a 10-row synthesized CSV (below) bound as the repo root
 * before import, in every checkout. A fifth, still-gated test recomputes from
 * the REAL corpus file when one is present on disk.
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

// --- Synthesized fixture (NOT the real corpus; temp dir only) -------------
// 10 rows reproducing the three defect classes above at miniature scale:
//   - 2 blank-Dimensionality/Length/Locality `Communication Gap` rows
//     (sample of the real corpus's 4 of 200);
//   - 2 `Point` rows (Univariate + Multivariate, so a fold into either
//     subsequence bucket is detectable);
//   - both dimensionalities across Subsequence rows (3 Multivariate +
//     3 Univariate).
// Derived expectations (never hardcoded to server output):
//   totalTypes=10, fullyTagged=8 (10-2 blanks)
//   byCategory: {Anomaly:4, 'Rare Event':4, 'Communication Gap':2}
//   byDimensionality: {Multivariate:5, Univariate:3}  (sums to 8, no '')
//   byLength: {Subsequence:6, Point:2}               (sums to 8, no '')
//   byLocality: {Global:4, Local:4}                   (sums to 8, no '')
//   shape: {multivariateSubsequence:3, univariateSubsequence:3, point:2}
const FIXTURE_CSV = [
  'ID,Class,Subclass,Category,Dimensionality,Locality,Length',
  'fix_1,class_6,subclass_1,Rare Event,Multivariate,Global,Subsequence',
  'fix_2,class_7,subclass_1,Anomaly,Multivariate,Local,Subsequence',
  'fix_3,class_7,subclass_2,Anomaly,Multivariate,Global,Subsequence',
  'fix_4,class_7,subclass_1,Anomaly,Univariate,Local,Subsequence',
  'fix_5,class_8,subclass_1,Rare Event,Univariate,Global,Subsequence',
  'fix_6,class_8,subclass_2,Rare Event,Univariate,Local,Subsequence',
  'fix_7,class_6,subclass_2,Rare Event,Univariate,Local,Point',
  'fix_8,class_7,subclass_3,Anomaly,Multivariate,Global,Point',
  'fix_9,class_5,unknown,Communication Gap,,,',
  'fix_10,class_5,unknown,Communication Gap,,,',
  '',
].join('\r\n');

// Bind the repo root BEFORE importing server.ts (telemetry.ts captures
// REPO_ROOT at module load; DATASETS_DIR derives from it). Same pattern as
// esaAdbReadFailure.test.ts:43-48. Vitest per-file isolation keeps this env
// var out of every other suite.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-esaadb-taxonomy-'));
process.env.ORBITDECK_REPO_ROOT = TMP_ROOT;
const TAXONOMY_DIR = path.join(TMP_ROOT, 'datasets', 'raw', 'esa_adb', 'ESA-Mission1');
fs.mkdirSync(TAXONOMY_DIR, { recursive: true });
const TAXONOMY_CSV = path.join(TAXONOMY_DIR, 'anomaly_types.csv');
fs.writeFileSync(TAXONOMY_CSV, FIXTURE_CSV, 'utf8');

// Real corpus (gitignored; present only on dev machines). Only the
// recomputation-against-the-real-file test is gated on it.
const REAL_TAXONOMY_CSV = path.resolve(__dirname, '../../../datasets/raw/esa_adb/ESA-Mission1/anomaly_types.csv');
const HAS_REAL_TAXONOMY = fs.existsSync(REAL_TAXONOMY_CSV);

interface TaxonomyBody {
  totalTypes: number;
  fullyTagged: number;
  byCategory: Record<string, number>;
  byDimensionality: Record<string, number>;
  byLocality: Record<string, number>;
  byLength: Record<string, number>;
  shape: { multivariateSubsequence: number; univariateSubsequence: number; point: number };
}

/** Independent recomputation: naive line split, no csv-parse, no shared helper. */
function recomputeFromCsv(csvPath: string): TaxonomyBody {
  const lines = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/);
  const header = lines[0].split(',').map((s) => s.trim());
  const col = (name: string): number => header.indexOf(name);
  const rows = lines.slice(1).map((l) => l.split(',').map((s) => s.trim()));

  const tally = (key: string): Record<string, number> => {
    const i = col(key);
    const out: Record<string, number> = {};
    for (const r of rows) {
      const v = r[i] ?? '';
      if (v === '') continue;
      out[v] = (out[v] ?? 0) + 1;
    }
    return out;
  };

  const iDim = col('Dimensionality');
  const iLen = col('Length');
  const fullyTagged = rows.filter((r) => (r[iDim] ?? '') !== '' && (r[iLen] ?? '') !== '').length;

  const multivariateSubsequence = rows.filter(
    (r) => r[iDim] === 'Multivariate' && r[iLen] === 'Subsequence',
  ).length;
  const univariateSubsequence = rows.filter(
    (r) => r[iDim] === 'Univariate' && r[iLen] === 'Subsequence',
  ).length;
  const point = rows.filter((r) => r[iLen] === 'Point').length;

  return {
    totalTypes: rows.length,
    fullyTagged,
    byCategory: tally('Category'),
    byDimensionality: tally('Dimensionality'),
    byLocality: tally('Locality'),
    byLength: tally('Length'),
    shape: { multivariateSubsequence, univariateSubsequence, point },
  };
}

let request: typeof import('supertest').default;
let app: import('express').Express;
let telemetryRateLimiter: { clear?(): void } | undefined;

beforeAll(async () => {
  const mod = await import('../src/server.js');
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
});

describe('ESA-ADB taxonomy aggregation (synthesized fixture)', () => {
  it('matches an independent recomputation of the CSV, field for field', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/esaadb-taxonomy').expect(200);
    const body = res.body as TaxonomyBody;
    const expected = recomputeFromCsv(TAXONOMY_CSV);
    // The response also carries provenance (source/license/doi); compare the
    // computed fields exactly rather than requiring the recomputation to
    // reproduce immutable metadata it has no business deriving.
    expect(body).toMatchObject(expected);
  });

  it('counts only the four axes that are present, never the blank Communication Gap cells', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/esaadb-taxonomy').expect(200);
    const body = res.body as TaxonomyBody;

    // The fixture's two Communication Gap rows have no dimensionality/length,
    // so those tallies must sum to fullyTagged — if `''` had been counted they
    // would sum to totalTypes instead. This is the assertion that goes RED if
    // countBy ever stops skipping blanks.
    const dimSum = Object.values(body.byDimensionality).reduce((a, b) => a + b, 0);
    const lenSum = Object.values(body.byLength).reduce((a, b) => a + b, 0);
    expect(dimSum).toBe(body.fullyTagged);
    expect(lenSum).toBe(body.fullyTagged);
    expect(body.fullyTagged).toBeLessThan(body.totalTypes);
    // An empty-string key must not appear at all. `not.toHaveProperty('')`
    // chokes on the empty path, so test membership directly.
    expect('' in body.byDimensionality).toBe(false);
    // Category covers every row, blanks included: a Communication Gap still has
    // a category even though it has no shape.
    const catSum = Object.values(body.byCategory).reduce((a, b) => a + b, 0);
    expect(catSum).toBe(body.totalTypes);
  });

  it('keeps point events out of both subsequence buckets', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/esaadb-taxonomy').expect(200);
    const body = res.body as TaxonomyBody;
    const { multivariateSubsequence, univariateSubsequence, point } = body.shape;
    // Every fully-tagged row lands in exactly one bucket, and the point count
    // is the same number the raw Length tally reports. If a Point row were
    // folded into a subsequence bucket, the left side would exceed fullyTagged.
    expect(multivariateSubsequence + univariateSubsequence + point).toBe(body.fullyTagged);
    expect(body.byLength.Point).toBe(point);
    expect(body.byLength.Subsequence).toBe(multivariateSubsequence + univariateSubsequence);
  });

  it('states its licence and DOI, because the data is ESA\'s and attribution is a licence term', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/esaadb-taxonomy').expect(200);
    expect(res.body.license).toBe('CC-BY-3.0 IGO');
    expect(res.body.doi).toBe('10.5281/zenodo.12528696');
  });
});

// The 4 tests above cover the aggregation against a synthesized fixture in
// every checkout (including CI). This one additionally recomputes from the
// REAL corpus file when present — it stays gated because the real file is
// gitignored and absent from CI checkouts. It asserts the real file's shape
// (200 rows / 196 fully-tagged / 153 multivariate-subsequence / 12 point)
// only against the independent recomputation, never against the server off
// its synthetic fixture.
describe.skipIf(!HAS_REAL_TAXONOMY)('ESA-ADB taxonomy aggregation (real corpus)', () => {
  it('matches an independent recomputation of the real anomaly_types.csv', () => {
    const expected = recomputeFromCsv(REAL_TAXONOMY_CSV);
    expect(expected.totalTypes).toBe(200);
    expect(expected.fullyTagged).toBe(196);
    expect(expected.shape).toEqual({
      multivariateSubsequence: 153,
      univariateSubsequence: 31,
      point: 12,
    });
    expect(expected.byCategory['Communication Gap']).toBe(4);
    expect('' in expected.byDimensionality).toBe(false);
    expect('' in expected.byLength).toBe(false);
  });
});
