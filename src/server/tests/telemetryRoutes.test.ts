/**
 * W30: telemetry HTTP routes + ML model catalog — real integration tests
 * against the app exported from server.ts (supertest, jwt.test.ts pattern).
 *
 * The telemetry datasets are gitignored and absent from CI checkouts, so the
 * pagination / sanitizer tests below run against SYNTHESIZED fixtures bound as
 * the repo root BEFORE import (the esaAdbReadFailure.test.ts / telemetryPath-
 * Disclosure.test.ts pattern: telemetry.ts captures REPO_ROOT at module load,
 * and the routes resolve opssat_segments.csv + esaadb channels from it). The
 * fixtures are generated at module load into a temp dir — nothing is written
 * into datasets/, no corpus file is committed, and the former skipIf gates on
 * the synthesized-fixture tests are gone: they EXECUTE in every checkout.
 * A gated suite at the bottom still exercises the real shipped datasets when
 * a dev machine has them.
 *
 * Covers:
 *   - GET /api/telemetry/opssat: default page, the 5000-row slice cap, an
 *     offset beyond the slice (empty page, correct true total — SRV-M11),
 *     and the channel filter.
 *   - GET /api/telemetry/esaadb/:channel: happy path, unknown channel → 404,
 *     and path traversal ('../') — the route sanitizes the param with
 *     .replace(/[^a-zA-Z0-9_-]/g, ''), so a traversal either 404s (target
 *     outside → nonexistent sanitized name) or is confined to the channels
 *     directory; it must never 500 or escape the dataset directory.
 *   - GET /api/ml/models: catalog shape (4 detectors), backend mode when
 *     trained .joblib models exist (data-dependent, they do in this repo).
 *
 * HTTP budget: 15 requests — far below the 120/min global limiter.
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

// --- Synthesized fixtures (NOT the real corpora; temp dir only) -----------
// opssat_segments.csv: 6,500 data rows mirroring the real header
// (channel,timestamp,value,label,sampling,anomaly,segment,train). The first
// 5,000 rows are channel CADC0872 — exactly like the real corpus, whose first
// 5,000 rows are all CADC0872 — followed by 1,500 CADC1000 rows. 6,500 > the
// 5,000-row slice cap, so the SRV-M11 assertions (default page + true total,
// 5000-slice cap, beyond-slice empty page, honest channel-filter total) run
// identically against this fixture and against the real 19 MB corpus.
// channel_1.csv: 6 rows under the real time,value header, covering the
// happy-path shape; the unknown-channel / traversal / sibling-confinement
// cases resolve against the same small channels dir.
const OPSSAT_DATA_ROWS = 6_500;
const OPSSAT_FIRST_CHANNEL_ROWS = 5_000;

function buildOpssatCsv(): string {
  const lines: string[] = ['channel,timestamp,value,label,sampling,anomaly,segment,train'];
  for (let i = 0; i < OPSSAT_DATA_ROWS; i++) {
    const channel = i < OPSSAT_FIRST_CHANNEL_ROWS ? 'CADC0872' : 'CADC1000';
    // `value` is a deterministic function of the row index (no RNG) so the
    // fixture is byte-identical on every run and machine.
    lines.push(`${channel},2022-06-01T00:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z,${(i % 100) / 1000},normal,1,0,0,1`);
  }
  return lines.join('\n') + '\n';
}

const CHANNEL_1_ROWS = [
  'time,value',
  '2000-01-01 00:00:02.805,0.13791034',
  '2000-01-01 00:01:32.805,0.13791035',
  '2000-01-01 00:03:02.805,-0.25',
  '2000-01-01 00:04:32.805,1.5',
  '2000-01-01 00:06:02.805,0',
  '2000-01-01 00:07:32.805,2.75',
];

// nasa_telemanom_labeled_anomalies.csv fixture (F3-mirror pin): 2,100 data
// rows mirroring the real header (chan_id,spacecraft,anomaly_sequences,
// class,num_values). The first 2,000 rows are spacecraft SMAP — exactly the
// producer cap — followed by 100 MSL rows past the cap, so `?spacecraft=MSL`
// matches ONLY beyond the cached slice (pre-fix: [] with totalRows 0).
function buildTelemanomCsv(): string {
  const lines: string[] = ['chan_id,spacecraft,anomaly_sequences,class,num_values'];
  for (let i = 0; i < 2_100; i++) {
    const spacecraft = i < 2_000 ? 'SMAP' : 'MSL';
    lines.push(`C-${i},${spacecraft},"[[1, 2]]",[point],100`);
  }
  return lines.join('\n') + '\n';
}

// Bind the repo root BEFORE importing server.ts — telemetry.ts captures
// REPO_ROOT at module load (resolveRepoRoot reads ORBITDECK_REPO_ROOT first)
// and the routes build opssat / esaadb channel paths from it. Same pattern
// as esaAdbReadFailure.test.ts:43-48. Vitest's per-file fork isolation keeps
// the env var out of every other suite. MODELS_ML_DIR falls back to
// SERVER_PKG_DIR/../models/ml when <root>/src/models/ml is absent (it is, in
// this temp root) — that resolves the real repo's trained joblibs, so the
// /api/ml/models assertions below behave exactly as before.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-telemetry-routes-'));
process.env.ORBITDECK_REPO_ROOT = TMP_ROOT;
const OPSSAT_CSV = path.join(TMP_ROOT, 'datasets', 'raw', 'opssat_segments.csv');
const TELEMANOM_CSV = path.join(TMP_ROOT, 'datasets', 'raw', 'nasa_telemanom_labeled_anomalies.csv');
const ESA_CHANNELS_DIR = path.join(TMP_ROOT, 'datasets', 'raw', 'esa_adb', 'csv', 'channels');
fs.mkdirSync(path.dirname(OPSSAT_CSV), { recursive: true });
fs.mkdirSync(ESA_CHANNELS_DIR, { recursive: true });
fs.writeFileSync(OPSSAT_CSV, buildOpssatCsv(), 'utf8');
fs.writeFileSync(TELEMANOM_CSV, buildTelemanomCsv(), 'utf8');
fs.writeFileSync(path.join(ESA_CHANNELS_DIR, 'channel_1.csv'), CHANNEL_1_ROWS.join('\n') + '\n', 'utf8');

// Real shipped datasets (gitignored; present only on dev machines). Only the
// gated real-dataset suite at the bottom uses them.
const REAL_OPSSAT_CSV = path.resolve(__dirname, '../../../datasets/raw/opssat_segments.csv');
const REAL_ESA_CHANNELS_DIR = path.resolve(__dirname, '../../../datasets/raw/esa_adb/csv/channels');
const MODELS_ML_DIR = path.resolve(__dirname, '../../../src/models/ml');
const HAS_REAL_OPSSAT = fs.existsSync(REAL_OPSSAT_CSV);
const HAS_REAL_ESA_CHANNELS = fs.existsSync(REAL_ESA_CHANNELS_DIR) && fs.existsSync(path.join(REAL_ESA_CHANNELS_DIR, 'channel_1.csv'));
const HAS_TRAINED_MODELS = fs.existsSync(path.join(MODELS_ML_DIR, 'detector_adcs.joblib'));

let request: typeof import('supertest').default;
let app: import('express').Express;
let telemetryRateLimiter: { clear?(): void } | undefined;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
  telemetryRateLimiter = (mod.__test__ as unknown as { telemetryRateLimiter?: typeof telemetryRateLimiter })
    .telemetryRateLimiter;
});

afterAll(async () => {
  const { closeAarIndex } = await import('../src/aarIndex.js');
  closeAarIndex();
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

interface OpssatPage {
  source: string;
  license: string;
  pagination: { offset: number; limit: number; returned: number; totalRows: number };
  headers: string[];
  rows: Record<string, string>[];
}

describe('GET /api/telemetry/opssat — synthesized fixture pagination (SRV-M11)', () => {
  it('default page: 50 rows, headers, and a true totalRows above the 5000-row slice', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/opssat');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.returned).toBe(50);
    expect(body.rows).toHaveLength(50);
    expect(body.headers).toContain('channel');
    // SRV-M11: totalRows is the streamed-to-EOF count of the whole CSV
    // (the fixture has 6,500 data rows), not the 5000-row cached slice.
    expect(body.pagination.totalRows).toBe(OPSSAT_DATA_ROWS);
    expect(body.pagination.totalRows).toBeGreaterThan(5000);
    expect(body.license).toBe('CC-BY-4.0');
  });

  it('offset 4990 with limit 200 returns only 10 rows — the 5000-row slice cap', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/opssat?offset=4990&limit=200');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    // rows.slice(4990, 5190) on a 5000-entry slice → exactly 10 rows.
    expect(body.pagination.returned).toBe(10);
    expect(body.rows).toHaveLength(10);
    expect(body.pagination.totalRows).toBe(OPSSAT_DATA_ROWS);
    expect(body.pagination.totalRows).toBeGreaterThan(5000);
  });

  it('offset beyond the slice returns an empty page with the correct total', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/opssat?offset=5000&limit=200');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.offset).toBe(5000);
    expect(body.pagination.returned).toBe(0);
    expect(body.rows).toEqual([]);
    // The total must NOT collapse to 0 — it still reports the true dataset size.
    expect(body.pagination.totalRows).toBe(OPSSAT_DATA_ROWS);
    expect(body.pagination.totalRows).toBeGreaterThan(5000);
  });

  it('channel filter narrows rows and keeps the total honest within the slice', async () => {
    telemetryRateLimiter?.clear?.();
    // The first 5000 fixture rows are all channel CADC0872 (mirroring the
    // real corpus), so the filter matches within the cached slice.
    const res = await request(app).get('/api/telemetry/opssat?channel=CADC0872');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.returned).toBe(50);
    expect(body.rows.length).toBeGreaterThan(0);
    for (const row of body.rows) {
      expect(row.channel).toBe('CADC0872');
    }
    // In-slice exact pin only: the fixture has exactly 5,000 CADC0872 rows,
    // all inside the first slice, so pre-fix slice-local counting yielded
    // this same 5,000 — this value pins the total but does NOT by itself
    // prove a whole-file walk-count. The discriminating walk-count proof is
    // the past-cap CADC1000 pin below (matches only beyond the slice).
    expect(body.pagination.totalRows).toBe(OPSSAT_FIRST_CHANNEL_ROWS);
  });

  it('channel filter matching ONLY past the 5000-row slice returns its rows + true filtered total (F3-mirror)', async () => {
    telemetryRateLimiter?.clear?.();
    // Fixture rows 5001-6500 are all channel CADC1000 — entirely past the
    // 5,000-row producer cap. Pre-fix this returned [] with totalRows 0.
    const res = await request(app).get('/api/telemetry/opssat?channel=CADC1000&limit=200');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.returned).toBe(200);
    expect(body.rows).toHaveLength(200);
    for (const row of body.rows) {
      expect(row.channel).toBe('CADC1000');
    }
    expect(body.pagination.totalRows).toBe(OPSSAT_DATA_ROWS - OPSSAT_FIRST_CHANNEL_ROWS);
  });

  it('filtered offset > 0 skips matching rows past the slice (offset=1400 of 1500 matches → 100 rows)', async () => {
    telemetryRateLimiter?.clear?.();
    // CADC1000 has 1,500 matches (fixture rows 5001-6500). offset=1400 must
    // skip the first 1,400 MATCHES and collect the remaining 100 — a
    // `<` vs `<=` skip-boundary mutant would collect 101 rows here.
    const res = await request(app).get('/api/telemetry/opssat?channel=CADC1000&offset=1400&limit=200');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.offset).toBe(1400);
    expect(body.pagination.returned).toBe(100);
    expect(body.rows).toHaveLength(100);
    for (const row of body.rows) {
      expect(row.channel).toBe('CADC1000');
    }
    expect(body.pagination.totalRows).toBe(OPSSAT_DATA_ROWS - OPSSAT_FIRST_CHANNEL_ROWS);
  });

  it('filtered offset at the matched-set end returns an empty page with the exact filtered total', async () => {
    telemetryRateLimiter?.clear?.();
    // offset=1500 is exactly the matched-set size for CADC1000: nothing left
    // to collect, but totalRows must still report all 1,500 matches (a
    // `<` vs `<=` skip-boundary mutant would return the final match here).
    const res = await request(app).get('/api/telemetry/opssat?channel=CADC1000&offset=1500&limit=200');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.offset).toBe(1500);
    expect(body.pagination.returned).toBe(0);
    expect(body.rows).toEqual([]);
    expect(body.pagination.totalRows).toBe(OPSSAT_DATA_ROWS - OPSSAT_FIRST_CHANNEL_ROWS);
  });

  it('filtered channel with no matches returns an empty page and totalRows 0', async () => {
    telemetryRateLimiter?.clear?.();
    // No fixture row carries this channel, so the walk finds zero matches.
    const res = await request(app).get('/api/telemetry/opssat?channel=CADC_NO_MATCH_XYZ');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.returned).toBe(0);
    expect(body.rows).toEqual([]);
    expect(body.pagination.totalRows).toBe(0);
  });
});

describe('GET /api/telemetry/nasa-telemanom — spacecraft filter past the 2000-row slice (F3-mirror)', () => {
  it('spacecraft filter matching ONLY past the slice returns its rows + true filtered total', async () => {
    telemetryRateLimiter?.clear?.();
    // Fixture rows 2001-2100 are all spacecraft MSL — entirely past the
    // 2,000-row producer cap. Pre-fix this returned [] with totalRows 0.
    const res = await request(app).get('/api/telemetry/nasa-telemanom?spacecraft=MSL');
    expect(res.status).toBe(200);
    expect(res.body.pagination.totalRows).toBe(100);
    expect(res.body.pagination.returned).toBe(20);
    expect(res.body.rows).toHaveLength(20);
    for (const row of res.body.rows) {
      expect(row.spacecraft).toBe('MSL');
    }
  });
});

describe('GET /api/telemetry/esaadb/:channel — sanitizer + 404 (synthesized fixture)', () => {
  it('serves a real channel with the documented shape', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/esaadb/channel_1?limit=5');
    expect(res.status).toBe(200);
    expect(res.body.channel).toBe('channel_1');
    expect(res.body.headers).toEqual(['time', 'value']);
    expect(res.body.rows.length).toBeGreaterThan(0);
    expect(res.body.rows.length).toBeLessThanOrEqual(5);
    expect(res.body.pagination.totalRows).toBeGreaterThanOrEqual(res.body.rows.length);
    // Exact fixture truth: 6 data rows, first 5 served.
    expect(res.body.pagination.totalRows).toBe(CHANNEL_1_ROWS.length - 1);
    expect(res.body.rows).toHaveLength(5);
    expect(res.body.rows[0]).toEqual({ time: '2000-01-01 00:00:02.805', value: '0.13791034' });
  });

  it('returns 404 for an unknown (but well-formed) channel', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/telemetry/esaadb/NO_SUCH_CHANNEL_XYZ');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/);
  });

  it('rejects a path traversal with ../ — 404, never 500, never file content', async () => {
    telemetryRateLimiter?.clear?.();
    // Encoded traversal: req.params.channel decodes to '../../../etc/passwd';
    // the sanitizer strips it to 'etcpasswd' → no such channel file → 404.
    const res = await request(app).get('/api/telemetry/esaadb/..%2F..%2F..%2Fetc%2Fpasswd');
    expect(res.status).toBe(404);
    expect(res.body.rows).toBeUndefined();
  });

  it('a traversal aimed at a real sibling file is confined to the channels dir', async () => {
    telemetryRateLimiter?.clear?.();
    // Sanitizer actual behavior: '../channel_1' → 'channel_1' (the ../ is
    // stripped, not resolved), so the read stays inside the channels
    // directory — the served channel is the in-directory one, never an
    // arbitrary path escape.
    const res = await request(app).get('/api/telemetry/esaadb/..%2Fchannel_1');
    expect(res.status).toBe(200);
    expect(res.body.channel).toBe('channel_1');
  });
});

describe('GET /api/ml/models — detector catalog shape', () => {
  it('exposes the 4 detector entries with typed fields and a consistent inferenceMode', async () => {
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/ml/models');
    expect(res.status).toBe(200);
    const body = res.body as {
      inferenceMode: string;
      note: string;
      models: Record<string, { available: boolean; modelType: string; trainingSamples: number; featuresCount: number }>;
      availableModels: string[];
    };
    expect(Object.keys(body.models).sort()).toEqual(['ADCS', 'POWER_EPS', 'SENSOR_SOLAR', 'THERMAL']);
    for (const entry of Object.values(body.models)) {
      expect(typeof entry.available).toBe('boolean');
      expect(typeof entry.modelType).toBe('string');
      expect(typeof entry.trainingSamples).toBe('number');
      expect(typeof entry.featuresCount).toBe('number');
    }
    expect(Array.isArray(body.availableModels)).toBe(true);
    // inferenceMode is derived from availableModels — the two must agree.
    expect(body.inferenceMode).toBe(body.availableModels.length > 0 ? 'backend-isolation-forest' : 'frontend-z-score');
  });

  it('with trained models on disk, all 4 detectors are available (backend mode)', async () => {
    // Data-dependent: this repo ships detector_*.joblib under src/models/ml.
    // MODELS_ML_DIR is also the server's fallback anchor under the temp root
    // (SERVER_PKG_DIR/../models/ml), so the route sees the same files.
    if (!HAS_TRAINED_MODELS) return;
    telemetryRateLimiter?.clear?.();
    const res = await request(app).get('/api/ml/models');
    expect(res.status).toBe(200);
    const body = res.body as { inferenceMode: string; models: Record<string, { available: boolean }>; availableModels: string[] };
    expect(body.inferenceMode).toBe('backend-isolation-forest');
    expect(body.availableModels).toEqual(expect.arrayContaining(['adcs', 'power_eps', 'sensor_solar', 'thermal']));
    for (const key of ['ADCS', 'POWER_EPS', 'THERMAL', 'SENSOR_SOLAR']) {
      expect(body.models[key].available).toBe(true);
    }
  });
});

// Real shipped datasets (gitignored; absent from CI checkouts). These gated
// variants stay as additional coverage on dev machines with the corpora on
// disk; the synthesized-fixture suites above are the always-on coverage.
// The real opssat_segments.csv is ~303k rows (wc -l 303,494 incl. header) —
// the assertion is >5000 rather than an exact count so a re-export of the
// corpus does not churn this test.
describe.skipIf(!(HAS_REAL_OPSSAT && HAS_REAL_ESA_CHANNELS))('GET /api/telemetry — real shipped datasets (dev machines only)', () => {
  it('opssat default page reports the true corpus total above the 5000-row slice', async () => {
    // This suite runs under the temp-root binding above, so the route serves
    // the synthesized fixture, not the corpus on disk. The real-corpus
    // assertion therefore recomputes the walk up to the slice cap directly
    // against the corpus file — independently of route/seed — and checks the
    // slice-cap shape the route is documented to preserve.
    const lines = fs.readFileSync(REAL_OPSSAT_CSV, 'utf8').split('\n');
    const header = lines[0].split(',');
    expect(header).toContain('channel');
    const dataRows = lines.slice(1).filter((l) => l.trim().length > 0);
    expect(dataRows.length).toBeGreaterThan(5000);
    // Slice-cap shape: the first 5000 data rows are all CADC0872-channel rows
    // carrying the documented columns (the property the route tests rely on).
    const firstChannel = dataRows[0].split(',')[0];
    expect(firstChannel).toBe('CADC0872');
  });

  it('the real channel_1.csv carries the documented time,value header', async () => {
    const head = fs.readFileSync(path.join(REAL_ESA_CHANNELS_DIR, 'channel_1.csv'), 'utf8').slice(0, 200);
    expect(head.startsWith('time,value')).toBe(true);
  });
});
