import React, { useRef, useSyncExternalStore } from 'react';
import {
  // W59: the stats store (publish/subscribe/snapshot), the quantile, the
  // rolling frame window and the ?perf=1 opt-in live in the sibling
  // frameStatsStore — see its header.
  createFrameWindow,
  getFrameStatsSnapshot,
  isPerfOverlayEnabled,
  publishFrameStats,
  subscribeFrameStats,
  fpsFromP50,
  RECOMPUTE_EVERY_MS,
  type FrameBudgetStats,
} from './frameStatsStore';
import { useFrame, useThree } from '@react-three/fiber';

/**
 * ENH-02: opt-in frame-budget probe + HUD chip — the objective measurement
 * the 3D layer never had (the same invisibility that let satellite.glb
 * silently regress 552 KB → 1.24 MB).
 *
 * Split in two parts because of the R3F reconciler boundary:
 *   - `FrameBudgetProbe`  — inside <Canvas>, samples per-frame costs in
 *     useFrame and publishes them (window.__orbitdeckPerf for tests/CI +
 *     the module-level stats store below). Renders null (R3F children are
 *     three objects, not DOM).
 *   - `FrameBudgetChip`   — a DOM overlay OUTSIDE the canvas, sibling of the
 *     canvas in the viewer layout. It SUBSCRIBES to the store itself
 *     (self-subscribing leaf, same pattern as HotspotPins/RwStatusBar).
 *
 * D-34 fix: the probe only mounts when the overlay is actually shown (see
 * `isPerfOverlayEnabled()` at the CanvasStage call site), and the 2 Hz stats
 * stream travels through the tiny store below instead of viewer React state —
 * the top-level viewer never re-renders for frame-budget updates, so the
 * overlay can no longer distort the very budget it measures.
 *
 * Enablement (D-34): EXPLICIT opt-in via `?perf=1` in every build, dev
 * included. The probe used to mount unconditionally in dev, taxing every
 * dev session with a 2 Hz stats stream; it now stays OFF unless the URL
 * carries `?perf=1` — the same opt-in the e2e perf gate already navigates
 * with, and the same query-param convention the `?quality=` overrides use.
 * When disabled neither the probe nor the chip is mounted/rendered.
 *
 * Metrics (rolling 300-frame window, recomputed at 2 Hz):
 *   - frame time p50 / p95 / max (ms) from rAF deltas
 *   - renderer.info.render.calls / triangles (last frame)
 *   - JS heap used MB (performance.memory, Chromium-only, best effort)
 *   - measured FPS (derived from p50)
 */

/**
 * Inside-Canvas sampler. Renders null; publishes stats to the window global
 * + the store above. Only mounted when `isPerfOverlayEnabled()` is true
 * (D-34: explicit opt-in), so sessions that did not opt in — dev included —
 * never pay a useFrame subscription at all.
 */
export const FrameBudgetProbe: React.FC = () => {
  const { gl } = useThree();

  // W59: a fixed-capacity ring buffer, not an array with a per-frame `shift()`.
  // The old `push(); if (length > WINDOW) shift()` memmoved 299 elements 60×
  // a second to discard one, forever. The sort scratch is allocated ONCE here
  // (the naive version sorted the same 300 samples three times per recompute —
  // once for max, once inside frameTimeQuantile for p50, once for p95).
  const windowRef = useRef<ReturnType<typeof createFrameWindow>>(createFrameWindow());
  const sortScratchRef = useRef<number[]>([]);
  const lastRecomputeRef = useRef(0);
  const lastFrameEndRef = useRef<number | null>(null);

  // ENH-02 perf gate: `orbitdeck:perf-reset` clears the rolling window so the
  // budget can be measured over post-warmup frames only (cold-start shader
  // compilation and first-present stalls would otherwise dominate p95 for
  // minutes). Probe unmount also clears the published stats so a stale
  // window can never satisfy a later assertion.
  React.useEffect(() => {
    const reset = () => {
      windowRef.current.reset();
      lastRecomputeRef.current = 0;
    };
    window.addEventListener('orbitdeck:perf-reset', reset);
    return () => {
      window.removeEventListener('orbitdeck:perf-reset', reset);
      delete window.__orbitdeckPerf;
      publishFrameStats(null);
    };
  }, []);

  useFrame(() => {
    const now = performance.now();
    if (lastFrameEndRef.current !== null) {
      windowRef.current.push(now - lastFrameEndRef.current);
    }
    lastFrameEndRef.current = now;

    if (now - lastRecomputeRef.current < RECOMPUTE_EVERY_MS) return;
    lastRecomputeRef.current = now;

    // W59: ONE sort yields all three quantiles. `frameTimeQuantile` keeps its
    // own copy-then-sort so it stays a pure function for its unit test; the
    // probe used to call it twice and sort a third time locally, which is the
    // same arithmetic done three times for one result.
    const { p50Ms: p50, p95Ms: p95, maxMs } = windowRef.current.computeStats(sortScratchRef.current);
    const heap =
      typeof performance !== 'undefined' &&
      (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
        ? (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize /
          (1024 * 1024)
        : null;

    const stats: FrameBudgetStats = {
      // W59: `fpsFromP50`, so a 0 ms p50 (a burst of same-millisecond rAF
      // callbacks) publishes 0 fps instead of Infinity — which rendered as
      // "Infinity fps" on the chip and serialised as `null` in
      // window.__orbitdeckPerf.
      fps: fpsFromP50(p50),
      p50Ms: p50,
      p95Ms: p95,
      maxMs,
      drawCalls: gl.info.render.calls,
      triangles: gl.info.render.triangles,
      heapUsedMb: heap,
      updatedAt: Date.now(),
    };

    window.__orbitdeckPerf = stats;
    publishFrameStats(stats);
  });

  return null;
};

/**
 * DOM chip rendered OUTSIDE the canvas (viewer overlay layer). Self-
 * subscribing (D-34): it re-renders itself at 2 Hz while the viewer parent
 * stays render-free.
 */
export const FrameBudgetChip: React.FC<{
  qualityLabel: string;
  tier: number;
}> = ({ qualityLabel, tier }) => {
  const stats = useSyncExternalStore(subscribeFrameStats, getFrameStatsSnapshot);
  if (!isPerfOverlayEnabled() || !stats) return null;

  const fpsColor =
    stats.fps >= 50 ? 'text-emerald-400' : stats.fps >= 30 ? 'text-amber-400' : 'text-rose-400';

  // C3D-04: the chip is the app's only frame-timing surface, so its numbers
  // must reach AT too. A polite live region whose label carries the SAME
  // values the visible text shows (units spelled out, because "16.6ms" is
  // not what a screen reader announces intelligibly). The heap clause is
  // omitted entirely when the browser exposes no performance.memory — a
  // "heap null megabytes" announcement would be worse than silence.
  const ariaLabel =
    `${stats.fps.toFixed(0)} frames per second, ` +
    `p50 ${stats.p50Ms.toFixed(1)} milliseconds, ` +
    `p95 ${stats.p95Ms.toFixed(1)} milliseconds, ` +
    `${stats.drawCalls} draw calls, ` +
    `${stats.triangles.toLocaleString('en-US')} triangles` +
    (stats.heapUsedMb !== null ? `, heap ${stats.heapUsedMb.toFixed(0)} megabytes` : '') +
    `, tier ${tier}`;

  return (
    <div
      data-testid="frame-budget-overlay"
      role="status"
      aria-live="polite"
      aria-label={ariaLabel}
      className="absolute bottom-12 left-2 z-20 pointer-events-none font-mono text-[10px] leading-tight bg-slate-950/85 text-slate-200 border border-slate-700 rounded-lg px-2 py-1.5 shadow-lg"
    >
      <div className="font-bold text-slate-400 mb-0.5">
        FRAME BUDGET · <span className="text-sky-400">{qualityLabel.toUpperCase()}</span> (tier {tier})
      </div>
      <div>
        <span className={fpsColor}>{stats.fps.toFixed(0)} fps</span>
        <span className="text-slate-500"> · p50 {stats.p50Ms.toFixed(1)}ms</span>
        <span className="text-slate-500"> · p95 {stats.p95Ms.toFixed(1)}ms</span>
        <span className="text-slate-500"> · max {stats.maxMs.toFixed(0)}ms</span>
      </div>
      <div className="text-slate-500">
        calls {stats.drawCalls} · tris {stats.triangles.toLocaleString()}
        {stats.heapUsedMb !== null && <> · heap {stats.heapUsedMb.toFixed(0)}MB</>}
      </div>
    </div>
  );
};
