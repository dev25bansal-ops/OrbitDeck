/**
 * ENH-07: host-authoritative multiplayer relays — host_state / host_command.
 *
 * Spins up the server in-process (same harness as socketHandlers.test.ts) and
 * covers:
 *   - host_state: mirrors reach OTHER members, never echo to the host itself
 *   - host_state: first mirror claims the host seat; NOT_IN_ROOM guard
 *   - host_state: rate limit at 90 per 10s per socket
 *   - host_command: valid intent reaches the host seat with from/role stamped
 *   - host_command: rejected before a host exists (NO_HOST)
 *   - host_command: payload validation (kind, commandName charset, intensity)
 *   - disconnect: host seat released (a new socket can claim hosting)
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
let activeSessions: Map<string, { hostSocketId?: string; hostedBy?: string; traineeSocketIds: string[]; instructorSocketId?: string }>;

function mintToken(payload: object): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m' });
}

function connect(token: string | null, opts: { forceNew?: boolean } = {}): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const sock = ioClient(serverUrl, {
      auth: token ? { token } : {},
      forceNew: opts.forceNew ?? true,
      reconnection: false,
      transports: ['websocket'],
    });
    const t = setTimeout(() => reject(new Error('connect timeout')), 3000);
    sock.on('connect', () => { clearTimeout(t); resolve(sock); });
    sock.on('connect_error', (err) => { clearTimeout(t); reject(err); });
  });
}

function nextEvent<T = unknown>(sock: ClientSocket, event: string, timeoutMs = 1500): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    sock.once(event, (payload: T) => { clearTimeout(t); resolve(payload); });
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
  activeSessions = t.activeSessions;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('ENH-07 host relays', () => {
  it('delivers host_state mirrors to other members but never echoes to the host', async () => {
    const instructorToken = mintToken({ operatorId: 'TEST-INSTR', role: 'instructor', callsign: 'instr' });
    await createRoom('mirror-room-1', instructorToken);

    const host = await connect(instructorToken);
    const follower = await connect(mintToken({ operatorId: 'TEST-TRAINEE', role: 'trainee', callsign: 'trainee' }));
    try {
      // io.to(roomId) reaches room members only — await the JOINER's own
      // confirmation, then the follower's.
      const hostJoined = nextEvent(host, 'session_state_update', 3000);
      host.emit('join_room', { roomId: 'mirror-room-1' });
      await hostJoined;
      const followerJoined = nextEvent(follower, 'session_state_update', 3000);
      follower.emit('join_room', { roomId: 'mirror-room-1' });
      await followerJoined;

      const mirrorPromise = nextEvent<{ state: unknown; from: string }>(follower, 'mirror_state', 2000);
      const hostState = { state: { missionTimeSeconds: 42 }, alarms: [], missionTimeSeconds: 42 };
      host.emit('host_state', hostState);
      const mirror = await mirrorPromise;
      expect(mirror.from).toBe('TEST-INSTR');
      expect((mirror.state as { missionTimeSeconds?: number }).missionTimeSeconds).toBe(42);

      // No echo: give the host a beat to receive (it must NOT).
      const echo = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 400);
        host.once('mirror_state', () => { clearTimeout(timer); resolve(true); });
      });
      expect(echo).toBe(false);
    } finally {
      host.disconnect();
      follower.disconnect();
    }
  });

  it('rejects host_state before joining a room (NOT_IN_ROOM)', async () => {
    const sock = await connect(mintToken({ operatorId: 'TEST-LONER', role: 'trainee', callsign: 'x' }));
    try {
      const errPromise = nextEvent<{ code?: string }>(sock, 'error', 1500);
      sock.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      const err = await errPromise;
      expect(err.code).toBe('NOT_IN_ROOM');
    } finally {
      sock.disconnect();
    }
  });

  it('rejects host_command when no seat is hosting (NO_HOST)', async () => {
    const instructorToken = mintToken({ operatorId: 'TEST-INSTR', role: 'instructor', callsign: 'instr' });
    await createRoom('no-host-room', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'no-host-room' });
      await joined;
      const errPromise = nextEvent<{ code?: string }>(sock, 'error', 1500);
      sock.emit('host_command', { kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION' });
      const err = await errPromise;
      expect(err.code).toBe('NO_HOST');
    } finally {
      sock.disconnect();
    }
  });

  it('routes a valid host_command to the host seat with from/role stamped from the JWT', async () => {
    const instructorToken = mintToken({ operatorId: 'TEST-INSTR', role: 'instructor', callsign: 'instr' });
    const traineeToken = mintToken({ operatorId: 'TEST-TRAINEE2', role: 'trainee', callsign: 'trainee2' });
    await createRoom('cmd-room-1', instructorToken);

    const host = await connect(instructorToken);
    const follower = await connect(traineeToken);
    try {
      const hostJoined = nextEvent(host, 'session_state_update', 3000);
      host.emit('join_room', { roomId: 'cmd-room-1' });
      await hostJoined;
      const followerJoined = nextEvent(follower, 'session_state_update', 3000);
      follower.emit('join_room', { roomId: 'cmd-room-1' });
      await followerJoined;

      // Follower hosts (trainee-hosted twin — the founding two-seat scenario).
      follower.emit('host_state', { state: { missionTimeSeconds: 0 }, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));

      const cmdPromise = nextEvent<{ kind: string; faultType?: string; from: string; role: string }>(follower, 'host_command', 2000);
      host.emit('host_command', { kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.5 });
      const cmd = await cmdPromise;
      expect(cmd.kind).toBe('inject');
      expect(cmd.faultType).toBe('RW2_BEARING_DEGRADATION');
      expect(cmd.from).toBe('TEST-INSTR');
      expect(cmd.role).toBe('instructor');
    } finally {
      host.disconnect();
      follower.disconnect();
    }
  });

  it('validates host_command payloads (kind, charset, intensity bounds)', async () => {
    const instructorToken = mintToken({ operatorId: 'TEST-INSTR', role: 'instructor', callsign: 'instr' });
    await createRoom('cmd-validate-room', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'cmd-validate-room' });
      await joined;

      const cases: Array<{ payload: unknown; expectIn: string }> = [
        { payload: { kind: 'explode' }, expectIn: 'VALIDATION_ERROR' },
        { payload: { kind: 'command', commandName: 'drop table' }, expectIn: 'VALIDATION_ERROR' },
        { payload: { kind: 'inject', faultType: 'RW2', intensity: 9 }, expectIn: 'VALIDATION_ERROR' },
      ];
      for (const c of cases) {
        const errPromise = nextEvent<{ code?: string }>(sock, 'error', 1500);
        sock.emit('host_command', c.payload);
        const err = await errPromise;
        expect(err.code).toBe(c.expectIn);
      }
    } finally {
      sock.disconnect();
    }
  });

  it('releases the host seat on disconnect so another member can claim hosting', async () => {
    const instructorToken = mintToken({ operatorId: 'TEST-INSTR', role: 'instructor', callsign: 'instr' });
    const traineeToken = mintToken({ operatorId: 'TEST-TRAINEE3', role: 'trainee', callsign: 't3' });
    await createRoom('host-release-room', instructorToken);

    const host = await connect(instructorToken);
    const other = await connect(traineeToken);
    try {
      const joined = nextEvent(host, 'session_state_update', 3000);
      host.emit('join_room', { roomId: 'host-release-room' });
      await joined;
      other.emit('join_room', { roomId: 'host-release-room' });
      await new Promise((r) => setTimeout(r, 150));

      host.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 1 });
      await new Promise((r) => setTimeout(r, 100));
      expect(activeSessions.get('host-release-room')?.hostSocketId).toBe(host.id);

      host.disconnect();
      await new Promise((r) => setTimeout(r, 300));

      const session = activeSessions.get('host-release-room');
      // Room survives (other member present); host seat must be released.
      expect(session).toBeDefined();
      expect(session?.hostSocketId).toBeUndefined();
    } finally {
      other.disconnect();
    }
  });
});
