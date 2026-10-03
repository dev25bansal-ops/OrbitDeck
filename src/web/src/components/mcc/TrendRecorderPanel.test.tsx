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

const h = vi.hoisted(() => ({
  series: new Map<string, StripSample[]>(),
  stats: new Map<string, { min: number; max: number; avg: number; n: number }>(),
}));

vi.mock('../../hooks/useTrendRecorder', () => ({
  useTrendRecorder: () => ({
    getSeries: (id: string) => h.series.get(id) ?? [],
    stats: (id: string) => h.stats.get(id) ?? { min: 0, max: 0, avg: 0, n: 0 },
    isRecording: true,
    version: 1,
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
});

afterEach(() => cleanup());

describe('TrendRecorder panel — one rounding rule per panel (K3R-37)', () => {
  it('renders the header readout and the AVG cell identically (550.5 km)', () => {
    render(<TrendRecorder channelId={ALT} />);

    // 550.5 is under the four-figure drop point, so BOTH sites keep the decimal.
    expect(statCell('AVG').lastElementChild?.textContent).toBe('550.5km');
    expect(readoutText()).toBe('550.5km');

    // Pre-fix the readout said "551km" here — the panel disagreed with itself.
    expect(readoutText()).toBe(statCell('AVG').lastElementChild?.textContent);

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
    expect(statCell('AVG').lastElementChild?.textContent).toBe('28.1km');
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
