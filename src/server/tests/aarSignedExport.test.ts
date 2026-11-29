/**
 * AAR certificate: signed export + PUBLIC third-party verification.
 *
 * THE DEFECT THIS CLOSES. `GET /api/aar/:id/verify` is owner-scoped — it 404s
 * any record the caller does not own (`server.ts`, the S2 ownership gate), so a
 * review board or external auditor could not check a certificate. The builder
 * one-pager nonetheless sold the chain as "a review board can verify", which
 * was false (corrected 2026-11-29, commit bf95c761).
 *
 * WHAT THIS PINS. The signed-export path that makes third-party verification
 * real:
 *   1. An owner can export a bundle carrying a recordHash + RS256 signature.
 *   2. ANY caller — no mission token — can POST that pair to the public verify
 *      endpoint and get `valid: true`.
 *   3. A TAMPERED hash with the same signature returns `valid: false`. This is
 *      the assertion that matters: a verification endpoint that only ever says
 *      true is worse than none, because it manufactures false confidence. The
 *      negative case here is proven with a hash that differs by one character.
 *   4. An owner's export is refused for another operator's record (404), so the
 *      export cannot be used to read someone else's AAR.
 *
 * KEY MATERIAL. The suite loads the repo's real RS256 pair when present and
 * skips the signature assertions otherwise (an HS256 deployment cannot issue a
 * publicly verifiable signature by design — the route returns 501). This keeps
 * the test honest on a checkout without keys instead of passing vacuously.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Freeze the JWT env BEFORE importing server (server.ts picks JWT_ALGO at load).
const KEYS_DIR = path.resolve(__dirname, '../keys');
const HAS_RS256 = fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem'))
  && fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'));

if (HAS_RS256) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
} else {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';
  delete process.env.JWT_PRIVATE_KEY;
  delete process.env.JWT_PUBLIC_KEY;
}

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-signed-aar-'));
process.env.ORBITDECK_DATA_DIR = DATA_DIR;
const AAR_FILE = path.join(DATA_DIR, 'aar.jsonl');

let request: typeof import('supertest').default;
let app: import('express').Express;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
});

beforeEach(() => {
  fs.rmSync(AAR_FILE, { force: true });
});

afterAll(async () => {
  // G5: the AAR index keeps aar-index.db open inside DATA_DIR; on Windows an
  // open handle makes rmSync fail with EPERM. Close it before removing the dir.
  const { closeAarIndex } = await import('../src/aarIndex.js');
  closeAarIndex();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function mintToken(role: 'instructor' | 'trainee' | 'observer', operatorId?: string): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(
    { operatorId: operatorId ?? `FC-SIGNED-${role.toUpperCase()}`, role, callsign: 'SIG-T' },
    key,
    { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' },
  );
}

function aarFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'AAR-SIGN-001',
    scenarioId: 'SCN-ADCS-01',
    scenarioTitle: 'RW-2 Bearing Degradation Recovery',
    startTime: 1720000000000,
    endTime: 1720000408000,
    durationSeconds: 408,
    status: 'Mission Impaired',
    score: 71,
    reactionTimeSeconds: 46,
    stepsCompleted: 4,
    totalSteps: 5,
    hesitationCount: 2,
    mistakes: ['Step 3 attempted before acknowledging the alarm.'],
    seniorBaselineComparison: {
      averageOperatorTimeSeconds: 165,
      expertTimeSeconds: 95,
      userTimeSeconds: 408,
      basis: 'planning_estimate',
    },
    telemetryLogCount: 5112,
    subsystemIntegrityPcts: { adcs: 78, eps: 94, thermal: 96, comms: 100 },
    ...overrides,
  };
}

/** POST a record as `token`, return the persisted id. */
async function storeRecord(token: string): Promise<string> {
  const post = await request(app).post('/api/aar').set('authorization', `Bearer ${token}`).send(aarFixture());
  expect(post.status).toBe(201);
  return post.body.id as string;
}

describe.skipIf(!HAS_RS256)('signed AAR export is third-party verifiable', () => {
  it('an owner exports a bundle, and a tokenless verifier accepts its signature', async () => {
    const owner = mintToken('trainee');
    const id = await storeRecord(owner);

    const exp = await request(app)
      .post(`/api/aar/${id}/export-signed`)
      .set('authorization', `Bearer ${owner}`);
    expect(exp.status).toBe(200);
    expect(exp.body.recordHash).toMatch(/^[0-9a-f]{64}$/);
    expect(exp.body.signature.length).toBeGreaterThan(100);
    expect(exp.body.algorithm).toBe('RS256');
    expect(exp.body.signedOver).toBe('recordHash');

    // THE LOAD-BEARING ASSERTION: no authorization header at all.
    const ver = await request(app)
      .get('/api/aar/verify-signed')
      .query({ recordHash: exp.body.recordHash, signature: exp.body.signature });
    expect(ver.status).toBe(200);
    expect(ver.body.valid).toBe(true);
    expect(ver.body.note).toMatch(/proves integrity and issuance, not that the underlying claims are true/i);
  });

  it('REJECTS a tampered hash carried with a valid signature', async () => {
    const owner = mintToken('trainee');
    const id = await storeRecord(owner);
    const exp = await request(app)
      .post(`/api/aar/${id}/export-signed`)
      .set('authorization', `Bearer ${owner}`);

    // Flip one hex character — the hash still looks well-formed.
    const tampered = (exp.body.recordHash.slice(0, -1) + (exp.body.recordHash.endsWith('a') ? 'b' : 'a'));
    const ver = await request(app)
      .get('/api/aar/verify-signed')
      .query({ recordHash: tampered, signature: exp.body.signature });

    expect(ver.status).toBe(200);
    // A verify endpoint that only ever says true manufactures false confidence.
    expect(ver.body.valid).toBe(false);
  });

  it('rejects a garbage signature as invalid rather than a server error', async () => {
    const ver = await request(app)
      .get('/api/aar/verify-signed')
      .query({ recordHash: 'a'.repeat(64), signature: 'not-base64-and-not-a-signature' });
    // A verifier must not be able to tell "bad signature" from "bad encoding"
    // by status code — that would be a tamper oracle.
    expect(ver.status).toBe(200);
    expect(ver.body.valid).toBe(false);
  });

  it('requires both parameters', async () => {
    const ver = await request(app).get('/api/aar/verify-signed').query({ recordHash: 'a'.repeat(64) });
    expect(ver.status).toBe(400);
  });

  it('does not let an operator export another operator\'s record', async () => {
    const owner = mintToken('trainee', 'FC-OWNER-A');
    const id = await storeRecord(owner);
    const other = mintToken('instructor', 'FC-OTHER-B');

    const exp = await request(app)
      .post(`/api/aar/${id}/export-signed`)
      .set('authorization', `Bearer ${other}`);
    // Existence is not disclosed across owners — same 404 as the read route.
    expect(exp.status).toBe(404);
  });
});

describe.skipIf(HAS_RS256)('signed export fails closed without RS256 keys', () => {
  it('refuses to issue a signature it cannot make publicly verifiable', async () => {
    const owner = mintToken('trainee');
    const id = await storeRecord(owner);
    const exp = await request(app)
      .post(`/api/aar/${id}/export-signed`)
      .set('authorization', `Bearer ${owner}`);
    // An HS256 signature is not publicly verifiable; emitting one would
    // recreate the exact overstatement the endpoint exists to fix.
    expect(exp.status).toBe(501);
    expect(exp.body.code).toBe('NO_RS256_KEYS');
  });
});
