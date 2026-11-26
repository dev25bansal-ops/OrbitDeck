/**
 * ADV-02 REGRESSION: the retired-room archive must not evict a journal that is
 * still inside its debrief window.
 *
 * THE DEFECT THIS PINS. Both archives (`journalArchive`, `roundReceiptArchive`)
 * evicted by INSERTION ORDER whenever the cap was exceeded:
 *
 *     while (journalArchive.size > JOURNAL_ARCHIVE_CAP) {
 *       const oldest = journalArchive.keys().next().value;   // first inserted
 *       journalArchive.delete(oldest);
 *     }
 *
 * The archive exists precisely because "the session journal is the debrief
 * evidence — it must survive the room itself (last seat disconnects BEFORE the
 * debrief happens)". FIFO defeats that: retire a room, then retire 64 more
 * before anybody opens the first debrief, and the evidence you built the
 * archive to keep is gone. The code's own comment at server.ts:618-626 admitted
 * it ("under heavy room churn a fresh journal can outlive its debrief window").
 *
 * Raising the cap does not fix this — it moves the cliff to 256. The fix is to
 * refuse to evict anything younger than the retention window, with the cap
 * demoted to a hard memory ceiling above it.
 *
 * WHY THE MAPS ARE DRIVEN DIRECTLY: creating 65 real rooms with journals would
 * take minutes and depend on socket timing. The eviction rule is a pure
 * function of (size, insertion order, timestamps), so the test exercises the
 * real exported evictors against the real maps rather than re-implementing the
 * rule. The end-to-end "journal survives teardown" path is already covered by
 * missionJournal.test.ts.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { __test__ } from '../src/server.js';

const t = __test__ as unknown as {
  journalArchive: Map<string, unknown>;
  archivedJournalReaders: Map<string, Set<string>>;
  journalArchivedAt: Map<string, number>;
  roundReceiptArchive: Map<string, unknown>;
  roundReceiptArchivedAt: Map<string, number>;
  JOURNAL_ARCHIVE_CAP: number;
  JOURNAL_ARCHIVE_RETENTION_MS: number;
  JOURNAL_ARCHIVE_HARD_CAP: number;
  evictJournalArchive: () => void;
  evictRoundReceiptArchive: () => void;
};

/** A journal-shaped stand-in; the archive treats it as opaque. */
const journal = (id: string) => ({ roomId: id, events: [{ kind: 'session' }], mirrors: [] });

describe('ADV-02 retired-room archive eviction', () => {
  beforeEach(() => {
    t.journalArchive.clear();
    t.archivedJournalReaders.clear();
    t.journalArchivedAt.clear();
    t.roundReceiptArchive.clear();
    t.roundReceiptArchivedAt.clear();
  });

  it('keeps a young journal past CAP further retirements (the old FIFO bug)', () => {
    const young = 'room-young';
    t.journalArchive.set(young, journal(young));
    t.archivedJournalReaders.set(young, new Set(['op-1']));
    t.journalArchivedAt.set(young, Date.now());

    // Retire far more than the soft cap right behind it, all equally young.
    for (let i = 0; i < t.JOURNAL_ARCHIVE_CAP * 3; i++) {
      const id = `room-${i}`;
      t.journalArchive.set(id, journal(id));
      t.archivedJournalReaders.set(id, new Set(['op-1']));
      t.journalArchivedAt.set(id, Date.now());
      t.evictJournalArchive();
    }

    // Under the old FIFO rule the first entry was the FIRST to be dropped.
    expect(t.journalArchive.has(young), 'a journal retired seconds ago was evicted').toBe(true);
    expect(t.archivedJournalReaders.get(young)?.has('op-1')).toBe(true);
  });

  it('drops entries that have outlived the retention window, and only those', () => {
    const stale = 'room-stale';
    t.journalArchive.set(stale, journal(stale));
    t.archivedJournalReaders.set(stale, new Set(['op-1']));
    // Older than the window by a clear margin.
    t.journalArchivedAt.set(stale, Date.now() - t.JOURNAL_ARCHIVE_RETENTION_MS - 60_000);

    for (let i = 0; i < t.JOURNAL_ARCHIVE_CAP + 2; i++) {
      const id = `fresh-${i}`;
      t.journalArchive.set(id, journal(id));
      t.archivedJournalReaders.set(id, new Set(['op-1']));
      t.journalArchivedAt.set(id, Date.now());
    }
    t.evictJournalArchive();

    // The expired entry goes; nothing young is touched. NOTE the size is NOT
    // asserted <= CAP here: CAP is the threshold at which pruning STARTS
    // looking for expired entries, not a target to shrink to. With one expired
    // entry among 66, the archive legitimately stays at 66 — and it stays
    // bounded, because the hard ceiling below still applies.
    expect(t.journalArchive.has(stale), 'the expired journal should be gone').toBe(false);
    expect(t.journalArchive.size).toBe(t.JOURNAL_ARCHIVE_CAP + 2);
    expect(t.journalArchive.size).toBeLessThanOrEqual(t.JOURNAL_ARCHIVE_HARD_CAP);
  });

  it('enforces the hard ceiling even when every entry is young', () => {
    for (let i = 0; i < t.JOURNAL_ARCHIVE_HARD_CAP + 40; i++) {
      const id = `storm-${i}`;
      t.journalArchive.set(id, journal(id));
      t.archivedJournalReaders.set(id, new Set(['op-1']));
      t.journalArchivedAt.set(id, Date.now());
    }
    t.evictJournalArchive();

    // A churn storm must not leak: age protection never overrides the ceiling.
    expect(t.journalArchive.size).toBeLessThanOrEqual(t.JOURNAL_ARCHIVE_HARD_CAP);
    // And the side maps must not leak either — they are cleaned with the entry.
    expect(t.archivedJournalReaders.size).toBe(t.journalArchive.size);
    expect(t.journalArchivedAt.size).toBe(t.journalArchive.size);
  });

  it('applies the same policy to the round-receipt archive', () => {
    const young = 'receipt-young';
    t.roundReceiptArchive.set(young, { roomId: young });
    t.roundReceiptArchivedAt.set(young, Date.now());
    for (let i = 0; i < t.JOURNAL_ARCHIVE_CAP * 2; i++) {
      const id = `r-${i}`;
      t.roundReceiptArchive.set(id, { roomId: id });
      t.roundReceiptArchivedAt.set(id, Date.now());
      t.evictRoundReceiptArchive();
    }
    expect(t.roundReceiptArchive.has(young)).toBe(true);
    expect(t.roundReceiptArchivedAt.size).toBe(t.roundReceiptArchive.size);
  });
});
