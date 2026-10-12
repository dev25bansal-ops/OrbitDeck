/**
 * W59 (2026-10-05): ownedSweepClock suite — the D-41 sweep-epoch ownership rule.
 *
 * Pure by construction (no refs, no canvas, no React), so this runs in a plain
 * node environment with no jsdom and no fake timers. `reseedSweepClock` decides
 * WHEN the StripChart write head's paper origin is thrown away and re-pinned
 * from a newly selected trace's oldest sample. Getting it wrong costs an
 * operator a chart whose x-axis starts at the previous channel's time, so the
 * whole rule is pinned here — including the transitions that MUST NOT reseed
 * (a 1 Hz version bump, secondary overlays, window-zoom changes) and the
 * identity guarantee that lets the caller skip a re-render.
 */
import { describe, expect, it } from 'vitest';
import {
  reseedSweepClock,
  type OwnedSweepClock,
} from './ownedSweepClock';
import {
  advanceSweepClock,
  SWEEP_RESTART_BACK_MS,
  type SweepClock,
} from './stripMath';

const clock = (epochMs: number, latestMs: number): SweepClock => ({ epochMs, latestMs });

describe('reseedSweepClock — first ownership', () => {
  it('a cold recorder (prev === null) adopts the owner with a NULL clock', () => {
    const next = reseedSweepClock(null, 'eps-bus-v');
    expect(next).toEqual({ ownerId: 'eps-bus-v', clock: null });
  });

  it('never seeds an epoch itself — the next frame re-pins from that channel', () => {
    // The rule is "clear", not "compute": reseedSweepClock has no samples to
    // compute an epoch from, so handing back a clock here would pin the head
    // to a value derived from the wrong channel.
    expect(reseedSweepClock(null, 'ch-a').clock).toBeNull();
  });
});

describe('reseedSweepClock — same owner keeps its epoch', () => {
  it('returns the SAME reference when the owner is unchanged (identity holds)', () => {
    const prev: OwnedSweepClock = { ownerId: 'ch-a', clock: clock(1000, 5000) };
    const next = reseedSweepClock(prev, 'ch-a');
    // Reference equality, not just structural: the painting loop uses this to
    // decide whether it has to re-pin the paper, and a fresh-but-equal object
    // would make every frame look like an owner change.
    expect(next).toBe(prev);
  });

  it('survives a 1 Hz version bump without losing the epoch', () => {
    const prev: OwnedSweepClock = { ownerId: 'ch-a', clock: clock(1000, 5000) };
    expect(reseedSweepClock(prev, 'ch-a').clock).toEqual(clock(1000, 5000));
  });

  it('tolerates a null clock on the same owner (idle recorder stays idle)', () => {
    const prev: OwnedSweepClock = { ownerId: 'ch-a', clock: null };
    const next = reseedSweepClock(prev, 'ch-a');
    expect(next).toBe(prev);
    expect(next.clock).toBeNull();
  });
});

describe('reseedSweepClock — owner change clears the epoch', () => {
  it('a new primary channel resets the clock to null, never to the old epoch', () => {
    const prev: OwnedSweepClock = { ownerId: 'ch-a', clock: clock(1000, 5000) };
    const next = reseedSweepClock(prev, 'ch-b');
    expect(next).toEqual({ ownerId: 'ch-b', clock: null });
    expect(next).not.toBe(prev);
  });

  it('switching A→B→A clears on BOTH hops', () => {
    const a1 = reseedSweepClock(null, 'ch-a');
    const b = reseedSweepClock(a1, 'ch-b');
    const a2 = reseedSweepClock(b, 'ch-a');
    // A→B clears; returning to A must clear again, because the recorder now
    // holds B's samples, not A's — the same paper origin would be wrong.
    expect(a1.clock).toBeNull();
    expect(b.clock).toBeNull();
    expect(a2.clock).toBeNull();
    expect(a2.ownerId).toBe('ch-a');
  });

  it('compares ids exactly: case and surrounding whitespace both make a NEW owner', () => {
    const prev: OwnedSweepClock = { ownerId: 'ch-a', clock: clock(1000, 5000) };
    // The registry normalises console POSITIONS upstream, but a channel id is
    // compared with ===. Documented here so a future normalisation is a
    // deliberate, test-visible change rather than an accident — and, more
    // importantly, so nobody later assumes `'ch-a '` is the same trace and
    // keeps a stale paper origin across the switch.
    expect(reseedSweepClock(prev, 'CH-A').clock).toBeNull();
    expect(reseedSweepClock(prev, 'ch-a ').clock).toBeNull();
    expect(reseedSweepClock(prev, ' ch-a').clock).toBeNull();
    expect(reseedSweepClock(prev, 'ch-a').clock).toEqual(clock(1000, 5000));
  });

  it('an empty-string owner is still an owner (the rule does no validation)', () => {
    const prev: OwnedSweepClock = { ownerId: 'ch-a', clock: clock(1000, 5000) };
    expect(reseedSweepClock(prev, '')).toEqual({ ownerId: '', clock: null });
    expect(reseedSweepClock({ ownerId: '', clock: clock(1, 2) }, '').clock).toEqual(clock(1, 2));
  });
});

// ── the rule in situ: ownership × advanceSweepClock ─────────────────────────
//
// reseedSweepClock decides WHEN the epoch is discarded; advanceSweepClock
// decides what the epoch then becomes. These pin the composed behaviour that
// D-41 actually describes: a newly selected trace's x-axis starts at ITS
// oldest sample, not at the previous channel's.

describe('reseedSweepClock + advanceSweepClock — D-41 end to end', () => {
  const samplesAt = (...tMs: number[]): { tMs: number; value: number }[] =>
    tMs.map((t, i) => ({ tMs: t, value: i }));

  it('a newly selected trace re-pins its x-axis from its OWN oldest sample', () => {
    // Channel A ran 0 → 60 s; the operator switches to B, whose window starts
    // at 900 s. Pre-fix the head stayed at A's epoch, so B's chart opened
    // showing 900 s crammed against the right edge with 900 s of blank paper.
    let owned: OwnedSweepClock | null = reseedSweepClock(null, 'ch-a');
    owned = { ...owned!, clock: advanceSweepClock(owned!.clock, samplesAt(0, 30_000, 60_000))! };
    expect(owned.clock).toEqual(clock(0, 60_000));

    owned = reseedSweepClock(owned, 'ch-b');
    // The reseed alone clears; the next paint pass re-pins.
    expect(owned.clock).toBeNull();
    owned = { ...owned, clock: advanceSweepClock(owned.clock, samplesAt(900_000, 930_000, 960_000))! };
    expect(owned.clock).toEqual(clock(900_000, 960_000));
  });

  it('stays pinned across the sliding-history window (epoch never creeps forward)', () => {
    // The D-41 root cause: deriving the epoch from samples[0] per frame makes
    // it walk forward forever once history slides past one window.
    let owned: OwnedSweepClock | null = reseedSweepClock(null, 'ch-a');
    owned = { ...owned!, clock: advanceSweepClock(null, samplesAt(0, 1000))! };
    const epoch0 = owned.clock!.epochMs;
    for (let t = 2000; t <= 60_000; t += 1000) {
      const window = samplesAt(t - 2000, t - 1000, t);
      owned = { ...owned, clock: advanceSweepClock(owned.clock, window)! };
      expect(owned.clock!.epochMs).toBe(epoch0);
      expect(owned.clock!.latestMs).toBe(t);
    }
  });

  it('a mission restart (backward jump past SWEEP_RESTART_BACK_MS) re-pins', () => {
    const owned0: OwnedSweepClock = { ownerId: 'ch-a', clock: clock(0, 60_000) };
    // Same owner: reseedSweepClock keeps the record, and the RESTART is caught
    // downstream by advanceSweepClock rather than by an ownership change.
    const kept = reseedSweepClock(owned0, 'ch-a');
    expect(kept.clock).toEqual(clock(0, 60_000));
    const respun = advanceSweepClock(kept.clock, samplesAt(100, 200));
    expect(respun).toEqual(clock(100, 200));
  });

  it('feed jitter (a backward step within SWEEP_RESTART_BACK_MS) does NOT re-pin', () => {
    const prev = clock(0, 60_000);
    const jitter = 60_000 - (SWEEP_RESTART_BACK_MS - 1);
    const next = advanceSweepClock(prev, samplesAt(jitter - 1000, jitter));
    expect(next).toEqual({ epochMs: 0, latestMs: jitter });
  });

  it('an empty feed clears the clock and the next owner change is still detected', () => {
    const owned: OwnedSweepClock = { ownerId: 'ch-a', clock: clock(0, 60_000) };
    const cleared = advanceSweepClock(owned.clock, []);
    expect(cleared).toBeNull();
    // Ownership survives the clear, so re-selecting the SAME channel must not
    // be mistaken for a new one.
    const afterEmpty = reseedSweepClock(owned, 'ch-a');
    expect(afterEmpty.clock).toEqual(clock(0, 60_000));
    expect(reseedSweepClock(owned, 'ch-b').clock).toBeNull();
  });
});