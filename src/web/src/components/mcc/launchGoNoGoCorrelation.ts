/**
 * W59 — GO/NO-GO poll correlation extracted out of LaunchSequencer.tsx.
 *
 * WHY THIS FILE EXISTS: `correlateGoNoGoConflicts` and its `GoNoGoConflict`
 * shape are a PURE derivation over two plain data structures (`MilestoneViewRow[]`
 * and a `Pick<PollState, …>`). They use no React, no JSX and no component state,
 * yet living inside the component `.tsx` made every W54-M6 tweak to the launch
 * panel a Fast Refresh full-reload of that chunk
 * (`react/only-export-components`). Moving them here keeps the correlation rule
 * — and its long "why only 4 of 21 rows are cueable" rationale — next to the
 * one thing it reasons about (`launchSequence`'s view rows) without the
 * component module exporting anything but components.
 *
 * It imports only types from `launchSequence`/`pollSequencer`, so this stays a
 * leaf `.ts` module with no runtime import of the component and no cycle.
 * The body below is the original implementation, verbatim.
 */

import type { PollConsole, PollState } from '../../state/pollSequencer';
import type { MilestoneViewRow } from './launchSequence';

/**
 * One correlation cue: a not-yet-DONE sequencer step whose owning station is
 * NO-GO in the active GO/NO-GO poll. The panel renders an amber pulse dot
 * with a tooltip naming the conflicting position.
 */
export interface GoNoGoConflict {
  /** Milestone id (rows are keyed by it). */
  milestoneId: string;
  /** Human position label — "CALLSIGN (Role)" — for the tooltip. */
  position: string;
}

/**
 * Pure derivation (W54-M6): which of the board's rows conflict with a NO-GO
 * answer in the live poll. Read-only wiring — the sequencer never actuates
 * the poll. Rules:
 * - Only while the poll is POLLING. IDLE / COMPLETE / ABORTED → [] (COMPLETE
 *   means every NO-GO was cleared; the panel's own banner covers the hold).
 * - A row conflicts when its milestone.owner matches (case-insensitively)
 *   the NO-GO console's id OR callsign. K3-31 measured this against the two
 *   shipped rosters (`DEFAULT_PSLV_SEQUENCE` × `DEFAULT_POLL_CONSOLES`, the
 *   six `CONSOLE_POSITIONS` seats lower-cased): exactly 2 of the 10 owner
 *   strings have a seat — FLIGHT (id `flight`, 3 rows) and TTC (id `ttc`,
 *   1 row) — so 4 of the 21 rows are cueable. The other 8 owners (RANGE,
 *   STAGE1-4, GUID, POWER, LEOP) are disjoint BY DESIGN, not a missed match:
 *   the poll never canvasses those stations, so they have no NO-GO answer to
 *   conflict with. Do NOT "repair" this with an owner→console lookup table —
 *   it would assert a correlation the round never asked about. The overlap is
 *   pinned against the real roster (not a 2-entry test fixture) by
 *   `correlateGoNoGoConflicts` on production consoles below, so a rename on
 *   either side fails a test instead of silently shrinking the cueable set.
 * - DONE rows are excluded: the cue is about steps still ahead.
 */
export function correlateGoNoGoConflicts(
  rows: readonly MilestoneViewRow[],
  poll: Pick<PollState, 'phase' | 'consoles' | 'responses'>,
): GoNoGoConflict[] {
  if (poll.phase !== 'POLLING') return [];
  const nogo = poll.consoles.filter((c) => poll.responses[c.id] === 'NOGO');
  if (nogo.length === 0) return [];
  const byOwner = new Map<string, PollConsole>();
  for (const c of nogo) {
    byOwner.set(c.id.toUpperCase(), c);
    byOwner.set(c.callsign.toUpperCase(), c);
  }
  const conflicts: GoNoGoConflict[] = [];
  for (const row of rows) {
    if (row.status === 'DONE') continue;
    const c = byOwner.get(row.milestone.owner.toUpperCase());
    if (c === undefined) continue;
    conflicts.push({ milestoneId: row.milestone.id, position: `${c.callsign} (${c.role})` });
  }
  return conflicts;
}