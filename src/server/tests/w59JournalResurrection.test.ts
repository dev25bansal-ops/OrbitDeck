/**
 * W59/ISS-19 — a journal append must not resurrect a deleted room.
 *
 * ── The defect (root-caused, not inferred) ───────────────────────────────
 * `journalRoomEvent(session, …)` takes a CAPTURED session object, not a lookup,
 * and it ends in `persistSession(session)` → `activeSessions.set(
 * session.roomId, session)`. Nothing checked whether that session was still the
 * live one.
 *
 * So any journal append arriving after `deleteSession(roomId)` had already run
 * wrote the room straight back into the store — resurrecting it as an empty
 * husk that still carried the pre-GC journal. Captured live under parallel
 * load, where it presented as an intermittent:
 *
 *   ROOM-M1-A reappeared with trainees: [], instructorSocketId: undefined,
 *   the ORIGINAL createdAt, and 4 stale journal events.
 *
 * Several async paths hold a session reference across the GC — the 1 Hz
 * host-mirror sample, disconnect journaling, and the join/detach broadcast —
 * so this was reachable in production, not only in tests. It was also the
 * cause of the long-standing "ISS-19 intermittent": `tests/socketHandlers.test.ts`
 * asserts the room is gone, and that assertion is CORRECT — the server was wrong.
 *
 * ── Why these tests are deterministic ────────────────────────────────────
 * The original symptom was a 4-in-6 flake under concurrent load, which makes a
 * poor regression test: it passes most of the time and would not gate a
 * reintroduction. These instead call the code path DIRECTLY and assert the
 * invariant, so they are red the moment the liveness gate is removed.
 */
import { describe, it, expect, beforeAll } from 'vitest';

let srvMod: typeof import('../src/server.js');
type Session = { roomId: string; journalSeq: number; activeFaults: string[] };

beforeAll(async () => {
  srvMod = await import('../src/server.js');
});

/** A session registered in the store under a unique id. */
function registerRoom(roomId: string): Session {
  const session = {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    createdBy: 'W59-ISS19-OP',
    sessionStartTime: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    lastActivityAt: 1_700_000_000_000,
    traineeSocketIds: [],
    activeFaults: [],
    journalSeq: 0,
    journalReaders: new Set<string>(),
    journal: { roomId, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01', startedAt: 1_700_000_000_000, lastActivityAt: 1_700_000_000_000, events: [], mirrors: [], chainHead: 'a'.repeat(64) },
  } as never;
  (srvMod.__test__.activeSessions as Map<string, unknown>).set(roomId, session);
  return session as unknown as Session;
}

describe('W59/ISS-19 — journal appends cannot resurrect a deleted room', () => {
  it('an append AFTER deleteSession does not re-add the room', () => {
    const roomId = 'w59-iss19-resurrect';
    const session = registerRoom(roomId);

    // The room is GC'd…
    srvMod.__test__.deleteSessionForTest(roomId);
    expect(srvMod.__test__.activeSessions.has(roomId)).toBe(false);

    // …and a straggler append arrives holding the old reference. This is the
    // 1 Hz mirror sample / disconnect-journal race in miniature.
    srvMod.__test__.journalRoomEventForTest(session as never, {
      kind: 'session',
      actor: 'W59-ISS19-OP',
      role: 'trainee',
      label: 'straggler append after GC',
    });

    // THE regression assertion: before the liveness gate this was `true` — the
    // room came back from the dead, carrying its stale journal.
    expect(srvMod.__test__.activeSessions.has(roomId)).toBe(false);
  });

  it('a LIVE room still journals normally (the gate must not disable the feature)', () => {
    const roomId = 'w59-iss19-live';
    const session = registerRoom(roomId);

    srvMod.__test__.journalRoomEventForTest(session as never, {
      kind: 'inject',
      actor: 'W59-ISS19-OP',
      role: 'instructor',
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1,
      label: 'live append',
    });

    expect(srvMod.__test__.activeSessions.has(roomId)).toBe(true);
    const after = srvMod.__test__.activeSessions.get(roomId) as { journalSeq: number };
    expect(after.journalSeq).toBe(1);
  });

  it('a session REPLACED under the same id does not fork the new room journal', () => {
    // The identity check also covers this: appending to the STALE object would
    // push an entry into a journal the new session does not own, corrupting its
    // hash chain while the store still holds the new object.
    const roomId = 'w59-iss19-replaced';
    const stale = registerRoom(roomId);
    srvMod.__test__.deleteSessionForTest(roomId);

    const fresh = registerRoom(roomId); // same id, NEW object
    srvMod.__test__.journalRoomEventForTest(stale as never, {
      kind: 'inject',
      actor: 'W59-ISS19-OP',
      role: 'instructor',
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1,
      label: 'append aimed at the stale object',
    });

    // The stale append must not land in the fresh room's journal.
    const live = srvMod.__test__.activeSessions.get(roomId) as { journalSeq: number; journal: { events: unknown[] } };
    expect(live.journalSeq).toBe(0);
    expect(live.journal.events).toHaveLength(0);
    expect(fresh).toBeDefined();
  });
});