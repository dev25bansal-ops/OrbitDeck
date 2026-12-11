/**
 * W5C (2026-09-19): MissionTimeline — the mission-control timeline strip:
 * one horizontal Gantt on a single signed-MET axis (LAUNCH milestones,
 * LEOP milestones, OPS scenario bars from pslv-c59.json, GS pass bars —
 * campaign aos/los plus the live pass LUT from the twin, and the opt-in
 * W6C REV lane when `trackSamples` is wired). Segment math is the pure
 * timelineMath module; this file is projection, chrome and the 1 Hz NOW
 * line (useMissionClock cadence; the physics tick is never touched here).
 *
 * Window: AUTO follows now (T-15 min … T+2 h, full extent while cold);
 * FIT snaps to the campaign, ±1H shifts leave AUTO. Hover tooltips are
 * native SVG <title>s. compact = video-wall tile (LAUNCH + GS only, no
 * controls) — A03 MINOR-6: display-only unless `seekEnabled` opts in.
 *
 * A03 audit fixes (b04): MAJOR-2 — seekTo reads the replay buffer LIVE at
 * click time (render slices lag a frame and are empty after a mission
 * reset); MAJOR-3 — ONE axis anchor via resolveLiftoffEpochMs() with
 * clicks mapped onto the twin history via axisToTwinSec() (residual
 * open-hold caveat: the anchor trails a pre-liftoff hold's slipping
 * liftoff by the open duration until resume()); NIT-14 — OUT-OF-BUFFER
 * prints the ACTUAL retained buffer span, never a hardcoded cap.
 *
 * Docking: the integrator owns placement; this component only fills its box.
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
  autoWindow,
  buildHoldMarkers,
  buildRevSegments,
  buildTimeline,
  extendTimeline,
  formatTickLabel,
  LANE_COLOR,
  LANE_EMPTY,
  resolveLiftoffEpochMs,
  seekFlashText,
  seekTargetFromClick,
  selectLanes,
  signedNowSeconds,
  tickMarks,
  timeToX,
  visibleSegments,
  xToTime,
  type HoldMarker,
  type Timeline,
  type TimelineLane,
  type TimelineSegment,
  type TimelineWindow,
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

// ── segment glyph ───────────────────────────────────────────────────────────

const SegmentGlyph: React.FC<{
  seg: TimelineSegment;
  win: TimelineWindow;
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
  // A11y: a glyph that seeks on click must also be focusable and operable
  // from the keyboard. Enter/Space mirror the click exactly; stopPropagation
  // keeps the axis handler from double-seeking (same rule as pick()).
  const keyPick = (e: React.KeyboardEvent): void => {
    if (!seekEnabled) return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault(); // Space would otherwise scroll the strip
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
        role={seekEnabled ? 'button' : undefined}
        tabIndex={seekEnabled ? 0 : undefined}
        aria-label={seekEnabled ? tooltip : undefined}
        onKeyDown={keyPick}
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
        role={seekEnabled ? 'button' : undefined}
        tabIndex={seekEnabled ? 0 : undefined}
        aria-label={seekEnabled ? tooltip : undefined}
        onKeyDown={keyPick}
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
    <g
      className={seekEnabled ? 'cursor-help' : undefined}
      role={seekEnabled ? 'button' : undefined}
      tabIndex={seekEnabled ? 0 : undefined}
      aria-label={seekEnabled ? tooltip : undefined}
      onKeyDown={keyPick}
      onClick={pick}
    >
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
  win: TimelineWindow;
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
  // A11y: the RELEASED/PENDING state and the seek itself must be reachable
  // without a mouse — Enter/Space parity with the click path above.
  const keyPick = (e: React.KeyboardEvent): void => {
    if (!seekEnabled) return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault();
    e.stopPropagation();
    onPick(marker);
  };
  return (
    <g
      data-testid={`timeline-hold-${marker.id}`}
      className={seekEnabled ? 'cursor-help' : undefined}
      role={seekEnabled ? 'button' : undefined}
      tabIndex={seekEnabled ? 0 : undefined}
      aria-label={seekEnabled ? tooltip : undefined}
      onKeyDown={keyPick}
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
    // oxlint-disable react-hooks/exhaustive-deps -- intentional 10s-window memo keyed on memoKey, not per-tick `state` (see comment below)
    () => deriveTrackSamples(state),
    // CORRECTNESS (F2): `state.spacecraftModel.id` sat in the DEPENDENCY ARRAY,
    // so it threw BEFORE deriveTrackSamples could reach its own honest
    // no-track face — a COLD twin (the store commits a frame before the
    // spacecraft model exists) took the whole tile down with a TypeError.
    // `?.` matches the guard already shipped at MccWorkspace.tsx:119 and
    // panelRegistry.ts:154; this site had simply drifted.
    [memoKey, state.spacecraftModel?.id],
    // oxlint-enable react-hooks/exhaustive-deps
  );
  const passes = useMemo(
    // CORRECTNESS (F1): `state.altitudeKm || 550` turned a NaN altitude (a
    // failed integration) into 550 — NaN is falsy — so the pass LUT drew passes
    // at up to 27 deg peak elevation for a frame that carried no altitude at
    // all. This site had drifted while ConsoleLayout:349 and VideoWall:65 were
    // corrected. Hand computePasses the RAW value; `??` names the fallback for
    // genuinely absent input only, so a NaN yields no passes instead of a
    // fabricated sky.
    () => computePasses(samples, GROUND_STATIONS, { altitudeKm: state.altitudeKm }),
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

  // Base timeline + W54-M6 composition: hold markers ride the LAUNCH lane
  // (extents merge only when they fall OUTSIDE the base span) and REV bars
  // join the set only when no hold extended it — pure extendTimeline().
  const tl = useMemo<Timeline>(() => {
    const base = buildTimeline({
      campaignJson,
      milestones: DEFAULT_PSLV_SEQUENCE,
      passes,
      metEpochMs: axisEpochMs,
    });
    return extendTimeline(base, holdMarkers, revSegs);
  }, [passes, axisEpochMs, revSegs, holdMarkers]);

  // Signed console time driving the NOW line (null = cold clock).
  const nowS = signedNowSeconds(clock);

  // null = AUTO (follow now); explicit TimelineWindow = FIT/shift until AUTO resumes.
  const [win, setWin] = useState<TimelineWindow | null>(null);
  const eff: TimelineWindow = win ?? autoWindow(nowS, tl);

  // Pixel width from the box (SVG text must not stretch with viewBox).
  // Starts UNMEASURED (0): seeding 720 painted a 720px SVG on first paint —
  // wider than narrow tiles — until the measure effect corrected it. The SVG
  // below renders nothing until widthPx > 0.
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [widthPx, setWidthPx] = useState(0);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = (): void => {
      const w = el.clientWidth || el.getBoundingClientRect().width;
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
  const lanes = useMemo(() => selectLanes(compact, revActive), [compact, revActive]);
  const laneH = compact ? LANE_H_COMPACT : LANE_H;
  const svgH = AXIS_H + lanes.length * laneH;
  const plotW = Math.max(1, widthPx - GUTTER);
  const clipId = useId();

  const laneCenterY = (lane: TimelineLane): number =>
    AXIS_H + (Math.max(0, lanes.indexOf(lane)) + 0.5) * laneH;

  const visible = visibleSegments(tl.segments, lanes, eff);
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
  // WCAG gap #1: sr-only mirror of the flash text. The visible chip is
  // pointer-events-none and visually-only (zero aria-live in this file), so a
  // screen-reader operator who seeks (click or ←/→/Home/End) got no spoken
  // confirmation. This mirrors ONLY on seek end — seekTo() is the single
  // discrete seek action (not per-frame) — following the MasterAlarmPanel
  // sr-only role="status" house pattern. It is rendered UNCONDITIONALLY
  // (persistent empty live region, never conditionally mounted) so AT picks
  // up the change; textContent is REPLACED per seek (seq included) so even a
  // repeat seek to the same target re-announces.
  const [seekAnnouncement, setSeekAnnouncement] = useState('');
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
   * CLICK TIME (`twinStore.getSnapshot().history`), never from a render-time
   * slice — the slice lags the buffer by up to a frame (off-by-1 s seeks,
   * index-past-eviction) and a mission reset empties it, which used to turn
   * handleSeek into a silent no-op under a triumphant SEEK chip.
   *
   * A03 MAJOR-3: the axis speaks clock-MET, the history speaks twin-seconds
   * (counted from the twin's start). The click converts through the SAME
   * anchor pair the passes/REV bars were placed with, so holds and
   * twin/clock start skew cannot misalign the landing frame.
   * `seekTargetFromClick` maps empty/out-of-range to OUT_OF_BUFFER honestly.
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
    // the user clicked; NIT-14 span honesty lives in seekFlashText().
    const flashText = seekFlashText(res, live, axisEpochMs, twinStartEpochMs);
    seekSeq.current += 1;
    setSeekFlash({ text: flashText, seq: seekSeq.current });
    // WCAG gap #1: announce the seek outcome on seek end (this discrete
    // action only — never per frame / per telemetry tick).
    setSeekAnnouncement(`${flashText} (${seekSeq.current})`);
  };

  /** Axis / empty-plot click: pixel x → signed MET time → seek. */
  const onSvgClick = (e: React.MouseEvent<SVGSVGElement>): void => {
    if (!seekOn) return; // MINOR-6: display-only tiles capture nothing.
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - GUTTER;
    if (x < 0 || x > plotW) return; // gutter label column: not a time
    seekTo(xToTime(x, eff.min, eff.max, plotW));
  };

  // A11y: keyboard parity for click-to-seek. The axis is ONE tab stop holding a
  // cursor — seeded at NOW (mid-window on a cold clock), stepped by ←/→, with
  // Shift widening the step and Home/End snapping to the window edges. It calls
  // the SAME seekTo() the click path uses; the mouse path is untouched.
  const keyCursorS = useRef<number | null>(null);
  const onSvgKeyDown = (e: React.KeyboardEvent<SVGSVGElement>): void => {
    if (!seekOn) return; // MINOR-6: display-only tiles capture nothing.
    if (e.target !== e.currentTarget) return; // a focused glyph owns its keys
    const span = Math.max(1, eff.max - eff.min);
    const step = e.shiftKey ? span / 10 : span / 60;
    const seed =
      keyCursorS.current ??
      (nowS !== null && nowS >= eff.min && nowS <= eff.max ? nowS : (eff.min + eff.max) / 2);
    const clamp = (t: number): number => Math.min(eff.max, Math.max(eff.min, t));
    let cursor: number;
    switch (e.key) {
      case 'ArrowRight':
        cursor = clamp(seed + step);
        break;
      case 'ArrowLeft':
        cursor = clamp(seed - step);
        break;
      case 'Home':
        cursor = eff.min;
        break;
      case 'End':
        cursor = eff.max;
        break;
      default:
        return;
    }
    e.preventDefault(); // arrows would scroll the lane area
    keyCursorS.current = cursor;
    seekTo(cursor);
  };

  const btnCls = 'od-control min-h-8 px-2.5 py-1 text-[13px]';

  return (
    <section
      data-testid="mission-timeline"
      data-compact={compact ? 'true' : undefined}
      aria-label="Mission timeline"
      className={`mcc-panel relative flex min-w-0 flex-col gap-3 p-3 sm:p-4 overflow-hidden ${className}`}
    >
      {seekFlash && (
        <span
          key={seekFlash.seq}
          data-testid="timeline-seek-flash"
          aria-hidden="true"
          className={`absolute right-3 top-3 z-20 max-w-[calc(100%_-_1.5rem)] break-words px-3 py-2 rounded-md border font-mono text-xs tabular-nums pointer-events-none ${
            seekFlash.text.startsWith('SEEK')
              ? 'border-mcc-info/60 text-mcc-info bg-mcc-panel/90'
              : 'border-mcc-caution/60 text-mcc-caution bg-mcc-panel/90'
          }`}
        >
          {seekFlash.text}
        </span>
      )}
      {/* WCAG gap #1: persistent sr-only seek announcer (MasterAlarmPanel
          house pattern). The visual chip above is aria-hidden so AT hears
          this exactly once per seek. */}
      <span data-testid="timeline-seek-announcer" role="status" aria-live="polite" className="sr-only">
        {seekAnnouncement}
      </span>
      {!compact && (
        <header className="flex shrink-0 flex-wrap items-end justify-between gap-3 border-b border-mcc-line pb-3">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-mcc-text">Mission timeline</h3>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span data-testid="timeline-window" className="font-mono text-[13px] text-mcc-text tabular-nums">
                {formatTickLabel(eff.min)} … {formatTickLabel(eff.max)}
                {win === null && <span className="font-sans text-xs text-mcc-dim"> · Auto</span>}
              </span>
              {revActive && (
                <span
                  data-testid="timeline-revs-badge"
                  title="Orbital revolutions covered by the wired ground track"
                  className="text-xs text-mcc-dim"
                >
                  <span className="font-mono tabular-nums">{revSegs.length}</span> orbital revolutions
                </span>
              )}
            </div>
          </div>
          <span className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="timeline-auto-btn"
              onClick={() => setWin(null)}
              aria-label="Resume auto-following the mission clock"
              className={`${btnCls} ${win === null ? 'od-control-primary' : ''}`}
            >
              Auto
            </button>
            <button
              type="button"
              data-testid="timeline-fit-btn"
              onClick={() => setWin({ min: tl.tMin - 60, max: tl.tMax + 60 })}
              aria-label="Fit the whole campaign to the strip"
              className={btnCls}
            >
              Fit
            </button>
            <button
              type="button"
              data-testid="timeline-shift-back-btn"
              onClick={() => shiftH(-1)}
              aria-label="Shift timeline window one hour earlier"
              className={btnCls}
            >
              −1 h
            </button>
            <button
              type="button"
              data-testid="timeline-shift-fwd-btn"
              onClick={() => shiftH(1)}
              aria-label="Shift timeline window one hour later"
              className={btnCls}
            >
              +1 h
            </button>
          </span>
        </header>
      )}

      {/* The SVG is content-sized (AXIS_H + lanes × LANE_H, fixed px so text
          never stretches) — when the docked box is shorter than the lane
          stack, scroll the lane area instead of silently clipping lanes. */}
      <div ref={wrapRef} className="mcc-inset flex-1 min-h-0 min-w-0 overflow-auto border-0">
        {widthPx > 0 && (
        <>
        {/* role="group", NOT role="img": an image role collapses this whole
            subtree to a single label and removes every milestone, pass, hold
            and tick label from the accessibility tree. */}
        <svg
          data-testid="timeline-svg"
          width={widthPx}
          height={svgH}
          viewBox={`0 0 ${widthPx} ${svgH}`}
          role="group"
          aria-label="Mission Gantt on one shared T axis"
          tabIndex={seekOn ? 0 : undefined}
          className={`block font-mono ${seekOn ? 'cursor-help focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mcc-info' : ''}`}
          onKeyDown={onSvgKeyDown}
          onClick={onSvgClick}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={GUTTER} y={0} width={plotW} height={svgH} />
            </clipPath>
          </defs>

          <rect width={widthPx} height={AXIS_H} fill="var(--color-mcc-panel2)" />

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
                  fill={i % 2 === 0 ? 'var(--color-mcc-panel)' : 'transparent'}
                />
                <text
                  x={5}
                  y={y + 4}
                  fontSize={11}
                  fontWeight={600}
                  fill="var(--color-mcc-dim)"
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

          <line x1={GUTTER} y1={0} x2={GUTTER} y2={svgH} stroke="var(--color-mcc-line-strong)" />

          {/* tick band — `plotW` so the tick budget tracks the real plot width.
              Without it MAX_TICKS (12) is used regardless of screen, and at
              375 px the labels sit 21 px apart at 35 px wide and overlap. */}
          {tickMarks(eff.min, eff.max, plotW).map((t) => {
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
                  y={12}
                  fontSize={11}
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

          {/* segments (clipped to the plot column). HOLD_POINT milestones also
              arrive here as kind:'hold' points from buildTimeline, but
              HoldMarkerGlyph above already drew the SAME diamond with its
              RELEASED (dimmed) treatment — a second full-opacity amber diamond
              here overdrew it, so "released" never read as released. */}
          <g clipPath={`url(#${clipId})`}>
            {visible.filter((s) => s.kind !== 'hold').map((s) => (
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

          {/* Current mission time, updated at 1 Hz from useMissionClock */}
          {nowX !== null && (
            <g data-testid="timeline-now-line">
              <line
                x1={nowX}
                y1={AXIS_H - 4}
                x2={nowX}
                y2={svgH}
                stroke="var(--color-mcc-info)"
                strokeWidth={1.5}
              />
              <text
                x={nowX}
                y={AXIS_H + 8}
                fontSize={8}
                fontWeight={700}
                fill="var(--color-mcc-info)"
                textAnchor="middle"
                className="select-none"
              >
                NOW
              </text>
            </g>
          )}
        </svg>
        </>
        )}
      </div>
    </section>
  );
};

export default MissionTimeline;
