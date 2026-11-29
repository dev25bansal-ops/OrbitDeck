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
 * web suite does that in RealDataStreamingModal.test.tsx. If the dataset is
 * absent this skips rather than failing: a checkout without the 24 GB corpus
 * still has to pass its gate.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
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

const TAXONOMY_CSV = path.resolve(__dirname, '../../../datasets/raw/esa_adb/ESA-Mission1/anomaly_types.csv');
const HAS_TAXONOMY = fs.existsSync(TAXONOMY_CSV);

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
function recomputeFromCsv(): TaxonomyBody {
  const lines = fs.readFileSync(TAXONOMY_CSV, 'utf8').trim().split(/\r?\n/);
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

beforeAll(async () => {
  const mod = await import('../src/server.js');
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  app = mod.__test__.app;
});

describe.skipIf(!HAS_TAXONOMY)('ESA-ADB taxonomy aggregation', () => {
  it('matches an independent recomputation of the CSV, field for field', async () => {
    const res = await request(app).get('/api/telemetry/esaadb-taxonomy').expect(200);
    const body = res.body as TaxonomyBody;
    const expected = recomputeFromCsv();
    // The response also carries provenance (source/license/doi); compare the
    // computed fields exactly rather than requiring the recomputation to
    // reproduce immutable metadata it has no business deriving.
    expect(body).toMatchObject(expected);
  });

  it('counts only the four axes that are present, never the blank Communication Gap cells', async () => {
    const res = await request(app).get('/api/telemetry/esaadb-taxonomy').expect(200);
    const body = res.body as TaxonomyBody;

    // The four Communication Gap rows have no dimensionality/length, so those
    // two tallies must sum to fullyTagged — if `''` had been counted they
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
    const res = await request(app).get('/api/telemetry/esaadb-taxonomy').expect(200);
    expect(res.body.license).toBe('CC-BY-3.0 IGO');
    expect(res.body.doi).toBe('10.5281/zenodo.12528696');
  });
});
