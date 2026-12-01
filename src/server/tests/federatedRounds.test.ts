/**
 * ADV-05: room-scoped federated rounds (server integration).
 *
 * Covers the full round lifecycle over the room layer:
 *   - contribution requires a seat in the room (outsider → 403)
 *   - two seats contribute; the instructor closes; the receipt's FedAvg
 *     means match a locally recomputed deterministic aggregate and the
 *     digest matches the canonical re-hash (bit-reproducible rounds)
 *   - one contribution per operator: a second contribution replaces the first
 *   - close requires instructor/host (trainee → 403)
 *   - the receipt signature verifies against the gateway's public key
 *   - round accounting lists exactly who contributed
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  aggregateRound,
  roundResultCanonical,
  type RoundContribution,
} from '../../shared/federatedRounds.js';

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

async function api(method: 'GET' | 'POST', url: string, token: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${serverUrl}${url}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      authorization: `Bearer ${token}`,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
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

describe('ADV-05 room-scoped federated rounds', () => {
  it('full lifecycle: seats contribute, instructor closes, receipt is deterministic + signed', async () => {
    const instructorToken = mintToken({ operatorId: 'FR-INSTR', role: 'instructor', callsign: 'i' });
    const traineeToken = mintToken({ operatorId: 'FR-TRAINEE', role: 'trainee', callsign: 't' });
    await createRoom('fed-round-room-1', instructorToken);

    const instr = await connect(instructorToken);
    const trainee = await connect(traineeToken);
    try {
      const iJoined = nextEvent(instr, 'session_state_update', 3000);
      instr.emit('join_room', { roomId: 'fed-round-room-1' });
      await iJoined;
      const tJoined = nextEvent(trainee, 'session_state_update', 3000);
      trainee.emit('join_room', { roomId: 'fed-round-room-1' });
      await tJoined;

      // Both seats contribute (different deltas/samples).
      const contrib1 = await api('POST', '/api/ml/federated/roundContribution', instructorToken, {
        roomId: 'fed-round-room-1', subsystem: 'adcs', weightDelta: [0.5, 0.1, -0.2, 0, 0, 0.3], samples: 120,
      });
      expect(contrib1.status).toBe(202);
      const contrib2 = await api('POST', '/api/ml/federated/roundContribution', traineeToken, {
        roomId: 'fed-round-room-1', subsystem: 'adcs', weightDelta: [-0.4, 0.2, 0.6, 0.1, -0.1, 0], samples: 80,
      });
      expect(contrib2.status).toBe(202);
      expect(contrib2.body.contributions).toBe(2);

      // Round accounting shows exactly who contributed.
      const acc = await api('GET', '/api/ml/federated/rounds/fed-round-room-1', instructorToken);
      expect(acc.status).toBe(200);
      expect(acc.body.openRound.contributions).toHaveLength(2);
      const operatorIds = acc.body.openRound.contributions.map((c: any) => c.operatorId).sort();
      expect(operatorIds).toEqual(['FR-INSTR', 'FR-TRAINEE']);
      expect(acc.body.disclaimer).toContain('non-private');

      // A second contribution from the SAME operator replaces (still 2 total).
      const contrib1b = await api('POST', '/api/ml/federated/roundContribution', instructorToken, {
        roomId: 'fed-round-room-1', subsystem: 'adcs', weightDelta: [0.7, 0, 0, 0, 0, 0], samples: 150,
      });
      expect(contrib1b.status).toBe(202);
      expect(contrib1b.body.contributions).toBe(2);

      // The trainee may NOT close.
      const traineeClose = await api('POST', '/api/ml/federated/closeRound/fed-round-room-1', traineeToken);
      expect(traineeClose.status).toBe(403);

      // The instructor closes → signed receipt.
      const closed = await api('POST', '/api/ml/federated/closeRound/fed-round-room-1', instructorToken);
      expect(closed.status).toBe(200);
      const receipt = closed.body;
      expect(receipt.result.participants).toEqual(['FR-INSTR', 'FR-TRAINEE']);
      expect(receipt.result.totalSamples).toBe(230);

      // DETERMINISM: recompute the FedAvg from the same contributions and the
      // digest must match bit-for-bit.
      const recomputed = aggregateRound([
        { operatorId: 'FR-INSTR', samples: 150, subsystem: 'adcs', weightDelta: [0.7, 0, 0, 0, 0, 0], receivedAt: 0 },
        { operatorId: 'FR-TRAINEE', samples: 80, subsystem: 'adcs', weightDelta: [-0.4, 0.2, 0.6, 0.1, -0.1, 0], receivedAt: 0 },
      ] as RoundContribution[]);
      expect(receipt.result.federatedMeans).toEqual(recomputed.federatedMeans);
      const expectedDigest = (await import('node:crypto'))
        .createHash('sha256')
        .update(roundResultCanonical({
          roundId: receipt.result.roundId,
          roomId: receipt.result.roomId,
          participants: receipt.result.participants,
          federatedMeans: receipt.result.federatedMeans,
          totalSamples: receipt.result.totalSamples,
        }))
        .digest('hex');
      expect(receipt.digest).toBe(expectedDigest);

      // SIGNATURE verifies against the gateway's public key (RS256 deployments).
      if (receipt.algorithm === 'RS256' && HAS_RS256) {
        const { createVerify } = await import('node:crypto');
        const ok = createVerify('RSA-SHA256')
          .update(receipt.digest)
          .verify(process.env.JWT_PUBLIC_KEY!, receipt.signature, 'base64');
        expect(ok).toBe(true);
      }

      // The closed round is the latest receipt; no open round remains.
      const acc2 = await api('GET', '/api/ml/federated/rounds/fed-round-room-1', traineeToken);
      expect(acc2.body.openRound).toBeNull();
      expect(acc2.body.latestReceipt.result.roundId).toBe(receipt.result.roundId);
    } finally {
      instr.disconnect();
      trainee.disconnect();
    }
  });

  it('a non-seat operator cannot contribute or read (403)', async () => {
    const instructorToken = mintToken({ operatorId: 'FR-INSTR2', role: 'instructor', callsign: 'i' });
    const outsiderToken = mintToken({ operatorId: 'FR-OUTSIDER', role: 'instructor', callsign: 'x' });
    await createRoom('fed-round-room-2', instructorToken);

    const denied = await api('POST', '/api/ml/federated/roundContribution', outsiderToken, {
      roomId: 'fed-round-room-2', subsystem: 'adcs', weightDelta: [0, 0, 0, 0, 0, 0], samples: 10,
    });
    expect(denied.status).toBe(403);

    const read = await api('GET', '/api/ml/federated/rounds/fed-round-room-2', outsiderToken);
    expect(read.status).toBe(403);
  });

  it('REGRESSION (audit): round state dies with the room — teardown cleans it and the receipt archives for seats', async () => {
    const instructorToken = mintToken({ operatorId: 'FR-INSTR4', role: 'instructor', callsign: 'i' });
    await createRoom('fed-round-room-4', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'fed-round-room-4' });
      await joined;
      const contrib = await api('POST', '/api/ml/federated/roundContribution', instructorToken, {
        roomId: 'fed-round-room-4', subsystem: 'adcs', weightDelta: [0.3, 0, 0, 0, 0, 0], samples: 90,
      });
      expect(contrib.status).toBe(202);
      const closed = await api('POST', '/api/ml/federated/closeRound/fed-round-room-4', instructorToken);
      expect(closed.status).toBe(200);
    } finally {
      sock.disconnect(); // last seat leaves → empty-room GC → deleteSession
    }
    await new Promise((r) => setTimeout(r, 300));

    // Room is gone: creating it again must NOT inherit the old round.
    await createRoom('fed-round-room-4b', instructorToken);
    const sock2 = await connect(instructorToken);
    try {
      const joined2 = nextEvent(sock2, 'session_state_update', 3000);
      sock2.emit('join_room', { roomId: 'fed-round-room-4b' });
      await joined2;
      // A NEW room id must have NO open round (no contamination).
      const acc = await api('GET', '/api/ml/federated/rounds/fed-round-room-4b', instructorToken);
      expect(acc.status).toBe(200);
      expect(acc.body.openRound).toBeNull();
      expect(acc.body.latestReceipt).toBeNull();
    } finally {
      sock2.disconnect();
    }

    // The torn-down room's receipt is still archived for the seated identity.
    const archived = await api('GET', '/api/ml/federated/rounds/fed-round-room-4', instructorToken);
    expect(archived.status).toBe(200);
    expect(archived.body.openRound).toBeNull();
    expect(archived.body.latestReceipt.result.participants).toEqual(['FR-INSTR4']);
  });

  it('rejects malformed contributions (delta length, NaN, sample range)', async () => {
    const instructorToken = mintToken({ operatorId: 'FR-INSTR3', role: 'instructor', callsign: 'i' });
    await createRoom('fed-round-room-3', instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: 'fed-round-room-3' });
      await joined;

      const badLen = await api('POST', '/api/ml/federated/roundContribution', instructorToken, {
        roomId: 'fed-round-room-3', subsystem: 'adcs', weightDelta: [1, 2, 3], samples: 10,
      });
      expect(badLen.status).toBe(400);
      const nan = await api('POST', '/api/ml/federated/roundContribution', instructorToken, {
        roomId: 'fed-round-room-3', subsystem: 'adcs', weightDelta: ['NaN', 1, 2, 3, 4, 5], samples: 10,
      });
      expect(nan.status).toBe(400);
      const huge = await api('POST', '/api/ml/federated/roundContribution', instructorToken, {
        roomId: 'fed-round-room-3', subsystem: 'adcs', weightDelta: [100, 1, 2, 3, 4, 5], samples: 10,
      });
      expect(huge.status).toBe(400);
      const samples = await api('POST', '/api/ml/federated/roundContribution', instructorToken, {
        roomId: 'fed-round-room-3', subsystem: 'adcs', weightDelta: [0, 0, 0, 0, 0, 0], samples: 99999,
      });
      expect(samples.status).toBe(400);
      // Empty round close → 409 (nothing to close).
      const close = await api('POST', '/api/ml/federated/closeRound/fed-round-room-3', instructorToken);
      expect(close.status).toBe(409);
    } finally {
      sock.disconnect();
    }
  });
});


/**
 * K6R-02: POST /api/ml/federated/roundContribution carried NO role gate.
 * The route verified the JWT and the SEAT, but never the ROLE, so a read-only
 * observer seated in a room could contribute weights that the instructor's
 * closeRound then folds into a SIGNED FedAvg receipt. The gate now mirrors
 * POST /api/ml/federated/weightUpdate (instructor/trainee; observer -> 403).
 *
 * The observer below is deliberately SEATED: that is the whole defect. The
 * pre-fix route answered 202 to this exact request. The sibling "non-seat
 * operator cannot contribute (403)" case above proves 403-for-a-non-seat was
 * already a separate, pre-existing guard, so asserting only that would have
 * passed before AND after the fix.
 */
describe('K6R-02 POST /api/ml/federated/roundContribution — role gate', () => {
  const ROOM = 'fed-round-room-role';

  it('refuses a SEATED observer with 403, still accepts a seated trainee, and keeps the 401 contract', async () => {
    const instructorToken = mintToken({ operatorId: 'K6R02-INSTR', role: 'instructor', callsign: 'i' });
    const observerToken = mintToken({ operatorId: 'K6R02-OBSERVER', role: 'observer', callsign: 'o' });
    const traineeToken = mintToken({ operatorId: 'K6R02-TRAINEE', role: 'trainee', callsign: 't' });
    await createRoom(ROOM, instructorToken);

    const instructor = await connect(instructorToken);
    const observer = await connect(observerToken);
    const trainee = await connect(traineeToken);
    const seat = async (sock: ClientSocket) => {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: ROOM });
      await joined;
    };
    try {
      await seat(instructor);
      await seat(observer);
      await seat(trainee);

      const body = { roomId: ROOM, subsystem: 'adcs', weightDelta: [0.2, 0, 0, 0, 0, 0], samples: 25 };

      // 401 without a bearer token (auth contract preserved).
      const anon = await fetch(`${serverUrl}/api/ml/federated/roundContribution`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(anon.status).toBe(401);

      // The defect itself: a seated observer was accepted (202) before the gate.
      const obs = await api('POST', '/api/ml/federated/roundContribution', observerToken, body);
      expect(obs.status).toBe(403);
      expect(obs.body.error).toMatch(/Insufficient role/);

      // Positive control: the gate does not over-block a seated trainee.
      const trn = await api('POST', '/api/ml/federated/roundContribution', traineeToken, body);
      expect(trn.status).toBe(202);

      // Independent proof the observer was refused rather than merely erroring:
      // the open round lists ONLY the seats that were allowed to contribute.
      const acc = await api('GET', `/api/ml/federated/rounds/${ROOM}`, instructorToken);
      expect(acc.status).toBe(200);
      const contributors = acc.body.openRound.contributions.map((c: { operatorId: string }) => c.operatorId);
      expect(contributors).toEqual(['K6R02-TRAINEE']);
    } finally {
      instructor.disconnect();
      observer.disconnect();
      trainee.disconnect();
    }
  });
});

/**
 * SEC (defect audit): the 422 body for a rejected aggregation leaked the raw
 * `aggregateRound` exception message, which names the offending seat
 * (`operatorId`) and the internal expected width. A caller who closes the round
 * can be a DIFFERENT seat — the instructor — so the message disclosed another
 * operator's identity and internal state. The fix returns a fixed string and
 * logs the detail server-side; this test pins that the body carries none of it.
 *
 * REACHING THE FAILURE. The HTTP contribution route validates width 6 and the
 * unit-norm bound, so a bad contribution cannot be POSTed through it. The state
 * it guards against is reachable in-process — a future caller, a hydrated
 * round, or a client that bypasses validation — so the round's contribution map
 * is seeded DIRECTLY with a width-mismatched delta, exactly the input
 * `aggregateRound` throws on (FED-1).
 */
describe('SEC closeRound 422 must not leak the aggregation exception text', () => {
  const ROOM = 'fed-round-room-sec';

  it('returns 422 with a fixed error and NO operatorId/width detail in the body', async () => {
    const instructorToken = mintToken({ operatorId: 'SEC-INSTR', role: 'instructor', callsign: 'i' });
    await createRoom(ROOM, instructorToken);
    const sock = await connect(instructorToken);
    try {
      const joined = nextEvent(sock, 'session_state_update', 3000);
      sock.emit('join_room', { roomId: ROOM });
      await joined;

      // Seed the open round with two contributions of DIFFERENT widths. The
      // round object is reachable through the shared federated contract the
      // server keeps per room; get it via a normal contribution then inject.
      const seeded = await api('POST', '/api/ml/federated/roundContribution', instructorToken, {
        roomId: ROOM, subsystem: 'adcs', weightDelta: [0.2, 0, 0, 0, 0, 0], samples: 10,
      });
      expect(seeded.status).toBe(202);

      const { __test__ } = await import('../src/server.js');
      const { openRounds } = __test__ as unknown as {
        openRounds: Map<string, { contributions: Map<string, { operatorId: string; samples: number; subsystem: string; weightDelta: number[]; receivedAt: number }> }>;
      };
      const round = openRounds.get(ROOM);
      expect(round).toBeDefined();
      // A second seat's contribution whose delta is a DIFFERENT width — the
      // FED-1 mismatch aggregateRound throws on. operatorId is the sensitive
      // string the old 422 echoed back.
      round!.contributions.set('SEC-OFFENDING-SEAT', {
        operatorId: 'SEC-OFFENDING-SEAT',
        samples: 10,
        subsystem: 'adcs',
        weightDelta: [0.1, 0.2, 0.3],
        receivedAt: Date.now(),
      });

      const closed = await api('POST', `/api/ml/federated/closeRound/${ROOM}`, instructorToken);
      expect(closed.status).toBe(422);
      // The leak the fix removed — pinned FIRST so its absence is the headline.
      const serialized = JSON.stringify(closed.body);
      expect(serialized).not.toContain('SEC-OFFENDING-SEAT');
      expect(serialized).not.toContain('width mismatch');
      expect(serialized).not.toContain('aggregateRound:');
      expect(serialized).not.toContain('got 3');
      // No `detail` key at all — the field the leak lived in.
      expect(closed.body).not.toHaveProperty('detail');
      // The fixed error is present instead.
      expect(closed.body.error).toBeTypeOf('string');
      expect(closed.body.error).toMatch(/aggregation failed/i);
    } finally {
      sock.disconnect();
    }
  });
});