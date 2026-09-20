/**
 * M05b — PassLutTable component (render) suite. Owner: D33.
 *
 * House style (see LaunchSequencer.test.tsx): REAL renders via
 * @testing-library/react in jsdom, fake wall clock armed per test, and
 * ZERO jest-dom matchers — plain DOM assertions only (textContent /
 * getAttribute / classList.contains / toBe), so nothing from
 * @testing-library/jest-dom leaks into the tsc graph (tsconfig.app.json
 * ships `types: ["vite/client"]` only).
 *
 * The component is presentational and props-driven (PassLutTableProps =
 * passes / stations / metEpochMs / className — no compact, no limit, no
 * selection or keyboard callbacks, so none are asserted here). Because
 * passRowToLutRows() defaults `nowMs` to Date.now(), every status/rail
 * assertion pins the clock explicitly.
 *
 * Two current-behavior defects are pinned as passing tests, see BUG-1
 * (stale statuses) and BUG-2 (no accessible table semantics) below.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PassLutTable } from './PassLutTable';
import { computePasses, type GroundTrackSample, type PassRow } from '../../utils/passLut';
import { GROUND_STATIONS, type GroundStation } from '../../data/groundStations';

/** Fixed reference epoch: 2026-09-21T12:00:00Z (also the MET epoch). */
const T0 = Date.UTC(2026, 8, 21, 12, 0, 0);
/** "now" for every test: MET 10:00. */
const NOW = T0 + 600_000;

const MIN = 60_000;

/** Build a PassRow the way computePasses() would emit one. */
function mkPass(stationId: string, aosMs: number, durationS: number, peakElDeg: number): PassRow {
  return {
    stationId,
    aosMs,
    losMs: aosMs + durationS * 1000,
    durationS,
    peakElevationDeg: peakElDeg,
    maxAzimuthDeg: 180,
  };
}

/** Six passes spanning every status branch (past / now / ranked / unranked). */
const P_PAST = mkPass('istrac-blr', T0 - 20 * MIN, 300, 12.34);
const P_NOW = mkPass('svalbard-norway', NOW - MIN, 300, 72.5);
const P_F1 = mkPass('kiruna-sweden', NOW + 5 * MIN, 480, 68.75);
const P_F2 = mkPass('port-blair', NOW + 15 * MIN, 3_720, 5.02);
const P_F3 = mkPass('santiago-chile', NOW + 25 * MIN, 600, 90);
const P_F4 = mkPass('goldstone', NOW + 35 * MIN, 120, 45.99);
const ALL_PASSES: PassRow[] = [P_PAST, P_NOW, P_F1, P_F2, P_F3, P_F4];

const testIdOf = (p: PassRow): string => `lut-row-${p.stationId}-${p.aosMs}`;

const wrapper = (): HTMLElement => screen.getByTestId('pass-lut-table');

/** Ordered testids of every rendered LUT row (DOM order === display order). */
const renderedRowIds = (): string[] =>
  Array.from(wrapper().querySelectorAll('[data-testid^="lut-row-"]')).map(
    (el) => el.getAttribute('data-testid') ?? '',
  );

const rowAt = (id: string): HTMLElement => screen.getByTestId(id);

/** Positional grid cells of a row: every direct child is one <span>. */
const cellsOf = (row: HTMLElement): string[] =>
  Array.from(row.children).map((c) => (c.textContent ?? '').trim());

/** Header labels — the header is the wrapper's first child (no testid). */
const headerLabels = (): string[] => {
  const head = wrapper().firstElementChild;
  return head ? Array.from(head.children).map((c) => (c.textContent ?? '').trim()) : [];
};

const gridOf = (el: Element): string => (el as HTMLElement).style.gridTemplateColumns;

const rails = (): HTMLElement[] =>
  Array.from(wrapper().querySelectorAll('[data-testid^="lut-row-"]')).filter((el) =>
    el.classList.contains('border-l-mcc-nominal'),
  ) as HTMLElement[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PassLutTable — panel shell and header', () => {
  it('renders the mcc-panel wrapper and appends className rather than replacing it', () => {
    render(<PassLutTable passes={[]} className="h-full w-64" />);
    const w = wrapper();
    expect(w.classList.contains('mcc-panel')).toBe(true);
    expect(w.classList.contains('h-full')).toBe(true);
    expect(w.classList.contains('w-64')).toBe(true);
  });

  it('omits the AOS T+ column (5 tracks) when metEpochMs is not supplied', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    expect(headerLabels()).toEqual(['Station', 'AOS UTC', 'Dur', 'Max El', '']);
    expect(gridOf(wrapper().firstElementChild as Element)).toBe('5.5ch 9ch 5ch 5ch 3ch');
    expect(cellsOf(rowAt(testIdOf(P_NOW)))).toEqual(['SG02', '12:09:00Z', '05:00', '72.5°', '']);
  });

  it('adds the AOS T+ column (6 tracks) when metEpochMs is supplied', () => {
    render(<PassLutTable passes={ALL_PASSES} metEpochMs={T0} />);
    expect(headerLabels()).toEqual(['Station', 'AOS T+', 'AOS UTC', 'Dur', 'Max El', '']);
    expect(gridOf(wrapper().firstElementChild as Element)).toBe('5.5ch 9ch 9ch 5ch 5ch 3ch');
    expect(cellsOf(rowAt(testIdOf(P_NOW)))).toEqual([
      'SG02',
      'T+00:09:00',
      '12:09:00Z',
      '05:00',
      '72.5°',
      '',
    ]);
  });

  it('hides the T+ column for a non-finite metEpochMs instead of rendering NaN', () => {
    render(<PassLutTable passes={[P_NOW]} metEpochMs={Number.NaN} />);
    expect(headerLabels()).toEqual(['Station', 'AOS UTC', 'Dur', 'Max El', '']);
    expect(cellsOf(rowAt(testIdOf(P_NOW)))[1]).toBe('12:09:00Z');
  });
});

describe('PassLutTable — one row per pass', () => {
  it('shows the NO PASSES COMPUTED state but keeps the header for an empty list', () => {
    render(<PassLutTable passes={[]} />);
    expect(screen.getByTestId('lut-empty').textContent?.trim()).toBe('NO PASSES COMPUTED');
    expect(renderedRowIds()).toEqual([]);
    expect(headerLabels()[0]).toBe('Station');
  });

  it('drops rows with non-finite AOS/LOS and keeps the rest', () => {
    const broken: PassRow[] = [
      mkPass('istrac-blr', Number.NaN, 300, 50),
      { ...mkPass('kiruna-sweden', NOW + 600_000, 300, 40), losMs: Number.NaN },
      P_NOW,
    ];
    render(<PassLutTable passes={broken} />);
    expect(renderedRowIds()).toEqual([testIdOf(P_NOW)]);
    expect(screen.queryByTestId('lut-empty')).toBeNull();
  });

  it('renders every unsalvageable row as the empty state (all AOS non-finite)', () => {
    render(
      <PassLutTable
        passes={[mkPass('istrac-blr', Number.POSITIVE_INFINITY, 300, 50)]}
      />,
    );
    expect(renderedRowIds()).toEqual([]);
    expect(screen.getByTestId('lut-empty')).toBeTruthy();
  });

  it('renders exactly one row per pass, re-sorted AOS-ascending from a shuffled input', () => {
    const shuffled = [P_F2, P_PAST, P_F4, P_NOW, P_F3, P_F1];
    render(<PassLutTable passes={shuffled} />);
    expect(renderedRowIds()).toEqual([
      testIdOf(P_PAST),
      testIdOf(P_NOW),
      testIdOf(P_F1),
      testIdOf(P_F2),
      testIdOf(P_F3),
      testIdOf(P_F4),
    ]);
  });

  it('keeps separate rows for repeated passes of the same station', () => {
    const a = mkPass('istrac-blr', NOW + 2 * MIN, 300, 33.3);
    const b = mkPass('istrac-blr', NOW + 9 * MIN, 240, 61.1);
    render(<PassLutTable passes={[b, a]} />);
    expect(renderedRowIds()).toEqual([testIdOf(a), testIdOf(b)]);
    expect(cellsOf(rowAt(testIdOf(a)))).toEqual(['BLR1', '12:12:00Z', '05:00', '33.3°', '']);
    expect(cellsOf(rowAt(testIdOf(b)))).toEqual(['BLR1', '12:19:00Z', '04:00', '61.1°', '']);
  });

  it('orders by AOS, not by max elevation, and never highlights the highest pass', () => {
    render(<PassLutTable passes={ALL_PASSES} metEpochMs={T0} />);
    const ids = renderedRowIds();
    const elAt = (i: number): number => Number(cellsOf(rowAt(ids[i]))[4].replace('°', ''));
    // AOS order puts the 12.3° pass first and the 90.0° one fifth.
    expect(elAt(0)).toBeLessThan(elAt(4));
    const maxElRow = rowAt(testIdOf(P_F3));
    expect(maxElRow.classList.contains('bg-mcc-panel2')).toBe(false);
    expect(maxElRow.classList.contains('text-mcc-text/80')).toBe(true);
  });

  it('renders sub-minute, minute and hour durations, and one-decimal elevations', () => {
    const short = mkPass('istrac-blr', NOW + MIN, 45, 7.049);
    const rounding = mkPass('kiruna-sweden', NOW + 2 * MIN, 600, 5.02);
    render(<PassLutTable passes={[short, rounding, P_F2]} />);
    // No metEpochMs → cells are [station, UTC, dur, maxEl, marker].
    expect(cellsOf(rowAt(testIdOf(short)))).toEqual(['BLR1', '12:11:00Z', '00:45', '7.0°', '']);
    expect(cellsOf(rowAt(testIdOf(rounding)))[3]).toBe('5.0°');
    expect(cellsOf(rowAt(testIdOf(P_F2)))[2]).toBe('01:02:00');
  });

  it('renders T- for a pass that opens before the mission epoch', () => {
    render(<PassLutTable passes={[P_PAST]} metEpochMs={T0} />);
    const cells = cellsOf(rowAt(testIdOf(P_PAST)));
    expect(cells[1]).toBe('T-00:20:00');
    expect(cells[2]).toBe('11:40:00Z');
  });
});

describe('PassLutTable — status rails and the NOW marker', () => {
  it('tags every row with its past / now / future data-status', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    const statuses = renderedRowIds().map((id) => rowAt(id).getAttribute('data-status'));
    expect(statuses).toEqual(['past', 'now', 'future', 'future', 'future', 'future']);
  });

  it('dims past rows and gives them no green rail', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    const past = rowAt(testIdOf(P_PAST));
    expect(past.classList.contains('opacity-45')).toBe(true);
    expect(past.classList.contains('border-l-transparent')).toBe(true);
    expect(past.classList.contains('border-l-mcc-nominal')).toBe(false);
    expect(past.querySelector('[data-testid="lut-now-marker"]')).toBeNull();
  });

  it('marks the in-progress row with the panel fill and the pulsing NOW dot', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    const now = rowAt(testIdOf(P_NOW));
    expect(now.classList.contains('bg-mcc-panel2')).toBe(true);
    expect(now.getAttribute('data-status')).toBe('now');
    const dot = now.querySelector('[data-testid="lut-now-marker"]');
    expect(dot?.tagName).toBe('SPAN');
    expect(dot?.getAttribute('aria-label')).toBe('pass in progress');
    expect(dot?.classList.contains('animate-pulse')).toBe(true);
    // Only the in-progress row carries a dot.
    expect(screen.queryAllByTestId('lut-now-marker')).toHaveLength(1);
  });

  it('rails exactly the next three upcoming rows, the fourth onward stays bare', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    expect(rails().map((el) => el.getAttribute('data-testid'))).toEqual([
      testIdOf(P_NOW),
      testIdOf(P_F1),
      testIdOf(P_F2),
    ]);
    expect(rowAt(testIdOf(P_F3)).classList.contains('border-l-transparent')).toBe(true);
    expect(rowAt(testIdOf(P_F4)).classList.contains('border-l-transparent')).toBe(true);
  });

  it('counts a pass whose LOS equals "now" as still in progress', () => {
    const upcoming = mkPass('biak', NOW + MIN, 600, 20);
    const closingNow: PassRow = { ...mkPass('mahendragiri', NOW - 3 * MIN, 300, 41), losMs: NOW };
    render(<PassLutTable passes={[upcoming, closingNow]} />);
    expect(rowAt(testIdOf(upcoming)).getAttribute('data-status')).toBe('future');
    expect(rowAt(testIdOf(closingNow)).getAttribute('data-status')).toBe('now');
    expect(screen.queryAllByTestId('lut-now-marker')).toHaveLength(1);
  });

  it('BUG-1 pin: re-rendering with the SAME passes array keeps stale statuses', () => {
    // passLut's docstring says "now is Date.now() at render time", but the
    // conversion sits in a useMemo whose deps are (passes, stationLabels,
    // showMet, metEpochMs) — time is not a dependency. Both live docks
    // (VideoWall.tsx / panelRegistry.ts) memoise `passes` per 10 s window,
    // so a future pass keeps its future styling until the array identity
    // changes: the NOW marker can lag its real AOS by the whole window.
    const passes = [mkPass('kiruna-sweden', NOW + 5 * MIN, 300, 44)];
    const { rerender } = render(<PassLutTable passes={passes} />);
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('future');

    vi.setSystemTime(NOW + 400_000); // the pass has now opened
    rerender(<PassLutTable passes={passes} />);
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('future');
    expect(screen.queryByTestId('lut-now-marker')).toBeNull();

    // A fresh array identity (what the 10 s memo produces) does flip it.
    rerender(<PassLutTable passes={[...passes]} />);
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('now');
  });
});

describe('PassLutTable — station label resolution', () => {
  it('maps ids to shortCodes from the default M05a registry', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    expect(cellsOf(rowAt(testIdOf(P_PAST)))[0]).toBe('BLR1');
    expect(cellsOf(rowAt(testIdOf(P_NOW)))[0]).toBe('SG02');
    expect(cellsOf(rowAt(testIdOf(P_F4)))[0]).toBe('GDSC');
  });

  it('uses a caller-supplied stations set for labels', () => {
    const custom: GroundStation[] = [
      { ...GROUND_STATIONS[0], id: 'istrac-blr', shortCode: 'BANG' },
      { ...GROUND_STATIONS[2], id: 'kiruna-sweden', shortCode: 'KRU' },
    ];
    render(<PassLutTable passes={[P_PAST, P_F1]} stations={custom} />);
    expect(cellsOf(rowAt(testIdOf(P_PAST)))[0]).toBe('BANG');
    expect(cellsOf(rowAt(testIdOf(P_F1)))[0]).toBe('KRU');
  });

  it('falls back to the raw id for unknown stations — the set labels only, never filters', () => {
    const custom: GroundStation[] = [{ ...GROUND_STATIONS[0], shortCode: 'BANG' }];
    render(<PassLutTable passes={[P_PAST, P_F3]} stations={custom} />);
    expect(cellsOf(rowAt(testIdOf(P_PAST)))[0]).toBe('BANG');
    // santiago-chile is not in the set but its row still renders, id-labelled.
    expect(cellsOf(rowAt(testIdOf(P_F3)))[0]).toBe('santiago-chile');
    expect(renderedRowIds()).toHaveLength(2);
  });

  it('labels every row by id when the stations set is empty', () => {
    render(<PassLutTable passes={[P_NOW, P_F1]} stations={[]} />);
    expect(cellsOf(rowAt(testIdOf(P_NOW)))[0]).toBe('svalbard-norway');
    expect(cellsOf(rowAt(testIdOf(P_F1)))[0]).toBe('kiruna-sweden');
  });
});

describe('PassLutTable — interaction surface', () => {
  it('BUG-2 pin: exposes no accessible table/region semantics and no keyboard path', () => {
    render(<PassLutTable passes={ALL_PASSES} metEpochMs={T0} />);
    const w = wrapper();
    // No <table>, no role/label on the wrapper: assistive tech sees an
    // unlabelled blob of divs and never learns the column meanings.
    expect(w.tagName).toBe('DIV');
    expect(w.getAttribute('role')).toBeNull();
    expect(w.getAttribute('aria-label')).toBeNull();
    expect(w.querySelector('table')).toBeNull();
    // Rows are plain divs: not focusable, not selectable, not announced.
    const row = rowAt(testIdOf(P_NOW));
    expect(row.tagName).toBe('DIV');
    expect(row.getAttribute('tabindex')).toBeNull();
    expect(row.getAttribute('aria-selected')).toBeNull();
    // The NOW dot leans on aria-label attached to a role-less span, which
    // ARIA forbids — the label is dropped by assistive tech.
    const dot = screen.getByTestId('lut-now-marker');
    expect(dot.tagName).toBe('SPAN');
    expect(dot.getAttribute('role')).toBeNull();
  });

  it('ignores clicks and keys on a row: no handler is wired and status holds', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    const row = rowAt(testIdOf(P_F1));
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: 'Enter', code: 'Enter' });
    expect(row.getAttribute('data-status')).toBe('future');
    expect(row.classList.contains('border-l-mcc-nominal')).toBe(true);
    expect(wrapper().querySelectorAll('[role="button"], button')).toHaveLength(0);
  });
});

describe('PassLutTable — end to end with computePasses()', () => {
  /** Straight-overhead synthetic track: 1° lon steps (~15 s) through south India. */
  const buildTrack = (): GroundTrackSample[] => {
    const samples: GroundTrackSample[] = [];
    for (let lon = 50; lon <= 105; lon += 1) {
      samples.push({ tMs: T0 + (lon - 50) * 15_000, latDeg: 12.9716, lonDeg: lon });
    }
    return samples;
  };

  it('renders one correctly formatted row per computed pass, AOS-ascending', () => {
    // NOTE: `stations` is typed GroundStation[] while GROUND_STATIONS is
    // readonly GroundStation[], so a subset has to be materialised first.
    const wanted: readonly string[] = [
      'istrac-blr',
      'istrac-hq-blr',
      'sdsc-shar',
      'port-blair',
    ];
    const stations: GroundStation[] = GROUND_STATIONS.filter((s) => wanted.includes(s.id));
    const passes = computePasses(buildTrack(), stations, { altitudeKm: 550 });
    expect(passes.length).toBeGreaterThanOrEqual(3);

    render(<PassLutTable passes={passes} stations={stations} metEpochMs={T0} />);
    const ids = renderedRowIds();
    expect(ids).toHaveLength(passes.length);
    expect(new Set(ids).size).toBe(passes.length);

    const shortCodes = new Set(stations.map((s) => s.shortCode));
    for (const p of passes) {
      const row = rowAt(`lut-row-${p.stationId}-${p.aosMs}`);
      expect(row).toBeTruthy();
      expect(row.getAttribute('data-status')).not.toBeNull();
      const [label, tPlus, utc, dur, el] = cellsOf(row);
      expect(shortCodes.has(label)).toBe(true);
      expect(tPlus).toMatch(/^T[+-]\d{2,3}:\d{2}:\d{2}$/);
      expect(utc).toMatch(/^\d{2}:\d{2}:\d{2}Z$/);
      expect(dur).toMatch(/^(\d{2}:)?\d{2}:\d{2}$/);
      const elDeg = Number(el.replace('°', ''));
      expect(elDeg).toBeGreaterThan(5); // above every station's minElevationDeg
      expect(elDeg).toBeLessThanOrEqual(90);
    }
    // DOM order is AOS-ascending (testids end with the AOS epoch ms).
    const aosInDomOrder = ids.map((id) => Number(id.slice(id.lastIndexOf('-') + 1)));
    expect(aosInDomOrder).toEqual([...passes.map((p) => p.aosMs)].sort((a, b) => a - b));
  });
});
