/**
 * W30: telemetry HTTP routes + ML model catalog — real integration tests
 * against the app exported from server.ts (supertest, jwt.test.ts pattern).
 *
 * The real datasets ship in this repo (datasets/raw/), and the server resolves
 * them by walking up from its __dirname — tests run from the repo layout, so
 * the routes serve real data.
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
 * HTTP budget: 9 requests — far below the 120/min global limiter.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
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

// Repo-shipped datasets (skip gracefully if a checkout omits them, matching
// the SRV-M11 test pattern in socketHandlers.test.ts).
const OPSSAT_CSV = path.resolve(__dirname, '../../../datasets/raw/opssat_segments.csv');
const ESA_CHANNELS_DIR = path.resolve(__dirname, '../../../datasets/raw/esa_adb/csv/channels');
const MODELS_ML_DIR = path.resolve(__dirname, '../../../src/models/ml');
const HAS_OPSSAT = fs.existsSync(OPSSAT_CSV);
const HAS_ESA_CHANNELS = fs.existsSync(ESA_CHANNELS_DIR) && fs.existsSync(path.join(ESA_CHANNELS_DIR, 'channel_1.csv'));
const HAS_TRAINED_MODELS = fs.existsSync(path.join(MODELS_ML_DIR, 'detector_adcs.joblib'));

let request: typeof import('supertest').default;
let app: import('express').Express;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
});

interface OpssatPage {
  source: string;
  license: string;
  pagination: { offset: number; limit: number; returned: number; totalRows: number };
  headers: string[];
  rows: Record<string, string>[];
}

describe.skipIf(!HAS_OPSSAT)('GET /api/telemetry/opssat — real dataset pagination', () => {
  it('default page: 50 rows, headers, and a true totalRows above the 5000-row slice', async () => {
    const res = await request(app).get('/api/telemetry/opssat');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.returned).toBe(50);
    expect(body.rows).toHaveLength(50);
    expect(body.headers).toContain('channel');
    // SRV-M11: totalRows is the streamed-to-EOF count of the whole CSV
    // (opssat_segments.csv is ~303k rows), not the 5000-row cached slice.
    expect(body.pagination.totalRows).toBeGreaterThan(5000);
    expect(body.license).toBe('CC-BY-4.0');
  });

  it('offset 4990 with limit 200 returns only 10 rows — the 5000-row slice cap', async () => {
    const res = await request(app).get('/api/telemetry/opssat?offset=4990&limit=200');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    // rows.slice(4990, 5190) on a 5000-entry slice → exactly 10 rows.
    expect(body.pagination.returned).toBe(10);
    expect(body.rows).toHaveLength(10);
    expect(body.pagination.totalRows).toBeGreaterThan(5000);
  });

  it('offset beyond the slice returns an empty page with the correct total', async () => {
    const res = await request(app).get('/api/telemetry/opssat?offset=5000&limit=200');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.offset).toBe(5000);
    expect(body.pagination.returned).toBe(0);
    expect(body.rows).toEqual([]);
    // The total must NOT collapse to 0 — it still reports the true dataset size.
    expect(body.pagination.totalRows).toBeGreaterThan(5000);
  });

  it('channel filter narrows rows and keeps the total honest within the slice', async () => {
    // The first 5000 CSV rows are all channel CADC0872 (verified in this repo),
    // so the filter matches within the cached slice.
    const res = await request(app).get('/api/telemetry/opssat?channel=CADC0872');
    expect(res.status).toBe(200);
    const body = res.body as OpssatPage;
    expect(body.pagination.returned).toBe(50);
    expect(body.rows.length).toBeGreaterThan(0);
    for (const row of body.rows) {
      expect(row.channel).toBe('CADC0872');
    }
    // With a channel filter the total can only be counted within the cached
    // slice (route comment) — it must be at least the returned page size.
    expect(body.pagination.totalRows).toBeGreaterThanOrEqual(body.pagination.returned);
  });
});

describe.skipIf(!HAS_ESA_CHANNELS)('GET /api/telemetry/esaadb/:channel — sanitizer + 404', () => {
  it('serves a real channel with the documented shape', async () => {
    const res = await request(app).get('/api/telemetry/esaadb/channel_1?limit=5');
    expect(res.status).toBe(200);
    expect(res.body.channel).toBe('channel_1');
    expect(res.body.headers).toEqual(['time', 'value']);
    expect(res.body.rows.length).toBeGreaterThan(0);
    expect(res.body.rows.length).toBeLessThanOrEqual(5);
    expect(res.body.pagination.totalRows).toBeGreaterThanOrEqual(res.body.rows.length);
  });

  it('returns 404 for an unknown (but well-formed) channel', async () => {
    const res = await request(app).get('/api/telemetry/esaadb/NO_SUCH_CHANNEL_XYZ');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/);
  });

  it('rejects a path traversal with ../ — 404, never 500, never file content', async () => {
    // Encoded traversal: req.params.channel decodes to '../../../etc/passwd';
    // the sanitizer strips it to 'etcpasswd' → no such channel file → 404.
    const res = await request(app).get('/api/telemetry/esaadb/..%2F..%2F..%2Fetc%2Fpasswd');
    expect(res.status).toBe(404);
    expect(res.body.rows).toBeUndefined();
  });

  it('a traversal aimed at a real sibling file is confined to the channels dir', async () => {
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
    if (!HAS_TRAINED_MODELS) return;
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
