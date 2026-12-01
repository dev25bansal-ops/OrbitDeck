/**
 * F5 — POST /api/auth/token must sign through auth.ts's single source
 * (`signMissionToken()`), not by re-deriving the signing key inline.
 *
 * WHY THIS EXISTS. The mint route used to compute
 *   const key = JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY ? JWT_PRIVATE_KEY : JWT_SECRET;
 * inline (server.ts:2349), a SECOND copy of the rule that auth.ts's SEC-09
 * extraction exists to keep in exactly one place (`getJwtSignKey()` /
 * `signMissionToken()`). Both copies agree today, so the drift is invisible at
 * runtime: a future key-material change in one path (e.g. rotating to a new
 * env var name, or a KMS-backed key) would silently 401 every minted token,
 * and the failure would look like a clock problem. The SOURCE GUARD below
 * makes the drift observable: it fails on the pre-fix inline code.
 *
 * Three pins, in the order they matter:
 *   1. CLAIMS SHAPE (characterization): a minted token carries exactly the
 *      claims it always did — operatorId/role/callsign plus the library's
 *      jti/iat/exp/iss/aud — and nothing else. The refactor must not move a
 *      single claim. (Pinned before the refactor; asserted again after.)
 *   2. ROUND-TRIP: a token minted through the REAL route verifies against the
 *      server's own verifier (getJwtVerifyKey + getJwtVerifyOptions) and
 *      authenticates on a real authenticated route. Pre-fix this passes — that
 *      is why the drift is invisible — so it is a regression pin, not the red
 *      evidence; the guard is the red evidence.
 *   3. SOURCE GUARD: the mint region of server.ts delegates to
 *      signMissionToken() and does not inline `JWT_ALGO ===` key selection.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Freeze the env BEFORE importing server/auth — the algorithm is a
// module-load decision (same pattern as jwt.test.ts).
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

import {
  getJwtVerifyKey,
  getJwtVerifyOptions,
  verifyAuthHeader,
  JWT_ISSUER,
  JWT_AUDIENCE,
  JWT_TOKEN_EXPIRY_SECONDS,
} from '../src/auth.js';

let request: typeof import('supertest').default;
let app: import('express').Express;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
  // D-04: start from a clean mint budget (suites share the loopback IP).
  mod.__test__.tokenMintRateLimiter.clear();
  mod.__test__.resetAuthRateLimitForTest();
  mod.__test__.resetGlobalRateLimitForTest();
});

/** Decode WITHOUT verifying — the claims-shape pin is about the payload. */
function decodeClaims(token: string): Record<string, unknown> {
  const decoded = jwt.decode(token);
  if (!decoded || typeof decoded === 'string') throw new Error('minted token did not decode to a payload');
  return decoded as Record<string, unknown>;
}

/** The exact claim set the mint route has always produced (pre-refactor). */
const MINT_CLAIM_KEYS = ['aud', 'callsign', 'exp', 'iat', 'iss', 'jti', 'operatorId', 'role'];

describe('F5 — claims shape of a minted token (characterization, must not move)', () => {
  it('an anonymous trainee mint carries EXACTLY the historical claim set', async () => {
    const res = await request(app)
      .post('/api/auth/token')
      .send({ operatorId: 'F5-TRAINEE-SPOOF', role: 'trainee', callsign: 'F5-1' });
    expect(res.status).toBe(200);

    const claims = decodeClaims(res.body.token);
    // Exact key set — no accountId, no extras, nothing dropped. `accountId`
    // being ABSENT (not null) is part of the contract: signMissionToken sets
    // it only when there is one, because `accountId: undefined` would
    // serialise as null and change the token body.
    expect(Object.keys(claims).sort()).toEqual(MINT_CLAIM_KEYS);
    expect(claims).not.toHaveProperty('accountId');

    // SEC-01: an unauthenticated trainee gets a server-minted identity…
    expect(claims.operatorId).toMatch(/^op-[0-9a-f-]{36}$/);
    expect(claims.operatorId).toBe(res.body.operatorId);
    // …and the callsign the client supplied is honored.
    expect(claims.callsign).toBe('F5-1');
    expect(claims.role).toBe('trainee');
    // Fresh, unique jti per mint.
    expect(String(claims.jti)).toMatch(/^[0-9a-f-]{36}$/);
    // SEC-09 deployment context + the 90-minute lifetime.
    expect(claims.iss).toBe(JWT_ISSUER);
    expect(claims.aud).toBe(JWT_AUDIENCE);
    expect((claims.exp as number) - (claims.iat as number)).toBe(JWT_TOKEN_EXPIRY_SECONDS);
    expect(res.body.expiresInSeconds).toBe(JWT_TOKEN_EXPIRY_SECONDS);
  });

  it('a secret-authenticated instructor mint keeps the NAMED identity and the same claim set', async () => {
    const res = await request(app)
      .post('/api/auth/token')
      .send({
        operatorId: 'F5-INSTR-1',
        role: 'instructor',
        callsign: 'F5-LEAD',
        registrationSecret: process.env.TOKEN_REGISTRATION_SECRET,
      });
    expect(res.status).toBe(200);

    const claims = decodeClaims(res.body.token);
    expect(Object.keys(claims).sort()).toEqual(MINT_CLAIM_KEYS);
    expect(claims.operatorId).toBe('F5-INSTR-1');
    expect(claims.role).toBe('instructor');
    expect(claims.callsign).toBe('F5-LEAD');
  });
});

describe('F5 — round-trip: a route-minted token passes the server\'s own verifier', () => {
  it('verifies against getJwtVerifyKey() + getJwtVerifyOptions()', async () => {
    const res = await request(app).post('/api/auth/token').send({ role: 'trainee', callsign: 'F5-RT' });
    expect(res.status).toBe(200);
    // The exact pair the socket handshake and verifyToken use. If the mint
    // ever signed with different key material or options, this throws.
    const decoded = jwt.verify(res.body.token, getJwtVerifyKey(), getJwtVerifyOptions()) as Record<string, unknown>;
    expect(decoded.operatorId).toBe(res.body.operatorId);
    expect(decoded.callsign).toBe('F5-RT');
  });

  it('passes verifyAuthHeader() — the server middleware helper', async () => {
    const res = await request(app).post('/api/auth/token').send({ role: 'trainee' });
    const claims = verifyAuthHeader(`Bearer ${res.body.token}`);
    expect(claims).not.toBeNull();
    expect(claims!.operatorId).toBe(res.body.operatorId);
    expect(claims!.role).toBe('trainee');
  });

  it('authenticates on a real authenticated route (400 from the handler, not 401 from the gateway)', async () => {
    const res = await request(app).post('/api/auth/token').send({ role: 'trainee' });
    // Same technique as jwt.test.ts: the body is one the route itself refuses
    // with 400 (no contributionId) BEFORE any state change, so 400 proves the
    // stream middleware ACCEPTED the token while 401 would prove it did not.
    const gateway = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${res.body.token}`)
      .send({ clientId: 'f5', weightDelta: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1], samples: 1, subsystem: 'adcs' });
    expect(gateway.status).toBe(400);
    expect(String(gateway.body?.error ?? '')).toMatch(/contributionId/);
  });
});

describe('F5 — source guard: the mint region delegates to the single source', () => {
  it('server.ts\'s mint route does not re-derive the signing key inline', () => {
    const serverSource = fs.readFileSync(path.resolve(__dirname, '../src/server.ts'), 'utf8');
    const start = serverSource.indexOf("app.post('/api/auth/token'");
    const end = serverSource.indexOf('D-03: per-identity credential lifecycle', start);
    expect(start, 'mint route not found in server.ts').toBeGreaterThan(-1);
    expect(end, 'end-of-route marker not found after the mint route').toBeGreaterThan(start);
    // Strip comments before inspecting: the guard is about CODE, and the
    // region's comments legitimately NAME the forbidden shapes to explain why
    // they were removed. Scanning prose would punish documenting the history.
    const mintRegion = serverSource
      .slice(start, end)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');

    // NEGATIVE FIRST (the red evidence on pre-fix code): no inline key
    // selection. This is the exact drift auth.ts's getJwtSignKey()/SEC-09
    // extraction exists to prevent — a second copy of
    // `JWT_ALGO === 'RS256' && …`. Ordered first so a re-introduction of the
    // drift is what the failure message names.
    expect(
      mintRegion,
      'mint route must not inline JWT_ALGO-based key selection — use signMissionToken()/getJwtSignKey()',
    ).not.toMatch(/JWT_ALGO\s*===/);

    // NEGATIVE: the route must not call jwt.sign directly either — sign
    // options, key and payload shape all belong to signMissionToken().
    expect(
      mintRegion,
      'mint route must not call jwt.sign() directly — delegate to signMissionToken()',
    ).not.toMatch(/jwt\.sign\(/);

    // POSITIVE: the route signs through auth.ts's single source. A failure
    // here means the delegation was removed.
    expect(
      mintRegion,
      'mint route must sign via signMissionToken() from auth.ts',
    ).toMatch(/signMissionToken\(/);
  });
});
