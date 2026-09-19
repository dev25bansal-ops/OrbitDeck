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
 * compact = video-wall tile: LAUNCH + GS lanes only, no header/controls.
 *
 * Docking: the integrator owns placement (bottom dock / window manager);
 * this component only fills its box.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMissionClock } from '../../hooks/useMissionClock';
import { useTwinSlice } from '../../state/twinStoreHooks';
import { twinStore } from '../../state/twinStore';
import { deriveTrackSamples } from '../../utils/mccTrack';
import { computePasses } from '../../utils/passLut';
import { GROUND_STATIONS } from '../../data/groundStations';
import { DEFAULT_PSLV_SEQUENCE, formatOffsetLabel } from './launchSequence';
import campaignJson from '../../data/pslv-c59.json';
import {
  buildTimeline,
  formatMetClock,
  formatTickLabel,
  laneY,
  seekTargetFromClick,
  tickMarks,
  timeToX,
  xToTime,
  LANE_ORDER,
  type TimelineLane,
  type TimelineSegment,
} from './timelineMath';

export interface MissionTimelineProps {
  /** Wrapper sizing/placement classes (integrator's call). */
  className?: string;
  /** Video-wall tile: LAUNCH + GS lanes, no controls. */
  compact?: boolean;
  /**
   * W6B: testability seam for click-to-seek. When omitted, a click wires
   * straight to the twin store (`setIsLive(false)` + `handleSeek(index)`,
   * exactly how the replay bar scrubs). When provided, it REPLACES the store
   * wiring (the flash chip still shows) so tests can observe the outcome.
   */
  onSeek?: (tMs: number, outcome: 'SEEK' | 'OUT_OF_BUFFER') => void;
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
};

const LANE_EMPTY: Record<TimelineLane, string> = {
  LAUNCH: 'NO LAUNCH NODES',
  LEOP: 'NO LEOP NODES',
  OPS: 'NO CAMPAIGN SCENARIOS',
  GS: 'NO PASSES COMPUTED',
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
}> = ({ seg, win, plotW, y, onPick }) => {
  const color = LANE_COLOR[seg.lane];
  const x1 = GUTTER + timeToX(seg.startS, win.min, win.max, plotW);
  const tooltip =
    (seg.endS === null
      ? `${seg.label} @ ${formatOffsetLabel(seg.startS)}`
      : `${seg.label} ${formatOffsetLabel(seg.startS)} → ${formatOffsetLabel(seg.endS)}`) +
    ' · click to seek replay';
  const pick = (e: React.MouseEvent): void => {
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
        className="cursor-help"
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
        className="cursor-help"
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
    <g className="cursor-help" onClick={pick}>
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

// ── panel ───────────────────────────────────────────────────────────────────

export const MissionTimeline: React.FC<MissionTimelineProps> = ({
  className = '',
  compact = false,
  onSeek,
}) => {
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
  const metEpochMs = state.timestamp - state.missionTimeSeconds * 1000;

  const tl = useMemo(
    () =>
      buildTimeline({
        campaignJson,
        milestones: DEFAULT_PSLV_SEQUENCE,
        passes,
        metEpochMs,
      }),
    [passes, metEpochMs],
  );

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

  const lanes: TimelineLane[] = compact ? ['LAUNCH', 'GS'] : [...LANE_ORDER];
  const laneH = compact ? LANE_H_COMPACT : LANE_H;
  const svgH = AXIS_H + lanes.length * laneH;
  const plotW = Math.max(1, widthPx - GUTTER);
  const clipId = useId();

  const laneCenterY = (lane: TimelineLane): number =>
    AXIS_H +
    (compact
      ? (lanes.indexOf(lane) + 0.5) * laneH
      : laneY(lane, lanes.length * laneH));

  const visible = tl.segments.filter(
    (s) => (s.endS ?? s.startS) >= eff.min && s.startS <= eff.max,
  );
  const nowX =
    nowS !== null && nowS >= eff.min && nowS <= eff.max
      ? GUTTER + timeToX(nowS, eff.min, eff.max, plotW)
      : null;

  const shiftH = (d: number): void =>
    setWin({ min: eff.min + d * 3600, max: eff.max + d * 3600 });

  // ── W6B: click-to-seek — scrub the replay from the timeline ──────────────
  // The 1 Hz bounded history (≤120 frames) the replay bar also scrubs.
  // Signature = length + newest frame time: refreshes at presentation rate.
  const history = useTwinSlice(
    (s) => s.history,
    (h) => `h${h.length}:${h.length > 0 ? (h[h.length - 1]?.timeSec ?? -1) : -1}`,
  );

  // Brief flash chip: "SEEK → T+HH:MM:SS" or the honest OUT-OF-BUFFER no-op.
  const [seekFlash, setSeekFlash] = useState<{ text: string; seq: number } | null>(null);
  const seekSeq = useRef(0);
  useEffect(() => {
    if (!seekFlash) return;
    const t = setTimeout(() => setSeekFlash(null), 1800);
    return () => clearTimeout(t);
  }, [seekFlash]);

  /** One click target (signed MET s) → nearest buffered frame or OUT_OF_BUFFER. */
  const seekTo = (tS: number): void => {
    const res = seekTargetFromClick(tS, history);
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
    seekSeq.current += 1;
    setSeekFlash({
      text:
        res.outcome === 'SEEK'
          ? `SEEK → ${formatMetClock(res.snappedMs / 1000)}`
          : 'OUT OF BUFFER (keep ≤120 s)',
      seq: seekSeq.current,
    });
  };

  /** Axis / empty-plot click: pixel x → signed MET time → seek. */
  const onSvgClick = (e: React.MouseEvent<SVGSVGElement>): void => {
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

      <div ref={wrapRef} className="flex-1 min-h-0">
        <svg
          data-testid="timeline-svg"
          width={widthPx}
          height={svgH}
          viewBox={`0 0 ${widthPx} ${svgH}`}
          role="img"
          aria-label="Mission Gantt on one shared T axis"
          className="cursor-help"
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
