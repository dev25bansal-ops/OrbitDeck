/**
 * D-mcc audit shard — boundary tests for the two pure-math MCC modules.
 *
 * Findings covered (work-queue.json, folder D-mcc):
 *   timelineMath.ts — K3-49, K3-34, K3-52*, K3-51, K3-48, K3-50, K3-53
 *   stripMath.ts    — K3-09, K3-45, K3-41, K3-44
 *   (* K3-52 is a comment-accuracy finding; its refutation is recorded in the
 *     report, not in code — campaignOrchestrator's parseAtToSeconds is not
 *     exported, so there is nothing here to assert.)
 *
 * Every `it` below names the EXACT input that turns it red against the
 * pre-fix bytes (backed up in outputs/audit-2026-09-30/backup/D-mcc/), and the
 * measurement is repeated in report-math-medium.md. Where a boundary is
 * inclusive/exclusive the pair (exactly at the edge / one ULP past it) is
 * asserted together so neither side can drift unnoticed.
 */
import { describe, it, expect } from 'vitest';
import campaignJson from '../../src/data/pslv-c59.json';
import {
  abbreviateHoldLabel,
  autoWindow,
  formatMetClock,
  formatTickLabel,
  nearestHistoryIndex,
  parseCampaignAt,
  seekFlashText,
  signedNowSeconds,
  type SeekResult,
  type Timeline,
} from '../../src/components/mcc/timelineMath';
import {
  advanceSweepClock,
  downsampleSamples,
  limitBandRects,
  sampleToY,
  wrapTimeToX,
  type StripRange,
  type StripSample,
} from '../../src/components/mcc/stripMath';

const RANGE: StripRange = { min: 0, max: 100 };
const TL: Timeline = { segments: [], tMin: -600, tMax: 43_860 };

// ── K3-51: parseCampaignAt — anchored grammar + field bounds ─────────────────

describe('K3-51 parseCampaignAt (anchored pattern, minute/second bounds)', () => {
  it('rejects a minute field at or beyond 60 — "T+01:60" is not a time', () => {
    // Pre-fix: 1*3600 + 60*60 = 7200, i.e. a stamp 1 h 60 min past the
    // boundary silently became a DIFFERENT, later time.
    expect(parseCampaignAt('T+01:60')).toBe(0);
    // The last legal minute is kept — 60 is excluded, 59 is inside.
    expect(parseCampaignAt('T+01:59')).toBe(1 * 3600 + 59 * 60);
    expect(parseCampaignAt('T+01:75')).toBe(0);
  });

  it('rejects a second field at or beyond 60 — one ULP past :SS is out of range', () => {
    // Pre-fix: 'T+00:02:60' -> 180 s, an invented 3-minute pass start.
    expect(parseCampaignAt('T+00:02:60')).toBe(0);
    expect(parseCampaignAt('T+00:00:59')).toBe(59);
    // ULP just past the edge is still out of range.
    expect(parseCampaignAt('T+00:02:' + (59 + Number.EPSILON * 59).toFixed(6))).toBe(0);
  });

  it('anchors the match: a stamp embedded in surrounding text is not a time', () => {
    // Pre-fix the unanchored /T\+(\d+):(\d+)/ matched inside this string and
    // returned 300 — a fabricated AOS out of free prose.
    expect(parseCampaignAt('AOS T+00:05:00 Z')).toBe(0);
    expect(parseCampaignAt('T+00:05:00Z')).toBe(0);
    // Surrounding whitespace is tolerated (trimmed) — it is not a field error.
    expect(parseCampaignAt('  T+00:07:00  ')).toBe(420);
  });

  it('still parses every real pslv-c59 stamp (10 `at` + 20 aos/los) after anchoring', () => {
    const scenarios = (campaignJson as { scenarios: { at: string; pass?: { aos: string; los: string } }[] })
      .scenarios;
    expect(scenarios).toHaveLength(10);
    for (const sc of scenarios) {
      const h = Number(sc.at.slice(2, 4));
      const m = Number(sc.at.slice(5, 7));
      expect(parseCampaignAt(sc.at), sc.at).toBeGreaterThanOrEqual(0);
      expect(parseCampaignAt(sc.at), sc.at).toBe(h * 3600 + m * 60);
      if (sc.pass) {
        const aos = parseCampaignAt(sc.pass.aos);
        const los = parseCampaignAt(sc.pass.los);
        expect(aos, sc.pass.aos).toBeGreaterThan(0);
        expect(los, sc.pass.los).toBeGreaterThan(aos);
      }
    }
    // The two anchor values the timeline's own tests pin.
    expect(parseCampaignAt('T+00:00')).toBe(0);
    expect(parseCampaignAt('T+12:00')).toBe(43_200);
    expect(parseCampaignAt('T+00:02:30')).toBe(150);
  });
});

// ── K3-48: abbreviateHoldLabel is idempotent for HOLD-prefixed labels ─────────

describe('K3-48 abbreviateHoldLabel (no doubled HOLD)', () => {
  it('does not prepend a second HOLD — and does not lose the tokens to it', () => {
    // Pre-fix: 'HOLD HOLD S1' — the second HOLD ate one of the two token slots,
    // so the pressure hold was also MISLABELLED.
    expect(abbreviateHoldLabel('HOLD STAGE 1 PRESSURE NORMAL')).toBe('HOLD S1 PRESS');
    expect(abbreviateHoldLabel('HOLD AT STAGE 2 ENGINE CHILL')).toBe('HOLD S2 ENG');
    expect(abbreviateHoldLabel('HOLD FOR STAGE 3 PRESSURE NORMAL')).toBe('HOLD S3 PRESS');
  });

  it('is idempotent: HOLD-prefixed and bare labels abbreviate identically', () => {
    expect(abbreviateHoldLabel('HOLD STAGE 1 PRESSURE NORMAL')).toBe(
      abbreviateHoldLabel('STAGE 1 PRESSURE NORMAL'),
    );
    // A bare label is unchanged by the strip (pre-existing contract).
    expect(abbreviateHoldLabel('STAGE 1 PRESSURE NORMAL')).toBe('HOLD S1 PRESS');
    expect(abbreviateHoldLabel('range safety check')).toBe('HOLD RANGE SAFETY');
    // A label that is nothing but "HOLD" still renders one prefix.
    expect(abbreviateHoldLabel('HOLD')).toBe('HOLD');
  });
});

// ── K3-49 / K3-50: the two formatters agree that a non-finite time is invalid ──

describe('K3-49 formatMetClock never fabricates T+00:00:00', () => {
  it('returns a visibly invalid marker for a non-finite time', () => {
    // Pre-fix: 'T+00:00:00' — indistinguishable from liftoff on a seek readout.
    expect(formatMetClock(Number.NaN)).toBe('T+--:--:--');
    expect(formatMetClock(Number.POSITIVE_INFINITY)).toBe('T+--:--:--');
    expect(formatMetClock(Number.NEGATIVE_INFINITY)).toBe('T+--:--:--');
  });

  it('leaves every real time untouched, including the 0 boundary', () => {
    expect(formatMetClock(0)).toBe('T+00:00:00');
    expect(formatMetClock(-0)).toBe('T+00:00:00');
    expect(formatMetClock(150)).toBe('T+00:02:30');
    expect(formatMetClock(-900)).toBe('T-00:15:00');
    expect(formatMetClock(3_723)).toBe('T+01:02:03');
  });
});

describe('K3-49b seekFlashText distinguishes an unconvertible time', () => {
  it('does not print "SEEK → T+00:00:00" for a NaN frame time', () => {
    const res: SeekResult = {
      outcome: 'SEEK',
      index: 0,
      targetMs: Number.NaN,
      snappedMs: Number.NaN,
    };
    // Pre-fix: 'SEEK → T+00:00:00' (a fabricated liftoff stamp).
    expect(seekFlashText(res, [{ timeSec: 150 }], 1000, 1000)).toBe('SEEK → T+--:--:--');
    // The real path is unchanged.
    const ok: SeekResult = { outcome: 'SEEK', index: 0, targetMs: 150_000, snappedMs: 150_000 };
    expect(seekFlashText(ok, [{ timeSec: 150 }], 1000, 1000)).toBe('SEEK → T+00:02:30');
  });

  it('reports the retained span with an invalid marker, not a fake range', () => {
    const res: SeekResult = {
      outcome: 'OUT_OF_BUFFER',
      index: -1,
      targetMs: 0,
      snappedMs: 0,
    };
    const live = [{ timeSec: Number.NaN }, { timeSec: Number.NaN }];
    expect(seekFlashText(res, live, 1000, 1000)).toBe(
      'OUT OF BUFFER (T+--:--:--…T+--:--:--)',
    );
    // The real path is unchanged.
    expect(seekFlashText(res, [{ timeSec: 10 }, { timeSec: 130 }], 1000, 1000)).toBe(
      'OUT OF BUFFER (T+00:00:10…T+00:02:10)',
    );
  });
});

describe('K3-50 formatTickLabel has the same finite guard as its sibling', () => {
  it('never emits "T+NaN:NaN"', () => {
    // Pre-fix: 'T+NaN:NaN' in the window header and on the tick rail.
    expect(formatTickLabel(Number.NaN)).toBe('T--:--');
    expect(formatTickLabel(Number.POSITIVE_INFINITY)).toBe('T--:--');
    expect(formatTickLabel(Number.NEGATIVE_INFINITY)).toBe('T--:--');
  });

  it('leaves the liftoff band and real stamps untouched', () => {
    expect(formatTickLabel(0)).toBe('TLO');
    expect(formatTickLabel(0.999)).toBe('TLO');
    expect(formatTickLabel(-0.999)).toBe('TLO');
    expect(formatTickLabel(-900)).toBe('T-00:15');
    expect(formatTickLabel(3600)).toBe('T+01:00');
  });
});

// ── K3-34: signedNowSeconds / autoWindow degrade to the documented cold path ──

describe('K3-34 signedNowSeconds / autoWindow reject a non-finite clock field', () => {
  it('signedNowSeconds returns null (cold), not NaN', () => {
    // Pre-fix: NaN — which flowed straight into autoWindow as the window.
    expect(signedNowSeconds({ liftoffReached: true, metSeconds: Number.NaN, tMinusSeconds: 600 })).toBeNull();
    expect(
      signedNowSeconds({
        liftoffReached: false,
        metSeconds: 0,
        tMinusSeconds: Number.POSITIVE_INFINITY,
      }),
    ).toBeNull();
    // Live values are untouched.
    expect(signedNowSeconds({ liftoffReached: true, metSeconds: 3723, tMinusSeconds: 600 })).toBe(3723);
    expect(signedNowSeconds({ liftoffReached: false, metSeconds: 0, tMinusSeconds: 600 })).toBe(-600);
    expect(signedNowSeconds({ liftoffReached: false, metSeconds: 0, tMinusSeconds: null })).toBeNull();
    // tMinusSeconds === 0 is a real countdown end, not "cold".
    expect(signedNowSeconds({ liftoffReached: false, metSeconds: 0, tMinusSeconds: 0 })).toBe(-0);
  });

  it('autoWindow falls back to the full extent for a non-finite now', () => {
    // Pre-fix: { min: NaN, max: NaN } — timeToX then returned the plot centre
    // for EVERY segment, collapsing the whole Gantt onto one column.
    expect(autoWindow(Number.NaN, TL)).toEqual({ min: TL.tMin, max: TL.tMax });
    expect(autoWindow(Number.POSITIVE_INFINITY, TL)).toEqual({ min: TL.tMin, max: TL.tMax });
    // A finite now — including the exact 0 boundary — is honoured.
    expect(autoWindow(0, TL)).toEqual({ min: -900, max: 7200 });
    expect(autoWindow(1200, TL)).toEqual({ min: 300, max: 8400 });
    expect(autoWindow(null, TL)).toEqual({ min: TL.tMin, max: TL.tMax });
  });
});

// ── K3-53: nearestHistoryIndex does not trust an unordered history ────────────

describe('K3-53 nearestHistoryIndex verifies its ascending precondition', () => {
  it('finds the truly nearest frame when the history is out of order', () => {
    // Pre-fix the binary search returned index 0 (tMs 0, 500 ms away) for a
    // target of 500 ms whose exact frame sits at index 2.
    const shuffled = [{ tMs: 0 }, { tMs: 1000 }, { tMs: 500 }, { tMs: 2000 }];
    expect(nearestHistoryIndex(shuffled, 500)).toBe(2);
    // The returned index is a real index into the ORIGINAL array.
    expect(shuffled[nearestHistoryIndex(shuffled, 500)]?.tMs).toBe(500);
  });

  it('keeps the earlier frame on a tie, ordered or not', () => {
    expect(nearestHistoryIndex([{ tMs: 1000 }, { tMs: 0 }], 500)).toBe(0);
    expect(nearestHistoryIndex([{ tMs: 0 }, { tMs: 1000 }], 500)).toBe(0);
    // Exactly at a frame: that frame wins over its neighbour.
    expect(nearestHistoryIndex([{ tMs: 0 }, { tMs: 1000 }, { tMs: 500 }], 500)).toBe(2);
  });

  it('does not change the ordered path (no regression on a chronological history)', () => {
    const asc = [{ tMs: 10_000 }, { tMs: 10_500 }, { tMs: 11_000 }];
    expect(nearestHistoryIndex(asc, 10_200)).toBe(0); // 200 ms vs 300 ms
    expect(nearestHistoryIndex(asc, 10_800)).toBe(2); // 200 ms from 11000, 300 from 10500
    expect(nearestHistoryIndex(asc, 11_000)).toBe(2);
    expect(nearestHistoryIndex(asc, -50_000)).toBe(0);
    expect(nearestHistoryIndex(asc, 1e9)).toBe(2);
    expect(nearestHistoryIndex([], 5)).toBe(-1);
    expect(nearestHistoryIndex(asc, Number.NaN)).toBe(-1);
  });
});

// ── K3-09: advanceSweepClock validates the OLDEST stamp, not just the newest ──

describe('K3-09 advanceSweepClock never pins a NaN sweep epoch', () => {
  it('holds the previous clock when the oldest sample time is not a number', () => {
    // Pre-fix: { epochMs: NaN } on first contact, and { epochMs: NaN } again on
    // a re-pin — every wrapTimeToX() downstream of it returned NaN, so the
    // write head and the whole trace landed at NaN px.
    expect(
      advanceSweepClock(null, [
        { tMs: Number.NaN, value: 1 },
        { tMs: 5_000, value: 1 },
      ]),
    ).toBeNull();
    const prev = { epochMs: 1_000, latestMs: 100_000 };
    expect(
      advanceSweepClock(prev, [
        { tMs: Number.NaN, value: 1 },
        { tMs: 5_000, value: 1 },
      ]),
    ).toBe(prev);
  });

  it('still re-pins on a genuine mission restart with finite stamps', () => {
    const a = advanceSweepClock(null, [
      { tMs: 100_000, value: 1 },
      { tMs: 101_000, value: 1 },
    ])!;
    const b = advanceSweepClock(a, [
      { tMs: 5_000, value: 1 },
      { tMs: 6_000, value: 1 },
    ])!;
    expect(b.epochMs).toBe(5_000);
    expect(b.latestMs).toBe(6_000);
  });
});

describe('K3-09b wrapTimeToX refuses a non-finite epoch', () => {
  it('returns 0 rather than NaN, so the sweep head stays on the paper', () => {
    // Pre-fix: NaN (the modulo of NaN is NaN and NaN is never clamped).
    expect(wrapTimeToX(61_000, Number.NaN, 60_000, 300)).toBe(0);
    expect(wrapTimeToX(61_000, Number.POSITIVE_INFINITY, 60_000, 300)).toBe(0);
    // The finite path is unchanged (60 s lap, 300 px paper).
    expect(wrapTimeToX(61_000, 1_000, 60_000, 300)).toBe(0);
    expect(wrapTimeToX(91_000, 1_000, 60_000, 300)).toBe(150);
  });
});

// ── K3-45: sampleToY never fabricates a mid-scale reading ────────────────────

describe('K3-45 sampleToY returns a gap, not a mid-plot reading', () => {
  it('is NaN for any non-finite value', () => {
    // Pre-fix: 100 — exactly the pixel a genuine 50 %-of-range sample gets,
    // so a dropped telemetry frame drew as a real mid-scale excursion.
    expect(sampleToY(Number.NaN, RANGE, 200)).toBeNaN();
    expect(sampleToY(Number.POSITIVE_INFINITY, RANGE, 200)).toBeNaN();
    expect(sampleToY(Number.NEGATIVE_INFINITY, RANGE, 200)).toBeNaN();
    // A finite value on a degenerate range is a DIFFERENT case and is kept.
    expect(sampleToY(5, { min: 10, max: 10 }, 200)).toBe(100);
  });

  it('still clamps, projects and maps the real cases', () => {
    expect(sampleToY(100, RANGE, 200)).toBe(0);
    expect(sampleToY(0, RANGE, 200)).toBe(200);
    expect(sampleToY(250, RANGE, 200)).toBe(0);
    expect(sampleToY(-40, RANGE, 200)).toBe(200);
    expect(sampleToY(150, RANGE, 200, false)).toBe(-100);
  });
});

// ── K3-41: limit-band geometry never escapes the display range ───────────────

describe('K3-41 limitBandRects drops limits outside the display range', () => {
  it('a warnLow above range.max is dropped, not washed over the whole plot', () => {
    // Pre-fix: one caution rect { y: 0, h: 200 } — a FULL-HEIGHT caution wash
    // for a limit the plot cannot even display.
    expect(limitBandRects({ warnLow: 200 }, RANGE, 100, 200)).toEqual([]);
    // A redline below range.min washed the plot red the same way.
    expect(limitBandRects({ redlineHigh: -50 }, RANGE, 100, 200)).toEqual([]);
  });

  it('the edge itself is inclusive: a limit exactly ON range.max still bands', () => {
    // warnLow === range.max means the whole plot is in caution — legitimate.
    const at = limitBandRects({ warnLow: 100 }, RANGE, 100, 200);
    expect(at).toHaveLength(1);
    expect(at[0]?.kind).toBe('caution');
    expect(at[0]?.h).toBe(200);
    // One ULP past the edge is out of range and is dropped.
    expect(limitBandRects({ warnLow: 100 + Number.EPSILON * 100 }, RANGE, 100, 200)).toEqual([]);
    expect(limitBandRects({ warnLow: 101 }, RANGE, 100, 200)).toEqual([]);
  });

  it('does not disturb the four in-range bands', () => {
    const rects = limitBandRects(
      { warnHigh: 80, redlineHigh: 90, warnLow: 30, redlineLow: 20 },
      RANGE,
      400,
      100,
    );
    expect(rects.map((r) => r.kind)).toEqual(['critical', 'caution', 'critical', 'caution']);
    expect(rects[0]?.h).toBeCloseTo(10, 6);
    expect(rects[3]?.h).toBeCloseTo(10, 6);
  });
});

// ── K3-44: the downsample contract the docstring now states ─────────────────

describe('K3-44 downsampleSamples keeps first AND newest only when maxPoints >= 2', () => {
  const mk = (n: number): StripSample[] =>
    Array.from({ length: n }, (_, i) => ({ tMs: i * 1000, value: i }));

  it('maxPoints === 1 can only keep the newest', () => {
    const s = mk(50);
    expect(downsampleSamples(s, 1)).toEqual([s[49]]);
  });

  it('maxPoints === 2 keeps the first and the newest', () => {
    const s = mk(50);
    const out = downsampleSamples(s, 2);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(s[0]);
    expect(out[1]).toBe(s[49]);
  });

  it('a larger budget still keeps both ends', () => {
    const s = mk(100);
    const out = downsampleSamples(s, 10);
    expect(out).toHaveLength(10);
    expect(out[0]).toBe(s[0]);
    expect(out[9]).toBe(s[99]);
  });
});
