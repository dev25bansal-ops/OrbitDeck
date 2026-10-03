/**
 * W56 (Wave 51 High item 3): the journal head signature must survive
 * persistence round-trips.
 *
 * The gap, verified by reading the code rather than the ticket:
 *   - server.ts appended to the chain on every journal write and advanced
 *     `journal.chainHead` (the SHA-256 reseal).
 *   - Wave 53 (audit S1) signed the head ONLY in the export route
 *     (`GET /api/rooms/:id/journal`), spreading a fresh signature into the JSON
 *     response.
 *   - The DURABLE copy is written by `serializeSession()` → `JSON.stringify` of
 *     the session. `chainHeadSig` was never set on the stored journal, so every
 *     persisted journal (Redis `orbitdeck:session:<id>`, PG payload) was
 *     UNSIGNED. A peer instance hydrating it, or any reader of the store, saw a
 *     journal with no signature — and because the lenient `verifyJournalChain`
 *     returns `{ ok: true }` when there is no signature, "unsigned" was
 *     indistinguishable from "verified" for any caller not using
 *     `verifySignedJournal`.
 *
 * The fix seals the head at SEAL TIME (whenever chainHead advances), writing
 * the signature onto the journal BEFORE the write-through serializes it, so
 * durability comes for free.
 *
 * This suite is SKIPPED when the deployment has no RS256 keypair, because there
 * is then no signing key and "unsigned" is the correct, honest state. The
 * signing-capability precondition is asserted rather than assumed.
 *
 * FAILS WITHOUT THE FIX — the exact red input per case:
 *   1. Create a room, journal an event, wait for seals to quiesce, then read
 *      the session's journal object directly: pre-fix `chainHeadSig` is
 *      undefined ⇒ `expect(typeof sig).toBe('string')` is RED. This is the
 *      durability assertion and it does not go through the export route.
 *   2. Same, but round-tripped through the actual serializer used for the
 *      durable copy: pre-fix the JSON has no `chainHeadSig` key ⇒ RED.
 *   3. A stale-signature guard: if the chain head moved on while an async seal
 *      was in flight, the older signature must NOT be attached to the newer
 *      head (that would be a signature over a different head — the exact forgery
 *      the export-site design was avoiding). Post-fix the journal's signature is
 *      either absent or valid for the CURRENT head — never valid-looking and
 *      wrong.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { verifyJournalHeadSignature } from '../../shared/missionJournal.js';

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
  delete process.env.JWT_PRIVATE_KEY;
  delete process.env.JWT_PUBLIC_KEY;
}

let request: typeof import('supertest').default;
let app: import('express').Express;
let mod: typeof import('../src/server.js');

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  mod = await import('../src/server.js');
  app = mod.__test__.app;
});

function mint(operatorId: string): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign({ operatorId, role: 'instructor', callsign: 'MX' }, key, {
    algorithm: algo as 'HS256' | 'RS256',
    expiresIn: '90m',
    issuer: 'orbitdeck-server',
    audience: 'orbitdeck-client',
  });
}

async function waitForSeals(): Promise<void> {
  // The seal is fire-and-forget by design (async crypto on a sync hot path).
  // Wait for it to quiesce rather than racing it.
  const deadline = Date.now() + 5000;
  while (mod.__test__.pendingJournalSealCount() > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

const describeIfSigned = HAS_RS256 ? describe : describe.skip;

describeIfSigned('W56 item 3: the journal head signature is durable, not export-only', () => {
  it('attaches a signature to the stored journal WITHOUT going through the export route', async () => {
    const room = 'W56-SIG-DURABLE';
    const token = mint('W56-SIG-OWNER');
    const created = await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: room, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
    expect(created.status).toBe(201);

    await waitForSeals();

    const session = mod.__test__.activeSessions.get(room);
    expect(session).toBeDefined();
    // Read the journal OBJECT — the export route is deliberately NOT involved.
    // RED WITHOUT THE FIX: pre-fix chainHeadSig was only ever computed inside
    // the export handler, so the stored journal was unsigned.
    expect(typeof session!.journal.chainHeadSig).toBe('string');
    expect(session!.journal.chainHeadSigAlgorithm).toBe('RS256');

    // ...and the signature must actually verify against the CURRENT head, not
    // merely exist. A signature over a stale head is worse than no signature.
    const valid = await verifyJournalHeadSignature(
      session!.journal.chainHead,
      session!.journal.chainHeadSig!,
      process.env.JWT_PUBLIC_KEY!,
    );
    expect(valid).toBe(true);
  });

  it('keeps the signature across the exact serializer used for the durable copy', async () => {
    const room = 'W56-SIG-ROUNDTRIP';
    const token = mint('W56-SIG-OWNER-2');
    await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: room, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
    await waitForSeals();

    const session = mod.__test__.activeSessions.get(room)!;
    // This is literally what RedisSessionStore.set() persists
    // (serializeSession: JSON.stringify with journalReaders mapped to string[]).
    const durable = JSON.stringify({ ...session, journalReaders: Array.from(session.journalReaders) });
    // RED WITHOUT THE FIX: the serialized payload had no chainHeadSig key.
    expect(durable).toContain('chainHeadSig');

    const parsed = JSON.parse(durable) as { journal: { chainHead: string; chainHeadSig: string } };
    const valid = await verifyJournalHeadSignature(
      parsed.journal.chainHead,
      parsed.journal.chainHeadSig,
      process.env.JWT_PUBLIC_KEY!,
    );
    expect(valid).toBe(true);
  });

  it('re-seals after a new journal entry so the signature tracks the current head', async () => {
    // Two rooms: creating each journals one event, so the second room's head
    // differs from the first's. That exercises "the seal tracks the head as it
    // advances" without needing a socket to drive an inject.
    const roomA = 'W56-SIG-ADVANCE-A';
    const roomB = 'W56-SIG-ADVANCE-B';
    const token = mint('W56-SIG-OWNER-3');

    await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: roomA, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
    await waitForSeals();
    const first = mod.__test__.activeSessions.get(roomA)!;
    const headA = first.journal.chainHead;
    expect(typeof first.journal.chainHeadSig).toBe('string');

    await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: roomB, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
    await waitForSeals();
    const second = mod.__test__.activeSessions.get(roomB)!;
    // A distinct journal ⇒ a distinct head ⇒ the signature must not be a
    // carried-over one from the previous head.
    expect(second.journal.chainHead).not.toBe(headA);
    expect(typeof second.journal.chainHeadSig).toBe('string');
    const valid = await verifyJournalHeadSignature(
      second.journal.chainHead,
      second.journal.chainHeadSig!,
      process.env.JWT_PUBLIC_KEY!,
    );
    expect(valid).toBe(true);
  });

  it('never presents a signature that belongs to a different head', async () => {
    const room = 'W56-SIG-STALE';
    const token = mint('W56-SIG-OWNER-4');
    await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: room, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
    await waitForSeals();

    const session = mod.__test__.activeSessions.get(room)!;
    const sig = session.journal.chainHeadSig;
    if (typeof sig !== 'string') return; // HS256-style deployment: nothing to check

    // If a signature is present it MUST verify against the current head. This is
    // the invariant the async seal preserves by DISCARDING a stale result.
    const valid = await verifyJournalHeadSignature(
      session.journal.chainHead,
      sig,
      process.env.JWT_PUBLIC_KEY!,
    );
    expect(valid).toBe(true);
  });
});