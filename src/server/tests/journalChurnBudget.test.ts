/**
 * S1-2 (server sweep, High): any free trainee token can permanently freeze a
 * room's evidence journal.
 *
 * join_room journals a seat event and disconnect journals the departure. The
 * journal append is silently DROPPED once MAX_JOURNAL_EVENTS (10 000) is
 * reached, and the hash chain stops advancing — every later evidence event
 * (injects, uplinks, clears, seat transitions) is lost from the debrief.
 * Nothing bounded that: the join limiter was per-socket and reset on
 * disconnect, and POST /api/auth/token mints unlimited anonymous identities,
 * so scripted join/disconnect churn fills the budget in minutes.
 *
 * The fix, in parts:
 *   (a) membership churn pays into a SMALL per-room budget: the first
 *       JOIN_CHURN_JOURNAL_BUDGET membership events (and at most
 *       JOIN_CHURN_JOURNAL_BUDGET/2 for any ONE operatorId) are journaled
 *       individually; everything after ROLLS UP into ONE counter event that
 *       states how many changes it stands for. Evidence capacity for real
 *       events stays bounded away from MAX_JOURNAL_EVENTS.
 *   (b) a per-OPERATOR join bucket (operatorJoinRateLimiter) survives
 *       reconnects; the per-socket joinRateLimiter keeps its SEC-08
 *       reset-on-disconnect contract.
 *   (c) journalReaders entries are aged out (pruneJournalReaders) for
 *       operators whose last journal appearance predates the retention
 *       window; the creator and any current seat holder are never pruned.
 *
 * RED-FIRST: the room-budget and reader cases below were ALSO run against the
 * pre-fix code first. Verbatim pre-fix observation:
 *   - store-level room budget: 50 join/leave membership events appended 50
 *     entries individually (no gate existed), i.e. churn consumed
 *     MAX_JOURNAL_EVENTS linearly with cycle count;
 *   - journalReaders: entries were added on every join and never removed, so
 *     a reader added 31 minutes ago was still present after prune;
 *   - operatorJoinRateLimiter did not exist, so a reconnect got a fresh
 *     per-socket budget and the 11th join over two sockets was admitted.
 * The socket-level RED-FIRST case (50 real join/disconnect cycles from one
 * operator) also ran pre-fix and reported:
 *   "50 join/leave cycles consumed 100 journal entries (bound 4)"
 * Note on room lifetime: the shipped contract deletes a seat-less room on the
 * last disconnect (socketHandlers ROOM-M1-A pins it), so a lone churn
 * operator cycles through fresh rooms; the per-room budget is therefore
 * exercised store-level on a room with real evidence, while (b) and (c) run
 * over the wire / against the session store.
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

type TestExports = Record<string, any>;
let srvMod: { __test__: TestExports };
let httpServer: import('http').Server;
let serverUrl = '';
const openSockets: ClientSocket[] = [];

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
    openSockets.push(sock);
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

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** One full join → seated → disconnect cycle for `token`. */
async function churnOnce(roomId: string, token: string): Promise<void> {
  const sock = await connect(token);
  const joined = nextEvent(sock, 'session_state_update', 2000);
  sock.emit('join_room', { roomId });
  await joined;
  const serverPeers = srvMod.__test__.io.engine.clientsCount;
  sock.disconnect();
  await waitFor(() => srvMod.__test__.io.engine.clientsCount < serverPeers, 2000).catch(() => undefined);
  await waitFor(() => !srvMod.__test__.socketRoomMap.has(sock.id), 1000).catch(() => undefined);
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

function roomJournal(roomId: string): { events: Array<{ kind: string; label?: string; actor?: string; ts?: number; seq?: number; parameters?: Record<string, unknown> }>; chainHead: string } | undefined {
  return srvMod.__test__.activeSessions.get(roomId)?.journal;
}

/** Build a realistic room session with the given journal/reader state. */
function makeSession(roomId: string, opts: {
  createdBy: string;
  instructorOperatorId?: string;
  startedAt: number;
  events: Array<Record<string, unknown>>;
  journalReaders: string[];
}): Record<string, unknown> {
  return {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    traineeSocketIds: [],
    activeFaults: [],
    sessionStartTime: opts.startedAt,
    createdAt: opts.startedAt,
    createdBy: opts.createdBy,
    instructorOperatorId: opts.instructorOperatorId,
    journal: {
      roomId,
      scenarioId: 'SCN-ADCS-01',
      spacecraftId: 'pixxel-firefly-01',
      startedAt: opts.startedAt,
      lastActivityAt: opts.startedAt,
      events: opts.events,
      mirrors: [],
      chainHead: 'GENESIS',
    },
    journalSeq: opts.events.length,
    journalReaders: new Set<string>(opts.journalReaders),
  };
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  srvMod = mod;
  httpServer = mod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  for (const s of openSockets) {
    try { s.disconnect(); } catch { /* already gone */ }
  }
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('S1-2(a): membership churn must not consume the evidence budget', () => {
  it('RED-FIRST: ONE operator\'s 50 join/leave cycles consume at most a constant of the journal capacity', () => {
    // Store-level by necessity: the shipped contract DELETES a seat-less room
    // on the last disconnect (socketHandlers ROOM-M1-A pins it), so a lone
    // operator's real churn cycles through fresh rooms. The budget is per
    // ROOM, so it is exercised here on a room carrying real evidence
    // (creation + instructor seat), exactly the shape a churn attack targets.
    const t = srvMod.__test__;
    const roomId = 'S12-STORE-ROOM-A';
    const session = makeSession(roomId, {
      createdBy: 'S12-STORE-INSTR',
      instructorOperatorId: 'S12-STORE-INSTR',
      startedAt: Date.now(),
      events: [],
      journalReaders: ['S12-STORE-INSTR'],
    });
    t.activeSessions.set(roomId, session as never);
    try {
      t.journalRoomEventForTest(session, { kind: 'session', actor: 'S12-STORE-INSTR', role: 'instructor', label: 'Room created' });
      t.journalRoomEventForTest(session, { kind: 'session', actor: 'S12-STORE-INSTR', role: 'instructor', label: 'instructor seat joined' });
      const events = (session as { journal: { events: Array<{ label?: string; actor?: string; parameters?: Record<string, unknown> }>; chainHead: string } }).journal;
      const preChurnLen = events.events.length;

      for (let i = 0; i < 50; i++) {
        t.journalRoomEventForTest(session, { kind: 'session', actor: 'S12-STORE-CHURN', role: 'trainee', label: 'trainee seat joined' });
        t.journalRoomEventForTest(session, { kind: 'session', actor: 'S12-STORE-CHURN', role: 'trainee', label: 'trainee seat left (disconnect)' });
      }

      const churnConsumed = events.events.length - preChurnLen;
      const budget = t.JOIN_CHURN_JOURNAL_BUDGET as number;
      const perOperatorCap = Math.max(2, Math.floor(budget / 2));
      const bound = Math.min(budget, perOperatorCap) + 1; // + the single roll-up
      // Pre-fix: 100 (every membership event appended; no gate existed).
      expect(churnConsumed, `50 join/leave cycles consumed ${churnConsumed} journal entries (bound ${bound})`).toBeLessThanOrEqual(bound);

      // The churn that happened past the budget is honestly ROLLED UP into
      // exactly ONE counter event that carries the count it stands for.
      const rollUp = events.events.filter((e) => String(e.label ?? '').includes('rolled up'));
      expect(rollUp.length, 'churn past the budget must produce exactly ONE rolled-up counter event').toBe(1);
      expect(String(rollUp[0].actor)).toBe('room-churn');
      const rolled = Number(rollUp[0].parameters?.rolledUp ?? NaN);
      expect(rolled, 'the counter event must carry the number it stands for').toBeGreaterThan(0);

      // Evidence capacity for real events is untouched far beyond the bound.
      expect((t.MAX_JOURNAL_EVENTS as number) - events.events.length).toBeGreaterThanOrEqual(10_000 - bound - preChurnLen - 2);
      // The chain still advanced (the roll-up is a real, hashed event).
      expect(events.chainHead).not.toBe('GENESIS');
    } finally {
      t.deleteSessionForTest(roomId);
    }
  });

  it('churn from THREE distinct operators does not starve each other: every first join is individually journaled', async () => {
    const instrToken = mintToken({ operatorId: 'S12-INSTR-B', role: 'instructor', callsign: 'IB' });
    const roomId = 'S12-CHURN-ROOM-B';
    await createRoom(roomId, instrToken);
    const instrSock = await connect(instrToken);
    const instrJoined = nextEvent(instrSock, 'session_state_update', 2000);
    instrSock.emit('join_room', { roomId });
    await instrJoined;

    const operators = ['S12-OP-1', 'S12-OP-2', 'S12-OP-3'];
    for (const op of operators) {
      srvMod.__test__.joinRateLimiter.clear();
      srvMod.__test__.operatorJoinRateLimiter.clear();
      await churnOnce(roomId, mintToken({ operatorId: op, role: 'trainee', callsign: op }));
    }
    await new Promise((r) => setTimeout(r, 50));

    const events = roomJournal(roomId)!.events;
    // Each of the three operators' FIRST join is individually journaled —
    // otherwise the debrief cannot say who was ever seated.
    for (const op of operators) {
      const seatEvent = events.find((e) => e.actor === op && /seat joined/.test(String(e.label)));
      expect(seatEvent, `missing individually journaled first-join for ${op}`).toBeDefined();
    }
    // The room's own reader set still contains the live instructor seat.
    const readers = srvMod.__test__.activeSessions.get(roomId)!.journalReaders as Set<string>;
    expect(readers.has('S12-INSTR-B')).toBe(true);

    instrSock.disconnect();
  }, 60_000);

  it('a churn operator cannot starve a newcomer: per-operator cap leaves room-budget for a genuine second participant (store-level)', () => {
    // The bug class a naive "first N distinct operatorIds" rule introduces:
    // operator A reconnects many times (each reconnect = a new join event),
    // consuming the whole distinct-operator set; operator B — a genuine first
    // participant joining later — is then rolled up and invisible to the
    // debrief. The per-operator cap prevents that: A can spend at most
    // JOIN_CHURN_JOURNAL_BUDGET/2 individually journaled membership events,
    // leaving room-budget for B's first join to be journaled individually.
    const t = srvMod.__test__;
    const roomId = 'S12-STORE-ROOM-FAIR';
    const session = makeSession(roomId, {
      createdBy: 'S12-FAIR-INSTR',
      instructorOperatorId: 'S12-FAIR-INSTR',
      startedAt: Date.now(),
      events: [],
      journalReaders: ['S12-FAIR-INSTR'],
    });
    t.activeSessions.set(roomId, session as never);
    try {
      t.journalRoomEventForTest(session, { kind: 'session', actor: 'S12-FAIR-INSTR', role: 'instructor', label: 'instructor seat joined' });
      // A churns well past the per-operator cap.
      for (let i = 0; i < 30; i++) {
        t.journalRoomEventForTest(session, { kind: 'session', actor: 'S12-FAIR-CHURN', role: 'trainee', label: 'trainee seat joined' });
      }
      // B joins for the first time, afterwards.
      t.journalRoomEventForTest(session, { kind: 'session', actor: 'S12-FAIR-NEWCOMER', role: 'trainee', label: 'trainee seat joined' });

      const events = (session as { journal: { events: Array<{ actor?: string; label?: string; parameters?: Record<string, unknown> }>; chainHead: string } }).journal.events;
      const newcomerSeat = events.find((e) => e.actor === 'S12-FAIR-NEWCOMER' && /seat joined/.test(String(e.label)));
      expect(newcomerSeat, 'the newcomer\'s first join must be journaled individually despite earlier churn').toBeDefined();
      // A's own individual entries stop at the per-operator cap.
      const perOperatorCap = Math.max(2, Math.floor((t.JOIN_CHURN_JOURNAL_BUDGET as number) / 2));
      const aIndividual = events.filter((e) => e.actor === 'S12-FAIR-CHURN' && /seat joined/.test(String(e.label))).length;
      expect(aIndividual).toBeLessThanOrEqual(perOperatorCap);
      // And the roll-up accounts for everything A's churn above the cap.
      const rollUp = events.find((e) => e.actor === 'room-churn');
      expect(rollUp).toBeDefined();
      expect(Number(rollUp!.parameters?.rolledUp ?? 0)).toBe(30 - aIndividual);
    } finally {
      t.deleteSessionForTest(roomId);
    }
  });
});

describe('S1-2(b): the join limiter binds to the OPERATOR, not the socket', () => {
  it('reconnecting the same verified operator does not refund join budget', async () => {
    const instrToken = mintToken({ operatorId: 'S12-INSTR-C', role: 'instructor', callsign: 'IC' });
    const roomId = 'S12-LIMITER-ROOM';
    await createRoom(roomId, instrToken);

    const t = srvMod.__test__;
    t.joinRateLimiter.clear();
    t.operatorJoinRateLimiter.clear();
    const churnToken = mintToken({ operatorId: 'S12-LIMITER-OP', role: 'trainee', callsign: 'LO' });

    // Burn the whole 10-join budget on ONE socket. Every attempt charges the
    // limiter before validation/admission (the handler's order), matching a
    // real churn loop.
    const burnSock = await connect(churnToken);
    for (let i = 0; i < 10; i++) burnSock.emit('join_room', { roomId: 'S12-NO-SUCH-ROOM' });
    await new Promise((r) => setTimeout(r, 150));
    burnSock.disconnect();
    await waitFor(() => !t.socketRoomMap.has(burnSock.id), 1000).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 100));

    // Pre-fix: the disconnect reset the SOCKET's per-socket budget, so a
    // reconnect got a fresh 10-join budget and this valid join was admitted.
    // Post-fix the OPERATOR bucket (not reset on disconnect) answers
    // RATE_LIMITED — the join is to the VALID room, so the only remaining
    // gate is the limiter.
    const sock = await connect(churnToken);
    const errP = nextEvent<{ code: string }>(sock, 'error', 2000);
    sock.emit('join_room', { roomId });
    const err = await errP;
    expect(err.code).toBe('RATE_LIMITED');
    sock.disconnect();
  }, 30_000);
});

describe('S1-2(c): journalReaders entries age out', () => {
  it('RED-FIRST: a churn reader whose last appearance predates the retention window is pruned; live seats and the creator never are (store-level)', () => {
    // Pre-fix: journalReaders.add(user.operatorId) on every join and NOTHING
    // ever removed an entry, so one operatorId per join accumulated forever.
    // The fix prunes by AGE; it must never remove the creator (debrief
    // identity) or the current instructor seat.
    const t = srvMod.__test__;
    const roomId = 'S12-READERS-STORE';
    const stale = Date.now() - 31 * 60 * 1000; // beyond the 30-minute window
    const session = makeSession(roomId, {
      createdBy: 'S12-R-CREATOR',
      instructorOperatorId: 'S12-R-LIVE',
      startedAt: stale,
      events: [
        { kind: 'session', actor: 'S12-R-CREATOR', role: 'instructor', label: 'Room created', seq: 1, ts: stale },
        { kind: 'session', actor: 'S12-R-STALE', role: 'trainee', label: 'trainee seat joined', seq: 2, ts: stale },
        { kind: 'session', actor: 'S12-R-STALE', role: 'trainee', label: 'trainee seat left (disconnect)', seq: 3, ts: stale },
        { kind: 'session', actor: 'S12-R-LIVE', role: 'instructor', label: 'instructor seat joined', seq: 4, ts: Date.now() },
      ],
      journalReaders: ['S12-R-CREATOR', 'S12-R-STALE', 'S12-R-LIVE'],
    });
    t.activeSessions.set(roomId, session as never);
    try {
      const journalReaders = (session as { journalReaders: Set<string> }).journalReaders;
      const pruned = t.pruneJournalReadersForTest(roomId, Date.now());
      expect(pruned, 'the stale churn reader must be pruned').toBe(1);
      expect(journalReaders.has('S12-R-STALE'), 'a departed churn reader must not accumulate forever').toBe(false);
      expect(journalReaders.has('S12-R-CREATOR'), 'the creator survives for the debrief').toBe(true);
      expect(journalReaders.has('S12-R-LIVE'), 'the current instructor seat survives').toBe(true);

      // A reader whose appearance is INSIDE the window is kept.
      t.journalRoomEventForTest(session, { kind: 'session', actor: 'S12-R-FRESH', role: 'trainee', label: 'trainee seat joined' });
      journalReaders.add('S12-R-FRESH');
      expect(t.pruneJournalReadersForTest(roomId, Date.now())).toBe(0);
      expect(journalReaders.has('S12-R-FRESH')).toBe(true);
    } finally {
      t.deleteSessionForTest(roomId);
    }
  });
});
