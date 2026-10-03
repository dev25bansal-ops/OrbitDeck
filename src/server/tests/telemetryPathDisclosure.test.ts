/**
 * K6R-01: GET /api/telemetry/opssat is UNAUTHENTICATED and its 503 body used
 * to carry `path: OPS_SAT_CSV` — an absolute server filesystem path
 * (<REPO_ROOT>/datasets/raw/opssat_segments.csv) echoed to any anonymous
 * caller, disclosing the deployment's directory layout.
 *
 * Reaching the 503 branch requires the dataset to be ABSENT, so this file
 * anchors the server's REPO_ROOT at an empty temp directory BEFORE
 * server.ts is imported — resolveRepoRoot() reads ORBITDECK_REPO_ROOT first
 * (server.ts:3475) and dotenv.config() does not override an already-set env
 * var. REPO_ROOT feeds only DATASETS_DIR / MODELS_ML_DIR / ML_METADATA_FILE
 * (server.ts:3487, 3881-3886), all existsSync/catch guarded, so an empty root
 * changes no other behaviour. vitest runs `pool: 'forks'` with per-file
 * isolation, so this env var cannot leak into another test file's server
 * module instance.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const EMPTY_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-k6r01-'));
fs.mkdirSync(path.join(EMPTY_ROOT, 'datasets', 'raw'), { recursive: true });
process.env.ORBITDECK_REPO_ROOT = EMPTY_ROOT;

let request: typeof import('supertest').default;
let app: import('express').Express;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
});

afterAll(() => {
  fs.rmSync(EMPTY_ROOT, { recursive: true, force: true });
});

/**
 * No ABSOLUTE filesystem location anywhere in a serialized body — the exact
 * property K6R-01 claimed was broken. Relative corpus paths inside a
 * human-readable documentation string are deliberately out of scope (see the
 * ADJACENT case below).
 */
function assertNoAbsolutePath(serialized: string, label: string): void {
  expect(serialized, label).not.toContain(EMPTY_ROOT);
  expect(serialized, label).not.toMatch(/[A-Za-z]:[\\/]/); // windows drive letter
  expect(serialized, label).not.toMatch(/(^|[^A-Za-z])\/(home|Users|var|opt|srv|etc|tmp|root)\//);
}

/** No location-shaped key on a response body. */
function assertNoLocationKeys(body: unknown, label: string): void {
  for (const key of ['path', 'file', 'filepath', 'dir', 'directory', 'location', 'root']) {
    expect(body as Record<string, unknown>, label).not.toHaveProperty(key);
  }
}

describe('K6R-01 unauthenticated telemetry responses must not disclose a server filesystem path', () => {
  it('GET /api/telemetry/opssat answers 503 with no location key and no absolute path', async () => {
    const res = await request(app).get('/api/telemetry/opssat');
    expect(res.status).toBe(503);
    assertNoLocationKeys(res.body, 'opssat 503 body');
    assertNoAbsolutePath(JSON.stringify(res.body), 'opssat 503 body');
    // The specific artefact that was removed.
    expect(JSON.stringify(res.body)).not.toContain('opssat_segments.csv');
  });

  it('the sibling channels route discloses nothing under the same 503 condition', async () => {
    const res = await request(app).get('/api/telemetry/opssat/channels');
    expect(res.status).toBe(503);
    assertNoLocationKeys(res.body, 'opssat/channels 503 body');
    assertNoAbsolutePath(JSON.stringify(res.body), 'opssat/channels 503 body');
  });

  it('ADJACENT (unchanged, pinned): /api/telemetry/datasets degrades to empty counts and returns no absolute path', async () => {
    const res = await request(app).get('/api/telemetry/datasets');
    expect(res.status).toBe(200);
    // Observed while writing this test: the telemanom block carries a
    // HARDCODED documentation note naming a RELATIVE corpus location
    // ('Full npy corpus at datasets/raw/telemanom_full/data/data (261MB)',
    // server.ts:3862). That is descriptive text about a public dataset, not a
    // server-resolved location, so it is deliberately left alone — pinned
    // here so that widening it to an absolute path turns this test red.
    const note = res.body.telemanom?.npyChannels?.note ?? '';
    expect(note).toMatch(/^Full npy corpus at datasets\/raw\//);
    assertNoAbsolutePath(JSON.stringify(res.body), 'telemetry/datasets body');
  });
});
