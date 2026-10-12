/**
 * W59 — the frame-budget STATS STORE and pure quantile, extracted from
 * FrameBudgetOverlay.tsx.
 *
 * WHY this split exists: the overlay module exported five non-components — the pure
 * `frameTimeQuantile`, the `?perf=1` enablement predicate, and the three functions of a
 * tiny pub/sub store (`publishFrameStats` / `subscribeFrameStats` / `getFrameStatsSnapshot`).
 * oxlint's `react(only-export-components)` rule (Vite Fast Refresh) reported all five and
 * blocked clean hot-reload of the overlay.
 *
 * The store is deliberately NOT React state — it is a module-level singleton that lives
 * outside the React tree precisely so neither the viewer nor CanvasStage re-renders for
 * frame-budget updates (D-34). Keeping it in a component file was therefore always a
 * category error: it now has its own `.ts` home, and the two components in the overlay
 * file import it from here. Probe and chip still bind the SAME store object, so the
 * 2 Hz stream, the `orbitdeck:perf-reset` reset and `window.__orbitdeckPerf` behave exactly
 * as before. The code moved VERBATIM.
 */

/**
 * ENH-02: opt-in frame-budget probe + HUD chip — the objective measurement
 * the 3D layer never had (the same invisibility that let satellite.glb
 * silently regress 552 KB → 1.24 MB).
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

export const WINDOW_SIZE = 300; // ~5 s of frames at 60 fps
export const RECOMPUTE_EVERY_MS = 500;

/**
 * W59: the rolling frame-time WINDOW — a fixed-capacity ring buffer plus the
 * single sort every derived statistic needs.
 *
 * WHY THIS IS NOT AN ARRAY (the shape the probe used to hand-roll):
 *
 *  1. `frames.push(delta); if (frames.length > WINDOW_SIZE) frames.shift();`
 *     ran on EVERY frame, and `Array.shift()` is O(n) — it memmoves 299
 *     elements 60 times a second to discard one, forever. A ring buffer writes
 *     the new sample at `head % capacity` and advances `head`: O(1), and the
 *     storage is allocated once per probe instead of growing and shrinking.
 *
 *  2. The recompute sorted the SAME 300-element array THREE times — once
 *     locally for `maxMs`, then once inside `frameTimeQuantile` for p50, then
 *     again for p95. `frameTimeQuantile` deliberately copies before sorting
 *     (so it never mutates its input, which its own unit test pins), so those
 *     were 3 array allocations + 3 sorts ≈ 3×300·log₂(300) ≈ 7 400 comparisons
 *     every 500 ms, to derive three numbers that one sort yields. `computeStats`
 *     now sorts a scratch copy ONCE and indexes p50/p95/max out of it.
 *
 * The observable numbers are unchanged — `computeStats` returns exactly what
 * the three-call version returned, which `computeStats` tests assert against
 * the naive composition so the optimisation cannot silently alter the metric
 * the CI perf gate reads (`tests/e2e/perf.spec.ts`).
 */
export interface FrameWindow {
  /** Record one frame delta in ms. Non-finite deltas are DROPPED, not stored:
   *  `performance.now()` is monotonic, but a delta of 0 after a same-millisecond
   *  pair would divide into an infinite fps, and NaN would spread into every
   *  quantile. Dropping keeps the window a window. */
  push(deltaMs: number): void;
  /** Sample count currently held (≤ capacity). */
  size(): number;
  /** Drop every sample. */
  reset(): void;
  /** p50 / p95 / max over the window, from ONE sort of a caller-owned scratch
   *  array. Returns zeros for an empty window (never NaN). */
  computeStats(scratch: number[]): { p50Ms: number; p95Ms: number; maxMs: number };
}

export function createFrameWindow(capacity: number = WINDOW_SIZE): FrameWindow {
  // A non-positive (or NaN) capacity would make `head % capacity` NaN and
  // silently wedge the ring at index NaN. Clamp to 1 so the ring is always
  // writable and a bad argument degrades to a 1-sample window. `Number.isFinite`
  // is checked FIRST because `Math.max(1, NaN)` is NaN, not 1.
  const cap = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 1;
  const buf = new Float64Array(cap);
  let head = 0;
  let count = 0;

  return {
    push(deltaMs: number) {
      if (!Number.isFinite(deltaMs)) return;
      buf[head] = deltaMs;
      head = (head + 1) % cap;
      if (count < cap) count += 1;
    },
    size() {
      return count;
    },
    reset() {
      head = 0;
      count = 0;
    },
    computeStats(scratch: number[]) {
      if (count === 0) return { p50Ms: 0, p95Ms: 0, maxMs: 0 };
      // Reuse the caller's array: the probe allocates this once, and at 2 Hz
      // even a 300-element allocation is pure churn next to the sort itself.
      scratch.length = count;
      // Ring order is oldest→newest, but a full sort makes ordering irrelevant.
      const start = count === cap ? head : 0;
      for (let i = 0; i < count; i++) scratch[i] = buf[(start + i) % cap];
      scratch.sort((a, b) => a - b);
      // Nearest-rank, capped — the SAME indexing `frameTimeQuantile` uses, so
      // the two can never disagree about what "p95" means.
      const at = (q: number) =>
        scratch[Math.min(count - 1, Math.floor(q * count))];
      return { p50Ms: at(0.5), p95Ms: at(0.95), maxMs: scratch[count - 1] };
    },
  };
}

/**
 * W59: the fps derived from p50. Split out because `1000 / 0` is `Infinity` and
 * a published `fps: Infinity` renders as "Infinity fps" on the HUD chip and
 * serialises as `null` in `window.__orbitdeckPerf` — the probe's own comment
 * said "publishes 0 (and 0 fps) before the first window fills", and before
 * this existed that intent was only true for an EMPTY window, not for a
 * window whose samples were all 0 ms (which a burst of same-millisecond rAF
 * callbacks absolutely produces). 0 is the honest "no measurement yet".
 */
export function fpsFromP50(p50Ms: number): number {
  if (!Number.isFinite(p50Ms) || p50Ms <= 0) return 0;
  const fps = 1000 / p50Ms;
  return Number.isFinite(fps) ? fps : 0;
}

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