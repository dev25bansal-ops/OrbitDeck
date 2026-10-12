/**
 * W59: `launchGoNoGoCorrelation` — the pure derivation that flags sequencer rows
 * whose owning station answered NO-GO in the live poll.
 *
 * WHY THIS SUITE PINS THE PRODUCTION ROSTER. The module's own contract says
 * the owner→console overlap is "4 of the 21 rows … BY DESIGN, not a missed
 * match", and warns that an owner→console lookup table must not be added to
 * "repair" it. A test against a two-entry fixture could not tell that overlap
 * apart from an accident of naming, so a rename on EITHER side would silently
 * shrink the cueable set with nothing red. Every count assertion below is
 * therefore measured against the real `DEFAULT_PSLV_SEQUENCE` and the real
 * `DEFAULT_POLL_CONSOLES` (derived from `CONSOLE_POSITIONS`) — if a callsign or
 * an owner string drifts, a count moves and the suite fails, which is exactly
 * the tripwire the contract asks for.
 *
 * Pure suite: no React, no jsdom, no store.
 */
import { describe, expect, it } from 'vitest';
import type { PollConsole, PollState } from '../../state/pollSequencer';
import { DEFAULT_POLL_CONSOLES } from './defaultPollConsoles';
import { correlateGoNoGoConflicts, type GoNoGoConflict } from './launchGoNoGoCorrelation';
import {
  DEFAULT_PSLV_SEQUENCE,
  computeSequenceView,
  type MilestoneStatus,
  type MilestoneViewRow,
} from './launchSequence';

/** A POLLING round over the shipped roster with the given answers keyed by id. */
const polling = (responses: Record<string, 'GO' | 'NOGO' | 'STANDBY' | 'PENDING'>): Pick<
  PollState,
  'phase' | 'consoles' | 'responses'
> => ({
  phase: 'POLLING',
  consoles: DEFAULT_POLL_CONSOLES,
  responses,
});

/**
 * Every row of the shipped sequence at T-minus 30 s, where nothing is DONE yet
 * — i.e. the largest set that can possibly conflict. Statuses are overridden
 * per test via `withStatus`.
 */
const allPendingRows = (): MilestoneViewRow[] =>
  computeSequenceView(DEFAULT_PSLV_SEQUENCE, -30).rows.map((r) => ({ ...r, status: 'PENDING' as MilestoneStatus }));

/** Same rows, with one row's status overridden (the DONE-exclusion rule). */
const withStatus = (
  rows: MilestoneViewRow[],
  milestoneId: string,
  status: MilestoneStatus,
): MilestoneViewRow[] =>
  rows.map((r) => (r.milestone.id === milestoneId ? { ...r, status } : r));

/** Distinct owner strings of the shipped sequence that have no poll seat. */
const uncorrelated = (): string[] =>
  [...new Set(DEFAULT_PSLV_SEQUENCE.map((m) => m.owner))].filter(
    (owner) =>
      !DEFAULT_POLL_CONSOLES.some(
        (c) => c.id.toUpperCase() === owner.toUpperCase() || c.callsign.toUpperCase() === owner.toUpperCase(),
      ),
  );

describe('correlateGoNoGoConflicts — production roster overlap', () => {
  it('cues exactly the 4 rows the shipped rosters make cueable (FLIGHT ×3 + TTC ×1)', () => {
    // The contract's K3-31 measurement, re-derived rather than copied.
    const rows = allPendingRows();
    // Every console NO-GO at once — the widest possible cue set.
    const allNogo = Object.fromEntries(DEFAULT_POLL_CONSOLES.map((c) => [c.id, 'NOGO' as const]));

    const conflicts = correlateGoNoGoConflicts(rows, polling(allNogo));

    expect(conflicts).toHaveLength(4);
    // The conflicts are exactly the FLIGHT and TTC rows — no owner string from
    // the 8 uncorrelated stations may sneak in.
    const owners = new Set(
      conflicts.map((c) => DEFAULT_PSLV_SEQUENCE.find((m) => m.id === c.milestoneId)?.owner),
    );
    expect([...owners].sort()).toEqual(['FLIGHT', 'TTC']);
  });

  it('the 8 uncorrelated owners (RANGE, STAGE1-4, GUID, POWER, LEOP) stay disjoint BY DESIGN', () => {
    // Guards the contract's explicit "do NOT repair this with an
    // owner→console lookup table" note: if a future roster change gave one of
    // these a seat, the count in the test above moves and this one names it.
    expect(uncorrelated().sort()).toEqual([
      'GUID',
      'LEOP',
      'POWER',
      'RANGE',
      'STAGE1',
      'STAGE2',
      'STAGE3',
      'STAGE4',
    ]);
  });

  it('a position label is the NO-GO console\'s own callsign and role', () => {
    // The tooltip must name the STATION THAT ANSWERED NO-GO, not the milestone
    // owner string — an operator triaging a cue reads that line, not the owner.
    const rows = allPendingRows();
    const flight = DEFAULT_POLL_CONSOLES.find((c) => c.id === 'flight');
    if (!flight) throw new Error('flight seat missing from the shipped roster');

    const conflicts = correlateGoNoGoConflicts(rows, polling({ flight: 'NOGO' }));

    expect(conflicts.length).toBeGreaterThan(0);
    for (const c of conflicts) {
      expect(c.position).toBe(`${flight.callsign} (${flight.role})`);
    }
  });
});

describe('correlateGoNoGoConflicts — gating rules', () => {
  it('returns nothing outside POLLING (IDLE / COMPLETE / ABORTED)', () => {
    const rows = allPendingRows();
    const allNogo = Object.fromEntries(DEFAULT_POLL_CONSOLES.map((c) => [c.id, 'NOGO' as const]));

    for (const phase of ['IDLE', 'COMPLETE', 'ABORTED'] as const) {
      expect(correlateGoNoGoConflicts(rows, { ...polling(allNogo), phase })).toEqual([]);
    }
  });

  it('returns nothing when every console answered GO', () => {
    const rows = allPendingRows();
    const allGo = Object.fromEntries(DEFAULT_POLL_CONSOLES.map((c) => [c.id, 'GO' as const]));

    expect(correlateGoNoGoConflicts(rows, polling(allGo))).toEqual([]);
  });

  it('treats STANDBY and PENDING as not-NO-GO', () => {
    // Only an explicit NO-GO conflicts. A station that has not answered yet, or
    // that has parked on standby, must not paint amber cues on the board.
    const rows = allPendingRows();
    const flight = DEFAULT_POLL_CONSOLES.find((c) => c.id === 'flight');
    if (!flight) throw new Error('flight seat missing from the shipped roster');

    expect(correlateGoNoGoConflicts(rows, polling({ [flight.id]: 'STANDBY' }))).toEqual([]);
    expect(correlateGoNoGoConflicts(rows, polling({ [flight.id]: 'PENDING' }))).toEqual([]);
    expect(correlateGoNoGoConflicts(rows, polling({ [flight.id]: 'NOGO' })).length).toBeGreaterThan(0);
  });

  it('excludes DONE rows — the cue is about steps still ahead', () => {
    const rows = allPendingRows();
    const flight = DEFAULT_POLL_CONSOLES.find((c) => c.id === 'flight');
    if (!flight) throw new Error('flight seat missing from the shipped roster');
    const all = correlateGoNoGoConflicts(rows, polling({ [flight.id]: 'NOGO' }));
    expect(all.length).toBeGreaterThan(0);

    // Marking one conflicted row DONE must drop exactly that one cue.
    const target = all[0];
    const after = correlateGoNoGoConflicts(
      withStatus(rows, target.milestoneId, 'DONE'),
      polling({ [flight.id]: 'NOGO' }),
    );
    expect(after).toHaveLength(all.length - 1);
    expect(after.map((c) => c.milestoneId)).not.toContain(target.milestoneId);
  });

  it('cues ACTIVE and HOLDABLE rows, not just PENDING ones', () => {
    // A step the operator is looking at RIGHT NOW is the one that most needs the
    // cue; restricting to PENDING would hide the sequencer's own next action.
    const rows = allPendingRows();
    const flight = DEFAULT_POLL_CONSOLES.find((c) => c.id === 'flight');
    if (!flight) throw new Error('flight seat missing from the shipped roster');
    const all = correlateGoNoGoConflicts(rows, polling({ [flight.id]: 'NOGO' }));
    const target = DEFAULT_PSLV_SEQUENCE.find((m) => m.id === all[0].milestoneId);
    if (!target) throw new Error(`unknown milestone ${all[0].milestoneId}`);

    for (const status of ['ACTIVE', 'HOLDABLE'] as const) {
      const cued = correlateGoNoGoConflicts(
        withStatus(rows, target.id, status),
        polling({ [flight.id]: 'NOGO' }),
      );
      expect(cued.map((c) => c.milestoneId)).toContain(target.id);
    }
  });

  it('matches owner against callsign as well as id, case-insensitively', () => {
    // Owner strings are authored by hand, so casing is not guaranteed to match
    // the poll store's lower-cased key space. Both spellings must resolve.
    const rows = allPendingRows();
    const ttc = DEFAULT_POLL_CONSOLES.find((c) => c.id === 'ttc');
    if (!ttc) throw new Error('ttc seat missing from the shipped roster');
    /** Re-case ONLY the one row the TTC seat owns, so the count stays 1. */
    const cueCount = (owner: string): number => {
      const tweaked = rows.map((r) =>
        r.milestone.owner === 'TTC' ? { ...r, milestone: { ...r.milestone, owner } } : r,
      );
      return correlateGoNoGoConflicts(tweaked, polling({ [ttc.id]: 'NOGO' })).length;
    };

    expect(cueCount('TTC')).toBe(1);
    expect(cueCount('ttc')).toBe(1);
    expect(cueCount('Ttc')).toBe(1);
  });

  it('does not mutate its inputs', () => {
    // The panel calls this on every render of the sequencer; a sorted-in-place
    // row array would reorder the board under the operator's cursor.
    const rows = allPendingRows();
    const order = rows.map((r) => r.milestone.id);
    const answers = { flight: 'NOGO' } as const;

    correlateGoNoGoConflicts(rows, polling(answers));

    expect(rows.map((r) => r.milestone.id)).toEqual(order);
  });

  it('is stable across repeat calls (pure — no hidden round-robin state)', () => {
    const rows = allPendingRows();
    const answers = Object.fromEntries(DEFAULT_POLL_CONSOLES.map((c) => [c.id, 'NOGO' as const]));

    const first: GoNoGoConflict[] = correlateGoNoGoConflicts(rows, polling(answers));
    const second = correlateGoNoGoConflicts(rows, polling(answers));

    expect(second).toEqual(first);
  });

  it('returns conflicts in board row order, one per row', () => {
    // The panel keys the cue dot off `milestoneId`; a duplicate would render two
    // dots on one row and a reordering would make dots jump as the board scrolls.
    const rows = allPendingRows();
    const allNogo = Object.fromEntries(DEFAULT_POLL_CONSOLES.map((c) => [c.id, 'NOGO' as const]));

    const conflicts = correlateGoNoGoConflicts(rows, polling(allNogo));
    const ids = conflicts.map((c) => c.milestoneId);

    expect(new Set(ids).size).toBe(ids.length);
    const rowOrder = rows.map((r) => r.milestone.id);
    expect(ids).toEqual(rowOrder.filter((id) => ids.includes(id)));
  });

  it('handles an empty board and an empty roster without throwing', () => {
    expect(correlateGoNoGoConflicts([], polling({}))).toEqual([]);
    const noConsoles: Pick<PollState, 'phase' | 'consoles' | 'responses'> = {
      phase: 'POLLING',
      consoles: [] as PollConsole[],
      responses: {},
    };
    expect(correlateGoNoGoConflicts(allPendingRows(), noConsoles)).toEqual([]);
  });
});
