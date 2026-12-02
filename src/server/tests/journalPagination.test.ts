/**
 * S1-3(b) (server sweep, Medium P2): GET /api/rooms/:roomId/journal serialised
 * the WHOLE journal, unpaginated and unbounded.
 *
 * A room at the journal budget holds up to MAX_JOURNAL_EVENTS events plus up to
 * MAX_MIRROR_SAMPLES mirror samples; every GET wrote the entire body through
 * JSON.stringify and the socket in one block. Any member (the route is
 * membership-gated, but every seat qualifies) could repeat the read and pin
 * the event loop for seconds per request.
 *
 * The fix paginates the events window of the response, in FILE (true append)
 * order:
 *   • no params        → the LAST JOURNAL_PAGE_DEFAULT_LIMIT events — the same
 *                        full RoomJournal shape the web client (Mission Theater,
 *                        src/web/src/components/theater/MissionTheaterModal.tsx)
 *                        already parses — plus `total`, `returned`,
 *                        `eventsOffset`, `eventsLimit`, `eventsTruncated`.
 *                        Mirrors stay whole while under MAX_MIRROR_SAMPLES.
 *   • ?limit=N         → page size, capped at JOURNAL_PAGE_MAX_LIMIT.
 *   • ?before=<seq>    → the page of events with seq < given (strictly older).
 *   • ?offset=N        → file-order offset of the event window.
 * Every page carries a chain verdict (`chain.ok`) computed over the WHOLE
 * stored journal (events + mirrors), so a truncated page states honestly
 * whether the recording it is a window into verifies.
 *
 * RED-FIRST (pre-fix): the pre-fix route returned the WHOLE journal object
 * (`res.json(journal)`), so a 500-event room serialised all 500 events, there
 * was no `total`/page metadata at all, and there was no chain verdict. The
 * pre-fix body length for the 500-event room below was captured via
 * `git stash`: > 100 KB with 500 events and no `total` field; post-fix the
 * bounded default page is far smaller and reports `total: 500`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  verifyJournalChain,
  journalEntryCanonical,
  type JournalEvent,
  type JournalMirrorSample,
  type RoomJournal,
} from '../../shared/missionJournal.js';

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

const ROOM = 'S13-PAGE-ROOM';
const READER = 'S13-PAGE-READER';
const EVENTS = 500;

function mintToken(payload: object): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
}

/** A realistic 500-event journal, sealed with the same canonical form the
 *  server uses (node:crypto SHA-256); every 10th seq is a mirror sample so the
 *  test also proves pagination pages EVENTS (not the shared seq space). */
function makeFilledSession(): { journal: RoomJournal; journalSeq: number } & Record<string, unknown> {
  const now = Date.now();
  const events: JournalEvent[] = [];
  const mirrors: JournalMirrorSample[] = [];
  let head = 'GENESIS';
  let seq = 0;
  for (let i = 0; i < EVENTS; i++) {
    seq += 1;
    const ev: JournalEvent = {
      seq,
      ts: now + i,
      kind: i % 3 === 0 ? 'inject' : 'command',
      actor: READER,
      role: 'instructor',
      label: `event ${i}`,
      ...(i % 3 === 0 ? { faultType: 'RW2_BEARING_DEGRADATION', intensity: 1 } : { commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM' }),
    };
    events.push(ev);
    head = createHash('sha256').update(journalEntryCanonical(ev, 'event', head)).digest('hex');
    if (i % 10 === 9) {
      seq += 1;
      const m: JournalMirrorSample = { seq, t: i, wallClockMs: now + i, channels: { globalHealth: 90 }, alarms: 0 };
      mirrors.push(m);
      head = createHash('sha256').update(journalEntryCanonical(m, 'mirror', head)).digest('hex');
    }
  }
  return {
    roomId: ROOM,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    traineeSocketIds: [],
    activeFaults: [],
    sessionStartTime: now,
    createdAt: now,
    createdBy: READER,
    journal: {
      roomId: ROOM,
      scenarioId: 'SCN-ADCS-01',
      spacecraftId: 'pixxel-firefly-01',
      startedAt: now,
      lastActivityAt: now,
      events,
      mirrors,
      chainHead: head,
    },
    journalSeq: seq,
    journalReaders: new Set<string>([READER]),
  };
}

interface JournalPage extends RoomJournal {
  total: number;
  returned: number;
  eventsOffset: number;
  eventsLimit: number;
  eventsTruncated: boolean;
  chain: { ok: boolean; reason?: string };
}

async function getPage(query = ''): Promise<{ status: number; body: JournalPage; rawLength: number }> {
  const token = mintToken({ operatorId: READER, role: 'instructor', callsign: 'PGR' });
  const res = await fetch(`${serverUrl}/api/rooms/${encodeURIComponent(ROOM)}/journal${query}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const raw = await res.text();
  return { status: res.status, body: JSON.parse(raw) as JournalPage, rawLength: raw.length };
}

beforeAll(async () => {
  srvMod = await import('../src/server.js');
  httpServer = srvMod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
  srvMod.__test__.activeSessions.set(ROOM, makeFilledSession() as never);
});

afterAll(async () => {
  srvMod.__test__.deleteSessionForTest(ROOM);
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('S1-3(b): GET journal pagination', () => {
  it('RED-FIRST: the default response is BOUNDED and reports total: 500', async () => {
    const defaultLimit = srvMod.__test__.JOURNAL_PAGE_DEFAULT_LIMIT as number;
    const { status, body, rawLength } = await getPage();
    expect(status).toBe(200);

    // Pre-fix: all 500 events were serialised and there was no `total` field.
    // Post-fix: the default page carries at most JOURNAL_PAGE_DEFAULT_LIMIT
    // events and the honest total.
    expect(body.total).toBe(EVENTS);
    expect(body.events.length).toBe(Math.min(defaultLimit, EVENTS));
    expect(body.returned).toBe(body.events.length);
    expect(body.eventsLimit).toBe(defaultLimit);
    expect(body.eventsTruncated).toBe(true);
    // Backward compatibility: the RoomJournal identity fields and the (whole,
    // small) mirror stream are still present in the same places the web client
    // reads them from.
    expect(body.roomId).toBe(ROOM);
    expect(body.scenarioId).toBe('SCN-ADCS-01');
    expect(body.chainHead).toBeTruthy();
    expect(Array.isArray(body.mirrors)).toBe(true);
    expect(body.mirrors.length).toBe(50); // 1 per 10 events, under MAX_MIRROR_SAMPLES
    // The default page is the TAIL of the stored event array in file order: a
    // debrief opens on the newest events, and the window is contiguous.
    const storedEvents = srvMod.__test__.activeSessions.get(ROOM)!.journal.events;
    const tail = storedEvents.slice(-body.events.length).map((e) => e.seq);
    expect(body.events.map((e) => e.seq)).toEqual(tail);
    expect(body.eventsOffset).toBe(EVENTS - body.events.length);
    // Events and mirrors share ONE seq counter; the LAST event of the file is
    // (500 events + 49 preceding mirror samples) — the final mirror takes 550.
    expect(body.events[body.events.length - 1].seq).toBe(EVENTS + 49);

    // The bounded body is a small fraction of the unbounded one (pre-fix the
    // same room serialised all 500 events in one block).
    const unboundedApprox = JSON.stringify(makeFilledSession().journal).length;
    expect(rawLength).toBeLessThan(unboundedApprox);
  });

  it('pages with limit + before, newest-first walk, each page contiguous in file order', async () => {
    const page1 = (await getPage('?limit=100')).body;
    expect(page1.events.length).toBe(100);
    expect(page1.total).toBe(EVENTS);
    expect(page1.eventsTruncated).toBe(true);
    const oldestOnPage1 = page1.events[0].seq;

    const page2 = (await getPage(`?limit=100&before=${oldestOnPage1}`)).body;
    expect(page2.events.length).toBe(100);
    // STRICTLY older — the boundary event is never repeated across pages.
    expect(page2.events[page2.events.length - 1].seq).toBeLessThan(oldestOnPage1);
    expect(page2.total).toBe(EVENTS);

    // Walking `before` repeatedly enumerates every event exactly once. (The walk
    // here is bounded by the loop, not by `total`, because page1 itself held
    // 100 of the 500 events.)
    const seen = new Set<number>([...page1.events, ...page2.events].map((e) => e.seq));
    expect(seen.size).toBe(200); // page1 and page2 did not overlap
    let cursor = page2.events[0].seq;
    for (let i = 0; i < 10; i++) {
      const page = (await getPage(`?limit=100&before=${cursor}`)).body;
      if (page.events.length === 0) break;
      for (const e of page.events) {
        expect(seen.has(e.seq), `seq ${e.seq} repeated across pages`).toBe(false);
        seen.add(e.seq);
      }
      cursor = page.events[0].seq;
    }
    expect(seen.size).toBe(EVENTS);
  });

  it('pages with offset in file order', async () => {
    const all = (await getPage(`?limit=${srvMod.__test__.JOURNAL_PAGE_MAX_LIMIT as number}`)).body;
    expect(all.events.length).toBe(EVENTS);
    expect(all.eventsTruncated).toBe(false); // the whole event set fits in one max page
    const mid = (await getPage('?limit=50&offset=200')).body;
    expect(mid.events.length).toBe(50);
    expect(mid.eventsOffset).toBe(200);
    // Offset names the same file order the max page shows.
    expect(mid.events[0].seq).toBe(all.events[200].seq);
    expect(mid.events[49].seq).toBe(all.events[249].seq);
  });

  it('caps limit at the maximum and rejects non-numeric paging params with 400', async () => {
    const max = srvMod.__test__.JOURNAL_PAGE_MAX_LIMIT as number;
    const capped = (await getPage('?limit=999999')).body;
    expect(capped.eventsLimit).toBe(max);
    expect(capped.events.length).toBe(Math.min(max, EVENTS));

    for (const bad of ['?limit=abc', '?before=xyz', '?offset=-3']) {
      const res = await fetch(`${serverUrl}/api/rooms/${encodeURIComponent(ROOM)}/journal${bad}`, {
        headers: { authorization: `Bearer ${mintToken({ operatorId: READER, role: 'instructor', callsign: 'PGR' })}` },
      });
      expect(res.status, `expected 400 for ${bad}`).toBe(400);
    }
  });

  it('reports a chain verdict over the WHOLE stored journal (not just the page)', async () => {
    const { body } = await getPage('?limit=10');
    expect(body.events.length).toBe(10);
    expect(body.chain.ok).toBe(true);
    // Independent recomputation over the FULL stored journal agrees.
    const full = srvMod.__test__.activeSessions.get(ROOM)!.journal;
    const verdict = await verifyJournalChain(full);
    expect(verdict.ok).toBe(true);
  });

  it('bounded pages verify against the whole-journal head they publish', async () => {
    // A page's events are a contiguous window of the sealed sequence; the head
    // it carries is the whole-journal head. Recomputing over the FULL journal
    // (what the verifier is given in a real debrief fetch-all flow) matches.
    const { body } = await getPage('?limit=25');
    const full = srvMod.__test__.activeSessions.get(ROOM)!.journal;
    expect(body.chainHead).toBe(full.chainHead);
    // Chain-only: only events/mirrors/chainHead are handed to the verifier
    // (the RS256 signature check belongs to the client, against the JWKS).
    const verdict = await verifyJournalChain({ events: full.events, mirrors: full.mirrors, chainHead: body.chainHead });
    expect(verdict.ok).toBe(true);
  });
});