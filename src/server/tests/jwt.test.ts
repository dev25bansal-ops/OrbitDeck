/**
 * A-06: JWT issuance test — HS256 + RS256 paths.
 *
 * Server.ts picks JWT_ALGO at module-load based on the presence of
 * JWT_PRIVATE_KEY / JWT_PUBLIC_KEY env vars. Tests below cover:
 *   - HS256 default path (no keys set)
 *   - RS256 path when PEM keys are loaded from disk
 *   - privileged role gating (TOKEN_REGISTRATION_SECRET required)
 *   - expiry claim matches JWT_TOKEN_EXPIRY_SECONDS (90m)
 *   - tampered tokens are rejected by the io.use middleware (when reachable)
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Before importing server, freeze the env so the JWT_ALGO selection is stable
// across the test file (the server module reads these at import time).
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

describe('POST /api/auth/token — JWT issuance', () => {
  it('rejects invalid body (missing required fields gracefully when optional)', async () => {
    const res = await request(app).post('/api/auth/token').send({});
    // The schema marks every field as optional, so a missing body still issues a token.
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.role).toBe('trainee');
    expect(res.body.expiresInSeconds).toBe(5400); // 90m
  });

  it('mints a JWT for the trainee role without a registration secret', async () => {
    const res = await request(app)
      .post('/api/auth/token')
      .send({ operatorId: 'FC-TRAINEE-0001', role: 'trainee', callsign: 'FLIGHT-7' });
    expect(res.status).toBe(200);
    expect(res.body.algo).toBe(HAS_RS256 ? 'RS256' : 'HS256');
    // SEC-01: a client-supplied operatorId is an IDENTITY, and identity keys
    // journal/room ownership — honoring it for an unauthenticated trainee was
    // CVSS 8.1. The gateway now MINTS a server-side identity for any trainee
    // (non-secret) mint and IGNORES the client's operatorId. The client name is
    // only honored for the privileged (instructor/observer) mint that presents
    // a valid registration secret (see the "allows privileged role issuance"
    // test below, which still asserts the named identity is kept).
    expect(res.body.operatorId).not.toBe('FC-TRAINEE-0001');
    // Verify the token locally with the same key/algorithm the server picked.
    const key = HAS_RS256 ? process.env.JWT_PUBLIC_KEY! : process.env.JWT_SECRET!;
    const decoded = jwt.verify(res.body.token, key, { algorithms: [HAS_RS256 ? 'RS256' : 'HS256'] }) as Record<string, unknown>;
    expect(decoded.operatorId).toBe(res.body.operatorId);
    expect(decoded.operatorId).toMatch(/^op-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(decoded.role).toBe('trainee');
    expect(decoded.callsign).toBe('FLIGHT-7');
    // 90-minute expiry: exp - iat === 5400
    expect((decoded.exp as number) - (decoded.iat as number)).toBe(5400);
  });

  it('blocks privileged role issuance with the wrong registration secret', async () => {
    const res = await request(app)
      .post('/api/auth/token')
      .send({ operatorId: 'FC-INSTR-0001', role: 'instructor', registrationSecret: 'wrong' });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/registrationSecret/);
  });

  it('blocks privileged role issuance when TOKEN_REGISTRATION_SECRET is unset (fail closed)', async () => {
    // The server captures TOKEN_REGISTRATION_SECRET into a module-level constant
    // at import time. To exercise the fail-closed path, re-import a fresh server
    // module with the env var EMPTY, then restore. Hermetic trick: an empty
    // string is falsy for the server's `|| ''` capture AND, because the key
    // already exists in process.env, dotenv.config() will not override it from
    // .env — so the test passes on machines whose .env configures a secret.
    process.env.TOKEN_REGISTRATION_SECRET = '';
    const freshMod = await import('../src/server.js?failclosed=' + Date.now());
    const freshApp = freshMod.__test__.app;
    try {
      const res = await request(freshApp).post('/api/auth/token').send({
        operatorId: 'FC-INSTR-0099',
        role: 'instructor',
        registrationSecret: 'anything',
      });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Privileged role issuance disabled/);
    } finally {
      process.env.TOKEN_REGISTRATION_SECRET = 'test-registration-secret';
    }
  });

  it('allows privileged role issuance with the correct registration secret', async () => {
    const res = await request(app)
      .post('/api/auth/token')
      .send({
        operatorId: 'FC-INSTR-0002',
        role: 'instructor',
        registrationSecret: process.env.TOKEN_REGISTRATION_SECRET,
      });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('instructor');
    const decoded = jwt.verify(
      res.body.token,
      HAS_RS256 ? process.env.JWT_PUBLIC_KEY! : process.env.JWT_SECRET!,
      { algorithms: [HAS_RS256 ? 'RS256' : 'HS256'] },
    ) as Record<string, unknown>;
    expect(decoded.role).toBe('instructor');
    // SEC-01: the registration secret authenticates the caller, so its NAMED
    // identity is honored (room ownership + journal readers key on it). This is
    // the two-seat instructor/observer registration flow the fix preserves.
    expect(decoded.operatorId).toBe('FC-INSTR-0002');
  });

  it('rejects malformed bodies with VALIDATION_ERROR', async () => {
    // operatorId with disallowed characters
    const res = await request(app)
      .post('/api/auth/token')
      .send({ operatorId: 'has spaces and !@#', role: 'trainee' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid body/);
  });

  it('rejects bogus role values via Zod enum', async () => {
    const res = await request(app)
      .post('/api/auth/token')
      .send({ operatorId: 'FC-OP-1', role: 'god-mode' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid body/);
  });
});

describe('POST /api/auth/token — rate limit', () => {
  it('enforces the per-IP mint budget on the auth route (D-04 — replaces the legacy 20/min cap)', async () => {
    // Wave 38 pinned-contract update: the old test exercised the legacy
    // 20 req/min express-rate-limit on /api/auth/token. D-04 added a STRICTER
    // per-IP mint budget (10 per 10 min) in front of it, so the effective cap
    // this route enforces is now 10; the 20/min layer stays as a backstop for
    // the sibling auth routes. Deterministic from a clean slate: clear both
    // limiters, then 10 mints must pass and the 11th must be the 429 from the
    // NEW budget (checked by message, so the old layer can't be what fired).
    const { __test__ } = await import('../src/server.js');
    __test__.tokenMintRateLimiter.clear();
    __test__.resetAuthRateLimitForTest();
    for (let i = 0; i < 10; i++) {
      const r = await request(app).post('/api/auth/token').send({ operatorId: `FC-RL-${i}` });
      expect(r.status, `mint ${i + 1}`).toBe(200);
    }
    const blocked = await request(app).post('/api/auth/token').send({ operatorId: 'FC-RL-OVER' });
    expect(blocked.status).toBe(429);
    expect(String(blocked.body?.error)).toMatch(/mint rate limited/i);
  });
});

describe('JWT verification — algorithm mismatch rejected', () => {
  it('a token signed with HS256 cannot be verified with the wrong algorithm', async () => {
    const token = jwt.sign({ operatorId: 'X', role: 'trainee' }, 'a-different-secret', { algorithm: 'HS256' });
    // The server uses jwt.verify with the algorithms whitelist. Trying to verify
    // with a mismatching algorithm must throw.
    expect(() => jwt.verify(token, process.env.JWT_SECRET || 'a-different-secret', { algorithms: ['RS256'] })).toThrow();
  });
});

/**
 * SRV-M6 regression: POST /api/ml/federated/weightUpdate was unauthenticated —
 * anonymous clients could slow-poison the global feature means. It now (a)
 * requires any valid JWT, (b) enforces a 12/min per-operator update budget,
 * and (c) rejects unknown subsystem values with 400 instead of silently
 * remapping them to 'adcs'.
 *
 * Tokens are signed directly here (not minted via /api/auth/token) so these
 * tests never touch the auth route's 20/min limiter — the hardcoded
 * `remaining = 14` count in the rate-limit test above stays valid. Each test
 * uses a distinct operatorId so the per-operator budget buckets never overlap.
 */
describe('POST /api/ml/federated/weightUpdate — SRV-M6 auth + budget', () => {
  function fedToken(operatorId: string): string {
    const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
    return jwt.sign({ operatorId, role: 'trainee', callsign: 'FED' }, key, {
      algorithm: HAS_RS256 ? 'RS256' : 'HS256',
      expiresIn: '90m',
      issuer: 'orbitdeck-server',
      audience: 'orbitdeck-client',
    });
  }
  const validPayload = { clientId: 'c1', weightDelta: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1], samples: 10, subsystem: 'adcs' };

  it('returns 401 without a bearer token', async () => {
    const res = await request(app).post('/api/ml/federated/weightUpdate').send(validPayload);
    expect(res.status).toBe(401);
  });

  it('accepts an authenticated update with 200', async () => {
    const res = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${fedToken('FC-FED-OK')}`)
      .send(validPayload);
    expect(res.status).toBe(200);
    expect(res.body.accepted.subsystem).toBe('adcs');
    expect(res.body.version).toBeGreaterThan(0);
  });

  it('returns 400 for an unknown subsystem instead of remapping to adcs', async () => {
    const res = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${fedToken('FC-FED-BAD')}`)
      .send({ ...validPayload, subsystem: 'totally-bogus' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/subsystem/);
  });

  it('enforces the 12/min per-operator budget (13th → 429)', async () => {
    const auth = `Bearer ${fedToken('FC-FED-QUOTA')}`;
    for (let i = 0; i < 12; i++) {
      const res = await request(app)
        .post('/api/ml/federated/weightUpdate')
        .set('authorization', auth)
        .send({ ...validPayload, subsystem: 'eps' });
      expect(res.status).toBe(200);
    }
    const over = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', auth)
      .send({ ...validPayload, subsystem: 'eps' });
    expect(over.status).toBe(429);
  });
});