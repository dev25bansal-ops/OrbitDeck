/**
 * ReactionWheelChart — the header cadence caption.
 *
 * RATE-CAPTION (audit): the header claimed "10 Hz Telemetry Streaming", but the strip is fed
 * by an accumulator that samples once per MISSION second into a 30-point window
 * (TelemetryDashboard.tsx:167-205, cap 30). The stale literal overstated the streaming rate by
 * 10x, so the header described data the chart never receives. The caption must state the real
 * cadence.
 *
 * Red-on-revert: restoring the "10 Hz Telemetry Streaming" literal makes the /10\s*Hz/ guard
 * below fail.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ChartPoint } from './ReactionWheelChart';
import { ReactionWheelChart, toChartData } from './ReactionWheelChart';

afterEach(cleanup);

const pt = (i: number): ChartPoint => ({
  time: `T+000:00:0${i}`,
  rw1_amps: 0.4,
  rw2_amps: 0.5,
  rw3_amps: 0.4,
});

describe('RATE-CAPTION — the header states the real sampling cadence, not 10 Hz', () => {
  it('does not claim 10 Hz telemetry when history is sampled at 1 Hz', () => {
    const { container } = render(<ReactionWheelChart history={[pt(0), pt(1)]} />);
    const header = container.textContent ?? '';
    // RED on the pre-fix "10 Hz Telemetry Streaming" literal.
    expect(header).not.toMatch(/10\s*Hz/);
    // It states the real rate and window instead.
    expect(header).toMatch(/1\s*Hz/);
    expect(header).toMatch(/30/);
  });
});

/**
 * ABSENT-SAMPLE (audit) — the chart must render an absent reading as a GAP, not a zero.
 *
 * The dashboard accumulator now carries an absent wheel current as a non-finite marker (NaN).
 * Recharts draws a NaN unpredictably, so the chart translates non-finite samples to `null`
 * (`toChartData`) and sets `connectNulls={false}` on every <Line>: the line breaks across a
 * dropped frame instead of plotting a flat, real-looking 0 A line. A genuine 0 must NOT gap.
 *
 * Pinned on the pure transform that FEEDS the chart — absent→null, zero→0. Recharts breaks a
 * line at a `null` sample by DEFAULT (connectNulls defaults to false; the <Line>s also set it
 * explicitly), so nulling the absent sample is exactly what turns a dropped frame into a visible
 * gap rather than a plotted zero. The rendered <path> itself is unavailable under jsdom's
 * zero-width ResponsiveContainer, so the transform is the pin.
 */
describe('ABSENT-SAMPLE — an absent reading becomes a gap, a real zero does not', () => {
  const rw2Of = (h: ChartPoint[]): (number | null)[] => toChartData(h).map((d) => d.rw2_amps);

  it('maps a non-finite RW-2 sample to null (a break), not 0', () => {
    const out = rw2Of([pt(0), { ...pt(1), rw2_amps: Number.NaN }, pt(2), { ...pt(3), rw2_amps: Number.POSITIVE_INFINITY }]);
    // RED on a transform that passes NaN through (recharts may plot it at 0) or coalesces it.
    expect(out[1]).toBeNull();
    expect(out[3]).toBeNull();
    // The finite neighbours are untouched.
    expect(out[0]).toBe(0.5);
    expect(out[2]).toBe(0.5);
  });

  it('keeps a real zero reading as 0 so it plots on the baseline, not as a gap', () => {
    const out = rw2Of([pt(0), { ...pt(1), rw2_amps: 0 }, pt(2)]);
    // RED on a fix that treated 0 as absence (`|| null` / `x ? x : null`).
    expect(out[1]).toBe(0);
    expect(out[1]).not.toBeNull();
  });
});

/**
 * SR-ONLY TABLE (WCAG gap #8) — the visually-hidden class lives on a wrapper div, not the table.
 *
 * Tailwind's `sr-only` clips with position/width/height/overflow but leaves `display`
 * untouched, so an sr-only class on the table element itself keeps `display: table` and
 * sizes to its contents (and the app's `.sr-only { display: block }` override would have broken the
 * table layout outright, losing cell/header association). The wrapper carries the clip;
 * the table keeps `display: table` semantics so caption/th-scope association survives.
 *
 * RED on revert: putting `sr-only` back on the <table> fails the class pin; dropping the
 * wrapper fails the wrapper pin; breaking caption/scopes fails the structure pin.
 */
describe('SR-ONLY TABLE — sr-only sits on a wrapper div, the table keeps table semantics', () => {
  it('does not carry sr-only on the table element', () => {
    const { container } = render(<ReactionWheelChart history={[pt(0), pt(1)]} />);
    const table = container.querySelector('table');
    expect(table).not.toBeNull();
    // RED on the pre-fix sr-only-on-table markup.
    expect(table?.classList.contains('sr-only')).toBe(false);
    expect(table?.getAttribute('aria-label')).toBe('Reaction wheel motor current data (amps)');
  });

  it('carries sr-only on a wrapper div around the table', () => {
    const { container } = render(<ReactionWheelChart history={[pt(0), pt(1)]} />);
    const table = container.querySelector('table');
    const wrapper = table?.parentElement;
    // RED if the sr-only wrapper is removed or the class moves back onto the table.
    expect(wrapper?.tagName).toBe('DIV');
    expect(wrapper?.classList.contains('sr-only')).toBe(true);
  });

  it('keeps the caption and th scope structure unchanged', () => {
    const { container } = render(<ReactionWheelChart history={[pt(0), pt(1)]} />);
    const table = container.querySelector('table');
    expect(table?.querySelector('caption')?.textContent).toContain(
      'Reaction wheel motor current in amps, by telemetry sample. Rows are most recent last.',
    );
    const colScopes = table?.querySelectorAll('thead th[scope="col"]');
    expect(colScopes?.length).toBe(4);
    const rowScopes = table?.querySelectorAll('tbody th[scope="row"]');
    expect(rowScopes?.length).toBe(2);
  });
});
