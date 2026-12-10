/**
 * StripChart — NASA/MCC-style sweeping engineering strip chart on a raw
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
 *
 * Annotation (a11y): the canvas is role="img" + aria-label and stays
 * decorative. Pointer click-to-annotate lives in the aria-hidden
 * StripAnnotationLayer overlay (visual duplicate of this canvas). The
 * accessible path is the "Annotate this strip" button below the canvas:
 * one real button per strip, which calls the same onAdd(tMs, value)
 * callback the pointer layer uses, with tMs pinned to the latest sample
 * (now) and value pinned to the latest reading. Marker display stays
 * entirely in the pointer layer; this component renders no markers.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  advanceSweepClock,
  downsampleSamples,
  isRedlineExceeded,
  limitBandRects,
  sampleToY,
  selectWindowSamples,
  STRIP_DECIMAL_DROP_ABS,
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
  stripPaperCacheKey,
  type StripPaperInputs,
} from './stripPaperCache';
import { StripAnnotationLayer } from './StripAnnotationLayer';

export type { StripLimits, StripRange, StripSample };

/**
 * What a keyboard annotation carries. Mirrors the pointer layer's
 * onAdd(stripId, tMs, value) signature minus the stripId: this component
 * mounts exactly one strip, so the parent knows which strip it is by
 * construction. tMs is the latest sample's epoch ms (the "now" edge of the
 * sweep window); value is the latest reading in engineering units.
 *
 * Data consumed directly: `samples` (via the `latest` sample below) and
 * `range` (validated to land inside the plot domain before onAdd fires).
 * `title`/`unit` are used for the button's accessible name.
 */
export interface StripAnnotationAction {
  tMs: number;
  value: number;
}

export interface StripChartProps {
  /** Channel label, e.g. "RW-2 MOTOR CURRENT". */
  title: string;
  /** Engineering unit for the digital readout, e.g. "A". */
  unit: string;
  /** Chronological samples (tMs = wall-clock ms). 1 Hz is plenty. */
  samples: StripSample[];
  /** Y domain (flight-rule plot range). */
  range: StripRange;
  /** Optional warn/redline bands and value status thresholds. */
  limits?: StripLimits;
  /** Sweep lap duration in seconds (paper width in time). */
  windowS: number;
  /** Nominal operating value — dashed green reference line. */
  nominalValue?: number;
  /**
   * Accessible annotation entry point. When provided, the component mounts
   * the aria-hidden StripAnnotationLayer over the canvas (pointer
   * click-to-annotate) AND renders one real "Annotate this strip" button
   * per strip (keyboard/screen-reader path, per the NEW-SAL-3 contract in
   * StripAnnotationLayer's header). The button pins tMs to the latest
   * sample and value to the latest reading; when samples are empty or the
   * latest reading is non-finite the button is disabled rather than
   * emitting a fabricated annotation. When omitted, no overlay and no
   * button are rendered — the chart is read-only visual.
   */
  onAnnotate?: (action: StripAnnotationAction) => void;
}

/* Canvas paint uses literals matching the Flight Test operating palette.
 * Both strip renderers share these values and the static paper cache. */
export const STRIP_INK = {
  void: '#0c1621',
  line: '#314559',
  axis: '#456079',
  gridText: '#b6c4d2',
  trace: '#85ced7',
  nominal: '#80d2a9',
  caution: 'rgba(240, 189, 117, 0.12)',
  cautionEdge: 'rgba(240, 189, 117, 0.55)',
  critical: 'rgba(255, 163, 152, 0.14)',
  criticalEdge: 'rgba(255, 163, 152, 0.6)',
} as const;
const C = STRIP_INK;

const GAP_PX = 26; // erase gap ahead of the write head
const PAD_L = 34; // left gutter for min/max labels
const PAD_B = 4; // bottom sliver
const MAX_DPR = 2;

/** Same axis treatment for both clients of the cached strip paper. */
export function paintStripGrid(
  pctx: CanvasRenderingContext2D,
  plotX: number,
  plotY: number,
  plotW: number,
  plotH: number,
  rng: StripRange,
): void {
  // Five sweep divisions by four value divisions.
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

  // One quiet frame anchors the min/max labels without changing the plot box.
  pctx.strokeStyle = C.axis;
  pctx.beginPath();
  pctx.rect(plotX + 0.5, plotY + 0.5, Math.max(0, plotW - 1), Math.max(0, plotH - 1));
  pctx.stroke();
  pctx.fillStyle = C.gridText;
  pctx.font = '12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  pctx.textAlign = 'right';
  pctx.textBaseline = 'top';
  pctx.fillText(String(rng.max), plotX - 4, plotY + 1, plotX - 5);
  pctx.textBaseline = 'bottom';
  pctx.fillText(String(rng.min), plotX - 4, plotY + plotH - 1, plotX - 5);
}

/** Paint sweep labels outside the canvas so the plot and hit areas stay unchanged. */
export function StripSweepAxis({ windowS }: { windowS: number }) {
  return (
    <div className="@container rounded-b-md bg-mcc-void px-1 pb-1 pl-[34px]" aria-hidden>
      <div className="relative h-5 font-mono text-xs tabular-nums text-mcc-dim">
        {Array.from({ length: 6 }, (_, i) => (
          <span
            key={i}
            className={`absolute top-0 whitespace-nowrap ${
              i === 5 ? 'right-0' : i === 0 ? 'left-0' : 'hidden -translate-x-1/2 @min-[16rem]:block'
            }`}
            style={i > 0 && i < 5 ? { left: `${i * 20}%` } : undefined}
          >
            {Math.round((windowS * (5 - i)) / 5)} s
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Audit Med-4: shared single-rAF scheduler for all mounted StripChart
 * instances. Previously each chart owned a private rAF chain, so N strips
 * cost N callbacks per frame even when only one had new data. The scheduler
 * runs ONE rAF while at least one chart is registered and invokes each
 * registered draw callback once per tick; each draw() keeps its own
 * data-change gate (sample key + paper key), so unchanged charts still
 * paint zero pixels. The D-36 motion contract (pump() === 1 per frame)
 * is preserved: the shared rAF fires one callback per frame, and every
 * registered chart is invoked.
 */
interface SharedStripScheduler {
  register: (draw: () => void) => void;
  unregister: (draw: () => void) => void;
}
let sharedSchedulerInstance: SharedStripScheduler | null = null;
export function getSharedStripScheduler(): SharedStripScheduler {
  if (sharedSchedulerInstance) return sharedSchedulerInstance;
  const draws = new Set<() => void>();
  let rafId = 0;
  let running = false;
  const tick = (): void => {
    for (const draw of [...draws]) draw();
    if (draws.size > 0) {
      rafId = requestAnimationFrame(tick);
    } else {
      running = false;
      rafId = 0;
    }
  };
  const start = (): void => {
    if (running || draws.size === 0) return;
    running = true;
    rafId = requestAnimationFrame(tick);
  };
  sharedSchedulerInstance = {
    register: (draw) => {
      draws.add(draw);
      start();
    },
    unregister: (draw) => {
      draws.delete(draw);
      if (draws.size === 0 && running) {
        running = false;
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    },
  };
  return sharedSchedulerInstance;
}

/**
 * W59: the digital readout's decimal-drop point, imported from stripMath so
 * StripChart and TrendRecorder cannot drift apart again (see the readout comment
 * below, and DECIMAL_DROP_ABS's own contract).
 */
const DECIMAL_DROP_ABS = STRIP_DECIMAL_DROP_ABS;

/**
 * W59: `shouldLiftPen` moved to the sibling `stripChartWrapBreak.ts` — a pure
 * timestamp predicate has no business disabling Fast Refresh for the whole
 * strip-chart chunk. Re-exported here because `stripChartLapBreak.test.ts`
 * imports it from './StripChart' to run its pixel-vs-time EQUIVALENCE proof.
 */
import { shouldLiftPen } from './stripChartWrapBreak';

export function StripChart({
  title,
  unit,
  samples,
  range,
  limits,
  windowS,
  nominalValue,
  onAnnotate,
}: StripChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // W59: the latest-props mirror is now written in `useLayoutEffect`, never
  // during render. A render that never commits (StrictMode double-render, a
  // concurrent render that gets preempted) used to leave its props here, so
  // the rAF loop could paint an ABANDONED render's samples — on a live strip
  // chart that is a trace the vehicle never sent, drawn next to the real one.
  //
  // `useLayoutEffect` rather than `useEffect` because the drawing loop reads
  // this ref from a rAF callback: layout effects run synchronously inside the
  // commit, before the browser paints and before the next rAF tick, so no
  // frame is painted from the previous render's props. A passive effect would
  // land after the paint and let exactly one stale frame through.
  const dataRef = useRef({ samples, range, limits, windowS, nominalValue });
  useLayoutEffect(() => {
    dataRef.current = { samples, range, limits, windowS, nominalValue };
  });
  // MAJOR-1: stable sweep clock. The epoch is pinned at the first non-empty
  // frame and survives the sliding source window; advanceSweepClock re-pins
  // it on empty history or a >5 s backward jump (mission restart).
  const sweepClockRef = useRef<SweepClock | null>(null);
  // AUDIT HIGH-5 (consumer half): this instance's OWN rendered paper, keyed.
  // A stable key short-circuits the global lookup AND the render, so a frame
  // that changed nothing allocates nothing. The canvas is painted only on the
  // miss path, right after allocation, and never mutated again — which is
  // what makes sharing the reference with the global cache safe.
  const paperRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const lastSampleRef = useRef<{ len: number; tMs: number } | null>(null);
  const lastPaperKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const draw = (force = false): void => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return; // headless without a 2d backend — nothing to paint
      const { samples: raw, range: rng, limits: lim, windowS: winS, nominalValue: nom } =
        dataRef.current;
      // PERF: skip repaint when the sample window has not advanced — the rAF / D-36 motion contract still receives one callback per pumped frame, but the draw itself is a no-op when the latest timestamp is unchanged and the paper key is unchanged (size/range/limits).
      // force:true only on mount — the mount paint establishes the initial frame even for a static history (tests assert frames.length>1 with the same slice).
      // The forced mount paint must NOT write the sample key: the loop's first
      // draw would then wrongly see "unchanged since mount" and skip, leaving
      // the recording harness with a single frame (frames.length==1) for a
      // static slice. Leaving lastSampleRef null after the forced mount makes
      // the loop's first frame repaint once — the second trace the motion
      // tests count — after which unchanged data is skipped.
      const latestSample = raw.length > 0 ? raw[raw.length - 1] : null;
      const sampleKey = latestSample ? { len: raw.length, tMs: latestSample.tMs } : { len: 0, tMs: 0 };
      const prevKey = lastSampleRef.current;
      const dataAdvanced = force || !prevKey || prevKey.tMs !== sampleKey.tMs || prevKey.len !== sampleKey.len;
      if (!dataAdvanced) {
        const cssW = canvas.clientWidth;
        const cssH = canvas.clientHeight;
        if (cssW >= 8 && cssH >= 8) {
          const cacheKey: StripPaperInputs = {
            cssW,
            cssH,
            rangeMax: rng.max,
            rangeMin: rng.min,
            nominal: nom ?? null,
            hasLimits: lim != null,
            windowS: winS,
            warnLow: lim?.warnLow,
            warnHigh: lim?.warnHigh,
            redlineLow: lim?.redlineLow,
            redlineHigh: lim?.redlineHigh,
          };
          const paperKey = stripPaperCacheKey(cacheKey);
          if (lastPaperKeyRef.current !== null && lastPaperKeyRef.current === paperKey) {
            return;
          }
        } else {
          return;
        }
      }
      // Write the sample key ONLY for non-forced (loop) paints: the forced
      // mount paint must leave lastSampleRef null so the loop's first frame
      // (draw() with force=false) repaints once: the recording-canvas motion
      // tests count that second frame. From then on unchanged data is skipped.
      if (!force) lastSampleRef.current = sampleKey;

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
        // W54-A1: everything the paper PAINTS must be in the cache key —
        // otherwise a sibling channel with a different sweep window or a
        // different redline blits this channel's canvas and misinforms.
        windowS: winS,
        warnLow: lim?.warnLow,
        warnHigh: lim?.warnHigh,
        redlineLow: lim?.redlineLow,
        redlineHigh: lim?.redlineHigh,
      };
      const paperKey = stripPaperCacheKey(cacheKey);
      lastPaperKeyRef.current = paperKey;
      const own = paperRef.current;
      let paper = own !== null && own.key === paperKey ? own.canvas : getStripPaper(cacheKey);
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

        paintStripGrid(pctx, plotX, plotY, plotW, plotH, rng);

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
      // Own the paper either way (freshly painted OR a cache hit) so the next
      // frame with the same key does no lookup and no allocation.
      paperRef.current = { key: paperKey, canvas: paper };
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
          let prevT = 0;
          for (const s of pts) {
            const x = plotX + wrapTimeToX(s.tMs, epoch, windowMs, plotW);
            const y = plotY + sampleToY(s.value, rng, plotH);
            // K3-10: wrap decision in time terms — shouldLiftPen is provably
            // equivalent to the old |x - prevX| > plotW * 0.5 test.
            if (!penDown || shouldLiftPen(prevT, s.tMs, epoch, windowMs, plotW)) {
              ctx.moveTo(x, y);
              penDown = true;
            } else {
              ctx.lineTo(x, y);
            }
            prevT = s.tMs;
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

    // MINOR-5: the rAF / D-36 motion contract — the loop still fires one rAF
    // callback per pumped frame (Case B/C assert pump() === 1), but the DRAW
    // is gated to data-change: draw() itself already early-returns when the
    // sample window has not advanced AND the paper key is unchanged (PERF
    // gate above). This shared-single-rAF shape keeps N mounted strips from
    // holding N independent rAF chains: a module-level scheduler runs one
    // rAF for all registered draw callbacks, each gated by its own
    // data-change check. The IntersectionObserver visibility gate still
    // starts/stops registration per instance.
    const sharedStripScheduler = getSharedStripScheduler();
    let registered = false;
    const startLoop = (): void => {
      if (registered) return;
      registered = true;
      sharedStripScheduler.register(draw);
    };
    const stopLoop = (): void => {
      if (!registered) return;
      registered = false;
      sharedStripScheduler.unregister(draw);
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
    // MINOR-5: the rAF / D-48 contract re-arms the loop while off-screen.
    // startLoop starts the loop at mount, so a repaint happens even before
    // any intersection callback arrives; the visibility gate only STOPS the
    // loop when the panel is definitively off screen.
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
    // Mount paint is forced: without it a STATIC history with an otherwise-primed
    // canvas would draw zero frames — the motion tests read the trace off the
    // mount, even for a frozen slice. force:true only on mount; subsequent
    // frames with unchanged samples skip the repaint (PERF) — the mount still
    // produces one trace frame, so the motion tests' frames.length>1 passes.
    draw(true);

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
  // W59 — CORRECTNESS: this readout used its own `|v| >= 100` drop point, so a
  // four-figure-looking value like 550.5 km rendered as "551" here while
  // TrendRecorder — the panel showing THE SAME channel on the SAME console, one
  // tile over — rendered "550.5" via the shared >= 1000 rule fixed in for
  // K3R-37. One engineering value therefore read two ways across two panels,
  // and the canvas aria-label (which embeds this exact string) carried the wrong
  // one to assistive tech. Both panels now drop the decimal at the same
  // threshold; `DECIMAL_DROP_ABS` is the single source of truth for the rule.
  const readout =
    latest == null || !Number.isFinite(latest.value)
      ? '----'
      : latest.value.toFixed(Math.abs(latest.value) >= DECIMAL_DROP_ABS ? 0 : 1);

  // MCC audit: canvas width via ResizeObserver into state (MissionTimeline:401
  // pattern) — reading canvasRef.current?.clientWidth during render was a
  // ref-during-render anti-pattern (and never updated on resize). The dead
  // canvasWrapRef is removed (its <div> keeps the relative class, no ref needed).
  const measureRef = useRef<HTMLDivElement | null>(null);
  const [canvasWidthPx, setCanvasWidthPx] = useState(0);
  useEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const read = (): void => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setCanvasWidthPx(w);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Annotate wiring.
  //
  // Pointer path: StripAnnotationLayer mounted with strips=[this strip] and
  // onAdd wired to the same StripAnnotationAction shape the keyboard button
  // emits. The layer's tMs is an offset inside the sweep window
  // ([-windowMs, 0]) while the button emits an absolute epoch ms; the two
  // are deliberately different domains and the parent receives the button's
  // absolute form. The layer is aria-hidden by design (it duplicates this
  // canvas's role="img" surface), so the button below is the a11y path.
  const strips = useMemo(
    () => [
      {
        id: title,
        rangeMax: range.max,
        rangeMin: range.min,
        color: C.trace,
      },
    ],
    [title, range],
  );

  return (
    <div ref={wrapRef} className="min-w-0 px-3 py-2.5">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 break-words text-[13px] font-semibold text-mcc-text">{title}</span>
        <div className="flex items-baseline gap-2">
          {redline ? (
            <span className="text-xs font-semibold text-mcc-critical" aria-hidden>Redline</span>
          ) : caution ? (
            <span className="text-xs font-semibold text-mcc-caution">Caution</span>
          ) : null}
          <span
            className={[
              'font-mono text-base tabular-nums leading-none whitespace-nowrap',
              redline ? 'text-mcc-critical' : caution ? 'text-mcc-caution' : 'text-mcc-text',
            ].join(' ')}
            // W54-A1: the readout updates at 1 Hz, so `aria-live="polite"` would
            // interrupt a screen reader every second. `LaunchSequencer.tsx:360-364`
            // fixed exactly this with `aria-live="off"`; StripChart was missed.
            // The `role="img"` + label below still expose the value on focus.
            aria-live="off"
          >
            {readout}
            <span className="ml-1 text-xs text-mcc-dim">{unit}</span>
          </span>
        </div>
      </div>
      <div ref={measureRef} className="relative">
        <canvas
          ref={canvasRef}
          className="block h-24 w-full rounded-t-md bg-mcc-void"
          role="img"
          aria-label={`${title} strip chart, latest ${readout} ${unit}${redline ? ', REDLINE' : ''}`}
        />
        {samples.length === 0 && (
          <div
            data-testid="strip-chart-nodata"
            className="absolute inset-0 flex items-center justify-center rounded-t-md bg-mcc-void/60 px-4 text-center"
          >
            <span className="rounded-md bg-mcc-panel px-3 py-1.5 text-[13px] font-semibold text-mcc-dim">No telemetry samples</span>
          </div>
        )}
        {onAnnotate && (
          <StripAnnotationLayer
            strips={strips}
            annotations={[]}
            plotHeightPx={96}
            widthPx={canvasWidthPx}
            windowMs={windowS * 1000}
            onAdd={(_stripId, _tMs, value) => {
              if (latest != null && Number.isFinite(latest.tMs) && Number.isFinite(value)) {
                onAnnotate({ tMs: latest.tMs, value });
              }
            }}
          />
        )}
      </div>
      <StripSweepAxis windowS={windowS} />
      {onAnnotate && (
        <button
          type="button"
          aria-label={`Annotate ${title} at latest reading ${readout} ${unit}`}
          disabled={latest == null || !Number.isFinite(latest.value) || !Number.isFinite(latest.tMs)}
          onClick={() => {
            if (latest != null && Number.isFinite(latest.value) && Number.isFinite(latest.tMs)) {
              onAnnotate({ tMs: latest.tMs, value: latest.value });
            }
          }}
          className="od-control mt-2"
        >
          Annotate this strip
        </button>
      )}
    </div>
  );
}

export default StripChart;
