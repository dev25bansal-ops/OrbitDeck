/**
 * Wave 53 lead regression suite — the two server.ts fixes made by the lead
 * (other Wave 53 agents own the other four findings).
 *
 *   A. B-2 (crash guard): `POST /api/ai/saraswati` with a JSON `null` body
 *      used to throw a TypeError inside an async Express 4 handler — an
 *      unhandledRejection that killed the whole gateway. It must now answer
 *      400 and the process must still be serving afterwards.
 *   B. B-6 (instructor accountability): the reclaim contract is intentional -
 *      a room whose instructor drops is instructor-claimable again, so a
 *      second instructor joining is ALLOWED, and refusing it would break rooms
 *      being reused. What was missing was the record: inheriting the seat
 *      moved inject/clear/journal/round rights with nothing saying who now
 *      holds them. The seat-assignment site now tracks
 *      `instructorOperatorId` (the instructor of record; `createdBy` never
 *      moves) and journals the succession as a `session` event readable from
 *      GET /api/rooms/:id/journal. While an instructor still HOLDS the seat,
 *      every other instructor is refused with ROOM_HAS_INSTRUCTOR.
 *
 * Pattern mirrors tests/rooms.test.ts and tests/socketHandlers.test.ts: tokens
 * are minted locally (the auth route's rate limiter is never touched) and the
 * app/socket server come from server.ts's `__test__` export. B-6 additionally
 * needs LIVE sockets, so the harness below binds __test__.server on an ephemeral
 * port and drives real join_room events through socket.io-client.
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

/** Every client socket this file opens, torn down in afterAll. */
const openSockets: ClientSocket[] = [];

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
  // B-6 is a socket-level control, so the harness binds the real HTTP server on
  // an ephemeral port (server.ts skips listen() under NODE_ENV=test) exactly as
  // tests/socketHandlers.test.ts does. supertest keeps working against `app`.
  httpServer = mod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  for (const sock of openSockets.splice(0)) sock.disconnect();
  const mod = await import('../src/server.js');
  mod.__test__.io.close();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

/** Connect an authenticated socket.io client (mirrors socketHandlers.test.ts). */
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

function nextEvent<T = unknown>(sock: ClientSocket, event: string, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    sock.once(event, (payload: T) => { clearTimeout(t); resolve(payload); });
  });
}

/** Poll a predicate the server reaches asynchronously (e.g. socket disconnect). */
async function waitFor(predicate: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function mintToken(payload: {
  operatorId: string;
  role: 'instructor' | 'trainee' | 'observer';
  callsign: string;
}): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, {
    algorithm: algo as 'HS256' | 'RS256',
    expiresIn: '90m',
    issuer: 'orbitdeck-server',
    audience: 'orbitdeck-client',
  });
}

describe('W53-B-2: a null JSON body must not kill the gateway', () => {
  it('answers 4xx for a hostile body and keeps serving', async () => {
    const token = mintToken({ operatorId: 'W53-NULLBODY', role: 'instructor', callsign: 'W53' });

    // Two ways a body can reach this route as a non-object. (1) A literal
    // `null` JSON document — rejected by the body parser before the handler
    // (the 400 body says so). (2) A body the parser accepts as undefined —
    // the path where the handler's own destructure used to throw, now guarded.
    // The contract under test is: never a 5xx, never a process death.
    const asNull = await request(app)
      .post('/api/ai/saraswati')
      .set('authorization', `Bearer ${token}`)
      .set('content-type', 'application/json')
      .send('null');
    expect(asNull.status).toBe(400);

    const asNoBody = await request(app)
      .post('/api/ai/saraswati')
      .set('authorization', `Bearer ${token}`);
    expect(asNoBody.status).toBe(400);
    expect(String(asNoBody.body?.error ?? '')).toMatch(/JSON object|query string required/);

    // Liveness proof: a normal request AFTER the hostile ones still works, so
    // this suite fails loudly if the handler ever re-throws instead of
    // returning (the unhandled-rejection process death is the real bug).
    const alive = await request(app)
      .post('/api/ai/saraswati')
      .set('authorization', `Bearer ${token}`)
      .send({ query: 'health probe after null body' });
    expect(alive.status).toBeLessThan(500);
  });

  it('also answers 400 for a JSON array body (same boundary)', async () => {
    const token = mintToken({ operatorId: 'W53-ARRBODY', role: 'trainee', callsign: 'W53A' });
    const res = await request(app)
      .post('/api/ai/saraswati')
      .set('authorization', `Bearer ${token}`)
      .send([]);
    expect(res.status).toBe(400);
  });
});

describe('W53-B-6: instructor-seat inheritance is accountable, not silent', () => {
  it('records the current instructor owner so a handover is never silent', async () => {
    const owner = mintToken({ operatorId: 'W53-ROOM-OWNER', role: 'instructor', callsign: 'OWNER' });
    const other = mintToken({ operatorId: 'W53-ROOM-OTHER', role: 'instructor', callsign: 'OTHER' });
    const roomId = 'W53-ROOM-OWNERSHIP';
    const mod = await import('../src/server.js');

    const created = await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${owner}`)
      .send({ roomId, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
    expect(created.status).toBe(201);
    expect(created.body.createdBy).toBe('W53-ROOM-OWNER');

    const sessions = mod.__test__.activeSessions as Map<string, {
      createdBy: string;
      instructorOperatorId?: string;
      instructorSocketId?: string;
    }>;
    const session = sessions.get(roomId);
    expect(session).toBeDefined();

    // The deployed reclaim contract: an unowned room (creator disconnected)
    // is instructor-claimable again. W53 closes the ACCOUNTABILITY gap, not
    // the join — the current owner is always recorded.
    session!.instructorSocketId = undefined;
    const rule = mod.__test__.canJoinRoomForTest;
    const asOther = rule(
      { id: 'sock-other-1', data: { user: { operatorId: 'W53-ROOM-OTHER', role: 'instructor' } } },
      roomId
    );
    expect(asOther.ok).toBe(true);

    // A room that still has an instructor seated refuses every other seat.
    session!.instructorSocketId = 'sock-owner-1';
    const whileSeated = rule(
      { id: 'sock-other-2', data: { user: { operatorId: 'W53-ROOM-OTHER', role: 'instructor' } } },
      roomId
    );
    expect(whileSeated.ok).toBe(false);
    expect(whileSeated.code).toBe('ROOM_HAS_INSTRUCTOR');
  });

  it('records the instructor of record and journals the handover when a second instructor inherits the seat', async () => {
    // The ACCOUNTABILITY half of B-6, driven through REAL sockets. The reclaim
    // contract is intentional (an unowned room is instructor-claimable again),
    // so the exposure is not the JOIN - it is that inheriting the seat moved
    // inject/clear/journal/round rights with no record of who now holds them.
    // Two controls make this meaningful:
    //   - `instructorOperatorId` must FOLLOW the seat, and `createdBy` (the
    //     room's creator of record) must NOT move with it;
    //   - the succession must be visible in GET /api/rooms/:id/journal.
    const first = mintToken({ operatorId: 'W53-HANDOVER-FIRST', role: 'instructor', callsign: 'FIRST' });
    const second = mintToken({ operatorId: 'W53-HANDOVER-SECOND', role: 'instructor', callsign: 'SECOND' });
    const trainee = mintToken({ operatorId: 'W53-HANDOVER-TRAINEE', role: 'trainee', callsign: 'SEAT' });
    const roomId = 'W53-HANDOVER-ROOM';
    const scenario = { roomId, spacecraftId: 'pixxel-firefly-01', scenarioId: 'SCN-ADCS-01' };
    const mod = await import('../src/server.js');

    const created = await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${first}`)
      .send(scenario);
    expect(created.status).toBe(201);
    expect(created.body.createdBy).toBe('W53-HANDOVER-FIRST');

    const sessions = mod.__test__.activeSessions as Map<string, {
      createdBy: string;
      instructorOperatorId?: string;
      instructorSocketId?: string;
      traineeSocketIds: string[];
    }>;
    const session = () => {
      const live = sessions.get(roomId);
      expect(live, 'room session must still exist').toBeDefined();
      return live!;
    };

    // Seat the first instructor for real.
    const firstSock = await connect(first);
    const firstJoin = nextEvent(firstSock, 'session_state_update');
    firstSock.emit('join_room', scenario);
    await firstJoin;
    expect(session().instructorOperatorId).toBe('W53-HANDOVER-FIRST');
    expect(session().instructorSocketId).toBe(firstSock.id);

    // A trainee stays seated so the room survives the instructor's departure
    // (an empty room is GC'd, and the reclaim contract needs a live room).
    const traineeSock = await connect(trainee);
    const traineeJoin = nextEvent(traineeSock, 'session_state_update');
    traineeSock.emit('join_room', scenario);
    await traineeJoin;
    expect(session().traineeSocketIds).toContain(traineeSock.id);

    // While the seat is held, a second instructor is refused outright - the
    // join guard itself, proven over the wire rather than through a stub.
    const deniedSock = await connect(second);
    const denied = nextEvent<{ code?: string }>(deniedSock, 'error');
    deniedSock.emit('join_room', scenario);
    expect((await denied).code).toBe('ROOM_HAS_INSTRUCTOR');
    expect(session().instructorOperatorId).toBe('W53-HANDOVER-FIRST');
    deniedSock.disconnect();

    // The instructor of record drops: the seat is released, the room is not.
    firstSock.disconnect();
    await waitFor(() => session().instructorSocketId === undefined, 'the instructor seat to be released');

    // The reclaim contract: the second instructor may now take the seat - and
    // the handover must be attributable.
    const secondSock = await connect(second);
    const secondJoin = nextEvent(secondSock, 'session_state_update');
    secondSock.emit('join_room', scenario);
    await secondJoin;
    expect(session().instructorOperatorId).toBe('W53-HANDOVER-SECOND');
    expect(session().instructorSocketId).toBe(secondSock.id);
    expect(session().createdBy).toBe('W53-HANDOVER-FIRST');

    // ...and it is not silent: the succession is in the evidence bundle.
    const journal = await request(app)
      .get(`/api/rooms/${roomId}/journal`)
      .set('authorization', `Bearer ${second}`);
    expect(journal.status).toBe(200);
    const events = journal.body.events as Array<{ kind: string; actor: string; role: string; label: string }>;
    expect(events.length).toBeGreaterThan(0);
    const firstSeat = events.find((e) => e.kind === 'session' && e.actor === 'W53-HANDOVER-FIRST' && e.role === 'instructor');
    const handoverSeat = events.find((e) => e.kind === 'session' && e.actor === 'W53-HANDOVER-SECOND' && e.role === 'instructor');
    expect(firstSeat).toBeDefined();
    expect(handoverSeat).toBeDefined();
    expect(String(handoverSeat!.label)).toMatch(/instructor seat joined/);

    secondSock.disconnect();
    traineeSock.disconnect();
  });
});
