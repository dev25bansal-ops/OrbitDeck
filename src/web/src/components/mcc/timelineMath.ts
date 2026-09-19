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
 * No React, no timers, no clock imports — same discipline as
 * launchSequence.ts / groundWallMath.ts: the component feeds values in,
 * this module hands back render-ready geometry.
 */
import type { Milestone } from './launchSequence';
import type { PassRow } from '../../utils/passLut';

// ── types ───────────────────────────────────────────────────────────────────

export type TimelineLane = 'LAUNCH' | 'LEOP' | 'OPS' | 'GS';

export type TimelineSegmentKind = 'milestone' | 'scenario' | 'pass' | 'hold';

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

/** Lane draw order, top → bottom. */
export const LANE_ORDER: readonly TimelineLane[] = ['LAUNCH', 'LEOP', 'OPS', 'GS'];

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

/** Lane center-y for the 4-lane stack of total `height` (top lane at 1/8). */
export function laneY(lane: TimelineLane, height: number): number {
  const idx = Math.max(0, LANE_ORDER.indexOf(lane));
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

/** Tick stamp: "T-H:MM" / "T+H:MM" (total hours), liftoff reads "TLO". */
export function formatTickLabel(tS: number): string {
  if (Math.abs(tS) < 1) return 'TLO';
  const sign = tS < 0 ? 'T-' : 'T+';
  const totalMin = Math.floor(Math.abs(tS) / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${sign}${h}:${String(m).padStart(2, '0')}`;
}

// ── W6B: click-to-seek (replay scrub from the timeline) ─────────────────────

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
 * Map a clicked signed-MET time `tS` (seconds) onto the bounded 1 Hz replay
 * history. A target strictly outside `[firstFrame, lastFrame]` is reported as
 * OUT_OF_BUFFER with index -1 — the caller must NOT fake-seek. When inside,
 * the nearest available frame wins (SEEK). Empty history is always OUT_OF_BUFFER.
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
