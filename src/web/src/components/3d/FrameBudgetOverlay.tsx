import React, { useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';

/**
 * ENH-02: dev-only frame-budget probe + HUD chip — the objective measurement
 * the 3D layer never had (the same invisibility that let satellite.glb
 * silently regress 552 KB → 1.24 MB).
 *
 * Split in two parts because of the R3F reconciler boundary:
 *   - `FrameBudgetProbe`  — inside <Canvas>, samples per-frame costs in
 *     useFrame and publishes them (window.__orbitdeckPerf for tests/CI +
 *     throttled onStats callback). Renders null (R3F children are three
 *     objects, not DOM).
 *   - `FrameBudgetChip`   — a DOM overlay OUTSIDE the canvas, sibling of the
 *     canvas in the viewer layout.
 *
 * Enablement: always in dev builds; in prod only with `?perf=1` (demo-day
 * diagnosis). When disabled the probe component short-circuits its useFrame
 * body and the chip renders nothing.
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

export function isPerfOverlayEnabled(): boolean {
  return import.meta.env.DEV || new URLSearchParams(window.location.search).has('perf');
}

/** Inside-Canvas sampler. Renders null; publishes stats via callback + window. */
export const FrameBudgetProbe: React.FC<{ onStats: (s: FrameBudgetStats) => void }> = ({ onStats }) => {
  const enabled = useRef(isPerfOverlayEnabled());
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
    };
  }, []);

  useFrame(() => {
    if (!enabled.current) return;
    const now = performance.now();
    if (lastFrameEndRef.current !== null) {
      framesRef.current.push(now - lastFrameEndRef.current);
      if (framesRef.current.length > WINDOW_SIZE) framesRef.current.shift();
    }
    lastFrameEndRef.current = now;

    if (now - lastRecomputeRef.current < RECOMPUTE_EVERY_MS) return;
    lastRecomputeRef.current = now;

    const arr = [...framesRef.current].sort((a, b) => a - b);
    const quantile = (q: number) =>
      arr.length ? arr[Math.min(arr.length - 1, Math.floor(q * arr.length))] : 0;
    const p50 = quantile(0.5);
    const heap =
      typeof performance !== 'undefined' &&
      (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
        ? (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize /
          (1024 * 1024)
        : null;

    const stats: FrameBudgetStats = {
      fps: p50 > 0 ? 1000 / p50 : 0,
      p50Ms: p50,
      p95Ms: quantile(0.95),
      maxMs: arr.length ? arr[arr.length - 1] : 0,
      drawCalls: gl.info.render.calls,
      triangles: gl.info.render.triangles,
      heapUsedMb: heap,
      updatedAt: Date.now(),
    };

    window.__orbitdeckPerf = stats;
    onStats(stats);
  });

  return null;
};

/** DOM chip rendered OUTSIDE the canvas (viewer overlay layer). */
export const FrameBudgetChip: React.FC<{
  stats: FrameBudgetStats | null;
  qualityLabel: string;
  tier: number;
}> = ({ stats, qualityLabel, tier }) => {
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
