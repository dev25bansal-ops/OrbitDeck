/**
 * K3R-37 / K3R-38 (audit 2026-09-30): TrendRecorder WINDOW PANEL render suite.
 *
 * House style (PassLutTable.test.tsx): REAL render through
 * @testing-library/react in jsdom, plain DOM assertions only, no jest-dom
 * matchers.
 *
 * Only the DATA HOOK is mocked (useTrendRecorder) so a fabricated 1 Hz series
 * can be pinned; the component under test is the real one, so the landmarks
 * this suite addresses are the real landmarks: the panel root is a labelled
 * section (aria-label="Trend recorder"), NOT a bare div, the stats grid is a
 * labelled group, and the chart is a canvas with role="img" whose accessible
 * name embeds the same readout string the operator reads on screen.
 *
 * RED PROOFS (both asserted against the backed-up pre-fix bytes):
 *  - K3R-37: primary = flt-alt at 550.5 km. Pre-fix the header readout used a
 *    |v| >= 100 threshold ("551") while fmt() used >= 1000 ("550.5"), so one
 *    number rendered two ways on one panel and the canvas aria-label carried
 *    the wrong one.
 *  - K3R-38: windowS = 60 s produced the aria-label "last 1 minutes".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { StripSample } from './stripMath';

// W59: the real hook returns IDENTITY-STABLE `getSeries`/`stats` (they are
// instance arrows on the recorder singleton) and re-renders this panel at 1 Hz
// because `version` changes. `h` mirrors that exactly — stable-identity
// accessors plus a mutable counter — so a memo keyed WITHOUT `version` is
// observable here rather than masked by a fresh closure on every tick.
const h = vi.hoisted(() => {
  const series = new Map<string, { tMs: number; value: number }[]>();
  const stats = new Map<string, { min: number; max: number; avg: number; n: number }>();
  return {
    series,
    stats,
    version: 1,
    getSeries: (id: string) => series.get(id) ?? [],
    statsFor: (id: string) => stats.get(id) ?? { min: 0, max: 0, avg: 0, n: 0 },
  };
});

vi.mock('../../hooks/useTrendRecorder', () => ({
  useTrendRecorder: () => ({
    getSeries: h.getSeries,
    stats: h.statsFor,
    isRecording: true,
    version: h.version,
  }),
}));

import { TrendRecorder } from './TrendRecorder';

/** flt-alt = ALTITUDE, unit km, range 400..700 (data/channelCatalog). */
const ALT = 'flt-alt';

/** N constant samples, newest last — the shape a 1 Hz recorder ring yields. */
const flat = (value: number, n = 10): StripSample[] =>
  Array.from({ length: n }, (_, i) => ({ tMs: 1_000_000 + i * 1000, value }));

/** Readout span = last child of the chart header that also holds the canvas. */
const readoutText = (): string => {
  const canvas = screen.getByRole('img');
  const panel = canvas.parentElement as HTMLElement;
  const header = panel.firstElementChild as HTMLElement;
  return (header.lastElementChild as HTMLElement).textContent ?? '';
};

/** The MIN/MAX/AVG/N grid, addressed by its visible label. */
const statCell = (label: string): HTMLElement =>
  screen.getByText(label).parentElement as HTMLElement;

beforeEach(() => {
  h.series.clear();
  h.stats.clear();
  h.series.set(ALT, flat(550.5));
  h.stats.set(ALT, { min: 550.5, max: 550.5, avg: 550.5, n: 10 });
  h.version = 1;
});

afterEach(() => cleanup());

describe('TrendRecorder panel — one rounding rule per panel (K3R-37)', () => {
  it('renders the header readout and the AVG cell identically (550.5 km)', () => {
    render(<TrendRecorder channelId={ALT} />);

    // 550.5 is under the four-figure drop point, so BOTH sites keep the decimal.
    expect(statCell('Average').lastElementChild?.textContent).toBe('550.5km');
    expect(readoutText()).toBe('550.5km');

    // Pre-fix the readout said "551km" here — the panel disagreed with itself.
    expect(readoutText()).toBe(statCell('Average').lastElementChild?.textContent);

    // The accessible name embeds the SAME string, not a second rounding.
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
      'ALTITUDE strip chart, latest 550.5 km',
    );
  });

  it('keeps one decimal for a three-figure channel on both sites', () => {
    h.series.set(ALT, flat(28.1));
    h.stats.set(ALT, { min: 28.1, max: 28.1, avg: 28.1, n: 10 });
    render(<TrendRecorder channelId={ALT} />);
    expect(readoutText()).toBe('28.1km');
    expect(statCell('Average').lastElementChild?.textContent).toBe('28.1km');
  });

  it('hides an empty channel behind NO DATA instead of a zeroed number', () => {
    h.series.clear();
    h.stats.delete(ALT);
    render(<TrendRecorder channelId={ALT} />);
    expect(screen.getByTestId('trend-no-history')).not.toBe(null);
  });
});

describe('TrendRecorder panel — stats group label grammar (K3R-38)', () => {
  it('says "1 minute" for the 60 s window and "minutes" above it', () => {
    render(<TrendRecorder channelId={ALT} windowS={60} />);
    expect(screen.getByLabelText('Trend statistics, last 1 minute')).not.toBe(null);

    cleanup();
    render(<TrendRecorder channelId={ALT} windowS={900} />);
    expect(screen.getByLabelText('Trend statistics, last 15 minutes')).not.toBe(null);
  });
});

describe('W59 — the legend window min/max follows the 1 Hz recorder version', () => {
  // RED PROOF: with `version` absent from the legend memo's dep array the row
  // rendered below keeps showing the MIN/MAX captured when the panel opened,
  // because the recorder folds each frame into its rings IN PLACE and `stats`
  // is identity-stable — so `[selected, stats, selWindow]` is unchanged by a new
  // reading and the memo never re-runs. Verified by reverting the fix: with the
  // dep removed this assertion reads '550.5–550.5km' forever.
  it('re-reads stats on every version bump instead of freezing at mount', () => {
    const { rerender } = render(<TrendRecorder channelId={ALT} />);

    const legendRow = (): string =>
      screen.getByTestId(`trend-legend-${ALT}`).textContent ?? '';
    const statsBlock = (): string => screen.getByTestId('trend-stats').textContent ?? '';

    expect(legendRow()).toContain('550.5');
    expect(statsBlock()).toContain('550.5km');

    // One second of telemetry later: the ring's newest reading moved to 700 km.
    // Props are byte-identical — only the recorder's 1 Hz version counter moved,
    // exactly as in the live panel.
    h.series.set(ALT, flat(700, 20));
    h.stats.set(ALT, { min: 700, max: 700, avg: 700, n: 20 });
    h.version = 2;
    rerender(<TrendRecorder channelId={ALT} />);

    // The legend is the per-channel window min/max an operator reads to judge
    // how close a trace ran to its limits. It must agree with the live
    // MIN/MAX/AVG/N grid immediately below it — both describe one window.
    expect(legendRow()).toContain('700.0');
    expect(statsBlock()).toContain('700.0km');

    // The two sites must never disagree about the same window.
    expect(legendRow()).toContain('700.0–700.0');
    expect(legendRow()).toContain('700.0–700.0km');
  });

  it('keeps the legend in step across several consecutive 1 Hz ticks', () => {
    const { rerender } = render(<TrendRecorder channelId={ALT} />);
    for (const [tick, value] of [600, 650, 690].entries()) {
      h.series.set(ALT, flat(value, 20));
      h.stats.set(ALT, { min: value, max: value, avg: value, n: 20 });
      h.version = tick + 2;
      rerender(<TrendRecorder channelId={ALT} />);
      expect(screen.getByTestId(`trend-legend-${ALT}`).textContent ?? '').toContain(
        `${value.toFixed(1)}–${value.toFixed(1)}`,
      );
    }
  });
});
