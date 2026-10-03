/**
 * W5C (2026-09-19): timelineMath unit tests — campaign stamp parsing
 * (campaignOrchestrator semantics), lane mapping, span computation,
 * pass→segment conversion, projection edges/clamps, tick-step selection
 * and tick labelling.
 *
 * K3R-16/17 (2026-10-02): malformed-input cases for parseCampaignAt,
 * formatTickLabel and abbreviateHoldLabel, and the first coverage of the
 * TICK_STEPS_S / MAX_TICKS / LANE_COLOR / LANE_EMPTY exports (the four this
 * module exports that NO spec imported — see the K3R-17 note where they are
 * exercised).
 */
import { describe, it, expect } from 'vitest';
import type { GroundTrackSample, PassRow } from '../../utils/passLut';
import { DEFAULT_PSLV_SEQUENCE, type Milestone } from './launchSequence';
import campaignJson from '../../data/pslv-c59.json';
import {
  abbreviateHoldLabel,
  buildHoldMarkers,
  buildRevSegments,
  buildTimeline,
  formatTickLabel,
  laneY,
  parseCampaignAt,
  tickMarks,
  timeToX,
  DEFAULT_T_MAX_S,
  DEFAULT_T_MIN_S,
  LANE_ORDER,
  LANE_ORDER_WITH_REV,
  LEOP_BOUNDARY_S,
  LANE_COLOR,
  LANE_EMPTY,
  MAX_TICKS,
  TICK_STEPS_S,
  type CampaignJsonInput,
  type HoldSnapshotLike,
  type TimelineLane,
  seekTargetFromClick,
  seekFlashText,
  nearestHistoryIndex,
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

  /**
   * K3R-16: the K3-51 guards (ANCHORED pattern + the 60-exclusion on the
   * minute/second fields) had no case at all. Pre-fix, "T+01:60" parsed to
   * 7200 s — a stamp one hour past its own boundary silently became a later
   * time — and an unanchored pattern let prose-wrapped stamps through.
   *
   * Reachability: `at`/`aos`/`los` are declared plain `string` on
   * CampaignScenarioInput (timelineMath.ts:78-84) and reach parseCampaignAt
   * with no validator in between — MissionTimeline.tsx:373 hands the imported
   * `campaignJson` object straight to buildTimeline. A malformed stamp is a
   * data defect the console can actually receive.
   */
  it('rejects out-of-range fields, unanchored stamps and over-long hours (K3-51)', () => {
    expect(parseCampaignAt('T+00:99')).toBe(0); // minute 99 is not a minute
    expect(parseCampaignAt('T+01:60')).toBe(0); // 60 belongs to the next hour
    expect(parseCampaignAt('T+00:02:60')).toBe(0); // second 60 in the 3-group form
    expect(parseCampaignAt('T+00:59:59')).toBe(3599); // last legal 3-group stamp
    expect(parseCampaignAt('AT+01:15')).toBe(0); // anchored: prose is not a stamp
    expect(parseCampaignAt('T+01:15Z')).toBe(0); // …and neither is a trailing token
    expect(parseCampaignAt('T-01:15')).toBe(0); // the grammar has no T- form
    expect(parseCampaignAt('T+1:5')).toBe(0); // fields must be 2 digits
    expect(parseCampaignAt('T+12345:00')).toBe(0); // \d{1,4} — five digits overflow
    expect(parseCampaignAt('T+9999:59')).toBe(35_999_940); // widest legal stamp
  });

  it('trims surrounding whitespace instead of rejecting it (documented contract)', () => {
    expect(parseCampaignAt('  T+01:15  ')).toBe(4500);
    expect(parseCampaignAt('\tT+02:30\n')).toBe(9000);
  });

  /**
   * K3R-16 consequence pin: 0 is the honest "no placement known" landing (the
   * doc on parseCampaignAt), so a bad stamp parks the bar at T+0 rather than
   * inventing a time the operator then reads off the Gantt.
   */
  it('lands a malformed campaign stamp at T+0, never at a fabricated time', () => {
    const dirty: CampaignJsonInput = {
      scenarios: [
        { at: 'T+01:60', scenario_id: 'SCN-BAD', time_limit_s: 60 },
        {
          at: 'T+00:00',
          scenario_id: 'SCN-OK',
          time_limit_s: 30,
          pass: { station: 'istrac-blr', aos: 'T+00:02:99', los: 'T+00:12:10' },
        },
      ],
    };
    const tl = buildTimeline({ campaignJson: dirty });
    const ops = tl.segments.filter((s) => s.lane === 'OPS');
    expect(ops.map((s) => s.startS)).toEqual([0, 0]); // NOT 7200 for the bad stamp
    const gs = tl.segments.filter((s) => s.lane === 'GS');
    expect(gs).toHaveLength(1);
    expect(gs[0]?.startS).toBe(0); // aos second 99 → unplaced
    expect(gs[0]?.endS).toBe(730); // los T+00:12:10 is legal and ≥ startS
  });

  /**
   * W68 NEW-TLM-1: the row's premise is a campaign document that never went
   * through a validator, modelled here WITHOUT a cast: JSON.parse hands back
   * whatever the bytes held, so the declared CampaignJsonInput is a claim about
   * that object and not a check on it — `sc.at` is typed `string` all the way to
   * the parser while carrying 300. RED on the pre-fix bytes for every truthy
   * non-string (TypeError: at.trim is not a function).
   */
  it('is total over a non-string `at` from an unvalidated campaign document', () => {
    const doc: CampaignJsonInput = JSON.parse(
      '{"scenarios":[{"at":300},{"at":-1},{"at":{}},{"at":[]},{"at":true},' +
        '{"at":0},{"at":null},{"at":"T+01:15"}]}',
    );
    expect(doc.scenarios?.map((sc) => parseCampaignAt(sc.at))).toEqual([
      0, 0, 0, 0, 0, 0, 0, // non-strings, truthy and falsy alike: no placement known
      4500, // the legal string in the same document still parses
    ]);
  });

  /**
   * The end-to-end consequence for the strip, i.e. what the operator sees:
   * the bad bar parks at T+0 instead of taking the whole `useMemo` down with a
   * TypeError, and its neighbour is untouched — the "callers must be able to
   * SKIP a bad scenario" reading of the doc on parseCampaignAt.
   */
  it('renders the strip instead of throwing on non-string stamps mid-document', () => {
    const doc: CampaignJsonInput = JSON.parse(
      '{"scenarios":[{"at":300,"scenario_id":"SCN-BAD","time_limit_s":60},' +
        '{"at":"T+01:00","scenario_id":"SCN-OK","time_limit_s":30,' +
        '"pass":{"station":"istrac-blr","aos":900,"los":"T+02:00"}}]}',
    );
    const tl = buildTimeline({ campaignJson: doc });
    const ops = tl.segments.filter((s) => s.lane === 'OPS');
    expect(ops.map((s) => s.id)).toEqual(['ops-0-SCN-BAD', 'ops-1-SCN-OK']);
    expect(ops.map((s) => s.startS)).toEqual([0, 3600]); // NOT a fabricated T+00:05 bar
    expect(ops.map((s) => s.endS)).toEqual([60, 3630]);
    // The pass stamps take the same landing: a numeric aos is "no placement
    // known (T+0) and the legal los still draws the far edge.
    const gs = tl.segments.filter((s) => s.lane === 'GS');
    expect(gs.map((s) => [s.id, s.startS, s.endS])).toEqual([['gs-c-1', 0, 7200]]);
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

// ── W69 NEW-TLM-2: container and entry tolerance ────────────────────────────

/**
 * The class parseCampaignAt closed one frame below: `?? []` fires on
 * null/undefined only, so a NON-ARRAY container in a hand-edited pack still
 * reached `.forEach` / `for…of` and threw `TypeError: scenarios.forEach is not a
 * function` out of MissionTimeline's useMemo (`:371`) — which takes EVERY lane
 * down, not just the malformed one, because the strip renders one `Timeline`.
 * A null or primitive ENTRY threw on its first field read for the same reason.
 * Every input here goes through JSON.parse, i.e. exactly what a pack that never
 * met `tsc` looks like at runtime.
 */
describe('buildTimeline container + entry tolerance (W69 NEW-TLM-2)', () => {
  it('is total over a non-array `scenarios` container: no OPS lane, no throw', () => {
    const objectDoc: CampaignJsonInput = JSON.parse(
      '{"scenarios":{"s1":{"at":"T+01:00","scenario_id":"S1"}}}',
    );
    const tl = buildTimeline({ campaignJson: objectDoc });
    expect(tl.segments).toEqual([]);
    expect(tl.tMin).toBe(DEFAULT_T_MIN_S);
    expect(tl.tMax).toBe(DEFAULT_T_MAX_S);

    // RED PRE-FIX: `scenarios.forEach is not a function`.
    expect(tl.segments.filter((s) => s.lane === 'OPS')).toEqual([]);
    // A bare string is a document with no scenarios either. THIS LINE ALONE IS
    // GREEN ON THE PRE-FIX BYTES (optional chaining already covered it); it is
    // the complement pin, not the reason this test is RED.
    const stringDoc: CampaignJsonInput = JSON.parse('"pslv-c59"');
    expect(buildTimeline({ campaignJson: stringDoc }).segments).toEqual([]);
  });

  it('skips a null or primitive scenario ENTRY but keeps the source index in the id', () => {
    const doc: CampaignJsonInput = JSON.parse(
      '{"scenarios":[null,"SCN-BARE",' +
        '{"at":"T+01:00","scenario_id":"SCN-OK","time_limit_s":30}]}',
    );
    const ops = buildTimeline({ campaignJson: doc }).segments.filter(
      (s) => s.lane === 'OPS',
    );
    // RED PRE-FIX: `Cannot read properties of null (reading 'at')`.
    // Index 2, not 0 — an id names its position in the SOURCE document, so
    // dropping an unusable row must not renumber the survivors.
    expect(ops.map((s) => s.id)).toEqual(['ops-2-SCN-OK']);
    expect(ops.map((s) => [s.startS, s.endS])).toEqual([[3600, 3630]]);
  });

  /**
   * Isolates the entry rule from the null case above: a BARE PRIMITIVE entry
   * used to render a fabricated `SCENARIO 1` bar at T+0 (no `at`, no title, no
   * id, so `sc.at` read as undefined instead of throwing). It is now skipped for
   * the same reason a null one is — the row carries no fields, so nothing about
   * the scenario is known, not even that it exists.
   */
  it('does not fabricate a bar for a primitive scenario entry', () => {
    const doc: CampaignJsonInput = JSON.parse(
      '{"scenarios":["SCN-BARE",{"at":"T+01:00","scenario_id":"SCN-OK"}]}',
    );
    const ops = buildTimeline({ campaignJson: doc }).segments.filter(
      (s) => s.lane === 'OPS',
    );
    // RED PRE-FIX: ids were ['ops-0-scn', 'ops-1-SCN-OK'] — the phantom bar.
    expect(ops.map((s) => s.id)).toEqual(['ops-1-SCN-OK']);
    expect(ops.map((s) => s.label)).toEqual(['SCN-OK']);
  });

  /**
   * The blast-radius claim, stated as data: the malformed container costs the
   * OPS lane and NOTHING else, because the whole strip is one `Timeline` off
   * one `useMemo`. This is why the container gets tolerance rather than a throw.
   */
  it('keeps the LAUNCH/LEOP lanes when only the campaign container is malformed', () => {
    const doc: CampaignJsonInput = JSON.parse('{"scenarios":{"s1":{"at":"T+01:00"}}}');
    const tl = buildTimeline({ campaignJson: doc, milestones: DEFAULT_PSLV_SEQUENCE });
    expect(tl).toEqual(buildTimeline({ milestones: DEFAULT_PSLV_SEQUENCE }));
    expect(tl.segments.some((s) => s.lane === 'LAUNCH')).toBe(true);
    expect(tl.segments.some((s) => s.lane === 'LEOP')).toBe(true);
    expect(tl.segments.filter((s) => s.lane === 'OPS')).toEqual([]);
  });

  it('is total over a non-array `milestones` container and a null/primitive entry', () => {
    const objectMs: Milestone[] = JSON.parse('{"m1":{"id":"m1","tOffsetS":60}}');
    expect(buildTimeline({ milestones: objectMs }).segments).toEqual([]);

    const junkMs: Milestone[] = JSON.parse('[null,"MILESTONE-BARE"]');
    const tl = buildTimeline({ milestones: [...junkMs, ...DEFAULT_PSLV_SEQUENCE] });
    // RED PRE-FIX: `milestones is not iterable`, then `m.tOffsetS` on null.
    expect(tl).toEqual(buildTimeline({ milestones: DEFAULT_PSLV_SEQUENCE }));
  });

  it('is total over a non-array `passes` container and a null/primitive entry', () => {
    const objectPasses: PassRow[] = JSON.parse('{"p1":{"stationId":"istrac-thir"}}');
    expect(buildTimeline({ passes: objectPasses, metEpochMs: TET }).segments).toEqual([]);

    const junkPasses: PassRow[] = JSON.parse('[null,"PASS-BARE"]');
    const tl = buildTimeline({
      passes: [...junkPasses, passRow('istrac-thir', 600, 480)],
      metEpochMs: TET,
    });
    // RED PRE-FIX: `passes.forEach is not a function`, then `row.aosMs` on null.
    expect(tl.segments.map((s) => [s.id, s.startS, s.endS])).toEqual([
      ['gs-live-2-istrac-thir', 600, 1080],
    ]);
  });
});

/**
 * Uniformity of the same rule across the sibling builders the strip's callers
 * hand arrays to, in the same `useMemo`. `extendTimeline` / `visibleSegments`
 * are deliberately NOT covered: their arrays are this module's own output, and
 * re-guarding an invariant the boundary already establishes is dead code.
 */
describe('sibling builders on the same boundary (W69 NEW-TLM-2 uniformity)', () => {
  it('buildRevSegments is total over a non-array trackSamples and a null entry', () => {
    const objectSamples: GroundTrackSample[] = JSON.parse('{"s1":{"tMs":1}}');
    expect(buildRevSegments(objectSamples, TET)).toEqual([]);

    const junkSamples: GroundTrackSample[] = JSON.parse('[null,"SAMPLE-BARE"]');
    const revs = buildRevSegments(
      [
        ...junkSamples,
        { tMs: TET, latDeg: -5, lonDeg: 70 },
        { tMs: TET + 1000, latDeg: 5, lonDeg: 71 },
      ],
      TET,
    );
    // RED PRE-FIX: `trackSamples.filter is not a function`, then `s.tMs` on null.
    // The ascending equator crossing is interpolated between the two real
    // samples, so the junk entries cost nothing but their own rows.
    expect(revs.map((s) => [s.id, s.lane, s.kind, s.startS, s.endS])).toEqual([
      ['rev-1', 'REV', 'rev', 0, 0.5],
      ['rev-2', 'REV', 'rev', 0.5, 1],
    ]);
  });

  it('buildHoldMarkers is total over a non-array milestones and a null entry', () => {
    const objectMs: Milestone[] = JSON.parse('{"m1":{"id":"m1","kind":"HOLD_POINT"}}');
    expect(buildHoldMarkers(objectMs, TET)).toEqual([]);

    const junkMs: Milestone[] = JSON.parse('[null,"MILESTONE-BARE"]');
    // RED PRE-FIX: `milestones is not iterable`, then `m.kind` on null.
    expect(buildHoldMarkers([...junkMs, ...DEFAULT_PSLV_SEQUENCE], TET)).toEqual(
      buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, TET),
    );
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

  /**
   * K3R-16: the K3-50 non-finite guard had no case. Without it a non-finite
   * bound reached the window header (MissionTimeline.tsx:551
   * `formatTickLabel(eff.min)`) and the tick rail as the literal "T+NaN:NaN" —
   * Math.floor(NaN/60) and NaN % 60 are both NaN and String(NaN) is "NaN".
   *
   * Reachability of NaN via the shipped panel: NOT reachable today —
   * `eff` is `win ?? autoWindow(nowS, tl)` (MissionTimeline.tsx:386),
   * signedNowSeconds() only returns a finite number or null, autoWindow()'s
   * cold branch returns the buildTimeline extent, and buildTimeline() falls back
   * to DEFAULT_T_MIN_S/MAX whenever an extent is not finite
   * (timelineMath.ts:260-262). The guard is therefore pinned as the contract of
   * an exported pure function — the one a caller outside that chain hits first —
   * not as a claim that the console can currently paint NaN.
   */
  it('returns the INVALID_TICK_LABEL stamp for non-finite times, never "T+NaN:NaN"', () => {
    expect(formatTickLabel(Number.NaN)).toBe('T--:--');
    expect(formatTickLabel(Number.POSITIVE_INFINITY)).toBe('T--:--');
    expect(formatTickLabel(Number.NEGATIVE_INFINITY)).toBe('T--:--');
  });

  /**
   * K3R-16: the liftoff test is `Math.abs(tS) < 1`, not `tS === 0`, so the TLO
   * band has an INTERIOR the suite never entered (it only ever hit exactly 0).
   * That interior IS reachable: missionClock.ts:126 assigns
   * `metSeconds = metRaw` = (clockMs − liftoffAtMs − holdOffsetS·1000)/1000 with
   * no floor, autoWindow() offsets it by ±900/7200, and the header stamps the
   * result. Seconds truncate; they never round up.
   */
  it('reads TLO across the whole sub-second band and truncates sub-minute seconds', () => {
    expect(formatTickLabel(0.4)).toBe('TLO');
    expect(formatTickLabel(-0.9)).toBe('TLO');
    expect(formatTickLabel(59.9)).toBe('T+00:00'); // still minute 0, so not TLO
    expect(formatTickLabel(119.9)).toBe('T+00:01'); // floor, not round
    expect(formatTickLabel(-119.9)).toBe('T-00:01');
    expect(formatTickLabel(43_261)).toBe('T+12:01');
  });
});

// ── C08: buildHoldMarkers — LAUNCH-lane hold annotations ────────────────────

const holdSnapshot = (released: string[]): HoldSnapshotLike => ({
  released: new Set(released),
  ackId: null,
});

describe('buildHoldMarkers (C08 LAUNCH-lane hold markers)', () => {
  it('emits one marker per HOLD_POINT only, on the LAUNCH lane', () => {
    const markers = buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, TET);
    // The default sequence carries exactly one HOLD_POINT (hold-s1-pressure).
    expect(markers).toHaveLength(1);
    const m = markers[0]!;
    expect(m.id).toBe('hold-marker-hold-s1-pressure');
    expect(m.lane).toBe('LAUNCH');
    expect(m.kind).toBe('hold');
    expect(m.endS).toBeNull(); // point event, like milestone/hold segments
  });

  it('places startS straight on the signed-MET axis and derives tMs via the anchor', () => {
    const markers = buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, TET);
    const m = markers[0]!;
    expect(m.startS).toBe(-60); // STAGE 1 PRESSURE holds at T-60
    expect(m.tMs).toBe(TET + -60 * 1000); // anchor + offset·1000
  });

  it('released snapshot flags the marker; pending defaults to false', () => {
    const releasedM = buildHoldMarkers(
      DEFAULT_PSLV_SEQUENCE,
      TET,
      holdSnapshot(['hold-s1-pressure']),
    );
    expect(releasedM[0]?.released).toBe(true);
    const pendingM = buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, TET, holdSnapshot([]));
    expect(pendingM[0]?.released).toBe(false);
    // Missing/null snapshot = everything pending.
    expect(buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, TET)[0]?.released).toBe(false);
    expect(buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, TET, null)[0]?.released).toBe(false);
  });

  it('abbreviates the label; fullLabel keeps the original text', () => {
    const markers = buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, TET);
    const m = markers[0]!;
    expect(m.fullLabel).toBe('STAGE 1 PRESSURE NORMAL');
    expect(m.label).toBe('HOLD S1 PRESS');
  });

  it('abbreviateHoldLabel: deterministic abbreviation for common hold labels', () => {
    expect(abbreviateHoldLabel('STAGE 1 PRESSURE NORMAL')).toBe('HOLD S1 PRESS');
    expect(abbreviateHoldLabel('STAGE 2 ENGINE CHILL')).toBe('HOLD S2 ENG');
    // Words not in the table pass through uppercased; digits merge into the
    // preceding token; output caps at 2 tokens after "HOLD".
    expect(abbreviateHoldLabel('range safety check')).toBe('HOLD RANGE SAFETY');
    expect(abbreviateHoldLabel('stage 12 pressure check')).toBe('HOLD S12 PRESS');
  });

  /**
   * K3R-16: the K3-48 shape — a label that ALREADY carries the canonical HOLD
   * prefix — had no case, and neither did the degenerate empty label. Pre-fix,
   * "HOLD STAGE 1 PRESSURE NORMAL" came out as "HOLD HOLD S1": doubled prefix
   * AND truncated, losing the pressure qualifier.
   *
   * Reachability: buildHoldMarkers calls this on `Milestone.label` verbatim
   * (timelineMath.ts:437), and the only shipped sequence is
   * DEFAULT_PSLV_SEQUENCE (launchSequence.ts:83-103 — no label begins with
   * "HOLD", none is empty), fed at MissionTimeline.tsx:364. So both cases
   * arrive through the public `Milestone[]` input a caller supplies, not
   * through the bundled data — pinned here because the idempotence is the
   * exported function's documented contract either way.
   */
  it('abbreviateHoldLabel: HOLD-prefixed labels stay single-prefixed (K3-48)', () => {
    expect(abbreviateHoldLabel('HOLD STAGE 1 PRESSURE NORMAL')).toBe('HOLD S1 PRESS');
    expect(abbreviateHoldLabel('HOLD AT STAGE 2 ENGINE CHILL')).toBe('HOLD S2 ENG');
    expect(abbreviateHoldLabel('HOLD FOR RANGE SAFETY CHECK')).toBe('HOLD RANGE SAFETY');
    // Idempotent: abbreviating an already-abbreviated label changes nothing.
    expect(abbreviateHoldLabel(abbreviateHoldLabel('STAGE 1 PRESSURE NORMAL'))).toBe('HOLD S1 PRESS');
    // Never the empty string — a blank diamond on the LAUNCH lane is unreadable.
    expect(abbreviateHoldLabel('')).toBe('HOLD');
    expect(abbreviateHoldLabel('   ')).toBe('HOLD');
    expect(abbreviateHoldLabel('HOLD')).toBe('HOLD');
    expect(abbreviateHoldLabel('HOLD AT')).toBe('HOLD');
    // A LEADING digit has no token to merge into, so it survives as its own.
    expect(abbreviateHoldLabel('7 MIN HOLD')).toBe('HOLD 7 MIN');
  });

  it('returns [] for empty milestones or no HOLD_POINTs', () => {
    expect(buildHoldMarkers([], TET)).toEqual([]);
    const noHolds: Milestone[] = DEFAULT_PSLV_SEQUENCE.map((m) => ({
      ...m,
      kind: m.kind === 'HOLD_POINT' ? 'EVENT' : m.kind,
    }));
    expect(buildHoldMarkers(noHolds, TET)).toEqual([]);
  });

  it('returns [] for a non-finite anchor (no honest placement, like buildRevSegments)', () => {
    expect(buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, Number.NaN)).toEqual([]);
    expect(buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it('drops non-finite tOffsetS milestones and sorts by startS', () => {
    const dirty: Milestone[] = [
      { id: 'h2', tOffsetS: 300, label: 'STAGE 2 PRESSURE NORMAL', owner: 'STAGE2', kind: 'HOLD_POINT' },
      { id: 'h1', tOffsetS: -60, label: 'STAGE 1 PRESSURE NORMAL', owner: 'STAGE1', kind: 'HOLD_POINT' },
      { id: 'bad', tOffsetS: Number.NaN, label: 'GHOST HOLD', owner: 'FLIGHT', kind: 'HOLD_POINT' },
    ];
    const markers = buildHoldMarkers(dirty, TET);
    expect(markers.map((m) => m.id)).toEqual(['hold-marker-h1', 'hold-marker-h2']);
    expect(markers[0]!.startS).toBeLessThan(markers[1]!.startS);
  });

  it('markers outside the timeline extent widen it only when outside (extent merge)', () => {
    // A hold at T+9000 sits beyond the milestone-only extent (T-600…T+3600):
    // the consumer merges it into the FIT window.
    const wide: Milestone[] = [
      ...DEFAULT_PSLV_SEQUENCE,
      { id: 'late-hold', tOffsetS: 9000, label: 'STAGE 4 PRESS CHECK', owner: 'STAGE4', kind: 'HOLD_POINT' },
    ];
    const markers = buildHoldMarkers(wide, TET);
    const late = markers.find((m) => m.id === 'hold-marker-late-hold');
    expect(late?.startS).toBe(9000);
    // Consumer-side contract: extent max = max(base.tMax, marker.startS).
    const base = buildTimeline({ milestones: DEFAULT_PSLV_SEQUENCE });
    expect(Math.max(base.tMax, late!.startS)).toBe(9000);
    // In-window holds never widen: the default hold (T-60) is inside T-600…T+3600.
    const inWindow = buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, TET);
    expect(inWindow.every((m) => m.startS >= base.tMin && m.startS <= base.tMax)).toBe(true);
  });
});

// ── K3R-17: the exports no spec imported ────────────────────────────────────

/**
 * The `--color-mcc-*` tokens DECLARED in the Tailwind v4 `@theme` block of
 * src/index.css (lines 10-30), written as the `var(…)` strings a consumer
 * uses. A token that is referenced but never declared resolves to nothing, so
 * the lane renders colourless — exactly how --color-mcc-warn / --color-mcc-crit
 * emptied the Kp badge in the bands it exists to signal (K3R-29).
 *
 * The list is stated here rather than read off the CSS for the same reason
 * groundWallMath.test.ts:328-341 states it: Vitest stubs CSS imports (a `?raw`
 * import of index.css resolves to the empty string) and a src-resident spec
 * cannot import node:fs without breaking `tsc -b`, whose tsconfig.app.json
 * admits no node types.
 */
const DECLARED_MCC_TOKENS: ReadonlySet<string> = new Set([
  'var(--color-mcc-void)',
  'var(--color-mcc-panel)',
  'var(--color-mcc-panel2)',
  'var(--color-mcc-line)',
  'var(--color-mcc-text)',
  'var(--color-mcc-dim)',
  'var(--color-mcc-nominal)',
  'var(--color-mcc-caution)',
  'var(--color-mcc-critical)',
  'var(--color-mcc-info)',
  'var(--color-mcc-accent)',
  'var(--color-mcc-crew)',
]);

/**
 * K3R-17: the row named four untested exports (formatMetClock,
 * signedNowSeconds, autoWindow, nearestHistoryIndex). All four ARE tested — in
 * the sibling spec MissionTimeline.test.ts (import block lines 23-47; suites at
 * 59 nearestHistoryIndex, 203 xToTime/formatMetClock, 372 resolveLiftoffEpochMs,
 * 582 signedNowSeconds/autoWindow). Re-counting the module's 32 value exports
 * against BOTH specs leaves exactly four with no importer anywhere:
 * TICK_STEPS_S, MAX_TICKS, LANE_COLOR, LANE_EMPTY — covered below. The rest of
 * the unimported names are the 14 `type`/`interface` exports, which have no
 * runtime behaviour to test.
 */
describe('TICK_STEPS_S / MAX_TICKS (step table and tick budget)', () => {
  it('pins the step table and the budget as independent literals', () => {
    expect(TICK_STEPS_S).toEqual([300, 900, 1800, 3600]); // 5 / 15 / 30 / 60 min
    expect(MAX_TICKS).toBe(12);
  });

  it('takes the 15-min step exactly when the 5-min step busts the budget', () => {
    // floor(3600/300) === 12 === MAX_TICKS and the comparison is `<=`, so the
    // fine step still wins AT the boundary (13 ticks over the hour) — the
    // interior the old suite never probed.
    expect(tickMarks(0, 3600)).toEqual([
      0, 300, 600, 900, 1200, 1500, 1800, 2100, 2400, 2700, 3000, 3300, 3600,
    ]);
    // One second more tips it: floor(3900/300) = 13 > 12 → coarsen to 900.
    // Before this case, NO test ever selected the 900 step.
    expect(tickMarks(0, 3900)).toEqual([0, 900, 1800, 2700, 3600]);
  });

  it('keeps the 60-min step when even that overflows (documented fallback)', () => {
    // floor(50000/3600) = 13 > 12 → the loop never breaks → the step stays the
    // LAST entry of the table and the rail honestly overruns MAX_TICKS.
    const ticks = tickMarks(0, 50_000);
    expect(ticks).toHaveLength(14);
    expect(ticks[0]).toBe(0);
    expect(ticks[13]).toBe(46_800);
    for (const t of ticks) expect(t % 3600).toBe(0);
  });
});

describe('LANE_COLOR / LANE_EMPTY (lane → theme token and placeholder tables)', () => {
  it('maps every lane — REV included — to the token the strip paints', () => {
    const expectedColor: Record<TimelineLane, string> = {
      LAUNCH: 'var(--color-mcc-info)',
      LEOP: 'var(--color-mcc-accent)',
      OPS: 'var(--color-mcc-nominal)',
      GS: 'var(--color-mcc-caution)',
      REV: 'var(--color-mcc-dim)', // quiet structural strip, not an alert
    };
    for (const lane of LANE_ORDER_WITH_REV) {
      const fill = LANE_COLOR[lane];
      // The literal pin comes FIRST: "all five differ from each other" would
      // stay green through any swap of two lanes (the K3R-10 failure shape).
      expect(fill).toBe(expectedColor[lane]);
      // …and the name must be one index.css declares — an undeclared token
      // paints nothing (MissionTimeline.tsx:114,646 use it as an SVG fill).
      expect(DECLARED_MCC_TOKENS.has(fill)).toBe(true);
    }
    // LANE_ORDER cannot see the opt-in REV lane, so the table's own key set is
    // asserted rather than trusted to the Record<TimelineLane, …> type.
    expect(Object.keys(LANE_COLOR)).toEqual([
      'LAUNCH',
      'LEOP',
      'OPS',
      'GS',
      'REV',
    ]);
  });

  it('gives every lane a non-empty placeholder message', () => {
    expect(LANE_EMPTY).toEqual({
      LAUNCH: 'NO LAUNCH NODES',
      LEOP: 'NO LEOP NODES',
      OPS: 'NO CAMPAIGN SCENARIOS',
      GS: 'NO PASSES COMPUTED',
      REV: 'NO ORBIT REVOLUTIONS',
    });
    // MissionTimeline.tsx:667 renders {LANE_EMPTY[lane]} verbatim: an empty
    // string is a silently blank lane instead of an honest placeholder.
    for (const lane of LANE_ORDER_WITH_REV) {
      expect(LANE_EMPTY[lane].length).toBeGreaterThan(0);
    }
  });
});


/**
 * NEW-TLM-SEEK0 (W70) — the four `?? 0` anchor sites at :387, :696, :774 and
 * :980 read index 0 of a POSSIBLY EMPTY array and substitute 0, i.e. T+0, as a
 * value rather than signalling absence. Measured verdict: every one of them sits
 * behind a length guard, so the empty case cannot reach them today —
 *   :383  buildRevSegments returns [] before :387 on < 2 usable samples;
 *   :766  seekTargetFromClick returns OUT_OF_BUFFER/index -1 when length === 0,
 *         which also makes :774 unreachable with an empty history;
 *   :728  nearestHistoryIndex returns -1 when n === 0, so the :696 fallback in
 *         linearNearestIndex is never entered with an empty array;
 *   :979  seekFlashText returns the explicit no-frames text before :980.
 * So this suite PINS the guards that keep the 0-substitutions unreachable. If a
 * future refactor drops one, these cases go red instead of the strip silently
 * drawing a fabricated T+0 anchor. No source change ships for this row: the
 * defect is latent, and a guard on a path nothing can reach is dead code.
 */
describe('NEW-TLM-SEEK0: empty input never yields a fabricated T+0 anchor', () => {
  it('seekTargetFromClick on empty history reports OUT_OF_BUFFER, never a seek', () => {
    const res = seekTargetFromClick(42, []);
    expect(res.outcome).toBe('OUT_OF_BUFFER');
    expect(res.index).toBe(-1);
  });
  it('nearestHistoryIndex returns -1 for an empty history (no index-0 fallback)', () => {
    expect(nearestHistoryIndex([], 5_000)).toBe(-1);
  });
  it('seekFlashText names the no-frames case instead of formatting index 0 as T+0', () => {
    expect(seekFlashText(seekTargetFromClick(5, []), [], 0, 0)).toBe('OUT OF BUFFER (no frames)');
  });
  it('buildRevSegments on an empty track returns [] rather than a T+0 segment', () => {
    expect(buildRevSegments([], 0)).toEqual([]);
  });
});