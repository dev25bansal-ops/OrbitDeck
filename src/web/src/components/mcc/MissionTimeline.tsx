/**
 * W5C (2026-09-19): MissionTimeline — the NASA mission-control timeline strip.
 *
 * One horizontal Gantt of the whole mission picture on a single signed-MET
 * axis: LAUNCH milestones (cyan points), LEOP milestones (blue points),
 * OPS campaign scenarios (green bars from pslv-c59.json) and GS passes
 * (amber bars — campaign aos/los plus the live M05a pass LUT from the twin).
 * All segment math is the pure timelineMath module; this file is projection,
 * chrome and the 1 Hz NOW line (useMissionClock's own cadence — the physics
 * tick is never touched for the clock, only for the pass LUT slice).
 *
 * Window: by default AUTO — T-15 min … T+2 h around now (full extent while
 * the console clock is cold); FIT snaps to the whole campaign, ±1H shifts
 * (which leaves AUTO), AUTO resumes following. Hover tooltips are native
 * SVG <title> children.
 *
 * W6C: a fifth REV lane (mcc-dim strips, one bar per orbital revolution,
 * "REVS n" badge) renders only when the caller wires `trackSamples`.
 *
 * compact = video-wall tile: LAUNCH + GS lanes only, no header/controls
 * (REV never appears in compact mode). A03 MINOR-6: compact tiles are
 * display-only — click-to-seek is DISABLED there unless the caller opts in
 * via `seekEnabled` (default: !compact).
 *
 * A03 audit fixes (2026-09-19, b04):
 *  - MAJOR-2: seekTo reads `twinStore.getSnapshot().history` AT CLICK TIME
 *    (the render-time slice was stale by up to a frame and empty after a
 *    mission reset, which made a "SEEK" chip lie about a no-op).
 *  - MAJOR-3: ONE axis anchor. Live GS passes + REV bars place through
 *    resolveLiftoffEpochMs() (the mission clock's liftoff epoch — actual
 *    post-rollover, planned+completed-holds pre-rollover, twin-start only
 *    while the clock is cold), and clicks map onto the twin's history
 *    (which counts from the TWIN start) via axisToTwinSec(). Residual
 *    caveat, honestly stated: while a hold is OPEN the clock snapshot is
 *    frozen, so the anchor trails a pre-liftoff hold's slipping liftoff by
 *    the open duration until resume() (post-liftoff holds do not drift —
 *    the rollover pins liftoffAtMs to the actual instant). The seek flash
 *    and OUT-OF-BUFFER span print axis (clock-MET) times — the language of
 *    the strip the user clicked.
 *  - NIT-14: the OUT-OF-BUFFER message no longer hardcodes the store's
 *    120-frame cap (HISTORY_CAP is module-private in twinStore, which is
 *    frozen for this builder); it prints the ACTUAL retained buffer span
 *    instead, which is strictly more honest and survives a cap change.
 *
 * Docking: the integrator owns placement (bottom dock / window manager);
 * this component only fills its box.
 */
import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useMissionClock } from '../../hooks/useMissionClock';
import { useTwinSlice } from '../../state/twinStoreHooks';
import { twinStore } from '../../state/twinStore';
import { deriveTrackSamples } from '../../utils/mccTrack';
import { computePasses, type GroundTrackSample } from '../../utils/passLut';
import { GROUND_STATIONS } from '../../data/groundStations';
import {
  DEFAULT_PSLV_SEQUENCE,
  formatOffsetLabel,
  holdCoordinator,
} from './launchSequence';
import campaignJson from '../../data/pslv-c59.json';
import {
  axisToTwinSec,
  buildHoldMarkers,
  buildRevSegments,
  buildTimeline,
  formatMetClock,
  formatTickLabel,
  resolveLiftoffEpochMs,
  seekTargetFromClick,
  tickMarks,
  timeToX,
  twinSecToAxis,
  xToTime,
  LANE_ORDER,
  LANE_ORDER_WITH_REV,
  type HoldMarker,
  type Timeline,
  type TimelineLane,
  type TimelineSegment,
} from './timelineMath';

export interface MissionTimelineProps {
  /** Wrapper sizing/placement classes (integrator's call). */
  className?: string;
  /** Video-wall tile: LAUNCH + GS lanes, no controls. */
  compact?: boolean;
  /**
   * A03 MINOR-6: click-to-seek master switch. Default `!compact` — video
   * wall tiles are display-only and must not scrub the shared replay when
   * clicked. When false, glyphs/axis drop their click handlers, pointer
   * affordances and "click to seek" tooltip hints entirely.
   */
  seekEnabled?: boolean;
  /**
   * W6B: testability seam for click-to-seek. When omitted, a click wires
   * straight to the twin store (`setIsLive(false)` + `handleSeek(index)`,
   * exactly how the replay bar scrubs). When provided, it REPLACES the store
   * wiring (the flash chip still shows) so tests can observe the outcome.
   * A03 MAJOR-3: `tMs` is the seek TARGET in twin-history frame ms (the
   * clicked axis time after the clock-MET → twin-seconds conversion).
   */
  onSeek?: (tMs: number, outcome: 'SEEK' | 'OUT_OF_BUFFER') => void;
  /**
   * W6C: REV lane seam. When provided, a fifth 'REV' lane renders one
   * mcc-dim strip per orbital revolution (buildRevSegments on the shared
   * MET axis) plus a "REVS n" count badge. Omitted = no REV lane —
   * MccWorkspace passes none today; the orchestrator wires the twin's
   * ground track here. Ignored in compact mode (video wall stays 2 lanes).
   */
  trackSamples?: GroundTrackSample[];
}

// ── layout constants ────────────────────────────────────────────────────────

const GUTTER = 56; // lane-label column
const AXIS_H = 18; // tick band
const LANE_H = 30;
const LANE_H_COMPACT = 26;

const LANE_COLOR: Record<TimelineLane, string> = {
  LAUNCH: 'var(--color-mcc-info)',
  LEOP: 'var(--color-mcc-accent)',
  OPS: 'var(--color-mcc-nominal)',
  GS: 'var(--color-mcc-caution)',
  REV: 'var(--color-mcc-dim)', // W6C: quiet structural strip, not an alert
};

const LANE_EMPTY: Record<TimelineLane, string> = {
  LAUNCH: 'NO LAUNCH NODES',
  LEOP: 'NO LEOP NODES',
  OPS: 'NO CAMPAIGN SCENARIOS',
  GS: 'NO PASSES COMPUTED',
  REV: 'NO ORBIT REVOLUTIONS',
};

interface Win {
  min: number;
  max: number;
}

// ── segment glyph ───────────────────────────────────────────────────────────

const SegmentGlyph: React.FC<{
  seg: TimelineSegment;
  win: Win;
  plotW: number;
  y: number;
  /** W6B: click the glyph → seek the replay to this segment's start moment. */
  onPick: (seg: TimelineSegment) => void;
  /** A03 MINOR-6: false = display-only tile (no seek, no pointer hints). */
  seekEnabled: boolean;
}> = ({ seg, win, plotW, y, onPick, seekEnabled }) => {
  const color = LANE_COLOR[seg.lane];
  const x1 = GUTTER + timeToX(seg.startS, win.min, win.max, plotW);
  const tooltip =
    (seg.endS === null
      ? `${seg.label} @ ${formatOffsetLabel(seg.startS)}`
      : `${seg.label} ${formatOffsetLabel(seg.startS)} → ${formatOffsetLabel(seg.endS)}`) +
    (seekEnabled ? ' · click to seek replay' : '');
  const pick = (e: React.MouseEvent): void => {
    if (!seekEnabled) return; // MINOR-6: compact tiles never capture clicks.
    // Own the click — the svg-level axis handler must not double-seek.
    e.stopPropagation();
    onPick(seg);
  };

  if (seg.endS === null) {
    // Point event: milestone dot / hold diamond.
    return seg.kind === 'hold' ? (
      <rect
        x={x1 - 4}
        y={y - 4}
        width={8}
        height={8}
        transform={`rotate(45 ${x1} ${y})`}
        fill="var(--color-mcc-caution)"
        stroke="var(--color-mcc-void)"
        strokeWidth={1}
        className={seekEnabled ? 'cursor-help' : undefined}
        onClick={pick}
      >
        <title>{tooltip}</title>
      </rect>
    ) : (
      <circle
        cx={x1}
        cy={y}
        r={3.5}
        fill={color}
        stroke="var(--color-mcc-void)"
        strokeWidth={1}
        className={seekEnabled ? 'cursor-help' : undefined}
        onClick={pick}
      >
        <title>{tooltip}</title>
      </circle>
    );
  }

  const x2 = GUTTER + timeToX(seg.endS, win.min, win.max, plotW);
  const w = Math.max(2, x2 - x1);
  const h = seg.kind === 'scenario' ? 14 : 10;
  return (
    <g className={seekEnabled ? 'cursor-help' : undefined} onClick={pick}>
      <rect
        x={x1}
        y={y - h / 2}
        width={w}
        height={h}
        rx={2}
        fill={color}
        fillOpacity={0.28}
        stroke={color}
        strokeOpacity={0.85}
        strokeWidth={1}
      >
        <title>{tooltip}</title>
      </rect>
      {w > 46 && (
        <text
          x={x1 + 4}
          y={y + 3}
          fontSize={9}
          fill="var(--color-mcc-text)"
          className="select-none"
          pointerEvents="none"
        >
          <title>{tooltip}</title>
          {seg.label.slice(0, Math.floor((w - 8) / 5.5))}
        </text>
      )}
    </g>
  );
};

// ── C08: hold marker glyph ──────────────────────────────────────────────────

/**
 * C08: one LAUNCH-lane hold annotation — a small diamond + abbreviated
 * label. Pending holds render amber (mcc-caution); released holds render
 * dimmed with a check suffix so the crew sees the hold was RELEASE GO'd at
 * a glance. Clicking seeks to the hold's tOffset (same seekTo path as the
 * segment glyphs — stopPropagation keeps the axis handler from
 * double-seeking); display-only tiles drop the handler entirely (MINOR-6).
 */
const HoldMarkerGlyph: React.FC<{
  marker: HoldMarker;
  win: Win;
  plotW: number;
  y: number;
  onPick: (marker: HoldMarker) => void;
  seekEnabled: boolean;
}> = ({ marker, win, plotW, y, onPick, seekEnabled }) => {
  const x = GUTTER + timeToX(marker.startS, win.min, win.max, plotW);
  const fill = marker.released ? 'var(--color-mcc-dim)' : 'var(--color-mcc-caution)';
  const tooltip =
    `${marker.fullLabel} @ ${formatOffsetLabel(marker.startS)} · ` +
    (marker.released ? 'RELEASED' : 'PENDING') +
    (seekEnabled ? ' · click to seek replay' : '');
  const pick = (e: React.MouseEvent): void => {
    if (!seekEnabled) return;
    e.stopPropagation(); // own the click — no double-seek from the axis handler
    onPick(marker);
  };
  return (
    <g
      data-testid={`timeline-hold-${marker.id}`}
      className={seekEnabled ? 'cursor-help' : undefined}
      onClick={pick}
    >
      <rect
        x={x - 3.5}
        y={y - 3.5}
        width={7}
        height={7}
        transform={`rotate(45 ${x} ${y})`}
        fill={fill}
        fillOpacity={marker.released ? 0.45 : 0.9}
        stroke="var(--color-mcc-void)"
        strokeWidth={1}
      >
        <title>{tooltip}</title>
      </rect>
      <text
        x={x + 7}
        y={y + 3}
        fontSize={8}
        fontWeight={700}
        fill={marker.released ? 'var(--color-mcc-dim)' : 'var(--color-mcc-caution)'}
        className="select-none"
        pointerEvents="none"
      >
        <title>{tooltip}</title>
        {marker.label}
        {marker.released ? ' ✓' : ''}
      </text>
    </g>
  );
};

// ── panel ───────────────────────────────────────────────────────────────────

export const MissionTimeline: React.FC<MissionTimelineProps> = ({
  className = '',
  compact = false,
  seekEnabled,
  onSeek,
  trackSamples,
}) => {
  // A03 MINOR-6: display-only tiles (compact) never capture clicks unless
  // the caller explicitly opts in.
  const seekOn = seekEnabled ?? !compact;
  const clock = useMissionClock();

  // Live pass LUT: the same ~1 Hz slice + 10 s track memo pattern as the
  // ground-wall window tile (twin tick only feeds passes, never the NOW line).
  const state = useTwinSlice(
    (s) => s.state,
    (st) => `t${Math.floor(st.timestamp / 1000)}`,
  );
  const memoKey = Math.floor(state.missionTimeSeconds / 10);
  const samples = useMemo(
    () => deriveTrackSamples(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memoKey, state.spacecraftModel.id],
  );
  const passes = useMemo(
    () =>
      computePasses(samples, GROUND_STATIONS, {
        altitudeKm: state.altitudeKm || 550,
      }),
    [samples, state.altitudeKm],
  );
  // A03 MAJOR-3: the twin's OWN start epoch (history `timeSec` counts from
  // here) — deliberately NOT the strip's axis anchor anymore.
  const twinStartEpochMs = state.timestamp - state.missionTimeSeconds * 1000;
  // The single axis anchor: the mission clock's liftoff epoch (planned
  // pre-rollover, actual post-rollover, twin-start only while the clock is
  // cold). Live GS passes AND REV bars place through it, and clicks map
  // onto the twin history through the same pair (axisToTwinSec) — one
  // anchor, three clocks, zero silent skew. Residual open-hold caveat is
  // documented in the module header + resolveLiftoffEpochMs().
  const axisEpochMs = resolveLiftoffEpochMs(clock, twinStartEpochMs);

  // W6C: REV lane segments — only when the caller wires a ground track
  // (compact mode drops the lane below, so the math simply goes unused).
  const revActive = !compact && trackSamples != null;
  const revSegs = useMemo(
    () => (revActive ? buildRevSegments(trackSamples ?? [], axisEpochMs) : []),
    [revActive, trackSamples, axisEpochMs],
  );

  // C08: released/acked hold bookkeeping (module singleton, shared with the
  // LaunchSequencer) — a RELEASE GO anywhere re-renders the strip so the
  // hold marker flips pending → released.
  const holdState = useSyncExternalStore(
    holdCoordinator.subscribe,
    holdCoordinator.getSnapshot,
    holdCoordinator.getSnapshot,
  );

  // C08: LAUNCH-lane hold markers — HOLD_POINT milestones only, placed via
  // the SAME axis anchor the passes/REV bars use (A03 MAJOR-3). No new lane.
  const holdMarkers = useMemo(
    () => buildHoldMarkers(DEFAULT_PSLV_SEQUENCE, axisEpochMs, holdState),
    [axisEpochMs, holdState],
  );

  const tl = useMemo<Timeline>(() => {
    const base = buildTimeline({
      campaignJson,
      milestones: DEFAULT_PSLV_SEQUENCE,
      passes,
      metEpochMs: axisEpochMs,
    });
    // C08: hold markers ride the LAUNCH lane; their extents merge only when
    // they fall OUTSIDE the existing span (same rule as the REV merge below)
    // so FIT shows the upcoming hold without wasting window on nothing new.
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
    // Merge REV bars onto the shared MET axis and re-derive the extent so
    // FIT sees the whole orbit picture.
    const segments = [...base.segments, ...revSegs].sort((a, b) => a.startS - b.startS);
    tMin = Number.POSITIVE_INFINITY;
    tMax = Number.NEGATIVE_INFINITY;
    for (const s of segments) {
      if (s.startS < tMin) tMin = s.startS;
      const end = s.endS ?? s.startS;
      if (end > tMax) tMax = end;
    }
    if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return base;
    if (tMax - tMin < 1) tMax = tMin + 1;
    return { segments, tMin, tMax };
  }, [passes, axisEpochMs, revSegs, holdMarkers]);

  // Signed console time driving the NOW line (null = cold clock).
  const nowS = clock.liftoffReached
    ? clock.metSeconds
    : clock.tMinusSeconds !== null
      ? -clock.tMinusSeconds
      : null;

  // null = AUTO (follow now); explicit Win = FIT/shift until AUTO resumes.
  const [win, setWin] = useState<Win | null>(null);
  const eff: Win =
    win ??
    (nowS !== null
      ? { min: nowS - 900, max: nowS + 7200 }
      : { min: tl.tMin, max: tl.tMax });

  // Pixel width from the box (SVG text must not stretch with viewBox).
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [widthPx, setWidthPx] = useState(720);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = (): void => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidthPx(w);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // REV is opt-in: the fifth lane only joins the stack when trackSamples are
  // wired (and never in compact mode). laneY() stays pinned to the base
  // 4-lane stack, so lane centres are computed from the RENDERED lane list —
  // numerically identical to the old laneY(lane, 4·laneH) for the base 4.
  const lanes: TimelineLane[] = compact
    ? ['LAUNCH', 'GS']
    : revActive
      ? [...LANE_ORDER_WITH_REV]
      : [...LANE_ORDER];
  const laneH = compact ? LANE_H_COMPACT : LANE_H;
  const svgH = AXIS_H + lanes.length * laneH;
  const plotW = Math.max(1, widthPx - GUTTER);
  const clipId = useId();

  const laneCenterY = (lane: TimelineLane): number =>
    AXIS_H + (Math.max(0, lanes.indexOf(lane)) + 0.5) * laneH;

  const visible = tl.segments.filter(
    (s) =>
      lanes.includes(s.lane) &&
      (s.endS ?? s.startS) >= eff.min &&
      s.startS <= eff.max,
  );
  const nowX =
    nowS !== null && nowS >= eff.min && nowS <= eff.max
      ? GUTTER + timeToX(nowS, eff.min, eff.max, plotW)
      : null;

  const shiftH = (d: number): void =>
    setWin({ min: eff.min + d * 3600, max: eff.max + d * 3600 });

  // ── W6B: click-to-seek — scrub the replay from the timeline ──────────────
  // Brief flash chip: "SEEK → T+HH:MM:SS" or the honest OUT-OF-BUFFER no-op.
  const [seekFlash, setSeekFlash] = useState<{ text: string; seq: number } | null>(null);
  const seekSeq = useRef(0);
  useEffect(() => {
    if (!seekFlash) return;
    const t = setTimeout(() => setSeekFlash(null), 1800);
    return () => clearTimeout(t);
  }, [seekFlash]);

  /**
   * One click target (signed MET s on the strip's axis) → nearest buffered
   * frame or OUT_OF_BUFFER.
   *
   * A03 MAJOR-2: the 1 Hz replay buffer is read LIVE from the store AT
   * CLICK TIME (`twinStore.getSnapshot().history`), never from a
   * render-time slice — the render snapshot can lag the buffer by up to a
   * frame (off-by-1 s seeks, and the returned index could even point past
   * the live array after eviction), and a mission reset empties it, which
   * used to make handleSeek a silent no-op under a triumphant SEEK chip.
   * `seekTargetFromClick` maps empty/out-of-range to OUT_OF_BUFFER honestly.
   *
   * A03 MAJOR-3: the axis speaks clock-MET, the history speaks twin-seconds
   * (frames count from the twin's start). The click is converted through
   * the SAME anchor pair the passes/REV bars were placed with, so holds and
   * twin/clock start skew cannot misalign the landing frame.
   */
  const seekTo = (tS: number): void => {
    if (!seekOn) return; // MINOR-6 belt-and-braces (handlers are gone anyway).
    const live = twinStore.getSnapshot().history;
    const res = seekTargetFromClick(axisToTwinSec(tS, axisEpochMs, twinStartEpochMs), live);
    if (res.outcome === 'SEEK') {
      if (onSeek) {
        onSeek(res.targetMs, res.outcome);
      } else {
        // Same store actions the replay bar scrub uses: pause live, then seek.
        // setIsLive(false) FIRST so handleSeek also commits the frame's state.
        twinStore.setIsLive(false);
        twinStore.handleSeek(res.index);
      }
    } else if (onSeek) {
      onSeek(res.targetMs, res.outcome);
    }
    // Flash speaks the axis (clock-MET) — the time language of the strip
    // the user clicked. NIT-14: the OUT-OF-BUFFER message shows the ACTUAL
    // retained span (in axis time) instead of hardcoding the store's
    // private 120-frame cap.
    const toAxis = (twinS: number): string =>
      formatMetClock(twinSecToAxis(twinS, axisEpochMs, twinStartEpochMs));
    const flashText =
      res.outcome === 'SEEK'
        ? `SEEK → ${toAxis(res.snappedMs / 1000)}`
        : live.length === 0
          ? 'OUT OF BUFFER (no frames)'
          : `OUT OF BUFFER (${toAxis(live[0]?.timeSec ?? 0)}…${toAxis(live[live.length - 1]?.timeSec ?? 0)})`;
    seekSeq.current += 1;
    setSeekFlash({ text: flashText, seq: seekSeq.current });
  };

  /** Axis / empty-plot click: pixel x → signed MET time → seek. */
  const onSvgClick = (e: React.MouseEvent<SVGSVGElement>): void => {
    if (!seekOn) return; // MINOR-6: display-only tiles capture nothing.
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - GUTTER;
    if (x < 0 || x > plotW) return; // gutter label column: not a time
    seekTo(xToTime(x, eff.min, eff.max, plotW));
  };

  const btnCls =
    'px-1.5 py-0.5 rounded border border-mcc-line bg-mcc-panel2 text-mcc-dim hover:text-mcc-text hover:bg-mcc-panel text-[9px] font-bold tracking-widest transition-colors';

  return (
    <section
      data-testid="mission-timeline"
      data-compact={compact ? 'true' : undefined}
      aria-label="Mission timeline"
      className={`relative flex flex-col gap-1 p-2 rounded-lg mcc-panel font-mono overflow-hidden ${className}`}
    >
      {seekFlash && (
        <span
          key={seekFlash.seq}
          data-testid="timeline-seek-flash"
          className={`absolute top-1.5 right-2 z-20 px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-widest tabular-nums pointer-events-none ${
            seekFlash.text.startsWith('SEEK')
              ? 'border-mcc-info/60 text-mcc-info bg-mcc-panel/90'
              : 'border-mcc-caution/60 text-mcc-caution bg-mcc-panel/90'
          }`}
        >
          {seekFlash.text}
        </span>
      )}
      {!compact && (
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="mcc-label text-mcc-text font-bold">MISSION TIMELINE</span>
          <span
            data-testid="timeline-window"
            className="text-[9px] text-mcc-dim tabular-nums truncate"
          >
            {formatTickLabel(eff.min)} … {formatTickLabel(eff.max)}
            {win === null ? ' (AUTO)' : ''}
          </span>
          {revActive && (
            <span
              data-testid="timeline-revs-badge"
              title="Orbital revolutions covered by the wired ground track"
              className="px-1.5 py-0.5 rounded border border-mcc-line text-[9px] font-bold tracking-widest text-mcc-dim tabular-nums"
            >
              REVS {revSegs.length}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1">
            <button
              type="button"
              data-testid="timeline-auto-btn"
              onClick={() => setWin(null)}
              aria-label="Resume auto-following the mission clock"
              className={`${btnCls} ${win === null ? 'border-mcc-info/60 text-mcc-info' : ''}`}
            >
              AUTO
            </button>
            <button
              type="button"
              data-testid="timeline-fit-btn"
              onClick={() => setWin({ min: tl.tMin - 60, max: tl.tMax + 60 })}
              aria-label="Fit the whole campaign to the strip"
              className={btnCls}
            >
              FIT
            </button>
            <button
              type="button"
              data-testid="timeline-shift-back-btn"
              onClick={() => shiftH(-1)}
              aria-label="Shift timeline window one hour earlier"
              className={btnCls}
            >
              -1H
            </button>
            <button
              type="button"
              data-testid="timeline-shift-fwd-btn"
              onClick={() => shiftH(1)}
              aria-label="Shift timeline window one hour later"
              className={btnCls}
            >
              +1H
            </button>
          </span>
        </div>
      )}

      {/* The SVG is content-sized (AXIS_H + lanes × LANE_H, fixed px so text
          never stretches) — when the docked box is shorter than the lane
          stack, scroll the lane area instead of silently clipping lanes. */}
      <div ref={wrapRef} className="flex-1 min-h-0 overflow-y-auto">
        <svg
          data-testid="timeline-svg"
          width={widthPx}
          height={svgH}
          viewBox={`0 0 ${widthPx} ${svgH}`}
          role="img"
          aria-label="Mission Gantt on one shared T axis"
          className={seekOn ? 'cursor-help' : undefined}
          onClick={onSvgClick}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={GUTTER} y={0} width={plotW} height={svgH} />
            </clipPath>
          </defs>

          {/* lane bands + labels */}
          {lanes.map((lane, i) => {
            const y = laneCenterY(lane);
            return (
              <g key={lane}>
                <rect
                  x={0}
                  y={AXIS_H + i * laneH}
                  width={widthPx}
                  height={laneH}
                  fill={i % 2 === 0 ? 'rgba(19,28,42,0.35)' : 'transparent'}
                />
                <text
                  x={4}
                  y={y + 3}
                  fontSize={9}
                  fontWeight={700}
                  fill={LANE_COLOR[lane]}
                  className="select-none"
                >
                  {lane}
                </text>
                <line
                  x1={GUTTER}
                  y1={AXIS_H + (i + 1) * laneH}
                  x2={widthPx}
                  y2={AXIS_H + (i + 1) * laneH}
                  stroke="var(--color-mcc-line)"
                  strokeWidth={0.5}
                />
                {visible.filter((s) => s.lane === lane).length === 0 && (
                  <text
                    x={GUTTER + 8}
                    y={y + 3}
                    fontSize={9}
                    fill="var(--color-mcc-dim)"
                    data-testid={`timeline-empty-${lane}`}
                  >
                    {LANE_EMPTY[lane]}
                  </text>
                )}
              </g>
            );
          })}

          {/* tick band */}
          {tickMarks(eff.min, eff.max).map((t) => {
            const x = GUTTER + timeToX(t, eff.min, eff.max, plotW);
            return (
              <g key={`tick-${t}`}>
                <line
                  x1={x}
                  y1={AXIS_H - 4}
                  x2={x}
                  y2={svgH}
                  stroke="var(--color-mcc-line)"
                  strokeWidth={0.5}
                />
                <text
                  x={x}
                  y={10}
                  fontSize={9}
                  fill="var(--color-mcc-dim)"
                  textAnchor="middle"
                  className="select-none"
                >
                  {formatTickLabel(t)}
                </text>
              </g>
            );
          })}

          {/* C08: LAUNCH-lane hold markers (clipped; under the glyphs) */}
          <g clipPath={`url(#${clipId})`}>
            {holdMarkers
              .filter((m) => m.startS >= eff.min && m.startS <= eff.max)
              .map((m) => (
                <HoldMarkerGlyph
                  key={m.id}
                  marker={m}
                  win={eff}
                  plotW={plotW}
                  y={laneCenterY('LAUNCH')}
                  onPick={(marker) => seekTo(marker.startS)}
                  seekEnabled={seekOn}
                />
              ))}
          </g>

          {/* segments (clipped to the plot column) */}
          <g clipPath={`url(#${clipId})`}>
            {visible.map((s) => (
              <SegmentGlyph
                key={s.id}
                seg={s}
                win={eff}
                plotW={plotW}
                y={laneCenterY(s.lane)}
                onPick={(seg) => seekTo(seg.startS)}
                seekEnabled={seekOn}
              />
            ))}
          </g>

          {/* NOW line — mcc-critical, 1 Hz from useMissionClock */}
          {nowX !== null && (
            <g data-testid="timeline-now-line">
              <line
                x1={nowX}
                y1={AXIS_H - 4}
                x2={nowX}
                y2={svgH}
                stroke="var(--color-mcc-critical)"
                strokeWidth={1.5}
              />
              <text
                x={nowX}
                y={AXIS_H + 8}
                fontSize={8}
                fontWeight={700}
                fill="var(--color-mcc-critical)"
                textAnchor="middle"
                className="select-none"
              >
                NOW
              </text>
            </g>
          )}
        </svg>
      </div>
    </section>
  );
};

export default MissionTimeline;
