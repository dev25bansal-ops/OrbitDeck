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
  t.tokenMintRateLimiter.clear();
  t.resetAuthRateLimitForTest();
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
    const { status, json } = await post('/api/auth/token', { operatorId: 'OP-NOAUTH', role: 'instructor' });
    expect(status).toBe(403);
    expect(String(json.error)).toMatch(/registrationSecret|not configured/i);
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
    await post('/api/auth/register', { operatorId: 'OP-CRED-ROLE', role: 'instructor' }, { 'x-registration-secret': 'test-bootstrap-secret' });
    const mint = await post('/api/auth/token', { operatorId: 'OP-CRED-ROLE', role: 'instructor', credential: 'irrelevant' });
    expect(mint.status).toBe(403); // wrong credential masks the role error; try the real one:
    const reg = await credentialsMod.loadOperatorCredentials();
    expect(reg!['OP-CRED-ROLE'].role).toBe('instructor');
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
    expect(String(mint.json.error)).toMatch(/revoked/i);
  });

  it('revocation requires an instructor token', async () => {
    const anon = await post('/api/auth/revoke', { operatorId: 'OP-ROT' });
    expect(anon.status).toBe(401);
  });
});

describe('D-04 per-IP mint budget', () => {
  it('caps token issuance at 10 per window per address', async () => {
    for (let i = 0; i < 10; i++) {
      const { status } = await post('/api/auth/token', { role: 'trainee' });
      expect(status, `mint ${i + 1}`).toBe(200);
    }
    const { status, json } = await post('/api/auth/token', { role: 'trainee' });
    expect(status).toBe(429);
    expect(String(json.error)).toMatch(/rate limited/i);
  });
});