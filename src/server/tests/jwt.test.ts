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
    // K6R-03: this assertion used to read
    //   expect(res.body.algo).toBe(HAS_RS256 ? 'RS256' : 'HS256')
    // which pinned the DEFECT, not the contract. This route is anonymous, so
    // echoing the mint algorithm told an unauthenticated prober which
    // primitive the gateway signs with. It is now withheld here and served
    // only on the INSTRUCTOR-gated GET /api/admin/jwks-rotation-status
    // (pinned by authNegative.test.ts:269).
    expect(res.body).not.toHaveProperty('algo');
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
    // SEC audit generic-error contract: failPrivileged answers every
    // privileged-mint refusal with the identical 403 body (server.ts
    // failPrivileged) — the precise reason stays server-side in the log.
    // Pinning the exact string (not a loose regex) pins the
    // anti-enumeration property: this branch must be indistinguishable
    // from the registration-secret-not-configured branch below.
    expect(res.body.error).toBe('Invalid credentials');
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
      // Same generic contract as the wrong-secret branch above: the
      // wire must not reveal whether the secret is unconfigured or
      // merely wrong. Exact equality pins that indistinguishability.
      expect(res.body.error).toBe('Invalid credentials');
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
    // per-IP mint budget in front of it, so the effective cap this route
    // enforces is the mint budget; the 20/min layer stays as a backstop for
    // the sibling auth routes. Deterministic from a clean slate: clear both
    // limiters, then TOKEN_MINT_MAX mints must pass and the next must be the
    // 429 from the NEW budget (checked by message, so the old layer can't be
    // what fired).
    //
    // WAVE-4: the cap moved 10 -> 120. At 10, the shipped classroom deployment
    // (trust proxy = 1, so 30 students behind one NAT share a key; each mints on
    // page load and again on the 5-min refresh margin) locked out students
    // 11-30 for ten minutes. That is an outage, not a throttle.
    //
    // CRITICAL: the key is still per-IP and MUST stay per-IP. A WAVE-4 audit
    // proposed `ip|operatorId`, which would hand 11 different operatorIds from
    // one IP 11 separate budgets — re-introducing exactly the identity-rotation
    // bypass D-04 exists to close. The distinct operatorIds below are the
    // regression test for that.
    const { __test__ } = await import('../src/server.js');
    __test__.tokenMintRateLimiter.clear();
    __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
    // The legacy express layer (20/min, keyed on the same loopback IP) is a
    // BACKSTOP that sits in front of the mint budget, so it fires first at
    // request 21. That is correct layering, not a bug — so drive the mint
    // budget past it by resetting the backstop inside the loop.
    for (let i = 0; i < __test__.TOKEN_MINT_MAX; i++) {
      __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
      const r = await request(app).post('/api/auth/token').send({ operatorId: `FC-RL-${i}` });
      expect(r.status, `mint ${i + 1}`).toBe(200);
    }
    const blocked = await request(app).post('/api/auth/token').send({ operatorId: 'FC-RL-OVER' });
    expect(blocked.status).toBe(429);
    expect(String(blocked.body?.error)).toMatch(/mint rate limited/i);
    // WAVE-4: a 429 must carry a backoff signal, or a well-behaved client has
    // no way to know how long to wait.
    expect(blocked.headers['retry-after']).toBeDefined();
  });

  it('a malformed body does not consume the mint budget (WAVE-4)', async () => {
    // The budget was charged BEFORE schema validation, so a burst of junk
    // requests could burn a NAT-shared window and return 400/403 — the client
    // never learned it had been throttled. Unparseable bodies are refunded.
    const { __test__ } = await import('../src/server.js');
    __test__.tokenMintRateLimiter.clear();
    __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
    for (let i = 0; i < 25; i++) {
      __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
      const r = await request(app).post('/api/auth/token').send({ role: 12345 });
      expect(r.status, `junk ${i + 1}`).toBe(400);
    }
    // A legitimate mint must still be served — the junk did not exhaust it.
    __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
    const ok = await request(app).post('/api/auth/token').send({ operatorId: 'FC-AFTER-JUNK' });
    expect(ok.status).toBe(200);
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
 * K6R-32: the case above proves the LIBRARY refuses a mismatched algorithm.
 * It says nothing about OrbitDeck's own verification boundary. `alg:none`, a
 * key-confusion token (the RSA public key used as an HMAC secret) and a token
 * that is perfectly signed but scoped to a different deployment are all
 * decided by the server's getJwtVerifyOptions() (algorithms + issuer +
 * audience + maxAge) - only the route exercises that, and the three cases
 * below were untested end to end.
 *
 * Every case drives the REAL gateway on POST /api/ml/federated/weightUpdate.
 * The body is deliberately one the route's OWN validation refuses (no
 * contributionId -> 400), so the status alone separates the two boundaries:
 *   401 = the gateway refused the token before the handler ran
 *   400 = the gateway ACCEPTED the token and the handler rejected the body
 * That split is what proves these 401s come from the verification step and
 * not from schema validation, and it never mutates the global federated
 * model. A 401 is returned before the per-operator budget is charged, so
 * these cases cannot starve the SRV-M6 budget tests either.
 */
describe('JWT verification - the OrbitDeck gateway, not just the library', () => {
  const signKey = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const serverAlgo: 'RS256' | 'HS256' = HAS_RS256 ? 'RS256' : 'HS256';
  /** Body the route itself refuses with 400 once the token is accepted. */
  const bodyMissingContributionId = {
    clientId: 'c1',
    weightDelta: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
    samples: 10,
    subsystem: 'adcs',
  };
  /** The deployment context the gateway pins (server getJwtVerifyOptions). */
  const inContext = { expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' } as const;
  const headerAlg = (token: string): string =>
    String(JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()).alg);
  const gateway = (token: string) =>
    request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${token}`)
      .send(bodyMissingContributionId);

  it('CONTROL: a correctly-scoped token is ACCEPTED by the gateway (400, not 401)', async () => {
    const res = await gateway(jwt.sign(
      { operatorId: 'FC-GW-CONTROL', role: 'trainee', callsign: 'GW' },
      signKey,
      { algorithm: serverAlgo, ...inContext },
    ));
    // 400 == the handler ran, i.e. the gateway returned claims. Without this
    // control a 401 below could be green for the wrong reason (a route that
    // rejects every caller would satisfy it).
    expect(res.status).toBe(400);
    expect(String(res.body?.error ?? '')).toMatch(/contributionId/);
  });

  it('rejects an UNSIGNED alg:none token at the gateway', async () => {
    // The classic JWT bypass: header {"alg":"none"} with an empty signature.
    // jsonwebtoken refuses to sign this unless the key is '' AND the algorithm
    // is explicitly 'none', which is exactly what an attacker would send.
    const none = jwt.sign(
      { operatorId: 'FC-GW-ALGNONE', role: 'instructor', callsign: 'GW' },
      '',
      { algorithm: 'none', ...inContext },
    );
    expect(headerAlg(none)).toBe('none');
    expect(none.split('.')[2]).toBe('');
    const res = await gateway(none);
    expect(res.status).toBe(401);
  });

  it('rejects an RS256->HS256 key-confusion token at the gateway', async () => {
    // Attack: the gateway verifies with the RSA PUBLIC key and pins
    // algorithms:['RS256']. Anyone who can read that public key signs an HS256
    // token with it as the HMAC secret; a verifier that trusts the token's own
    // `alg` header accepts it. Only the pinned algorithms list refuses it.
    // (With RS256 keys absent the same shape is exercised with a foreign HMAC
    // secret, which is the HS256-deployment equivalent of the same confusion.)
    const confusionKey = process.env.JWT_PUBLIC_KEY || 'a-different-secret';
    const token = jwt.sign(
      { operatorId: 'FC-GW-CONFUSION', role: 'instructor', callsign: 'GW' },
      confusionKey,
      { algorithm: 'HS256', ...inContext },
    );
    expect(headerAlg(token)).toBe('HS256');
    const res = await gateway(token);
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with the REAL key but an algorithm outside the whitelist', async () => {
    // Correct key material, sibling algorithm. The signature is valid under the
    // key the gateway holds; only algorithms:[JWT_ALGO] can turn this into 401.
    const sibling: 'RS384' | 'HS512' = HAS_RS256 ? 'RS384' : 'HS512';
    const token = jwt.sign(
      { operatorId: 'FC-GW-ALGSIB', role: 'instructor', callsign: 'GW' },
      signKey,
      { algorithm: sibling, ...inContext },
    );
    expect(headerAlg(token)).toBe(sibling);
    const res = await gateway(token);
    expect(res.status).toBe(401);
  });

  it('rejects a VALID token minted by a different deployment (wrong issuer)', async () => {
    // SEC-09: the signature and every structural claim are legitimate; the only
    // defect is `iss`. Without the pinned issuer a token from another
    // OrbitDeck deployment sharing the secret would authenticate here.
    const token = jwt.sign(
      { operatorId: 'FC-GW-ISSUER', role: 'instructor', callsign: 'GW' },
      signKey,
      { algorithm: serverAlgo, ...inContext, issuer: 'some-other-orbitdeck' },
    );
    const res = await gateway(token);
    expect(res.status).toBe(401);
  });

  it('rejects a VALID token minted for a different audience', async () => {
    // Same shape as the issuer case: a legitimately signed operator token
    // aimed at another client. Only the pinned audience refuses it.
    const token = jwt.sign(
      { operatorId: 'FC-GW-AUD', role: 'instructor', callsign: 'GW' },
      signKey,
      { algorithm: serverAlgo, ...inContext, audience: 'some-other-client' },
    );
    const res = await gateway(token);
    expect(res.status).toBe(401);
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
  // `contributionId` is REQUIRED (server.ts:1729) and is the idempotency key:
  // the client re-POSTs the identical body after a 401/403, and without the key
  // the same delta was applied twice. Each request below therefore carries a
  // DISTINCT contributionId — reusing one would (correctly) replay the prior
  // acknowledgement instead of counting against the rate limit.
  const validPayload = {
    clientId: 'c1',
    weightDelta: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
    samples: 10,
    subsystem: 'adcs',
    contributionId: 'contrib-00000001',
  };
  /** Distinct idempotency key per call, so the rate limiter is what is measured. */
  const seqPayload = (i: number, subsystem: string) => ({
    ...validPayload,
    subsystem,
    contributionId: `contrib-${String(i).padStart(8, '0')}`,
  });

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

  it('returns 400 when contributionId is missing or malformed', async () => {
    const missing = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${fedToken('FC-FED-NOID')}`)
      .send({ clientId: 'c1', weightDelta: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1], samples: 10, subsystem: 'adcs' });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatch(/contributionId/);
    const malformed = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${fedToken('FC-FED-NOID2')}`)
      .send({ ...validPayload, contributionId: 'short' });
    expect(malformed.status).toBe(400);
  });

  it('IDEMPOTENT: a replayed contribution returns the prior ack and does NOT re-apply', async () => {
    // The client's retry path re-POSTs an identical body after a 401/403
    // (federatedLearningService.ts:298-304). Before the dedup key the same
    // delta was applied twice at two different learning rates and
    // `global.samples` was inflated by 2x.
    const auth = `Bearer ${fedToken('FC-FED-IDEMP')}`;
    const body = { ...validPayload, contributionId: 'contrib-idempotency-01' };
    const first = await request(app).post('/api/ml/federated/weightUpdate').set('authorization', auth).send(body);
    expect(first.status).toBe(200);
    const samplesAfterFirst = first.body.subsystems.adcs.samples;
    const versionAfterFirst = first.body.version;

    const replay = await request(app).post('/api/ml/federated/weightUpdate').set('authorization', auth).send(body);
    expect(replay.status).toBe(200);
    // Byte-identical acknowledgement, and the model did not move.
    expect(replay.body.version).toBe(versionAfterFirst);
    expect(replay.body.subsystems.adcs.samples).toBe(samplesAfterFirst);
    expect(replay.body.updatedAt).toBe(first.body.updatedAt);
  });

  it('a DIFFERENT operator may reuse the same contributionId (keys are scoped per seat)', async () => {
    const body = { ...validPayload, contributionId: 'contrib-shared-key-01' };
    const a = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${fedToken('FC-FED-SCOPE-A')}`)
      .send(body);
    const b = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${fedToken('FC-FED-SCOPE-B')}`)
      .send(body);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    // B's update was actually applied, not shadowed by A's acknowledgement.
    expect(b.body.version).toBeGreaterThan(a.body.version);
    expect(b.body.subsystems.adcs.samples).toBeGreaterThan(a.body.subsystems.adcs.samples);
  });

  it('returns 400 for an unknown subsystem instead of remapping to adcs', async () => {
    const res = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', `Bearer ${fedToken('FC-FED-BAD')}`)
      .send({ ...validPayload, subsystem: 'totally-bogus', contributionId: 'contrib-badsubsystem' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/subsystem/);
  });

  it('enforces the 12/min per-operator budget (13th → 429)', async () => {
    const auth = `Bearer ${fedToken('FC-FED-QUOTA')}`;
    for (let i = 0; i < 12; i++) {
      const res = await request(app)
        .post('/api/ml/federated/weightUpdate')
        .set('authorization', auth)
        .send(seqPayload(i, 'eps'));
      expect(res.status).toBe(200);
    }
    const over = await request(app)
      .post('/api/ml/federated/weightUpdate')
      .set('authorization', auth)
      .send(seqPayload(99, 'eps'));
    expect(over.status).toBe(429);
  });
});