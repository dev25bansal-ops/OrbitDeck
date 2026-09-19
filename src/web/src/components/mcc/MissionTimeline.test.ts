/**
 * W6B (2026-09-19): MissionTimeline click-to-seek wiring tests.
 *
 * This repo render-tests nothing (every component test is a pure logic/math
 * suite), so per the fleet convention these cover the PURE seek wiring the
 * MissionTimeline click handlers are built on:
 *   - nearestHistoryIndex  (binary search over the 1 Hz bounded history)
 *   - seekTargetFromClick   (clicked MET time → SEEK frame index or honest
 *                            OUT_OF_BUFFER — the never-fake-seek contract)
 * plus the x→t inverse used by the axis handler.
 */
import { describe, it, expect } from 'vitest';
import {
  nearestHistoryIndex,
  seekTargetFromClick,
  xToTime,
  timeToX,
  formatMetClock,
} from './timelineMath';

// ── fixtures ────────────────────────────────────────────────────────────────

/** 1 Hz history frames: T+10s … T+129s (120 frames, the store's HISTORY_CAP). */
const frames = (startSec: number, count: number, stepSec = 1) =>
  Array.from({ length: count }, (_, i) => ({ timeSec: startSec + i * stepSec }));

const samples = (ms: number[]) => ms.map((tMs) => ({ tMs }));

// ── nearestHistoryIndex ─────────────────────────────────────────────────────

describe('nearestHistoryIndex (binary search, clamped)', () => {
  it('returns -1 for an empty sample set', () => {
    expect(nearestHistoryIndex([], 5000)).toBe(-1);
  });

  it('returns -1 for a non-finite target (NaN/Infinity guards)', () => {
    const s = samples([0, 1000, 2000]);
    expect(nearestHistoryIndex(s, Number.NaN)).toBe(-1);
    expect(nearestHistoryIndex(s, Number.POSITIVE_INFINITY)).toBe(-1);
  });

  it('finds an exact hit', () => {
    const s = samples([10_000, 11_000, 12_000, 13_000]);
    expect(nearestHistoryIndex(s, 12_000)).toBe(2);
  });

  it('picks the nearest frame by ms distance (previous closer)', () => {
    const s = samples([10_000, 11_000, 12_000]);
    expect(nearestHistoryIndex(s, 10_200)).toBe(0);
  });

  it('picks the nearest frame by ms distance (next closer)', () => {
    const s = samples([10_000, 11_000, 12_000]);
    expect(nearestHistoryIndex(s, 10_800)).toBe(1);
  });

  it('breaks exact-midpoint ties toward the earlier frame', () => {
    const s = samples([10_000, 12_000]);
    expect(nearestHistoryIndex(s, 11_000)).toBe(0);
  });

  it('clamps low: target below every frame → index 0', () => {
    const s = samples([10_000, 11_000, 12_000]);
    expect(nearestHistoryIndex(s, -50_000)).toBe(0);
  });

  it('clamps high: target above every frame → last index', () => {
    const s = samples([10_000, 11_000, 12_000]);
    expect(nearestHistoryIndex(s, 999_000)).toBe(2);
  });

  it('handles a single-sample history', () => {
    const s = samples([42_000]);
    expect(nearestHistoryIndex(s, 0)).toBe(0);
    expect(nearestHistoryIndex(s, 42_000)).toBe(0);
    expect(nearestHistoryIndex(s, 1e9)).toBe(0);
  });

  it('searches a full buffer consistently (linear-scan cross-check)', () => {
    const s = samples([0, 500, 1000, 1500, 2000, 3000, 50_000, 50_001, 90_000]);
    const first = s[0]?.tMs ?? 0;
    for (const t of [-1, 0, 249, 251, 999, 2500, 49_999, 50_000, 50_000.5, 70_000, 1e6]) {
      const got = nearestHistoryIndex(s, t);
      // Linear scan with strict `<` keeps the FIRST (earliest) minimum — the
      // same tie-break contract the binary search documents.
      const best = s.reduce(
        (acc, cur, i) => {
          const d = Math.abs(cur.tMs - t);
          return d < acc.d ? { i, d } : acc;
        },
        { i: 0, d: Math.abs(first - t) },
      );
      expect(got).toBe(best.i);
    }
  });
});

// ── seekTargetFromClick ─────────────────────────────────────────────────────

describe('seekTargetFromClick (click MET-s → history frame or OUT_OF_BUFFER)', () => {
  it('empty history → OUT_OF_BUFFER, index -1, never a fake-seek', () => {
    const r = seekTargetFromClick(50, []);
    expect(r.outcome).toBe('OUT_OF_BUFFER');
    expect(r.index).toBe(-1);
    expect(r.targetMs).toBe(50_000);
  });

  it('non-finite click time → OUT_OF_BUFFER (garbage-in guard)', () => {
    const r = seekTargetFromClick(Number.NaN, frames(0, 10));
    expect(r.outcome).toBe('OUT_OF_BUFFER');
    expect(r.index).toBe(-1);
  });

  it('exact hit on a buffered frame → SEEK that index', () => {
    const h = frames(10, 120); // T+10s … T+129s
    const r = seekTargetFromClick(64, h);
    expect(r).toMatchObject({ outcome: 'SEEK', index: 54, snappedMs: 64_000 });
  });

  it('between frames → SEEK the nearest by ms', () => {
    const h = frames(0, 10); // T+0s … T+9s
    expect(seekTargetFromClick(2.3, h).index).toBe(2);
    expect(seekTargetFromClick(2.8, h).index).toBe(3);
  });

  it('boundary: exactly the FIRST frame time → SEEK index 0', () => {
    const h = frames(10, 120);
    const r = seekTargetFromClick(10, h);
    expect(r).toMatchObject({ outcome: 'SEEK', index: 0, snappedMs: 10_000 });
  });

  it('boundary: exactly the LAST frame time → SEEK last index', () => {
    const h = frames(10, 120); // last frame T+129s
    const r = seekTargetFromClick(129, h);
    expect(r).toMatchObject({ outcome: 'SEEK', index: 119, snappedMs: 129_000 });
  });

  it('1 ms before the first frame → OUT_OF_BUFFER (no clamp-seek lies)', () => {
    const h = frames(10, 120);
    const r = seekTargetFromClick(9.999, h);
    expect(r.outcome).toBe('OUT_OF_BUFFER');
    expect(r.index).toBe(-1);
  });

  it('1 ms after the last frame → OUT_OF_BUFFER (the live edge is the cap)', () => {
    const h = frames(10, 120);
    const r = seekTargetFromClick(129.001, h);
    expect(r.outcome).toBe('OUT_OF_BUFFER');
    expect(r.index).toBe(-1);
  });

  it('pre-launch click (negative MET) with post-liftoff-only history → OUT_OF_BUFFER', () => {
    const h = frames(0, 60); // T+0s … T+59s
    const r = seekTargetFromClick(-300, h);
    expect(r).toMatchObject({ outcome: 'OUT_OF_BUFFER', index: -1, targetMs: -300_000 });
  });

  it('single-frame history: only its exact time is seekable', () => {
    const h = [{ timeSec: 42 }];
    expect(seekTargetFromClick(42, h)).toMatchObject({ outcome: 'SEEK', index: 0 });
    expect(seekTargetFromClick(42.5, h).outcome).toBe('OUT_OF_BUFFER');
  });

  it('fractional frame stamps survive the ms round-trip (tie → earlier)', () => {
    const h = [{ timeSec: 10.25 }, { timeSec: 11.75 }, { timeSec: 13.5 }];
    // 11.0 s sits exactly 750 ms from both neighbours → tie-break to the earlier frame.
    expect(seekTargetFromClick(11.0, h)).toMatchObject({ outcome: 'SEEK', index: 0, snappedMs: 10_250 });
    expect(seekTargetFromClick(11.75, h)).toMatchObject({ outcome: 'SEEK', index: 1, snappedMs: 11_750 });
    expect(seekTargetFromClick(13.0, h).index).toBe(2);
  });
});

// ── axis inverse + flash label (support for the click handler) ──────────────

describe('xToTime / formatMetClock (axis handler support)', () => {
  it('inverts timeToX across the window', () => {
    const min = -900;
    const max = 7200;
    const w = 800;
    for (const t of [-900, -450, 0, 1800, 7200]) {
      const x = timeToX(t, min, max, w);
      expect(xToTime(x, min, max, w)).toBeCloseTo(t, 6);
    }
  });

  it('clamps outside the plot column to the window edges', () => {
    expect(xToTime(-50, 0, 3600, 100)).toBe(0);
    expect(xToTime(150, 0, 3600, 100)).toBe(3600);
  });

  it('formats signed MET as T±HH:MM:SS for the flash chip', () => {
    expect(formatMetClock(0)).toBe('T+00:00:00');
    expect(formatMetClock(150)).toBe('T+00:02:30');
    expect(formatMetClock(3_723)).toBe('T+01:02:03');
    expect(formatMetClock(-900)).toBe('T-00:15:00');
  });
});
