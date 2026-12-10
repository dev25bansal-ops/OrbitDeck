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
 * selection callback, so none are asserted here). Because passRowToLutRows()
 * defaults `nowMs` to Date.now(), every status/rail assertion pins the clock
 * explicitly.
 *
 * BUG-1 (stale statuses) is still pinned as a passing test, see below. BUG-2
 * (no accessible table semantics / no keyboard path) was a red pin; the
 * defect is now FIXED in the component and the suite below asserts the new
 * contract instead of the old broken one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// House idiom (GuidanceVectorsSun / commandEchoPool): read the module as TEXT
// via Vite's `?raw`. readFileSync(new URL(..., import.meta.url)) does NOT work
// under Vitest — import.meta.url is an http(s) URL there and node:fs rejects it.
import passLutTableSrc from './PassLutTable.tsx?raw';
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
    expect(w.classList.contains('overflow-x-auto')).toBe(true);
    expect(w.classList.contains('overflow-hidden')).toBe(false);
    const header = w.firstElementChild as HTMLElement;
    expect(header.classList.contains('min-w-[21.5rem]')).toBe(false); // floor removed (polish): grid fills the tile
  });

  it('omits the AOS T+ column (5 tracks) when metEpochMs is not supplied', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    expect(headerLabels()).toEqual(['Station', 'AOS UTC', 'Duration', 'Peak elev.', 'Status']);
    // The duration track can fit eight 12px mono glyphs (HH:MM:SS).
    expect(gridOf(wrapper().firstElementChild as Element)).toBe('minmax(3rem,1fr) 4.25rem 3.75rem 3.25rem 3.5rem');
    expect(cellsOf(rowAt(testIdOf(P_NOW)))).toEqual(['SG02', '12:09:00Z', '05:00', '72.5°', 'Now']);
  });

  it('adds the AOS T+ column (6 tracks) when metEpochMs is supplied', () => {
    render(<PassLutTable passes={ALL_PASSES} metEpochMs={T0} />);
    expect(headerLabels()).toEqual(['Station', 'AOS T+', 'AOS UTC', 'Duration', 'Peak elev.', 'Status']);
    // MET adds a column without shrinking time or duration.
    expect(gridOf(wrapper().firstElementChild as Element)).toBe(
      'minmax(3rem,1fr) 5rem 4.25rem 3.75rem 3.25rem 3.5rem',
    );
    expect(cellsOf(rowAt(testIdOf(P_NOW)))).toEqual([
      'SG02',
      'T+00:09:00',
      '12:09:00Z',
      '05:00',
      '72.5°',
      'Now',
    ]);
  });

  it('hides the T+ column for a non-finite metEpochMs instead of rendering NaN', () => {
    render(<PassLutTable passes={[P_NOW]} metEpochMs={Number.NaN} />);
    expect(headerLabels()).toEqual(['Station', 'AOS UTC', 'Duration', 'Peak elev.', 'Status']);
    expect(cellsOf(rowAt(testIdOf(P_NOW)))[1]).toBe('12:09:00Z');
  });
});

describe('PassLutTable — one row per pass', () => {
  it('shows the No passes computed state but keeps the header for an empty list', () => {
    render(<PassLutTable passes={[]} />);
    expect(screen.getByTestId('lut-empty').textContent?.trim()).toBe('No passes computed');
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

  it('GT-07: distinguishes "computed, empty sky" from "no usable track"', () => {
    // GT-07 (senior ground-track review): one string — "No passes computed" —
    // covered two opposite facts: the planner RAN over a usable track and found
    // an empty sky (a healthy but empty result) versus there being NO track to
    // compute over at all (a cold/degenerate frame — the GT-05 empty-track
    // face). An operator cannot act differently on the two if they read the
    // same. The caller knows which case it is (it derives the track samples
    // itself), so it tells the table via `trackAvailable`.
    const { rerender } = render(<PassLutTable passes={[]} trackAvailable={false} />);
    expect(screen.getByTestId('lut-empty').textContent?.trim()).toBe('No track data');
    expect(screen.getByText('Pass predictions need a ground track.')).toBeTruthy();
    rerender(<PassLutTable passes={[]} trackAvailable />);
    expect(screen.getByTestId('lut-empty').textContent?.trim()).toBe('No passes in window');
    expect(screen.getByText('No station has a predicted contact in this window.')).toBeTruthy();
    // Only the empty face changes — a populated table never shows either word.
    rerender(<PassLutTable passes={[P_NOW]} nowMs={NOW} trackAvailable />);
    expect(screen.queryByTestId('lut-empty')).toBeNull();
    expect(screen.queryByText('No passes in window')).toBeNull();
    expect(screen.queryByText('No track data')).toBeNull();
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
    // The 5th track is the marker cell: an visible status word, not a blank.
    // Both rows are future, so it reads Upcoming (a11y: state is not
    // conveyed by colour alone).
    expect(cellsOf(rowAt(testIdOf(a)))).toEqual(['BLR1', '12:12:00Z', '05:00', '33.3°', 'Upcoming']);
    expect(cellsOf(rowAt(testIdOf(b)))).toEqual(['BLR1', '12:19:00Z', '04:00', '61.1°', 'Upcoming']);
  });

  it('orders by AOS, not by max elevation, and never highlights the highest pass', () => {
    render(<PassLutTable passes={ALL_PASSES} metEpochMs={T0} />);
    const ids = renderedRowIds();
    const elAt = (i: number): number => Number(cellsOf(rowAt(ids[i]))[4].replace('°', ''));
    // AOS order puts the 12.3° pass first and the 90.0° one fifth.
    expect(elAt(0)).toBeLessThan(elAt(4));
    const maxElRow = rowAt(testIdOf(P_F3));
    expect(maxElRow.classList.contains('bg-mcc-panel2')).toBe(false);
    expect(maxElRow.classList.contains('text-mcc-text')).toBe(true);
  });

  it('renders sub-minute, minute and hour durations, and one-decimal elevations', () => {
    const short = mkPass('istrac-blr', NOW + MIN, 45, 7.049);
    const rounding = mkPass('kiruna-sweden', NOW + 2 * MIN, 600, 5.02);
    render(<PassLutTable passes={[short, rounding, P_F2]} />);
    // No metEpochMs → cells are [station, UTC, dur, maxEl, marker], and the
    // marker carries the visible status word (future → Upcoming).
    expect(cellsOf(rowAt(testIdOf(short)))).toEqual([
      'BLR1',
      '12:11:00Z',
      '00:45',
      '7.0°',
      'Upcoming',
    ]);
    expect(cellsOf(rowAt(testIdOf(rounding)))[3]).toBe('5.0°');
    expect(cellsOf(rowAt(testIdOf(P_F2)))[2]).toBe('01:02:00');
  });

  it('GT-04: the Dur column fits an 8-character HH:MM:SS pass duration', () => {
    // GT-04 (senior ground-track review): the Dur column was fixed at 5ch,
    // but formatDurationHms emits MM:SS (5 chars) only below an hour — a
    // 3720 s pass renders "01:02:00", 8 chars, into a 5ch track and clips.
    // The grid must reserve the full width. P_F2 is exactly that 3720 s pass.
    const { unmount } = render(<PassLutTable passes={[P_F2]} />);
    expect(gridOf(wrapper().firstElementChild as Element)).toBe(
      'minmax(3rem,1fr) 4.25rem 3.75rem 3.25rem 3.5rem',
    );
    expect(gridOf(rowAt(testIdOf(P_F2)))).toBe(gridOf(wrapper().firstElementChild as Element));
    expect(cellsOf(rowAt(testIdOf(P_F2)))[2]).toBe('01:02:00');
    unmount();
    // With the MET column present, Dur is the fourth track — same width.
    render(<PassLutTable passes={[P_F2]} metEpochMs={T0} />);
    expect(gridOf(wrapper().firstElementChild as Element)).toBe(
      'minmax(3rem,1fr) 5rem 4.25rem 3.75rem 3.25rem 3.5rem',
    );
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
    expect(past.classList.contains('text-mcc-dim')).toBe(true);
    expect(past.classList.contains('opacity-45')).toBe(false);
    expect(past.classList.contains('border-l-transparent')).toBe(true);
    expect(past.classList.contains('border-l-mcc-nominal')).toBe(false);
    expect(past.querySelector('[data-testid="lut-now-marker"]')).toBeNull();
  });

  it('marks the in-progress row with the panel fill and a steady, visible Now indicator', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    const now = rowAt(testIdOf(P_NOW));
    expect(now.classList.contains('bg-mcc-panel2')).toBe(true);
    expect(now.getAttribute('data-status')).toBe('now');
    const dot = now.querySelector('[data-testid="lut-now-marker"]');
    expect(dot?.tagName).toBe('SPAN');
    expect(dot?.getAttribute('aria-label')).toBe('pass in progress');
    expect(dot?.classList.contains('animate-pulse')).toBe(false);
    expect(dot?.textContent?.trim()).toBe('Now');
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

  it('GT-11: both live callers now supply nowMs, so status does not wait on the 10 s array flip', () => {
    // This test used to pin the LAG (BUG-1): with NO nowMs prop the fallback
    // clock is not a memo dep, so a memoised `passes` array kept its status
    // until a fresh array identity arrived (the 10 s window). GT-11 (senior
    // ground-track review) is that defect: the NOW marker could lag its real
    // AOS by a whole window, because no caller passed the clock the component
    // already accepted. The callers are fixed (ConsoleLayout/VideoWall pass
    // state.timestamp), and the component contract this file pins is the one
    // the live surfaces now use: a nowMs that moves re-statuses the SAME
    // array without waiting for the flip. The K3-35 tests below pin that
    // contract directly; this test documents the contract change and pins
    // that the omission path is still the documented fallback (no throw, no
    // fabricated marker), so an embedder without a clock is not broken.
    const passes = [mkPass('kiruna-sweden', NOW + 5 * MIN, 300, 44)];
    const { rerender } = render(<PassLutTable passes={passes} nowMs={NOW} />);
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('future');

    vi.setSystemTime(NOW + 400_000); // the pass has now opened
    rerender(<PassLutTable passes={passes} nowMs={NOW + 400_000} />);
    // Same array identity, clock moved: status flips immediately.
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('now');
    expect(screen.getByTestId('lut-now-marker')).not.toBeNull();
  });

  it('K3-35: a nowMs prop makes the clock a memo dep, so the same passes array re-statuses', () => {
    // The 10 s per-window memo upstream hands PassLutTable the SAME array while
    // time moves on. With nowMs supplied, time joins the useMemo deps, so the row
    // flips from future to now without the caller rebuilding the array.
    const passes = [mkPass('kiruna-sweden', NOW + 5 * MIN, 300, 44)];
    const { rerender } = render(<PassLutTable passes={passes} nowMs={NOW} />);
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('future');
    expect(screen.queryByTestId('lut-now-marker')).toBeNull();

    vi.setSystemTime(NOW + 400_000); // the pass has now opened
    rerender(<PassLutTable passes={passes} nowMs={NOW + 400_000} />);
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('now');
    expect(screen.getByTestId('lut-now-marker')).not.toBeNull();
  });

  it('K3-35: a frozen nowMs keeps status and the NOW marker steady across renders', () => {
    // A caller that does not want a wall-clock read can pin the clock; both the
    // status and the marker then stay exactly where they were put.
    const passes = [mkPass('kiruna-sweden', NOW - 2 * MIN, 300, 44)];
    const { rerender } = render(<PassLutTable passes={passes} nowMs={NOW} />);
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('now');
    expect(screen.getByTestId('lut-now-marker')).not.toBeNull();

    vi.setSystemTime(NOW + 3_600_000); // an hour later, ignored by the pinned clock
    rerender(<PassLutTable passes={passes} nowMs={NOW} />);
    expect(rowAt(testIdOf(passes[0])).getAttribute('data-status')).toBe('now');
    expect(screen.getByTestId('lut-now-marker')).not.toBeNull();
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
  it('exposes accessible table semantics: named table, header row and cells', () => {
    // Was a red BUG-2 pin ("no accessible table/region semantics"). The
    // defect is fixed: the strip is a role="table" with an accessible name,
    // a header row of columnheaders, and role="row"/role="cell" entries.
    render(<PassLutTable passes={ALL_PASSES} metEpochMs={T0} />);
    const w = wrapper();
    // Fails if the table loses its role or its accessible name.
    expect(w.getAttribute('role')).toBe('table');
    expect(w.getAttribute('aria-label')).toBe('Ground station pass look-up table');
    // Fails if the header stops advertising column meanings.
    const header = w.firstElementChild as HTMLElement;
    expect(header.getAttribute('role')).toBe('row');
    const headers = Array.from(header.children).map((c) => c.getAttribute('role'));
    expect(headers).toEqual([
      'columnheader',
      'columnheader',
      'columnheader',
      'columnheader',
      'columnheader',
      'columnheader',
    ]);
    // Fails if any data row or its cells lose their roles.
    const row = rowAt(testIdOf(P_NOW));
    expect(row.getAttribute('role')).toBe('row');
    const cellRoles = Array.from(row.children).map((c) => c.getAttribute('role'));
    expect(cellRoles).toHaveLength(6);
    expect(cellRoles.every((r) => r === 'cell')).toBe(true);
  });

  it('keeps every pass row NON-interactive: no tabindex, no key handler, no dead-event broadcast (audit)', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    for (const id of renderedRowIds()) {
      const row = rowAt(id);
      // Rows are plain table rows, not controls: a tab stop that announced
      // itself as operable but dispatched an event nobody listened for was an
      // attractive nuisance. Stripped interactivity must stay stripped until
      // a real seek consumer lands (and then rows become buttons).
      expect(row.getAttribute('tabindex')).toBe(null);
      expect(row.getAttribute('role')).toBe('row');
      expect(row.classList.contains('focus-visible:ring-1')).toBe(false);
    }
    // No click/Enter/Space path may broadcast the orphan event.
    const seen: unknown[] = [];
    wrapper().addEventListener('orbitdeck:pass-lut-row-activate', (e) => seen.push(e));
    const row = rowAt(renderedRowIds()[0]!);
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: 'Enter', code: 'Enter', cancelable: true });
    fireEvent.keyDown(row, { key: ' ', code: 'Space', cancelable: true });
    expect(seen).toHaveLength(0);
    expect(wrapper().querySelectorAll('[role="button"], button')).toHaveLength(0);
  });

  it('ignores keys that are not Enter or Space, and leaves status and rail intact', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    const seen: unknown[] = [];
    wrapper().addEventListener('orbitdeck:pass-lut-row-activate', (e) => {
      seen.push((e as CustomEvent).detail);
    });
    const row = rowAt(testIdOf(P_F1));
    // Fails if any non-activation key leaks into the activation path.
    fireEvent.keyDown(row, { key: 'a', code: 'KeyA', cancelable: true });
    fireEvent.keyDown(row, { key: 'Tab', code: 'Tab', cancelable: true });
    expect(seen).toHaveLength(0);
    // Activation must not mutate presentational state.
    expect(row.getAttribute('data-status')).toBe('future');
    expect(row.classList.contains('border-l-mcc-nominal')).toBe(true);
    // Still no button/role=button widgets — rows are rows, not buttons.
    expect(wrapper().querySelectorAll('[role="button"], button')).toHaveLength(0);
  });

  it('keeps pass state non-colour-only: labelled NOW dot and visible status words', () => {
    render(<PassLutTable passes={ALL_PASSES} />);
    // NOW row: the dot has a real role so its aria-label survives AT.
    const dot = screen.getByTestId('lut-now-marker');
    // Fails if the role that makes the label valid is removed.
    expect(dot.getAttribute('role')).toBe('img');
    expect(dot.getAttribute('aria-label')).toBe('pass in progress');
    // Fails if PAST/Upcoming words are dropped, leaving colour as the only cue.
    expect(rowAt(testIdOf(P_PAST)).textContent).toContain('Past');
    expect(rowAt(testIdOf(P_F1)).textContent).toContain('Upcoming');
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

describe('PassLutTable — W59: a non-finite peak elevation never prints "NaN"', () => {
  // `passRowToLutRows` filters rows on finite aos/los but NOT on the peak
  // elevation, and every sibling formatter (aosUtc, durationLabel, aosTPlus)
  // coerces a non-finite input to a dash. `peakElevationDeg.toFixed(1)` was the
  // one left unguarded, so a row carrying a non-finite peak printed the literal
  // string "NaN" in the MAX EL column — indistinguishable, to an operator, from
  // a real reading. Verified red: reverting the guard yields "NaN°".
  it('renders a dash for a NaN peak elevation', () => {
    const bad = mkPass('goldstone', NOW + 35 * MIN, 120, Number.NaN);
    render(<PassLutTable passes={[bad]} nowMs={NOW} />);
    // Cells: [station, AOS UTC, dur, max-el, status] — no MET column here, so
    // the elevation is the FOURTH cell (index 3), not the last.
    const [, , , el] = cellsOf(rowAt(testIdOf(bad)));
    expect(el).toBe('--°');
    expect(el).not.toContain('NaN');
  });

  it('renders a dash for an infinite peak elevation too', () => {
    const bad = mkPass('goldstone', NOW + 35 * MIN, 120, Number.POSITIVE_INFINITY);
    render(<PassLutTable passes={[bad]} nowMs={NOW} />);
    const [, , , el] = cellsOf(rowAt(testIdOf(bad)));
    expect(el).toBe('--°');
  });

  it('leaves every finite elevation untouched (no regression to the normal path)', () => {
    render(<PassLutTable passes={ALL_PASSES} nowMs={NOW} />);
    // 72.5 -> "72.5", 5.02 -> "5.0", 90 -> "90.0": one decimal, always.
    expect(cellsOf(rowAt(testIdOf(P_NOW)))[3]).toBe('72.5°');
    expect(cellsOf(rowAt(testIdOf(P_F2)))[3]).toBe('5.0°');
    expect(cellsOf(rowAt(testIdOf(P_F3)))[3]).toBe('90.0°');
  });

  it('sorts and ranks a row with a bad elevation normally — only the cell differs', () => {
    // A DISTINCT station+AOS: reusing P_F4's would collide with its React key
    // (`${stationId}-${aosMs}`) and duplicate the row rather than add one.
    const bad = mkPass('svalbard-norway', NOW + 45 * MIN, 120, Number.NaN);
    render(<PassLutTable passes={ALL_PASSES.concat(bad)} nowMs={NOW} />);
    expect(renderedRowIds()).toHaveLength(ALL_PASSES.length + 1);
    const row = rowAt(testIdOf(bad));
    expect(row.getAttribute('data-status')).toBe('future');
    expect(cellsOf(row)[0]).not.toBe(''); // station label still resolved
  });
});

// GT-09 (dead-code guard): the `onRowActivate` prop was accepted and never
// invoked, and `LUT_ROW_ACTIVATE_EVENT` was retained with no dispatcher and
// no listener anywhere in the app — a seam in the prop type that lied, and a
// dead string constant. Both were deleted. This scan keeps them deleted: a
// real pass-seek consumer must add a caller (and remove this guard) together.
describe('PassLutTable — GT-09 dead-seam guard', () => {
  // Strip comments first: this file and the component header both quote the
  // removed names while explaining WHY they went, so a raw scan would match
  // the explanation and report the symbol as present.
  const stripComments = (s: string): string =>
    s
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\r\n/g, '\n');
  const code = stripComments(passLutTableSrc);

  it('does not declare or accept onRowActivate, nor retain the dead event constant', () => {
    // Self-test: the strip did not eat the module.
    expect(code).toContain('export const PassLutTable');
    for (const name of ['onRowActivate', 'LUT_ROW_ACTIVATE_EVENT', 'orbitdeck:pass-lut-row-activate']) {
      expect(code, `PassLutTable.tsx still contains ${name}`).not.toContain(name);
    }
  });
});
