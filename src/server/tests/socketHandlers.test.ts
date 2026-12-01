/**
 * A-06: socket.io handler tests — join_room, inject_anomaly, telecommand_uplink.
 *
 * Spins up the server in-process on an ephemeral port and connects a
 * socket.io-client. Covers:
 *   - join_room happy path (instructor creates room, trainee joins)
 *   - SRV-H1: role cannot be overridden via the join payload (JWT only)
 *   - inject_anomaly forbidden for non-instructor
 *   - inject_anomaly rate-limited after 5 hits in 10s
 *   - telecommand_uplink role gating (whitelist for trainee)
 *   - schema validation (invalid bodies emit error)
 *   - SRV-H4/H5: telemetry CSV crash guards (safeParseSequence, source errors)
 *   - SRV-M9: clear_faults RBAC + activeFaults cap (FAULTS_FULL)
 *   - SRV-M8: POST /api/rooms per-instructor quota + stale-session sweep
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
let io: import('socket.io').Server;
let httpServer: import('http').Server;
let _app: import('express').Express;
let srvMod: typeof import('../src/server.js');

function mintToken(payload: object): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  srvMod = mod;
  _app = mod.__test__.app;
  io = mod.__test__.io;
  httpServer = mod.__test__.server;
  // server.listen was skipped in test mode — bind now on an ephemeral port.
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) {
    serverUrl = `http://127.0.0.1:${addr.port}`;
  }
});

afterAll(async () => {
  io.close();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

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

/**
 * Poll a synchronous predicate until true, or fail after the deadline.
 *
 * WHY THIS EXISTS (SRV-M1 ghost-trainee flake). The room-A GC runs on the
 * trainee's `join_room` path, but the `session_state_update` the test awaits is
 * emitted BEFORE the GC completes. Under parallel suite load the assertion ran
 * before the handler finished and failed ~half the time (`activeSessions.has(
 * 'ROOM-M1-A')` expected false, got true) — the property is real, the test was
 * asserting on event ORDER the server does not guarantee. Poll instead.
 */
async function waitUntil(cond: () => boolean, timeoutMs = 2000, label = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timeout waiting for ${label}`);
}

/**
 * Pre-create a room via POST /api/rooms so the S-04 canJoinRoom gate passes
 * (rooms are no longer auto-created on socket join — instructor must issue
 * the room first via the HTTP endpoint).
 */
async function createRoom(roomId: string, instructorToken: string): Promise<void> {
  const res = await fetch(`${serverUrl}/api/rooms`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${instructorToken}`,
    },
    body: JSON.stringify({ roomId, spacecraftId: 'pixxel-firefly-01', scenarioId: 'SCN-ADCS-01' }),
  });
  if (!res.ok && res.status !== 409) {
    throw new Error(`createRoom failed: ${res.status} ${await res.text()}`);
  }
}

describe('socket.io handlers', () => {
  it('rejects connections without a valid JWT', async () => {
    try {
      await connect(null);
      throw new Error('expected connect to fail');
    } catch (err) {
      expect((err as Error).message).toMatch(/Authentication/);
    }
  });

  it('join_room emits session_state_update for an existing room', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-1', role: 'instructor', callsign: 'I1' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-1', role: 'trainee', callsign: 'T1' });
    await createRoom('ROOM-S1', instructorToken);

    const instrSock = await connect(instructorToken);
    const traineeSock = await connect(traineeToken);

    // Both subscribe to the room broadcast.
    const stateFromInstr = nextEvent<{ roomId: string; instructorSocketId?: string }>(instrSock, 'session_state_update');
    const stateFromTrainee = nextEvent<{ roomId: string; instructorSocketId?: string }>(traineeSock, 'session_state_update');

    instrSock.emit('join_room', { roomId: 'ROOM-S1' });
    await stateFromInstr;
    traineeSock.emit('join_room', { roomId: 'ROOM-S1' });
    const state = await stateFromTrainee;

    expect(state.roomId).toBe('ROOM-S1');
    expect(state.instructorSocketId).toBeTruthy();

    instrSock.disconnect();
    traineeSock.disconnect();
  });

  it('join_room rejects bodies that violate the Zod schema', async () => {
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-2', role: 'trainee', callsign: 'T2' });
    const sock = await connect(traineeToken);
    const errPromise = nextEvent<{ code: string }>(sock, 'error');
    // Invalid spacecraftId (not in the allowlist) → VALIDATION_ERROR
    sock.emit('join_room', { roomId: 'ROOM-VALID', spacecraftId: 'NOT-ON-LIST' });
    const err = await errPromise;
    expect(err.code).toBe('VALIDATION_ERROR');
    sock.disconnect();
  });

  it('join_room rejects an unknown room with ROOM_NOT_FOUND', async () => {
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-2B', role: 'trainee', callsign: 'T2B' });
    const sock = await connect(traineeToken);
    const errPromise = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('join_room', { roomId: 'ROOM-DOES-NOT-EXIST' });
    const err = await errPromise;
    expect(err.code).toBe('ROOM_NOT_FOUND');
    sock.disconnect();
  });

  it('inject_anomaly is forbidden for trainee role', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-3', role: 'instructor', callsign: 'I3' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-3', role: 'trainee', callsign: 'T3' });
    await createRoom('ROOM-S3', instructorToken);
    const instrSock = await connect(instructorToken);
    const sock = await connect(traineeToken);
    const instrJoined = nextEvent<unknown>(instrSock, 'session_state_update');
    instrSock.emit('join_room', { roomId: 'ROOM-S3' });
    await instrJoined;
    const traineeJoined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-S3' });
    await traineeJoined;
    const errP = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('inject_anomaly', { roomId: 'ROOM-S3', faultType: 'RW2_BEARING_DEGRADATION' });
    const err = await errP;
    expect(err.code).toBe('FORBIDDEN');
    instrSock.disconnect();
    sock.disconnect();
  });

  it('inject_anomaly is allowed for instructor and emits anomaly_triggered', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-4', role: 'instructor', callsign: 'I4' });
    await createRoom('ROOM-S4', instructorToken);
    const sock = await connect(instructorToken);
    const joined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-S4' });
    await joined;
    const triggered = nextEvent<{ faultType: string; intensity: number; injectedBy: string }>(sock, 'anomaly_triggered');
    sock.emit('inject_anomaly', { roomId: 'ROOM-S4', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.5 });
    const body = await triggered;
    expect(body.faultType).toBe('RW2_BEARING_DEGRADATION');
    expect(body.intensity).toBe(1.5);
    expect(body.injectedBy).toBe('FC-S-INSTR-4');
    sock.disconnect();
  });

  it('inject_anomaly rate-limits after 5 hits in 10s', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-5', role: 'instructor', callsign: 'I5' });
    await createRoom('ROOM-S5', instructorToken);
    const sock = await connect(instructorToken);
    const joined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-S5' });
    await joined;

    // First 5 should succeed (anomaly_triggered).
    for (let i = 0; i < 5; i++) {
      const p = nextEvent<unknown>(sock, 'anomaly_triggered', 2000);
      sock.emit('inject_anomaly', { roomId: 'ROOM-S5', faultType: 'RW2_BEARING_DEGRADATION' });
      await p;
    }
    // 6th should be rate-limited (error event with RATE_LIMITED).
    const errP = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('inject_anomaly', { roomId: 'ROOM-S5', faultType: 'RW2_BEARING_DEGRADATION' });
    const err = await errP;
    expect(err.code).toBe('RATE_LIMITED');
    sock.disconnect();
  });

  it('telecommand_uplink allows a whitelisted trainee-safe command', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-6', role: 'instructor', callsign: 'I6' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-6', role: 'trainee', callsign: 'T6' });
    await createRoom('ROOM-S6', instructorToken);
    const instrSock = await connect(instructorToken);
    const sock = await connect(traineeToken);
    const instrJoined = nextEvent<unknown>(instrSock, 'session_state_update');
    instrSock.emit('join_room', { roomId: 'ROOM-S6' });
    await instrJoined;
    const traineeJoined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-S6' });
    await traineeJoined;
    // S1 M-6: telecommand_executed is gated on a LIVE host seat — the trainee
    // hosts before uplinking (mirrors the real console flow).
    sock.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
    await new Promise((r) => setTimeout(r, 100));
    const executed = nextEvent<{ commandName: string }>(sock, 'telecommand_executed');
    sock.emit('telecommand_uplink', { roomId: 'ROOM-S6', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: {} });
    const body = await executed;
    expect(body.commandName).toBe('TELEMETRY_QUERY_ADCS_SUBSYSTEM');
    instrSock.disconnect();
    sock.disconnect();
  });

  it('telecommand_uplink blocks a non-whitelisted command for trainee', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-7', role: 'instructor', callsign: 'I7' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-7', role: 'trainee', callsign: 'T7' });
    await createRoom('ROOM-S7', instructorToken);
    const instrSock = await connect(instructorToken);
    const sock = await connect(traineeToken);
    const instrJoined = nextEvent<unknown>(instrSock, 'session_state_update');
    instrSock.emit('join_room', { roomId: 'ROOM-S7' });
    await instrJoined;
    const traineeJoined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-S7' });
    await traineeJoined;
    const errP = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('telecommand_uplink', { roomId: 'ROOM-S7', commandName: 'ADCS_SWITCH_WHEEL_SPARE' });
    const err = await errP;
    expect(err.code).toBe('FORBIDDEN');
    instrSock.disconnect();
    sock.disconnect();
  });

  it('join_room rate-limits after 10 hits in 60s', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-RL', role: 'instructor', callsign: 'IRL' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-RL', role: 'trainee', callsign: 'TRL' });
    // Pre-create 10 rooms so each request passes the S-04 gate.
    // SRV-M8 note: each room is minted by a distinct instructor operator —
    // a single operator would hit the 8-live-room quota on the 9th room.
    for (let i = 0; i < 10; i++) {
      const roomInstructorToken = mintToken({ operatorId: `FC-S-INSTR-RL-${i}`, role: 'instructor', callsign: `IRL-${i}` });
      await createRoom(`ROOM-RL-${i}`, roomInstructorToken);
    }
    const instrSock = await connect(instructorToken);
    const sock = await connect(traineeToken);

    // Burn 10 successful joins on distinct roomIds (instructor joins all,
    // trainee joins all sequentially). Each emits session_state_update.
    const instrJoinDone: Promise<unknown>[] = [];
    for (let i = 0; i < 10; i++) {
      const p = nextEvent<unknown>(instrSock, 'session_state_update', 2000);
      instrSock.emit('join_room', { roomId: `ROOM-RL-${i}` });
      instrJoinDone.push(p);
    }
    await Promise.all(instrJoinDone);
    const traineeJoinDone: Promise<unknown>[] = [];
    for (let i = 0; i < 10; i++) {
      const p = nextEvent<unknown>(sock, 'session_state_update', 2000);
      sock.emit('join_room', { roomId: `ROOM-RL-${i}` });
      traineeJoinDone.push(p);
    }
    await Promise.all(traineeJoinDone);
    // Trainee has now exhausted the 10/60s cap; the 11th attempt should be rate-limited.
    const errP = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('join_room', { roomId: 'ROOM-RL-OVERFLOW' });
    const err = await errP;
    expect(err.code).toBe('RATE_LIMITED');
    instrSock.disconnect();
    sock.disconnect();
  });
});

/**
 * SRV-H1 regression: the client-controlled `role` field was removed from
 * JoinRoomSchema (zod strips unknown keys, so sending it is harmless). The
 * mission role must be derived exclusively from the verified JWT.
 */
describe('SRV-H1: join_room role override removed', () => {
  it('a trainee sending role:"instructor" cannot claim the instructor seat', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-H1', role: 'instructor', callsign: 'IH1' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-H1', role: 'trainee', callsign: 'TH1' });
    await createRoom('ROOM-SH1', instructorToken);
    const instrSock = await connect(instructorToken);
    const traineeSock = await connect(traineeToken);

    // Instructor joins first and legitimately claims the seat.
    const instrState = nextEvent<{ roomId: string; instructorSocketId?: string }>(instrSock, 'session_state_update');
    instrSock.emit('join_room', { roomId: 'ROOM-SH1' });
    await instrState;

    // Spoof attempt: payload role must be ignored. session_state_update is the
    // session broadcast — it must still name the real instructor, and the
    // trainee must land in traineeSocketIds, not the instructor seat.
    const spoofState = nextEvent<{ roomId: string; instructorSocketId?: string; traineeSocketIds: string[] }>(traineeSock, 'session_state_update');
    traineeSock.emit('join_room', { roomId: 'ROOM-SH1', role: 'instructor' });
    const state = await spoofState;
    expect(state.roomId).toBe('ROOM-SH1');
    expect(state.instructorSocketId).toBe(instrSock.id);
    expect(state.instructorSocketId).not.toBe(traineeSock.id);
    expect(state.traineeSocketIds).toContain(traineeSock.id);

    instrSock.disconnect();
    traineeSock.disconnect();
  });

  it('a trainee sending role:"instructor" still hits the NO_INSTRUCTOR gate on an unowned room', async () => {
    // The room exists but no instructor ever joined: the JWT role (trainee)
    // must gate the join via canJoinRoom regardless of the payload role.
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-H1B', role: 'instructor', callsign: 'IH1B' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-H1B', role: 'trainee', callsign: 'TH1B' });
    await createRoom('ROOM-SH1B', instructorToken);
    const traineeSock = await connect(traineeToken);
    const errP = nextEvent<{ code: string }>(traineeSock, 'error');
    traineeSock.emit('join_room', { roomId: 'ROOM-SH1B', role: 'instructor' });
    const err = await errP;
    expect(err.code).toBe('NO_INSTRUCTOR');
    traineeSock.disconnect();
  });

  it('an instructor token does claim the instructor seat', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-H1C', role: 'instructor', callsign: 'IH1C' });
    await createRoom('ROOM-SH1C', instructorToken);
    const sock = await connect(instructorToken);
    const stateP = nextEvent<{ roomId: string; instructorSocketId?: string; traineeSocketIds: string[] }>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-SH1C' });
    const state = await stateP;
    expect(state.roomId).toBe('ROOM-SH1C');
    expect(state.instructorSocketId).toBe(sock.id);
    expect(state.traineeSocketIds).not.toContain(sock.id);
    sock.disconnect();
  });
});

/**
 * SRV-H4/H5 regression: crash guards for the telemetry CSV routes. A malformed
 * anomaly_sequences cell or an unreadable source file must degrade gracefully,
 * never crash the process (Express 4 does not catch async errors).
 */
describe('SRV-H4/H5: telemetry CSV crash guards', () => {
  it('safeParseSequence returns [] for malformed or non-array cells instead of throwing', () => {
    const { safeParseSequence } = srvMod.__test__;
    expect(safeParseSequence('[[100, 200],[300, 400]]')).toEqual([[100, 200], [300, 400]]);
    expect(safeParseSequence('{not json')).toEqual([]);
    // Valid JSON that is not an array must also degrade to [].
    expect(safeParseSequence('"a plain string"')).toEqual([]);
    expect(safeParseSequence('')).toEqual([]);
    expect(safeParseSequence(null)).toEqual([]);
    expect(safeParseSequence(undefined)).toEqual([]);
  });

  it('streamCsvFile resolves null (no crash) when the source read stream errors', async () => {
    // A directory emits EISDIR from the fs read stream — the exact unguarded
    // source-error path (SRV-H5) that used to crash the process.
    const result = await srvMod.__test__.streamCsvFile(path.resolve(__dirname, '..'));
    expect(result).toBeNull();
  });
});

/**
 * SRV-M9 regression: session.activeFaults grew unbounded and had no clear
 * path. The instructor now gets a clear_faults event (RBAC mirrors
 * inject_anomaly) that empties the list and broadcasts session_state_update,
 * and distinct fault injects are capped at 16 per room (FAULTS_FULL beyond).
 */
describe('SRV-M9: clear_faults + activeFaults cap', () => {
  it('clear_faults is forbidden for trainee role', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-M9A', role: 'instructor', callsign: 'IM9A' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-M9A', role: 'trainee', callsign: 'TM9A' });
    await createRoom('ROOM-M9A', instructorToken);
    const instrSock = await connect(instructorToken);
    const sock = await connect(traineeToken);
    const instrJoined = nextEvent<unknown>(instrSock, 'session_state_update');
    instrSock.emit('join_room', { roomId: 'ROOM-M9A' });
    await instrJoined;
    const traineeJoined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-M9A' });
    await traineeJoined;
    const errP = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('clear_faults', { roomId: 'ROOM-M9A' });
    const err = await errP;
    expect(err.code).toBe('FORBIDDEN');
    instrSock.disconnect();
    sock.disconnect();
  });

  it('instructor clear_faults empties the list, broadcasts, and inject works after clear', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-M9B', role: 'instructor', callsign: 'IM9B' });
    await createRoom('ROOM-M9B', instructorToken);
    const sock = await connect(instructorToken);
    const joined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-M9B' });
    await joined;

    const triggered = nextEvent<unknown>(sock, 'anomaly_triggered');
    sock.emit('inject_anomaly', { roomId: 'ROOM-M9B', faultType: 'RW2_BEARING_DEGRADATION' });
    await triggered;
    const session = srvMod.__test__.activeSessions.get('ROOM-M9B');
    expect(session?.activeFaults).toContain('RW2_BEARING_DEGRADATION');

    const cleared = nextEvent<{ activeFaults: string[] }>(sock, 'session_state_update');
    sock.emit('clear_faults', { roomId: 'ROOM-M9B' });
    const state = await cleared;
    expect(state.activeFaults).toEqual([]);

    // The cap is freed and the list emptied — a fresh inject still works.
    const retriggered = nextEvent<{ faultType: string }>(sock, 'anomaly_triggered');
    sock.emit('inject_anomaly', { roomId: 'ROOM-M9B', faultType: 'EPS_BUS_UNDERVOLT' });
    const body = await retriggered;
    expect(body.faultType).toBe('EPS_BUS_UNDERVOLT');
    sock.disconnect();
  });

  it('inject_anomaly refuses the 17th distinct fault with FAULTS_FULL', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-M9C', role: 'instructor', callsign: 'IM9C' });
    await createRoom('ROOM-M9C', instructorToken);
    const sock = await connect(instructorToken);
    const joined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-M9C' });
    await joined;

    // Fill the 16-slot fault list. Reset the inject limiter between hits —
    // this test targets the SRV-M9 cap, not the 5/10s inject rate limit.
    for (let i = 0; i < 16; i++) {
      srvMod.__test__.injectRateLimiter.reset(sock.id);
      const p = nextEvent<unknown>(sock, 'anomaly_triggered', 2000);
      sock.emit('inject_anomaly', { roomId: 'ROOM-M9C', faultType: `FAULT_TYPE_${i}` });
      await p;
    }
    srvMod.__test__.injectRateLimiter.reset(sock.id);
    const errP = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('inject_anomaly', { roomId: 'ROOM-M9C', faultType: 'FAULT_TYPE_16' });
    const err = await errP;
    expect(err.code).toBe('FAULTS_FULL');
    sock.disconnect();
  });
});

/**
 * SRV-M8 regression: no per-instructor room quota, and unclaimed rooms were
 * immortal without Redis. POST /api/rooms now enforces an 8-live-room quota
 * per operator (429 ROOM_QUOTA), the session carries createdAt, and the
 * stale-session sweep runs unconditionally (24h hard lifetime + 2h for
 * unclaimed rooms) and is exposed via __test__ for direct invocation.
 */
describe('SRV-M8: room quota + stale-session sweep', () => {
  it('POST /api/rooms returns 429 ROOM_QUOTA on the 9th room for one instructor', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-QUOTA', role: 'instructor', callsign: 'IQ' });
    for (let i = 0; i < 8; i++) {
      const res = await fetch(`${serverUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${instructorToken}` },
        body: JSON.stringify({ roomId: `ROOM-QUOTA-${i}` }),
      });
      expect(res.status).toBe(201);
    }
    const ninth = await fetch(`${serverUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${instructorToken}` },
      body: JSON.stringify({ roomId: 'ROOM-QUOTA-8' }),
    });
    expect(ninth.status).toBe(429);
    const body = (await ninth.json()) as { code?: string };
    expect(body.code).toBe('ROOM_QUOTA');
  });

  it('sweepStaleSessions deletes an old unclaimed room and keeps fresh rooms', () => {
    const { activeSessions, sweepStaleSessions } = srvMod.__test__;
    const now = Date.now();
    const base = {
      scenarioId: 'SCN-ADCS-01',
      spacecraftId: 'pixxel-firefly-01',
      traineeSocketIds: [] as string[],
      activeFaults: [] as string[],
    };
    activeSessions.set('ROOM-GC-OLD', {
      ...base,
      roomId: 'ROOM-GC-OLD',
      sessionStartTime: now - 3 * 3600 * 1000,
      createdAt: now - 3 * 3600 * 1000, // unclaimed for 3h → swept
      createdBy: 'FC-GC-OLD',
    });
    activeSessions.set('ROOM-GC-FRESH', {
      ...base,
      roomId: 'ROOM-GC-FRESH',
      sessionStartTime: now,
      createdAt: now, // fresh unclaimed room → kept
      createdBy: 'FC-GC-FRESH',
    });
    activeSessions.set('ROOM-GC-DAY', {
      ...base,
      roomId: 'ROOM-GC-DAY',
      traineeSocketIds: ['trainee-socket-1'], // occupied, but past the 24h hard lifetime
      sessionStartTime: now - 25 * 3600 * 1000,
      createdAt: now - 25 * 3600 * 1000,
      createdBy: 'FC-GC-DAY',
    });
    const pruned = sweepStaleSessions(now);
    expect(pruned).toBeGreaterThanOrEqual(2);
    expect(activeSessions.has('ROOM-GC-OLD')).toBe(false);
    expect(activeSessions.has('ROOM-GC-DAY')).toBe(false);
    expect(activeSessions.has('ROOM-GC-FRESH')).toBe(true);
    // Cleanup so the sweep leaves a pristine store for any later inspection.
    activeSessions.delete('ROOM-GC-FRESH');
  });
});

/**
 * SRV-M1 regression: joining a second room silently overwrote
 * socketRoomMap, leaving the socket id in the previous session's
 * traineeSocketIds forever — those rooms never GC'd and MAX_TRAINEES filled
 * with phantoms. join_room must now detach from the previous room (leave +
 * roster cleanup + broadcast) and run the same empty-room GC as disconnect.
 */
describe('SRV-M1: ghost trainees on room re-join', () => {
  it('joining room B detaches the socket from room A and GCs A when it becomes empty', async () => {
    const instrAToken = mintToken({ operatorId: 'FC-S-INSTR-M1A', role: 'instructor', callsign: 'IM1A' });
    const instrBToken = mintToken({ operatorId: 'FC-S-INSTR-M1B', role: 'instructor', callsign: 'IM1B' });
    const traineeToken = mintToken({ operatorId: 'FC-S-TRAINEE-M1', role: 'trainee', callsign: 'TM1' });
    await createRoom('ROOM-M1-A', instrAToken);
    await createRoom('ROOM-M1-B', instrBToken);

    const instrA = await connect(instrAToken);
    const instrB = await connect(instrBToken);
    const trainee = await connect(traineeToken);

    // Instructor + trainee join room A.
    const aJoined = nextEvent<unknown>(instrA, 'session_state_update');
    instrA.emit('join_room', { roomId: 'ROOM-M1-A' });
    await aJoined;
    const tJoinedA = nextEvent<unknown>(trainee, 'session_state_update');
    trainee.emit('join_room', { roomId: 'ROOM-M1-A' });
    await tJoinedA;
    expect(srvMod.__test__.activeSessions.get('ROOM-M1-A')!.traineeSocketIds).toContain(trainee.id);

    // Instructor A leaves: room A survives, held up only by the trainee.
    const aLeft = nextEvent<{ traineeSocketIds: string[] }>(trainee, 'session_state_update');
    instrA.disconnect();
    await aLeft;
    expect(srvMod.__test__.activeSessions.has('ROOM-M1-A')).toBe(true);

    // Trainee re-joins into room B. The old binding must be cleaned up and
    // the now-empty room A must be GC'd via the disconnect-equivalent path.
    const bJoined = nextEvent<unknown>(instrB, 'session_state_update');
    instrB.emit('join_room', { roomId: 'ROOM-M1-B' });
    await bJoined;
    const tJoinedB = nextEvent<unknown>(trainee, 'session_state_update');
    trainee.emit('join_room', { roomId: 'ROOM-M1-B' });
    await tJoinedB;

    // Room A emptied and must be GC'd via the re-join path. Poll: the awaited
    // state event precedes the GC, so a synchronous read races the handler.
    await waitUntil(() => !srvMod.__test__.activeSessions.has('ROOM-M1-A'), 4000, 'room A GC');
    expect(srvMod.__test__.activeSessions.get('ROOM-M1-B')!.traineeSocketIds).toContain(trainee.id);

    // Disconnecting now must clean only room B (A is already gone and must
    // not resurrect any phantom roster entry anywhere).
    const bDeparted = nextEvent<{ traineeSocketIds: string[] }>(instrB, 'session_state_update');
    trainee.disconnect();
    const bState = await bDeparted;
    expect(bState.traineeSocketIds).not.toContain(trainee.id);
    expect(srvMod.__test__.activeSessions.has('ROOM-M1-A')).toBe(false);
    instrB.disconnect();
  });
});

/**
 * SRV-M13 regression: gcSocketRoomMap evicted bindings in insertion order and
 * could drop the binding of a socket that was still connected (a ghost-trainee
 * feed — the session roster kept the id while the map forgot the room). Live
 * sockets must be skipped; dead ids are still evicted first.
 */
describe('SRV-M13: socketRoomMap GC skips live sockets', () => {
  it('evicts dead bindings first and never a live socket binding', () => {
    const { socketRoomMap, gcSocketRoomMap } = srvMod.__test__;
    try {
      // Start from a known map state (earlier tests may have left bindings).
      socketRoomMap.clear();
      socketRoomMap.set('dead-1', 'ROOM-GCX');
      socketRoomMap.set('live-1', 'ROOM-GCY');
      socketRoomMap.set('dead-2', 'ROOM-GCZ');
      // Fill past the 1000-entry cap (with margin) so the GC has work to do.
      for (let i = 0; socketRoomMap.size < 1005; i++) {
        socketRoomMap.set(`filler-${i}`, `ROOM-FILLER-${i}`);
      }
      // size 1005 → toDelete = 5: dead-1, dead-2 and three fillers go;
      // 'live-1' must be skipped in insertion order.
      gcSocketRoomMap(new Set(['live-1']));
      expect(socketRoomMap.has('dead-1')).toBe(false);
      expect(socketRoomMap.has('dead-2')).toBe(false);
      expect(socketRoomMap.has('live-1')).toBe(true);
      expect(socketRoomMap.size).toBe(1000);
    } finally {
      socketRoomMap.clear();
    }
  });
});

/**
 * SRV-M11 regression: streamCsvFile already counted rows to EOF but discarded
 * the total (`void totalRows`), and the opssat route reported the capped
 * rows.length as pagination.totalRows. The counted total must now be returned,
 * and the route slice must be served from an mtime-keyed TTL cache.
 */
describe('SRV-M11: streamCsvFile real totalRows + opssat TTL cache', () => {
  it('streamCsvFile reports the true row count even when maxRows caps the slice', async () => {
    const tmp = path.join(__dirname, `tmp-srvm11-${Date.now()}.csv`);
    fs.writeFileSync(tmp, 'a,b\n1,2\n3,4\n5,6\n');
    try {
      const result = await srvMod.__test__.streamCsvFile(tmp, { maxRows: 2 });
      expect(result?.rows).toHaveLength(2);
      expect(result?.totalRows).toBe(3);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });

  it('getOpssatSlice serves the cached entry within the TTL and reports real totals', async () => {
    // Dataset is present in this repo; skip gracefully if a checkout omits it.
    const opssatCsv = path.resolve(__dirname, '../../../datasets/raw/opssat_segments.csv');
    if (!fs.existsSync(opssatCsv)) return;
    const { getOpssatSlice } = srvMod.__test__;
    const first = await getOpssatSlice();
    expect(first).not.toBeNull();
    const second = await getOpssatSlice();
    expect(second).toBe(first); // same object → cache hit, no re-parse
    expect(first!.totalRows).toBeGreaterThanOrEqual(first!.rows.length);
  });
});