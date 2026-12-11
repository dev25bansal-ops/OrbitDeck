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
import fs from 'fs';
import os from 'os';
import path from 'path';

let restoreSessionCheckpoint: () => Promise<void>;
let activeSessions: {
  values(): IterableIterator<{ roomId: string }>;
  get(id: string): unknown;
  delete(id: string): void;
  set(id: string, s: unknown): void;
};
let persistence: typeof import('../src/persistence.js');
// Isolated data dir, set BEFORE the persistence module is first imported
// (getDataDir() reads ORBITDECK_DATA_DIR at call time). Without this the
// suite writes its checkpoint into the repo's real data/ directory.
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-w59-ckpt-'));
process.env.ORBITDECK_DATA_DIR = tempDataDir;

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

  it('DEFECT-1 pin: a session that fails to hydrate is RE-SAVED for the next boot, not silently destroyed', async () => {
    // Boot consumes the checkpoint BEFORE hydrate deserializes anything, so a
    // kill/power-loss mid-restore — or a per-session deserialize failure —
    // loses every unrestored/dropped session FOREVER. The restore must
    // re-save what it could not restore (the dropped entry, verbatim) so the
    // next boot retries it instead of the room vanishing.
    //
    // RED pre-fix: consume renames the checkpoint to .consumed before the
    // loop, the corrupt entry is counted `skipped` and destroyed on disk.
    const good = 'w59-checkpoint-good2';
    const corrupt = 'w59-checkpoint-retry-me';
    const goodPayload = JSON.stringify(makeSession(good));
    // Clean-path precondition for the first assertions below: no
    // pre-existing `.consumed` (an earlier test in this file parks one on
    // disk, and afterEach clears only the live checkpoint). With a stale
    // `.consumed` present the first consume must retire under the distinct
    // name instead of replacing it — that survival is asserted at the end
    // of this test; here we pin the plain path.
    fs.rmSync(path.join(tempDataDir, 'session-checkpoint.json.consumed'), { force: true });
    await persistence.saveSessionCheckpoint('test', {
      [good]: goodPayload,
      [corrupt]: '{ this is not valid session JSON',
    });

    await restoreSessionCheckpoint();

    // The good room restored normally…
    expect(activeSessions.get(good)).toBeDefined();
    expect(activeSessions.get(corrupt)).toBeUndefined();
    // …and the dropped room is still ON DISK (checkpoint file present,
    // carrying the corrupt entry verbatim) for the next boot to retry.
    // The restored good room must NOT be re-saved — it is live now.
    const dataDir = tempDataDir;
    const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'session-checkpoint.json'), 'utf8')) as {
      sessions?: Record<string, string>;
    };
    expect(onDisk.sessions?.[corrupt]).toBe('{ this is not valid session JSON');
    expect(onDisk.sessions?.[good]).toBeUndefined();
    // W4 byte-preservation (independent review, LOW): the remainder re-save
    // must not DESTROY the peeked original {good, corrupt} on disk. Before it
    // is overwritten by the remainder-only save, the original is retired via
    // consumeSessionCheckpoint(), so .consumed holds the FULL original
    // verbatim — a SIGKILL before the next graceful checkpoint can then still
    // recover `good` manually instead of losing it permanently despite the
    // successful restore. Red pre-fix: the remainder path never consumed
    // (the conditional existed to avoid renaming the remainder file itself),
    // so .consumed was absent/stale — never the full original.
    const consumed = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'session-checkpoint.json.consumed'), 'utf8'),
    ) as { sessions?: Record<string, string> };
    expect(consumed.sessions?.[good]).toBe(goodPayload);
    expect(consumed.sessions?.[corrupt]).toBe('{ this is not valid session JSON');

    // Second-boot erosion pin (independent review, LOW): boot 1 parks the
    // full original in .consumed and saves the corrupt-only remainder live.
    // A SIGKILL before any graceful checkpoint means boot 2 peeks that
    // remainder, fails the corrupt entry again, and consumes AGAIN below.
    // That second consume must NOT replace boot 1's .consumed — it retires
    // the remainder-only file under the distinct `.consumed-<savedAt>` name
    // instead, so the first preservation (good's last byte copy) survives.
    // Simulate boot 2 by restoring again (the live remainder is the peek),
    // then assert both preservations byte-for-byte.
    // RED pre-fix: the second consume renames live → .consumed, REPLACING
    // the full original with the remainder-only bytes.
    // Snapshot first: earlier tests in this file already left
    // distinct-named retirements in the shared temp data dir, so the claim
    // is "exactly one NEW distinct retirement", not "exactly one total".
    const retiredBefore = new Set(
      fs.readdirSync(dataDir).filter((name) => name.startsWith('session-checkpoint.json.consumed-')),
    );
    await restoreSessionCheckpoint();

    const firstConsumed = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'session-checkpoint.json.consumed'), 'utf8'),
    ) as { sessions?: Record<string, string> };
    expect(firstConsumed.sessions?.[good]).toBe(goodPayload);
    expect(firstConsumed.sessions?.[corrupt]).toBe('{ this is not valid session JSON');

    const secondRetired = fs
      .readdirSync(dataDir)
      .filter(
        (name) =>
          /^session-checkpoint\.json\.consumed-\d+(-\d+)?$/.test(name) && !retiredBefore.has(name),
      );
    expect(secondRetired).toHaveLength(1);
    const retired = JSON.parse(
      fs.readFileSync(path.join(dataDir, secondRetired[0]), 'utf8'),
    ) as { sessions?: Record<string, string> };
    expect(retired.sessions?.[corrupt]).toBe('{ this is not valid session JSON');
    expect(retired.sessions?.[good]).toBeUndefined();
  });
});
