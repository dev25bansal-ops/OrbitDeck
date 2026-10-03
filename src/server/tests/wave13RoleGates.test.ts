/**
 * Wave 13 audit — HTTP role gates (supertest + locally minted JWTs, same
 * pattern as tests/rooms.test.ts / tests/aar.test.ts).
 *
 *   A-2  POST /api/ml/federated/weightUpdate: previously authenticated-but-
 *        role-blind, so a read-only observer could poison the global federated
 *        feature means. Now requires instructor/trainee (observer → 403).
 *   A-4  POST /api/ai/saraswati: previously authenticated-but-role-blind, so an
 *        observer could invoke the AI co-pilot. Now requires instructor/trainee
 *        (observer → 403).
 *
 * Each route keeps its 401 unauthenticated contract and a positive control
 * proving an instructor/trainee still succeeds (the gate does not over-block).
 *
 * ~6 HTTP requests total — well under the global 120/min IP limiter. The
 * observer 403s are returned BEFORE the per-operator federated budget is spent,
 * and the single trainee positive-control write uses its own operatorId.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Freeze the JWT env BEFORE importing server — server.ts picks JWT_ALGO at
// module load (same pattern as rooms.test.ts).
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

let request: typeof import('supertest').default;
let app: import('express').Express;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
});

type Role = 'instructor' | 'trainee' | 'observer';
function mintToken(role: Role, operatorId: string): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(
    { operatorId, role, callsign: 'W13' },
    key,
    { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' },
  );
}

// A valid weightUpdate body (passes every structural check past the role gate).
// `contributionId` is required by the route and is the idempotency key — the
// gateway replays the prior acknowledgement for a repeat rather than applying
// the delta twice. The three cases below hit the same body, so each carries a
// DISTINCT key; otherwise the observer/401 cases would be answered from cache
// and the trainee positive control would never actually exercise the route.
const weightBody = (contributionId: string) => ({
  clientId: 'w13-client',
  subsystem: 'adcs',
  weightDelta: [0.1, 0, 0, 0, 0, 0],
  samples: 10,
  contributionId,
});

describe('A-2 POST /api/ml/federated/weightUpdate — role gate', () => {
  it('returns 403 for an observer (read-only cannot submit weight updates)', async () => {
    const res = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${mintToken('observer', 'W13-WU-OBS')}`)
      .send(weightBody('w13-contrib-obs'));
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/instructor or trainee/);
  });

  it('returns 401 without a bearer token (auth contract preserved)', async () => {
    const res = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .send(weightBody('w13-contrib-noauth'));
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/Authentication required/);
  });

  it('still accepts a trainee (positive control — gate does not over-block)', async () => {
    const res = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${mintToken('trainee', 'W13-WU-TRN')}`)
      .send(weightBody('w13-contrib-trn'));
    expect(res.status).toBe(200);
    expect(res.body.accepted).toMatchObject({ subsystem: 'adcs', samples: 10 });
  });
});

describe('A-4 POST /api/ai/saraswati — role gate', () => {
  it('returns 403 for an observer (read-only cannot invoke AI)', async () => {
    const res = await request(app)
      .post('/api/ai/saraswati')
      .set('accept', 'application/json')
      .set('authorization', `Bearer ${mintToken('observer', 'W13-SAR-OBS')}`)
      .send({ query: 'status check' });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/instructor or trainee/);
  });

  it('returns 401 without a bearer token (auth contract preserved)', async () => {
    const res = await request(app)
      .post('/api/ai/saraswati')
      .set('accept', 'application/json')
      .send({ query: 'status check' });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/Authentication required/);
  });

  it('still answers a trainee JSON request (positive control)', async () => {
    const res = await request(app)
      .post('/api/ai/saraswati')
      .set('accept', 'application/json')
      .set('authorization', `Bearer ${mintToken('trainee', 'W13-SAR-TRN')}`)
      .send({ query: 'status check' });
    expect(res.status).toBe(200);
    expect(res.body.proxy).toBe(true);
    expect(res.body.answer).toContain('status check');
  });
});
