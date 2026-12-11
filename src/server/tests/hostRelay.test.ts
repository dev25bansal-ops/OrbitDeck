/**
 * ENH-07: host-authoritative multiplayer relays — host_state / host_command.
 *
 * Spins up the server in-process (same harness as socketHandlers.test.ts) and
 * covers:
 *   - host_state: mirrors reach OTHER members, never echo to the host itself
 *   - host_state: first mirror claims the host seat; NOT_IN_ROOM guard
 *   - host_state: rate limit at 130 per 10s per socket (S1 M-1: 10 Hz + headroom)
 *   - host_command: valid intent reaches the host seat with from/role stamped
 *   - host_command: rejected before a host exists (NO_HOST)
 *   - host_command: payload validation (kind, commandName charset, intensity)
 *   - host_command: RBAC (S1 B1/B-1) — trainee inject/clear rejected
 *     (INSTRUCTOR_REQUIRED), trainee whitelisted command passes, trainee
 *     non-whitelisted command rejected, observer rejected on every kind
 *   - host_command: oversized parameters object rejected at the relay (n-5)
 *   - host_state: seat takeover rejected while the host is live (HOST_TAKEN,
 *     S1 M-4); free again after the host disconnects
 *   - host_release: explicit seat release frees hosting without disconnect (S1 M-3)
 *   - telecommand_uplink: NO_HOST without a live host seat (S1 M-6)
 *   - inject/clear/telecommand: seat-membership (NOT_IN_ROOM when seated in
 *     another room, S1 M-2)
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
let io: import('socket.io').Server;
let activeSessions: Map<string, { hostSocketId?: string; hostedBy?: string; traineeSocketIds: string[]; instructorSocketId?: string }>;

function mintToken(payload: object): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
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
  io = t.io;
  activeSessions = t.activeSessions;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  // Mirror socketHandlers.test.ts teardown: io.close() disconnects lingering
  // server-side socket.io engines; closeAllConnections() kills undici's
  // idle keep-alive REST sockets so httpServer.close() completes promptly.
  io.close();
  (httpServer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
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

  // ─── EN-5: mirror envelope assertion ──────────────────────────────────────
  // The follower 3D frame consumes exactly { state, alarms, missionTimeSeconds,
  // from, ts }; any drift in the relay envelope (a renamed, dropped or extra
  // field) blanks the follower scene silently. Pin the contract end to end:
  // the payload the host emits is the payload the follower receives, within
  // the server budgets (K6R-05: 256 keys / 256 KiB / 256 alarms).
  describe('EN-5: mirror envelope stays within the follower frame contract', () => {
    it('relays a complete envelope: state + alarms + missionTimeSeconds + from + ts', async () => {
      const instructorToken = mintToken({ operatorId: 'EN5-INSTR', role: 'instructor', callsign: 'i' });
      const traineeToken = mintToken({ operatorId: 'EN5-TRAINEE', role: 'trainee', callsign: 't' });
      await createRoom('en5-envelope-room', instructorToken);
      const host = await connect(instructorToken);
      const follower = await connect(traineeToken);
      try {
        const hostJoined = nextEvent(host, 'session_state_update', 3000);
        host.emit('join_room', { roomId: 'en5-envelope-room' });
        await hostJoined;
        const followerJoined = nextEvent(follower, 'session_state_update', 3000);
        follower.emit('join_room', { roomId: 'en5-envelope-room' });
        await followerJoined;

        const state = {
          missionTimeSeconds: 42,
          altitudeKm: 550,
          attitude: { pitchDeg: 1, yawDeg: 2, rollDeg: 3 },
          battery: { busVoltageV: 28.4, stateOfChargePct: 87 },
        };
        const alarms = [{ id: 'AL-EN5', severity: 'warning' }];
        const sentAt = Date.now();
        const mirrorPromise = nextEvent<{
          state: typeof state; alarms: typeof alarms; missionTimeSeconds: number; from: string; ts: number;
        }>(follower, 'mirror_state', 2000);
        host.emit('host_state', { state, alarms, missionTimeSeconds: 42 });
        const mirror = await mirrorPromise;

        // Every envelope field the follower 3D frame requires is present.
        expect(mirror.state).toEqual(state);
        expect(mirror.alarms).toEqual(alarms);
        expect(mirror.missionTimeSeconds).toBe(42);
        expect(mirror.from).toBe('EN5-INSTR');
        expect(typeof mirror.ts).toBe('number');
        expect(Number.isFinite(mirror.ts)).toBe(true);
        expect(mirror.ts).toBeGreaterThanOrEqual(sentAt);

        // The envelope stays inside the K6R-05 budgets end to end.
        expect(Object.keys(mirror.state).length).toBeLessThanOrEqual(256);
        expect(Buffer.byteLength(JSON.stringify(mirror.state), 'utf8')).toBeLessThanOrEqual(256 * 1024);
        expect(mirror.alarms.length).toBeLessThanOrEqual(256);
      } finally {
        host.disconnect();
        follower.disconnect();
      }
    });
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

  // ─── S1 wave: RBAC + seat lifecycle ───────────────────────────────────────

  describe('S1 B1/B-1: host_command RBAC', () => {
    async function setupRoom(roomId: string): Promise<{ host: ClientSocket; trainee: ClientSocket; observer: ClientSocket }> {
      const instructorToken = mintToken({ operatorId: 'S1-INSTR', role: 'instructor', callsign: 'i' });
      const traineeToken = mintToken({ operatorId: 'S1-TRAINEE', role: 'trainee', callsign: 't' });
      const observerToken = mintToken({ operatorId: 'S1-OBSERVER', role: 'observer', callsign: 'o' });
      await createRoom(roomId, instructorToken);
      const host = await connect(instructorToken);
      const trainee = await connect(traineeToken);
      const observer = await connect(observerToken);
      const hostJoined = nextEvent(host, 'session_state_update', 3000);
      host.emit('join_room', { roomId });
      await hostJoined;
      const traineeJoined = nextEvent(trainee, 'session_state_update', 3000);
      trainee.emit('join_room', { roomId });
      await traineeJoined;
      const observerJoined = nextEvent(observer, 'session_state_update', 3000);
      observer.emit('join_room', { roomId });
      await observerJoined;
      // Trainee hosts (the founding two-seat scenario).
      trainee.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));
      return { host, trainee, observer };
    }

    it('rejects a trainee inject intent with INSTRUCTOR_REQUIRED', async () => {
      const { host, trainee } = await setupRoom('s1-rbac-inject');
      try {
        const errPromise = nextEvent<{ code?: string }>(trainee, 'error', 1500);
        trainee.emit('host_command', { kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1 });
        const err = await errPromise;
        expect(err.code).toBe('INSTRUCTOR_REQUIRED');
      } finally {
        host.disconnect();
        trainee.disconnect();
      }
    });

    it('rejects a trainee clear intent with INSTRUCTOR_REQUIRED', async () => {
      const { host, trainee } = await setupRoom('s1-rbac-clear');
      try {
        const errPromise = nextEvent<{ code?: string }>(trainee, 'error', 1500);
        trainee.emit('host_command', { kind: 'clear' });
        const err = await errPromise;
        expect(err.code).toBe('INSTRUCTOR_REQUIRED');
      } finally {
        host.disconnect();
        trainee.disconnect();
      }
    });

    it('passes a trainee WHITELISTED command intent to the host seat', async () => {
      const { host, trainee } = await setupRoom('s1-rbac-allow');
      try {
        const cmdPromise = nextEvent<{ kind: string; commandName?: string; role: string }>(trainee, 'host_command', 2000);
        trainee.emit('host_command', { kind: 'command', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: {} });
        const cmd = await cmdPromise;
        expect(cmd.kind).toBe('command');
        expect(cmd.commandName).toBe('TELEMETRY_QUERY_ADCS_SUBSYSTEM');
        expect(cmd.role).toBe('trainee');
      } finally {
        host.disconnect();
        trainee.disconnect();
      }
    });

    it('rejects a trainee NON-whitelisted command intent with FORBIDDEN', async () => {
      const { host, trainee } = await setupRoom('s1-rbac-deny');
      try {
        const errPromise = nextEvent<{ code?: string }>(trainee, 'error', 1500);
        trainee.emit('host_command', { kind: 'command', commandName: 'ADCS_SWITCH_WHEEL_SPARE', parameters: {} });
        const err = await errPromise;
        expect(err.code).toBe('FORBIDDEN');
      } finally {
        host.disconnect();
        trainee.disconnect();
      }
    });

    it('rejects an observer on every kind (fully read-only)', async () => {
      const { host, trainee, observer } = await setupRoom('s1-rbac-observer');
      try {
        const cases: Array<{ kind: string; commandName?: string; faultType?: string }> = [
          { kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION' },
          { kind: 'clear' },
          { kind: 'command', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM' },
        ];
        for (const payload of cases) {
          const errPromise = nextEvent<{ code?: string }>(observer, 'error', 1500);
          observer.emit('host_command', payload);
          const err = await errPromise;
          expect(['INSTRUCTOR_REQUIRED', 'FORBIDDEN']).toContain(err.code);
        }
      } finally {
        host.disconnect();
        trainee.disconnect();
        observer.disconnect();
      }
    });

    it('still routes an instructor inject intent to the host seat', async () => {
      const { host, trainee } = await setupRoom('s1-rbac-instr-ok');
      try {
        const cmdPromise = nextEvent<{ kind: string; faultType?: string; role: string }>(trainee, 'host_command', 2000);
        host.emit('host_command', { kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.5 });
        const cmd = await cmdPromise;
        expect(cmd.kind).toBe('inject');
        expect(cmd.role).toBe('instructor');
      } finally {
        host.disconnect();
        trainee.disconnect();
      }
    });

    it('rejects an oversized parameters blob at the relay (n-5)', async () => {
      const { host, trainee } = await setupRoom('s1-rbac-params');
      try {
        const errPromise = nextEvent<{ code?: string }>(trainee, 'error', 1500);
        trainee.emit('host_command', {
          kind: 'command',
          commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
          parameters: { blob: 'x'.repeat(500) },
        });
        const err = await errPromise;
        expect(err.code).toBe('VALIDATION_ERROR');
      } finally {
        host.disconnect();
        trainee.disconnect();
      }
    });
  });

  it('rejects a second seat claiming hosting while the host is live (HOST_TAKEN, S1 M-4)', async () => {
    const instructorToken = mintToken({ operatorId: 'S1-HOST-A', role: 'instructor', callsign: 'a' });
    const traineeToken = mintToken({ operatorId: 'S1-HOST-B', role: 'trainee', callsign: 'b' });
    await createRoom('s1-takeover-room', instructorToken);

    const first = await connect(instructorToken);
    const second = await connect(traineeToken);
    try {
      const firstJoined = nextEvent(first, 'session_state_update', 3000);
      first.emit('join_room', { roomId: 's1-takeover-room' });
      await firstJoined;
      const secondJoined = nextEvent(second, 'session_state_update', 3000);
      second.emit('join_room', { roomId: 's1-takeover-room' });
      await secondJoined;

      first.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));
      expect(activeSessions.get('s1-takeover-room')?.hostSocketId).toBe(first.id);

      const errPromise = nextEvent<{ code?: string }>(second, 'error', 1500);
      second.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      const err = await errPromise;
      expect(err.code).toBe('HOST_TAKEN');
      // First seat keeps the seat.
      expect(activeSessions.get('s1-takeover-room')?.hostSocketId).toBe(first.id);

      // After the host disconnects the seat is free again — the second seat
      // claims it (mirrors are broadcast to OTHERS, never echoed to the
      // sender, so assert on the seat mapping instead of a mirror receipt).
      first.disconnect();
      await new Promise((r) => setTimeout(r, 300));
      expect(activeSessions.get('s1-takeover-room')?.hostSocketId).toBeUndefined();
      second.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 5 });
      await new Promise((r) => setTimeout(r, 100));
      expect(activeSessions.get('s1-takeover-room')?.hostSocketId).toBe(second.id);
    } finally {
      second.disconnect();
    }
  });

  it('frees the host seat via host_release without a disconnect (S1 M-3)', async () => {
    const instructorToken = mintToken({ operatorId: 'S1-REL-INSTR', role: 'instructor', callsign: 'i' });
    const traineeToken = mintToken({ operatorId: 'S1-REL-TRAINEE', role: 'trainee', callsign: 't' });
    await createRoom('s1-release-room', instructorToken);

    const host = await connect(instructorToken);
    const other = await connect(traineeToken);
    try {
      const hostJoined = nextEvent(host, 'session_state_update', 3000);
      host.emit('join_room', { roomId: 's1-release-room' });
      await hostJoined;
      other.emit('join_room', { roomId: 's1-release-room' });
      await new Promise((r) => setTimeout(r, 150));

      host.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 1 });
      await new Promise((r) => setTimeout(r, 100));
      expect(activeSessions.get('s1-release-room')?.hostSocketId).toBe(host.id);

      const released = nextEvent<{ hostedBy?: string }>(other, 'session_state_update', 2000);
      host.emit('host_release', { roomId: 's1-release-room' });
      await released;
      expect(activeSessions.get('s1-release-room')?.hostSocketId).toBeUndefined();

      // Another seat can claim hosting immediately (mirrors are broadcast to
      // OTHERS, never echoed to the sender — assert on the seat mapping).
      other.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 2 });
      await new Promise((r) => setTimeout(r, 100));
      expect(activeSessions.get('s1-release-room')?.hostSocketId).toBe(other.id);
    } finally {
      host.disconnect();
      other.disconnect();
    }
  });

  it('rejects a telecommand uplink with NO_HOST when no seat is hosting (S1 M-6)', async () => {
    const instructorToken = mintToken({ operatorId: 'S1-TC-INSTR', role: 'instructor', callsign: 'i' });
    await createRoom('s1-nohost-tc', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 's1-nohost-tc' });
      await joined;
      const errPromise = nextEvent<{ code?: string }>(sock, 'error', 1500);
      sock.emit('telecommand_uplink', { roomId: 's1-nohost-tc', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: {} });
      const err = await errPromise;
      expect(err.code).toBe('NO_HOST');
    } finally {
      sock.disconnect();
    }
  });

  it('still broadcasts telecommand_executed when a host seat is live (S1 M-6 positive)', async () => {
    const instructorToken = mintToken({ operatorId: 'S1-TC2-INSTR', role: 'instructor', callsign: 'i' });
    await createRoom('s1-host-tc', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 's1-host-tc' });
      await joined;
      sock.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));
      const executed = nextEvent<{ commandName: string }>(sock, 'telecommand_executed', 2000);
      sock.emit('telecommand_uplink', { roomId: 's1-host-tc', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: {} });
      const body = await executed;
      expect(body.commandName).toBe('TELEMETRY_QUERY_ADCS_SUBSYSTEM');
    } finally {
      sock.disconnect();
    }
  });

  describe('S1 M-2: seat-membership on the RBAC events', () => {
    async function setupTwoRooms(): Promise<{ sockA: ClientSocket; sockB: ClientSocket }> {
      const instructorTokenA = mintToken({ operatorId: 'S1-MEM-A', role: 'instructor', callsign: 'a' });
      const instructorTokenB = mintToken({ operatorId: 'S1-MEM-B', role: 'instructor', callsign: 'b' });
      await createRoom('s1-mem-room-a', instructorTokenA);
      await createRoom('s1-mem-room-b', instructorTokenB);
      const sockA = await connect(instructorTokenA);
      const sockB = await connect(instructorTokenB);
      const joinedA = nextEvent(sockA, 'session_state_update', 3000);
      sockA.emit('join_room', { roomId: 's1-mem-room-a' });
      await joinedA;
      const joinedB = nextEvent(sockB, 'session_state_update', 3000);
      sockB.emit('join_room', { roomId: 's1-mem-room-b' });
      await joinedB;
      return { sockA, sockB };
    }

    it('inject_anomaly from a socket seated in ANOTHER room → NOT_IN_ROOM', async () => {
      const { sockA, sockB } = await setupTwoRooms();
      try {
        const errPromise = nextEvent<{ code?: string }>(sockB, 'error', 1500);
        sockB.emit('inject_anomaly', { roomId: 's1-mem-room-a', faultType: 'RW2_BEARING_DEGRADATION' });
        const err = await errPromise;
        expect(err.code).toBe('NOT_IN_ROOM');
      } finally {
        sockA.disconnect();
        sockB.disconnect();
      }
    });

    it('clear_faults from a socket seated in ANOTHER room → NOT_IN_ROOM', async () => {
      const { sockA, sockB } = await setupTwoRooms();
      try {
        const errPromise = nextEvent<{ code?: string }>(sockB, 'error', 1500);
        sockB.emit('clear_faults', { roomId: 's1-mem-room-a' });
        const err = await errPromise;
        expect(err.code).toBe('NOT_IN_ROOM');
      } finally {
        sockA.disconnect();
        sockB.disconnect();
      }
    });

    it('telecommand_uplink from a socket seated in ANOTHER room → NOT_IN_ROOM', async () => {
      const { sockA, sockB } = await setupTwoRooms();
      try {
        const errPromise = nextEvent<{ code?: string }>(sockB, 'error', 1500);
        sockB.emit('telecommand_uplink', { roomId: 's1-mem-room-a', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: {} });
        const err = await errPromise;
        expect(err.code).toBe('NOT_IN_ROOM');
      } finally {
        sockA.disconnect();
        sockB.disconnect();
      }
    });
  });

  // ─── Wave 13 audit: host_state role gate + host_release rate limit ────────
  describe('Wave 13: host-seat authorization + release rate limit', () => {
    it('A-1: rejects an observer sending host_state and does NOT let it claim the seat', async () => {
      const instructorToken = mintToken({ operatorId: 'W13-A1-INSTR', role: 'instructor', callsign: 'i' });
      const observerToken = mintToken({ operatorId: 'W13-A1-OBS', role: 'observer', callsign: 'o' });
      const traineeToken = mintToken({ operatorId: 'W13-A1-TRN', role: 'trainee', callsign: 't' });
      await createRoom('w13-a1-room', instructorToken);

      const instr = await connect(instructorToken);
      const observer = await connect(observerToken);
      const trainee = await connect(traineeToken);
      try {
        // Instructor seats the room but does NOT host — the precondition for
        // the seat-steal (no live host means the claim path is reachable).
        const j1 = nextEvent(instr, 'session_state_update', 3000);
        instr.emit('join_room', { roomId: 'w13-a1-room' });
        await j1;
        const j2 = nextEvent(observer, 'session_state_update', 3000);
        observer.emit('join_room', { roomId: 'w13-a1-room' });
        await j2;
        const j3 = nextEvent(trainee, 'session_state_update', 3000);
        trainee.emit('join_room', { roomId: 'w13-a1-room' });
        await j3;

        expect(activeSessions.get('w13-a1-room')?.hostSocketId).toBeUndefined();

        // Observer attempts to claim the host seat via a mirror.
        const errPromise = nextEvent<{ code?: string }>(observer, 'error', 1500);
        observer.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
        const err = await errPromise;
        expect(err.code).toBe('FORBIDDEN');
        // The seat must remain UNCLAIMED — no steal.
        expect(activeSessions.get('w13-a1-room')?.hostSocketId).toBeUndefined();
        expect(activeSessions.get('w13-a1-room')?.hostedBy).toBeUndefined();

        // Positive control: a trainee seat MAY still claim hosting.
        trainee.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 1 });
        await new Promise((r) => setTimeout(r, 100));
        expect(activeSessions.get('w13-a1-room')?.hostSocketId).toBe(trainee.id);
        expect(activeSessions.get('w13-a1-room')?.hostedBy).toBe('W13-A1-TRN');
      } finally {
        instr.disconnect();
        observer.disconnect();
        trainee.disconnect();
      }
    });

    it('A-7: rate-limits host_release at 10 per 10s per socket', async () => {
      const instructorToken = mintToken({ operatorId: 'W13-A7-INSTR', role: 'instructor', callsign: 'i' });
      await createRoom('w13-a7-room', instructorToken);
      const sock = await connect(instructorToken);
      try {
        const joined = nextEvent(sock, 'session_state_update', 3000);
        sock.emit('join_room', { roomId: 'w13-a7-room' });
        await joined;

        // First 10 releases fall inside the budget (this socket never hosts,
        // so they are accepted and simply no-op on the seat).
        for (let i = 0; i < 10; i++) {
          sock.emit('host_release', { roomId: 'w13-a7-room' });
        }
        // The 11th within the same window trips the limiter.
        const errPromise = nextEvent<{ code?: string }>(sock, 'error', 1500);
        sock.emit('host_release', { roomId: 'w13-a7-room' });
        const err = await errPromise;
        expect(err.code).toBe('RATE_LIMITED');
      } finally {
        sock.disconnect();
      }
    });
  });

  // ─── K6R-05: the mirror payload is bounded before it is fanned out ───────────────
  // host_state is a PER-ROOM broadcast (socket.to(roomId)) at the store
  // snapshot cadence (~10 Hz), so whatever one hosting console sends is
  // multiplied by every other seat in that room. The schema accepted
  // z.record(z.string(), z.unknown()) + z.array(z.unknown()), which bounded
  // neither the key count, the value sizes, nor the alarm count. Every case
  // below asserts the REJECTION reaches the sender AND that the payload is
  // never relayed to the other seats — the amplification is the defect, not
  // merely the memory used by the sender.
  describe('K6R-05: host_state payload budgets', () => {
    async function seatedHost(roomId: string): Promise<{ host: ClientSocket; follower: ClientSocket }> {
      const instructorToken = mintToken({ operatorId: 'K6R05-INSTR', role: 'instructor', callsign: 'i' });
      const traineeToken = mintToken({ operatorId: 'K6R05-TRAINEE', role: 'trainee', callsign: 't' });
      await createRoom(roomId, instructorToken);
      const host = await connect(instructorToken);
      const follower = await connect(traineeToken);
      const hj = nextEvent(host, 'session_state_update', 3000);
      host.emit('join_room', { roomId });
      await hj;
      const fj = nextEvent(follower, 'session_state_update', 3000);
      follower.emit('join_room', { roomId });
      await fj;
      // Claim the seat with a frame inside the budgets.
      host.emit('host_state', { state: { missionTimeSeconds: 0 }, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));
      return { host, follower };
    }

    /** A snapshot shaped like the real SatelliteState, comfortably inside budget. */
    function realisticState(): Record<string, unknown> {
      const state: Record<string, unknown> = {};
      for (let i = 0; i < 40; i++) state[`channel${i}`] = { value: i * 1.5, unit: 'V' };
      state.battery = {
        cells: Array.from({ length: 8 }, (_, i) => ({ id: i, voltage: 4.1, current: -1.2, temperature: 21 })),
        totalVoltageV: 32.8, stateOfChargePct: 87,
      };
      state.solarArrays = Array.from({ length: 4 }, (_, i) => ({ id: i, generationW: 145, angleDeg: 30 }));
      state.thermalNodes = Array.from({ length: 12 }, (_, i) => ({ id: i, temperatureK: 290 + i }));
      return state;
    }

    it('positive control: a realistic SatelliteState-sized mirror still relays', async () => {
      const { host, follower } = await seatedHost('k6r05-ok-room');
      try {
        const state = realisticState();
        expect(Object.keys(state).length).toBeLessThanOrEqual(256);
        expect(Buffer.byteLength(JSON.stringify(state), 'utf8')).toBeLessThanOrEqual(256 * 1024);
        const mirror = nextEvent<{ state: unknown }>(follower, 'mirror_state', 2000);
        host.emit('host_state', { state, alarms: [{ id: 'A1' }], missionTimeSeconds: 12 });
        const got = await mirror;
        expect((got.state as { battery?: unknown }).battery).toBeDefined();
      } finally {
        host.disconnect();
        follower.disconnect();
      }
    });

    it('rejects a state with more keys than the budget and relays NOTHING to the seats', async () => {
      const { host, follower } = await seatedHost('k6r05-keys-room');
      try {
        // 257 top-level keys: over HOST_STATE_MAX_KEYS (256), but tiny in bytes
        // — the key-count budget must catch it, not the byte budget.
        const flood: Record<string, unknown> = {};
        for (let i = 0; i < 257; i++) flood[`k${i}`] = i;
        expect(Buffer.byteLength(JSON.stringify(flood), 'utf8')).toBeLessThan(256 * 1024);
        const errPromise = nextEvent<{ code?: string }>(host, 'error', 1500);
        host.emit('host_state', { state: flood, alarms: [], missionTimeSeconds: 1 });
        expect((await errPromise).code).toBe('VALIDATION_ERROR');

        // Amplification proof: the rejected frame reached no seat. The next
        // in-budget frame is the ONLY one the follower receives.
        const mirror = nextEvent<{ state: unknown; missionTimeSeconds?: number }>(follower, 'mirror_state', 2000);
        host.emit('host_state', { state: { marker: 'in-budget' }, alarms: [], missionTimeSeconds: 7 });
        const got = await mirror;
        expect((got.state as { marker?: string }).marker).toBe('in-budget');
        expect(got.missionTimeSeconds).toBe(7);
      } finally {
        host.disconnect();
        follower.disconnect();
      }
    });

    it('rejects a state whose SERIALIZED BYTES exceed the budget (few keys, fat values)', async () => {
      const { host, follower } = await seatedHost('k6r05-bytes-room');
      try {
        // Three keys, ~300 KB of payload: well under the key cap, over the
        // byte cap. Only a whole-payload budget catches this.
        const fat = { a: 'x'.repeat(300 * 1024), b: 1, c: 2 };
        expect(Object.keys(fat)).toHaveLength(3);
        const errPromise = nextEvent<{ code?: string }>(host, 'error', 1500);
        host.emit('host_state', { state: fat, alarms: [], missionTimeSeconds: 1 });
        expect((await errPromise).code).toBe('VALIDATION_ERROR');
        const leaked = await new Promise<boolean>((resolve) => {
          const t = setTimeout(() => resolve(false), 400);
          follower.once('mirror_state', () => { clearTimeout(t); resolve(true); });
        });
        expect(leaked, 'oversize frame must not be fanned out to the room').toBe(false);
      } finally {
        host.disconnect();
        follower.disconnect();
      }
    });

    it('rejects an alarms array longer than the budget and relays nothing', async () => {
      const { host, follower } = await seatedHost('k6r05-alarms-room');
      try {
        const alarms = Array.from({ length: 257 }, (_, i) => ({ id: `AL-${i}`, active: true }));
        const errPromise = nextEvent<{ code?: string }>(host, 'error', 1500);
        host.emit('host_state', { state: {}, alarms, missionTimeSeconds: 1 });
        expect((await errPromise).code).toBe('VALIDATION_ERROR');
        const leaked = await new Promise<boolean>((resolve) => {
          const t = setTimeout(() => resolve(false), 400);
          follower.once('mirror_state', () => { clearTimeout(t); resolve(true); });
        });
        expect(leaked).toBe(false);
      } finally {
        host.disconnect();
        follower.disconnect();
      }
    });

    it('accepts exactly the alarm count at the budget edge', async () => {
      const { host, follower } = await seatedHost('k6r05-alarms-edge-room');
      try {
        const alarms = Array.from({ length: 256 }, (_, i) => ({ id: `AL-${i}` }));
        const mirror = nextEvent<{ alarms: unknown[] }>(follower, 'mirror_state', 2000);
        host.emit('host_state', { state: {}, alarms, missionTimeSeconds: 1 });
        expect((await mirror).alarms).toHaveLength(256);
      } finally {
        host.disconnect();
        follower.disconnect();
      }
    });
  });
});


/**
 * K6-06 / D-20: `host_command` journals `parameters: payload.parameters` without
 * a locally visible journalSafeParameters() wrap. VERIFIED CORRECT, and this
 * pins the invariant that makes it correct: the host_command journal write goes
 * through journalRoomEvent, whose entry builder applies
 * `journalSafeParameters(ev.parameters)`. The audit was marked UNVERIFIED
 * because the helper is invisible at the call site — it is one frame up the
 * call graph, not missing.
 *
 * D-20 then closed the WIRE: HostCommandSchema caps the relay payload at 64
 * parameter keys and 16 KiB serialized bytes — the same budgets
 * journalSafeParameters enforces on the evidence record. journalSafeParameters
 * truncation is therefore dead on this path but INTENTIONAL: it remains the
 * defense-in-depth net for any future write path that bypasses HostCommandSchema.
 * The relay's job is to REJECT a pathological payload, not silently truncate
 * it after the fact — that is what the two tests below discriminate.
 */
describe('K6-06/D-20 host_command parameter wire caps', () => {
  it('rejects a 200-key parameters payload at the relay (64-key cap)', async () => {
    const ROOM = 'wire-cap-key-room';
    const instructorToken = mintToken({ operatorId: 'K6-06-KEY-INSTR', role: 'instructor', callsign: 'i' });
    // Trainee seat: the room was created by an instructor and the server
    // permits only ONE instructor per room (ROOM_HAS_INSTRUCTOR), so the
    // hosting socket must be a non-instructor seat.
    const hostToken = mintToken({ operatorId: 'K6-06-KEY-HOST', role: 'trainee', callsign: 'h' });
    await createRoom(ROOM, instructorToken);

    const issuer = await connect(instructorToken);
    const host = await connect(hostToken);
    try {
      const seat = async (sock: ClientSocket, roomId: string) => {
        const joined = nextEvent(sock, 'session_state_update', 3000);
        sock.emit('join_room', { roomId });
        await joined;
      };
      await seat(issuer, ROOM);
      await seat(host, ROOM);
      host.emit('host_state', { state: { missionTimeSeconds: 0 }, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));

      // 200 short scalar keys: per-value valid (scalars, short) and far under
      // the 16 KiB byte cap — the key COUNT is unambiguously the binding bound.
      const parameters: Record<string, number> = {};
      for (let i = 0; i < 200; i++) parameters[`p${i}`] = i;

      const errPromise = nextEvent<{ code?: string }>(issuer, 'error', 2000);
      // FRICTION_RAMP: a recognized alias (canonicalizes to
      // RW2_BEARING_DEGRADATION) so the PARAMETER cap — not fault vocabulary —
      // is the binding rejection under test.
      issuer.emit('host_command', { kind: 'inject', faultType: 'FRICTION_RAMP', intensity: 1, parameters });
      const err = await errPromise;
      expect(err.code).toBe('VALIDATION_ERROR');

      // Rejected at the authority: the host seat never sees the frame.
      await expect(nextEvent(host, 'host_command', 500)).rejects.toThrow('timeout');
    } finally {
      issuer.disconnect();
      host.disconnect();
    }
  });

  it('forwards a 16 KiB-over-budget payload as VALIDATION_ERROR (byte cap)', async () => {
    const ROOM = 'wire-cap-byte-room';
    const instructorToken = mintToken({ operatorId: 'K6-06-BYTE-INSTR', role: 'instructor', callsign: 'i' });
    const hostToken = mintToken({ operatorId: 'K6-06-BYTE-HOST', role: 'trainee', callsign: 'h' });
    await createRoom(ROOM, instructorToken);

    const issuer = await connect(instructorToken);
    const host = await connect(hostToken);
    try {
      const seat = async (sock: ClientSocket, roomId: string) => {
        const joined = nextEvent(sock, 'session_state_update', 3000);
        sock.emit('join_room', { roomId });
        await joined;
      };
      await seat(issuer, ROOM);
      await seat(host, ROOM);
      host.emit('host_state', { state: { missionTimeSeconds: 0 }, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));

      // 64 keys (AT the key cap) x 256-char values (AT the per-value cap):
      // values alone serialise to 16384 bytes, and JSON key/quote/separator
      // overhead pushes the whole object past 16 KiB — so the BYTE cap, not
      // the key cap, is the binding bound.
      const parameters: Record<string, string> = {};
      for (let i = 0; i < 64; i++) parameters[`k${i}`] = 'x'.repeat(256);

      const errPromise = nextEvent<{ code?: string }>(issuer, 'error', 2000);
      // FRICTION_RAMP is a recognized alias, so the BYTE cap — not fault
      // vocabulary — is the binding rejection under test.
      issuer.emit('host_command', { kind: 'inject', faultType: 'FRICTION_RAMP', intensity: 1, parameters });
      const err = await errPromise;
      expect(err.code).toBe('VALIDATION_ERROR');
    } finally {
      issuer.disconnect();
      host.disconnect();
    }
  });

  it('relays and journals a 64-key payload in full — AT the cap, not over it', async () => {
    const ROOM = 'wire-cap-boundary-room';
    const instructorToken = mintToken({ operatorId: 'K6-06-AT-INSTR', role: 'instructor', callsign: 'i' });
    const hostToken = mintToken({ operatorId: 'K6-06-AT-HOST', role: 'trainee', callsign: 'h' });
    await createRoom(ROOM, instructorToken);

    const issuer = await connect(instructorToken);
    const host = await connect(hostToken);
    try {
      const seat = async (sock: ClientSocket, roomId: string) => {
        const joined = nextEvent(sock, 'session_state_update', 3000);
        sock.emit('join_room', { roomId });
        await joined;
      };
      await seat(issuer, ROOM);
      await seat(host, ROOM);
      host.emit('host_state', { state: { missionTimeSeconds: 0 }, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));

      const parameters: Record<string, number> = {};
      for (let i = 0; i < 64; i++) parameters[`p${i}`] = i;

      const relayed = nextEvent<{ kind: string; faultType?: string; parameters?: Record<string, unknown> }>(host, 'host_command', 2000);
      // FRICTION_RAMP is a recognized alias: the relay must carry the
      // CANONICAL token (RW2_BEARING_DEGRADATION), not the raw alias.
      issuer.emit('host_command', { kind: 'inject', faultType: 'FRICTION_RAMP', intensity: 1, parameters });
      const frame = await relayed;
      expect(frame.faultType).toBe('RW2_BEARING_DEGRADATION');
      expect(Object.keys(frame.parameters ?? {}).length).toBe(64);

      await new Promise((r) => setTimeout(r, 150));
      const journalRes = await fetch(`${serverUrl}/api/rooms/${ROOM}/journal`, {
        headers: { authorization: `Bearer ${instructorToken}` },
      });
      expect(journalRes.status).toBe(200);
      const journal = (await journalRes.json()) as {
        events: Array<{ kind: string; faultType?: string; parameters?: Record<string, unknown> }>;
      };
      const entry = [...journal.events].reverse().find((e) => e.kind === 'inject');
      expect(entry, 'the host_command intent must be journaled').toBeDefined();
      // The journaled fault is the canonical name, not the raw alias sent.
      expect(entry!.faultType).toBe('RW2_BEARING_DEGRADATION');
      // journalSafeParameters passes a wire-legal payload through untouched —
      // with the wire caps in place its truncation branch is unreachable from
      // this relay (intentional defense-in-depth, not the active bound).
      expect(Object.keys(entry!.parameters ?? {}).length).toBe(64);
      expect(entry!.parameters!['p0']).toBe(0);
    } finally {
      issuer.disconnect();
      host.disconnect();
    }
  });
});

/**
 * G1-server canonicalization (host_command relay): the same normalizeFaultType
 * boundary as inject_anomaly. Alias tokens relay AND journal under the
 * canonical twin name; unknown tokens are refused with VALIDATION_ERROR at
 * the relay — never delivered to the host seat, never journaled as injected.
 */
describe('fault-token canonicalization (host_command)', () => {
  async function setupHostedRoom(roomId: string): Promise<{ issuer: ClientSocket; host: ClientSocket; instructorToken: string }> {
    const instructorToken = mintToken({ operatorId: `CANON-HOST-INSTR-${roomId}`, role: 'instructor', callsign: 'i' });
    const hostToken = mintToken({ operatorId: `CANON-HOST-SEAT-${roomId}`, role: 'trainee', callsign: 'h' });
    await createRoom(roomId, instructorToken);
    const issuer = await connect(instructorToken);
    const host = await connect(hostToken);
    const seat = async (sock: ClientSocket) => {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId });
      await joined;
    };
    await seat(issuer);
    await seat(host);
    host.emit('host_state', { state: { missionTimeSeconds: 0 }, alarms: [], missionTimeSeconds: 0 });
    await new Promise((r) => setTimeout(r, 100));
    return { issuer, host, instructorToken };
  }

  it('alias faultType relays and journals under the canonical name', async () => {
    const { issuer, host, instructorToken } = await setupHostedRoom('canon-host-alias');
    try {
      const relayed = nextEvent<{ kind: string; faultType?: string }>(host, 'host_command', 2000);
      // BAT_CELL2_THERMAL_RUNAWAY is the FMECA-style alias for the battery fault.
      issuer.emit('host_command', { kind: 'inject', faultType: 'BAT_CELL2_THERMAL_RUNAWAY', intensity: 1.2 });
      const frame = await relayed;
      expect(frame.kind).toBe('inject');
      expect(frame.faultType).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');

      await new Promise((r) => setTimeout(r, 150));
      const journalRes = await fetch(`${serverUrl}/api/rooms/canon-host-alias/journal`, {
        headers: { authorization: `Bearer ${instructorToken}` },
      });
      expect(journalRes.status).toBe(200);
      const journal = (await journalRes.json()) as {
        events: Array<{ kind: string; faultType?: string; label?: string }>;
      };
      const entry = [...journal.events].reverse().find((e) => e.kind === 'inject');
      expect(entry, 'the host inject intent must be journaled').toBeDefined();
      expect(entry!.faultType).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
      expect(entry!.label).toContain('BATTERY_CELL2_THERMAL_RUNAWAY');
    } finally {
      issuer.disconnect();
      host.disconnect();
    }
  });

  it('unknown faultType is rejected at the relay: not delivered, not journaled', async () => {
    const { issuer, host, instructorToken } = await setupHostedRoom('canon-host-unknown');
    try {
      const errPromise = nextEvent<{ code?: string }>(issuer, 'error', 2000);
      issuer.emit('host_command', { kind: 'inject', faultType: 'DEFINITELY_NOT_A_FAULT', intensity: 1 });
      const err = await errPromise;
      expect(err.code).toBe('VALIDATION_ERROR');

      // Rejected at the authority: the host seat never sees the frame.
      await expect(nextEvent(host, 'host_command', 500)).rejects.toThrow('timeout');

      await new Promise((r) => setTimeout(r, 150));
      const journalRes = await fetch(`${serverUrl}/api/rooms/canon-host-unknown/journal`, {
        headers: { authorization: `Bearer ${instructorToken}` },
      });
      expect(journalRes.status).toBe(200);
      const journal = (await journalRes.json()) as {
        events: Array<{ kind: string; faultType?: string }>;
      };
      expect(journal.events.some((e) => e.kind === 'inject' && e.faultType === 'DEFINITELY_NOT_A_FAULT')).toBe(false);
      expect(journal.events.some((e) => e.faultType === 'DEFINITELY_NOT_A_FAULT')).toBe(false);
    } finally {
      issuer.disconnect();
      host.disconnect();
    }
  });

  it('known canonical faultType relays unchanged', async () => {
    const { issuer, host } = await setupHostedRoom('canon-host-known');
    try {
      const relayed = nextEvent<{ kind: string; faultType?: string }>(host, 'host_command', 2000);
      issuer.emit('host_command', { kind: 'inject', faultType: 'PROPULSION_OVERPRESSURE', intensity: 1 });
      const frame = await relayed;
      expect(frame.kind).toBe('inject');
      expect(frame.faultType).toBe('PROPULSION_OVERPRESSURE');
    } finally {
      issuer.disconnect();
      host.disconnect();
    }
  });
});