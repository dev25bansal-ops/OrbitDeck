/**
 * W5C (2026-09-19): timelineMath unit tests — campaign stamp parsing
 * (campaignOrchestrator semantics), lane mapping, span computation,
 * pass→segment conversion, projection edges/clamps, tick-step selection
 * and tick labelling.
 */
import { describe, it, expect } from 'vitest';
import type { PassRow } from '../../utils/passLut';
import { DEFAULT_PSLV_SEQUENCE } from './launchSequence';
import campaignJson from '../../data/pslv-c59.json';
import {
  buildTimeline,
  formatTickLabel,
  laneY,
  parseCampaignAt,
  tickMarks,
  timeToX,
  DEFAULT_T_MAX_S,
  DEFAULT_T_MIN_S,
  LANE_ORDER,
  LEOP_BOUNDARY_S,
  type CampaignJsonInput,
} from './timelineMath';

const TET = 1_758_000_000_000; // arbitrary fixed liftoff epoch ms

const passRow = (stationId: string, aosOffS: number, durS: number): PassRow => ({
  stationId,
  aosMs: TET + aosOffS * 1000,
  losMs: TET + (aosOffS + durS) * 1000,
  durationS: durS,
  peakElevationDeg: 45,
});

// ── parseCampaignAt ─────────────────────────────────────────────────────────

describe('parseCampaignAt (campaign T+ stamps)', () => {
  it('parses "T+HH:MM" exactly like campaignOrchestrator.parseAtToSeconds', () => {
    expect(parseCampaignAt('T+00:00')).toBe(0);
    expect(parseCampaignAt('T+01:15')).toBe(4500); // 1 h 15 min, NOT 75 s
    expect(parseCampaignAt('T+02:30')).toBe(9000);
  });

  it('reads the campaign terminal "T+12:00" as 12 HOURS (43200 s)', () => {
    // pslv-c59 is a "12-Hour LEOP Rehearsal T+00:00 → T+12:00"; the
    // orchestrator's own parser yields 12*3600 for this stamp.
    expect(parseCampaignAt('T+12:00')).toBe(43200);
  });

  it('accepts the 3-group "T+HH:MM:SS" pass stamps (keeps the SS)', () => {
    expect(parseCampaignAt('T+00:02:30')).toBe(150);
    expect(parseCampaignAt('T+12:11:00')).toBe(43860);
    expect(parseCampaignAt('T+05:05:00')).toBe(18300);
  });

  it('returns 0 for unparseable or missing stamps (orchestrator contract)', () => {
    expect(parseCampaignAt('12:00')).toBe(0);
    expect(parseCampaignAt('')).toBe(0);
    expect(parseCampaignAt(undefined)).toBe(0);
    expect(parseCampaignAt(null)).toBe(0);
  });
});

// ── buildTimeline: milestone mapping ────────────────────────────────────────

describe('buildTimeline milestone → segment mapping', () => {
  const tl = buildTimeline({ milestones: DEFAULT_PSLV_SEQUENCE });

  it('maps every milestone to a point segment (endS null) with ms- id prefix', () => {
    expect(tl.segments).toHaveLength(DEFAULT_PSLV_SEQUENCE.length);
    for (const s of tl.segments) {
      expect(s.endS).toBeNull();
      expect(s.id.startsWith('ms-')).toBe(true);
    }
  });

  it('splits lanes at SC SEP: T-600…T+1320 → LAUNCH, later → LEOP', () => {
    const liftoff = tl.segments.find((s) => s.id === 'ms-liftoff');
    const scSep = tl.segments.find((s) => s.id === 'ms-sc-sep');
    const telem = tl.segments.find((s) => s.id === 'ms-telem-nominal');
    expect(liftoff?.lane).toBe('LAUNCH');
    expect(scSep?.lane).toBe('LAUNCH'); // boundary is inclusive
    expect(telem?.lane).toBe('LEOP');
    expect(LEOP_BOUNDARY_S).toBe(1320);
    expect(liftoff?.startS).toBe(0); // tOffsetS maps straight onto the MET axis
  });

  it('flags HOLD_POINT milestones with kind "hold", others "milestone"', () => {
    const hold = tl.segments.find((s) => s.id === 'ms-hold-s1-pressure');
    expect(hold?.kind).toBe('hold');
    expect(hold?.lane).toBe('LAUNCH');
    const go = tl.segments.find((s) => s.id === 'ms-final-go');
    expect(go?.kind).toBe('milestone');
  });
});

// ── buildTimeline: campaign scenarios + passes ──────────────────────────────

describe('buildTimeline with the real pslv-c59 campaign', () => {
  const tl = buildTimeline({ campaignJson: campaignJson as CampaignJsonInput });
  const ops = tl.segments.filter((s) => s.lane === 'OPS');
  const gs = tl.segments.filter((s) => s.lane === 'GS');

  it('creates one OPS scenario bar per scenario, first = T+0…T+60', () => {
    expect(ops).toHaveLength(10);
    expect(ops.every((s) => s.kind === 'scenario')).toBe(true);
    expect(ops[0]?.startS).toBe(0);
    expect(ops[0]?.endS).toBe(60); // time_limit_s of SCN-ADCS-01
    expect(ops[9]?.startS).toBe(43200); // T+12:00 closeout
  });

  it('creates GS bars from each scenario pass aos/los (HH:MM:SS)', () => {
    expect(gs).toHaveLength(10);
    expect(gs[0]?.startS).toBe(150); // T+00:02:30
    expect(gs[0]?.endS).toBe(730); // T+00:12:10
    expect(gs[0]?.label).toBe('istrac-blr');
    expect(gs[9]?.endS).toBe(43860); // T+12:11:00
  });

  it('spans tMin = first start to tMax = last end across lanes', () => {
    expect(tl.tMin).toBe(0);
    expect(tl.tMax).toBe(43860);
  });

  it('combining milestones + campaign widens the span to T-600', () => {
    const both = buildTimeline({
      campaignJson: campaignJson as CampaignJsonInput,
      milestones: DEFAULT_PSLV_SEQUENCE,
    });
    expect(both.tMin).toBe(-600);
    expect(both.tMax).toBe(43860);
    expect(both.segments).toHaveLength(DEFAULT_PSLV_SEQUENCE.length + 20);
  });

  it('keeps segments sorted by startS', () => {
    for (let i = 1; i < tl.segments.length; i++) {
      expect((tl.segments[i]?.startS ?? 0)).toBeGreaterThanOrEqual(
        (tl.segments[i - 1]?.startS ?? 0),
      );
    }
  });
});

// ── buildTimeline: live PassRow conversion ──────────────────────────────────

describe('buildTimeline live passes', () => {
  const passes = [passRow('istrac-blr', 600, 480), passRow('svalbard-norway', 6000, 600)];

  it('converts epoch-ms AOS/LOS to signed MET seconds via metEpochMs', () => {
    const tl = buildTimeline({ passes, metEpochMs: TET });
    const gs = tl.segments.filter((s) => s.lane === 'GS');
    expect(gs).toHaveLength(2);
    expect(gs[0]?.startS).toBe(600);
    expect(gs[0]?.endS).toBe(1080);
    expect(gs[0]?.kind).toBe('pass');
    expect(gs[1]?.startS).toBe(6000);
  });

  it('drops live passes when metEpochMs is missing or non-finite', () => {
    expect(buildTimeline({ passes }).segments).toHaveLength(0);
    expect(buildTimeline({ passes, metEpochMs: null }).segments).toHaveLength(0);
    expect(buildTimeline({ passes, metEpochMs: Number.NaN }).segments).toHaveLength(0);
  });
});

// ── buildTimeline: empty input ──────────────────────────────────────────────

describe('buildTimeline empty inputs', () => {
  it('defaults the window to T-15 min … T+2 h with no segments', () => {
    const tl = buildTimeline();
    expect(tl.segments).toEqual([]);
    expect(tl.tMin).toBe(DEFAULT_T_MIN_S);
    expect(tl.tMax).toBe(DEFAULT_T_MAX_S);
    expect(buildTimeline({ campaignJson: null }).tMin).toBe(DEFAULT_T_MIN_S);
    expect(buildTimeline({ campaignJson: { scenarios: [] } }).segments).toEqual([]);
  });
});

// ── timeToX ─────────────────────────────────────────────────────────────────

describe('timeToX', () => {
  it('maps window edges and the midpoint exactly', () => {
    expect(timeToX(-600, -600, 43860, 720)).toBe(0);
    expect(timeToX(43860, -600, 43860, 720)).toBe(720);
    expect(timeToX(0, -600, 600, 720)).toBeCloseTo(360, 9);
  });

  it('clamps out-of-window times to [0, width]', () => {
    expect(timeToX(-1e6, -600, 600, 720)).toBe(0);
    expect(timeToX(1e6, -600, 600, 720)).toBe(720);
  });

  it('degrades safely on zero/negative width and degenerate spans', () => {
    expect(timeToX(0, 0, 100, 0)).toBe(0);
    expect(timeToX(0, 0, 100, -5)).toBe(0);
    expect(timeToX(50, 100, 100, 720)).toBe(360); // span 0 → centre
    expect(timeToX(Number.NaN, 0, 100, 720)).toBe(0);
  });
});

// ── laneY ───────────────────────────────────────────────────────────────────

describe('laneY', () => {
  it('centres the four lanes top→bottom in a 120 px stack', () => {
    expect(LANE_ORDER).toEqual(['LAUNCH', 'LEOP', 'OPS', 'GS']);
    expect(laneY('LAUNCH', 120)).toBe(15);
    expect(laneY('LEOP', 120)).toBe(45);
    expect(laneY('OPS', 120)).toBe(75);
    expect(laneY('GS', 120)).toBe(105);
  });
});

// ── tickMarks ───────────────────────────────────────────────────────────────

describe('tickMarks', () => {
  it('picks the 5-min step for a 30-min window', () => {
    const ticks = tickMarks(0, 1800);
    expect(ticks.length).toBeGreaterThan(1);
    for (const t of ticks) expect(t % 300).toBe(0);
    expect(ticks).toEqual([0, 300, 600, 900, 1200, 1500, 1800]);
  });

  it('coarsens to the 30-min step for a 6-h window', () => {
    const ticks = tickMarks(0, 21600);
    for (const t of ticks) expect(t % 1800).toBe(0);
    expect(ticks[1]! - ticks[0]!).toBe(1800);
    expect(ticks.length).toBeLessThanOrEqual(13);
  });

  it('uses the hourly step for the full 12-h campaign span', () => {
    const ticks = tickMarks(-600, 43860);
    for (const t of ticks) expect(t % 3600).toBe(0);
  });

  it('aligns ticks to step multiples across a negative origin', () => {
    const ticks = tickMarks(-600, 1200);
    expect(ticks).toEqual([-600, -300, 0, 300, 600, 900, 1200]);
  });

  it('returns [] for degenerate windows', () => {
    expect(tickMarks(100, 100)).toEqual([]);
    expect(tickMarks(200, 100)).toEqual([]);
    expect(tickMarks(Number.NaN, 100)).toEqual([]);
  });
});

// ── formatTickLabel ─────────────────────────────────────────────────────────

describe('formatTickLabel', () => {
  it('renders signed hour:minute stamps and TLO at liftoff', () => {
    // A03 NIT-11: hours are zero-padded to 2 digits (formatMetClock style).
    expect(formatTickLabel(-900)).toBe('T-00:15');
    expect(formatTickLabel(-60)).toBe('T-00:01');
    expect(formatTickLabel(0)).toBe('TLO');
    expect(formatTickLabel(3600)).toBe('T+01:00');
    expect(formatTickLabel(43200)).toBe('T+12:00');
  });
});
