/**
 * W59/ISS-04 — the session checkpoint must be READ BACK at boot, not just written.
 *
 * ── The bug this pins ────────────────────────────────────────────────────
 * `saveSessionCheckpoint('shutdown', …)` fired on every exit, and
 * `loadSessionCheckpoint()` existed with two passing round-trip tests — but
 * NOTHING in production ever called it. The write side was wired to shutdown;
 * the read side was wired to nothing.
 *
 * So the one mechanism that could make live rooms survive a restart wrote a file
 * to disk and never read it. With no Redis configured the session store is a
 * pure in-memory Map, which means a deploy, crash or failover lost every room:
 * seats, active faults, the mission journal, its hash-chain head, and its
 * signature.
 *
 * The existing `w56FailoverCheckpoint.test.ts` did NOT catch this — it tests
 * save→load in isolation, which is exactly the shape that passes while the
 * production wiring is missing. These tests instead assert the BOOT PATH:
 * checkpoint written, restore invoked, room present in `activeSessions`.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';

let restoreSessionCheckpoint: () => Promise<void>;
let activeSessions: {
  values(): IterableIterator<{ roomId: string }>;
  get(id: string): unknown;
  delete(id: string): void;
  set(id: string, s: unknown): void;
};
let persistence: typeof import('../src/persistence.js');

/** A structurally complete RoomSession, matching the W56 WAL fixture shape. */
function makeSession(roomId: string) {
  return {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    createdBy: 'W59-CHECKPOINT-OP',
    sessionStartTime: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    traineeSocketIds: [],
    activeFaults: [],
    journalSeq: 1,
    journalReaders: new Set<string>(['W59-CHECKPOINT-OP']),
    journal: {
      roomId,
      scenarioId: 'SCN-ADCS-01',
      spacecraftId: 'pixxel-firefly-01',
      startedAt: 1_700_000_000_000,
      lastActivityAt: 1_700_000_000_000,
      events: [{ seq: 1, kind: 'event', ts: 1_700_000_000_000, payload: { kind: 'inject' } }],
      mirrors: [],
      chainHead: 'a'.repeat(64),
    },
  };
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  restoreSessionCheckpoint = mod.__test__.restoreSessionCheckpointForTest as never;
  activeSessions = mod.__test__.activeSessions as never;
  persistence = await import('../src/persistence.js');
});

afterEach(async () => {
  // The checkpoint file is real state on disk; leaving one behind would make
  // the next test's "absent checkpoint" case pass for the wrong reason.
  await persistence.clearSessionCheckpoint();
});

describe('W59/ISS-04 — the checkpoint is restored at boot', () => {
  it('a room written to the checkpoint is present after restore', async () => {
    const roomId = 'w59-checkpoint-room';
    await persistence.saveSessionCheckpoint('test', {
      [roomId]: JSON.stringify(makeSession(roomId)),
    });

    // Sanity: the write side really did persist something loadable.
    const written = await persistence.loadSessionCheckpoint();
    expect(written).not.toBeNull();
    expect(written!.sessions[roomId]).toBeTypeOf('string');

    await restoreSessionCheckpoint();

    // THE regression assertion: before this was wired to boot, this was empty.
    expect(activeSessions.get(roomId)).toBeDefined();
  });

  it('restores the mission journal, not just the room shell', async () => {
    // A restored room with an empty journal would be worse than a lost room:
    // the seats would rejoin a mission whose evidence bundle had silently
    // evaporated. The journal (events + chain head) is the product claim.
    const roomId = 'w59-checkpoint-journal';
    await persistence.saveSessionCheckpoint('test', {
      [roomId]: JSON.stringify(makeSession(roomId)),
    });

    await restoreSessionCheckpoint();

    const restored = activeSessions.get(roomId) as {
      journal?: { events?: unknown[]; chainHead?: string };
    };
    expect(restored?.journal?.events?.length).toBe(1);
    expect(restored?.journal?.chainHead).toBe('a'.repeat(64));
  });

  it('an ABSENT checkpoint is the normal fresh-install case, not an error', async () => {
    await persistence.clearSessionCheckpoint();
    // Must not throw — a fresh install has no checkpoint by definition.
    await expect(restoreSessionCheckpoint()).resolves.toBeUndefined();
  });

  it('a MALFORMED entry is dropped without costing the other rooms', async () => {
    // One bad room must not take down every other room's recovery: the whole
    // point of the checkpoint is surviving an unclean exit.
    const good = 'w59-checkpoint-good';
    await persistence.saveSessionCheckpoint('test', {
      [good]: JSON.stringify(makeSession(good)),
      'w59-checkpoint-corrupt': '{ this is not valid session JSON',
    });

    await restoreSessionCheckpoint();

    expect(activeSessions.get(good)).toBeDefined();
    expect(activeSessions.get('w59-checkpoint-corrupt')).toBeUndefined();
  });
});
