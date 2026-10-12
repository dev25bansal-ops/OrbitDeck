/**
 * W59 — the sweep-epoch ownership rule extracted out of TrendRecorder.tsx.
 *
 * WHY THIS FILE EXISTS: `reseedSweepClock` is a PURE function of
 * (OwnedSweepClock | null, ownerId) — no refs, no canvas, no React. That is
 * precisely why D-41 was able to test it in jsdom where the 2d context is
 * unavailable, and precisely why it did not belong in the component `.tsx`:
 * exporting it from there tripped `react/only-export-components`, and the cost
 * of that trip is a full reload of the trend-recorder chunk on every edit
 * instead of a Fast Refresh patch.
 *
 * `OwnedSweepClock` moves with it — the rule and the shape it consumes are one
 * contract, and leaving the shape behind would split that contract across two
 * files for no benefit.
 *
 * `tests/unit/trendRecorder.test.ts` imports `reseedSweepClock` from
 * '../../src/components/mcc/TrendRecorder', so both symbols are re-exported
 * from that module and every existing path keeps working.
 */
import type { SweepClock } from './stripMath';

/** Sweep-epoch state, tagged with the primary channel that owns it. */
export interface OwnedSweepClock {
  readonly ownerId: string;
  readonly clock: SweepClock | null;
}

/**
 * D-41: the sweep epoch belongs to the PRIMARY channel. The painting loop
 * lives in a `[]`-deps effect, so a clock seeded at mount was never reseeded:
 * a newly selected trace inherited the previous channel's epoch and its
 * x-axis started at the wrong time. This is the whole reseed rule — a new
 * owner clears the epoch (the next frame re-pins it from that channel's
 * oldest sample), while the 1 Hz version bumps, the secondary overlays and a
 * window-zoom change keep it. Pure (no refs, no canvas) so it is testable in
 * jsdom, where the 2d context is unavailable.
 */
export function reseedSweepClock(
  prev: OwnedSweepClock | null,
  ownerId: string,
): OwnedSweepClock {
  if (prev !== null && prev.ownerId === ownerId) return prev;
  return { ownerId, clock: null };
}