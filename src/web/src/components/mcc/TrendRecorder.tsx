/**
 * W5D (2026-09-19): TrendRecorder — MCC long-horizon trend window.
 * C10 (2026-09-19): multi-trace channel overlay compare.
 *
 * Shows 30 minutes of per-channel history (state/trendRecorder rings) far
 * beyond the twin's 120-frame presentation window, with a big sweeping
 * StripChart, zoom buttons (1/5/15/30 min lap) and live MIN/MAX/AVG/N
 * engineering stats. Render discipline: the ONLY subscription is the
 * recorder's 1 Hz version counter (via useTrendRecorder) — this window never
 * touches the 10 Hz store path, and StripChart's rAF loop does the painting.
 *
 * C10 OVERLAY DESIGN — per-trace NORMALIZATION (option (a), documented per
 * the task spec; dual-axis was rejected as NOT trivially safe here: the
 * StripChart draws one shared canvas with one y-domain, one sweep clock and
 * one erase gap, so a second axis would falsify the limit bands, the nominal
 * line and the digital readout that all read the single `range`):
 *  - The PRIMARY channel (last clicked chip, shown bold) renders exactly as
 *    today: flight-rule y-axis (ChannelDef.range), limit bands, nominal line,
 *    digital readout — zero visual shift for the default single-channel
 *    state.
 *  - Each ADDITIONAL selected channel is a secondary trace on the SAME
 *    sweep-time axis, thin + muted. Its values are resampled onto the
 *    primary's timestamps (nearest-neighbor over the primary sweep window)
 *    and then LINEARLY NORMALIZED into the primary's y-range:
 *        y = range.min + (v - sMin) / (sMax - sMin) * (range.max - range.min)
 *    where sMin/sMax are the channel's OWN min/max over the sweep window.
 *  - Honesty: no fake shared axis — every normalized secondary trace carries
 *    a "×norm" badge and the legend row shows each trace's true window
 *    min/max from the recorder stats, so the plotted shape is interpretable
 *    without pretending the y-ticks belong to it.
 *
 * Selection is pure multi-select state: ordered array, primary = last
 * element, capped at MAX_TRACES via the pure toggleChannel() helper (cap
 * overflow → toast). Default state is EXACTLY the pre-C10 single-channel
 * behavior (first channel only).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTrendRecorder } from '../../hooks/useTrendRecorder';
import {
  TREND_CHANNEL_IDS,
  deriveTrendChannelIds,
  effectiveTrendSelection,
  toggleChannel,
  TREND_TRACE_CAP,
  type TrendStats,
} from '../../state/trendRecorder';
import { showToast } from '../../utils/toast';
import {
  getChannel,
  getActiveProfile,
  getChannelCatalog,
  getProfileRevision,
  isChannelTelemetered,
  subscribeProfileChanged,
} from '../../data/channelResolver';
import type { ChannelDef } from '../../types/channels';
import {
  advanceSweepClock,
  downsampleSamples,
  selectWindowSamples,
  wrapTimeToX,
  sampleToY,
  sweepGapSegments,
  STRIP_DECIMAL_DROP_ABS,
  formatStripValue,
  type StripSample,
  // W59: `type SweepClock` moved to `ownedSweepClock.ts` with the D-41 reseed
  // rule that is the only consumer of it here (advanceSweepClock still infers
  // its argument type at the call site).
} from './stripMath';

export interface TrendRecorderProps {
  className?: string;
  /** Initially selected recorded channel id (default: first). */
  channelId?: string;
  /** Initial sweep/stats window in seconds (default: 300 = 5 min). */
  windowS?: number;
}

/** Zoom presets: sweep lap duration + stats window together. */
const WINDOWS: readonly { label: string; s: number }[] = [
  { label: '1 min', s: 60 },
  { label: '5 min', s: 300 },
  { label: '15 min', s: 900 },
  { label: '30 min', s: 1800 },
];

const DEFAULT_CHANNEL = TREND_CHANNEL_IDS[0];
const DEFAULT_WINDOW_S = 300;

/** Max overlaid traces (1 primary + up to 3 secondary). */
const MAX_TRACES = TREND_TRACE_CAP;

/** Secondary traces are muted cyan so the primary always reads on top. */
const SECONDARY_COLOR = 'rgba(133, 206, 215, 0.55)';

/**
 * K3R-37: ONE rounding rule for the whole panel. The header readout carried
 * its own |v| >= 100 threshold while the legend + stats block used 1000, so
 * one number (altitude 550.5 km) rendered as "551" in the readout and
 * "550.5" in the MIN/MAX/AVG cells directly beneath it. Both sites now go
 * through fmtValue(); the aria-label reuses the same readout string.
 *
 * W59: the drop point is STRIP_DECIMAL_DROP_ABS from stripMath — the same
 * constant StripChart.tsx routes its readout through. The two panels render
 * the SAME channel on the SAME console, so a private literal here would let
 * them read one value two ways the instant the shared constant moves.
 */

/** Compact engineering precision: one decimal, dropped from four figures up.
 *  Delegates to the shared stripMath formatter so this panel cannot drift. */
const fmtValue = (v: number): string => formatStripValue(v);

/** Stats readout formatting: compact engineering precision, empty -> dashes. */
const fmt = (v: number, n: number): string =>
  n === 0 || !Number.isFinite(v) ? '----' : fmtValue(v);

const chipBase =
  'od-control min-h-8 px-2 py-1 text-[13px]';
const chipOn = 'od-control-primary';
const chipOff = 'text-mcc-dim';
/** Selected but non-primary chip (still in the overlay, not the y-axis owner). */
const chipSecondary = 'border-mcc-crew text-mcc-crew';

const GAP_PX = 26; // erase gap ahead of the write head (mirrors StripChart)
const PAD_L = 44; // left gutter for min/max labels (matches StripChart; widened from 34 so formatted ticks fit)
const PAD_B = 4;
const MAX_DPR = 2;

/** Legend entry: one active overlay trace. */
interface LegendEntry {
  id: string;
  title: string;
  unit: string;
  primary: boolean;
  /** True when the drawn trace is normalized into the primary's y-range. */
  normalized: boolean;
  /** True when the channel has no telemetry (honest "NO DATA" legend row). */
  empty: boolean;
  st: TrendStats;
}

/**
 * W59: the D-41 reseed rule (`OwnedSweepClock`, `reseedSweepClock`) moved to
 * the sibling `ownedSweepClock.ts`. It is pure by construction — no refs, no
 * canvas — so keeping it in this `.tsx` only cost the trend-recorder chunk its
 * Fast Refresh hot patch. Re-exported because `tests/unit/trendRecorder.test.ts`
 * imports `reseedSweepClock` from this module.
 */
import { reseedSweepClock, type OwnedSweepClock } from './ownedSweepClock';
import {
  getStripPaper,
  setStripPaper,
  stripPaperCacheKey,
  type StripPaperInputs,
} from './stripPaperCache';
export type { OwnedSweepClock } from './ownedSweepClock';
/**
 * Audit Med-4 / LOW-2 HIGH: the shared single-rAF scheduler — ONE rAF for
 * every StripChart and every OverlayStripChart. Used to live in StripChart.tsx
 * as a private helper; it is exported from there and reused here so N mounted
 * strips cost one rAF callback per frame instead of N. Each draw() keeps its
 * own sample-key + paper-key gate, so unchanged charts paint zero pixels.
 */
import { getSharedStripScheduler, paintStripGrid, STRIP_INK as C, StripSweepAxis } from './StripChart';

/**
 * One self-contained canvas overlay: the primary flight-rule strip (same
 * drawing model as StripChart — sweep clock, erase gap, write head) plus
 * thin normalized secondary traces. Self-contained because StripChart has
 * no secondary-trace extension point and its DOM chrome (title + readout)
 * must stay primary-only.
 */
function OverlayStripChart({
  primaryDef,
  primarySamples,
  secondary,
  windowS,
}: {
  primaryDef: ChannelDef;
  primarySamples: StripSample[];
  secondary: { def: ChannelDef; samples: StripSample[] }[];
  windowS: number;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paperRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  // W59: the latest-props mirror is now written in `useLayoutEffect`, never
  // during render. A render that never commits (StrictMode double-render, a
  // concurrent render that gets preempted) used to leave its props in the ref,
  // so the rAF loop could paint an ABANDONED render's series — on a 30-minute
  // trend window that is a chart showing samples the vehicle never sent.
  //
  // `useLayoutEffect` rather than `useEffect` because the drawing loop reads
  // this ref from a rAF callback: layout effects run synchronously inside the
  // commit, before the browser paints and before the next rAF tick, so no
  // frame is ever painted from the previous render's props. The comment this
  // replaces asked for exactly that ("lands before the rAF loop's next frame
  // instead of waiting for an effect") — a passive effect would not deliver
  // it, a layout effect does.
  const dataRef = useRef({ primaryDef, primarySamples, secondary, windowS });
  // MAJOR-1 model + D-41: one sweep epoch, owned by the primary channel.
  // Reseeded in the same layout effect (see above) so the reseed lands before
  // the rAF loop's next frame. The rule itself is pure and stays pinned by
  // tests/unit/trendRecorder.test.ts.
  const sweepRef = useRef<OwnedSweepClock | null>(null);
  // LOW-2 HIGH fix: sample-key gate mirroring StripChart's PERF gate. The
  // shared scheduler still invokes draw() exactly once per pumped frame
  // (D-36), but an unchanged series paints zero pixels. The key covers the
  // primary's latest stamp + length and every secondary's identity so a new
  // overlay or an advanced window repaints while a repeat tick does not.
  const lastSampleRef = useRef<string | null>(null);
  const lastPaperKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    dataRef.current = { primaryDef, primarySamples, secondary, windowS };
    sweepRef.current = reseedSweepClock(sweepRef.current, primaryDef.id);
  });

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const draw = (force = false): void => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return; // headless without a 2d backend — nothing to paint
      const { primaryDef: def, primarySamples: raw, secondary: secs, windowS: winS } =
        dataRef.current;

      // PERF (StripChart-pattern): skip repaint when the sample window has not
      // advanced. D-36 still receives one draw() invocation per pumped frame
      // via the shared scheduler, but unchanged data paints zero pixels.
      // force:true only on mount — same split as StripChart so the loop's
      // first frame repaints once for the motion tests, then gates.
      const latestSample = raw.length > 0 ? raw[raw.length - 1] : null;
      const sampleKey = [
        latestSample ? `${raw.length}:${latestSample.tMs}` : '0:0',
        winS,
        def.id,
        `${def.range.min}:${def.range.max}`,
        secs.map((s) => `${s.def.id}:${s.samples.length}:${s.samples.length > 0 ? s.samples[s.samples.length - 1]!.tMs : 0}`).join('|'),
      ].join('\0');
      const dataAdvanced = force || lastSampleRef.current !== sampleKey;
      if (!dataAdvanced) {
        const cssW0 = canvas.clientWidth;
        const cssH0 = canvas.clientHeight;
        if (cssW0 < 8 || cssH0 < 8) return;
        const cacheKey0: StripPaperInputs = {
          owner: 'OverlayStripChart',
          padL: PAD_L,
          cssW: cssW0,
          cssH: cssH0,
          rangeMax: def.range.max,
          rangeMin: def.range.min,
          nominal: null,
          hasLimits: false,
          windowS: winS,
        };
        const paperKey0 = stripPaperCacheKey(cacheKey0);
        if (lastPaperKeyRef.current !== null && lastPaperKeyRef.current === paperKey0) {
          return;
        }
      }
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

      const rng = def.range;
      const plotX = PAD_L;
      const plotY = 2;
      const plotW = Math.max(1, cssW - PAD_L - 2);
      const plotH = Math.max(1, cssH - plotY - PAD_B);

      // ── paper (PERF: reuse stripPaperCache — was a full repaint per rAF) ──
      const cacheKey: StripPaperInputs = {
        owner: 'OverlayStripChart',
        padL: PAD_L,
        cssW,
        cssH,
        rangeMax: rng.max,
        rangeMin: rng.min,
        nominal: null,
        hasLimits: false,
        windowS: winS,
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
        paintStripGrid(pctx, plotX, plotY, plotW, plotH, rng);
        setStripPaper(cacheKey, paper);
      }
      paperRef.current = { key: paperKey, canvas: paper };
      if (typeof ctx.drawImage === 'function') {
        ctx.drawImage(paper, 0, 0, cssW, cssH);
      } else {
        ctx.fillStyle = C.void;
        ctx.fillRect(0, 0, cssW, cssH);
      }

      // Stable sweep clock, pinned on the PRIMARY series (MAJOR-1 model).
      const sweep = advanceSweepClock(sweepRef.current?.clock ?? null, raw);
      sweepRef.current = { ownerId: def.id, clock: sweep };
      if (!(sweep && raw.length > 1 && winS > 0)) return;
      const windowMs = winS * 1000;
      const latestT = raw[raw.length - 1].tMs;
      const epoch = sweep.epochMs;
      const lap = selectWindowSamples(raw, latestT, windowMs);
      const pts = downsampleSamples(lap, Math.max(2, Math.floor(plotW)));

      // ── secondary normalized traces (under the primary) ──────────────────
      // Nearest-neighbor resample onto the primary's (downsampled) sweep
      // timestamps, then linear normalization into the primary's y-range
      // using the channel's OWN window min/max (per-trace ×norm).
      for (const sec of secs) {
        const sLap = selectWindowSamples(sec.samples, latestT, windowMs);
        if (sLap.length < 2) continue;
        let sMin = Infinity;
        let sMax = -Infinity;
        for (const s of sLap) {
          if (s.value < sMin) sMin = s.value;
          if (s.value > sMax) sMax = s.value;
        }
        if (!(sMax > sMin)) continue; // flat/no-data trace can't be normalized
        let cursor = 0;
        ctx.save();
        ctx.beginPath();
        ctx.rect(plotX, plotY, plotW, plotH);
        ctx.clip();
        ctx.strokeStyle = SECONDARY_COLOR;
        ctx.lineWidth = 1;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        let penDown = false;
        let prevX = 0;
        for (const p of pts) {
          // nearest-neighbor: advance while the next secondary sample is
          // strictly closer to this primary timestamp than the current one
          while (
            cursor + 1 < sLap.length &&
            Math.abs(sLap[cursor + 1].tMs - p.tMs) <= Math.abs(sLap[cursor].tMs - p.tMs)
          ) {
            cursor += 1;
          }
          const norm = (sLap[cursor].value - sMin) / (sMax - sMin);
          const yv = rng.min + norm * (rng.max - rng.min);
          const x = plotX + wrapTimeToX(p.tMs, epoch, windowMs, plotW);
          const y = plotY + sampleToY(yv, rng, plotH);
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
      }

      // ── the primary trace (StripChart's exact sweep model) ────────────────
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

        // ── erase gap + write head (primary) ───────────────────────────────
        const headX = plotX + wrapTimeToX(latestT, epoch, windowMs, plotW);
        ctx.fillStyle = C.void;
        for (const seg of sweepGapSegments(headX - plotX, GAP_PX, plotW)) {
          ctx.fillRect(plotX + seg.x, plotY, seg.w, plotH);
        }
        ctx.fillStyle = C.trace;
        ctx.fillRect(Math.min(headX, plotX + plotW - 1), plotY, 1, plotH);
      }
    };

    // MINOR-5 + LOW-2 HIGH: the shared single-rAF scheduler — one rAF for
    // every StripChart and every OverlayStripChart. draw() is still invoked
    // exactly once per pumped frame (D-36 pump()===1), but each draw keeps
    // its own sample-key + paper-key gate above, so unchanged data paints
    // zero pixels instead of a full paper + trace + secondary resample.
    let registered = false;
    const shared = getSharedStripScheduler();
    // Stable draw identity for register/unregister — the shared scheduler
    // keys callbacks by reference (Set), so the wrapper must be the SAME
    // function object on both paths or unregister silently no-ops.
    const drawCb = (): void => draw();
    const startLoop = (): void => {
      if (registered) return;
      registered = true;
      shared.register(drawCb);
    };
    const stopLoop = (): void => {
      if (!registered) return;
      registered = false;
      shared.unregister(drawCb);
    };

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          let visible = false;
          for (const e of entries) visible = e.isIntersecting;
          if (visible) startLoop();
          else stopLoop();
        },
        { threshold: 0 },
      );
      io.observe(wrap);
    } else {
      startLoop(); // jsdom / ancient browsers: assume visible
    }
    // Mount paint is forced: without it a STATIC history with an otherwise-primed
    // canvas would draw zero frames — same split as StripChart (force on mount
    // only; the loop's first non-forced frame repaints once, then gates).
    draw(true);

    return () => {
      stopLoop();
      io?.disconnect();
    };
  }, []);

  const latest = primarySamples.length > 0 ? primarySamples[primarySamples.length - 1] : undefined;
  const readout = latest == null || !Number.isFinite(latest.value) ? '----' : fmtValue(latest.value);
  const unit = primaryDef.unit;

  return (
    // CORRECTNESS: `wrapRef` is the IntersectionObserver's target AND the
    // effect's mount guard (`if (!wrap || !canvas) return;`). It was declared
    // at line 162 and read at line 189 but was NEVER attached to any element —
    // StripChart.tsx:405, the model this overlay copies, does attach it. The
    // effect therefore bailed on every mount: no IntersectionObserver was ever
    // constructed, and the `else startLoop()` fallback that jsdom/legacy
    // browsers rely on was unreachable too, because the guard returned first.
    // The 30-minute trend window rendered its chrome, its legend, its stats and
    // its numeric readout — but its canvas stayed blank, forever. An operator
    // watching for a battery runaway saw an empty plot area next to a live
    // MIN/MAX that said the excursion was happening.
    <div
      ref={wrapRef}
      className="min-w-0"
    >
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-mcc-dim">Primary trace</p>
          <p className="break-words text-sm font-semibold text-mcc-text">{primaryDef.title}</p>
        </div>
        <span className="whitespace-nowrap font-mono text-lg tabular-nums leading-none text-mcc-text">
          {readout}
          <span className="ml-1 text-xs text-mcc-dim">{unit}</span>
        </span>
      </div>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        className="block h-24 w-full rounded-t-md bg-mcc-void focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-info"
        role="img"
        aria-label={`${primaryDef.title} strip chart${secondary.length > 0 ? ` with ${secondary.length} normalized overlay traces` : ''}, latest ${readout} ${unit}`}
      />
      <StripSweepAxis windowS={windowS} />
    </div>
  );
}

export function TrendRecorder({ className = '', channelId, windowS }: TrendRecorderProps) {
  const { getSeries, stats, isRecording, version } = useTrendRecorder();
  // Ordered multi-select: last element = PRIMARY (y-axis owner, bold chip).
  const [selected, setSelected] = useState<string[]>([channelId ?? DEFAULT_CHANNEL]);
  const [selWindow, setSelWindow] = useState(windowS ?? DEFAULT_WINDOW_S);

  // T1 (catalog enumeration): chips enumerate the ACTIVE catalog, not the
  // static TREND_CHANNEL_IDS — a profile swaps the catalog at boot (and on
  // revision), so the picker re-derives whenever the profile settles
  // (ConsoleLayout.tsx:205 pattern). Derived = TREND ∩ catalog (+ appended
  // telemetered profile-only ids, dark customs excluded — see
  // deriveTrendChannelIds). `profileRevision` is an intentional invalidation
  // trigger: getChannelCatalog reads the resolver singleton, which the memo
  // callback never names, so listing the revision is what re-runs it — the
  // same load-bearing suppression shape as the `version` deps below.
  const profileRevision = useSyncExternalStore(subscribeProfileChanged, getProfileRevision);
  const chipIds = useMemo<string[]>(
    () => deriveTrendChannelIds(getChannelCatalog(), isChannelTelemetered, getActiveProfile() !== null),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `profileRevision` is an intentional invalidation trigger (see above): the callback reads the resolver singleton via getChannelCatalog()/isChannelTelemetered, neither of which React can see — the revision is the dep that re-runs the derivation when a profile settles.
    [profileRevision],
  );
  // The RENDERED selection: pruned to the derived set, with a stranded
  // primary fallen back to the first survivor (never the empty face for a
  // channel this spacecraft does not have). The stored `selected` keeps the
  // operator's picks verbatim, so clearing the profile restores them.
  const effectiveSelected = useMemo(
    () => effectiveTrendSelection(selected, chipIds),
    [selected, chipIds],
  );

  const primaryId = effectiveSelected[effectiveSelected.length - 1];
  const primaryDef = getChannel(primaryId);
  const primaryRange = primaryDef?.range ?? { min: 0, max: 1 };

  // ── series reads, memoized per channel (C10 perf req) ────────────────────
  // Re-materialized when the SELECTION changes or when the recorder bumps
  // its 1 Hz VERSION. getSeries is identity-stable across versions, so it
  // must NOT be the only dep — a version-only tick would hand the chart a
  // stale (forever-empty on fresh boots) cache and pin the no-history state
  // even while stats() shows samples (D03 e2e caught exactly this).
  const seriesCache = useMemo(() => {
    const cache = new Map<string, StripSample[]>();
    for (const id of effectiveSelected) cache.set(id, getSeries(id));
    return cache;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `version` is an intentional invalidation trigger (see above): getSeries is identity-stable across the recorder's in-place ring writes, so it must be listed even though the callback never reads it — removing it would hand the chart a stale (forever-empty on fresh boots) cache at the 1 Hz version tick.
  }, [effectiveSelected, getSeries, version]);

  const primarySamples = primaryId === undefined ? [] : (seriesCache.get(primaryId) ?? []);

  // Secondary channels: skip ids with no def or none of their own telemetry.
  const secondaryTraces = useMemo(() => {
    const out: { def: ChannelDef; samples: StripSample[] }[] = [];
    for (const id of effectiveSelected) {
      if (id === primaryId) continue;
      const def = getChannel(id);
      if (!def) continue;
      const samples = seriesCache.get(id) ?? [];
      if (samples.length === 0) continue;
      out.push({ def, samples });
    }
    return out;
  }, [effectiveSelected, primaryId, seriesCache]);

  // ── legend rows: window min/max per trace from the recorder stats ────────
  //
  // W59 — CORRECTNESS: `version` belongs in this dep array and was missing.
  // The recorder folds each new 1 Hz frame into its rings IN PLACE and
  // `stats` is an identity-stable instance arrow, so a 1 Hz bump changes
  // NOTHING in the previous dep set ([selected, stats, selWindow]) — the memo
  // returned its mount-time rows forever. Every legend row therefore displayed
  // the MIN/MAX it had when the panel opened: the per-channel window min and max
  // beside the trace froze at the first reading while the live MIN/MAX/AVG/N grid
  // below them (called directly on each render) kept updating, so the SAME
  // window was reported with two different answers on one panel. On an overlay
  // chart that is the range an operator reads to judge how close a trace ran to
  // its limits — a stale one hides the excursion that is happening right now.
  // `seriesCache` directly above already carries `version` for exactly this
  // reason; this memo had simply not been given it.
  const legend: LegendEntry[] = useMemo(
    () =>
      effectiveSelected.map((id, i) => {
        const def = getChannel(id);
        const st = stats(id, selWindow);
        const primary = i === effectiveSelected.length - 1;
        return {
          id,
          title: def?.title ?? id,
          unit: def?.unit ?? '',
          primary,
          normalized: !primary,
          empty: st.n === 0,
          st,
        };
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `version` is an intentional invalidation trigger (see W59 above): stats is an identity-stable arrow and the recorder folds each 1 Hz frame in place, so the callback reads nothing that changes on a version tick — the dep exists purely to re-run the memo each tick.
    [effectiveSelected, stats, selWindow, version],
  );

  /** Chip click = pure multi-select toggle (cap overflow → toast). */
  const onChipClick = (id: string): void => {
    setSelected((prev) => {
      // Toggle against the EFFECTIVE selection: stored picks for channels
      // the active profile does not have must not count toward the cap or
      // resurrect as phantom secondaries. `prev` may lag a profile swap by
      // one render, so prune it through the same derivation first. The
      // toggle helpers are pure; `chipIds` is render-current here.
      const base = effectiveTrendSelection(prev, chipIds);
      const r = toggleChannel(base, id, MAX_TRACES);
      if (r.rejected) {
        showToast(`TRACE LIMIT — MAX ${MAX_TRACES} OVERLAYS`, 'warning');
      }
      return r.selected;
    });
  };

  const st = primaryId === undefined ? { min: 0, max: 0, avg: 0, n: 0 } : stats(primaryId, selWindow);
  const unit = primaryDef?.unit ?? '';

  return (
    <section
      className={`mcc-panel flex min-h-0 min-w-0 flex-col overflow-hidden ${className}`}
      aria-label="Trend recorder"
    >
      <header className="mcc-tile-head flex shrink-0 flex-wrap items-baseline justify-between gap-2 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-mcc-text">Trend recorder</h2>
        <span
          className={`flex items-center gap-1.5 text-[13px] font-semibold ${isRecording ? 'text-mcc-crew' : 'text-mcc-dim'}`}
          data-testid="trend-rec"
          title={isRecording ? 'Twin live — recording at 1 Hz' : 'Twin paused — recorder armed'}
        >
          <span aria-hidden data-testid="trend-rec-dot" className="size-1.5 rounded-full bg-current" />
          {isRecording ? 'Recording' : 'Standby'}
        </span>
      </header>

      <div
        tabIndex={0}
        aria-label="Trend recorder controls and traces"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-info"
      >
        <div role="group" aria-label="Trend channel" className="shrink-0">
          <p className="mb-1.5 text-[13px] font-semibold text-mcc-dim" aria-hidden>Channels</p>
          <div className="flex flex-wrap gap-1.5">
            {chipIds.map((id) => {
              const ch = getChannel(id);
              if (!ch) return null;
              const selIdx = effectiveSelected.indexOf(id);
              const active = selIdx !== -1;
              const isPrimary = id === primaryId;
              const classes = !active
                ? chipOff
                : isPrimary
                  ? chipOn
                  : chipSecondary;
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`trend-channel-${id}`}
                  onClick={() => onChipClick(id)}
                  className={`${chipBase} ${classes} ${isPrimary ? 'font-bold' : ''}`}
                  aria-pressed={active}
                  aria-label={`${ch.title}${isPrimary ? ', primary trace' : active ? ', overlay trace' : ''}`}
                  title={
                    isPrimary
                      ? 'Primary trace — owns the y-axis and readout'
                      : active
                        ? 'Overlay trace — normalized to the primary axis'
                        : 'Click to overlay (max 4 traces)'
                  }
                >
                  {ch.title}
                </button>
              );
            })}
          </div>
        </div>

        {/* zoom window buttons */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5" role="group" aria-label="History window">
          <span className="mr-1 text-[13px] font-semibold text-mcc-dim" aria-hidden>History window</span>
          {WINDOWS.map((w) => {
            const active = w.s === selWindow;
            return (
              <button
                key={w.s}
                type="button"
                data-testid={`trend-window-${w.s}`}
                onClick={() => setSelWindow(w.s)}
                className={`${chipBase} ${active ? chipOn : chipOff}`}
                aria-pressed={active}
              >
                {w.label}
              </button>
            );
          })}
        </div>

        {/* the big strip — or the honest empty state */}
        {primarySamples.length === 0 ? (
          <div
            data-testid="trend-no-history"
            className="flex min-h-28 shrink-0 flex-col justify-center rounded-md bg-mcc-void px-4 py-3"
          >
            <p className="text-sm font-semibold text-mcc-text">No history for this channel</p>
            <p className="mt-1 text-[13px] text-mcc-dim">Recorder armed, waiting for telemetry.</p>
          </div>
        ) : (
          <OverlayStripChart
            primaryDef={primaryDef ?? { id: primaryId ?? '', title: primaryId ?? '', unit: '', range: primaryRange }}
            primarySamples={primarySamples}
            secondary={secondaryTraces}
            windowS={selWindow}
          />
        )}

        {/* legend — one row per active trace: swatch + title + window min/max */}
        {legend.length > 0 && (
          <div
            data-testid="trend-legend"
            className="shrink-0 border-t border-mcc-line pt-2"
            aria-label="Active trend traces"
          >
            <div className="flex flex-wrap justify-between gap-x-2 pb-1 text-xs text-mcc-dim" aria-hidden>
              <span>Selected traces</span>
              <span>Window min–max</span>
            </div>
            {legend.map((e) => (
              <div
                key={e.id}
                data-testid={`trend-legend-${e.id}`}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-1 py-1"
              >
                <span
                  aria-hidden
                  className="h-0.5 w-3 shrink-0 self-center rounded-full"
                  style={
                    e.primary
                      ? { backgroundColor: C.trace }
                      : { backgroundColor: SECONDARY_COLOR }
                  }
                />
                <span
                  className={`min-w-0 break-words text-[13px] ${
                    e.primary ? 'font-semibold text-mcc-text' : 'text-mcc-dim'
                  }`}
                >
                  {e.title}
                </span>
                {e.normalized && !e.empty && (
                  <span className="shrink-0 text-xs text-mcc-dim" title="Normalized overlay">
                    Normalized
                  </span>
                )}
                {e.empty ? (
                  <span className="ml-auto shrink-0 text-xs text-mcc-dim">
                    No data
                  </span>
                ) : (
                  <span className="ml-auto shrink-0 whitespace-nowrap font-mono text-xs tabular-nums text-mcc-text">
                    {fmt(e.st.min, e.st.n)}
                    <span className="mx-1 text-mcc-dim">–</span>
                    {fmt(e.st.max, e.st.n)}
                    <span className="ml-0.5 text-xs text-mcc-dim">{e.unit}</span>
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        {/* live engineering stats over the selected window (PRIMARY) */}
        <div
          data-testid="trend-stats"
          className="grid shrink-0 grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-x-3 gap-y-2 rounded-md bg-mcc-void p-3"
          aria-label={`Trend statistics, last ${selWindow / 60} ${selWindow === 60 ? 'minute' : 'minutes'}`}
        >
          {(
            [
              ['Min', st.min],
              ['Max', st.max],
              ['Average', st.avg],
            ] as const
          ).map(([label, v]) => (
            <div
              key={label}
              className="min-w-0"
            >
              <div className="text-xs text-mcc-dim">{label}</div>
              <div className="font-mono text-sm tabular-nums leading-tight text-mcc-text">
                {fmt(v, st.n)}
                <span className="ml-0.5 text-xs text-mcc-dim">{st.n > 0 ? unit : ''}</span>
              </div>
            </div>
          ))}
          <div className="min-w-0">
            <div className="text-xs text-mcc-dim">Samples</div>
            <div className="font-mono text-sm tabular-nums leading-tight text-mcc-text">
              {st.n}
            </div>
          </div>
        </div>

        <div className="shrink-0 text-xs text-mcc-dim">
          30-minute buffer at 1 Hz · {primarySamples.length} {primarySamples.length === 1 ? 'sample' : 'samples'} held
        </div>
      </div>
    </section>
  );
}

export default TrendRecorder;
