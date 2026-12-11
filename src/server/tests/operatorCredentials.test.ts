/**
 * D-03/D-04: per-identity credential registry + token revocation + per-IP
 * mint budget.
 *
 * D-03 was: the registration secret was ONE global credential — any holder
 * could mint a token for ANY operatorId with ANY privileged role. The fix:
 * registered identities authenticate with their OWN server-generated
 * credential (hashed at rest, rotatable, revocable); the shared secret only
 * bootstraps unregistered names. D-04 was: free trainee mints let one caller
 * rotate identities and bypass every per-operator budget — the fix keys a
 * per-IP mint budget on the request address.
 *
 * ORBITDECK_DATA_DIR is pointed at a temp dir BEFORE the server import so the
 * registry persists into the sandbox, never the real ./data.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jwt from 'jsonwebtoken';

const dataDir = mkdtempSync(join(tmpdir(), 'orbitdeck-creds-'));
process.env.ORBITDECK_DATA_DIR = dataDir;
process.env.TOKEN_REGISTRATION_SECRET = 'test-bootstrap-secret';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'test-jwt-secret-for-unit-tests';

type TestExports = Record<string, any>;
let t: TestExports;
let httpServer: import('http').Server;
let baseUrl = '';
let credentialsMod: typeof import('../src/persistence.js');

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  t = mod.__test__;
  credentialsMod = await import('../src/persistence.js');
  httpServer = t.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  t.io.close();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  // Both per-case budgets (the D-04 mint limiter AND the legacy express
  // authRateLimit) are file-global while every request here shares the
  // loopback IP — wipe them so each case starts from a clean slate.
  // SEC audit #2: the per-operatorId failure-backoff map is file-global too;
  // reset it so backoff delays recorded by one case cannot leak into the next.
  t.tokenMintRateLimiter.clear();
  t.resetAuthRateLimitForTest();
  t.resetAuthFailureBackoffForTest();
});

const BOOT = { registrationSecret: 'test-bootstrap-secret' };
const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

describe('D-03 bootstrap (shared secret, unregistered names)', () => {
  it('still issues a privileged token for an UNREGISTERED name with the secret', async () => {
    const { status, json } = await post('/api/auth/token', { operatorId: 'OP-BOOT-INST', role: 'instructor', ...BOOT });
    expect(status).toBe(200);
    expect(json.role).toBe('instructor');
    const decoded = jwt.decode(json.token) as { jti?: string };
    expect(typeof decoded.jti).toBe('string'); // D-03: every token carries a revocable id
  });

  it('rejects privileged requests with no secret when nothing is configured — fail closed untouched', async () => {
    // SEC audit #1: the refusal body is generic — it must not reveal that the
    // server lacks a registration secret (that detail stays in the server log).
    // NOTE: this suite runs with TOKEN_REGISTRATION_SECRET set, so this case
    // actually exercises the invalid-registration-secret branch; the
    // not-configured branch shares the same generic body by construction.
    const { status, json } = await post('/api/auth/token', { operatorId: 'OP-NOAUTH', role: 'instructor' });
    expect(status).toBe(403);
    expect(json).toEqual({ error: 'Invalid credentials' });
  });
});

describe('D-03 register → per-identity credential', () => {
  it('registers via bootstrap secret, returns the credential ONCE and stores only its hash', async () => {
    const { status, json } = await post(
      '/api/auth/register',
      { operatorId: 'OP-CRED-INST', role: 'instructor' },
      { 'x-registration-secret': 'test-bootstrap-secret' },
    );
    expect(status).toBe(201);
    expect(json.credential).toMatch(/^cred-[0-9a-f]{32,64}$/);

    const registry = await credentialsMod.loadOperatorCredentials();
    expect(registry?.['OP-CRED-INST']).toBeDefined();
    expect(registry!['OP-CRED-INST'].credentialHash).not.toBe(json.credential);
    expect(JSON.stringify(registry)).not.toContain(json.credential); // hash only at rest
    expect(existsSync(join(dataDir, 'credentials.json'))).toBe(true);
  });

  it('once registered, the shared secret no longer works but the credential does', async () => {
    // register first
    const reg = await post(
      '/api/auth/register',
      { operatorId: 'OP-CRED-2', role: 'instructor' },
      { 'x-registration-secret': 'test-bootstrap-secret' },
    );
    expect(reg.status).toBe(201);

    const viaSecret = await post('/api/auth/token', { operatorId: 'OP-CRED-2', role: 'instructor', ...BOOT });
    expect(viaSecret.status).toBe(403);

    const badCred = await post('/api/auth/token', { operatorId: 'OP-CRED-2', role: 'instructor', credential: 'cred-' + '0'.repeat(40) });
    expect(badCred.status).toBe(403);

    const good = await post('/api/auth/token', { operatorId: 'OP-CRED-2', role: 'instructor', credential: reg.json.credential });
    expect(good.status).toBe(200);
    expect(jwt.decode(good.json.token)).toMatchObject({ operatorId: 'OP-CRED-2', role: 'instructor' });
  });

  it('a registered identity cannot mint a DIFFERENT privileged role', async () => {
    const reg = await post(
      '/api/auth/register',
      { operatorId: 'OP-CRED-ROLE', role: 'instructor' },
      { 'x-registration-secret': 'test-bootstrap-secret' },
    );
    expect(reg.status).toBe(201);
    const credential = String(reg.json.credential);
    const stored = await credentialsMod.loadOperatorCredentials();
    expect(stored!['OP-CRED-ROLE'].role).toBe('instructor');

    // Control 1 - a wrong credential is refused. This was the ONLY 403 this
    // test used to assert, and it is produced by the CREDENTIAL check, which
    // sits ABOVE the role comparison: it never reached the branch the test is
    // named for. SEC audit #1: the body is generic now, so the control asserts
    // only the refusal shape; the role-branch proof is Control 2 below.
    const wrongCred = await post('/api/auth/token', {
      operatorId: 'OP-CRED-ROLE', role: 'observer', credential: 'irrelevant',
    });
    expect(wrongCred.status).toBe(403);
    expect(wrongCred.json).toEqual({ error: 'Invalid credentials' });

    // Control 2 - the branch this test is NAMED for. Holding the REAL, correct
    // credential for an identity registered as `instructor`, the holder must not
    // be able to re-mint itself into a DIFFERENT privileged role. Only the
    // server's role-mismatch guard (entry.role !== requestedRole) can turn this
    // into a 403; with that guard removed this mint answers 200 with
    // role: 'observer' and a working token. (SEC audit #1: the 403 body no
    // longer names the roles — the status + the passing own-role control below
    // are what pin this branch now.)
    const mint = await post('/api/auth/token', {
      operatorId: 'OP-CRED-ROLE', role: 'observer', credential,
    });
    expect(mint.status).toBe(403);
    expect(mint.json).toEqual({ error: 'Invalid credentials' });
    expect(mint.json.token).toBeUndefined();

    // The refusal is ROLE-specific, not credential-specific: the same holder
    // minting its OWN registered role still works, so the 403 above cannot be
    // explained by the credential being rejected.
    const own = await post('/api/auth/token', {
      operatorId: 'OP-CRED-ROLE', role: 'instructor', credential,
    });
    expect(own.status).toBe(200);
    expect(jwt.decode(own.json.token)).toMatchObject({ operatorId: 'OP-CRED-ROLE', role: 'instructor' });
  });
});

describe('D-03 rotation + revocation', () => {
  let credential: string;
  beforeAll(async () => {
    const reg = await post(
      '/api/auth/register',
      { operatorId: 'OP-ROT', role: 'instructor' },
      { 'x-registration-secret': 'test-bootstrap-secret' },
    );
    credential = reg.json.credential;
  });

  it('rotation needs an instructor JWT, not the bootstrap secret', async () => {
    const noJwt = await post('/api/auth/register', { operatorId: 'OP-ROT', role: 'instructor' }, { 'x-registration-secret': 'test-bootstrap-secret' });
    expect(noJwt.status).toBe(403);

    const mint = await post('/api/auth/token', { operatorId: 'OP-ROT', role: 'instructor', credential });
    expect(mint.status).toBe(200);
    const rotated = await post('/api/auth/register', { operatorId: 'OP-ROT', role: 'instructor' }, bearer(mint.json.token));
    expect(rotated.status).toBe(200);
    expect(rotated.json.rotated).toBe(true);

    const oldCred = await post('/api/auth/token', { operatorId: 'OP-ROT', role: 'instructor', credential });
    expect(oldCred.status).toBe(403);
    const newCred = await post('/api/auth/token', { operatorId: 'OP-ROT', role: 'instructor', credential: rotated.json.credential });
    expect(newCred.status).toBe(200);
    credential = rotated.json.credential;
  });

  it('revoking a jti kills the live token while other tokens keep working', async () => {
    const victim = await post('/api/auth/token', { operatorId: 'OP-ROT', role: 'instructor', credential });
    const survivor = await post('/api/auth/token', { operatorId: 'OP-ROT', role: 'instructor', credential });
    const victimJti = (jwt.decode(victim.json.token) as { jti: string }).jti;

    // authed route: room creation requires an instructor token
    const before = await post('/api/rooms', { roomId: 'ROOM-CRED-V1' }, bearer(victim.json.token));
    expect(before.status).toBe(201);

    const revoke = await post('/api/auth/revoke', { jti: victimJti }, bearer(survivor.json.token));
    expect(revoke.status).toBe(200);
    expect(revoke.json.tokenRevoked).toBe(true);

    const after = await post('/api/rooms', { roomId: 'ROOM-CRED-V2' }, bearer(victim.json.token));
    expect(after.status).toBe(401);
    const survivorAfter = await post('/api/rooms', { roomId: 'ROOM-CRED-V3' }, bearer(survivor.json.token));
    expect(survivorAfter.status).toBe(201);
  });

  it('revoking an identity blocks future mints', async () => {
    const auth = await post('/api/auth/token', { operatorId: 'OP-ROT', role: 'instructor', credential });
    const revoke = await post('/api/auth/revoke', { operatorId: 'OP-ROT' }, bearer(auth.json.token));
    expect(revoke.status).toBe(200);
    expect(revoke.json.operatorIdRevoked).toBe(true);
    const mint = await post('/api/auth/token', { operatorId: 'OP-ROT', role: 'instructor', credential });
    expect(mint.status).toBe(403);
    expect(mint.json).toEqual({ error: 'Invalid credentials' });
  });

  it('revocation requires an instructor token', async () => {
    const anon = await post('/api/auth/revoke', { operatorId: 'OP-ROT' });
    expect(anon.status).toBe(401);
  });

  it('WAVE-4: rotation does NOT silently un-revoke a revoked identity', async () => {
    // The register handler wrote `revokedAt: undefined` on every rotation, so
    // rotating a credential CLEARED its revocation — an operator an instructor
    // had deliberately disabled could re-enable themselves with one call.
    // Revocation is a separate decision made only through /api/auth/revoke.
    const fresh = await post(
      '/api/auth/register',
      { operatorId: 'OP-UNREVOKE', role: 'instructor' },
      { 'x-registration-secret': 'test-bootstrap-secret' },
    );
    expect(fresh.status).toBe(201);
    const cred2 = String(fresh.json.credential);

    const auth = await post('/api/auth/token', { operatorId: 'OP-UNREVOKE', role: 'instructor', credential: cred2 });
    expect(auth.status).toBe(200);
    const revoke = await post('/api/auth/revoke', { operatorId: 'OP-UNREVOKE' }, bearer(auth.json.token));
    expect(revoke.status).toBe(200);

    // The holder of the CURRENT credential rotates it (instructor JWT required).
    const rotate = await post(
      '/api/auth/register',
      { operatorId: 'OP-UNREVOKE', role: 'instructor' },
      bearer(auth.json.token),
    );
    expect(rotate.status).toBe(200);
    expect(rotate.json.revoked).toBe(true);

    // The new credential must still be refused — the identity stays revoked.
    const afterRotate = await post('/api/auth/token', {
      operatorId: 'OP-UNREVOKE', role: 'instructor', credential: String(rotate.json.credential),
    });
    expect(afterRotate.status).toBe(403);
    expect(afterRotate.json).toEqual({ error: 'Invalid credentials' });
  });
});

describe('D-04 per-IP mint budget', () => {
  it('caps token issuance at TOKEN_MINT_MAX per window per address', async () => {
    // WAVE-4: the cap moved 10 -> 120. At 10, the shipped classroom deployment
    // (trust proxy = 1, so 30 students behind one NAT share a key) locked out
    // students 11-30 for ten minutes. The KEY is unchanged and must stay
    // per-IP: a compound `ip|operatorId` key would hand one IP a fresh budget
    // per identity, re-introducing the identity-rotation bypass D-04 exists to
    // close. The distinct ids below are the regression test for that.
    const { __test__ } = await import('../src/server.js');
    __test__.tokenMintRateLimiter.clear();
    __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
    // The legacy express layer (20/min, same loopback key) is a BACKSTOP in
    // front of the mint budget and fires at request 21 — correct layering, so
    // reset it inside the loop to reach the mint budget under test.
    for (let i = 0; i < __test__.TOKEN_MINT_MAX; i++) {
      __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
      const { status } = await post('/api/auth/token', { role: 'trainee', operatorId: `OP-BUDGET-${i}` });
      expect(status, `mint ${i + 1}`).toBe(200);
    }
    const { status, json } = await post('/api/auth/token', { role: 'trainee', operatorId: 'OP-BUDGET-OVER' });
    expect(status).toBe(429);
    expect(String(json.error)).toMatch(/rate limited/i);
  });

  it('a malformed body is refunded and does not consume the shared budget', async () => {
    // The budget was charged BEFORE schema validation, so a burst of junk from
    // one NAT-shared address could burn the window and return 400/403 — the
    // client never learned it had been throttled.
    const { __test__ } = await import('../src/server.js');
    __test__.tokenMintRateLimiter.clear();
    __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
    for (let i = 0; i < 25; i++) {
      __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
      const { status } = await post('/api/auth/token', { role: 12345 });
      expect(status, `junk ${i + 1}`).toBe(400);
    }
    __test__.resetAuthRateLimitForTest(); __test__.resetGlobalRateLimitForTest();
    const ok = await post('/api/auth/token', { role: 'trainee', operatorId: 'OP-AFTER-JUNK' });
    expect(ok.status).toBe(200);
  });
});

// ─── SEC audit #1+#2: generic 403 + per-operatorId backoff ───────────────────
//
// #1: every privileged-mint refusal must be indistinguishable on the wire —
// same status, byte-identical body — whether the identity is unknown,
// revoked, minted at the wrong role, or carrying a bad credential/secret.
// #2: repeated failures against one operatorId must slow down exponentially
// (100ms × 2^(n-1), capped at 5s), and a successful mint resets that id.
describe('SEC audit: generic privileged-mint refusal + failure backoff', () => {
  async function registerInstructor(operatorId: string): Promise<string> {
    const reg = await post(
      '/api/auth/register',
      { operatorId, role: 'instructor' },
      { 'x-registration-secret': 'test-bootstrap-secret' },
    );
    expect(reg.status).toBe(201);
    return String(reg.json.credential);
  }

  const GENERIC_403 = { error: 'Invalid credentials' };

  it('answers byte-identical 403s across unknown / revoked / wrong-role / bad-secret / bad-credential', async () => {
    const cred = await registerInstructor('OP-SEC-GEN');
    const revokedCred = await registerInstructor('OP-SEC-REVOKED');
    const admin = await post('/api/auth/token', { operatorId: 'OP-SEC-REVOKED', role: 'instructor', credential: revokedCred });
    expect(admin.status).toBe(200);
    const revoke = await post('/api/auth/revoke', { operatorId: 'OP-SEC-REVOKED' }, bearer(admin.json.token));
    expect(revoke.status).toBe(200);

    const attempts: Array<[string, unknown]> = [
      // bad-credential: known id, wrong credential
      ['bad-credential', { operatorId: 'OP-SEC-GEN', role: 'instructor', credential: 'cred-' + '0'.repeat(40) }],
      // role-mismatch: correct credential, different privileged role
      ['role-mismatch', { operatorId: 'OP-SEC-GEN', role: 'observer', credential: cred }],
      // revoked: correct credential for a revoked identity
      ['revoked', { operatorId: 'OP-SEC-REVOKED', role: 'instructor', credential: revokedCred }],
      // invalid-registration-secret: unregistered id, wrong bootstrap secret
      ['bad-secret', { operatorId: 'OP-SEC-UNKNOWN', role: 'instructor', registrationSecret: 'wrong-secret' }],
      // unregistered id, no secret at all
      ['no-secret', { operatorId: 'OP-SEC-UNKNOWN-2', role: 'observer' }],
    ];

    const bodies: string[] = [];
    for (const [label, body] of attempts) {
      const res = await post('/api/auth/token', body);
      expect(res.status, label).toBe(403);
      expect(res.json, label).toEqual(GENERIC_403);
      expect(res.json.token, label).toBeUndefined();
      bodies.push(JSON.stringify(res.json));
    }
    // Byte-identity across every refusal reason — no enumeration oracle.
    expect(new Set(bodies).size).toBe(1);
  });

  it('backs off exponentially per operatorId, and a success clears the id', async () => {
    const cred = await registerInstructor('OP-SEC-BACKOFF');
    const bad = { operatorId: 'OP-SEC-BACKOFF', role: 'instructor', credential: 'cred-' + 'f'.repeat(40) };

    // Two failures: 100ms then 200ms delays are applied server-side.
    const t0 = Date.now();
    const f1 = await post('/api/auth/token', bad);
    const t1 = Date.now();
    expect(f1.status).toBe(403);
    expect(f1.json).toEqual(GENERIC_403);
    expect(t1 - t0).toBeGreaterThanOrEqual(90); // first failure: ~100ms backoff

    const t2 = Date.now();
    const f2 = await post('/api/auth/token', bad);
    const t3 = Date.now();
    expect(f2.status).toBe(403);
    expect(t3 - t2).toBeGreaterThanOrEqual(180); // second failure: ~200ms backoff

    // A different id is unaffected — backoff is per-operatorId, not per-IP: its
    // first failure pays only the BASE delay (~100ms), not OP-SEC-BACKOFF's
    // escalated ~200ms+ accumulated delay.
    const tOther0 = Date.now();
    const other = await post('/api/auth/token', { operatorId: 'OP-SEC-OTHER', role: 'instructor', registrationSecret: 'wrong' });
    const tOther1 = Date.now();
    expect(other.status).toBe(403);
    expect(tOther1 - tOther0).toBeGreaterThanOrEqual(90);
    expect(tOther1 - tOther0).toBeLessThan(180); // base delay only — no escalation carried over

    // Success clears the recorded failures for the id.
    const good = await post('/api/auth/token', { operatorId: 'OP-SEC-BACKOFF', role: 'instructor', credential: cred });
    expect(good.status).toBe(200);

    // The next failure starts again at the base delay (proves the clear).
    const t4 = Date.now();
    const f3 = await post('/api/auth/token', bad);
    const t5 = Date.now();
    expect(f3.status).toBe(403);
    expect(t5 - t4).toBeLessThan(180); // back to ~100ms, not the escalated ~400ms
    expect(t5 - t4).toBeGreaterThanOrEqual(90);
  });
});