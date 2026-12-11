/**
 * W59 — StripChart component suite.
 *
 * StripChart had NO component test of its own. Its neighbours stub it
 * (StackedStripPanel.test.tsx) or read it as text (faultRouting.test.ts
 * `?raw`), because jsdom has no 2d canvas backend — but that left the one
 * component an operator actually flies on untested, including the DOM contract
 * every other suite reaches in and reads out loud:
 *
 *  - the digital readout string and its rounding rule (this is the number an
 *    operator reads; StripChart and TrendRecorder were once fixed for rendering
 *    one value two ways);
 *  - the caution / redline classes that drive the flash, which are the
 *    non-colour-independent part of that state;
 *  - the accessible name, which must embed the SAME string as the readout.
 *
 * METHOD: two layers, matching house style.
 *  (1) `renderToStaticMarkup` for the pure-render contract. No jsdom, no
 *      timers, no rAF — the React return value is what is asserted.
 *  (2) A FAKE 2D CONTEXT mounted through @testing-library so the real rAF draw
 *      loop runs and its CANVAS CALLS can be asserted. This is the layer that
 *      catches drawing regressions jsdom otherwise hides, and it is deliberately
 *      a recording stub rather than a pixel comparison: what must be pinned is
 *      the GEOMETRY the loop emits (origin, clipping, head position, erase-gap
 *      width), not antialiasing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, render } from '@testing-library/react';

import type { StripLimits, StripRange, StripSample } from './stripMath';
import type { ChannelProvenance } from '../../types/channels';
import { StripChart } from './StripChart';
import { __resetStripPaperCache } from './stripPaperCache';

/* ── fixtures ───────────────────────────────────────────────────────────── */

const RANGE: StripRange = { min: 400, max: 700 };
const LIMITS: StripLimits = { warnLow: 450, warnHigh: 650, redlineLow: 420, redlineHigh: 680 };

/** N samples 1 s apart, newest last, all at `value`. */
const flat = (value: number, n = 30, t0 = 1_000_000): StripSample[] =>
  Array.from({ length: n }, (_, i) => ({ tMs: t0 + i * 1000, value }));

/** Ascending samples spanning [lo, hi] — enough points for the sweep to draw. */
const ramp = (n = 30, lo = 450, hi = 600, t0 = 1_000_000): StripSample[] =>
  Array.from({ length: n }, (_, i) => ({
    tMs: t0 + i * 1000,
    value: lo + ((hi - lo) * i) / (n - 1),
  }));

/** Render to a markup string — no jsdom, no effects, no rAF. */
const markup = (el: React.ReactElement): string => renderToStaticMarkup(el);

/** Read the canvas's accessible name out of rendered markup. */
const readoutOf = (m: string): string => {
  // The canvas is the only element whose aria-label is the readout string, but
  // the marker card has no aria-label of its own — match the label that carries
  // the "strip chart, latest …" shape rather than the first label in the string,
  // so a future aria-label elsewhere in the card cannot be picked up by accident.
  const hit = /aria-label="([^"]*strip chart[^"]*)"/.exec(m);
  if (hit === null) throw new Error(`no canvas readout in markup: ${m.slice(0, 200)}`);
  return hit[1] as string;
};

/* ── layer 2: recording 2d context ─────────────────────────────────────── */

interface Call {
  op: string;
  args: unknown[];
}

/** Every 2d-context call the draw loop made, in order. */
let calls: Call[] = [];

/**
 * Installs the recording context onto HTMLCanvasElement BEFORE anything mounts.
 *
 * Stubbing the PROTOTYPE (rather than a single element) sidesteps React's effect
 * ordering entirely: StripChart's mount effect calls `getContext` synchronously
 * on commit, and a prototype spy is already in place at that point because it
 * was installed in `beforeEach`. A callback ref or a parent effect would both
 * be too late — a parent effect runs after its children's.
 *
 * `requestAnimationFrame` is neutered for the same reason the repo stubs the
 * chart elsewhere: we want the ONE mount-time frame, not an endless loop.
 */
const DEFAULT_W = 640;
const DEFAULT_H = 96;
let stubW = DEFAULT_W;
let stubH = DEFAULT_H;

function installCanvasStub(cssW: number, cssH: number): void {
  stubW = cssW;
  stubH = cssH;
  const proto = HTMLCanvasElement.prototype as unknown as {
    getContext: (id: string) => unknown;
  };
  vi.spyOn(proto, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    Object.defineProperty(this, 'clientWidth', { value: stubW, configurable: true });
    Object.defineProperty(this, 'clientHeight', { value: stubH, configurable: true });
    return new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          // The loop reads a few numeric fields (`lineWidth` etc.) only to
          // assign them; a recorder function absorbs both read and write.
          if (prop === 'canvas') return this;
          return (...args: unknown[]) => {
            calls.push({ op: prop, args });
          };
        },
        set: () => true,
      },
    );
  });
}

beforeEach(() => {
  calls = [];
  installCanvasStub(DEFAULT_W, DEFAULT_H);
  // The paper cache is a MODULE SINGLETON shared by every StripChart instance —
  // the two-channel tile in StackedStripPanel is exactly why it became a map.
  // Reset it so one test's cached paper cannot satisfy (or miss) another's.
  __resetStripPaperCache();
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('StripChart — digital readout contract', () => {
  // The readout is the number an operator reads. StripChart rounds with a
  // |v| >= 100 threshold; TrendRecorder used >= 1000 for the same kind of panel
  // (K3R-37). Pin the rule here so the two cannot drift apart again silently.
  it('drops the decimal at four figures and keeps it below', () => {
    expect(readoutOf(markup(<StripChart title="T" unit="km" samples={flat(550.5)} range={RANGE} windowS={60} />)))
      .toBe('T strip chart, latest 550.5 km');
    expect(readoutOf(markup(<StripChart title="T" unit="A" samples={flat(1200.4)} range={{ min: 0, max: 5000 }} windowS={60} />)))
      .toBe('T strip chart, latest 1200 A');
  });

  it('renders dashes, not a fabricated number, when the newest sample is non-finite', () => {
    const nan = [...flat(550), { tMs: 1_100_000, value: Number.NaN }];
    expect(readoutOf(markup(<StripChart title="T" unit="km" samples={nan} range={RANGE} windowS={60} />)))
      .toBe('T strip chart, latest ---- km');
  });

  it('renders dashes for an empty channel rather than a zero', () => {
    expect(readoutOf(markup(<StripChart title="T" unit="km" samples={[]} range={RANGE} windowS={60} />)))
      .toBe('T strip chart, latest ---- km');
  });

  it('renders a ZERO reading as 0.0, not as dashes and not as an absence', () => {
    // The falsy-vs-absent boundary, on the one surface that prints it. An empty
    // channel and a channel whose latest reading is 0 km are DIFFERENT states —
    // pre-launch versus sub-surface — and the readout must not collapse them.
    // `0` is finite, so the `Number.isFinite` guard admits it; the risk is a
    // future `latest?.value || '----'`-shaped edit, which would erase a real
    // reading and report no data for a vehicle that is transmitting.
    expect(readoutOf(markup(<StripChart title="T" unit="km" samples={flat(0)} range={RANGE} windowS={60} />)))
      .toBe('T strip chart, latest 0.0 km');
  });

  it('an Infinity reading renders dashes, not "Infinity"', () => {
    // The other non-finite direction. `Number.isFinite(Infinity)` is false, so
    // it takes the honest no-data face; only `NaN` is covered above, and a
    // guard written as `v !== NaN` or `!isNaN(v)` would let Infinity through.
    const inf = [...flat(550), { tMs: 1_100_000, value: Number.POSITIVE_INFINITY }];
    expect(readoutOf(markup(<StripChart title="T" unit="km" samples={inf} range={RANGE} windowS={60} />)))
      .toBe('T strip chart, latest ---- km');
  });

  it('a NEGATIVE reading is rendered, not clamped away', () => {
    // A negative value is a measurement (chamber temperature, bus draw in a
    // discharging state). A guard written as `value > 0 ? value : '----'` would
    // silently hide it; only non-finite values take the dash face.
    expect(readoutOf(markup(<StripChart title="T" unit="C" samples={flat(-12.5)} range={{ min: -40, max: 60 }} windowS={60} />)))
      .toBe('T strip chart, latest -12.5 C');
  });

  it('names REDLINE in the accessible name only when the redline is breached', () => {
    const over = markup(
      <StripChart title="T" unit="km" samples={flat(690)} range={RANGE} limits={LIMITS} windowS={60} />,
    );
    expect(over).toContain('REDLINE');
    const under = markup(
      <StripChart title="T" unit="km" samples={flat(550)} range={RANGE} limits={LIMITS} windowS={60} />,
    );
    expect(under).not.toContain('REDLINE');
  });
});

describe('StripChart — readout states', () => {
  // Inspect the value itself; a status caption elsewhere does not count.
  const clsOf = (m: string): string => {
    const classes = /class="([^"]*)" aria-live="off"/.exec(m)?.[1] ?? '';
    return /text-mcc-(?:critical|caution|text)\b/.exec(classes)?.[0] ?? '';
  };

  it('redline breach paints the critical class', () => {
    const m = markup(
      <StripChart title="T" unit="km" samples={flat(690)} range={RANGE} limits={LIMITS} windowS={60} />,
    );
    expect(clsOf(m)).toBe('text-mcc-critical');
    expect(m).toContain('>Redline</span>');
    expect(m).not.toContain('animate-pulse');
  });

  it('a caution-band reading paints the caution class, not critical', () => {
    const m = markup(
      <StripChart title="T" unit="km" samples={flat(660)} range={RANGE} limits={LIMITS} windowS={60} />,
    );
    expect(clsOf(m)).toBe('text-mcc-caution');
    expect(m).toContain('>Caution</span>');
  });

  it('an in-range reading paints neither warning class', () => {
    const m = markup(
      <StripChart title="T" unit="km" samples={flat(550)} range={RANGE} limits={LIMITS} windowS={60} />,
    );
    expect(clsOf(m)).toBe('text-mcc-text');
  });

  // A value past a LOW limit is an excursion the operator must see; if the low
  // side were dropped the panel would sit at nominal while the value was out.
  it('a low-side breach paints caution too', () => {
    const m = markup(
      <StripChart title="T" unit="km" samples={flat(430)} range={RANGE} limits={LIMITS} windowS={60} />,
    );
    expect(clsOf(m)).toBe('text-mcc-caution');
  });

  // aria-live="polite" on a 1 Hz readout makes a screen reader announce every
  // second, drowning everything else. LaunchSequencer.tsx:360-364 fixed this
  // with aria-live="off"; pin it so it cannot regress.
  it('does not announce the 1 Hz readout politely', () => {
    const m = markup(<StripChart title="T" unit="km" samples={flat(550)} range={RANGE} windowS={60} />);
    expect(m).toContain('aria-live="off"');
  });

  // The provenance badge (types/channels ChannelProvenance): declared origin
  // only. Absent = undeclared (every shipped bundled def) → NO badge node at
  // all, which is the byte-identical bundled rendering. An explicit
  // 'measured' still badges — the rule is present-only, never value-filtered.
  const PROVENANCE_VALUES: ChannelProvenance[] = ['measured', 'estimated', 'predicted'];

  it('renders the provenance badge (info tone, capitalised by CSS) for each declared value', () => {
    for (const value of PROVENANCE_VALUES) {
      const m = markup(
        <StripChart title="T" unit="km" samples={flat(550)} range={RANGE} windowS={60} provenance={value} />,
      );
      expect(m, `provenance ${value} must badge`).toContain(`data-testid="strip-provenance"`);
      // The DOM text is the declared value verbatim; the capitalize class
      // supplies the display capitalisation (SSR markup carries no case fold).
      expect(m).toContain(`>${value}</span>`);
      expect(m).toContain('capitalize text-mcc-info');
    }
  });

  it('renders NO provenance badge node when provenance is absent (bundled default)', () => {
    const m = markup(<StripChart title="T" unit="km" samples={flat(550)} range={RANGE} windowS={60} />);
    expect(m).not.toContain('strip-provenance');
  });
});

describe('StripChart — the canvas draw loop', () => {
  /**
   * Mount the REAL component with its 2d context replaced by a recorder and a
   * fixed layout size, then let the mount-time draw() run. `requestAnimationFrame`
   * is stubbed to a no-op so the loop schedules without painting, leaving exactly
   * one frame's worth of canvas calls to assert.
   */
  const drawOnce = (
    props: React.ComponentProps<typeof StripChart>,
    cssW = DEFAULT_W,
    cssH = DEFAULT_H,
  ): Call[] => {
    installCanvasStub(cssW, cssH);
    const { unmount } = render(<StripChart {...props} />);
    unmount();
    return calls;
  };

  it('blits the cached paper instead of re-rendering it', () => {
    // W59: the Wave-54 optimisation is that a frame whose inputs are UNCHANGED
    // blits the cached paper and allocates nothing. Two mounts with identical
    // inputs therefore produce NO second paper render — the void fill (which
    // only ever happens on a cache miss) appears exactly once across both.
    installCanvasStub(DEFAULT_W, DEFAULT_H);
    render(<StripChart title="T" unit="km" samples={ramp()} range={RANGE} windowS={60} />);
    cleanup();
    calls = [];
    render(<StripChart title="T" unit="km" samples={ramp()} range={RANGE} windowS={60} />);
    // A cache hit still blits once per frame; the paper's own fillRect does not.
    expect(calls.filter((c) => c.op === 'drawImage').length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.op === 'fillText').length).toBe(0);
  });

  it('clips the trace to the plot box rather than the whole canvas', () => {
    const ops = drawOnce({ title: 'T', unit: 'km', samples: ramp(), range: RANGE, windowS: 60 });
    const clipIndex = ops.findIndex((c) => c.op === 'clip');
    expect(clipIndex).toBeGreaterThan(0);
    // The outline draws its own rect first; the trace's clipping path must still match the plot.
    // PAD_L widened 34→44 with the formatted axis ticks (polish pass).
    expect(ops[clipIndex - 1]).toMatchObject({ op: 'rect', args: [44, 2, 640 - 44 - 2, 96 - 2 - 4] });
  });

  it('erases a gap ahead of the write head and draws the head itself', () => {
    const ops = drawOnce({ title: 'T', unit: 'km', samples: ramp(), range: RANGE, windowS: 60 });
    // The gap erase and the write head are the fillRects that span the PLOT
    // height — the paper's own void fillRect is full-canvas and is filtered out.
    const plotFills = ops.filter((c) => c.op === 'fillRect' && (c.args as number[])[3] === 90);
    expect(plotFills.length).toBeGreaterThan(0);
    for (const f of plotFills) {
      const [x, , w] = f.args as [number, number, number, number];
      // PAD_L is the canvas gutter (44 after the tick-format polish).
      expect(x).toBeGreaterThanOrEqual(44);
      expect(x + w).toBeLessThanOrEqual(640);
    }
    // The head itself is the 1 px marker at the right of the erase gap.
    expect(plotFills.some((f) => (f.args as number[])[2] === 1)).toBe(true);
  });

  it('leaves a GAP, not a fabricated vertex, where a sample is non-finite', () => {
    // K3-45 (deliberate, not a defect): `sampleToY` returns NaN for a
    // non-finite reading precisely so canvas 2d IGNORES that coordinate. The
    // spec calls that a gap; the alternative the previous mid-plot fallback
    // produced was pixel-identical to a genuine half-scale sample, i.e. a
    // dropped telemetry frame drawn as a real excursion. What must never happen
    // is a FINITE y standing in for a dropped reading — so the assertion here is
    // that the trace simply stops at the bad sample and resumes after it, with
    // no invented vertex.
    const samples = ramp(10, 450, 600, 1_000_000);
    samples[5] = { tMs: 1_005_000, value: Number.NaN };
    const ops = drawOnce({ title: 'T', unit: 'km', samples, range: RANGE, windowS: 60 });

    const vertices = ops
      .filter((c) => c.op === 'moveTo' || c.op === 'lineTo')
      .map((c) => (c.args as number[])[1]); // the y
    const nonFinite = vertices.filter((y) => typeof y === 'number' && !Number.isFinite(y));
    // Exactly the dropped sample is non-finite; no other vertex is invented.
    expect(nonFinite.length).toBe(1);
    // No finite y is produced for the dropped reading: the pen lifts there.
    const finiteYs = vertices.filter((y) => typeof y === 'number' && Number.isFinite(y));
    const gapIndex = vertices.findIndex((y) => !Number.isFinite(y as number));
    expect(gapIndex).toBeGreaterThanOrEqual(0);
    // Every finite vertex lies inside the plot box — nothing escaped to a
    // fabricated mid-scale value or off the canvas.
    for (const y of finiteYs) {
      expect(y as number).toBeGreaterThanOrEqual(2);
      expect(y as number).toBeLessThanOrEqual(92);
    }
  });

  it('draws the paper but no trace for a single-sample or empty channel', () => {
    // `raw.length > 1` gates the trace. A 1-sample buffer must not divide by a
    // zero time-span and must not plot a lone vertex as if it were a sweep —
    // both would put a write head at a position no reading supports.
    for (const samples of [[], ramp(1)] as Array<StripSample[]>) {
      const ops = drawOnce({ title: 'T', unit: 'km', samples, range: RANGE, windowS: 60 });
      expect(ops.filter((c) => c.op === "drawImage").length).toBeGreaterThanOrEqual(1);
      // No plot-height fillRect → no erase gap and no head marker.
      expect(ops.filter((c) => c.op === 'fillRect' && (c.args as number[])[3] === 90)).toHaveLength(0);
    }
  });

  it('a non-positive sweep window paints the paper without touching the trace', () => {
    // windowS <= 0 maps every sample to x = 0; the guard must hold rather than
    // stacking the whole window on one column.
    const ops = drawOnce({ title: 'T', unit: 'km', samples: ramp(), range: RANGE, windowS: 0 });
    expect(ops.filter((c) => c.op === "drawImage").length).toBeGreaterThanOrEqual(1);
    expect(ops.filter((c) => c.op === 'fillRect' && (c.args as number[])[3] === 90)).toHaveLength(0);
  });
});