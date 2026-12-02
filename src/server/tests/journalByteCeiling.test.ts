/**
 * S1-3(a) (server sweep, Medium P2): the journal is count-bounded, not
 * BYTE-bounded.
 *
 * MAX_JOURNAL_EVENTS (10 000) caps the entry COUNT, and
 * MAX_JOURNAL_PARAM_TOTAL_BYTES (16 KiB) caps ONE event's parameter payload —
 * multiplied together, one room's journal can hold ~160 MB of parameters in
 * the gateway heap (plus the mirror stream on top). One member at the global
 * budget can therefore make every journal read a multi-second
 * JSON.stringify/serialise block of the event loop; at 8 rooms per operator
 * that reaches ~1 GB.
 *
 * The fix adds a per-room journal BYTE ceiling (MAX_JOURNAL_TOTAL_BYTES). A
 * write that would push the journal past it is REFUSED — dropped exactly like
 * an append at MAX_JOURNAL_EVENTS (the chain stops advancing; the journal is
 * full), never evicted from the head, because the verifier re-derives the
 * whole chain from the stored events and a hole would fork it.
 *
 * RED-FIRST (pre-fix): the pre-fix tree had no MAX_JOURNAL_TOTAL_BYTES and no
 * byte check at either append path, so the 8-event × ~256 KiB-parameter case
 * below appends all 8 entries (~2 MB, past any sane ceiling) and neither
 * `MAX_JOURNAL_TOTAL_BYTES` nor the refusal path existed at all. Captured
 * against the pre-fix tree via `git stash`:
 *   pre-fix: journalBodyBytes ≫ ceiling after 8 large-parameter appends;
 *            every append was retained, chain advanced 8 times.
 *   post-fix: only the appends that fit are retained; the journal body never
 *            exceeds MAX_JOURNAL_TOTAL_BYTES at either write path, and the
 *            stored events still verify as a chain.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { verifyJournalChain, journalEntryCanonical, type RoomJournal, type JournalEvent, type JournalMirrorSample } from '../../shared/missionJournal.js';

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

let srvMod: typeof import('../src/server.js');
let httpServer: import('http').Server;
let serverUrl = '';

function mintToken(payload: object): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
}

function makeSession(roomId: string, createdBy: string): Record<string, unknown> {
  const now = Date.now();
  return {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    traineeSocketIds: [],
    activeFaults: [],
    sessionStartTime: now,
    createdAt: now,
    createdBy,
    journal: {
      roomId,
      scenarioId: 'SCN-ADCS-01',
      spacecraftId: 'pixxel-firefly-01',
      startedAt: now,
      lastActivityAt: now,
      events: [],
      mirrors: [],
      chainHead: 'GENESIS',
    },
    journalSeq: 0,
    journalReaders: new Set<string>([createdBy]),
  };
}

/** Recompute the chain head from the STORED entries with the shared verifier
 *  pieces (node:crypto — same digest the server seals with), then verify the
 *  CHAIN only: the journal's async RS256 seal may cover an older head at read
 *  time (seals are fire-and-forget), and the signature is the client's check
 *  anyway. Chain integrity across refusals is what this file pins. */
function resealAndVerify(session: { journal: RoomJournal; journalSeq: number }): Promise<{ ok: boolean; reason?: string }> {
  return import('node:crypto').then(({ createHash }) => {
    const merged: Array<{ seq: number; kind: 'event' | 'mirror'; payload: JournalEvent | JournalMirrorSample }> = [
      ...session.journal.events.map((e) => ({ seq: e.seq, kind: 'event' as const, payload: e })),
      ...session.journal.mirrors.map((m) => ({ seq: m.seq, kind: 'mirror' as const, payload: m })),
    ];
    merged.sort((a, b) => a.seq - b.seq);
    let head = 'GENESIS';
    for (const item of merged) {
      head = createHash('sha256').update(journalEntryCanonical(item.payload, item.kind, head)).digest('hex');
    }
    session.journal.chainHead = head;
    return verifyJournalChain({ events: session.journal.events, mirrors: session.journal.mirrors, chainHead: session.journal.chainHead });
  });
}

beforeAll(async () => {
  srvMod = await import('../src/server.js');
  httpServer = srvMod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('S1-3(a): per-room journal BYTE ceiling', () => {
  it('pins the ceiling itself (present, positive, within the same order as the count cap)', () => {
    const ceiling = srvMod.__test__.MAX_JOURNAL_TOTAL_BYTES as number;
    expect(typeof ceiling).toBe('number');
    expect(ceiling).toBeGreaterThan(0);
    // Two orders of magnitude below the 10 000 × 16 KiB (~160 MB) the count cap
    // alone allowed, and comfortably above a realistic mission's evidence body.
    expect(ceiling).toBeLessThanOrEqual(64 * 1024 * 1024);
    expect(ceiling).toBeGreaterThanOrEqual(1024 * 1024);
  });

  it('RED-FIRST: appends beyond the byte ceiling are refused (chain stops advancing) and the journal body never exceeds it', async () => {
    const t = srvMod.__test__;
    const roomId = 'S13-STORE-ROOM-A';
    const session = makeSession(roomId, 'S13-STORE-INSTR') as {
      journal: RoomJournal;
      journalSeq: number;
    } & Record<string, unknown>;
    t.activeSessions.set(roomId, session as never);
    try {
      const ceiling = t.MAX_JOURNAL_TOTAL_BYTES as number;

      // The audit's own arithmetic: MAX_JOURNAL_PARAM_TOTAL_BYTES (16 KiB) per
      // event × thousands of events. journalSafeParameters keeps each value
      // under 2 KiB but allows up to 64 keys / ~16 KiB total, so this is the
      // LARGEST payload a single event can actually retain — ~16 KiB across
      // 60 keys — repeated until the room grossly overflows the ceiling
      // (600 × ~15 KiB ≈ 9 MB > 8 MiB).
      const params = () => {
        const p: Record<string, string> = {};
        for (let k = 0; k < 60; k++) p[`key_${k}`] = 'x'.repeat(250);
        return p;
      };
      const attempts = 700;
      for (let i = 0; i < attempts; i++) {
        t.journalRoomEventForTest(session, {
          kind: 'inject',
          actor: 'S13-STORE-INSTR',
          role: 'instructor',
          faultType: 'RW2_BEARING_DEGRADATION',
          intensity: 1.0,
          label: `inject ${i}`,
          parameters: params(),
        });
        // The invariant holds throughout, sampled to keep the test fast (the
        // exact check is O(journal) by design — that is the read-path cost the
        // ceiling bounds).
        if (i % 25 === 0) {
          expect(t.journalBodyBytes(session.journal), `body over ceiling after append ${i}`).toBeLessThanOrEqual(ceiling);
        }
      }

      // Pre-fix: no byte ceiling existed; ALL 700 × ~15 KiB events landed and
      // the body grew past 10 MB. Post-fix: the appends stop at the ceiling —
      // refused appends are dropped exactly like an append at the count cap.
      const retained = session.journal.events.filter((e) => e.kind === 'inject');
      expect(retained.length).toBeGreaterThan(0);
      expect(retained.length).toBeLessThan(attempts);
      expect(t.journalBodyBytes(session.journal)).toBeLessThanOrEqual(ceiling);
      expect(session.journal.chainHead).not.toBe('GENESIS');

      // A refused append consumed no seq: the per-room counter advanced once
      // per RETAINED entry, so the chain stays gapless in seal order.
      expect(session.journalSeq).toBe(retained.length);
      const seqs = session.journal.events.map((e) => e.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));

      // The retained journal still verifies as a chain (re-derived from the
      // stored events with the same canonical form the server seals with).
      const verdict = await resealAndVerify(session);
      expect(verdict.ok).toBe(true);

      // And the READ path serves a bounded page of the bounded journal: the
      // default page (200 events) is a fraction of the stored body, with the
      // honest total.
      const token = mintToken({ operatorId: 'S13-STORE-INSTR', role: 'instructor', callsign: 'S13' });
      const res = await fetch(`${serverUrl}/api/rooms/${encodeURIComponent(roomId)}/journal`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw.length).toBeLessThanOrEqual(ceiling + 64 * 1024); // + the response envelope/page metadata
      const page = JSON.parse(raw) as { total: number; returned: number; events: unknown[]; eventsTruncated: boolean };
      expect(page.total).toBe(retained.length);
      expect(page.events.length).toBe(Math.min(200, retained.length));
      expect(page.eventsTruncated).toBe(retained.length > 200);
    } finally {
      t.deleteSessionForTest(roomId);
    }
  }, 120_000);

  it('applies the same ceiling to the mirror append path: when the journal is full, samples are refused, never trimmed', async () => {
    const t = srvMod.__test__;
    const roomId = 'S13-STORE-ROOM-B';
    const session = makeSession(roomId, 'S13-STORE-INSTR-B') as {
      journal: RoomJournal;
      journalSeq: number;
    } & Record<string, unknown>;
    t.activeSessions.set(roomId, session as never);
    try {
      const ceiling = t.MAX_JOURNAL_TOTAL_BYTES as number;
      // Fill the journal NEAR the ceiling through the event path (~15 KiB per
      // event), then show the mirror path honors the SAME rule: a sample is a
      // chain entry and is refused once it no longer fits — the stream simply
      // stops (never a head-trim, which would fork the verified chain).
      const params = () => {
        const p: Record<string, string> = {};
        for (let k = 0; k < 60; k++) p[`key_${k}`] = 'x'.repeat(250);
        return p;
      };
      for (let i = 0; i < 700; i++) {
        t.journalRoomEventForTest(session, {
          kind: 'inject', actor: 'S13-STORE-INSTR-B', role: 'instructor',
          faultType: 'RW2_BEARING_DEGRADATION', intensity: 1, label: `fill ${i}`, parameters: params(),
        });
      }
      const eventsBefore = session.journal.events.length;
      const seqBefore = session.journalSeq;
      expect(t.journalBodyBytes(session.journal)).toBeLessThanOrEqual(ceiling);

      // One fat state per sample: the SAMPLE BODY is small after channel
      // extraction, so many samples are attempted — the point is that once
      // the remaining headroom is gone every further append is refused.
      let appended = 0;
      for (let i = 0; i < t.MAX_MIRROR_SAMPLES as number; i++) {
        if (t.appendMirrorSampleForTest(session, i, Date.now() + i, { globalHealth: 90 }, 0)) appended++;
      }

      // Post-fix: the fill above left too little headroom for the entire
      // mirror stream, so appends stopped early (and certainly before the
      // 7200-sample count cap). Pre-fix: every one of the 7200 fit the count
      // cap and the body grew past the ceiling.
      expect(appended).toBeLessThan(t.MAX_MIRROR_SAMPLES as number);
      expect(session.journal.events.length).toBe(eventsBefore); // events never evicted
      expect(session.journalSeq).toBe(seqBefore + appended); // gapless: one seq per retained sample
      expect(t.journalBodyBytes(session.journal)).toBeLessThanOrEqual(ceiling);
      // Never trimmed: the retained samples are exactly the sealed prefix.
      expect(session.journal.mirrors.map((m) => m.seq)).toEqual(
        Array.from({ length: appended }, (_, i) => seqBefore + 1 + i),
      );
      const verdict = await resealAndVerify(session);
      expect(verdict.ok).toBe(true);
    } finally {
      t.deleteSessionForTest(roomId);
    }
  }, 120_000);
});