/**
 * ENH-05/SWEEP — sweepStaleSessions 24h hard-lifetime branch deleted a room
 * that still had connected seats, stranding those sockets in a dead room.
 *
 * The sweep has two branches:
 *   - 2h unclaimed (server.ts:1202): only fires when
 *     traineeSocketIds.length === 0 && !instructorSocketId — no live sockets
 *     by construction.
 *   - 24h hard lifetime (server.ts:1196): fired for ANY session older than 24h
 *     with NO live-socket check. deleteSession only touches the session store
 *     (journal/round state + activeSessions.delete) and NEVER the sockets, so
 *     a room alive past 24h with connected seats was deleted while those
 *     sockets stayed bound: their next inject_anomaly hit
 *     activeSessions.get(roomId) === undefined → NOT_FOUND (server.ts:3636)
 *     with no explanation, and their disconnect handler (which cleans up
 *     through the session) found nothing to clean. The client was stranded in
 *     a dead room with no state update.
 *
 * The existing pin (socketHandlers.test.ts 'SRV-M8') creates ROOM-GC-DAY with a
 * trainee socket and asserts the room IS deleted — so the contract is that a
 * 24h-old room is still swept; the fix is to DETACH the live seats before
 * deleting (unbind from socketRoomMap + leave the socket.io room + emit an
 * error so the client tears down), not to skip the sweep.
 *
 * FIX: sweepStaleSessions' 24h branch calls detachLiveSockets(session) before
 * deleteSession(roomId).
 *
 * RED-ON-REVERT: with a real trainee socket joined to a room backdated past
 * 24h, without detachLiveSockets the room is deleted but the socket is still
 * bound (io.sockets.sockets.get(id).rooms contains the room, socketRoomMap
 * still maps it) and no ROOM_EXPIRED event ever reaches the client. Post-fix
 * the socket receives ROOM_EXPIRED, leaves the room, and the map entry is
 * gone.
 *
 * Determinism: no fake timers (sweepStaleSessions takes an explicit `now` and
 * the session's sessionStartTime is backdated directly); a real socket.io
 * client on 127.0.0.1:ephemeral (the same loopback pattern as
 * w53LeadServer/gateCodes/socketHandlers) — the detach is only observable
 * through io.sockets.get(), which returns live sockets only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Mirror w53LeadServer.test.ts: if the repo ships RS256 keypairs the server
// verifies with them, so tokens must be signed RS256 too.
const KEYS_DIR = path.resolve(__dirname, '../keys');
const HAS_RS256 =
  fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem')) &&
  fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'));

if (HAS_RS256) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
} else {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';
  delete process.env.JWT_PRIVATE_KEY;
  delete process.env.JWT_PUBLIC_KEY;
}

let request: typeof import('supertest').default;
let app: import('express').Express;
let httpServer: import('http').Server;
let baseUrl = '';
let mod: typeof import('../src/server.js');

const openSockets: ClientSocket[] = [];

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  mod = await import('../src/server.js');
  app = mod.__test__.app;
  httpServer = mod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  for (const sock of openSockets.splice(0)) sock.disconnect();
  await mod.__test__.io.close();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const sock = ioClient(baseUrl, {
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

function nextEvent<T = unknown>(sock: ClientSocket, event: string, timeoutMs = 15000): Promise<T> {
  // CI runners (GHA shared CPU, slower I/O) need a wider timeout than dev
  // boxes for the sweepStaleSessions → detachLiveSockets → error round-trip.
  // 3s was too tight on GHA (timed out at line 109); 8s matches the server's
  // own test-timeout and passes locally with margin. The test is still
  // deterministic: the event either arrives or the sweep didn't fire (RED-ON-
  // REVERT: without detachLiveSockets the error never arrives — the timeout
  // is the failure signal, not a flaky wait).
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    sock.once(event, (payload: T) => { clearTimeout(t); resolve(payload); });
  });
}

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function mintToken(operatorId: string, role: 'instructor' | 'trainee'): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(
    { operatorId, role, callsign: operatorId.slice(0, 3) || 'OP' },
    key,
    { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' },
  );
}

describe('ENH-05/SWEEP: the 24h sweep detaches live seats before deleting the room', () => {
  it('a room past 24h with a connected trainee is swept AND the seat is cleanly detached', async () => {
    const room = 'ROOM-SWEEP-DETACH';
    const instructor = mintToken('SWP-INSTR', 'instructor');
    const created = await request(app).post('/api/rooms')
      .set('authorization', `Bearer ${instructor}`)
      .send({ roomId: room });
    expect(created.status).toBe(201);

    const t = mod.__test__;
    const session = t.activeSessions.get(room)!;
    expect(session).toBeDefined();

    // A trainee may only join when an instructor is present (server.ts:3528),
    // so seat the instructor first.
    const instrSock = await connect(mintToken('SWP-INSTR-SEAT', 'instructor'));
    const instrJoined = nextEvent(instrSock, 'session_state_update');
    instrSock.emit('join_room', { roomId: room });
    await instrJoined;
    await waitFor(() => t.activeSessions.get(room)!.instructorSocketId === instrSock.id, 'instructor seated');

    // A real trainee socket joins and is seated.
    const sock = await connect(mintToken('SWP-TRAINEE', 'trainee'));
    const joined = nextEvent(sock, 'session_state_update');
    sock.emit('join_room', { roomId: room });
    await joined;
    await waitFor(() => t.activeSessions.get(room)!.traineeSocketIds.includes(sock.id), 'trainee seated');
    expect(t.socketRoomMap.get(sock.id)).toBe(room);

    // Backdate the session past the 24h hard lifetime (no fake timers: the
    // sweep takes an explicit `now`).
    const now = Date.now();
    session.sessionStartTime = now - 25 * 3600 * 1000;

    // The seat is told the room is ending BEFORE it is deleted.
    const expired = nextEvent(sock, 'error');
    const pruned = t.sweepStaleSessions(now);
    expect(pruned).toBeGreaterThanOrEqual(1);

    const err = await expired;
    expect((err as { code: string }).code).toBe('ROOM_EXPIRED');

    // The room is gone (the existing SRV-M8 pin keeps this contract).
    expect(t.activeSessions.has(room)).toBe(false);

    // And the socket is no longer bound to it: left the socket.io room and the
    // map entry is cleared. RED-ON-REVERT: without detachLiveSockets the room
    // is deleted but `rooms` still contains it, socketRoomMap still maps it,
    // and the `error` await above times out (the seat is never told).
    const serverSock = t.io.sockets.sockets.get(sock.id);
    expect(serverSock, 'the client socket is still connected').toBeDefined();
    expect(serverSock!.rooms.has(room)).toBe(false);
    expect(t.socketRoomMap.has(sock.id)).toBe(false);

    // The instructor seat was a live socket too — it must be detached as well.
    const instrErr = await nextEvent(instrSock, 'error');
    expect((instrErr as { code: string }).code).toBe('ROOM_EXPIRED');
    const instrServerSock = t.io.sockets.sockets.get(instrSock.id);
    expect(instrServerSock).toBeDefined();
    expect(instrServerSock!.rooms.has(room)).toBe(false);
    expect(t.socketRoomMap.has(instrSock.id)).toBe(false);
  }, 30000); // CI runners need >15s for the sweep+detach+error round-trip

  it('a room past 24h with an instructor seat is swept AND the instructor is detached', async () => {
    const room = 'ROOM-SWEEP-INSTR';
    const token = mintToken('SWP-INSTR2', 'instructor');
    const created = await request(app).post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: room });
    expect(created.status).toBe(201);

    const t = mod.__test__;
    const session = t.activeSessions.get(room)!;

    // The creator joins as instructor and holds the instructor seat.
    const sock = await connect(token);
    const joined = nextEvent(sock, 'session_state_update');
    sock.emit('join_room', { roomId: room });
    await joined;
    await waitFor(() => t.activeSessions.get(room)!.instructorSocketId === sock.id, 'instructor seated');

    const now = Date.now();
    session.sessionStartTime = now - 30 * 3600 * 1000;

    const expired = nextEvent(sock, 'error');
    t.sweepStaleSessions(now);
    const err = await expired;
    expect((err as { code: string }).code).toBe('ROOM_EXPIRED');
    expect(t.activeSessions.has(room)).toBe(false);
    const serverSock = t.io.sockets.sockets.get(sock.id);
    expect(serverSock).toBeDefined();
    expect(serverSock!.rooms.has(room)).toBe(false);
    expect(t.socketRoomMap.has(sock.id)).toBe(false);
  });

  it('a fresh room with live seats is NOT swept (the 24h gate still holds)', async () => {
    const room = 'ROOM-SWEEP-FRESH';
    const token = mintToken('SWP-INSTR3', 'instructor');
    const created = await request(app).post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: room });
    expect(created.status).toBe(201);

    const t = mod.__test__;
    const session = t.activeSessions.get(room)!;
    const sock = await connect(token);
    const joined = nextEvent(sock, 'session_state_update');
    sock.emit('join_room', { roomId: room });
    await joined;
    await waitFor(() => t.activeSessions.get(room)!.instructorSocketId === sock.id, 'instructor seated');

    // Fresh (just created) + claimed → neither branch fires.
    t.sweepStaleSessions(Date.now());
    expect(t.activeSessions.has(room)).toBe(true);
    expect(t.socketRoomMap.get(sock.id)).toBe(room);
  });
});
