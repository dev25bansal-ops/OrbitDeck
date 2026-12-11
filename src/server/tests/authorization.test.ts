/**
 * SEC-02 / SEC-03 authorization regressions.
 *
 * Spins up the server in-process (same harness as socketHandlers.test.ts /
 * hostRelay.test.ts) and asserts the NEGATIVE acceptance criteria from the
 * catalog:
 *   - (a)  a denied role/command via the host_command relay causes NO host
 *          delivery, NO state change and NO journal entry
 *   - (a2) the ordinary telecommand_uplink path now shares the SAME
 *          deny-by-default command policy — an observer can no longer ride
 *          the trainee whitelist to deliver a command
 *   - (b)  a socket that is not a member of the target room cannot mutate or
 *          affect that room (NOT_IN_ROOM, no broadcast, no state/journal)
 *   - (c)  positive control: a valid member's ordinary mutation still works
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import jwt from 'jsonwebtoken';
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

let serverUrl = '';
let httpServer: import('http').Server;
let io: import('socket.io').Server;

/** Minimal structural view of the exported session store (tests are not
 *  type-checked by the server tsconfig, but keep the shape honest). */
type SessionProbe = {
  roomId: string;
  instructorSocketId?: string;
  traineeSocketIds: string[];
  activeFaults: string[];
  hostSocketId?: string;
  hostedBy?: string;
  journal: { events: Array<{ kind: string; actor?: string; role?: string; commandName?: string }> };
};
let activeSessions: { get(roomId: string): SessionProbe | undefined };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function mintToken(payload: object): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
}

function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const sock = ioClient(serverUrl, {
      auth: { token },
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
    });
    const t = setTimeout(() => reject(new Error('connect timeout')), 3000);
    sock.on('connect', () => { clearTimeout(t); resolve(sock); });
    sock.on('connect_error', (err) => { clearTimeout(t); reject(err); });
  });
}

function nextEvent<T = unknown>(sock: ClientSocket, event: string, timeoutMs = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    sock.once(event, (payload: T) => { clearTimeout(t); resolve(payload); });
  });
}

/** Resolves `true` if the event was observed within `windowMs`, else `false`. */
function expectNoEvent(sock: ClientSocket, event: string, windowMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    let received = false;
    const handler = (): void => { received = true; };
    sock.on(event, handler);
    setTimeout(() => {
      sock.off(event, handler);
      resolve(received);
    }, windowMs);
  });
}

async function createRoom(roomId: string, instructorToken: string): Promise<void> {
  const res = await fetch(`${serverUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${instructorToken}` },
    body: JSON.stringify({ roomId, spacecraftId: 'pixxel-firefly-01', scenarioId: 'SCN-ADCS-01' }),
  });
  if (!res.ok && res.status !== 409) {
    throw new Error(`createRoom failed: ${res.status} ${await res.text()}`);
  }
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  const t = mod.__test__;
  httpServer = t.server;
  io = t.io;
  activeSessions = t.activeSessions;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  io.close();
  (httpServer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('SEC-02/SEC-03 authorization', () => {
  it('(a) denied role/command via host_command relay delivers nothing, mutates nothing, journals nothing', async () => {
    const instructorToken = mintToken({ operatorId: 'AUTHZ-INSTR-RELAY', role: 'instructor', callsign: 'I' });
    const traineeToken = mintToken({ operatorId: 'AUTHZ-TRAINEE-RELAY', role: 'trainee', callsign: 'T' });
    const roomId = 'authz-relay';
    await createRoom(roomId, instructorToken);

    const host = await connect(instructorToken);
    const trainee = await connect(traineeToken);
    try {
      const hostJoined = nextEvent(host, 'session_state_update', 3000);
      host.emit('join_room', { roomId });
      await hostJoined;
      const traineeJoined = nextEvent(trainee, 'session_state_update', 3000);
      trainee.emit('join_room', { roomId });
      await traineeJoined;

      // Instructor hosts so there IS a seat that a valid intent could reach.
      host.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      await sleep(150);

      const before = activeSessions.get(roomId)!;
      const faultsBefore = [...before.activeFaults];
      const journalLenBefore = before.journal.events.length;
      const journalKindsBefore = before.journal.events.map((e) => e.kind);

      const noDelivery = expectNoEvent(host, 'host_command', 400);
      const errP = nextEvent<{ code?: string }>(trainee, 'error', 2000);
      trainee.emit('host_command', { kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.5 });
      const err = await errP;
      expect(err.code).toBe('INSTRUCTOR_REQUIRED');
      expect(await noDelivery).toBe(false);

      const after = activeSessions.get(roomId)!;
      expect(after.activeFaults).toEqual(faultsBefore);
      expect(after.journal.events.length).toBe(journalLenBefore);
      expect(after.journal.events.map((e) => e.kind)).toEqual(journalKindsBefore);
    } finally {
      host.disconnect();
      trainee.disconnect();
    }
  });

  it('(a2) observer cannot deliver a trainee-whitelisted command via the ordinary telecommand path', async () => {
    const instructorToken = mintToken({ operatorId: 'AUTHZ-INSTR-TC', role: 'instructor', callsign: 'I' });
    const observerToken = mintToken({ operatorId: 'AUTHZ-OBS-TC', role: 'observer', callsign: 'O' });
    const roomId = 'authz-tc';
    await createRoom(roomId, instructorToken);

    const instr = await connect(instructorToken);
    const observer = await connect(observerToken);
    try {
      const instrJoined = nextEvent(instr, 'session_state_update', 3000);
      instr.emit('join_room', { roomId });
      await instrJoined;
      const obsJoined = nextEvent(observer, 'session_state_update', 3000);
      observer.emit('join_room', { roomId });
      await obsJoined;

      // Live host seat: the ONLY thing standing in the way must be the role gate.
      instr.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      await sleep(150);

      const journalLenBefore = activeSessions.get(roomId)!.journal.events.length;

      const noExec = expectNoEvent(instr, 'telecommand_executed', 400);
      const errP = nextEvent<{ code?: string }>(observer, 'error', 2000);
      observer.emit('telecommand_uplink', {
        roomId,
        commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
        parameters: {},
      });
      const err = await errP;
      expect(err.code).toBe('FORBIDDEN');
      expect(await noExec).toBe(false);

      const session = activeSessions.get(roomId)!;
      expect(session.journal.events.length).toBe(journalLenBefore);
      expect(session.journal.events.some((e) => e.kind === 'command')).toBe(false);
    } finally {
      instr.disconnect();
      observer.disconnect();
    }
  });

  it('(b) a socket that is not a member of the target room cannot mutate or affect it', async () => {
    const ownerToken = mintToken({ operatorId: 'AUTHZ-OWNER', role: 'instructor', callsign: 'O' });
    const intruderToken = mintToken({ operatorId: 'AUTHZ-INTRUDER', role: 'instructor', callsign: 'X' });
    const roomId = 'authz-member';
    await createRoom(roomId, ownerToken);

    const member = await connect(ownerToken);
    const intruder = await connect(intruderToken);
    try {
      const joined = nextEvent(member, 'session_state_update', 3000);
      member.emit('join_room', { roomId });
      await joined;

      const before = activeSessions.get(roomId)!;
      const faultsBefore = [...before.activeFaults];
      const journalLenBefore = before.journal.events.length;

      // intruder has an instructor JWT (passes the role gate) but is seated
      // nowhere — this is the membership gate under test, not role. The fault
      // token is a KNOWN canonical one: unknown tokens are refused earlier by
      // schema validation (see socketHandlers canonicalization suite), which
      // would mask the NOT_IN_ROOM gate this test exists to pin.
      const noBroadcast = expectNoEvent(member, 'anomaly_triggered', 400);
      const errP = nextEvent<{ code?: string }>(intruder, 'error', 2000);
      intruder.emit('inject_anomaly', { roomId, faultType: 'RW2_BEARING_DEGRADATION' });
      const err = await errP;
      expect(err.code).toBe('NOT_IN_ROOM');
      expect(await noBroadcast).toBe(false);

      const after = activeSessions.get(roomId)!;
      expect(after.activeFaults).toEqual(faultsBefore);
      expect(after.journal.events.length).toBe(journalLenBefore);
    } finally {
      member.disconnect();
      intruder.disconnect();
    }
  });

  it('(c) positive control: a valid member injection still mutates, broadcasts and journals', async () => {
    const instructorToken = mintToken({ operatorId: 'AUTHZ-POS', role: 'instructor', callsign: 'P' });
    const roomId = 'authz-positive';
    await createRoom(roomId, instructorToken);

    const member = await connect(instructorToken);
    try {
      const joined = nextEvent(member, 'session_state_update', 3000);
      member.emit('join_room', { roomId });
      await joined;

      const triggered = nextEvent<{ faultType: string }>(member, 'anomaly_triggered', 2000);
      member.emit('inject_anomaly', { roomId, faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.2 });
      const body = await triggered;
      expect(body.faultType).toBe('RW2_BEARING_DEGRADATION');

      const session = activeSessions.get(roomId)!;
      expect(session.activeFaults).toContain('RW2_BEARING_DEGRADATION');
      expect(session.journal.events.some((e) => e.kind === 'inject' && e.actor === 'AUTHZ-POS')).toBe(true);
    } finally {
      member.disconnect();
    }
  });
});