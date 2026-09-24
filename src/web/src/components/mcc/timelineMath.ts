/**
 * W5C (2026-09-19): timelineMath — PURE math behind the MissionTimeline strip.
 *
 * Maps the whole mission picture (launch/LEOP milestones, campaign scenarios,
 * campaign + live ground-station passes) onto ONE shared signed-MET axis
 * (seconds; negative = T-, 0 = liftoff) so the Gantt in MissionTimeline.tsx
 * is a pure render of `TimelineSegment[]` + a [tMin, tMax] window.
 *
 * Time-format note: the campaign's `at` stamps are "T+HH:MM" and pass
 * aos/los stamps are "T+HH:MM:SS" — parseCampaignAt() replicates
 * campaignOrchestrator.ts parseAtToSeconds() (HH:MM → h*3600 + m*60, so the
 * campaign's terminal "T+12:00" is 12 HOURS = 43200 s, matching the
 * "12-Hour LEOP Rehearsal" title) and extends it with the optional third
 * :SS group the pass stamps carry. The orchestrator's own 2-group regex
 * silently DROPS the SS of "T+00:02:30" (→120 s); this parser keeps it (→150 s).
 *
 * W6C (2026-09-19): fifth lane 'REV' — buildRevSegments() turns the
 * GroundTrackSample stream (utils/passLut shape) into one bar per orbital
 * revolution via ascending-equator-crossing detection (see its doc for why
 * that beats the antimeridian wrap-jump signal).
 *
 * A03 MAJOR-3 (2026-09-19, b04): axis unification. The strip speaks ONE
 * signed-MET axis, anchored at the mission clock's LIFTOFF epoch —
 * resolveLiftoffEpochMs() picks that anchor (actual liftoff post-rollover,
 * planned+completed-hold liftoff pre-rollover, twin-start fallback while the
 * clock is cold). Live GS passes and REV bars are placed through it, and
 * clicks are mapped onto the twin's 1 Hz history (which counts from the
 * TWIN start, a different origin) through axisToTwinSec()/twinSecToAxis()
 * using the same anchor pair — so the two clocks can never misalign.
 * Residual caveat (documented, not silently wrong): during an OPEN hold the
 * clock's snapshot is frozen while the twin keeps ticking, so the anchor
 * misses the open hold's elapsed seconds until the next clock publish
 * (≤1 s of drift on a 1 Hz buffer; post-liftoff holds do NOT drift because
 * the rollover pins liftoffAtMs to the actual instant).
 *
 * No React, no timers, no clock imports — same discipline as
 * launchSequence.ts / groundWallMath.ts: the component feeds values in,
 * this module hands back render-ready geometry.
 */
import type { Milestone } from './launchSequence';
import type { GroundTrackSample, PassRow } from '../../utils/passLut';

// ── types ───────────────────────────────────────────────────────────────────

/**
 * W6C: 'REV' is the fifth (opt-in) lane — multi-orbit revolution strips built
 * by buildRevSegments(). It is deliberately NOT part of LANE_ORDER (the base
 * 4-lane stack every consumer renders by default); see LANE_ORDER_WITH_REV.
 */
export type TimelineLane = 'LAUNCH' | 'LEOP' | 'OPS' | 'GS' | 'REV';

export type TimelineSegmentKind = 'milestone' | 'scenario' | 'pass' | 'hold' | 'rev';

/** One bar (endS set) or point event (endS null) on the shared MET axis. */
export interface TimelineSegment {
  id: string;
  lane: TimelineLane;
  label: string;
  /** Start, signed MET seconds (negative = T-). */
  startS: number;
  /** End, signed MET seconds; null = point event (milestone / hold). */
  endS: number | null;
  kind: TimelineSegmentKind;
}

/** Structural subset of the pslv-c59 campaign JSON the timeline consumes. */
export interface CampaignScenarioInput {
  at: string; // "T+HH:MM"
  scenario_id?: string;
  title?: string;
  time_limit_s?: number;
  pass?: { station?: string; aos?: string; los?: string }; // "T+HH:MM:SS"
}

export interface CampaignJsonInput {
  scenarios?: CampaignScenarioInput[];
}

export interface BuildTimelineInput {
  /** Campaign document (pslv-c59.json shape); null/undefined → no OPS lane. */
  campaignJson?: CampaignJsonInput | null;
  /** Launch/LEOP milestones (tOffsetS is already signed-MET-relative). */
  milestones?: readonly Milestone[];
  /** Live pass rows (wall-clock epoch ms; placed via metEpochMs). */
  passes?: readonly PassRow[];
  /** Wall-clock epoch ms of liftoff (MET = 0). null/omitted → passes skipped. */
  metEpochMs?: number | null;
}

export interface Timeline {
  /** All segments, sorted by startS ascending. */
  segments: TimelineSegment[];
  /** Earliest startS across all segments (signed MET s). */
  tMin: number;
  /** Latest end (endS ?? startS) across all segments (signed MET s). */
  tMax: number;
}

// ── constants ───────────────────────────────────────────────────────────────

/**
 * Base lane draw order, top → bottom. Pinned to the 4-lane stack (laneY()
 * geometry and timelineMath.test.ts depend on it). The W6C 'REV' lane is
 * opt-in — renderers append it only when ground-track samples are wired,
 * via LANE_ORDER_WITH_REV below.
 */
export const LANE_ORDER: readonly TimelineLane[] = ['LAUNCH', 'LEOP', 'OPS', 'GS'];

/** Full lane order when the REV lane is active (bottom lane, after GS). */
export const LANE_ORDER_WITH_REV: readonly TimelineLane[] = [...LANE_ORDER, 'REV'];

/**
 * LAUNCH/LEOP lane split: everything up to and including SPACECRAFT
 * SEPARATION (T+1320 in DEFAULT_PSLV_SEQUENCE) is the launch lane; the
 * post-separation early-orbit nodes (power-positive, TT&C, telemetry) are
 * the LEOP lane.
 */
export const LEOP_BOUNDARY_S = 1320;

/** Fallback window for an empty timeline: T-15 min … T+2 h. */
export const DEFAULT_T_MIN_S = -900;
export const DEFAULT_T_MAX_S = 7200;

/** Nice tick steps (s): 5 / 15 / 30 / 60 minutes, tried in order. */
export const TICK_STEPS_S: readonly number[] = [300, 900, 1800, 3600];

/** Target maximum tick count before coarsening the step. */
export const MAX_TICKS = 12;

// ── parsing ─────────────────────────────────────────────────────────────────

/**
 * Campaign stamp → signed MET seconds. "T+HH:MM" and "T+HH:MM:SS" are both
 * accepted; unparseable/missing input yields 0 (same contract as
 * campaignOrchestrator's parseAtToSeconds).
 */
export function parseCampaignAt(at: string | null | undefined): number {
  if (!at) return 0;
  const m = at.match(/T\+(\d+):(\d+)(?::(\d+))?/);
  if (!m) return 0;
  const [, hRaw, mRaw, sRaw] = m;
  const h = parseInt(hRaw ?? '0', 10);
  const min = parseInt(mRaw ?? '0', 10);
  const s = sRaw !== undefined ? parseInt(sRaw, 10) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(s)) return 0;
  return h * 3600 + min * 60 + s;
}

// ── builder ─────────────────────────────────────────────────────────────────

/**
 * Compose the whole-mission segment set on one signed-MET axis.
 * - Milestones → point events (endS null); HOLD_POINTs get kind 'hold';
 *   tOffsetS <= LEOP_BOUNDARY_S → LAUNCH lane, beyond → LEOP lane.
 * - Campaign scenarios → OPS bars [at, at + time_limit_s].
 * - Campaign passes (sc.pass.aos/los) → GS bars, directly on the MET axis.
 * - Live PassRows → GS bars via (epochMs − metEpochMs)/1000; dropped when
 *   metEpochMs is not finite (no honest placement exists without it).
 */
export function buildTimeline(input: BuildTimelineInput = {}): Timeline {
  const { campaignJson, milestones, passes, metEpochMs } = input;
  const segments: TimelineSegment[] = [];

  for (const m of milestones ?? []) {
    if (!Number.isFinite(m.tOffsetS)) continue;
    segments.push({
      id: `ms-${m.id}`,
      lane: m.tOffsetS <= LEOP_BOUNDARY_S ? 'LAUNCH' : 'LEOP',
      label: m.label,
      startS: m.tOffsetS,
      endS: null,
      kind: m.kind === 'HOLD_POINT' ? 'hold' : 'milestone',
    });
  }

  const scenarios = campaignJson?.scenarios ?? [];
  scenarios.forEach((sc, i) => {
    const startS = parseCampaignAt(sc.at);
    const limit = sc.time_limit_s;
    segments.push({
      id: `ops-${i}-${sc.scenario_id ?? 'scn'}`,
      lane: 'OPS',
      label: sc.title ?? sc.scenario_id ?? `SCENARIO ${i + 1}`,
      startS,
      endS: typeof limit === 'number' && Number.isFinite(limit) ? startS + limit : null,
      kind: 'scenario',
    });
    const p = sc.pass;
    if (p?.aos) {
      const aosS = parseCampaignAt(p.aos);
      const losS = p.los ? parseCampaignAt(p.los) : null;
      segments.push({
        id: `gs-c-${i}`,
        lane: 'GS',
        label: p.station ?? `PASS ${i + 1}`,
        startS: aosS,
        endS: losS !== null && losS >= aosS ? losS : null,
        kind: 'pass',
      });
    }
  });

  if (typeof metEpochMs === 'number' && Number.isFinite(metEpochMs)) {
    (passes ?? []).forEach((row, i) => {
      if (!Number.isFinite(row.aosMs) || !Number.isFinite(row.losMs)) return;
      const startS = (row.aosMs - metEpochMs) / 1000;
      const endS = Math.max((row.losMs - metEpochMs) / 1000, startS);
      segments.push({
        id: `gs-live-${i}-${row.stationId}`,
        lane: 'GS',
        label: row.stationId,
        startS,
        endS,
        kind: 'pass',
      });
    });
  }

  segments.sort((a, b) => a.startS - b.startS);

  let tMin = Number.POSITIVE_INFINITY;
  let tMax = Number.NEGATIVE_INFINITY;
  for (const s of segments) {
    if (s.startS < tMin) tMin = s.startS;
    const end = s.endS ?? s.startS;
    if (end > tMax) tMax = end;
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) {
    return { segments, tMin: DEFAULT_T_MIN_S, tMax: DEFAULT_T_MAX_S };
  }
  if (tMax - tMin < 1) tMax = tMin + 1; // degenerate-span guard
  return { segments, tMin, tMax };
}

// ── W6C: REV lane — one segment per orbital revolution ──────────────────────

/**
 * Ground-track samples → 'REV' lane segments, one per orbital revolution,
 * on the same signed-MET axis as buildTimeline (startS/endS = (tMs − met0Ms)/1000).
 *
 * Boundary signal: the ASCENDING equator crossing — consecutive samples where
 * latDeg goes from < 0 to >= 0. Chosen over the west→east longitude wrap
 * (antimeridian jump > 180°) because it is the robust one:
 *   1. An inclined LEO ground track crosses 180° longitude TWICE per
 *      revolution (northbound and southbound legs), so wrap-jump would split
 *      every revolution in half; the ascending node occurs exactly ONCE.
 *   2. Near the poles lonDeg is wildly discontinuous (a few km of motion can
 *      flip ±180°), producing false boundaries; latDeg has no such singularity.
 * The crossing time is linearly interpolated between the bracketing samples
 * (lat = 0), so boundaries land between 1 Hz samples, not a full step late.
 *
 * Contract:
 * - Non-finite samples are dropped, input is sorted ascending by tMs (same
 *   hygiene as computePasses); < 2 usable samples → [].
 * - Non-finite met0Ms → [] (no honest placement, mirrors the live-pass rule).
 * - The first segment opens at the first sample (even mid-revolution) and a
 *   trailing PARTIAL revolution is kept as its own segment — it is real
 *   coverage, just unfinished. Segments are contiguous, ordered, never overlap.
 * - Labels are "REV 1", "REV 2", … in time order; ids are "rev-<n>".
 */
export function buildRevSegments(
  trackSamples: readonly GroundTrackSample[],
  met0Ms: number,
): TimelineSegment[] {
  if (!Number.isFinite(met0Ms)) return [];
  const samples = trackSamples
    .filter(
      (s) =>
        Number.isFinite(s.tMs) && Number.isFinite(s.latDeg) && Number.isFinite(s.lonDeg),
    )
    .slice()
    .sort((a, b) => a.tMs - b.tMs);
  if (samples.length < 2) return [];

  const toMetS = (ms: number): number => (ms - met0Ms) / 1000;
  const segments: TimelineSegment[] = [];
  let revStartMs = samples[0]?.tMs ?? 0;
  let rev = 0;

  const closeRev = (endMs: number): void => {
    if (endMs <= revStartMs) return; // degenerate (boundary == current start)
    rev += 1;
    segments.push({
      id: `rev-${rev}`,
      lane: 'REV',
      label: `REV ${rev}`,
      startS: toMetS(revStartMs),
      endS: toMetS(endMs),
      kind: 'rev',
    });
    revStartMs = endMs;
  };

  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1]!;
    const cur = samples[i]!;
    if (prev.latDeg < 0 && cur.latDeg >= 0) {
      const dLat = cur.latDeg - prev.latDeg; // > 0 whenever the test passed
      const tCrossMs =
        dLat > 0 ? prev.tMs + ((cur.tMs - prev.tMs) * -prev.latDeg) / dLat : cur.tMs;
      closeRev(tCrossMs);
    }
  }
  closeRev(samples[samples.length - 1]?.tMs ?? revStartMs); // trailing partial

  return segments;
}

// ── C08: LAUNCH-lane hold annotations ───────────────────────────────────────

/**
 * C08 (2026-09-19): the slice of holdCoordinator state the marker builder
 * needs (launchSequence.HoldStateSnapshot shape — structural, no import of
 * the singleton itself; the component feeds the snapshot in).
 */
export interface HoldSnapshotLike {
  released?: ReadonlySet<string>;
  ackId?: string | null;
}

/**
 * A hold marker: the HOLD_POINT milestones as point events on the LAUNCH
 * lane, PLUS the released/pending state that the plain buildTimeline
 * milestone mapping cannot carry. Rendered by MissionTimeline as annotated
 * diamonds (pending = amber, released = dimmed + check) — NOT a new lane.
 */
export interface HoldMarker extends TimelineSegment {
  /** True once the crew RELEASE GO'd this hold (holdCoordinator.released). */
  released: boolean;
  /** Full (un-abbreviated) milestone label — tooltip text. */
  fullLabel: string;
  /** Absolute wall-clock epoch ms (axisEpochMs + tOffsetS·1000), for tests. */
  tMs: number;
}

/** Common launch-sequence words abbreviated for the tight lane strip. */
const HOLD_ABBREV: Readonly<Record<string, string>> = {
  STAGE: 'S',
  PRESSURE: 'PRESS',
  NORMAL: 'NORM',
  ENGINE: 'ENG',
  SEPARATION: 'SEP',
};

/** Maximum label tokens kept after the leading "HOLD". */
const HOLD_LABEL_MAX_TOKENS = 2;

/**
 * C08: abbreviate a hold label for the tight LAUNCH lane, deterministic and
 * pure. Digits merge into the preceding token ("STAGE 1" → "S1") and the
 * result is capped at HOLD_LABEL_MAX_TOKENS after the leading "HOLD":
 * "STAGE 1 PRESSURE NORMAL" → "HOLD S1 PRESS".
 */
export function abbreviateHoldLabel(label: string): string {
  const words = label.trim().toUpperCase().split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  for (const w of words) {
    if (/^\d+$/.test(w) && tokens.length > 0) {
      tokens[tokens.length - 1] = (tokens[tokens.length - 1] ?? '') + w;
      continue;
    }
    tokens.push(HOLD_ABBREV[w] ?? w);
  }
  return ['HOLD', ...tokens.slice(0, HOLD_LABEL_MAX_TOKENS)].join(' ');
}

/**
 * C08: HOLD_POINT milestones → LAUNCH-lane hold markers on the SAME signed
 * MET axis everything else uses. tOffsetS is already axis-relative (negative
 * = T-), so startS maps straight through; axisEpochMs (the ONE anchor the
 * passes/REV bars/clicks share — A03 MAJOR-3) is used for the absolute tMs
 * and validated the same way buildRevSegments validates met0Ms: a non-finite
 * anchor means no honest placement exists → [].
 *
 * released state comes from the holdCoordinator snapshot (never read the
 * module singleton here — pure function, the caller binds it via
 * useSyncExternalStore). A missing/null/empty snapshot means every hold is
 * pending. Output is sorted by startS ascending.
 */
export function buildHoldMarkers(
  milestones: readonly Milestone[],
  axisEpochMs: number,
  holdSnapshot?: HoldSnapshotLike | null,
): HoldMarker[] {
  if (!Number.isFinite(axisEpochMs)) return [];
  const released = holdSnapshot?.released;
  const markers: HoldMarker[] = [];
  for (const m of milestones) {
    if (m.kind !== 'HOLD_POINT' || !Number.isFinite(m.tOffsetS)) continue;
    markers.push({
      id: `hold-marker-${m.id}`,
      lane: 'LAUNCH',
      label: abbreviateHoldLabel(m.label),
      fullLabel: m.label,
      startS: m.tOffsetS,
      endS: null,
      kind: 'hold',
      released: released?.has(m.id) ?? false,
      tMs: axisEpochMs + m.tOffsetS * 1000,
    });
  }
  return markers.sort((a, b) => a.startS - b.startS);
}

// ── geometry ────────────────────────────────────────────────────────────────

/** Signed-MET t → pixel x in [0, width]; clamps outside the window. */
export function timeToX(tS: number, tMin: number, tMax: number, width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 0;
  if (!Number.isFinite(tS)) return 0;
  const span = tMax - tMin;
  if (!Number.isFinite(span) || span <= 0) return width / 2;
  const x = ((tS - tMin) / span) * width;
  return Math.min(width, Math.max(0, x));
}

/**
 * Lane center-y for the 4-lane stack of total `height` (top lane at 1/8).
 * A03 NIT-10: lanes outside the base stack (the opt-in 'REV', or any future
 * lane) return -1 — fail loudly for the caller to filter, instead of
 * silently collapsing onto the LAUNCH row via Math.max(0, -1).
 */
export function laneY(lane: TimelineLane, height: number): number {
  const idx = LANE_ORDER.indexOf(lane);
  if (idx < 0) return -1;
  const laneH = height / LANE_ORDER.length;
  return (idx + 0.5) * laneH;
}

// ── ticks ───────────────────────────────────────────────────────────────────

/**
 * Nice tick times (aligned to multiples of the chosen step) covering
 * [tMin, tMax]. Step is the first of 5/15/30/60 min whose tick count fits
 * within MAX_TICKS (60 min when even that overflows).
 */
export function tickMarks(tMin: number, tMax: number): number[] {
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) return [];
  const span = tMax - tMin;
  let step = TICK_STEPS_S[TICK_STEPS_S.length - 1] ?? 3600;
  for (const s of TICK_STEPS_S) {
    if (Math.floor(span / s) <= MAX_TICKS) {
      step = s;
      break;
    }
  }
  const ticks: number[] = [];
  for (let t = Math.ceil(tMin / step) * step; t <= tMax + 1e-9; t += step) {
    ticks.push(t === 0 ? 0 : t); // normalise -0 (ceil(-600/3600)*3600) → +0
  }
  return ticks;
}

/**
 * Tick stamp: "T-HH:MM" / "T+HH:MM" (total hours), liftoff reads "TLO".
 * A03 NIT-11: the hour is zero-padded to 2 digits so ticks line up with the
 * formatMetClock seek-flash style (T-00:15, not T-0:15).
 */
export function formatTickLabel(tS: number): string {
  if (Math.abs(tS) < 1) return 'TLO';
  const sign = tS < 0 ? 'T-' : 'T+';
  const totalMin = Math.floor(Math.abs(tS) / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// ── W6B: click-to-seek (replay scrub from the timeline) ─────────────────────

/**
 * A03 MAJOR-3: the clock fields resolveLiftoffEpochMs() reads — a structural
 * subset of the missionClock snapshot (never import the clock here; the
 * component feeds the values in).
 */
export interface LiftoffEpochInput {
  /** Planned liftoff (pre-rollover) or ACTUAL liftoff (post-rollover), epoch ms. */
  liftoffAtMs: number | null;
  /** True once the MET reference has passed (T+ territory). */
  liftoffReached: boolean;
  /** Accumulated COMPLETED hold seconds (folded into the anchor pre-liftoff). */
  holdOffsetS: number;
}

/**
 * A03 MAJOR-3: the strip's single axis anchor — the wall-clock epoch of
 * liftoff (axis T = 0) — derived from the mission clock, NOT from the twin:
 *  - post-rollover: `liftoffAtMs` is the ACTUAL liftoff instant (the clock's
 *    rollover/markLiftoff pin it there and zero holdOffsetS), used raw;
 *  - pre-rollover with a countdown armed: planned liftoff shifted by the
 *    COMPLETED pre-liftoff holds (actual T-0 = planned + holdOffsetS), which
 *    keeps the anchor consistent with the NOW line's −T- readout;
 *  - cold clock (liftoffAtMs null/non-finite): fall back to the twin-start
 *    epoch so passes/REV still place honestly and clicks map 1:1 (the axis
 *    then simply IS twin time).
 * Residual caveat: an OPEN hold's elapsed seconds are not in holdOffsetS
 * until resume(), so the anchor trails the slipping liftoff while a hold is
 * open (≤1 s of visible drift; the clock snapshot is frozen then anyway).
 */
export function resolveLiftoffEpochMs(
  clock: LiftoffEpochInput,
  twinStartEpochMs: number,
): number {
  if (clock.liftoffAtMs === null || !Number.isFinite(clock.liftoffAtMs)) {
    return twinStartEpochMs;
  }
  if (clock.liftoffReached) return clock.liftoffAtMs;
  const offset = Number.isFinite(clock.holdOffsetS) ? clock.holdOffsetS * 1000 : 0;
  return clock.liftoffAtMs + offset;
}

/**
 * A03 MAJOR-3: seconds to ADD to an axis (signed-MET) time to reach the
 * twin-history frame time: the wall gap between the axis anchor and the
 * twin's own start (history `timeSec` counts from twin start). Non-finite
 * inputs → 0 (identity: axis already speaks twin time).
 */
export function twinAxisOffsetSec(axisEpochMs: number, twinStartEpochMs: number): number {
  if (!Number.isFinite(axisEpochMs) || !Number.isFinite(twinStartEpochMs)) return 0;
  return (axisEpochMs - twinStartEpochMs) / 1000;
}

/** A03 MAJOR-3: axis click (signed MET s) → twin-history seconds. */
export function axisToTwinSec(
  axisS: number,
  axisEpochMs: number,
  twinStartEpochMs: number,
): number {
  if (!Number.isFinite(axisS)) return Number.NaN;
  return axisS + twinAxisOffsetSec(axisEpochMs, twinStartEpochMs);
}

/** A03 MAJOR-3: twin-history seconds → axis (signed MET) time (flash chip). */
export function twinSecToAxis(
  twinS: number,
  axisEpochMs: number,
  twinStartEpochMs: number,
): number {
  if (!Number.isFinite(twinS)) return Number.NaN;
  return twinS - twinAxisOffsetSec(axisEpochMs, twinStartEpochMs);
}

/** Minimal shape of a 1 Hz history frame the seek math needs (mission-clock s). */
export interface HistoryFrameLike {
  timeSec: number;
}

/** Outcome of a timeline click mapped onto the bounded replay history. */
export interface SeekResult {
  /** 'SEEK' = a real frame exists to land on; 'OUT_OF_BUFFER' = honest no-op. */
  outcome: 'SEEK' | 'OUT_OF_BUFFER';
  /** History index to hand to `twinStore.handleSeek` (SEEK only; else -1). */
  index: number;
  /** The clicked time in ms (signed MET × 1000). */
  targetMs: number;
  /** The frame time we actually land on in ms (SEEK only; else === targetMs). */
  snappedMs: number;
}

/**
 * Binary-search the index of the frame whose `tMs` is nearest `targetMs`.
 * `samples` MUST be ascending by `tMs` (the store's history is chronological).
 * Clamps to the first/last frame when the target falls outside the sampled
 * span; ties prefer the earlier frame. Returns -1 on empty input or a
 * non-finite target.
 */
export function nearestHistoryIndex(
  samples: readonly { tMs: number }[],
  targetMs: number,
): number {
  const n = samples.length;
  if (n === 0 || !Number.isFinite(targetMs)) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = samples[mid]?.tMs ?? NaN;
    if (v === targetMs) return mid;
    if (v < targetMs) lo = mid + 1;
    else hi = mid - 1;
  }
  // `lo` is the insertion point; the nearest frame is lo-1 or lo (clamped).
  const a = lo - 1;
  const b = lo;
  if (a < 0) return 0;
  if (b >= n) return n - 1;
  const da = Math.abs((samples[a]?.tMs ?? 0) - targetMs);
  const db = Math.abs((samples[b]?.tMs ?? 0) - targetMs);
  return da <= db ? a : b;
}

/**
 * Map a clicked time `tS` (seconds, in the SAME frame as the history's
 * `timeSec` — A03 MAJOR-3: callers whose axis is clock-MET must convert via
 * axisToTwinSec() first) onto the bounded 1 Hz replay history. A target
 * strictly outside `[firstFrame, lastFrame]` is reported as OUT_OF_BUFFER
 * with index -1 — the caller must NOT fake-seek. When inside, the nearest
 * available frame wins (SEEK). Empty history is always OUT_OF_BUFFER.
 */
export function seekTargetFromClick(
  tS: number,
  history: readonly HistoryFrameLike[],
): SeekResult {
  const targetMs = Number.isFinite(tS) ? tS * 1000 : NaN;
  if (history.length === 0 || !Number.isFinite(targetMs)) {
    return {
      outcome: 'OUT_OF_BUFFER',
      index: -1,
      targetMs: Number.isFinite(targetMs) ? targetMs : 0,
      snappedMs: Number.isFinite(targetMs) ? targetMs : 0,
    };
  }
  const firstMs = (history[0]?.timeSec ?? 0) * 1000;
  const lastMs = (history[history.length - 1]?.timeSec ?? 0) * 1000;
  if (targetMs < firstMs || targetMs > lastMs) {
    return { outcome: 'OUT_OF_BUFFER', index: -1, targetMs, snappedMs: targetMs };
  }
  const samples = history.map((h) => ({ tMs: h.timeSec * 1000 }));
  const index = nearestHistoryIndex(samples, targetMs);
  if (index < 0) {
    return { outcome: 'OUT_OF_BUFFER', index: -1, targetMs, snappedMs: targetMs };
  }
  return { outcome: 'SEEK', index, targetMs, snappedMs: samples[index]?.tMs ?? targetMs };
}

/** Pixel x in [0, width] → signed-MET t (inverse of timeToX; clamps outside). */
export function xToTime(x: number, tMin: number, tMax: number, width: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(width) || width <= 0) return tMin;
  const span = tMax - tMin;
  if (!Number.isFinite(span) || span <= 0) return tMin;
  const frac = Math.min(1, Math.max(0, x / width));
  return tMin + frac * span;
}

/** Signed-MET seconds → "T+HH:MM:SS" / "T-HH:MM:SS" clock stamp (seek flash). */
export function formatMetClock(tS: number): string {
  if (!Number.isFinite(tS)) return 'T+00:00:00';
  const sign = tS < 0 ? 'T-' : 'T+';
  const a = Math.floor(Math.abs(tS));
  const h = Math.floor(a / 3600);
  const m = Math.floor((a % 3600) / 60);
  const s = a % 60;
  return `${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ── W54-M6: composited derivation for the MissionTimeline panel ─────────────
// Extracted (behaviour-neutral) from MissionTimeline.tsx to bring the panel
// back under the file ceiling; every function below is pure and unit-pinned.

/** A signed-MET window on the axis ([min, max] seconds). */
export interface TimelineWindow {
  min: number;
  max: number;
}

/** Lane label colours (CSS variables the panel's theme resolves). */
export const LANE_COLOR: Record<TimelineLane, string> = {
  LAUNCH: 'var(--color-mcc-info)',
  LEOP: 'var(--color-mcc-accent)',
  OPS: 'var(--color-mcc-nominal)',
  GS: 'var(--color-mcc-caution)',
  REV: 'var(--color-mcc-dim)', // W6C: quiet structural strip, not an alert
};

/** Empty-lane placeholder text. */
export const LANE_EMPTY: Record<TimelineLane, string> = {
  LAUNCH: 'NO LAUNCH NODES',
  LEOP: 'NO LEOP NODES',
  OPS: 'NO CAMPAIGN SCENARIOS',
  GS: 'NO PASSES COMPUTED',
  REV: 'NO ORBIT REVOLUTIONS',
};

/**
 * W54-M6: merge the C08 hold markers and W6C REV segments onto a base
 * timeline from buildTimeline() — the exact composition the panel's tl memo
 * performed, moved here verbatim in behaviour.
 *
 * - Hold markers ride the LAUNCH lane; their extents merge only when they
 *   fall OUTSIDE the existing span (FIT then shows the upcoming hold without
 *   wasting window on nothing new).
 * - When holds extend the span the base returns with the widened window and
 *   NO REV merge — the original component's early return, preserved so the
 *   render contract is unchanged.
 * - Otherwise REV segments join the base set (sorted by startS) and the
 *   extent is re-derived over the merged list; the degenerate-span guard
 *   widens tMax to tMin + 1 s.
 */
export function extendTimeline(
  base: Timeline,
  holdMarkers: readonly HoldMarker[],
  revSegs: readonly TimelineSegment[],
): Timeline {
  let tMin = base.tMin;
  let tMax = base.tMax;
  for (const m of holdMarkers) {
    if (m.startS < tMin) tMin = m.startS;
    if (m.startS > tMax) tMax = m.startS;
  }
  if (tMin !== base.tMin || tMax !== base.tMax) {
    if (tMax - tMin < 1) tMax = tMin + 1;
    return { ...base, tMin, tMax };
  }
  if (revSegs.length === 0) return base;
  const segments = [...base.segments, ...revSegs].sort((a, b) => a.startS - b.startS);
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const s of segments) {
    if (s.startS < lo) lo = s.startS;
    const end = s.endS ?? s.startS;
    if (end > hi) hi = end;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return base;
  if (hi - lo < 1) hi = lo + 1;
  return { segments, tMin: lo, tMax: hi };
}

/** Clock fields the signed-NOW derivation reads (structural, like LiftoffEpochInput). */
export interface NowClockInput {
  liftoffReached: boolean;
  metSeconds: number;
  tMinusSeconds: number | null;
}

/**
 * Signed console time driving the NOW line: MET once liftoff is in, −T-
 * through the count, null while the clock is cold.
 */
export function signedNowSeconds(clock: NowClockInput): number | null {
  return clock.liftoffReached
    ? clock.metSeconds
    : clock.tMinusSeconds !== null
      ? -clock.tMinusSeconds
      : null;
}

/**
 * The AUTO follow window: T-15 min … T+2 h around now (the DEFAULT_T_MIN_S /
 * DEFAULT_T_MAX_S constants hold those offsets); falls back to the full
 * timeline extent while the clock is cold (nowS null).
 */
export function autoWindow(nowS: number | null, tl: Timeline): TimelineWindow {
  if (nowS === null) return { min: tl.tMin, max: tl.tMax };
  return { min: nowS + DEFAULT_T_MIN_S, max: nowS + DEFAULT_T_MAX_S };
}

/**
 * Rendered lane stack: compact video-wall tiles are LAUNCH + GS only; the
 * full panel appends REV only when ground-track samples are wired.
 */
export function selectLanes(compact: boolean, revActive: boolean): TimelineLane[] {
  if (compact) return ['LAUNCH', 'GS'];
  return revActive ? [...LANE_ORDER_WITH_REV] : [...LANE_ORDER];
}

/**
 * Segments whose lane is rendered AND whose span intersects the window
 * (point events need only their start inside it).
 */
export function visibleSegments(
  segments: readonly TimelineSegment[],
  lanes: readonly TimelineLane[],
  win: TimelineWindow,
): TimelineSegment[] {
  return segments.filter(
    (s) =>
      lanes.includes(s.lane) &&
      (s.endS ?? s.startS) >= win.min &&
      s.startS <= win.max,
  );
}

/**
 * Seek-flash text for the click handler (W6B): the SEEK stamp, or the honest
 * OUT-OF-BUFFER message printing the ACTUAL retained span in axis time
 * (NIT-14 — no hardcoded buffer cap).
 */
export function seekFlashText(
  res: SeekResult,
  live: readonly HistoryFrameLike[],
  axisEpochMs: number,
  twinStartEpochMs: number,
): string {
  const toAxis = (twinS: number): string =>
    formatMetClock(twinSecToAxis(twinS, axisEpochMs, twinStartEpochMs));
  if (res.outcome === 'SEEK') return `SEEK → ${toAxis(res.snappedMs / 1000)}`;
  if (live.length === 0) return 'OUT OF BUFFER (no frames)';
  const first = live[0]?.timeSec ?? 0;
  const last = live[live.length - 1]?.timeSec ?? 0;
  return `OUT OF BUFFER (${toAxis(first)}…${toAxis(last)})`;
}
