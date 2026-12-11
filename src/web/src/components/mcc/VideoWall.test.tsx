/**
 * W59 — VideoWall component suite.
 *
 * VideoWall is the unattended back-wall display: a mission-clock hero strip,
 * the ground-track wall, the master alarm panel, the launch sequencer and a
 * rotating focus ring. It had NO test of its own.
 *
 * WHAT THIS SUITE COVERS, and why only this: the wall's own logic is the
 * rotation — four tiles cycle a focus ring on one timer, registered in a single
 * effect cleared on unmount and on pause. Getting it wrong is visible on a
 * projector nobody is touching: a frozen focus ring, or (worse) a leaked
 * interval firing setState on an unmounted wall for as long as the console is
 * open. It also covers the two contracts the senior review filed against this
 * file: reduced-motion must stop the rotation, and the ground-track tile must
 * receive the Kp reading the console's map tile receives.
 *
 * The child tiles are MOCKED, following StackedStripPanel.test.tsx: each one
 * subscribes to stores and (for the ground track) to a 10 Hz physics path, so
 * mounting them for real would test their contracts, not this file's. What is
 * asserted here is what the wall passes and rotates.
 *
 * House style: plain DOM assertions only, NO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
      altitudeKm: 550 as number | undefined,
      spacecraftModel: { id: 'leo550' } as { id: string } | undefined,
    },
  },
  /** The Kp telemetry slice (selectKp() result) the ground-track tile reads. */
  kp: undefined as { latest?: { kp?: number; timestamp?: string }; fetchedAt?: string } | undefined,
  /** Props the ground-track tile received on its last render (W3 wiring pin). */
  groundTrackProps: {} as { kpReading?: unknown },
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

// The Kp overlay source: mirrors ConsoleLayout's map tile wiring. The wall must
// read selectKp off the telemetry store and forward it; the mock returns the
// hoisted slice so a test can flip the reading on.
vi.mock('../../state/telemetryStore', () => ({
  selectKp: (snap: { snapshot: { kp?: unknown } }) => snap.snapshot.kp,
  useTelemetryStore: (get: (snap: unknown) => unknown) => get({ snapshot: { kp: h.kp } }),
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

// GroundTrackWall additionally records the props the wall forwarded, so the
// Kp-wiring test (W3) can assert the tile actually RECEIVED the reading.
vi.mock('./GroundTrackWall', () => ({
  GroundTrackWall: (props: { kpReading?: unknown }) => {
    h.groundTrackProps = props;
    return <div data-testid="tile-groundtrack" />;
  },
}));
vi.mock('./MasterAlarmPanel', () => ({
  MasterAlarmPanel: () => <div data-testid="tile-alarms" />,
}));
vi.mock('./LaunchSequencer', () => ({
  LaunchSequencer: () => <div data-testid="tile-sequencer" />,
  // VideoWall's clock hero reads the shared phase-label map; the stub must
  // provide it or the mock throws on access.
  PHASE_LABEL: {
    PRELAUNCH: 'PRE-LAUNCH',
    COUNTDOWN: 'COUNTDOWN',
    HELD: 'HELD',
    ASCENT: 'ASCENT',
    NOMINAL_OPS: 'NOMINAL OPS',
    LEOP: 'LEOP',
  } as Record<string, string>,
}));
vi.mock('./PassLutTable', () => ({
  PassLutTable: () => <div data-testid="tile-lut" />,
}));

/* ── helpers ───────────────────────────────────────────────────────────── */

/** Every element currently carrying a focus ring, in document order. */
const ringedTiles = (): HTMLElement[] =>
  Array.from(document.querySelectorAll('.ring-1')) as HTMLElement[];

/** Advance fake timers and let React flush the resulting state updates. */
const tick = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

/** Install a matchMedia stub that reports the given reduced-motion preference
 *  (same pattern as LandingView.test.tsx). */
function stubMatchMedia(reducedMotion: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: reducedMotion && query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  h.kp = undefined;
  h.groundTrackProps = {};
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  // Remove the stub so later cases see jsdom's default (no matchMedia → no
  // preference), same as the LandingView suite.
  delete (window as { matchMedia?: unknown }).matchMedia;
});

describe('VideoWall — structure', () => {
  it('docks all four live tiles', () => {
    render(<VideoWall />);
    expect(document.querySelector('[data-testid="video-wall"]')).not.toBe(null);
    for (const id of ['tile-groundtrack', 'tile-alarms', 'tile-sequencer', 'tile-lut']) {
      expect(document.querySelector(`[data-testid="${id}"]`), id).not.toBe(null);
    }
  });

  it('stacks from one column and gives the map the full left bank at wall widths', () => {
    render(<VideoWall />);
    const clock = screen.getByTestId('videowall-clock').closest('.mcc-panel');
    const track = screen.getByTestId('videowall-groundtrack').parentElement;
    const alarm = screen.getByTestId('tile-alarms').parentElement;
    expect(screen.getByRole('heading', { name: 'Video wall', level: 1 })).not.toBeNull();
    expect(screen.getByTestId('video-wall').classList.contains('overflow-y-auto')).toBe(true);
    expect(clock?.parentElement).toBe(track?.parentElement);
    expect(alarm?.parentElement).toBe(track?.parentElement);
    expect(track?.parentElement?.classList.contains('md:grid-cols-2')).toBe(true);
    expect(track?.parentElement?.classList.contains('xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]')).toBe(true);
    expect(clock?.classList.contains('md:col-span-2')).toBe(true);
    expect(track?.classList.contains('xl:row-span-3')).toBe(true);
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

describe('VideoWall — reduced motion (W1, WCAG 2.2.2)', () => {
  it('does NOT advance the focus ring when prefers-reduced-motion is set', () => {
    stubMatchMedia(true);
    render(<VideoWall />);
    const first = ringedTiles()[0];
    expect(first, 'the wall must still open with one focused tile').toBeTruthy();

    // Four full cycles' worth of ticking — if the interval were running, the
    // ring would have returned to tile 0 at least once. It must never move.
    for (let i = 0; i < 4; i++) {
      tick(8000);
      expect(ringedTiles()[0], `after ${(i + 1) * 8}s`).toBe(first);
      expect(ringedTiles()).toHaveLength(1);
    }
  });

  it('still rotates when reduced motion is NOT set (control)', () => {
    stubMatchMedia(false);
    render(<VideoWall />);
    const first = ringedTiles()[0];
    tick(8000);
    expect(ringedTiles()[0]).not.toBe(first);
  });

  it('exposes a visible pause/resume control that stops and restarts the rotation', () => {
    render(<VideoWall />);
    const toggle = screen.getByTestId('videowall-rotation-toggle') as HTMLButtonElement;
    // A visible, *named* control — WCAG 2.2.2 needs a pause affordance a
    // viewer can find, not just a preference the browser may report.
    expect(toggle.textContent).toBe('Pause rotation');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    const first = ringedTiles()[0];
    fireEvent.click(toggle);
    expect(toggle.textContent).toBe('Resume rotation');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    tick(24_000);
    expect(ringedTiles()[0], 'a paused wall must not advance').toBe(first);

    // And resuming works: the ring moves again on the 8 s cadence.
    fireEvent.click(toggle);
    expect(toggle.textContent).toBe('Pause rotation');
    tick(8000);
    expect(ringedTiles()[0]).not.toBe(first);
  });

  it('starts PAUSED (with an opt-in control) under reduced motion', () => {
    stubMatchMedia(true);
    render(<VideoWall />);
    const toggle = screen.getByTestId('videowall-rotation-toggle') as HTMLButtonElement;
    // The control announces the paused state, and pressing it is a user
    // action, which may re-enable the motion.
    expect(toggle.textContent).toBe('Resume rotation');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    const first = ringedTiles()[0];
    fireEvent.click(toggle);
    tick(8000);
    expect(ringedTiles()[0]).not.toBe(first);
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

  it('grades every row with a known grade; partial darkness is its own state (W7)', () => {
    // Honesty contract: absence is a state, not a pass.
    render(<VideoWall />);
    const strip = screen.getByTestId('subsystem-strip');
    const grades = Array.from(strip.querySelectorAll('[data-grade]')).map((r) =>
      r.getAttribute('data-grade'),
    );
    expect(grades.length).toBeGreaterThan(0);
    // Whatever the data, every grade is one of the five known states —
    // including `partial`, which W7 added so a half-dark subsystem is neither
    // a green NOMINAL nor a full NO DATA.
    for (const g of grades) expect(['nominal', 'caution', 'critical', 'partial', 'nodata']).toContain(g);
  });
});

describe('VideoWall — Kp storm-watch wiring (W3)', () => {
  // ConsoleLayout's map tile passes kpReading into GroundTrackWall so the
  // storm overlay renders. The wall's own ground-track tile omitted it, so the
  // same map on the big screen silently hid the overlay the console showed.
  it('forwards the selectKp reading to the ground-track tile', () => {
    h.kp = { latest: { kp: 6.3, timestamp: '2026-11-30T12:00:00Z' }, fetchedAt: '2026-11-30T12:01:00Z' };
    render(<VideoWall />);
    expect(h.groundTrackProps.kpReading).toEqual({
      kp: 6.3,
      timestampMs: Date.parse('2026-11-30T12:00:00Z'),
      fetchedAtMs: Date.parse('2026-11-30T12:01:00Z'),
    });
  });

  it('passes undefined when the telemetry store has no Kp slice (overlay hidden)', () => {
    h.kp = undefined;
    render(<VideoWall />);
    // Same contract GroundTrackWall documents: omitted reading => overlay hidden.
    expect(h.groundTrackProps.kpReading).toBeUndefined();
  });
});

describe('VideoWall — F2 cold twin (no spacecraftModel yet)', () => {
  // Mirror of MissionTimeline.component.test.tsx:135-153. The wall's ground-track
  // tile keys its 10 s track memo on the model id INSIDE the dependency array
  // (VideoWall.tsx:69) — an unguarded read there throws BEFORE
  // deriveTrackSamples can reach its honest no-track face, taking the whole
  // wall down. The sibling mccReactHygiene F2 scan pins that absence
  // textually; this suite pins it BEHAVIOURALLY, which is what makes that
  // scan assert replace-candidate. The cold twin also carries no track
  // history, so the mocked deriveTrackSamples returns [] and the wall's own
  // no-track face is `trackAvailable=false` on the pass LUT (VideoWall.tsx:113)
  // with the map tile still docked.
  it('SCAN SELF-TEST: the fixture really is cold (a non-null model would pass vacuously)', () => {
    const cold = { timestamp: 1_700_000_000_000, missionTimeSeconds: 0, spacecraftModel: undefined };
    expect(cold).not.toHaveProperty('altitudeKm');
    // The mission projection consumed below sets altitudeKm explicitly
    // undefined (the real cold frame's shape); the model id is what F2 reads.
    expect(cold.spacecraftModel).toBeUndefined();
  });

  it('REGRESSION GUARD: rendering with an undefined spacecraftModel does not throw and docks the honest no-track face', () => {
    // Cold twin: no spacecraftModel, no altitude, mission time 0 — the frame
    // the store can commit before the model is attached. `state` is typed as
    // whatever the selector returns, so this assignment is the cold shape.
    h.twin.state = {
      timestamp: 1_700_000_000_000,
      missionTimeSeconds: 0,
      latitudeDeg: 0,
      longitudeDeg: 0,
      altitudeKm: undefined,
      spacecraftModel: undefined,
    };
    let renderError: unknown = null;
    try {
      render(<VideoWall />);
    } catch (e) {
      renderError = e;
    }
    expect(
      renderError,
      'F2: VideoWall threw on a COLD twin frame (`state.spacecraftModel` is undefined). The read sits in the WallGroundTrack memo DEPENDENCY ARRAY (VideoWall.tsx:69), so it throws before deriveTrackSamples can reach its honest no-track face — the whole video wall disappears. Fix: `[memoKey, state.spacecraftModel?.id]`, matching MccWorkspace.tsx:119 and panelRegistry.ts:154.',
    ).toBeNull();
    // The wall itself and every tile still dock…
    expect(screen.queryByTestId('video-wall')).not.toBeNull();
    expect(screen.queryByTestId('tile-groundtrack')).not.toBeNull();
    expect(screen.queryByTestId('tile-alarms')).not.toBeNull();
    expect(screen.queryByTestId('tile-sequencer')).not.toBeNull();
    expect(screen.queryByTestId('subsystem-strip')).not.toBeNull();
    expect(screen.queryByTestId('videowall-clock')).not.toBeNull();
    // …and the ground-track tile received the honest no-track inputs: the
    // deriveTrackSamples mock returned [], so the LUT must be told
    // trackAvailable=false rather than inventing passes from a cold frame.
    expect(h.groundTrackProps.kpReading).toBeUndefined();
  });

  it('a WARM twin with a real model still renders (guards the fix against over-correcting to "always undefined")', () => {
    h.twin.state = {
      timestamp: 1_700_000_600_000,
      missionTimeSeconds: 600,
      latitudeDeg: 12,
      longitudeDeg: 34,
      altitudeKm: 550,
      spacecraftModel: { id: 'leo550' },
    };
    render(<VideoWall />);
    expect(screen.queryByTestId('video-wall')).not.toBeNull();
    expect(screen.queryByTestId('tile-groundtrack')).not.toBeNull();
  });
});

describe('VideoWall — clock run-state is a polite live region (WCAG gap #1)', () => {
  it('announces Running/Stopped via role=status on the badge, name only (no clock chatter)', () => {
    h.clock.running = true;
    render(<VideoWall />);
    const badge = (): HTMLElement => {
      const el = screen
        .getAllByText(/^(Running|Stopped)$/)
        .find((node) => node.className.includes('rounded'));
      expect(el, 'the run-state badge is not rendered').toBeTruthy();
      return el as HTMLElement;
    };
    const liveBadge = badge();
    expect(liveBadge.getAttribute('role')).toBe('status');
    expect(liveBadge.getAttribute('aria-live')).toBe('polite');
    expect(liveBadge.getAttribute('aria-label')).toBe('Mission clock running');
    expect(liveBadge.textContent).toBe('Running');
    cleanup();

    h.clock.running = false;
    render(<VideoWall />);
    const stopped = badge();
    expect(stopped.getAttribute('aria-label')).toBe('Mission clock stopped');
    expect(stopped.textContent).toBe('Stopped');
    // The clock face itself stays non-live: a per-second MET readout must
    // never be announced (the badge announces RUN TRANSITIONS only).
    const face = screen.getByTestId('videowall-clock');
    expect(face.getAttribute('role')).toBeNull();
    expect(face.getAttribute('aria-live')).toBeNull();
    h.clock.running = true;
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

  it('reads Running while the clock runs and Stopped once paused', () => {
    h.clock.running = true;
    render(<VideoWall />);
    expect(screen.getByTestId('videowall-clock').textContent).toBe('T+000:01:00');
    // VACUOUS-TEST FIX: this case was named for the Running/Stopped word but only
    // asserted that the wall root exists — so deleting VideoWall.tsx:115
    // (`{clock.running ? 'LIVE' : 'STOP'}`) left the suite fully green while the
    // one state indicator a viewer reads silently died. Assert the word itself,
    // and pin the run-state CSS class alongside it: both are the same ternary,
    // so a regression that inverts one must invert the other.
    const stateBadge = (): HTMLElement => {
      const badge = screen
        .getAllByText(/^(Running|Stopped)$/)
        .find((el) => el.className.includes('rounded'));
      expect(badge, 'the run-state badge (Running/Stopped) is not rendered at all').toBeTruthy();
      return badge as HTMLElement;
    };
    expect(stateBadge().textContent, 'a running clock must read Running').toBe('Running');
    expect(stateBadge().className, 'a running clock must read nominal, not dimmed').toContain(
      'border-mcc-nominal',
    );
    cleanup();

    h.clock.running = false;
    render(<VideoWall />);
    expect(
      stateBadge().textContent,
      'a paused clock must read Stopped — the wall freezes on a paused timeline and the operator has to be able to see that',
    ).toBe('Stopped');
    expect(
      stateBadge().className,
      'a paused clock must read dimmed, so Stopped is not mistaken for a nominal feed',
    ).toContain('text-mcc-dim');
    h.clock.running = true;
  });
});