/**
 * SEC-01 (CVSS 8.1) — caller-asserted operatorId enables identity spoofing.
 *
 * The gateway's ownership model keys journal reads, federated-round closure
 * and room ownership on `claims.operatorId`. Before this fix the mint endpoint
 * honored a client-supplied operatorId for an UNAUTHENTICATED trainee mint, so
 *   POST /api/auth/token {"operatorId":"ROOM-INSTRUCTOR","role":"trainee"}
 * (no registration secret) minted a trainee token that read another
 * instructor's mission journal and closed their federated rounds.
 *
 * Fix: a client-supplied operatorId is only honored when the caller also
 * presents a VALID TOKEN_REGISTRATION_SECRET (the privileged instructor/observer
 * registration flow). Every other mint gets a server-minted `op-<uuid>`
 * identity. These tests pin:
 *   (a) a trainee mint that SPOOFS an instructor's operatorId (no secret) is
 *       issued a server-minted identity and is refused (403) on that
 *       instructor's journal and closeRound;
 *   (b) the legitimate instructor mint (secret-backed, named identity) still
 *       succeeds, keeps its named operatorId, reads its own journal and closes
 *       its own round;
 *   (c) two distinct unauthenticated trainee mints never share an identity.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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
}
// The instructor registration flow needs a real secret to exercise the
// legitimate named-identity path. tests/setup.ts freezes this for the suite.
const REG_SECRET = process.env.TOKEN_REGISTRATION_SECRET || 'test-registration-secret';

let serverUrl = '';
let httpServer: import('http').Server;

/** Mint via the REAL endpoint so the exploit body is exactly what an attacker sends. */
async function mint(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const res = await fetch(`${serverUrl}/api/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function api(
  method: 'GET' | 'POST',
  url: string,
  token: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${serverUrl}${url}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      authorization: `Bearer ${token}`,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function createRoom(roomId: string, instructorToken: string): Promise<void> {
  const res = await api('POST', '/api/rooms', instructorToken, {
    roomId,
    spacecraftId: 'pixxel-firefly-01',
    scenarioId: 'SCN-ADCS-01',
  });
  if (res.status !== 201 && res.status !== 409) {
    throw new Error(`createRoom failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  httpServer = mod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('SEC-01 caller-asserted operatorId identity spoofing', () => {
  it('a trainee mint that SPOOFS an instructor identity is server-overridden and denied journal + closeRound (a)', async () => {
    // (b) Legitimate instructor: secret-backed mint with a NAMED identity.
    const instr = await mint({
      operatorId: 'SEC01-ROOM-INSTRUCTOR',
      role: 'instructor',
      callsign: 'sec01',
      registrationSecret: REG_SECRET,
    });
    expect(instr.status).toBe(200);
    expect(instr.body.token).toBeTruthy();
    // The named identity is honored because the registration secret is valid.
    expect(instr.body.operatorId).toBe('SEC01-ROOM-INSTRUCTOR');

    // The instructor creates a room; ownership + journal readers key on the
    // server-trusted named identity.
    const roomId = 'sec01-room-1';
    await createRoom(roomId, instr.body.token);

    // (b) Legit flow still works: the instructor reads its own journal and can
    // contribute + close its own round.
    const ownJournal = await api('GET', `/api/rooms/${roomId}/journal`, instr.body.token);
    expect(ownJournal.status).toBe(200);
    const contrib = await api('POST', '/api/ml/federated/roundContribution', instr.body.token, {
      roomId,
      subsystem: 'adcs',
      weightDelta: [0.1, 0.1, 0, 0, 0, 0],
      samples: 40,
    });
    expect(contrib.status).toBe(202);

    // (a) The ATTACK: an unauthenticated trainee mint requests the instructor's
    // operatorId with NO registration secret.
    const spoof = await mint({ operatorId: 'SEC01-ROOM-INSTRUCTOR', role: 'trainee' });
    expect(spoof.status).toBe(200);
    expect(spoof.body.token).toBeTruthy();
    // The client-asserted identity is NOT honored — the gateway mints a
    // server-side `op-<uuid>` identity instead.
    expect(spoof.body.operatorId).not.toBe('SEC01-ROOM-INSTRUCTOR');
    expect(spoof.body.operatorId).toMatch(/^op-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    // (a) The self-minted trainee token is refused on the instructor's journal.
    const attackerJournal = await api('GET', `/api/rooms/${roomId}/journal`, spoof.body.token);
    expect(attackerJournal.status).toBe(403);

    // (a) ... and on closing the instructor's federated round.
    const attackerClose = await api('POST', `/api/ml/federated/closeRound/${roomId}`, spoof.body.token);
    expect(attackerClose.status).toBe(403);

    // (b) The instructor still closes its own round (the round the instructor
    // contributed to — the spoofed token never touched it).
    const instrClose = await api('POST', `/api/ml/federated/closeRound/${roomId}`, instr.body.token);
    expect(instrClose.status).toBe(200);
    expect(instrClose.body.result.participants).toEqual(['SEC01-ROOM-INSTRUCTOR']);
  });

  it('an unauthenticated trainee mint without any operatorId still gets a valid, server-minted identity', async () => {
    const res = await mint({ role: 'trainee', callsign: 'ml-service' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.role).toBe('trainee');
    expect(res.body.operatorId).toMatch(/^op-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('two distinct unauthenticated trainee mints never share an identity (c)', async () => {
    const a = await mint({ role: 'trainee' });
    const b = await mint({ role: 'trainee' });
    expect(a.body.operatorId).toMatch(/^op-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(b.body.operatorId).toMatch(/^op-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(a.body.operatorId).not.toBe(b.body.operatorId);
  });
});
