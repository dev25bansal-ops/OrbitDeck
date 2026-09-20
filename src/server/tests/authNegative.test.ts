/**
 * W30: auth negative paths through the REAL server (socket.io handshake
 * middleware io.use in server.ts), plus the ALLOW_GUEST guest path.
 *
 * Covers:
 *   - connect without a token is rejected when ALLOW_GUEST=false (the
 *     tests/setup.ts default)
 *   - connect with an EXPIRED token is rejected
 *   - connect with a token signed by a DIFFERENT RSA keypair is rejected
 *   - connect with an HS256 token when the server runs RS256 is rejected
 *     (algorithm allowlist)
 *   - connect with a token missing required claims (role) is rejected
 *   - ALLOW_GUEST=true (cache-busted re-import, jwt.test.ts:86 pattern):
 *     an unauthenticated socket connects and is treated as a TRAINEE
 *     (it lands in traineeSocketIds, never the instructor seat)
 *
 * Env is frozen before importing server (server.ts picks JWT_ALGO at module
 * load); the repo ships keys/jwt_private.pem + jwt_public.pem → RS256.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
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

let serverUrl = '';
let io: import('socket.io').Server;
let httpServer: import('http').Server;
let _app: import('express').Express;
let srvMod: typeof import('../src/server.js');
const openSockets: ClientSocket[] = [];

function mintToken(payload: object, opts: { expiresIn?: string } = {}): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, {
    algorithm: algo as 'HS256' | 'RS256',
    expiresIn: opts.expiresIn ?? '90m',
    issuer: 'orbitdeck-server',
    audience: 'orbitdeck-client',
  });
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  srvMod = mod;
  _app = mod.__test__.app;
  io = mod.__test__.io;
  httpServer = mod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) {
    serverUrl = `http://127.0.0.1:${addr.port}`;
  }
});

afterAll(async () => {
  for (const s of openSockets) {
    try { s.disconnect(); } catch { /* already gone */ }
  }
  io.close();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

/** Attempt a handshake and resolve with the connect_error (reject if it connects). */
function expectConnectError(auth: Record<string, unknown>): Promise<Error> {
  return new Promise((resolve, reject) => {
    const sock = ioClient(serverUrl, {
      auth,
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
    });
    openSockets.push(sock);
    const t = setTimeout(() => reject(new Error('timed out without connect_error or connect')), 3000);
    sock.on('connect', () => {
      clearTimeout(t);
      sock.disconnect();
      reject(new Error('expected the handshake to be rejected, but the socket connected'));
    });
    sock.on('connect_error', (err) => {
      clearTimeout(t);
      sock.disconnect();
      resolve(err);
    });
  });
}

/** Successful handshake helper (used by the guest test). */
function connect(auth: Record<string, unknown>, baseUrl = serverUrl): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const sock = ioClient(baseUrl, {
      auth,
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
    });
    openSockets.push(sock);
    const t = setTimeout(() => reject(new Error('connect timeout')), 3000);
    sock.on('connect', () => { clearTimeout(t); resolve(sock); });
    sock.on('connect_error', (err) => { clearTimeout(t); reject(err); });
  });
}

function nextEvent<T = unknown>(sock: ClientSocket, event: string, timeoutMs = 2500): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    sock.once(event, (payload: T) => { clearTimeout(t); resolve(payload); });
  });
}

describe('socket handshake auth negatives (ALLOW_GUEST=false)', () => {
  it('rejects a connection with no token', async () => {
    const err = await expectConnectError({});
    expect(err.message).toMatch(/Authentication required: missing mission token/);
  });

  it('rejects a connection with an expired token', async () => {
    const expired = mintToken({ operatorId: 'FC-AUTH-EXPIRED', role: 'trainee', callsign: 'AE' }, { expiresIn: '-10s' });
    const err = await expectConnectError({ token: expired });
    expect(err.message).toMatch(/Authentication failed: Invalid mission token/);
  });

  it('rejects a token signed with a different RSA keypair', async () => {
    if (!HAS_RS256) return; // HS256 fallback covered by the missing-claims test below
    const { privateKey: rogueKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rogue = jwt.sign({ operatorId: 'FC-AUTH-ROGUE', role: 'instructor', callsign: 'AR' }, rogueKey.export({ type: 'pkcs1', format: 'pem' }).toString(), { algorithm: 'RS256', expiresIn: '90m' });
    const err = await expectConnectError({ token: rogue });
    expect(err.message).toMatch(/Authentication failed: Invalid mission token/);
  });

  it('rejects an HS256 token when the server verifies RS256 only', async () => {
    if (!HAS_RS256) return;
    const hs = jwt.sign({ operatorId: 'FC-AUTH-ALGO', role: 'trainee', callsign: 'AA' }, 'some-other-secret', { algorithm: 'HS256', expiresIn: '90m' });
    const err = await expectConnectError({ token: hs });
    expect(err.message).toMatch(/Authentication failed: Invalid mission token/);
  });

  it('rejects a well-signed token that is missing required claims (no role)', async () => {
    const claimsLess = mintToken({ operatorId: 'FC-AUTH-NOCLAIMS' });
    const err = await expectConnectError({ token: claimsLess });
    expect(err.message).toMatch(/Authentication failed: Invalid mission token/);
  });
});

describe('SEC-06 production guest configuration', () => {
  it('rejects production startup with guest access enabled', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ALLOW_GUEST', 'true');
    vi.stubEnv('ALLOWED_ORIGINS', 'http://localhost:5173');
    let freshMod: typeof import('../src/server.js') | undefined;
    try {
      // ORBITDECK_TEST prevents binding a port if the guard is missing.
      await expect(import('../src/server.js?productionGuestGuard').then((mod) => {
        freshMod = mod;
      })).rejects.toThrow('ALLOW_GUEST=true is forbidden in production');
    } finally {
      freshMod?.__test__.io.close();
      vi.unstubAllEnvs();
    }
  });
});

describe('ALLOW_GUEST=true guest path (cache-busted re-import)', () => {
  it('an unauthenticated socket connects and joins as a TRAINEE, never the instructor seat', async () => {
    process.env.ALLOW_GUEST = 'true';
    let freshMod: typeof import('../src/server.js') | null = null;
    let freshUrl = '';
    try {
      // jwt.test.ts:86 pattern — bust the module cache so server.ts re-reads
      // process.env.ALLOW_GUEST at import time.
      freshMod = (await import('../src/server.js?guest=' + Date.now())) as typeof import('../src/server.js');
      const freshServer = freshMod.__test__.server;
      await new Promise<void>((resolve) => freshServer.listen(0, '127.0.0.1', () => resolve()));
      const addr = freshServer.address();
      if (typeof addr !== 'object' || !addr) throw new Error('no address');
      freshUrl = `http://127.0.0.1:${addr.port}`;

      // Mint a room on the fresh app with an instructor token (same JWT env).
      const instructorToken = mintToken({ operatorId: 'FC-AUTH-GUEST-INST', role: 'instructor', callsign: 'GI' });
      const createRes = await fetch(`${freshUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${instructorToken}` },
        body: JSON.stringify({ roomId: 'ROOM-AUTH-GUEST', scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' }),
      });
      expect(createRes.status).toBe(201);

      // Instructor connects and claims the room (trainees can only join an
      // instructor-held room — see canJoinRoom).
      const instrSock = await connect({ token: instructorToken }, freshUrl);
      const iJoined = nextEvent<{ instructorSocketId?: string }>(instrSock, 'session_state_update');
      instrSock.emit('join_room', { roomId: 'ROOM-AUTH-GUEST' });
      await iJoined;

      // Guest: NO token at all — the handshake must succeed under ALLOW_GUEST.
      const guestSock = await connect({}, freshUrl);
      expect(guestSock.connected).toBe(true);

      // The guest joins and is treated as a trainee: it lands in
      // traineeSocketIds (a guest with any other role would have claimed the
      // instructor seat instead of being rostered as a trainee).
      const gJoined = nextEvent<{ instructorSocketId?: string; traineeSocketIds: string[] }>(guestSock, 'session_state_update');
      guestSock.emit('join_room', { roomId: 'ROOM-AUTH-GUEST' });
      const state = await gJoined;
      expect(state.traineeSocketIds).toContain(guestSock.id);
      expect(state.instructorSocketId).toBe(instrSock.id);
      expect(state.instructorSocketId).not.toBe(guestSock.id);

      guestSock.disconnect();
      instrSock.disconnect();
    } finally {
      process.env.ALLOW_GUEST = 'false';
      if (freshMod) {
        freshMod.__test__.io.close();
        await new Promise<void>((resolve) => freshMod!.__test__.server.close(() => resolve()));
      }
    }
  });
});

describe('GET /api/admin/jwks-rotation-status fail-closed audit (P0-02 / SEC-02 / A-3)', () => {
  it('fails closed with 401 Unauthorized when unauthenticated in non-production (NODE_ENV=test)', async () => {
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toMatch(/Unauthorized: admin endpoints require an instructor token/);
  });

  it('fails closed with 401 when provided an unprivileged trainee token', async () => {
    const traineeToken = mintToken({ operatorId: 'FC-TRAINEE-TEST', role: 'trainee', callsign: 'T1' });
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: { authorization: `Bearer ${traineeToken}` },
    });
    expect(res.status).toBe(401);
  });

  it('fails closed with 401 when provided an invalid registration secret', async () => {
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: { 'x-registration-secret': 'wrong-secret' },
    });
    expect(res.status).toBe(401);
  });

  it('succeeds with 200 when authenticated with instructor token', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-INSTRUCTOR-TEST', role: 'instructor', callsign: 'INST' });
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: { authorization: `Bearer ${instructorToken}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty('algo');
    expect(body).toHaveProperty('jwksExists');
  });

  // A-3 (Wave 13): the registration secret is no longer an ALTERNATIVE to a
  // JWT on this admin endpoint — the bare-secret path (secret, no token) that
  // used to return 200 now fails closed with 401.
  it('A-3: rejects the bare registration-secret path (no JWT) with 401', async () => {
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: { 'x-registration-secret': process.env.TOKEN_REGISTRATION_SECRET! },
    });
    expect(res.status).toBe(401);
  });

  // A-3: observer is a read role and no longer satisfies this admin gate.
  it('A-3: rejects an observer token (admin requires instructor role) with 401', async () => {
    const observerToken = mintToken({ operatorId: 'FC-OBSERVER-TEST', role: 'observer', callsign: 'OBS' });
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: { authorization: `Bearer ${observerToken}` },
    });
    expect(res.status).toBe(401);
  });

  // A-3: the secret is retained as OPTIONAL extra assurance — a valid
  // instructor token PLUS a matching secret still succeeds.
  it('A-3: accepts instructor token + matching registration secret (200)', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-INSTRUCTOR-TEST', role: 'instructor', callsign: 'INST' });
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: {
        authorization: `Bearer ${instructorToken}`,
        'x-registration-secret': process.env.TOKEN_REGISTRATION_SECRET!,
      },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty('rotationCron');
  });

  // A-3: when a secret IS supplied alongside the token it must match — a
  // mismatch is rejected even though the JWT is valid (defense in depth).
  it('A-3: rejects instructor token + mismatched registration secret (401)', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-INSTRUCTOR-TEST', role: 'instructor', callsign: 'INST' });
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: {
        authorization: `Bearer ${instructorToken}`,
        'x-registration-secret': 'not-the-real-secret',
      },
    });
    expect(res.status).toBe(401);
  });
});

// SEC-04 (2026-09-09): registration secrets compare in constant time.
describe('SEC-04 constant-time secret comparison', () => {
  it('safeSecretEqual accepts equal secrets and rejects differing/undefined ones', () => {
    const eq = (srvMod.__test__ as Record<string, unknown>).safeSecretEqual as
      ((a: string | undefined, b: string | undefined) => boolean) | undefined;
    expect(eq).toBeDefined();
    expect(eq!('same-secret', 'same-secret')).toBe(true);
    expect(eq!('same-secret', 'other-secret')).toBe(false);
    expect(eq!('same-secret', 'same-secrx')).toBe(false);      // same length, one byte off
    expect(eq!('short', 'a-much-longer-secret')).toBe(false);  // length mismatch
    expect(eq!(undefined, 'something')).toBe(false);
    expect(eq!('something', undefined)).toBe(false);
    expect(eq!('', '')).toBe(false);                            // empty is never a secret
  });

  it('admin route rejects a same-length near-miss secret (timing-safe path returns 401)', async () => {
    const real = process.env.TOKEN_REGISTRATION_SECRET!;
    const nearMiss = real.slice(0, Math.max(0, real.length - 1)) + (real.endsWith('a') ? 'b' : 'a');
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: { 'x-registration-secret': nearMiss },
    });
    expect(res.status).toBe(401);
  });

  it('admin route rejects an over-long wrong secret (length-mismatch branch)', async () => {
    const res = await fetch(`${serverUrl}/api/admin/jwks-rotation-status`, {
      headers: { 'x-registration-secret': `${'x'.repeat(64)}-${process.env.TOKEN_REGISTRATION_SECRET!}` },
    });
    expect(res.status).toBe(401);
  });
});

// BUG-19 (2026-09-09): the SARASWATI route is honestly the simulated fallback —
// no ANTHROPIC_API_KEY branch changes its behavior.
describe('BUG-19 SARASWATI simulated tool-use has no dead API-key gate', () => {
  it('returns 401 without a token (auth gate preserved)', async () => {
    const res = await fetch(`${serverUrl}/api/ai/saraswati`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
  });

  it('streams the simulated SSE with a valid token regardless of ANTHROPIC_API_KEY, with honest copy', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const traineeToken = mintToken({ operatorId: 'FC-TRAINEE-SW', role: 'trainee', callsign: 'SW' });
    const res = await fetch(`${serverUrl}/api/ai/saraswati`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${traineeToken}`, accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'RW2 bearing friction' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const text = await res.text();
    expect(text).toContain('simulated');
    expect(text).not.toContain('ANTHROPIC_API_KEY'); // dead-credential instruction is gone
    expect(text).not.toContain('Set ANTHROPIC');
  });

  it('JSON fallback answers honestly about the local tool-use build', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-unused-credential'; // setting it must change nothing
    const traineeToken = mintToken({ operatorId: 'FC-TRAINEE-SW2', role: 'trainee', callsign: 'SW2' });
    const res = await fetch(`${serverUrl}/api/ai/saraswati`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${traineeToken}` },
      body: JSON.stringify({ query: 'battery thermal' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer?: string };
    expect(body.answer).toContain('simulated tool-use');
    expect(body.answer).not.toContain('ANTHROPIC_API_KEY');
    delete process.env.ANTHROPIC_API_KEY;
  });
});

