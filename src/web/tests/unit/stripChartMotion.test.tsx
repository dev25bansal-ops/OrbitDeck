/**
 * D-36 (frame-loop half) — a measurement that can actually SEE THE PEN MOVE.
 *
 * Why this file exists (defect register, D-36 / D-48 / Wave 39 residual):
 *   "`StripChart` repaints the full canvas at rAF rate (~60 Hz) for 1 Hz
 *    data… its intersection callback keeps the *last* entry's
 *    `isIntersecting`, not 'any'."  The observer half shipped; the frame-loop
 *    half was HELD because the browser measurement could not tell a frozen
 *    frame loop apart from a static data source — "the four console strips
 *    hold identical full-canvas pixel hashes for 18 s … on the unmodified
 *    code too … pending a test that can actually see the pen move."
 *
 * In jsdom WE own the data, so we can drive a history that genuinely advances
 * and watch the drawn geometry move, and separately prove the detector does
 * NOT cry wolf when the pen is pinned. Per the house rule
 * (memory: "regression claims need a sensitive measurement") a gate must be
 * shown to fire on a known-bad input, so Case A is deliberately re-runnable
 * against a FROZEN input (see STRIPCHART_FREEZE below): it must FAIL there.
 *
 * What this measurement licenses (jsdom):
 *   ✓ the rendered StripChart's write-head/trace geometry moves when the
 *     sample history advances, and holds still when it is pinned — i.e. the
 *     rAF draw path is data-sensitive, not blind.
 *   ✓ D-36's *observer* half: intersection is reduced across entries to ANY,
 *     not "last wins" (the loop starts on a batch whose last entry is off-
 *     screen but an earlier one is on-screen).
 *   ✓ the repaint gate: one paint for an unchanged 1 Hz slice, then no
 *     further paints until the data advances (Case B) — the old
 *     "~60 Hz repaint of 1 Hz data" behaviour is gone by design, and the
 *     loop still fires one rAF callback per pumped frame. Case A proves
 *     the other half: N data changes → N paints.
 * What it does NOT license:
 *   ✗ whether the ~60 Hz full-canvas repaint is *costly* in production. That
 *     is a frame-time measurement only a real browser can give; jsdom records
 *     draw CALLS, not wall-clock paint cost. Do not read cost from here.
 *   ✗ the live data path end-to-end (twin ticker → snapshots → props); that
 *     is the separate browser re-verification named in the Wave 39 residual.
 *
 * SENSITIVITY MODE (for the reviewer's known-bad run, NOT a normal pass):
 *   set env  STRIPCHART_FREEZE=1  and Case A stops advancing its input — it is
 *   handed the SAME frozen array every frame (a copy of the input path; the
 *   component source is untouched) while still asserting the pen moved. The
 *   correct outcome is Case A FAILING while Case B and the sensitivity control
 *   still pass. If Case A passes under that flag, this measurement is blind.
 *
 * Gate discipline: this file never edits StripChart.tsx; it mounts the REAL
 * component with a recording canvas fake and a hand-pumped rAF queue.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { StripChart } from '../../src/components/mcc/StripChart';
import type { StripRange, StripSample } from '../../src/components/mcc/stripMath';

/* ── sensitivity flag: read once at module load so a whole run is consistent ── */
const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
const FREEZE_MOTION_INPUT = proc?.env?.STRIPCHART_FREEZE === '1';

/* ── geometry constants mirroring StripChart.tsx so the assertions are honest ──
 * PAD_L=34 (StripChart.tsx:78); plotW = cssW - PAD_L - 2 (line 126). We pick a
 * css size well above the 8px draw guard (line 114). */
const CSS_W = 200;
const CSS_H = 80;
const RANGE: StripRange = { min: 0, max: 30 };
const WINDOW_S = 60; // 60_000 ms lap → a 12-frame ramp never wraps
const T0 = 1_700_000_000_000;
const STEP_MS = 1000; // 1 Hz, exactly the "1 Hz data" of the defect
const FRAMES = 12;

/** k chronological samples [index 0..k-1]; value climbs every sample so BOTH
 *  the newest x (time) and the newest y (value) move frame to frame. */
function advancingHistory(k: number): StripSample[] {
  return Array.from({ length: k }, (_, i) => ({ tMs: T0 + i * STEP_MS, value: 8 + i }));
}

/** A fixed history — the same reference and values handed in on every frame.
 *  This is the "known-static" source for Case B and the frozen condition for
 *  the sensitivity run of Case A. Built once so the array identity never moves. */
const STATIC_SAMPLES: StripSample[] = advancingHistory(8);

const chartProps = (samples: StripSample[]) => ({
  title: 'RW-2 MOTOR CURRENT',
  unit: 'A',
  samples,
  range: RANGE,
  windowS: WINDOW_S,
});

/* ── recording 2D context ───────────────────────────────────────────────────
 * StripChart paints the trace between ctx.clip() (line 207) and the matching
 * ctx.restore() (line 227): moveTo(219) / lineTo(222), then stroke(226). The
 * grid, limit bands and nominal line all moveTo/lineTo OUTSIDE that window, so
 * capturing only between clip and restore isolates the pen. fillRect calls the
 * paper(131)/bands(137)/erase-gap(233)/write-head(236); we count them to show
 * the full-canvas repaint still happens every frame. */
interface PenPoint {
  x: number;
  y: number;
}

class PenRecorder {
  /** One entry per completed trace (per painted frame). */
  readonly frames: PenPoint[][] = [];
  /** Every fillRect since reset — evidence the paper is repainted each frame. */
  fillRectCount = 0;
  /** Stroke count (paper + bands + grid + nominal + trace) — a cheap repaint tally. */
  strokeCount = 0;

  private capturing: PenPoint[] | null = null;

  // properties the component assigns (never read here); declared so the object
  // is a coherent stand-in.
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  globalAlpha = 1;
  lineJoin = '';
  font = '';
  textAlign = '';
  textBaseline = '';

  clip(): void {
    this.capturing = [];
  }
  restore(): void {
    if (this.capturing) {
      this.frames.push(this.capturing);
      this.capturing = null;
    }
  }
  moveTo(x: number, y: number): void {
    this.capturing?.push({ x, y });
  }
  lineTo(x: number, y: number): void {
    this.capturing?.push({ x, y });
  }
  stroke(): void {
    this.strokeCount += 1;
  }
  fillRect(): void {
    this.fillRectCount += 1;
  }
  // no-ops the component still calls; must exist so draw() runs to completion.
  setTransform(): void {}
  beginPath(): void {}
  save(): void {}
  rect(): void {}
  setLineDash(): void {}
  fillText(): void {}
}

/* ── hand-pumped requestAnimationFrame queue ──────────────────────────────────
 * No real rAF loop ever runs: callbacks sit in a map until pump() drains them.
 * The loop reschedules itself inside each callback, so pump() runs exactly one
 * frame and re-arms. pump() returns how many callbacks fired — that is our
 * "is the loop alive?" probe (1 = running, 0 = stopped by cancelAnimationFrame). */
let rafPending: Map<number, FrameRequestCallback>;
let rafSeq = 0;
function pump(): number {
  const due = [...rafPending.entries()];
  rafPending.clear();
  for (const [, cb] of due) cb(0);
  return due.length;
}

let recorder: PenRecorder;
let originalGetContext: HTMLCanvasElement['getContext'];

beforeEach(() => {
  recorder = new PenRecorder();
  rafPending = new Map();
  rafSeq = 0;
  // The component's getContext('2d') gets our recorder; anything else → null.
  originalGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function patched(
    this: HTMLCanvasElement,
    kind?: string,
  ): CanvasRenderingContext2D | null {
    return kind === '2d' ? (recorder as unknown as CanvasRenderingContext2D) : null;
  } as unknown as HTMLCanvasElement['getContext'];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback): number => {
    rafSeq += 1;
    rafPending.set(rafSeq, cb);
    return rafSeq;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
    rafPending.delete(id);
  });
});

afterEach(() => {
  cleanup(); // unmount → effect cleanup stopLoop() runs against the still-stubbed rAF
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  vi.unstubAllGlobals();
});

/** jsdom reports clientWidth/Height = 0, which trips StripChart's <8px draw
 *  guard. Shadow the accessors on the instance so draw() actually paints. */
function primeCanvas(container: HTMLElement): void {
  const canvas = container.querySelector('canvas');
  if (canvas === null) throw new Error('StripChart rendered no <canvas>');
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, get: () => CSS_W });
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, get: () => CSS_H });
}

/* ── geometry helpers (the actual "did the pen move?" verdict) ─────────────── */
const newestPen = (frame: PenPoint[]): PenPoint => frame[frame.length - 1] as PenPoint;

function framesIdentical(a: PenPoint[], b: PenPoint[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => p.x === b[i]!.x && p.y === b[i]!.y);
}

/** True only when the write-head's newest x STRICTLY increases every frame —
 *  the monotonic pen travel the browser pixel hashes could never confirm. */
function penTravelsForward(frames: PenPoint[][]): boolean {
  if (frames.length < 2) return false;
  if (!frames.every((f) => f.length > 1)) return false; // pen actually painted
  for (let i = 1; i < frames.length; i++) {
    if (!(newestPen(frames[i]!).x > newestPen(frames[i - 1]!).x)) return false;
  }
  return true;
}

/* ── the measurements ─────────────────────────────────────────────────────── */

describe('D-36 — StripChart pen motion (recording canvas + hand-pumped rAF)', () => {
  it('Case A: an ADVANCING history moves the pen (newest x climbs, geometry differs)', () => {
    const { rerender, container } = render(<StripChart {...chartProps(advancingHistory(1))} />);
    primeCanvas(container); // the mount paint ran at 0px → early-returned, no frame
    for (let k = 2; k <= FRAMES; k++) {
      // STRIPCHART_FREEZE=1 swaps the advancing input for the frozen slice
      // (same array ref every frame) — a copy of the INPUT path, not the source.
      const samples = FREEZE_MOTION_INPUT ? STATIC_SAMPLES : advancingHistory(k);
      rerender(<StripChart {...chartProps(samples)} />);
      expect(pump(), `pump ${k}: the rAF loop should still be running`).toBe(1);
    }

    // Sensitivity headline: if the frozen run above still "moved", it is blind.
    expect(
      penTravelsForward(recorder.frames),
      'write-head x must advance every frame while the history advances',
    ).toBe(true);

    // The pen moved in BOTH axes as each sample arrived, and the whole trace
    // (not just the head) is different frame-to-frame — a static/frozen source
    // could never satisfy these. Under STRIPCHART_FREEZE the frames collapse to
    // identical, so this also fails (the test is already red at the travel check
    // above; this keeps the geometry claim honest in the normal pass).
    for (let i = 1; i < recorder.frames.length; i++) {
      const prev = recorder.frames[i - 1]!;
      const cur = recorder.frames[i]!;
      expect(framesIdentical(cur, prev), `frame ${i} must differ from ${i - 1}`).toBe(false);
      expect(newestPen(cur).y, `head y must climb with the value (frame ${i})`).not.toBe(
        newestPen(prev).y,
      );
    }
  });

  it('Case B: a STATIC history paints once for the first slice, then never again', () => {
    const { rerender, container } = render(<StripChart {...chartProps(advancingHistory(1))} />);
    primeCanvas(container);
    // The mount paint ran while the canvas reported 0px and early-returned,
    // so the first primed frame must establish the initial trace exactly once.
    for (let i = 0; i < 6; i++) {
      rerender(<StripChart {...chartProps(STATIC_SAMPLES)} />);
      expect(pump()).toBe(1); // the loop keeps firing at frame rate…
    }
    // …but the repaint gate sends only one paint for an unchanged slice:
    // the first frame records the established trace and the remaining five
    // pumps are draw no-ops. One paint per unchanged slice is the contract.
    expect(
      recorder.frames.length,
      'an unchanged 1 Hz slice must paint exactly once',
    ).toBe(1);
    expect(recorder.frames[0]!.length).toBeGreaterThan(1); // the pen painted…
    expect(penTravelsForward(recorder.frames)).toBe(false); // …and did not move
    // The forced mount paint did not issue any fillRect through the guarded
    // canvas, and the single loop paint is the newest frame.
    expect(recorder.fillRectCount).toBeGreaterThan(0);
  });

  it('Case C (control): a frozen slice paints once and reports zero motion', () => {
    // Positive, always-green counterpart to Case A: hand the component the
    // identical array reference every frame and confirm exactly one paint
    // lands and the detector does NOT fire — the single paint holds still.
    const { rerender, container } = render(<StripChart {...chartProps(advancingHistory(1))} />);
    primeCanvas(container);
    for (let i = 0; i < 6; i++) {
      rerender(<StripChart {...chartProps(STATIC_SAMPLES)} />);
      pump();
    }
    expect(
      recorder.frames.length,
      'an unchanged 1 Hz slice must paint exactly once',
    ).toBe(1);
    expect(recorder.frames[0]!.length).toBeGreaterThan(1); // pen painted…
    expect(penTravelsForward(recorder.frames)).toBe(false); // …but did not travel
  });
});

describe('D-36 (observer half) — intersection reduced to ANY, not "last wins"', () => {
  it('restarts the loop when an earlier entry is on-screen even if the last is off', () => {
    let captured: IntersectionObserverCallback | null = null;
    class FakeIO {
      constructor(cb: IntersectionObserverCallback) {
        captured = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeIO);

    render(<StripChart {...chartProps(advancingHistory(3))} />);
    // Loop starts at mount (D-48), so a pump fires one frame.
    expect(pump()).toBe(1);

    const fire = (flags: boolean[]): void => {
      const cb = captured;
      if (cb === null) throw new Error('IntersectionObserver callback never captured');
      const entries = flags.map((isIntersecting) => ({
        isIntersecting,
      })) as unknown as IntersectionObserverEntry[];
      cb(entries, undefined as unknown as IntersectionObserver);
    };

    // All entries off-screen → the loop must stop (both the buggy and fixed
    // logic agree here), leaving nothing for pump() to fire.
    fire([false, false]);
    expect(pump()).toBe(0);

    // THE discriminator: first on-screen, LAST off-screen. "Any" → startLoop →
    // pump fires 1. The shipped-away "last entry wins" bug → stopLoop → pump
    // fires 0. This is the exact behaviour D-36 flagged.
    fire([true, false]);
    expect(pump(), 'ANY-intersecting must (re)start the loop despite the last entry being false').toBe(
      1,
    );

    // And a fully off-screen batch still stops it (off-screen cost = 0 frames).
    fire([false, false]);
    expect(pump()).toBe(0);
  });
});

describe('Wave 54 — strip paper cache + annotation layer (MCC audit)', () => {
  it('paper cache keys change exactly when size or range changes', async () => {
    const { stripPaperCacheKey } = await import('../../src/components/mcc/stripPaperCache');
    const base = { cssW: 120, cssH: 40, rangeMax: 10, rangeMin: 0, nominal: 5, hasLimits: true };
    expect(stripPaperCacheKey(base)).toBe(stripPaperCacheKey({ ...base }));
    expect(stripPaperCacheKey(base)).not.toBe(stripPaperCacheKey({ ...base, cssW: 121 }));
    expect(stripPaperCacheKey(base)).not.toBe(stripPaperCacheKey({ ...base, rangeMax: 11 }));
    expect(stripPaperCacheKey(base)).not.toBe(stripPaperCacheKey({ ...base, hasLimits: false }));
  });

  it('annotation point mapping clamps-free, monotone down as values rise', async () => {
    const { annotationPointY } = await import('../../src/components/mcc/annotationPointY');
    const top = annotationPointY(100, 100, 0, 100);
    const mid = annotationPointY(50, 100, 0, 100);
    const bottom = annotationPointY(0, 100, 0, 100);
    expect(top).toBeLessThan(mid);
    expect(mid).toBeLessThan(bottom);
    expect(Number.isFinite(top)).toBe(true);
  });
});
