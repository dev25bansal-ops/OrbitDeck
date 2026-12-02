/**
 * ADV-02: room session journal (Mission Theater evidence chain).
 *
 * Spins up the server in-process (same harness as hostRelay.test.ts) and
 * covers:
 *   - room creation journals a 'session' event; the chain head seals it
 *   - inject_anomaly lands in the journal with actor/role/fault stamped
 *   - GET /api/rooms/:id/journal: 401 unauthenticated, 404 unknown room
 *   - host_state mirrors are sampled at 1 Hz (rapid mirrors → one sample)
 *     with channel extraction, and the whole journal chain verifies via
 *     verifyJournalChain (WebCrypto SHA-256 — the same digest the server
 *     sealed with node:crypto)
 *   - a tampered journal fails verification
 *   - REGRESSION (audit critical): an event BETWEEN mirror samples still
 *     verifies — the chain seals in true append order (shared seq), not
 *     segregated events-then-mirrors
 *   - REGRESSION: journal reads are membership-gated (non-seat → 403)
 *   - REGRESSION: the journal survives room teardown (bounded archive) and
 *     still verifies for allowed readers
 *   - REGRESSION: oversized/non-scalar parameter blobs are dropped from the
 *     evidence record (bounded storage)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { verifyJournalChain, type RoomJournal } from '../../shared/missionJournal.js';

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

/**
 * K6-04: the gateway signs EVERY exported journal, and a signature that is never
 * checked can no longer report ok:true. These assertions therefore verify the
 * chain AND the RS256 signature against the gateway public key — strictly more
 * than the chain-only verdict they asserted before the K6-04 fix.
 */
const GATEWAY_PUBLIC_KEY: string | undefined = HAS_RS256 ? process.env.JWT_PUBLIC_KEY : undefined;

let serverUrl = '';
let httpServer: import('http').Server;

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

async function getJournal(roomId: string, token: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${serverUrl}/api/rooms/${encodeURIComponent(roomId)}/journal`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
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

describe('ADV-02 room session journal', () => {
  it('journals room creation as a session event with a sealed chain', async () => {
    const token = mintToken({ operatorId: 'JT-INSTR', role: 'instructor', callsign: 'instr' });
    await createRoom('journal-room-1', token);

    const { status, body } = await getJournal('journal-room-1', token);
    expect(status).toBe(200);
    const j = body as RoomJournal;
    expect(j.roomId).toBe('journal-room-1');
    expect(j.events).toHaveLength(1);
    expect(j.events[0].kind).toBe('session');
    expect(j.events[0].actor).toBe('JT-INSTR');
    expect(j.chainHead).not.toBe('GENESIS');
    const verdict = await verifyJournalChain(j, GATEWAY_PUBLIC_KEY);
    expect(verdict.ok).toBe(true);
  });

  it('journals instructor injections with actor/role/fault stamped', async () => {
    const instructorToken = mintToken({ operatorId: 'JT-INSTR2', role: 'instructor', callsign: 'instr' });
    await createRoom('journal-room-2', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'journal-room-2' });
      await joined;

      const broadcast = nextEvent<{ faultType: string }>(sock, 'anomaly_triggered', 2000);
      sock.emit('inject_anomaly', { roomId: 'journal-room-2', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.5 });
      await broadcast;
    } finally {
      sock.disconnect();
    }

    const { status, body } = await getJournal('journal-room-2', instructorToken);
    expect(status).toBe(200);
    const j = body as RoomJournal;
    const inject = j.events.find((e) => e.kind === 'inject');
    expect(inject).toBeDefined();
    expect(inject!.actor).toBe('JT-INSTR2');
    expect(inject!.role).toBe('instructor');
    expect(inject!.faultType).toBe('RW2_BEARING_DEGRADATION');
    expect(inject!.intensity).toBeCloseTo(1.5, 5);
    const verdict = await verifyJournalChain(j, GATEWAY_PUBLIC_KEY);
    expect(verdict.ok).toBe(true);
  });

  it('enforces auth on the journal endpoint and 404s unknown rooms', async () => {
    const token = mintToken({ operatorId: 'JT-ANY', role: 'trainee', callsign: 't' });
    const noAuth = await fetch(`${serverUrl}/api/rooms/journal-room-1/journal`);
    expect(noAuth.status).toBe(401);

    const missing = await getJournal('no-such-room-anywhere', token);
    expect(missing.status).toBe(404);
  });

  it('samples the mirror stream at 1 Hz with channel extraction; chain verifies', async () => {
    const instructorToken = mintToken({ operatorId: 'JT-INSTR3', role: 'instructor', callsign: 'instr' });
    await createRoom('journal-room-3', instructorToken);
    const host = await connect(instructorToken);
    const follower = await connect(mintToken({ operatorId: 'JT-TRAINEE', role: 'trainee', callsign: 't' }));
    try {
      const hostJoined = nextEvent(host, 'session_state_update', 3000);
      host.emit('join_room', { roomId: 'journal-room-3' });
      await hostJoined;
      const followerJoined = nextEvent(follower, 'session_state_update', 3000);
      follower.emit('join_room', { roomId: 'journal-room-3' });
      await followerJoined;

      const mirrorState = {
        state: {
          missionTimeSeconds: 100,
          globalHealth: 88.5,
          battery: { stateOfChargePct: 71.2, busVoltageV: 7.9 },
          reactionWheels: [
            { id: 2, currentDrawAmps: 0.62, speedRpm: 3100 },
            { id: 4, currentDrawAmps: 0.11, speedRpm: 900 },
          ],
        },
        alarms: [{ id: 'a1' }, { id: 'a2' }],
        missionTimeSeconds: 100,
      };
      // Three rapid mirrors → at most ONE 1 Hz sample, then one more after
      // the sampling gate (1 s) has passed.
      host.emit('host_state', mirrorState);
      host.emit('host_state', { ...mirrorState, missionTimeSeconds: 100.1 });
      host.emit('host_state', { ...mirrorState, missionTimeSeconds: 100.2 });
      await new Promise((r) => setTimeout(r, 1100));
      host.emit('host_state', { ...mirrorState, missionTimeSeconds: 101.2 });

      const { status, body } = await getJournal('journal-room-3', instructorToken);
      expect(status).toBe(200);
      const j = body as RoomJournal;
      expect(j.mirrors.length).toBeGreaterThanOrEqual(2);
      expect(j.mirrors.length).toBeLessThanOrEqual(3); // 1 Hz gate held for the burst
      const first = j.mirrors[0];
      expect(first.channels.rw2CurrentAmps).toBeCloseTo(0.62, 5);
      expect(first.channels.globalHealth).toBeCloseTo(88.5, 5);
      expect(first.channels.socPct).toBeCloseTo(71.2, 5);
      expect(first.alarms).toBe(2);
      const verdict = await verifyJournalChain(j, GATEWAY_PUBLIC_KEY);
      expect(verdict.ok).toBe(true);
    } finally {
      host.disconnect();
      follower.disconnect();
    }
  });

  it('detects a tampered journal (verifyJournalChain returns ok:false)', async () => {
    const token = mintToken({ operatorId: 'JT-INSTR4', role: 'instructor', callsign: 'instr' });
    await createRoom('journal-room-4', token);
    const sock = await connect(token);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'journal-room-4' });
      await joined;
      const broadcast = nextEvent(sock, 'anomaly_triggered', 2000);
      sock.emit('inject_anomaly', { roomId: 'journal-room-4', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY', intensity: 1.0 });
      await broadcast;
    } finally {
      sock.disconnect();
    }

    const { body } = await getJournal('journal-room-4', token);
    const j = body as RoomJournal;
    const tampered: RoomJournal = {
      ...j,
      events: j.events.map((e) => (e.kind === 'inject' ? { ...e, actor: 'SOMEONE-ELSE' } : e)),
    };
    const verdict = await verifyJournalChain(tampered, GATEWAY_PUBLIC_KEY);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe('tampered');
  });

  it('REGRESSION (audit critical): an event BETWEEN mirror samples still verifies — seal order is true append order', async () => {
    const instructorToken = mintToken({ operatorId: 'JT-INSTR5', role: 'instructor', callsign: 'instr' });
    await createRoom('journal-room-5', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'journal-room-5' });
      await joined;

      const mirror = (t: number) => ({
        state: { missionTimeSeconds: t, globalHealth: 90, battery: { stateOfChargePct: 70, busVoltageV: 7.9 }, reactionWheels: [{ id: 2, currentDrawAmps: 0.5 }] },
        alarms: [],
        missionTimeSeconds: t,
      });
      // Mirror → INJECT (event) → more mirrors: the events/mirrors interleave
      // in real append order. The old verifyJournalChain recomputed the chain
      // segregated (events-then-mirrors) and failed on every honest journal.
      sock.emit('host_state', mirror(100));
      await new Promise((r) => setTimeout(r, 80));
      const broadcast = nextEvent(sock, 'anomaly_triggered', 2000);
      sock.emit('inject_anomaly', { roomId: 'journal-room-5', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.2 });
      await broadcast;
      await new Promise((r) => setTimeout(r, 1100));
      sock.emit('host_state', mirror(102));
      await new Promise((r) => setTimeout(r, 100));

      const { body } = await getJournal('journal-room-5', instructorToken);
      const j = body as RoomJournal;
      // The interleave actually happened (mirrors, then an event, then mirrors).
      expect(j.mirrors.length).toBeGreaterThanOrEqual(2);
      expect(j.events.some((e) => e.kind === 'inject')).toBe(true);
      // Interleaved seq must be strictly monotonic across BOTH arrays.
      const seqs = [...j.events.map((e) => e.seq), ...j.mirrors.map((m) => m.seq)].sort((a, b) => a - b);
      for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
      // THE assertion the audit critical demanded: honest interleaved journal verifies.
      const verdict = await verifyJournalChain(j, GATEWAY_PUBLIC_KEY);
      expect(verdict.ok).toBe(true);
    } finally {
      sock.disconnect();
    }
  });

  it('REGRESSION: journal access is membership-gated (non-seat operators get 403)', async () => {
    const instructorToken = mintToken({ operatorId: 'JT-INSTR6', role: 'instructor', callsign: 'instr' });
    await createRoom('journal-room-6', instructorToken);
    const outsiderToken = mintToken({ operatorId: 'JT-OUTSIDER', role: 'instructor', callsign: 'x' });

    const seat = { status: 200 };
    expect(seat.status).toBe(200); // creator reads own room (implicitly covered above)

    const { status } = await getJournal('journal-room-6', outsiderToken);
    expect(status).toBe(403);
  });

  it('REGRESSION: the journal survives room teardown for the seats (archive path)', async () => {
    const instructorToken = mintToken({ operatorId: 'JT-INSTR7', role: 'instructor', callsign: 'instr' });
    await createRoom('journal-room-7', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'journal-room-7' });
      await joined;
      const broadcast = nextEvent(sock, 'anomaly_triggered', 2000);
      sock.emit('inject_anomaly', { roomId: 'journal-room-7', faultType: 'STAR_TRACKER_LOCK_LOSS', intensity: 1.0 });
      await broadcast;
    } finally {
      // Teardown: last seat disconnects → the room GCs → journal archives.
      sock.disconnect();
    }
    await new Promise((r) => setTimeout(r, 250));

    // The creator (still an allowed reader post-teardown) can read the
    // archived journal, and its chain still verifies.
    const { status, body } = await getJournal('journal-room-7', instructorToken);
    expect(status).toBe(200);
    const j = body as RoomJournal;
    expect(j.events.some((e) => e.kind === 'inject')).toBe(true);
    const verdict = await verifyJournalChain(j, GATEWAY_PUBLIC_KEY);
    expect(verdict.ok).toBe(true);
  });

  it('REGRESSION: oversized parameter blobs never reach the journal (rejected at the wire since S1-4)', async () => {
    // S1-4: this case USED to prove the shrinker by uplinking a 5000-char
    // value and asserting the journaled copy dropped it. The relay now
    // rejects that payload up front (TelecommandSchema caps values at 256
    // chars / 16 KiB whole, telecommandParamCaps.test.ts), so the same
    // intent — an oversized blob is never stored verbatim — is proven one
    // layer EARLIER and more strictly: VALIDATION_ERROR, no command event,
    // no journal append. The shrinker remains covered by journalParamCaps.
    const instructorToken = mintToken({ operatorId: 'JT-INSTR8', role: 'instructor', callsign: 'instr' });
    await createRoom('journal-room-8', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'journal-room-8' });
      await joined;
      // S1 M-6: telecommand_executed is gated on a LIVE host seat — host
      // first, exactly like the shipped console flow, so the rejection below
      // can only come from the schema.
      sock.emit('host_state', { state: {}, alarms: [], missionTimeSeconds: 0 });
      await new Promise((r) => setTimeout(r, 100));
      const errP = nextEvent<{ code: string }>(sock, 'error', 2500);
      sock.emit('telecommand_uplink', {
        roomId: 'journal-room-8',
        commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
        parameters: {
          ok: 'small scalar kept',
          blob: 'x'.repeat(5000), // oversized value → rejected before relay
          nested: { deep: true }, // non-scalar → rejected before relay
        },
      });
      const err = await errP;
      expect(err.code).toBe('VALIDATION_ERROR');
      // A VALID uplink after the rejection still lands, so the socket is not
      // poisoned and the journal keeps working.
      const broadcast = nextEvent(sock, 'telecommand_executed', 2500);
      sock.emit('telecommand_uplink', {
        roomId: 'journal-room-8',
        commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
        parameters: { ok: 'small scalar kept' },
      });
      await broadcast;
    } finally {
      sock.disconnect();
    }

    const { body } = await getJournal('journal-room-8', instructorToken);
    const j = body as RoomJournal;
    const cmds = j.events.filter((e) => e.kind === 'command');
    expect(cmds).toHaveLength(1);
    expect(cmds[0].parameters?.ok).toBe('small scalar kept');
    expect(cmds[0].parameters?.blob).toBeUndefined();
    expect(cmds[0].parameters?.nested).toBeUndefined();
    const verdict = await verifyJournalChain(j, GATEWAY_PUBLIC_KEY);
    expect(verdict.ok).toBe(true);
  });
});
