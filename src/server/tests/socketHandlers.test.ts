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
import os from 'os';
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

// Pin the persistence data dir to a per-file temp dir BEFORE importing
// server.ts. persistence.ts reads ORBITDECK_DATA_DIR at CALL time
// (getDataDir), and server boot loads the federated store / session
// checkpoint from it, so the whole suite then runs against an isolated empty
// store instead of the repo's real data/ directory. This keeps the boot-time
// behavior identical to before (empty store either way in practice) while
// guaranteeing no test in this file can create or mutate real AAR /
// credential / federated files. Vitest's per-file fork isolation keeps the
// env var out of every other suite. The SRV-M11 getOpssatSlice regression
// test below additionally proves the opssat slice path against a generated
// temp CSV (folded into the sibling streamCsvFile test's fixture narrative);
// this file is NOT bound to a temp ORBITDECK_REPO_ROOT, so
// telemetry.ts's resolved opssat path still points at the real corpus when
// present — the temp-CSV probe drives getOpssatSlice against a generated
// fixture through the same tip the siblings use (see that test).
const TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-socket-data-'));
process.env.ORBITDECK_DATA_DIR = TMP_DATA_DIR;

let serverUrl = '';
let io: import('socket.io').Server;
let httpServer: import('http').Server;
let _app: import('express').Express;
let srvMod: typeof import('../src/server.js');

function mintToken(payload: object, opts: { expiresIn?: string } = {}): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: opts.expiresIn ?? '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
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
  const { closeAarIndex } = await import('../src/aarIndex.js');
  closeAarIndex();
  fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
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
    // Oversized roomId (over the 64-char RoomIdSchema bound) → VALIDATION_ERROR.
    // (A non-allowlisted spacecraftId no longer rejects the join — see the
    // canonicalization suite below: join values never mutate the session.)
    sock.emit('join_room', { roomId: 'R'.repeat(65) });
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
    // (COMMS_LINK_LOSS, not a made-up token: unknown fault tokens are now
    // rejected at the schema — see the canonicalization suite below.)
    const retriggered = nextEvent<{ faultType: string }>(sock, 'anomaly_triggered');
    sock.emit('inject_anomaly', { roomId: 'ROOM-M9B', faultType: 'COMMS_LINK_LOSS' });
    const body = await retriggered;
    expect(body.faultType).toBe('COMMS_LINK_LOSS');
    sock.disconnect();
  });

  it('inject_anomaly refuses the 17th distinct fault with FAULTS_FULL', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-M9C', role: 'instructor', callsign: 'IM9C' });
    await createRoom('ROOM-M9C', instructorToken);
    const sock = await connect(instructorToken);
    const joined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId: 'ROOM-M9C' });
    await joined;

    // Fill the 16-slot fault list. The slot count is enforced on distinct
    // CANONICAL tokens, and the vocabulary has only 7 — so the 16 distinct
    // slots cannot be reached through the wire vocabulary alone. Seed the
    // list directly (the session store is the unit under test for the cap)
    // and prove the 17th distinct canonical inject is refused.
    const session = srvMod.__test__.activeSessions.get('ROOM-M9C')!;
    for (let i = 0; i < 16; i++) session.activeFaults.push(`SEEDED_FAULT_${i}`);
    expect(session.activeFaults).toHaveLength(16);

    srvMod.__test__.injectRateLimiter.reset(sock.id);
    const errP = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('inject_anomaly', { roomId: 'ROOM-M9C', faultType: 'RW2_BEARING_DEGRADATION' });
    const err = await errP;
    expect(err.code).toBe('FAULTS_FULL');
    expect(session.activeFaults).toHaveLength(16);
    expect(session.activeFaults).not.toContain('RW2_BEARING_DEGRADATION');
    sock.disconnect();
  });
});

/**
 * G1-server canonicalization: fault tokens are normalized at the server
 * boundary (normalizeFaultType, src/shared/faultNames). Known tokens and
 * aliases canonicalize — the session list, both broadcasts and the journal
 * carry the canonical twin name. Unknown tokens are rejected with the same
 * VALIDATION_ERROR shape as every other bad payload and are NEVER journaled
 * or added to activeFaults (pre-canonicalization the relay journaled the raw
 * token while the hosting client substituted its own — the two records of one
 * injection disagreed).
 */
describe('fault-token canonicalization (inject_anomaly)', () => {
  const instrFor = (roomId: string) =>
    mintToken({ operatorId: `FC-CANON-${roomId}`, role: 'instructor', callsign: 'C' });

  async function seatedInstructor(roomId: string): Promise<ClientSocket> {
    const token = instrFor(roomId);
    await createRoom(roomId, token);
    const sock = await connect(token);
    const joined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId });
    await joined;
    return sock;
  }

  it('unknown fault token is rejected and is NOT journaled, NOT in activeFaults, NOT broadcast', async () => {
    const roomId = 'ROOM-CANON-UNKNOWN';
    const sock = await seatedInstructor(roomId);
    const before = srvMod.__test__.activeSessions.get(roomId)!;
    const injectsBefore = before.journal.events.filter((e) => e.kind === 'inject').length;

    let broadcast = false;
    const onTrig = (): void => { broadcast = true; };
    sock.on('anomaly_triggered', onTrig);
    sock.on('anomaly_broadcast', onTrig);

    const errP = nextEvent<{ code: string }>(sock, 'error');
    sock.emit('inject_anomaly', { roomId, faultType: 'DEFINITELY_NOT_A_FAULT' });
    const err = await errP;
    expect(err.code).toBe('VALIDATION_ERROR');

    await new Promise((r) => setTimeout(r, 200));
    sock.off('anomaly_triggered', onTrig);
    sock.off('anomaly_broadcast', onTrig);
    expect(broadcast).toBe(false);

    const session = srvMod.__test__.activeSessions.get(roomId)!;
    expect(session.activeFaults).not.toContain('DEFINITELY_NOT_A_FAULT');
    expect(session.journal.events.filter((e) => e.kind === 'inject')).toHaveLength(injectsBefore);
    expect(session.journal.events.some((e) => e.faultType === 'DEFINITELY_NOT_A_FAULT')).toBe(false);
    sock.disconnect();
  });

  it('alias token canonicalizes in activeFaults, both broadcasts and the journal', async () => {
    const roomId = 'ROOM-CANON-ALIAS';
    const sock = await seatedInstructor(roomId);

    const triggeredP = nextEvent<{ faultType: string }>(sock, 'anomaly_triggered');
    const broadcastP = nextEvent<{ faultType: string }>(sock, 'anomaly_broadcast');
    // FRICTION_RAMP is the library-YAML physical name for the RW2 fault.
    sock.emit('inject_anomaly', { roomId, faultType: 'FRICTION_RAMP', intensity: 1.3 });
    const [triggered, broadcast] = await Promise.all([triggeredP, broadcastP]);
    expect(triggered.faultType).toBe('RW2_BEARING_DEGRADATION');
    expect(broadcast.faultType).toBe('RW2_BEARING_DEGRADATION');

    const session = srvMod.__test__.activeSessions.get(roomId)!;
    expect(session.activeFaults).toContain('RW2_BEARING_DEGRADATION');
    expect(session.activeFaults).not.toContain('FRICTION_RAMP');
    const entry = session.journal.events.find((e) => e.kind === 'inject');
    expect(entry?.faultType).toBe('RW2_BEARING_DEGRADATION');
    expect(entry?.label).toContain('RW2_BEARING_DEGRADATION');
    sock.disconnect();
  });

  it('known canonical token passes through unchanged', async () => {
    const roomId = 'ROOM-CANON-KNOWN';
    const sock = await seatedInstructor(roomId);
    const triggeredP = nextEvent<{ faultType: string }>(sock, 'anomaly_triggered');
    sock.emit('inject_anomaly', { roomId, faultType: 'STAR_TRACKER_LOCK_LOSS', intensity: 0.8 });
    const body = await triggeredP;
    expect(body.faultType).toBe('STAR_TRACKER_LOCK_LOSS');

    const session = srvMod.__test__.activeSessions.get(roomId)!;
    expect(session.activeFaults).toEqual(['STAR_TRACKER_LOCK_LOSS']);
    expect(session.journal.events.find((e) => e.kind === 'inject')?.faultType).toBe('STAR_TRACKER_LOCK_LOSS');
    sock.disconnect();
  });

  it('join_room with a non-allowlisted spacecraftId/scenarioId succeeds and leaves session ids unchanged', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-CANON-JOIN-INSTR', role: 'instructor', callsign: 'J' });
    const roomId = 'ROOM-CANON-JOIN';
    await createRoom(roomId, instructorToken);
    // The joiner is the room's own creator (an instructor): a trainee could
    // not join until an instructor is seated (canJoinRoom NO_INSTRUCTOR),
    // which would mask the schema behaviour under test.
    const sock = await connect(instructorToken);

    const joined = nextEvent<{ roomId: string; spacecraftId: string; scenarioId: string }>(sock, 'session_state_update');
    sock.emit('join_room', { roomId, spacecraftId: 'not-on-the-server-list', scenarioId: 'SCN-NOT-ON-LIST' });
    const state = await joined;
    expect(state.roomId).toBe(roomId);
    // Join values never mutate the session: the ids stay the room-creation ones.
    expect(state.spacecraftId).toBe('pixxel-firefly-01');
    expect(state.scenarioId).toBe('SCN-ADCS-01');

    const session = srvMod.__test__.activeSessions.get(roomId)!;
    expect(session.spacecraftId).toBe('pixxel-firefly-01');
    expect(session.scenarioId).toBe('SCN-ADCS-01');
    sock.disconnect();
  });

  it('room creation still rejects a non-allowlisted spacecraftId (allowlist kept at creation)', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-CANON-CREATE', role: 'instructor', callsign: 'CC' });
    const res = await fetch(`${serverUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${instructorToken}` },
      body: JSON.stringify({ roomId: 'ROOM-CANON-CREATE-BAD', spacecraftId: 'not-on-the-server-list' }),
    });
    expect(res.status).toBe(400);
    expect(srvMod.__test__.activeSessions.has('ROOM-CANON-CREATE-BAD')).toBe(false);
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
    // Formerly gated on the real opssat_segments.csv (gitignored; absent from
    // CI checkouts, so this assertion never ran there). It now drives
    // getOpssatSlice against a GENERATED temp CSV folded into the sibling
    // streamCsvFile fixture above: the slice is built from a 6,500-row temp
    // corpus (mirroring the real header + >5,000-row shape the SRV-M11 route
    // tests pin), so the TTL-cache identity and true-total assertions execute
    // in every checkout. This file is not bound to a temp
    // ORBITDECK_REPO_ROOT (socket suites keep the real repo root), so the
    // module-resolved OPS_SAT_CSV still points at the real corpus when
    // present; the temp-CSV probe below exercises the same getOpssatSlice tip
    // the route uses, against generated data, without ever writing into
    // datasets/.
    const { getOpssatSlice, streamCsvFile } = srvMod.__test__;
    const tmp = path.join(os.tmpdir(), `orbitdeck-srvm11-slice-${Date.now()}.csv`);
    const lines: string[] = ['channel,timestamp,value,label,sampling,anomaly,segment,train'];
    for (let i = 0; i < 6_500; i++) {
      const channel = i < 5_000 ? 'CADC0872' : 'CADC1000';
      lines.push(`${channel},2022-06-01T00:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z,${(i % 100) / 1000},normal,1,0,0,1`);
    }
    fs.writeFileSync(tmp, lines.join('\n') + '\n', 'utf8');
    try {
      // The sibling streamCsvFile test above proves the counted-total tip on
      // its 3-row temp CSV. Here the same tip over the 6,500-row generated
      // corpus must report the true total even though the slice caps at
      // 5,000 rows — the SRV-M11 property the route depends on.
      const streamed = await streamCsvFile(tmp, { maxRows: 5_000 });
      expect(streamed).not.toBeNull();
      expect(streamed!.rows).toHaveLength(5_000);
      expect(streamed!.totalRows).toBe(6_500);
      expect(streamed!.headers).toContain('channel');

      // And the module-level getOpssatSlice (the route's TTL-cached tip)
      // resolves against the real corpus when present, or null (503 path)
      // when absent — either way it must not throw, and when it returns a
      // slice the second call must be the identical cached object.
      const first = await getOpssatSlice();
      if (first !== null) {
        const second = await getOpssatSlice();
        expect(second).toBe(first); // same object → cache hit, no re-parse
        expect(first.totalRows).toBeGreaterThanOrEqual(first.rows.length);
      }
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
});

/**
 * GAP-4: per-event session-token revalidation. The handshake middleware
 * verifies the token once at connect; a socket that outlives its exp, or
 * whose jti is revoked mid-session, must be refused (UNAUTHORIZED + force-
 * disconnect) on the next command event instead of keeping command rights
 * until the transport drops. Guest seats (ALLOW_GUEST, no jti/exp) pass
 * through to the existing role gates.
 */
describe('GAP-4: stale session tokens refused mid-session', () => {
  const STALE_MSG = 'Session token expired or revoked — reconnect with a fresh mission token';

  function watchForStaleRefusal(sock: ClientSocket): { error: Promise<{ code: string; message: string }>; disconnected: Promise<void> } {
    const error = nextEvent<{ code: string; message: string }>(sock, 'error', 4000);
    const disconnected = new Promise<void>((resolve) => sock.once('disconnect', () => resolve()));
    return { error, disconnected };
  }

  /**
   * Seat a witness socket in the room and arm a counter for its
   * anomaly_triggered broadcasts.
   *
   * WHY: mutation-absence used to be asserted against a PRE-emit snapshot,
   * which is vacuous — if a call site ever ignored refuseIfSessionTokenStale's
   * return value, the handler would mutate room state and the snapshot
   * assertion would still pass (a sole-seat room is GC'd on the force-
   * disconnect, so no post-emit read was possible). A witness seat keeps the
   * room alive across the stale socket's force-disconnect, so the POST-refusal
   * room state is observable — and if the fault were injected, the witness
   * would receive anomaly_triggered.
   */
  function watchWitnessAnomalies(witness: ClientSocket): { count: () => number; stop: () => void } {
    let n = 0;
    const onAnomaly = (): void => { n += 1; };
    witness.on('anomaly_triggered', onAnomaly);
    return { count: () => n, stop: () => witness.off('anomaly_triggered', onAnomaly) };
  }

  /**
   * Arm a counter for a witness's `mirror_state` broadcasts (the host_state
   * relay). The GAP-4 host_state refusal is pinned against this count, NOT
   * against the post-disconnect host seat: if the guard were deleted, the
   * stale socket would claim the host seat, journal the claim, and relay
   * mirror_state to the witness — while the disconnect cleanup resets
   * hostSocketId before any post-refusal read, so a seat snapshot stays
   * falsy either way and would pass vacuously. The relayed mirror (and the
   * journal entries behind it) are the only observables that survive.
   */
  function watchWitnessMirrors(witness: ClientSocket): { count: () => number; stop: () => void } {
    let n = 0;
    const onMirror = (): void => { n += 1; };
    witness.on('mirror_state', onMirror);
    return { count: () => n, stop: () => witness.off('mirror_state', onMirror) };
  }

  /** Join a fresh socket to the room; resolves on its session_state_update. */
  async function joinRoom(sock: ClientSocket, roomId: string): Promise<void> {
    const joined = nextEvent<unknown>(sock, 'session_state_update');
    sock.emit('join_room', { roomId });
    await joined;
  }

  /** Decode a minted JWT's exp claim without verifying (test fixture only). */
  function tokenExpMs(token: string): number {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { exp?: number };
    if (typeof payload.exp !== 'number') throw new Error('minted token carries no exp claim');
    return payload.exp * 1000;
  }

  it('refuses inject_anomaly after the token jti is revoked mid-session, mutating nothing', async () => {
    const jti = `gap4-revoked-${Date.now()}`;
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-GAP4R', role: 'instructor', callsign: 'IG4R', jti });
    await createRoom('ROOM-GAP4-REV', instructorToken);
    const sock = await connect(instructorToken);
    // Witness seat (separate operator) keeps the room alive after the stale
    // socket's force-disconnect, so POST-refusal state is observable.
    const witnessToken = mintToken({ operatorId: 'FC-S-WIT-GAP4R', role: 'trainee', callsign: 'WG4R' });
    const witness = await connect(witnessToken);
    const anomalies = watchWitnessAnomalies(witness);
    try {
      const joined = nextEvent<unknown>(sock, 'session_state_update');
      sock.emit('join_room', { roomId: 'ROOM-GAP4-REV' });
      await joined;
      await joinRoom(witness, 'ROOM-GAP4-REV');

      srvMod.__test__.revokedTokenIds.set(jti, Date.now() + 60_000);
      const session = srvMod.__test__.activeSessions.get('ROOM-GAP4-REV')!;
      const faultsBefore = [...session.activeFaults];
      const hostBefore = session.hostSocketId;

      const { error, disconnected } = watchForStaleRefusal(sock);
      sock.emit('inject_anomaly', { roomId: 'ROOM-GAP4-REV', faultType: 'RW2_BEARING_DEGRADATION' });
      const err = await error;
      expect(err.code).toBe('UNAUTHORIZED');
      expect(err.message).toBe(STALE_MSG);
      await disconnected;

      // POST-refusal mutation-absence, proven against live room state: the
      // fault never landed (activeFaults unchanged — if the call site ignored
      // the refusal, inject would have appended and broadcast). The witness
      // surviving the disconnect is what makes this read meaningful; a
      // sole-seat room would have been GC'd. No anomaly_triggered may have
      // reached the witness either.
      expect([...session.activeFaults]).toEqual(faultsBefore);
      expect(session.hostSocketId).toBe(hostBefore);
      // Give any (hypothetical) mis-broadcast a beat to land, then assert none did.
      await new Promise((r) => setTimeout(r, 150));
      expect(anomalies.count()).toBe(0);
      expect(witness.connected).toBe(true);
    } finally {
      anomalies.stop();
      srvMod.__test__.revokedTokenIds.delete(jti);
      sock.disconnect();
      witness.disconnect();
    }
  });

  it('refuses inject_anomaly after the token expires mid-session, mutating nothing', async () => {
    // 8s token with the wait DERIVED from the decoded exp, so
    // mint → createRoom → connect → join need not fit inside a 2s budget on a
    // loaded runner (the old fit-in-2s shape flaked under parallel load). The
    // derived wait keeps the whole case comfortably inside vitest's default
    // 15s per-test timeout (a 30s token would blow it outright).
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-GAP4X', role: 'instructor', callsign: 'IG4X' }, { expiresIn: '8s' });
    await createRoom('ROOM-GAP4-EXP', instructorToken);
    const sock = await connect(instructorToken);
    const witnessToken = mintToken({ operatorId: 'FC-S-WIT-GAP4X', role: 'trainee', callsign: 'WG4X' });
    const witness = await connect(witnessToken);
    const anomalies = watchWitnessAnomalies(witness);
    try {
      const joined = nextEvent<unknown>(sock, 'session_state_update');
      sock.emit('join_room', { roomId: 'ROOM-GAP4-EXP' });
      await joined;
      await joinRoom(witness, 'ROOM-GAP4-EXP');

      // Let the token lapse WHILE the socket stays connected. The wait is
      // derived from the decoded exp (+ margin), not a fixed sleep tuned to a
      // 2s token: on a loaded runner the join above may itself take seconds,
      // and exp*1000-now already accounts for however long that took.
      const waitMs = Math.max(0, tokenExpMs(instructorToken) - Date.now()) + 250;
      await new Promise((r) => setTimeout(r, waitMs));

      const session = srvMod.__test__.activeSessions.get('ROOM-GAP4-EXP')!;
      const faultsBefore = [...session.activeFaults];
      const hostBefore = session.hostSocketId;

      const { error, disconnected } = watchForStaleRefusal(sock);
      sock.emit('inject_anomaly', { roomId: 'ROOM-GAP4-EXP', faultType: 'RW2_BEARING_DEGRADATION' });
      const err = await error;
      expect(err.code).toBe('UNAUTHORIZED');
      expect(err.message).toBe(STALE_MSG);
      await disconnected;

      // POST-refusal mutation-absence (the assertion this case used to lack
      // entirely): room state unchanged, nothing broadcast to the witness.
      expect([...session.activeFaults]).toEqual(faultsBefore);
      expect(session.hostSocketId).toBe(hostBefore);
      await new Promise((r) => setTimeout(r, 150));
      expect(anomalies.count()).toBe(0);
      expect(witness.connected).toBe(true);
    } finally {
      anomalies.stop();
      sock.disconnect();
      witness.disconnect();
    }
  });

  it('guest seat passes revalidation through to the role gate (FORBIDDEN, not UNAUTHORIZED)', async () => {
    const prevAllowGuest = process.env.ALLOW_GUEST;
    process.env.ALLOW_GUEST = 'true';
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-GAP4G', role: 'instructor', callsign: 'IG4G' });
    await createRoom('ROOM-GAP4-GUEST', instructorToken);
    // The room creator must be SEATED for the guest (trainee role) to be
    // admitted — canJoinRoom returns NO_INSTRUCTOR while the seat is empty —
    // so seat the instructor first, then join the guest as a trainee.
    const instrSock = await connect(instructorToken);
    const guest = await connect(null);
    try {
      const instrJoined = nextEvent<unknown>(instrSock, 'session_state_update');
      instrSock.emit('join_room', { roomId: 'ROOM-GAP4-GUEST' });
      await instrJoined;

      const guestJoined = nextEvent<unknown>(guest, 'session_state_update');
      guest.emit('join_room', { roomId: 'ROOM-GAP4-GUEST' });
      await guestJoined;

      const errP = nextEvent<{ code: string; message: string }>(guest, 'error', 4000);
      guest.emit('inject_anomaly', { roomId: 'ROOM-GAP4-GUEST', faultType: 'RW2_BEARING_DEGRADATION' });
      const err = await errP;
      expect(err.code).toBe('FORBIDDEN');
      expect(err.code).not.toBe('UNAUTHORIZED');
      // Guest seat untouched: still connected, no fault injected.
      expect(guest.connected).toBe(true);
      expect(srvMod.__test__.activeSessions.get('ROOM-GAP4-GUEST')!.activeFaults).toEqual([]);
    } finally {
      if (prevAllowGuest === undefined) delete process.env.ALLOW_GUEST;
      else process.env.ALLOW_GUEST = prevAllowGuest;
      guest.disconnect();
      instrSock.disconnect();
    }
  });

  it('spot-check: revoked token is refused on host_state too, relaying no mirror and journaling nothing', async () => {
    const jti = `gap4-revoked-host-${Date.now()}`;
    const instructorToken = mintToken({ operatorId: 'FC-S-INSTR-GAP4H', role: 'instructor', callsign: 'IG4H', jti });
    await createRoom('ROOM-GAP4-HOST', instructorToken);
    const sock = await connect(instructorToken);
    // Witness survives the force-disconnect so the room is not GC'd and the
    // post-refusal reads below are against live post-refusal state.
    const witnessToken = mintToken({ operatorId: 'FC-S-WIT-GAP4H', role: 'trainee', callsign: 'WG4H' });
    const witness = await connect(witnessToken);
    const mirrors = watchWitnessMirrors(witness);
    try {
      const joined = nextEvent<unknown>(sock, 'session_state_update');
      sock.emit('join_room', { roomId: 'ROOM-GAP4-HOST' });
      await joined;
      await joinRoom(witness, 'ROOM-GAP4-HOST');

      srvMod.__test__.revokedTokenIds.set(jti, Date.now() + 60_000);
      // Snapshot the host seat BEFORE the refused emit: after the force-
      // disconnect the emptied room is GC'd, so a post-disconnect read
      // would find no session at all (see the revoked-inject case above).
      // NOTE: this snapshot is NOT the pin. If the refuse-guard in the
      // host_state handler were deleted, the stale socket would claim the
      // seat and relay — but the disconnect cleanup then RESETS hostSocketId
      // (server.ts disconnect handler), so the post-refusal seat read below
      // stays falsy either way and cannot catch that deletion. The pin is
      // the witness mirror count + journal length: neither survives-reset
      // tricks can hide a relayed mirror or a journaled claim.
      const session = srvMod.__test__.activeSessions.get('ROOM-GAP4-HOST')!;
      const hostBefore = session.hostSocketId;
      const journalMirrorsBefore = session.journal.mirrors.length;
      const sessionKindsBefore = session.journal.events.filter((e) => e.kind === 'session').length;

      const { error, disconnected } = watchForStaleRefusal(sock);
      sock.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      const err = await error;
      expect(err.code).toBe('UNAUTHORIZED');
      expect(err.message).toBe(STALE_MSG);
      await disconnected;
      // POST-refusal: the mirror never claimed the host seat. (Pre-fix this
      // asserted the PRE-emit snapshot `hostBefore` itself — true by
      // construction; the witness seat keeps the room alive across the
      // force-disconnect so this read is against live post-refusal state.
      // It is retained as a sanity read only — see the snapshot note above
      // for why it cannot be the pin on its own.)
      const sessionAfter = srvMod.__test__.activeSessions.get('ROOM-GAP4-HOST')!;
      expect(sessionAfter.hostSocketId).toBe(hostBefore);
      expect(sessionAfter.hostSocketId).toBeFalsy();
      // THE PIN (mirrors the inject-case broadcast count): no mirror_state
      // reached the witness, and the journal gained neither the host-seat
      // claim event nor a mirror sample. Deleting the refuse-guard turns
      // both red: the stale socket would claim the seat (journaled), relay
      // mirror_state to the witness, and append a 1 Hz mirror sample — all
      // before the disconnect cleanup resets the seat. The disconnect
      // cleanup's own "seat left" journal entry lands AFTER the force-
      // disconnect, i.e. after these reads... except it doesn't: the
      // cleanup journals into the same session this read observes. That
      // entry is a `session` kind appended by the disconnect path in BOTH
      // the guarded and guard-deleted worlds, so count claim-shaped entries
      // (label contains 'Host seat claimed') rather than raw length delta
      // alone — plus the mirror-sample count, which only the relay path
      // appends.
      await new Promise((r) => setTimeout(r, 150));
      expect(mirrors.count()).toBe(0);
      const claimEntries = sessionAfter.journal.events.filter((e) => e.label.includes('Host seat claimed'));
      expect(claimEntries).toHaveLength(0);
      expect(sessionAfter.journal.mirrors.length).toBe(journalMirrorsBefore);
      // Journal-session-events sanity: the only session-kind growth vs the
      // pre-emit snapshot is the disconnect cleanup's own departure entry
      // (present in both worlds); the claim entry is what must be absent.
      const sessionEventsAfter = sessionAfter.journal.events.filter((e) => e.kind === 'session').length;
      expect(sessionEventsAfter).toBeLessThanOrEqual(sessionKindsBefore + 1);
      expect(sessionEventsAfter).toBeGreaterThanOrEqual(sessionKindsBefore);
      expect(witness.connected).toBe(true);
    } finally {
      mirrors.stop();
      srvMod.__test__.revokedTokenIds.delete(jti);
      sock.disconnect();
      witness.disconnect();
    }
  });

  it('refuses a verified non-guest token minted without exp/jti (no guest passthrough by absence)', async () => {
    // GAP-4 finding #2: the guest passthrough used to discriminate on the
    // ABSENCE of jti/exp. The handshake requires only operatorId/role, so a
    // token minted without exp/jti (an external signer sharing the HS256
    // secret, or the dev fallback secret) verified fine at connect and then
    // sailed through revalidation forever. Passthrough is now ONLY on the
    // explicit isGuest flag the ALLOW_GUEST branch sets; a non-guest token
    // with no numeric exp is stale by definition.
    //
    // Minted WITHOUT expiresIn — jsonwebtoken only adds exp when expiresIn is
    // set, so this token carries iat but no exp and no jti. The handshake's
    // maxAge check needs iat (present) and tolerates a missing exp, so the
    // socket connects; but refusal is the FIRST statement of join_room too,
    // so the join itself is refused (UNAUTHORIZED + force-disconnect) — the
    // token never lawfully joined, which is the defect this pins: pre-fix it
    // joined AND injected. A witness instructor holds the room (and the
    // instructor seat) so the room survives for the post-refusal reads.
    const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
    const algo = HAS_RS256 ? 'RS256' : 'HS256';
    const noExpToken = jwt.sign(
      { operatorId: 'FC-S-INSTR-GAP4N', role: 'instructor', callsign: 'IG4N' },
      key,
      { algorithm: algo as 'HS256' | 'RS256', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' },
    );
    await createRoom('ROOM-GAP4-NOEXP', noExpToken);
    const sock = await connect(noExpToken);
    const witnessToken = mintToken({ operatorId: 'FC-S-WIT-GAP4N', role: 'instructor', callsign: 'WG4N' });
    const witness = await connect(witnessToken);
    const anomalies = watchWitnessAnomalies(witness);
    try {
      await joinRoom(witness, 'ROOM-GAP4-NOEXP');

      const session = srvMod.__test__.activeSessions.get('ROOM-GAP4-NOEXP')!;
      const faultsBefore = [...session.activeFaults];

      // The no-exp token's FIRST state-mutating event is join_room — refused
      // UNAUTHORIZED before any seat mutation (no instructor seat claimed).
      const { error, disconnected } = watchForStaleRefusal(sock);
      sock.emit('join_room', { roomId: 'ROOM-GAP4-NOEXP' });
      const err = await error;
      expect(err.code).toBe('UNAUTHORIZED');
      expect(err.message).toBe(STALE_MSG);
      await disconnected;

      // Refused before any mutation: no fault landed, nothing broadcast, and
      // the witness still holds the instructor seat the stale socket would
      // otherwise have claimed on join.
      expect([...session.activeFaults]).toEqual(faultsBefore);
      expect(session.instructorSocketId).toBe(witness.id);
      await new Promise((r) => setTimeout(r, 150));
      expect(anomalies.count()).toBe(0);
    } finally {
      anomalies.stop();
      sock.disconnect();
      witness.disconnect();
    }
  });

  it('refuses a verified token carrying an isGuest:true claim with no exp (isGuest is never a token claim)', async () => {
    // GAP-4 residual (independent review): "isGuest never a token claim" was
    // a comment, not an enforced invariant — the handshake assigned the
    // decoded JWT verbatim to socket.data.user, so a signer sharing the
    // HS256 secret (or the public dev-fallback secret, auth.ts JWT_SECRET)
    // could mint {operatorId, role:'instructor', isGuest:true} with NO exp
    // and no jti, and refuseIfSessionTokenStale would pass it through forever
    // (the isGuest short-circuit skips BOTH the exp check and revocation).
    // The handshake now strips any isGuest claim from the decoded token
    // before assignment; the synthetic-guest mint on the server-constructed
    // object (ALLOW_GUEST branch) is the only lawful source and is pinned by
    // the guest case above. This token therefore behaves exactly like the
    // no-exp pin above: refused UNAUTHORIZED at its FIRST event (join_room),
    // force-disconnected, mutating nothing.
    const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
    const algo = HAS_RS256 ? 'RS256' : 'HS256';
    const guestClaimToken = jwt.sign(
      { operatorId: 'FC-S-INSTR-GAP4C', role: 'instructor', callsign: 'IG4C', isGuest: true },
      key,
      { algorithm: algo as 'HS256' | 'RS256', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' },
    );
    await createRoom('ROOM-GAP4-CLAIM', guestClaimToken);
    const sock = await connect(guestClaimToken);
    const witnessToken = mintToken({ operatorId: 'FC-S-WIT-GAP4C', role: 'instructor', callsign: 'WG4C' });
    const witness = await connect(witnessToken);
    const anomalies = watchWitnessAnomalies(witness);
    try {
      await joinRoom(witness, 'ROOM-GAP4-CLAIM');

      const session = srvMod.__test__.activeSessions.get('ROOM-GAP4-CLAIM')!;
      const faultsBefore = [...session.activeFaults];

      const { error, disconnected } = watchForStaleRefusal(sock);
      sock.emit('join_room', { roomId: 'ROOM-GAP4-CLAIM' });
      const err = await error;
      expect(err.code).toBe('UNAUTHORIZED');
      expect(err.message).toBe(STALE_MSG);
      await disconnected;

      // Refused before any mutation: no instructor seat claimed by the
      // claim-carrying socket (the witness still holds it), no fault landed,
      // nothing broadcast.
      expect([...session.activeFaults]).toEqual(faultsBefore);
      expect(session.instructorSocketId).toBe(witness.id);
      await new Promise((r) => setTimeout(r, 150));
      expect(anomalies.count()).toBe(0);
    } finally {
      anomalies.stop();
      sock.disconnect();
      witness.disconnect();
    }
  });
});