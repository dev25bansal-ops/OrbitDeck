import React, { useRef, useSyncExternalStore } from 'react';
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

export interface FrameBudgetStats {
  fps: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  drawCalls: number;
  triangles: number;
  heapUsedMb: number | null;
  /** Date.now() of the last recomputed window. */
  updatedAt: number;
}

/** Global hook for the Playwright perf spec / console introspection. */
declare global {
  interface Window {
    __orbitdeckPerf?: FrameBudgetStats;
    __orbitdeckPerfQuality?: { tier: number; label: string; source: string };
  }
}

const WINDOW_SIZE = 300; // ~5 s of frames at 60 fps
const RECOMPUTE_EVERY_MS = 500;

/**
 * Frame-time quantile over a rolling window of rAF deltas (audit item 1.5:
 * exported so the probe and the unit tests exercise the SAME implementation —
 * the old qualityTiers.test.ts re-implemented this inline and compared it to
 * itself, which could never catch a bug in the overlay's own math).
 *
 * Nearest-rank-style, capped: sorts a copy of `samples` ascending (the input
 * array is never mutated), then returns the element at
 * `min(samples.length - 1, floor(q * samples.length))`. Empty input returns
 * 0 — the probe publishes 0 (and 0 fps) before the first window fills rather
 * than NaN. `q < 0` therefore reads the minimum and `q >= 1` the maximum;
 * this is NOT an extrapolated quantile.
 */
export function frameTimeQuantile(samples: readonly number[], q: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

/**
 * D-34: the perf overlay is behind an EXPLICIT opt-in (`?perf=1`) in ALL
 * builds. Dev sessions no longer pay a useFrame probe + 2 Hz stats stream
 * by default. (Also avoids touching `import.meta.env.DEV` here, so the
 * function stays testable under vitest/jsdom.)
 */
export function isPerfOverlayEnabled(): boolean {
  // D-34 opt-in is VALUE-based, not presence-based: `.has('perf')` also fired for
  // `?perf=0` / `?perf=false`, which read as an explicit opt-OUT but silently
  // mounted the probe. `=== '1'` matches the documented `?perf=1` contract and the
  // exact-value convention qualityTiers' readOverride already uses.
  return new URLSearchParams(window.location.search).get('perf') === '1';
}

/* ------------------------------------------------------------------ *
 * Tiny external store (D-34): probe writes at 2 Hz, chip subscribes.
 * Lives OUTSIDE the React tree so neither the viewer nor CanvasStage
 * ever re-renders because of frame-stats updates.
 * ------------------------------------------------------------------ */
let latestStats: FrameBudgetStats | null = null;
const statsListeners = new Set<() => void>();

/** Publish a fresh sample (or `null` to clear, e.g. on probe unmount). */
export function publishFrameStats(stats: FrameBudgetStats | null): void {
  latestStats = stats;
  statsListeners.forEach((notify) => notify());
}

/** Subscribe the chip (or a test) to the probe stream. */
export function subscribeFrameStats(listener: () => void): () => void {
  statsListeners.add(listener);
  return () => {
    statsListeners.delete(listener);
  };
}

/** Current snapshot for useSyncExternalStore (referentially stable). */
export function getFrameStatsSnapshot(): FrameBudgetStats | null {
  return latestStats;
}

/**
 * Inside-Canvas sampler. Renders null; publishes stats to the window global
 * + the store above. Only mounted when `isPerfOverlayEnabled()` is true
 * (D-34: explicit opt-in), so sessions that did not opt in — dev included —
 * never pay a useFrame subscription at all.
 */
export const FrameBudgetProbe: React.FC = () => {
  const { gl } = useThree();

  const framesRef = useRef<number[]>([]);
  const lastRecomputeRef = useRef(0);
  const lastFrameEndRef = useRef<number | null>(null);

  // ENH-02 perf gate: `orbitdeck:perf-reset` clears the rolling window so the
  // budget can be measured over post-warmup frames only (cold-start shader
  // compilation and first-present stalls would otherwise dominate p95 for
  // minutes). Probe unmount also clears the published stats so a stale
  // window can never satisfy a later assertion.
  React.useEffect(() => {
    const reset = () => {
      framesRef.current = [];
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
      framesRef.current.push(now - lastFrameEndRef.current);
      if (framesRef.current.length > WINDOW_SIZE) framesRef.current.shift();
    }
    lastFrameEndRef.current = now;

    if (now - lastRecomputeRef.current < RECOMPUTE_EVERY_MS) return;
    lastRecomputeRef.current = now;

    const arr = [...framesRef.current].sort((a, b) => a - b);
    // Same exported implementation the unit tests pin (audit item 1.5).
    const p50 = frameTimeQuantile(framesRef.current, 0.5);
    const heap =
      typeof performance !== 'undefined' &&
      (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
        ? (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize /
          (1024 * 1024)
        : null;

    const stats: FrameBudgetStats = {
      fps: p50 > 0 ? 1000 / p50 : 0,
      p50Ms: p50,
      p95Ms: frameTimeQuantile(framesRef.current, 0.95),
      maxMs: arr.length ? arr[arr.length - 1] : 0,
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

  return (
    <div
      data-testid="frame-budget-overlay"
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
