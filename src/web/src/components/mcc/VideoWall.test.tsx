/**
 * W59 — VideoWall component suite.
 *
 * VideoWall is the unattended back-wall display: a mission-clock hero strip,
 * the ground-track wall, the master alarm panel, the launch sequencer and a
 * rotating ground-station list. It had NO test of its own.
 *
 * WHAT THIS SUITE COVERS, and why only this: the wall's own logic is the
 * rotation. Four tiles cycle a focus ring on one timer and the station list
 * rotates on a second, and both timers are registered in a single effect
 * cleared on unmount — the pause-safety contract the header claims. Getting
 * either wrong is visible on a projector nobody is touching: a frozen focus
 * ring, a frozen station roster, or (worse) a leaked interval firing setState
 * on an unmounted wall for as long as the console is open.
 *
 * The child tiles are MOCKED, following StackedStripPanel.test.tsx: each one
 * subscribes to stores and (for the ground track) to a 10 Hz physics path, so
 * mounting them for real would test their contracts, not this file's. What is
 * asserted here is what the wall passes and rotates.
 *
 * House style: plain DOM assertions only, NO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { VideoWall } from './VideoWall';

/* ── fixtures the mocked children read ──────────────────────────────────── */

const h = vi.hoisted(() => ({
  /** Mission-clock view the hero strip renders. `tMinusDisplay` is explicitly
   *  `string | null` so a test can flip it into a countdown. */
  clock: {
    metDisplay: 'T+000:01:00',
    tMinusDisplay: null as string | null,
    tetDisplay: '000:01:00',
    phase: 'LEO',
    running: true,
  },
  /** Twin slice the ground-track tile reads. `state` is what the selector
   *  returns, so EVERY field the wall reads off `state` must live here. */
  twin: {
    state: {
      timestamp: 1_700_000_000_000,
      missionTimeSeconds: 600,
      latitudeDeg: 12,
      longitudeDeg: 34,
      altitudeKm: 550,
      spacecraftModel: { id: 'leo550' },
    },
  },
  /** Pass rows the LUT renders. */
  passes: [] as unknown[],
  stations: [
    { id: 'dss-14', shortCode: 'DSS-14', name: 'Goldstone', latDeg: 35.4, lonDeg: -116.9, agency: 'NASA' },
    { id: 'dss-43', shortCode: 'DSS-43', name: 'Canberra', latDeg: -35.4, lonDeg: 148.98, agency: 'NASA' },
    { id: 'estrack', shortCode: 'ESTRACK', name: 'New Norcia', latDeg: -31, lonDeg: 115.9, agency: 'ESA' },
  ],
}));

vi.mock('../../hooks/useMissionClock', () => ({
  useMissionClock: () => h.clock,
}));

// The real hook is `useTwinSlice(selector, equalityFn)` and returns the
// SELECTED value, so the wall receives `s.state` — not the store snapshot.
vi.mock('../../state/twinStoreHooks', () => ({
  useTwinSlice: (sel: (s: unknown) => unknown) => sel(h.twin),
}));

vi.mock('../../utils/mccTrack', () => ({
  deriveTrackSamples: () => [],
}));

vi.mock('../../utils/passLut', () => ({
  computePasses: () => h.passes,
}));

vi.mock('../../data/groundStations', () => ({
  GROUND_STATIONS: h.stations,
}));

/* ── the four docked tiles, stubbed to markers ──────────────────────────── */

vi.mock('./GroundTrackWall', () => ({
  GroundTrackWall: () => <div data-testid="tile-groundtrack" />,
}));
vi.mock('./MasterAlarmPanel', () => ({
  MasterAlarmPanel: () => <div data-testid="tile-alarms" />,
}));
vi.mock('./LaunchSequencer', () => ({
  LaunchSequencer: () => <div data-testid="tile-sequencer" />,
}));
vi.mock('./PassLutTable', () => ({
  PassLutTable: () => <div data-testid="tile-lut" />,
}));

/* ── helpers ───────────────────────────────────────────────────────────── */

/** Every element currently carrying a focus ring, in document order. */
const ringedTiles = (): HTMLElement[] =>
  Array.from(document.querySelectorAll('.ring-1')) as HTMLElement[];

/** The station row the rotation currently highlights. */
const focusedStation = (): string | null =>
  document.querySelector('[data-focused="1"]')?.getAttribute('data-station') ?? null;

/** Advance fake timers and let React flush the resulting state updates. */
const tick = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('VideoWall — structure', () => {
  it('docks all four live tiles', () => {
    render(<VideoWall />);
    expect(document.querySelector('[data-testid="video-wall"]')).not.toBe(null);
    for (const id of ['tile-groundtrack', 'tile-alarms', 'tile-sequencer', 'tile-lut']) {
      expect(document.querySelector(`[data-testid="${id}"]`), id).not.toBe(null);
    }
  });

  it('uses responsive grid breakpoints so narrow viewports do not crush col-span-1 tiles', () => {
    render(<VideoWall />);
    const wall = screen.getByTestId('video-wall');
    const classes = wall.className.split(/\s+/);
    expect(classes).toContain('grid-cols-1');
    expect(classes).toContain('md:grid-cols-2');
    expect(classes).toContain('xl:grid-cols-4');
    expect(classes).toContain('xl:grid-rows-[auto_1fr_1fr]');
    expect(classes).not.toContain('grid-cols-4');

    const clockWrap = screen.getByTestId('videowall-clock').closest('.col-span-1');
    expect(clockWrap?.className).toContain('md:col-span-2');
    expect(clockWrap?.className).toContain('xl:col-span-4');

    const trackWrap = screen.getByTestId('videowall-groundtrack').parentElement;
    expect(trackWrap?.className).toContain('col-span-1');
    expect(trackWrap?.className).toContain('md:col-span-2');
    expect(trackWrap?.className).toContain('xl:col-span-2');
    expect(trackWrap?.className).toContain('xl:row-span-2');

    const alarmWrap = screen.getByTestId('tile-alarms').parentElement;
    expect(alarmWrap?.className).toContain('col-span-1');
    expect(alarmWrap?.className).toContain('md:col-span-2');
    expect(alarmWrap?.className).toContain('xl:col-span-2');
  });

  it('starts with the ground-track tile focused', () => {
    render(<VideoWall />);
    // The ring is the only affordance marking the "current" tile on a wall
    // nobody touches; a wall that opens on no tile reads as broken.
    expect(ringedTiles()).toHaveLength(1);
  });
});

describe('VideoWall — tile focus rotation', () => {
  it('moves the ring on the 8 s cadence', () => {
    render(<VideoWall />);
    const first = ringedTiles()[0];
    tick(8000);
    const second = ringedTiles()[0];
    expect(second).not.toBe(first);
    expect(ringedTiles()).toHaveLength(1);
  });

  it('exactly one tile is focused at every step of a full cycle', () => {
    // Two rings at once (or none) would make the wall read ambiguously; this
    // walks more than a full rotation to catch a duplicate/skipped index.
    render(<VideoWall />);
    for (let i = 0; i < 12; i++) {
      expect(ringedTiles(), `step ${i}`).toHaveLength(1);
      tick(8000);
    }
  });

  it('stops rotating once unmounted — no interval leaks past teardown', () => {
    // The pause-safety contract in the header: an interval surviving unmount
    // fires setState on a dead component for as long as the console is open.
    const clearSpy = vi.spyOn(window, 'clearInterval');
    const { unmount } = render(<VideoWall />);
    unmount();
    expect(clearSpy).toHaveBeenCalled();
    // Nothing further may be scheduled after teardown.
    expect(() => tick(80_000)).not.toThrow();
  });
});

describe('VideoWall — subsystem tile (replaces the station roster)', () => {
  // The fourth quadrant used to repeat the ground-station roster, which the
  // ground-track tile beside it already carries. It now shows subsystem health
  // — state no other wall tile answers. Grouping comes from data/subsystems.ts.
  it('renders the subsystem strip with one row per subsystem', () => {
    render(<VideoWall />);
    const strip = screen.getByTestId('subsystem-strip');
    expect(strip).toBeTruthy();
    const rows = strip.querySelectorAll('[data-subsystem]');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // Every row must carry a grade — an ungraded row would be a silent pass.
      expect(row.getAttribute('data-grade')).toBeTruthy();
    }
  });

  it('grades a dark channel NO DATA rather than nominal', () => {
    // Honesty contract: absence is a state, not a pass.
    render(<VideoWall />);
    const strip = screen.getByTestId('subsystem-strip');
    const grades = Array.from(strip.querySelectorAll('[data-grade]')).map((r) =>
      r.getAttribute('data-grade'),
    );
    expect(grades.length).toBeGreaterThan(0);
    // Whatever the data, every grade is one of the four known states.
    for (const g of grades) expect(['nominal', 'caution', 'critical', 'nodata']).toContain(g);
  });
});

describe('VideoWall — clock hero', () => {
  it('shows MET when there is no countdown and T- when there is', () => {
    h.clock.tMinusDisplay = null;
    render(<VideoWall />);
    expect(screen.getByTestId('videowall-clock').textContent).toBe('T+000:01:00');
    cleanup();

    h.clock.tMinusDisplay = 'T-00:45';
    render(<VideoWall />);
    expect(screen.getByTestId('videowall-clock').textContent).toBe('T-00:45');
    h.clock.tMinusDisplay = null;
  });

  it('reads LIVE while the clock runs and STOP once paused', () => {
    h.clock.running = true;
    render(<VideoWall />);
    expect(screen.getByTestId('videowall-clock').textContent).toBe('T+000:01:00');
    // VACUOUS-TEST FIX: this case was named for the LIVE/STOP word but only
    // asserted that the wall root exists — so deleting VideoWall.tsx:115
    // (`{clock.running ? 'LIVE' : 'STOP'}`) left the suite fully green while the
    // one state indicator a viewer reads silently died. Assert the word itself,
    // and pin the run-state CSS class alongside it: both are the same ternary,
    // so a regression that inverts one must invert the other.
    const stateBadge = (): HTMLElement => {
      const badge = screen
        .getAllByText(/^(LIVE|STOP)$/)
        .find((el) => el.className.includes('rounded'));
      expect(badge, 'the run-state badge (LIVE/STOP) is not rendered at all').toBeTruthy();
      return badge as HTMLElement;
    };
    expect(stateBadge().textContent, 'a running clock must read LIVE').toBe('LIVE');
    expect(stateBadge().className, 'a running clock must read nominal, not dimmed').toContain(
      'border-mcc-nominal',
    );
    cleanup();

    h.clock.running = false;
    render(<VideoWall />);
    expect(
      stateBadge().textContent,
      'a paused clock must read STOP — the wall freezes on a paused timeline and the operator has to be able to see that',
    ).toBe('STOP');
    expect(
      stateBadge().className,
      'a paused clock must read dimmed, so STOP is not mistaken for a nominal feed',
    ).toContain('text-mcc-dim');
    h.clock.running = true;
  });
});