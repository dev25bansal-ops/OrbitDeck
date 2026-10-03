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
 *
 * W6C (2026-09-19): extended with the pure REV-lane math behind the fifth
 * lane — buildRevSegments() revolution-boundary detection on synthetic
 * sinusoidal ground tracks (same repo convention: logic tests, no render).
 *
 * A03 audit (2026-09-19, b04): extended with the MAJOR-3 axis-unification
 * helpers (resolveLiftoffEpochMs / twinAxisOffsetSec / axisToTwinSec /
 * twinSecToAxis — the clock-MET ↔ twin-seconds click conversion), the
 * NIT-10 laneY unknown-lane failure mode and the NIT-11 padded tick labels.
 */
import { describe, it, expect } from 'vitest';
import type { GroundTrackSample } from '../../utils/passLut';
import {
  axisToTwinSec,
  autoWindow,
  buildRevSegments,
  extendTimeline,
  laneY,
  nearestHistoryIndex,
  resolveLiftoffEpochMs,
  seekFlashText,
  seekTargetFromClick,
  selectLanes,
  signedNowSeconds,
  twinAxisOffsetSec,
  twinSecToAxis,
  visibleSegments,
  xToTime,
  timeToX,
  formatMetClock,
  formatTickLabel,
  LANE_ORDER,
  LANE_ORDER_WITH_REV,
  type HoldMarker,
  type Timeline,
  type TimelineLane,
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

// ── W6C: buildRevSegments (REV lane — one bar per orbital revolution) ───────

const MET0_MS = 1_758_000_000_000; // arbitrary fixed liftoff epoch ms
const ORBIT_S = 5_700; // 95-min LEO period
const SPR = 120; // samples per revolution (1 Hz-ish dense sampling)

/**
 * Synthetic sinusoidal sub-satellite track: lat = 53°·sin(2π·t/T), i.e. an
 * inclined LEO ground track with EXACTLY one ascending equator crossing per
 * period. Samples land on multiples of T/SPR; lat is clamped to exact 0 at
 * the nodes so floating-point sin() noise can't fake or hide a boundary.
 */
function sinusTrack(
  revs: number,
  opts: { startMs?: number; lonWrapNoise?: boolean } = {},
): GroundTrackSample[] {
  const startMs = opts.startMs ?? MET0_MS;
  const dtMs = (ORBIT_S * 1000) / SPR;
  const n = Math.round(revs * SPR) + 1;
  return Array.from({ length: n }, (_, i) => {
    let lat = 53 * Math.sin((2 * Math.PI * i) / SPR);
    if (Math.abs(lat) < 1e-9) lat = 0;
    const lonDeg = opts.lonWrapNoise
      ? i % 2 === 0
        ? 179.9
        : -179.9 // ±359.8° sample-to-sample jumps: antimeridian/polar chaos
      : ((i * 7.3) % 360) - 180;
    return { tMs: startMs + i * dtMs, latDeg: lat, lonDeg };
  });
}

const revs = (track: GroundTrackSample[]) => buildRevSegments(track, MET0_MS);

describe('buildRevSegments (W6C REV lane)', () => {
  it('splits a 3-revolution sinusoidal track into exactly 3 segments', () => {
    const segs = revs(sinusTrack(3));
    expect(segs).toHaveLength(3);
    expect(segs.map((s) => s.label)).toEqual(['REV 1', 'REV 2', 'REV 3']);
    expect(segs.map((s) => s.id)).toEqual(['rev-1', 'rev-2', 'rev-3']);
    for (const s of segs) {
      expect(s.lane).toBe('REV');
      expect(s.kind).toBe('rev');
      expect(s.endS).not.toBeNull();
    }
  });

  it('maps tMs onto signed MET seconds relative to met0Ms (like other lanes)', () => {
    const segs = revs(sinusTrack(3));
    expect(segs[0]?.startS).toBe(0);
    expect(segs[0]?.endS).toBe(5_700);
    expect(segs[1]?.startS).toBe(5_700);
    expect(segs[1]?.endS).toBe(11_400);
    expect(segs[2]?.startS).toBe(11_400);
    expect(segs[2]?.endS).toBe(17_100);
  });

  it('interpolates the boundary between the bracketing samples (lat = 0)', () => {
    const track: GroundTrackSample[] = [
      { tMs: 0, latDeg: -30, lonDeg: 10 },
      { tMs: 1_000, latDeg: 30, lonDeg: 9 },
    ];
    const segs = buildRevSegments(track, 0);
    // Crossing lands at t=500 ms; the 500 ms tail is a partial REV 2.
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ startS: 0, endS: 0.5, label: 'REV 1' });
    expect(segs[1]).toMatchObject({ startS: 0.5, endS: 1, label: 'REV 2' });
  });

  it('is ordered, contiguous and never overlapping across 5 revolutions', () => {
    const segs = revs(sinusTrack(5));
    expect(segs.length).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!;
      expect((s.endS ?? s.startS)).toBeGreaterThan(s.startS);
      if (i > 0) {
        const prev = segs[i - 1]!;
        expect(s.startS).toBeGreaterThanOrEqual(prev.startS);
        expect(s.startS).toBe(prev.endS); // contiguous: next rev starts where this ends
      }
    }
  });

  it('keeps a trailing partial revolution as its own segment', () => {
    const segs = revs(sinusTrack(2.5));
    expect(segs).toHaveLength(3);
    expect(segs[2]?.label).toBe('REV 3');
    expect(segs[2]?.startS).toBe(11_400);
    expect(segs[2]?.endS).toBe(14_250); // half a period of real, unfinished coverage
  });

  it('ignores antimeridian/polar longitude wrap noise (lat-only detection)', () => {
    // Same 3-rev track, but lonDeg flips ±179.9° every sample: a wrap-jump
    // detector would explode into dozens of false "revolutions".
    const segs = revs(sinusTrack(3, { lonWrapNoise: true }));
    expect(segs).toHaveLength(3);
    expect(segs.map((s) => s.endS)).toEqual([5_700, 11_400, 17_100]);
  });

  it('returns [] for empty or single-sample input', () => {
    expect(revs([])).toEqual([]);
    expect(revs([{ tMs: MET0_MS, latDeg: 0, lonDeg: 0 }])).toEqual([]);
  });

  it('returns [] when met0Ms is non-finite (no honest placement exists)', () => {
    const track = sinusTrack(2);
    expect(buildRevSegments(track, Number.NaN)).toEqual([]);
    expect(buildRevSegments(track, Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it('drops non-finite samples and sorts unsorted input', () => {
    const track = sinusTrack(3);
    const dirty: GroundTrackSample[] = [
      { tMs: MET0_MS + 123_456, latDeg: Number.NaN, lonDeg: 0 },
      { tMs: Number.NaN, latDeg: 12, lonDeg: 0 },
      ...track.slice().reverse(), // descending order
    ];
    expect(buildRevSegments(dirty, MET0_MS)).toEqual(revs(track));
  });

  it('treats a never-crossing (all-northern) track as one open revolution', () => {
    const track = sinusTrack(2).map((s) => ({ ...s, latDeg: Math.abs(s.latDeg) + 5 }));
    const segs = revs(track);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ startS: 0, endS: 2 * ORBIT_S, label: 'REV 1' });
  });

  it('supports pre-liftoff tracks (negative MET seconds)', () => {
    const track = sinusTrack(2, { startMs: MET0_MS - 2 * ORBIT_S * 1000 });
    const segs = revs(track);
    expect(segs).toHaveLength(2);
    expect(segs[0]?.startS).toBe(-11_400);
    expect(segs[1]?.endS).toBe(0);
  });

  it('keeps the base LANE_ORDER 4-lane and appends REV only in the WITH_REV order', () => {
    expect(LANE_ORDER).toEqual(['LAUNCH', 'LEOP', 'OPS', 'GS']);
    expect(LANE_ORDER_WITH_REV).toEqual(['LAUNCH', 'LEOP', 'OPS', 'GS', 'REV']);
  });
});

// ── A03 MAJOR-3: axis unification — clock-MET ↔ twin-seconds ────────────────

const TWIN_START = 1_000_000; // twin boot epoch ms
const LIFTOFF = 1_600_000; // clock liftoff epoch ms (600 s after twin start)

describe('resolveLiftoffEpochMs (single axis anchor)', () => {
  it('cold clock (no liftoff armed) falls back to the twin-start epoch', () => {
    expect(
      resolveLiftoffEpochMs(
        { liftoffAtMs: null, liftoffReached: false, holdOffsetS: 0 },
        TWIN_START,
      ),
    ).toBe(TWIN_START);
    expect(
      resolveLiftoffEpochMs(
        { liftoffAtMs: Number.NaN, liftoffReached: false, holdOffsetS: 30 },
        TWIN_START,
      ),
    ).toBe(TWIN_START);
  });

  it('pre-rollover: planned liftoff shifted by COMPLETED holds', () => {
    expect(
      resolveLiftoffEpochMs(
        { liftoffAtMs: LIFTOFF, liftoffReached: false, holdOffsetS: 45 },
        TWIN_START,
      ),
    ).toBe(LIFTOFF + 45_000);
  });

  it('post-rollover: actual liftoff used RAW — post-liftoff holdOffsetS must NOT shift it', () => {
    // The rollover/markLiftoff pins liftoffAtMs to the actual instant; any
    // holdOffsetS visible afterwards is POST-liftoff hold time.
    expect(
      resolveLiftoffEpochMs(
        { liftoffAtMs: LIFTOFF, liftoffReached: true, holdOffsetS: 120 },
        TWIN_START,
      ),
    ).toBe(LIFTOFF);
  });
});

describe('twinAxisOffsetSec / axisToTwinSec / twinSecToAxis (click conversion)', () => {
  it('offset is the wall gap between axis anchor and twin start', () => {
    expect(twinAxisOffsetSec(LIFTOFF, TWIN_START)).toBe(600);
  });

  it('non-finite epochs degrade to identity (axis already twin time)', () => {
    expect(twinAxisOffsetSec(Number.NaN, TWIN_START)).toBe(0);
    expect(twinAxisOffsetSec(LIFTOFF, Number.POSITIVE_INFINITY)).toBe(0);
    expect(axisToTwinSec(42, Number.NaN, TWIN_START)).toBe(42);
  });

  it('axis click → twin seconds → seekTargetFromClick lands the right frame', () => {
    // History is twin-time frames T+100s…T+219s; the axis is anchored at
    // liftoff = twin start + 600 s. Clicking axis T-450 (= twin 150 s)
    // must land on the twin-150 frame, index 50.
    const h = frames(100, 120);
    const twinS = axisToTwinSec(-450, LIFTOFF, TWIN_START);
    expect(twinS).toBe(150);
    expect(seekTargetFromClick(twinS, h)).toMatchObject({
      outcome: 'SEEK',
      index: 50,
      snappedMs: 150_000,
    });
    // …and the landed frame reads back as axis T-450 for the flash chip.
    expect(twinSecToAxis(150, LIFTOFF, TWIN_START)).toBe(-450);
  });

  it('a pre-liftoff click beyond the live edge is OUT_OF_BUFFER, not a clamp-seek', () => {
    // Buffer ends at twin T+219s; axis 0 (liftoff, 600 s of twin time away
    // from start) converts to twin 600 — strictly past the newest frame.
    const h = frames(100, 120);
    const r = seekTargetFromClick(axisToTwinSec(0, LIFTOFF, TWIN_START), h);
    expect(r).toMatchObject({ outcome: 'OUT_OF_BUFFER', index: -1 });
  });

  it('cold-clock identity: axis time IS twin time (offset 0)', () => {
    const h = frames(10, 120);
    const twinS = axisToTwinSec(64, TWIN_START, TWIN_START);
    expect(twinS).toBe(64);
    expect(seekTargetFromClick(twinS, h)).toMatchObject({ outcome: 'SEEK', index: 54 });
  });

  it('non-finite click time stays NaN (seekTargetFromClick guards it)', () => {
    expect(axisToTwinSec(Number.NaN, LIFTOFF, TWIN_START)).toBeNaN();
    expect(seekTargetFromClick(axisToTwinSec(Number.NaN, LIFTOFF, TWIN_START), frames(0, 5)).outcome).toBe(
      'OUT_OF_BUFFER',
    );
  });

  it('round-trips axis → twin → axis across the buffer', () => {
    for (const t of [-600, -300.5, 0, 137.25, 4300]) {
      expect(twinSecToAxis(axisToTwinSec(t, LIFTOFF, TWIN_START), LIFTOFF, TWIN_START)).toBeCloseTo(
        t,
        9,
      );
    }
  });
});

// ── A03 NIT-10: laneY failure mode ──────────────────────────────────────────

describe('laneY (NIT-10: unknown lanes fail loudly)', () => {
  it('centres the four base lanes (unchanged geometry)', () => {
    expect(laneY('LAUNCH', 120)).toBe(15);
    expect(laneY('LEOP', 120)).toBe(45);
    expect(laneY('OPS', 120)).toBe(75);
    expect(laneY('GS', 120)).toBe(105);
  });

  it('returns -1 (not the LAUNCH row) for lanes outside the base stack', () => {
    expect(laneY('REV', 120)).toBe(-1); // opt-in lane is NOT in the 4-stack
    expect(laneY('NOPE' as TimelineLane, 120)).toBe(-1); // future junk
  });
});

// ── A03 NIT-11: padded tick labels ──────────────────────────────────────────

describe('formatTickLabel (NIT-11: 2-digit hours)', () => {
  it('pads the hour to match the formatMetClock style', () => {
    expect(formatTickLabel(-900)).toBe('T-00:15');
    expect(formatTickLabel(-60)).toBe('T-00:01');
    expect(formatTickLabel(0)).toBe('TLO');
    expect(formatTickLabel(3600)).toBe('T+01:00');
    expect(formatTickLabel(43200)).toBe('T+12:00'); // wide hours unchanged
  });
});

// ── W54-M6: derivations extracted from MissionTimeline.tsx ──────────────────
// Behaviour-neutral moves (the panel's contract is unchanged); pinned here so
// a future regression in the extraction is caught by the pure suite.

const mkHold = (startS: number): HoldMarker => ({
  id: `h${startS}`,
  lane: 'LAUNCH',
  label: 'HOLD',
  fullLabel: 'HOLD',
  startS,
  endS: null,
  kind: 'hold',
  released: false,
  tMs: 0,
});

const mkBase = (tMin: number, tMax: number): Timeline => ({
  segments: [
    { id: 'ms-a', lane: 'LAUNCH', startS: 100, endS: null, kind: 'milestone', label: 'A' },
  ],
  tMin,
  tMax,
});

describe('extendTimeline (W54-M6 hold/REV composition)', () => {
  it('returns the SAME base object when nothing extends it (no holds, no REV)', () => {
    const base = mkBase(-600, 3600);
    expect(extendTimeline(base, [], [])).toBe(base);
  });

  it('widens the window for an outside hold without touching segments', () => {
    const base = mkBase(-600, 3600);
    const out = extendTimeline(base, [mkHold(-700)], []);
    expect(out).toMatchObject({ tMin: -700, tMax: 3600 });
    expect(out.segments).toBe(base.segments);
  });

  it('merges REV bars even when a hold widens the window (W54-A1: the badge must match the render)', () => {
    // This test previously PINNED the defect: it was named "hold extension
    // EARLY-RETURNS: REV bars are NOT merged (original quirk preserved)" and
    // asserted the revs were DROPPED. MissionTimeline.tsx renders
    // `REVS {revSegs.length}` from the UNMERGED array while drawing none of
    // them, so the badge claimed revs the operator could not see. A hold is a
    // WINDOW request; it must not silently drop data the caller passed in.
    const base = mkBase(-600, 3600);
    const rev = [{ id: 'rev-1', lane: 'REV' as TimelineLane, label: 'REV 1', startS: 10_000, endS: 20_000, kind: 'rev' as const }];
    const out = extendTimeline(base, [mkHold(-700)], rev);
    // The hold widens tMin to the hold time, and the rev extends tMax to the
    // rev's end. Both requests are honoured — the hold is a WINDOW request, so
    // it must never shrink the span the segments need.
    expect(out.tMin).toBe(-700);
    expect(out.tMax).toBe(20_000);
    expect(out.segments).toHaveLength(base.segments.length + 1);
    expect(out.segments.map((s) => s.id)).toContain('rev-1');
  });

  it('merges REV bars sorted by startS and re-derives the extent', () => {
    const base = mkBase(0, 1000);
    const rev = [
      { id: 'rev-2', lane: 'REV' as TimelineLane, label: 'REV 2', startS: 5000, endS: 7000, kind: 'rev' as const },
      { id: 'rev-1', lane: 'REV' as TimelineLane, label: 'REV 1', startS: -1000, endS: 300, kind: 'rev' as const },
    ];
    const out = extendTimeline(base, [], rev);
    expect(out.segments.map((s) => s.id)).toEqual(['rev-1', 'ms-a', 'rev-2']);
    expect(out.tMin).toBe(-1000);
    expect(out.tMax).toBe(7000);
  });

  it('widens a degenerate merged span to at least 1 s', () => {
    const base: Timeline = { segments: [], tMin: 0, tMax: 0.5 }; // empty base span
    const rev = [
      { id: 'rev-1', lane: 'REV' as TimelineLane, label: 'REV 1', startS: 0, endS: 0, kind: 'rev' as const },
    ];
    const out = extendTimeline(base, [], rev);
    expect(out.tMax - out.tMin).toBeGreaterThanOrEqual(1);
  });

  it('hold markers inside the base span never trigger the early return', () => {
    const base = mkBase(-600, 3600);
    const rev = [{ id: 'rev-1', lane: 'REV' as TimelineLane, label: 'REV 1', startS: 10_000, endS: 20_000, kind: 'rev' as const }];
    const out = extendTimeline(base, [mkHold(-100)], rev);
    expect(out.segments).toHaveLength(2); // REV merged: hold was inside the span
    expect(out.tMax).toBe(20_000);
  });
});

describe('signedNowSeconds / autoWindow (W54-M6 NOW + AUTO window)', () => {
  it('signedNow: MET once liftoff is in, −T- during countdown, null while cold', () => {
    expect(signedNowSeconds({ liftoffReached: true, metSeconds: 3723, tMinusSeconds: 600 })).toBe(3723);
    expect(signedNowSeconds({ liftoffReached: false, metSeconds: 0, tMinusSeconds: 600 })).toBe(-600);
    expect(signedNowSeconds({ liftoffReached: false, metSeconds: 0, tMinusSeconds: null })).toBeNull();
  });

  it('autoWindow: T-15 min … T+2 h around now; full extent while cold', () => {
    const tl = mkBase(-1800, 5400);
    expect(autoWindow(1200, tl)).toEqual({ min: 300, max: 8400 });
    expect(autoWindow(null, tl)).toEqual({ min: -1800, max: 5400 });
  });

  it('selectLanes: compact is LAUNCH+GS; REV joins only when wired on the full panel', () => {
    expect(selectLanes(true, true)).toEqual(['LAUNCH', 'GS']);
    expect(selectLanes(true, false)).toEqual(['LAUNCH', 'GS']);
    expect(selectLanes(false, false)).toEqual(['LAUNCH', 'LEOP', 'OPS', 'GS']);
    expect(selectLanes(false, true)).toEqual(['LAUNCH', 'LEOP', 'OPS', 'GS', 'REV']);
  });

  it('visibleSegments: lane membership AND window intersection, points inside', () => {
    const tl = mkBase(-600, 3600);
    const segs = [
      tl.segments[0]!, // LAUNCH point at 100
      { id: 'gs-in', lane: 'GS' as TimelineLane, label: 'G', startS: 0, endS: 500, kind: 'pass' as const },
      { id: 'gs-out', lane: 'GS' as TimelineLane, label: 'GOUT', startS: 0, endS: -50, kind: 'pass' as const },
      { id: 'rev-before', lane: 'REV' as TimelineLane, label: 'RB', startS: -5000, endS: -4000, kind: 'rev' as const },
    ];
    const lanes = selectLanes(false, false); // LAUNCH..GS — no REV lane
    const out = visibleSegments(segs, lanes, { min: -10, max: 1000 });
    expect(out.map((s) => s.id)).toEqual(['ms-a', 'gs-in']);
  });
});

describe('seekFlashText (W54-M6 flash chip derivation)', () => {
  it('SEEK prints the landed frame in axis time', () => {
    const res = { outcome: 'SEEK' as const, index: 0, targetMs: 150_000, snappedMs: 150_000 };
    // Identical anchors: axis time IS twin time (offset 0).
    expect(seekFlashText(res, [{ timeSec: 150 }], 1000, 1000)).toBe('SEEK → T+00:02:30');
  });

  it('OUT_OF_BUFFER prints the ACTUAL retained span (NIT-14, no hardcoded cap)', () => {
    const res = { outcome: 'OUT_OF_BUFFER' as const, index: -1, targetMs: 0, snappedMs: 0 };
    const live = [{ timeSec: 10 }, { timeSec: 130 }];
    expect(seekFlashText(res, live, 1000, 1000)).toBe('OUT OF BUFFER (T+00:00:10…T+00:02:10)');
  });

  it('empty history → "no frames" message', () => {
    const res = { outcome: 'OUT_OF_BUFFER' as const, index: -1, targetMs: 0, snappedMs: 0 };
    expect(seekFlashText(res, [], 1000, 1000)).toBe('OUT OF BUFFER (no frames)');
  });
});
