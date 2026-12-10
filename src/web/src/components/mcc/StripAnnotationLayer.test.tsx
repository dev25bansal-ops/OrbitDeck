/**
 * NEW-PADL-1 / NEW-SAL-2 / NEW-SAL-4 (2026-10-01): the click-to-annotate mapping.
 *
 * There was no spec for this module at all (K3-64 said so in the header), which
 * is how `PAD_L` came to be subtracted twice and how the clicked Y came to be
 * ignored.
 *
 * A cold review of the first version of this file found that its stub derived
 * the box from the same attributes the assertions used, so the geometry terms
 * cancelled and every case sat on a clamp boundary — it proved arithmetic and
 * proved nothing about geometry. This version therefore:
 *   - stubs each box INDEPENDENTLY of the element's attributes, at a scale and
 *     offset the attributes do not have, so a mapping that mixes DOM-measured
 *     numerators with prop-derived denominators cannot pass;
 *   - asserts INTERIOR points (a quarter of the lane, not just the edges);
 *   - asserts the painted rect attributes themselves, which is what keeps the
 *     overlay aligned to the canvas now that the handler no longer reads them.
 *
 * jsdom gives every SVG element an all-zero bounding box, hence the stubs.
 * It also performs NO LAYOUT AT ALL: a class string is never resolved to a box,
 * so the two blocks appended below (NEW-SAL-3, NEW-SAL-5) can only pin
 * attributes, class lists and invariants — they cannot measure a pixel offset,
 * and the component is mounted nowhere in the app, so nothing here was seen in
 * a browser. Read them as contracts, not as verification.
 * Gate policy (house template: StackedStripPanel.test.tsx): ZERO jest-dom
 * matchers — plain DOM assertions and callback arguments only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
// NEW-SAL-5: the mount contract is about the CLASS LISTS the canvas component
// owns. Read as text (?raw) rather than mounting it: jsdom has no 2d backend and
// no layout, so a real StripChart mount would only walk the `getContext()`
// returned null branch while starting its rAF loop — and would still not be able
// to measure the offset the contract is about. Same reason the house spec for
// StackedStripPanel stubs this component (see its header).
import stripChartSrc from './StripChart.tsx?raw';
import { StripAnnotationLayer, type AnnotationStripSpec } from './StripAnnotationLayer';
import { annotationPointY } from './annotationPointY';

const PAD_L = 34; // mirrors the component's own constant — keep in lockstep
const PAD_R = 2;
const WIDTH = 434; // plot width = 434 - 34 - 2 = 398
const PLOT_W = WIDTH - PAD_L - PAD_R;
const PLOT_H = 200;

const strip = (
  id: string,
  rangeMax = 100,
  rangeMin = 0,
): AnnotationStripSpec => ({
  id,
  rangeMax,
  rangeMin,
  color: '#7dd3fc',
});

type Calls = Array<[string, number, number]>;

function renderInteractive(
  strips: AnnotationStripSpec[],
  calls: Calls,
  opts?: { plotTopPx?: number; windowMs?: number },
) {
  render(
    <StripAnnotationLayer
      strips={strips}
      annotations={[]}
      plotTopPx={opts?.plotTopPx ?? 0}
      plotHeightPx={PLOT_H}
      widthPx={WIDTH}
      windowMs={opts?.windowMs}
      onAdd={(stripId, tMs, value) => calls.push([stripId, tMs, value])}
    />,
  );
}

/**
 * Install a box that deliberately does NOT match the element's own attributes.
 * `scale` stands for page zoom / an ancestor transform, `origin` for a padding
 * or positioned-ancestor offset. A handler that measures the offset but divides
 * by a prop-derived width gets a different answer here than in the browser, so
 * these tests are what separates the two.
 */
function stubBox(
  id: string,
  box: { left: number; top: number; width: number; height: number },
): void {
  const el = screen.getByTestId(`annotation-hit-${id}`);
  el.getBoundingClientRect = () => ({
    ...box,
    right: box.left + box.width,
    bottom: box.top + box.height,
    x: box.left,
    y: box.top,
    toJSON: () => ({}),
  });
}

/** Click at (fx, fy) as FRACTIONS of the stubbed box, not of the attributes. */
function clickFraction(
  id: string,
  box: { left: number; top: number; width: number; height: number },
  fx: number,
  fy: number,
): void {
  fireEvent.click(screen.getByTestId(`annotation-hit-${id}`), {
    clientX: box.left + box.width * fx,
    clientY: box.top + box.height * fy,
  });
}

describe('StripAnnotationLayer — click-to-annotate mapping', () => {
  afterEach(() => cleanup());

  it('pins the far-right edge to t=0 and never subtracts the gutter twice (NEW-PADL-1)', () => {
    const calls: Calls = [];
    renderInteractive([strip('batt')], calls);
    const box = { left: 100 + PAD_L, top: 50, width: PLOT_W, height: PLOT_H };
    stubBox('batt', box);

    clickFraction('batt', box, 1, 0);

    expect(calls.length).toBe(1);
    // Measured against the pre-fix bytes: -10251. The 34 px gutter was removed
    // a second time, so clicking "now" filed an annotation 10.25 s in the past.
    expect(calls[0][1]).toBe(0);
  });

  it('maps an INTERIOR click to an interior time, not just the two edges', () => {
    const calls: Calls = [];
    renderInteractive([strip('batt')], calls);
    const box = { left: 7, top: 3, width: PLOT_W, height: PLOT_H };
    stubBox('batt', box);

    clickFraction('batt', box, 0.25, 0.5);

    expect(calls.length).toBe(1);
    expect(calls[0][1]).toBe(-90_000); // a quarter into a 120 s window
  });

  it('is scale- and offset-invariant: the denominator is the painted box (NEW-SAL-4)', () => {
    const calls: Calls = [];
    renderInteractive([strip('batt')], calls);
    // 2x zoom AND a different origin. The visual centre of the box is still the
    // centre of the lane, so the answer must not move.
    const box = { left: 400, top: -60, width: PLOT_W * 2, height: PLOT_H * 2 };
    stubBox('batt', box);

    clickFraction('batt', box, 0.5, 0.5);

    expect(calls.length).toBe(1);
    // Pre-SAL-4 this divided a 398 px offset by the 398 px prop width and
    // reported frac = 1, i.e. the right edge — the annotation landed 60 s late.
    expect(calls[0][1]).toBe(-60_000);
    expect(calls[0][2]).toBe(50);
  });

  it('takes the annotation value from the clicked Y, not from X (NEW-SAL-2)', () => {
    const calls: Calls = [];
    renderInteractive([strip('batt', 100, 0)], calls);
    const box = { left: 0, top: 0, width: PLOT_W, height: PLOT_H };
    stubBox('batt', box);

    // Fixed X, three different Ys — the value must track the pointer. Pre-fix,
    // X alone decided it, so all three calls returned the same number and the
    // annotation could only ever land on a diagonal.
    clickFraction('batt', box, 0.5, 0);
    expect(calls[0][2]).toBe(100);
    calls.length = 0;
    clickFraction('batt', box, 0.125, 0.5);
    expect(calls[0][2]).toBe(50);
    calls.length = 0;
    clickFraction('batt', box, 0.875, 1);
    expect(calls[0][2]).toBe(0);
    expect(calls.length).toBe(1); // one annotation per click, not several
  });

  it('honours a host window that is not 120 s (windowMs)', () => {
    const calls: Calls = [];
    renderInteractive([strip('batt')], calls, { windowMs: 60_000 });
    const box = { left: 0, top: 0, width: PLOT_W, height: PLOT_H };
    stubBox('batt', box);

    clickFraction('batt', box, 0.25, 0);
    expect(calls[0][1]).toBe(-45_000);
    calls.length = 0;
    clickFraction('batt', box, 1, 0);
    expect(calls[0][1]).toBe(0);
  });

  it('routes a click to the strip that owns the lane, at its own top edge (K3-12)', () => {
    const calls: Calls = [];
    // plotTopPx non-zero so a lane offset cannot be silently cancelled.
    renderInteractive([strip('batt', 100, 0), strip('rw', 5000, 0)], calls, {
      plotTopPx: 24,
    });
    const lower = { left: PAD_L, top: 24 + PLOT_H / 2, width: PLOT_W, height: PLOT_H / 2 };
    stubBox('batt', { left: PAD_L, top: 24, width: PLOT_W, height: PLOT_H / 2 });
    stubBox('rw', lower);

    clickFraction('rw', lower, 0, 0); // top-left of the LOWER lane

    expect(calls.length).toBe(1);
    expect(calls[0][0]).toBe('rw');
    expect(calls[0][1]).toBe(-120_000);
    // The lower lane is its own 100 px box, so its top edge is ITS rangeMax.
    expect(calls[0][2]).toBe(5000);
  });

  it('paints the hit rects where the canvas plots, and covers the plot exactly', () => {
    renderInteractive([strip('a'), strip('b')], [], { plotTopPx: 24 });
    const a = screen.getByTestId('annotation-hit-a');
    const b = screen.getByTestId('annotation-hit-b');
    expect(a.getAttribute('x')).toBe(String(PAD_L));
    expect(a.getAttribute('width')).toBe(String(PLOT_W));
    expect(a.getAttribute('y')).toBe('24');
    expect(b.getAttribute('y')).toBe(String(24 + PLOT_H / 2));
    const heights = [a, b].map((r) => Number(r.getAttribute('height')));
    expect(heights.reduce((s, h) => s + h, 0)).toBe(PLOT_H); // lanes tile, no gaps/overlap
  });

  it('does not invent an annotation from a box the browser has not painted', () => {
    const calls: Calls = [];
    renderInteractive([strip('batt')], calls);
    stubBox('batt', { left: 10, top: 10, width: 0, height: 0 });

    fireEvent.click(screen.getByTestId('annotation-hit-batt'), {
      clientX: 200,
      clientY: 100,
    });

    // A zero-area box cannot receive a real click, but an unlaid-out host could
    // still get here; dividing by 0 would have pinned the annotation to an edge.
    expect(calls.length).toBe(0);
  });

  it('is read-only when no onAdd is supplied', () => {
    render(
      <StripAnnotationLayer
        strips={[strip('batt')]}
        annotations={[]}
        plotHeightPx={PLOT_H}
        widthPx={WIDTH}
      />,
    );
    expect(screen.queryByTestId('annotation-hit-batt')).toBe(null);
    expect(screen.getByTestId('strip-annotation-layer')).toBeTruthy();
  });

  it('keeps annotationPointY aligned with the canvas mapping it annotates', () => {
    expect(annotationPointY(100, 100, 0, 200)).toBe(0); // max -> top
    expect(annotationPointY(0, 100, 0, 200)).toBe(200); // min -> bottom
    expect(annotationPointY(50, 100, 0, 200)).toBe(100); // interior
    expect(annotationPointY(Number.NaN, 100, 0, 200)).toBe(Number.NaN);
  });
});

/* ══ NEW-SAL-3 / NEW-SAL-5 (2026-10-02, lead V3) ═══════════════════════════
 * The two contracts the mapping block above cannot see, because it is all
 * arithmetic on stubbed boxes. Neither block measures anything — jsdom does no
 * layout — so each one asserts the SHAPE that makes the measured thing true,
 * and each names the input that turns it red.
 */
describe('StripAnnotationLayer — a11y invariant (NEW-SAL-3)', () => {
  afterEach(() => cleanup());

  it('never hides a focusable or role-bearing descendant behind the aria-hidden root', () => {
    const calls: Calls = [];
    renderInteractive([strip('batt'), strip('rw')], calls);
    const root = screen.getByTestId('strip-annotation-layer');
    // INVARIANT, written as an implication (axe's `aria-hidden-focus` rule) so it
    // cannot block the real fix:
    //   RED   — the trap half-fix: `role="button"` or `tabIndex` added to a hit
    //           rect while the root stays aria-hidden (proved red by mutating
    //           the rect and re-running this spec);
    //   GREEN — the layer stays decorative and the PARENT owns one real button
    //           per strip, the design the component header hands back;
    //   GREEN — in-layer keyboard work done properly: `tabIndex`/`role` added
    //           AND aria-hidden removed together (also proved by mutation).
    const hidden = root.getAttribute('aria-hidden') === 'true';
    const offenders = root.querySelectorAll('[role], [tabindex]').length;
    expect(hidden && offenders > 0).toBe(false);
  });

  it('records the shape the NEW-SAL-3 decision left in place', () => {
    // This one IS a snapshot of a decision, not an invariant: the root is hidden
    // from AT because StripChart's canvas already carries role="img" + a label,
    // and creation belongs to the parent. If the in-layer keyboard design is ever
    // chosen, this test is rewritten deliberately alongside the NEW-SAL-3 block
    // in the component header — it exists to fail loudly, not to let the
    // interaction model drift by accident.
    const calls: Calls = [];
    renderInteractive([strip('batt'), strip('rw')], calls);
    const root = screen.getByTestId('strip-annotation-layer');
    expect(root.getAttribute('aria-hidden')).toBe('true');
    const hits = screen.getAllByTestId(/^annotation-hit-/);
    expect(hits.length).toBe(2); // one capture surface per lane, not one per marker
    for (const hit of hits) {
      expect(hit.getAttribute('role')).toBe(null);
      expect(hit.getAttribute('tabindex')).toBe(null);
    }
    // The pointer path survives the decision unchanged and still writes through
    // onAdd; the exact (tMs, value) arguments are pinned by the mapping block.
    const box = { left: 0, top: 0, width: PLOT_W, height: PLOT_H };
    stubBox('batt', box);
    clickFraction('batt', box, 0.5, 0.5);
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toBe('batt');
  });
});

/** Tokens that make a box's PADDING box differ from its CONTENT box. */
const INSET_PREFIXES: string[] = ['px-', 'py-', 'p-', 'pt-', 'pb-', 'pl-', 'pr-', 'border'];
/** Tokens that turn an element into the overlay's containing block. */
const POSITIONING_TOKENS: string[] = ['relative', 'absolute', 'fixed', 'sticky'];

function classTokens(classes: string, prefixes: string[]): string[] {
  return classes
    .split(/\s+/)
    .filter((token) => prefixes.some((p) => token === p || token.startsWith(p)));
}

function classListOf(tagText: string): string {
  const found = /className="([^"]*)"/.exec(tagText)?.[1];
  if (found === undefined) {
    throw new Error('NEW-SAL-5 mount contract: no className on the matched StripChart tag');
  }
  return found;
}

function firstTag(source: string, pattern: RegExp, label: string): string {
  const found = pattern.exec(source)?.[0];
  if (found === undefined) {
    throw new Error(
      `NEW-SAL-5 mount contract: ${label} not found in StripChart.tsx — re-read the layout, do not skip this spec`,
    );
  }
  return found;
}

describe('StripAnnotationLayer — one coordinate box (NEW-SAL-5)', () => {
  afterEach(() => cleanup());

  it('derives its own drawing box from the same props as its geometry', () => {
    renderInteractive([strip('batt')], [], { plotTopPx: 24 });
    const root = screen.getByTestId('strip-annotation-layer');
    // RED on the pre-fix bytes: the element carried NO width/height at all, so
    // its viewport came from `inset-0` + `h-full w-full` — the containing
    // block's PADDING box — while every rect, circle, line and text inside it
    // was laid out in prop pixels. Two coordinate systems in one element.
    const boxWidth = Number(root.getAttribute('width'));
    expect(boxWidth).toBe(WIDTH);
    expect(Number(root.getAttribute('height'))).toBe(24 + PLOT_H);
    const classes = root.getAttribute('class') ?? '';
    expect(classes).not.toContain('inset-0');
    expect(classes).not.toContain('h-full');
    expect(classes).not.toContain('w-full');
    // One system now: the edge the geometry draws to IS the edge of the declared
    // box, so no ancestor box can over-extend or clip it independently.
    const hit = screen.getByTestId('annotation-hit-batt');
    expect(
      Number(hit.getAttribute('x')) + Number(hit.getAttribute('width')),
    ).toBe(boxWidth - PAD_R);
  });

  it('pins the mount contract against the canvas component that owns the layout', () => {
    const canvasTag = firstTag(stripChartSrc, /<canvas[\s\S]{0,400}?\/>/, 'the <canvas> element');
    const cardTag = firstTag(
      stripChartSrc,
      /<div ref=\{wrapRef\} className="[^"]*"/,
      'the strip card div',
    );
    const canvasClasses = classListOf(canvasTag);
    const cardClasses = classListOf(cardTag);
    const hostTag = firstTag(
      stripChartSrc,
      /<div ref=\{measureRef\} className="[^"]*"/,
      'the positioned canvas and overlay host',
    );
    const hostClasses = classListOf(hostTag);
    expect(classTokens(hostClasses, INSET_PREFIXES)).toEqual([]);
    expect(classTokens(hostClasses, POSITIONING_TOKENS)).toEqual(['relative']);

    // (1) The canvas has no padding and no border, so the box this layer draws
    //     in — the canvas CONTENT box — is the canvas's whole box. StripChart
    //     measures exactly that (`canvas.clientWidth`/`clientHeight`).
    expect(classTokens(canvasClasses, INSET_PREFIXES)).toEqual([]);
    // (2) The card that wraps the canvas DOES carry padding
    //     (inline and block padding around the instrument), and is
    //     NOT positioned, so it is not the overlay's containing block today.
    //     Both are deliberate trip wires: adding `relative` to that card — the
    //     one-word "mount" that looks free — turns the assertion after them red,
    //     because the overlay's origin would then sit on the card's PADDING box
    //     while its geometry stays on the canvas content box. Stripping the
    //     padding would go red too, and that is also correct: it would mean the
    //     contract in the component header needs re-reading, not quietly
    //     dropping. Green here means the contract still matches the text of the
    //     file that owns the layout. It does NOT mean the overlay is aligned —
    //     nothing mounts it, and jsdom cannot measure an offset.
    expect(classTokens(cardClasses, INSET_PREFIXES).length).toBeGreaterThan(0);
    expect(classTokens(cardClasses, POSITIONING_TOKENS)).toEqual([]);
    // (3) The canvas is already exposed to assistive tech (role="img" + a
    //     label), which is why the overlay root stays aria-hidden — see
    //     NEW-SAL-3 above.
    expect(canvasTag).toContain('role="img"');
    expect(canvasTag).toContain('aria-label={');
  });

  it('has a detector that actually trips on the host shape that breaks the overlay', () => {
    // Negative control for the block above: without this, an assertion that can
    // only ever see the current class list proves nothing. A padded, positioned
    // wrapper is the shape that displaces `absolute` origins from the canvas
    // content box, so the detector must report it.
    const paddedAndPositioned = 'bg-mcc-panel border border-mcc-line rounded-sm px-2 pt-1.5 pb-2 relative';
    expect(classTokens(paddedAndPositioned, POSITIONING_TOKENS)).toEqual(['relative']);
    expect(classTokens(paddedAndPositioned, INSET_PREFIXES)).toEqual([
      'border',
      'border-mcc-line',
      'px-2',
      'pt-1.5',
      'pb-2',
    ]);
    // And it must NOT report the shape the contract requires: a positioned
    // wrapper with zero padding and zero border.
    expect(classTokens('relative flex flex-col', INSET_PREFIXES)).toEqual([]);
    expect(classTokens('relative flex flex-col', POSITIONING_TOKENS)).toEqual(['relative']);
  });
});
