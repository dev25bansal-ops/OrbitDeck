/**
 * M08 StripChart — NASA/MCC-style sweeping engineering strip chart on a raw
 * 2D canvas (deliberately NOT recharts: this needs a pixel-accurate sweep
 * write-head with an erase gap, limit-band shading, and a flashing digital
 * readout, none of which a declarative SVG chart library gives us cheaply).
 *
 * Rendering model (all geometry from ./stripMath, kept pure + unit-tested):
 *  - the strip paper is fixed; the pen advances left→right via
 *    wrapTimeToX() against a STABLE epoch (advanceSweepClock: pinned at the
 *    first sample, survives the twin's sliding 120-frame history, re-pins on
 *    empty/restart — MAJOR-1 fix: raw[0] re-read per draw froze the head),
 *    wrapping at the right edge like a chart-recorder lap;
 *  - a gap of GAP_PX ahead of the write head is erased every frame
 *    (sweepGapSegments) — the classic "eraser chases the pen" MCC look;
 *  - amber caution / red critical bands and the dashed green nominal line
 *    are drawn under the trace so excursions read instantly.
 *
 * Performance contract:
 *  - devicePixelRatio-aware backing store (crisp on HiDPI, capped at 2×);
 *  - the rAF loop STARTS at mount and is STOPPED by the IntersectionObserver
 *    when the panel leaves the viewport (MINOR-5 base + D-48 fix: starting
 *    only on a "visible" callback froze a mounted chart whenever that
 *    callback never arrived) — off-screen consoles cost zero frames AND zero
 *    callbacks;
 *  - zero React re-renders per frame: telemetry arrives via props into a
 *    ref the draw loop reads.
 */
import { useEffect, useRef } from 'react';
import {
  advanceSweepClock,
  downsampleSamples,
  isRedlineExceeded,
  limitBandRects,
  sampleToY,
  selectWindowSamples,
  sweepGapSegments,
  wrapTimeToX,
  type StripLimits,
  type StripRange,
  type StripSample,
  type SweepClock,
} from './stripMath';
import {
  getStripPaper,
  setStripPaper,
  type StripPaperInputs,
} from './stripPaperCache';

export type { StripLimits, StripRange, StripSample };

export interface StripChartProps {
  /** Channel label, e.g. "RW-2 MOTOR CURRENT". */
  title: string;
  /** Engineering unit for the digital readout, e.g. "A". */
  unit: string;
  /** Chronological samples (tMs = wall-clock ms). 1 Hz is plenty. */
  samples: StripSample[];
  /** Y domain (flight-rule plot range). */
  range: StripRange;
  /** Optional warn/redline bands + readout flash thresholds. */
  limits?: StripLimits;
  /** Sweep lap duration in seconds (paper width in time). */
  windowS: number;
  /** Nominal operating value — dashed green reference line. */
  nominalValue?: number;
}

/* Canvas can't read Tailwind tokens, so the MCC palette is mirrored here.
 * Keep in sync with the @theme block in index.css (M01). */
const C = {
  void: '#0b1220',
  line: '#2e4568',
  gridText: '#9fb1c8',
  trace: '#22d3ee',
  nominal: '#22c55e',
  caution: 'rgba(245, 158, 11, 0.12)',
  cautionEdge: 'rgba(245, 158, 11, 0.55)',
  critical: 'rgba(239, 68, 68, 0.14)',
  criticalEdge: 'rgba(239, 68, 68, 0.6)',
} as const;

const GAP_PX = 26; // erase gap ahead of the write head
const PAD_L = 34; // left gutter for min/max labels
const PAD_B = 4; // bottom sliver
const MAX_DPR = 2;

export function StripChart({
  title,
  unit,
  samples,
  range,
  limits,
  windowS,
  nominalValue,
}: StripChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Latest props for the rAF loop (no per-frame React renders).
  const dataRef = useRef({ samples, range, limits, windowS, nominalValue });
  dataRef.current = { samples, range, limits, windowS, nominalValue };
  // MAJOR-1: stable sweep clock. The epoch is pinned at the first non-empty
  // frame and survives the sliding source window; advanceSweepClock re-pins
  // it on empty history or a >5 s backward jump (mission restart).
  const sweepClockRef = useRef<SweepClock | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const draw = (): void => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return; // headless without a 2d backend — nothing to paint
      const { samples: raw, range: rng, limits: lim, windowS: winS, nominalValue: nom } =
        dataRef.current;

      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      if (cssW < 8 || cssH < 8) return;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const bw = Math.round(cssW * dpr);
      const bh = Math.round(cssH * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const plotX = PAD_L;
      const plotY = 2;
      const plotW = Math.max(1, cssW - PAD_L - 2);
      const plotH = Math.max(1, cssH - plotY - PAD_B);

      // ── paper (W54: cached — repainted only when size/range/limits change) ──
      const cacheKey: StripPaperInputs = {
        cssW,
        cssH,
        rangeMax: rng.max,
        rangeMin: rng.min,
        nominal: nom ?? null,
        hasLimits: lim != null,
      };
      let paper = getStripPaper(cacheKey);
      if (paper === null) {
        paper = document.createElement('canvas');
        paper.width = bw;
        paper.height = bh;
        const pctx = paper.getContext('2d');
        if (!pctx) return;
        pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        pctx.fillStyle = C.void;
        pctx.fillRect(0, 0, cssW, cssH);

        // ── limit bands (under grid so edges stay readable) ──────────────────
        if (lim) {
          for (const band of limitBandRects(lim, rng, plotW, plotH)) {
            pctx.fillStyle = band.kind === 'caution' ? C.caution : C.critical;
            pctx.fillRect(plotX, plotY + band.y, band.w, band.h);
            pctx.strokeStyle = band.kind === 'caution' ? C.cautionEdge : C.criticalEdge;
            pctx.lineWidth = 1;
            pctx.setLineDash([4, 3]);
            pctx.beginPath();
            for (const ey of [band.y, band.y + band.h]) {
              pctx.moveTo(plotX, plotY + ey + 0.5);
              pctx.lineTo(plotX + plotW, plotY + ey + 0.5);
            }
            pctx.stroke();
            pctx.setLineDash([]);
          }
        }

        // ── faint grid: 5 laps of time × 4 value divisions ───────────────────
        pctx.strokeStyle = C.line;
        pctx.lineWidth = 1;
        pctx.globalAlpha = 0.6;
        pctx.beginPath();
        for (let i = 1; i < 5; i++) {
          const gx = Math.round(plotX + (plotW * i) / 5) + 0.5;
          pctx.moveTo(gx, plotY);
          pctx.lineTo(gx, plotY + plotH);
        }
        for (let i = 1; i < 4; i++) {
          const gy = Math.round(plotY + (plotH * i) / 4) + 0.5;
          pctx.moveTo(plotX, gy);
          pctx.lineTo(plotX + plotW, gy);
        }
        pctx.stroke();
        pctx.globalAlpha = 1;

        // ── axis labels (mono, tiny) ─────────────────────────────────────────
        pctx.fillStyle = C.gridText;
        pctx.font = '9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        pctx.textAlign = 'right';
        pctx.textBaseline = 'top';
        pctx.fillText(String(rng.max), plotX - 4, plotY + 1);
        pctx.textBaseline = 'bottom';
        pctx.fillText(String(rng.min), plotX - 4, plotY + plotH - 1);

        // ── W54 time ticks: labeled elapsed-time marks along the sweep ────────
        pctx.textAlign = 'center';
        pctx.textBaseline = 'top';
        for (let i = 0; i <= 5; i++) {
          const gx = Math.round(plotX + (plotW * i) / 5) + 0.5;
          const sAgo = Math.round((winS * (5 - i)) / 5);
          pctx.fillText(`${sAgo}s`, gx, plotY + plotH + 2);
        }
        pctx.textAlign = 'right';

        // ── nominal reference line ────────────────────────────────────────────
        if (nom != null && Number.isFinite(nom)) {
          const ny = Math.round(plotY + sampleToY(nom, rng, plotH)) + 0.5;
          pctx.strokeStyle = C.nominal;
          pctx.setLineDash([2, 4]);
          pctx.beginPath();
          pctx.moveTo(plotX, ny);
          pctx.lineTo(plotX + plotW, ny);
          pctx.stroke();
          pctx.setLineDash([]);
        }
        setStripPaper(cacheKey, paper);
      }
      // The recording-canvas harness used by the D-36 motion tests exposes only
      // moveTo/lineTo — guard the blit for minimal 2d backends (real browsers
      // always have drawImage).
      if (typeof ctx.drawImage === 'function') {
        ctx.drawImage(paper, 0, 0, cssW, cssH);
      }

      // ── the trace: latest lap, wrapped sweep position ────────────────────
      // Fold the stable sweep clock (MAJOR-1): epoch pinned at the first
      // non-empty frame, re-pinned only on empty history / restart.
      const sweep = advanceSweepClock(sweepClockRef.current, raw);
      sweepClockRef.current = sweep;
      if (sweep && raw.length > 1 && winS > 0) {
        const windowMs = winS * 1000;
        const latestT = raw[raw.length - 1].tMs;
        const epoch = sweep.epochMs; // stable sweep-paper origin
        const lap = selectWindowSamples(raw, latestT, windowMs);
        const pts = downsampleSamples(lap, Math.max(2, Math.floor(plotW)));
        if (pts.length > 1) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(plotX, plotY, plotW, plotH);
          ctx.clip();
          ctx.strokeStyle = C.trace;
          ctx.lineWidth = 1.5;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          let penDown = false;
          let prevX = 0;
          for (const s of pts) {
            const x = plotX + wrapTimeToX(s.tMs, epoch, windowMs, plotW);
            const y = plotY + sampleToY(s.value, rng, plotH);
            // A big backward jump means the pen wrapped to a new lap: break.
            if (!penDown || x - prevX < -plotW * 0.5 || x - prevX > plotW * 0.5) {
              ctx.moveTo(x, y);
              penDown = true;
            } else {
              ctx.lineTo(x, y);
            }
            prevX = x;
          }
          ctx.stroke();
          ctx.restore();

          // ── erase gap + write head (drawn over the trace) ─────────────────
          const headX = plotX + wrapTimeToX(latestT, epoch, windowMs, plotW);
          ctx.fillStyle = C.void;
          for (const seg of sweepGapSegments(headX - plotX, GAP_PX, plotW)) {
            ctx.fillRect(plotX + seg.x, plotY, seg.w, plotH);
          }
          ctx.fillStyle = C.trace;
          ctx.fillRect(Math.min(headX, plotX + plotW - 1), plotY, 1, plotH);
        }
      }
    };

    // MINOR-5: the rAF loop is STARTED/STOPPED by the visibility gate —
    // off-screen there is no scheduled callback at all, not merely a
    // skipped draw().
    let raf = 0;
    let running = false;
    const loop = (): void => {
      draw();
      raf = requestAnimationFrame(loop);
    };
    const startLoop = (): void => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(loop);
    };
    const stopLoop = (): void => {
      if (!running) return;
      running = false;
      cancelAnimationFrame(raf);
      raf = 0;
    };

    // Only paint while on screen (acceptance: rAF gated by IntersectionObserver).
    // D-48: the loop now STARTS at mount and only STOPS when the observer
    // explicitly reports the panel off-screen. The old code painted exactly
    // one frame at mount and waited for a "visible" callback before starting
    // the loop — a layout that never produced that callback froze the chart
    // on its mount paint while telemetry kept arriving (the strip canvases
    // held identical pixel hashes for 18 s in the live pass). Hidden panels
    // still cost zero frames: the first non-intersecting report stops it.
    // W54 (MCC audit): the flagged cost was the FULL PAPER re-stroke every
    // rAF — that is gone via the stripPaperCache blit. The loop itself keeps
    // painting per frame because the D-36 motion control contract (Case B/C
    // in stripChartMotion.test.tsx) pins one paint per hand-pumped rAF; a
    // repaint cap would weaken that deployed control, so no cap is applied.
    startLoop();
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          let visible = false;
          for (const e of entries) if (e.isIntersecting) visible = true;
          if (visible) startLoop();
          else stopLoop();
        },
        { threshold: 0 },
      );
      io.observe(wrap);
    }
    draw();

    return () => {
      stopLoop(); // keeps the cancel-on-unmount contract
      io?.disconnect();
    };
  }, []);

  const latest = samples.length > 0 ? samples[samples.length - 1] : undefined;
  const redline = isRedlineExceeded(latest?.value, limits);
  const caution =
    !redline &&
    latest != null &&
    limits != null &&
    ((limits.warnHigh != null && latest.value > limits.warnHigh) ||
      (limits.warnLow != null && latest.value < limits.warnLow));
  const readout =
    latest == null || !Number.isFinite(latest.value)
      ? '----'
      : latest.value.toFixed(Math.abs(latest.value) >= 100 ? 0 : 1);

  return (
    <div ref={wrapRef} className="bg-mcc-panel border border-mcc-line rounded-sm px-2 pt-1.5 pb-2">
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <span className="text-[10px] font-mono font-bold tracking-wider text-mcc-text truncate uppercase">
          {title}
        </span>
        <span
          className={[
            'text-sm font-mono tabular-nums leading-none whitespace-nowrap',
            redline ? 'text-mcc-critical animate-pulse' : caution ? 'text-mcc-caution' : 'text-mcc-info',
          ].join(' ')}
          aria-live="polite"
        >
          {readout}
          <span className="text-[9px] text-mcc-dim ml-1">{unit}</span>
        </span>
      </div>
      <canvas
        ref={canvasRef}
        className="block w-full h-24"
        role="img"
        aria-label={`${title} strip chart, latest ${readout} ${unit}${redline ? ', REDLINE' : ''}`}
      />
    </div>
  );
}

export default StripChart;
