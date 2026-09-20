/**
 * W30: canJoinRoom gate codes exercised end-to-end through socket join_room,
 * plus disconnect hygiene (seat release / roster shrink).
 *
 * Gate semantics (read from canJoinRoom in server.ts — there IS auto-claim
 * behavior):
 *   - An instructor joining an existing unclaimed room is ALLOWED and claims
 *     the instructor seat (no error code).
 *   - A trainee/observer joining an unclaimed room → NO_INSTRUCTOR.
 *   - A second instructor when the seat is taken → ROOM_HAS_INSTRUCTOR.
 *   - The 17th trainee while 16 are present (MAX_TRAINEES) → ROOM_FULL.
 *
 * Disconnect hygiene:
 *   - Trainee disconnect shrinks traineeSocketIds (session_state_update
 *     broadcast + a subsequent join succeeding within MAX_TRAINEES).
 *   - Instructor disconnect releases the seat; the room (still holding
 *     trainees) becomes instructor-claimable again.
 *
 * Each socket is a distinct connection, so the per-socket 10/60s join
 * limiter never trips (it is keyed on socket.id); no limiter resets needed.
 * Also covers the clear_faults edge for a nonexistent room (NOT_FOUND).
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
const openSockets: ClientSocket[] = [];

function mintToken(payload: { operatorId: string; role: 'instructor' | 'trainee' | 'observer'; callsign: string }): string {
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

function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const sock = ioClient(serverUrl, {
      auth: { token },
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

async function createRoom(roomId: string, instructorToken: string): Promise<void> {
  const res = await fetch(`${serverUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${instructorToken}` },
    body: JSON.stringify({ roomId, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' }),
  });
  if (!res.ok && res.status !== 409) {
    throw new Error(`createRoom failed: ${res.status} ${await res.text()}`);
  }
}

interface SessionState {
  roomId: string;
  instructorSocketId?: string;
  traineeSocketIds: string[];
  activeFaults: string[];
}

describe('canJoinRoom gate codes via join_room', () => {
  it('trainee joining an unclaimed room → NO_INSTRUCTOR; instructor joining it auto-claims', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-GATE-INST-1', role: 'instructor', callsign: 'G1' });
    const traineeToken = mintToken({ operatorId: 'FC-GATE-TRAINEE-1', role: 'trainee', callsign: 'GT1' });
    await createRoom('ROOM-GATE-NI', instructorToken);

    // Trainee first: the room exists but no instructor ever joined.
    const traineeSock = await connect(traineeToken);
    const errP = nextEvent<{ code: string; message: string }>(traineeSock, 'error');
    traineeSock.emit('join_room', { roomId: 'ROOM-GATE-NI' });
    const err = await errP;
    expect(err.code).toBe('NO_INSTRUCTOR');
    // Gate ran before any state mutation: the trainee must NOT be on the roster.
    expect(srvMod.__test__.activeSessions.get('ROOM-GATE-NI')!.traineeSocketIds).toHaveLength(0);

    // Auto-claim semantics: an instructor joining the SAME unclaimed room is
    // allowed (no error) and claims the seat.
    const instrSock = await connect(instructorToken);
    const stateP = nextEvent<SessionState>(instrSock, 'session_state_update');
    instrSock.emit('join_room', { roomId: 'ROOM-GATE-NI' });
    const state = await stateP;
    expect(state.instructorSocketId).toBe(instrSock.id);
    expect(state.traineeSocketIds).toHaveLength(0);

    // Now that the instructor is present, the same trainee can join.
    const tStateP = nextEvent<SessionState>(traineeSock, 'session_state_update');
    traineeSock.emit('join_room', { roomId: 'ROOM-GATE-NI' });
    const tState = await tStateP;
    expect(tState.traineeSocketIds).toContain(traineeSock.id);

    traineeSock.disconnect();
    instrSock.disconnect();
  });

  it('a second instructor on a claimed room → ROOM_HAS_INSTRUCTOR', async () => {
    const instr1Token = mintToken({ operatorId: 'FC-GATE-INST-2A', role: 'instructor', callsign: 'G2A' });
    const instr2Token = mintToken({ operatorId: 'FC-GATE-INST-2B', role: 'instructor', callsign: 'G2B' });
    await createRoom('ROOM-GATE-HI', instr1Token);

    const instr1 = await connect(instr1Token);
    const s1 = nextEvent<SessionState>(instr1, 'session_state_update');
    instr1.emit('join_room', { roomId: 'ROOM-GATE-HI' });
    await s1;

    const instr2 = await connect(instr2Token);
    const errP = nextEvent<{ code: string; message: string }>(instr2, 'error');
    instr2.emit('join_room', { roomId: 'ROOM-GATE-HI' });
    const err = await errP;
    expect(err.code).toBe('ROOM_HAS_INSTRUCTOR');
    // The original instructor must be untouched.
    expect(srvMod.__test__.activeSessions.get('ROOM-GATE-HI')!.instructorSocketId).toBe(instr1.id);

    instr1.disconnect();
    instr2.disconnect();
  });

  it('the 17th trainee → ROOM_FULL (MAX_TRAINEES = 16); a departing trainee frees the seat', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-GATE-INST-FULL', role: 'instructor', callsign: 'GF' });
    await createRoom('ROOM-GATE-FULL', instructorToken);
    const instrSock = await connect(instructorToken);
    const joined = nextEvent<SessionState>(instrSock, 'session_state_update');
    instrSock.emit('join_room', { roomId: 'ROOM-GATE-FULL' });
    await joined;

    // Fill all 16 trainee seats with distinct sockets/tokens.
    const trainees: ClientSocket[] = [];
    for (let i = 0; i < 16; i++) {
      const tok = mintToken({ operatorId: `FC-GATE-TR-FULL-${i}`, role: 'trainee', callsign: `TF${i}` });
      const sock = await connect(tok);
      const st = nextEvent<SessionState>(sock, 'session_state_update');
      sock.emit('join_room', { roomId: 'ROOM-GATE-FULL' });
      await st;
      trainees.push(sock);
    }
    expect(srvMod.__test__.activeSessions.get('ROOM-GATE-FULL')!.traineeSocketIds).toHaveLength(16);

    // The 17th trainee is refused with ROOM_FULL.
    const overflowToken = mintToken({ operatorId: 'FC-GATE-TR-OVERFLOW', role: 'trainee', callsign: 'TO' });
    const overflow = await connect(overflowToken);
    const errP = nextEvent<{ code: string; message: string }>(overflow, 'error');
    overflow.emit('join_room', { roomId: 'ROOM-GATE-FULL' });
    const err = await errP;
    expect(err.code).toBe('ROOM_FULL');
    expect(err.message).toMatch(/Trainee cap reached \(16\)/);

    // Disconnect hygiene through the cap: the LAST trainee leaves, the
    // roster shrinks, and the same overflow trainee now fits.
    const shrinkP = nextEvent<SessionState>(instrSock, 'session_state_update');
    trainees[15].disconnect();
    const shrink = await shrinkP;
    expect(shrink.traineeSocketIds).toHaveLength(15);
    expect(shrink.traineeSocketIds).not.toContain(trainees[15].id);

    const lateP = nextEvent<SessionState>(overflow, 'session_state_update');
    overflow.emit('join_room', { roomId: 'ROOM-GATE-FULL' });
    const late = await lateP;
    expect(late.traineeSocketIds).toHaveLength(16);
    expect(late.traineeSocketIds).toContain(overflow.id);

    for (const s of trainees) s.disconnect();
    overflow.disconnect();
    instrSock.disconnect();
  });
});

describe('disconnect hygiene: seat release and room reclaim', () => {
  it('instructor disconnect releases the seat; the surviving room is instructor-claimable again', async () => {
    const instr1Token = mintToken({ operatorId: 'FC-GATE-INST-DH1', role: 'instructor', callsign: 'DH1' });
    const instr2Token = mintToken({ operatorId: 'FC-GATE-INST-DH2', role: 'instructor', callsign: 'DH2' });
    const t1Token = mintToken({ operatorId: 'FC-GATE-TR-DH1', role: 'trainee', callsign: 'DT1' });
    const t2Token = mintToken({ operatorId: 'FC-GATE-TR-DH2', role: 'trainee', callsign: 'DT2' });
    await createRoom('ROOM-GATE-DH', instr1Token);

    const instr1 = await connect(instr1Token);
    const trainee1 = await connect(t1Token);
    const trainee2 = await connect(t2Token);

    const i1 = nextEvent<SessionState>(instr1, 'session_state_update');
    instr1.emit('join_room', { roomId: 'ROOM-GATE-DH' });
    await i1;
    const t1 = nextEvent<SessionState>(trainee1, 'session_state_update');
    trainee1.emit('join_room', { roomId: 'ROOM-GATE-DH' });
    await t1;
    const t2 = nextEvent<SessionState>(trainee2, 'session_state_update');
    trainee2.emit('join_room', { roomId: 'ROOM-GATE-DH' });
    await t2;

    // Trainee disconnect: the instructor receives a broadcast with the
    // shrunk roster.
    const shrunkP = nextEvent<SessionState>(instr1, 'session_state_update');
    trainee1.disconnect();
    const shrunk = await shrunkP;
    expect(shrunk.traineeSocketIds).not.toContain(trainee1.id);
    expect(shrunk.traineeSocketIds).toEqual([trainee2.id]);

    // A new trainee joins fine within MAX_TRAINEES.
    const t3Token = mintToken({ operatorId: 'FC-GATE-TR-DH3', role: 'trainee', callsign: 'DT3' });
    const trainee3 = await connect(t3Token);
    const t3 = nextEvent<SessionState>(trainee3, 'session_state_update');
    trainee3.emit('join_room', { roomId: 'ROOM-GATE-DH' });
    const t3State = await t3;
    expect(t3State.traineeSocketIds).toContain(trainee3.id);

    // Instructor disconnect: the room survives (trainees hold it) and the
    // seat is released — the remaining members see instructorSocketId cleared.
    const instrLeftP = nextEvent<SessionState>(trainee2, 'session_state_update');
    instr1.disconnect();
    const instrLeft = await instrLeftP;
    expect(instrLeft.instructorSocketId).toBeUndefined();
    const session = srvMod.__test__.activeSessions.get('ROOM-GATE-DH');
    expect(session).toBeDefined();
    expect(session!.instructorSocketId).toBeUndefined();
    expect(session!.traineeSocketIds.length).toBeGreaterThan(0);

    // The room is instructor-claimable again: a second instructor joins
    // successfully and claims the seat.
    const instr2 = await connect(instr2Token);
    const claimP = nextEvent<SessionState>(instr2, 'session_state_update');
    instr2.emit('join_room', { roomId: 'ROOM-GATE-DH' });
    const claimed = await claimP;
    expect(claimed.instructorSocketId).toBe(instr2.id);

    trainee2.disconnect();
    trainee3.disconnect();
    instr2.disconnect();
  });
});

describe('clear_faults edge: nonexistent room', () => {
  it('instructor clear_faults for a room that does not exist → NOT_FOUND', async () => {
    const instructorToken = mintToken({ operatorId: 'FC-GATE-INST-CF', role: 'instructor', callsign: 'CF' });
    const sock = await connect(instructorToken);
    const errP = nextEvent<{ code: string; message: string }>(sock, 'error');
    sock.emit('clear_faults', { roomId: 'ROOM-GATE-NOT-THERE' });
    const err = await errP;
    expect(err.code).toBe('NOT_FOUND');
    expect(err.message).toMatch(/not found/);
    sock.disconnect();
  });
});
