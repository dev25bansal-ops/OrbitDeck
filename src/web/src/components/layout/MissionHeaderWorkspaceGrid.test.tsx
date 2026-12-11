/**
 * W59 — MissionHeader and WorkspaceGrid: the console shell.
 *
 * WHY THIS SUITE EXISTS. Both had no test importing them. They are the two
 * outermost composition seams of the console: MissionHeader owns the view-mode
 * toggle, the spacecraft selector and the registry-driven tool nav, and
 * WorkspaceGrid decides WHICH panel is on screen. A regression here is not a
 * cosmetic bug — a view toggle that stops switching leaves the operator looking
 * at a stale panel believing it is live.
 *
 * Pinned here:
 *  1. The four view-mode toggles are a single-select group: exactly one reports
 *     `aria-current="page"`, and clicking one moves the selection.
 *  2. The spacecraft `<select>` is labelled and maps its value to onSelectSpacecraft.
 *  3. Every registry nav button renders with an accessible name and opens its modal.
 *  4. The audio mute toggle reflects and reports its state.
 *  5. WorkspaceGrid renders the ground-track map for `groundtrack` and NOT the 3D
 *     viewer, and vice versa.
 *  6. WorkspaceGrid's landmarks are navigable (main + one section per column).
 *
 * The 3D viewer and telemetry dashboard are lazy (PERF-01 code-splitting) and are
 * stubbed here: this suite is about the shell's composition and control state, and
 * mounting WebGL/recharts would measure the wrong thing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import type { SatelliteState } from '../../types/satellite';
import { MissionHeader } from './MissionHeader';
import { WorkspaceGrid } from './WorkspaceGrid';
import { useModalStore } from '../../state/modalStore';

// ── hermetic stubs ─────────────────────────────────────────────────────────
vi.mock('../../services/apiAuth', () => ({
  getApiToken: async () => null,
  getApiTokenExpiresInMs: () => null,
}));
vi.mock('../../hooks/useMissionClock', () => ({
  useMissionClock: () => ({
    phase: 'T-',
    tMinusSeconds: null,
    metSeconds: 0,
    running: false,
    tMinusDisplay: null,
    metDisplay: 'T+00:00:00',
  }),
}));
// The voice I/O button reaches for SpeechRecognition + a mic stream; this suite is
// not about it, and it would otherwise fail to mount in jsdom.
vi.mock('./VoiceIOButton', () => ({ VoiceIOButton: () => <button type="button">voice</button> }));
// Lazy panels: stub the chunk so the shell's composition is what is under test.
vi.mock('../3d/Satellite3DViewerR3F', () => ({
  Satellite3DViewerR3F: () => <div data-testid="viewer-3d" />,
}));
vi.mock('../console/TelemetryDashboard', () => ({
  TelemetryDashboard: () => <div data-testid="telemetry-dashboard" />,
}));
vi.mock('../fdir/FDIRChecklistPanel', () => ({
  FDIRChecklistPanel: () => <div data-testid="fdir-panel" />,
}));
vi.mock('../console/OrbitGroundTrackMap', () => ({
  OrbitGroundTrackMap: () => <div data-testid="ground-track-map" />,
}));
// SPACECRAFT_MODELS drives the selector options; one entry is enough to pin the
// value → model mapping without booting the whole roster.
vi.mock('../../sim/spacecraftModels', () => ({
  SPACECRAFT_MODELS: [
    { id: 'sat-a', name: 'Alpha Sat', category: 'EO' },
    { id: 'sat-b', name: 'Beta Sat', category: 'COM' },
  ],
}));

afterEach(cleanup);
beforeEach(() => useModalStore.setState({ open: {}, debriefForkTimeSec: undefined }));

const satelliteState = {
  spacecraftModel: { id: 'sat-a', name: 'Alpha Sat', category: 'EO' },
  activeGroundStation: {
    name: 'ISTRAC Bengaluru GS-1',
    isInPass: true,
    elevationDeg: 45,
    minElevationDeg: 5,
    passDurationSeconds: 42,
    nextPassInSeconds: -3,
  },
  altitudeKm: 420,
  velocityKmS: 7.6,
  inclinationDeg: 51.6,
} as never;

const scenario = { id: 'sc-1', title: 'Wheel Anomaly' } as never;

function renderHeader(over: Record<string, unknown> = {}) {
  const setViewMode = vi.fn();
  const onSelectSpacecraft = vi.fn();
  const onToggleAudio = vi.fn();
  const utils = render(
    <MissionHeader
      satelliteState={satelliteState}
      viewMode="3d"
      setViewMode={setViewMode}
      isAudioMuted={false}
      onToggleAudio={onToggleAudio}
      onSelectSpacecraft={onSelectSpacecraft}
      {...over}
    />,
  );
  return { ...utils, setViewMode, onSelectSpacecraft, onToggleAudio };
}

describe('MissionHeader — view-mode toggle group', () => {
  it('reports exactly one view mode as current', () => {
    const { container } = renderHeader();
    const viewButtons = Array.from(container.querySelectorAll('button[aria-label^="Switch to"]'));
    expect(viewButtons).toHaveLength(4);
    const currentViews = viewButtons.filter((b) => b.getAttribute('aria-current') === 'page');
    expect(currentViews).toHaveLength(1);
    expect(currentViews[0].textContent).toContain('3D Twin');
    // Toggle semantics are gone from the view group: no view button carries
    // aria-pressed (the audio toggle elsewhere in the header still does).
    const pressedViews = viewButtons.filter((b) => b.hasAttribute('aria-pressed'));
    expect(pressedViews).toHaveLength(0);
  });

  it('clicking a view mode calls setViewMode with that mode', () => {
    const { setViewMode } = renderHeader();
    fireEvent.click(screen.getByText('Ground Track'));
    expect(setViewMode).toHaveBeenCalledWith('groundtrack');
  });

  it('every view toggle has an accessible name (icon-only risk)', () => {
    renderHeader();
    for (const name of [
      /Switch to 3D digital twin view/i,
      /Switch to ground-track map view/i,
      /Switch to MCC console workspace/i,
      /Switch to video wall big-screen mode/i,
    ]) {
      expect(screen.getByRole('button', { name }), `no button named ${name}`).toBeTruthy();
    }
  });

  it('reflects a non-default viewMode', () => {
    const { container } = renderHeader({ viewMode: 'mcc' });
    const current = Array.from(container.querySelectorAll('button[aria-current="page"]'));
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toContain('MCC');
  });
});

describe('MissionHeader — spacecraft selector', () => {
  it('is labelled and reflects the current spacecraft', () => {
    renderHeader();
    const select = screen.getByLabelText('Select spacecraft model') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.value).toBe('sat-a');
    expect(select.options).toHaveLength(2);
  });

  it('maps the chosen value back to the model object', () => {
    const { onSelectSpacecraft } = renderHeader();
    const select = screen.getByLabelText('Select spacecraft model') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'sat-b' } });
    expect(onSelectSpacecraft).toHaveBeenCalledWith({ id: 'sat-b', name: 'Beta Sat', category: 'COM' });
  });
});

describe('MissionHeader — registry nav buttons', () => {
  it('renders a trigger for every header nav group entry, each with a name', () => {
    // These render from the modal registry, so a registry edit that adds a modal
    // without nav metadata would otherwise surface as an unlabelled icon button.
    const { container } = renderHeader();
    // Redesign: tools live behind one menu, so open it before reading the rows.
    // The accessible names are the contract (unchanged); only the container is.
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    const named = Array.from(container.querySelectorAll('[aria-label]')).map((b) =>
      b.getAttribute('aria-label'),
    );
    for (const expected of [
      'Open SARASWATI AI co-pilot',
      'Open NASA-trained ML anomaly monitor',
      'Open real-time ingest feeds',
      'Open PSLV-C59 campaign orchestrator',
      'Open alarm history review',
      'Open space weather monitor',
      'Open flight operations rulebook',
      'Open CCSDS packet visualiser',
      'Open Simulink aerospace architecture viewer',
      'Open multiplayer training room',
      'Open mission theater session replay',
      'Open instructor injection panel',
    ]) {
      expect(named, `nav button missing: ${expected}`).toContain(expected);
    }
  });

  it('a nav button opens its modal through the store', () => {
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open flight operations rulebook' }));
    expect(useModalStore.getState().open.rulebook).toBe(true);
  });

  it('the instructor toggle reports aria-pressed and flips the store flag', () => {
    const { container } = renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    const toggle = container.querySelector('[aria-label="Open instructor injection panel"]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(useModalStore.getState().open.instructor).toBe(true);
  });

  /**
   * I4 — THE PILOT REPORT NEEDS A DURABLE DOOR.
   *
   * Its only entry used to be the cold-entry banner, which (a) is dismissed
   * permanently after one click of its X and (b) never rendered for a deep
   * link. The report is the retrospective half of the product — a pilot reads
   * their own stored, scored runs back — so it belongs in the always-present
   * tools menu, not behind a dismissible strip.
   *
   * Non-vacuity: with the nav entry removed, the menuitem query throws.
   */
  it('offers the pilot report from the tools menu (I4: not banner-dependent)', () => {
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open pilot report' }));
    expect(useModalStore.getState().open.pilot).toBe(true);
  });
});

describe('MissionHeader — the pass/link readout is honest (N8)', () => {
  // The producer (physicsEngine.updateGroundStations) DECREMENTS
  // passDurationSeconds each tick — it is REMAINING pass time, not an elapsed
  // duration. The chip used to render it as a bare "(PASS 192s)", which reads
  // exactly like a duration and flips meaning once it hits zero.
  const inPassState = {
    ...(satelliteState as Partial<SatelliteState>),
    activeGroundStation: {
      name: 'ISTRAC Bengaluru GS-1',
      isInPass: true,
      elevationDeg: 45,
      minElevationDeg: 5,
      passDurationSeconds: 192,
      nextPassInSeconds: -3,
    },
  } as never;

  it('renders passDurationSeconds as REMAINING time, not a bare duration', () => {
    const { container } = renderHeader({ satelliteState: inPassState });
    const text = container.textContent ?? '';
    // Non-vacuity: the station name rendered, so the cluster mounted.
    expect(text).toContain('ISTRAC Bengaluru GS-1');
    // Pre-fix this reads "(PASS 192s)" — visually a duration. RED on that string.
    expect(text).toMatch(/PASS 192s LEFT/);
    expect(text).not.toMatch(/\(PASS 192s\)/);
  });

  it('carries a text link state so colour is not the sole carrier', () => {
    const { container } = renderHeader({ satelliteState: inPassState });
    const text = container.textContent ?? '';
    expect(text).toContain('LINK LIVE');
  });

  it('uses a static pass indicator and switches to a neutral state outside the pass', () => {
    const { container, rerender } = renderHeader({ satelliteState: inPassState });
    const icon = container.querySelector('[data-testid="link-state-icon"]');
    expect(icon?.getAttribute('class')).toContain('text-mcc-nominal');
    expect(icon?.getAttribute('class')).not.toMatch(/animate-/);
    const state = { ...inPassState as SatelliteState, activeGroundStation: { name: 'ISTRAC Bengaluru GS-1', isInPass: false, elevationDeg: 0, minElevationDeg: 5, nextPassInSeconds: 42 } } as SatelliteState;
    rerender(<MissionHeader satelliteState={state} viewMode="groundtrack" setViewMode={vi.fn()} isAudioMuted={true} onToggleAudio={vi.fn()} onSelectSpacecraft={vi.fn()} />);
    expect(container.querySelector('[data-testid="link-state-icon"]')?.getAttribute('class')).toContain('text-mcc-faint');
    expect(container.textContent).toContain('NO LINK');
    expect(container.textContent).toContain('(AOS 42s)');
  });
});

describe('MissionHeader — link claims must follow geometry, not the rehearsal countdown (A2-Ticket-2)', () => {
  // Same defect as the ground-track map: isInPass is countdown-driven, so the
  // header can announce LINK LIVE + "PASS …s LEFT" (+ green icon) while the
  // recomputed elevation is below the station minimum — the exact condition
  // under which the engine's RF carrierLock is (correctly) down.
  const farSideState = {
    ...(satelliteState as Partial<SatelliteState>),
    activeGroundStation: {
      name: 'ISTRAC Bengaluru GS-1',
      isInPass: true, // countdown says in-pass…
      elevationDeg: -42, // …but geometry is below the horizon
      minElevationDeg: 5,
      passDurationSeconds: 192,
      nextPassInSeconds: 0,
    },
  } as never;

  it('does not announce LINK LIVE below the station minimum elevation', () => {
    const { container } = renderHeader({ satelliteState: farSideState });
    const text = container.textContent ?? '';
    // Non-vacuity: the readout cluster mounted.
    expect(text).toContain('ISTRAC Bengaluru GS-1');
    expect(text).not.toContain('LINK LIVE');
    expect(container.querySelector('[data-testid="link-state-icon"]')?.getAttribute('class')).toContain('text-mcc-faint');
  });

  it('still announces LINK LIVE when elevation clears the minimum', () => {
    const overheadState = {
      ...(satelliteState as Partial<SatelliteState>),
      activeGroundStation: {
        name: 'ISTRAC Bengaluru GS-1',
        isInPass: true,
        elevationDeg: 45,
        minElevationDeg: 5,
        passDurationSeconds: 192,
        nextPassInSeconds: 0,
      },
    } as never;
    const { container } = renderHeader({ satelliteState: overheadState });
    expect(container.textContent ?? '').toContain('LINK LIVE');
  });

  it('never renders a NaN-second AOS countdown', () => {
    const nanState = {
      ...(satelliteState as Partial<SatelliteState>),
      activeGroundStation: {
        name: 'ISTRAC Bengaluru GS-1',
        isInPass: false,
        nextPassInSeconds: Number.NaN, // overrideState-only frame
        passDurationSeconds: 0,
      },
    } as never;
    const { container } = renderHeader({ satelliteState: nanState });
    const text = container.textContent ?? '';
    expect(text).toContain('ISTRAC Bengaluru GS-1');
    expect(text).not.toContain('NaNs');
    expect(text).not.toContain('NaN');
  });
});

describe('MissionHeader — wall clock only ticks where it can be seen (I7)', () => {
  /** Install a matchMedia stub reporting the given min-width:1440px answer. */
  function stubMatchMediaWide(wide: boolean): void {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        // Only the 2xl gate query matters to the header; anything else is false.
        matches: query.includes('1440px') ? wide : false,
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

  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
    // The spy wraps window.setInterval for the WHOLE suite; restore it so one
    // case's counted calls cannot leak into the next case's count.
    vi.restoreAllMocks();
  });

  it('arms NO 1 Hz interval while the clock cluster is display-hidden (narrow viewport)', () => {
    // The defect: the UTC/IST interval ran unconditionally while the cluster
    // is `hidden min-[1440px]:flex` — a wake-up every second for spans no one can see
    // (and that the browser never paints). Under a narrow viewport the
    // interval must not be armed at all.
    stubMatchMediaWide(false);
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    renderHeader();

    // The header really rendered (non-vacuity: a broken mount would also have
    // zero intervals).
    expect(screen.getByRole('button', { name: 'OrbitDeck home' })).toBeTruthy();
    const oneHzIntervals = setIntervalSpy.mock.calls.filter(([, delay]) => delay === 1000);
    expect(oneHzIntervals.length).toBe(0);
  });

  it('still arms the 1 Hz interval on a wide viewport where the clocks render', () => {
    // The positive control: same spy, same component — the gate must not be a
    // dead switch that removes the clock everywhere.
    stubMatchMediaWide(true);
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    renderHeader();
    const oneHzIntervals = setIntervalSpy.mock.calls.filter(([, delay]) => delay === 1000);
    expect(oneHzIntervals.length).toBe(1);
  });

  it('ticks the UTC readout on a wide viewport (fake timers, real render path)', () => {
    stubMatchMediaWide(true);
    vi.useFakeTimers();
    try {
      renderHeader();
      // First tick after one second paints a UTC clock string into the strip.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText(/\d{2}:\d{2}:\d{2} UTC/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('MissionHeader — the landing front door carries no flight-only tools (I13)', () => {
  // THE DEFECT: on the landing view the header hid the cockpit-only audio/voice and
  // session controls but still rendered the full flight Tools menu (ML, Campaign,
  // Instructor, …) — thirteen console surfaces offered to a visitor who has not entered
  // the console, while no nav segment reports aria-pressed=true. The menu carries ONLY
  // flight surfaces: `pricing` and `fmeca` are deliberately not in NAV_HEADER (the
  // registry comments say so) — front-door entries live on the landing page itself —
  // so the whole Tools trigger hides on landing. Console views keep the menu
  // accessible; that half is pinned below and by the registry-nav suites above.
  it('renders no Tools trigger on the landing view', () => {
    renderHeader({ viewMode: 'landing' });
    // Non-vacuity: the header itself rendered and the front-door nav is still there.
    expect(screen.getByRole('button', { name: 'OrbitDeck home' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Switch to MCC console workspace/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tools' })).toBeNull();
  });

  it('keeps the public Ground Track route and restores focus into the operational bar', () => {
    function Harness() {
      const [viewMode, setViewMode] = React.useState<React.ComponentProps<typeof MissionHeader>['viewMode']>('landing');
      return <MissionHeader satelliteState={satelliteState} viewMode={viewMode} setViewMode={setViewMode} isAudioMuted={false} onToggleAudio={vi.fn()} onSelectSpacecraft={vi.fn()} />;
    }
    render(<Harness />);
    const name = 'Switch to ground-track map view';
    const initial = screen.getByRole('button', { name });
    fireEvent.click(initial);
    const selected = screen.getByRole('button', { name });
    expect(selected).not.toBe(initial);
    expect(selected.getAttribute('aria-current')).toBe('page');
    expect(document.activeElement).toBe(selected);
  });

  it('renders no flight-only Tools items on the landing view', () => {
    const { container } = renderHeader({ viewMode: 'landing' });
    // Corpus measured first: the header mounted.
    expect(container.querySelectorAll('button').length).toBeGreaterThan(0);

    // Open the menu if a trigger exists — otherwise this case passes vacuously on a
    // CLOSED menu (the rows render only after the trigger is pressed), which is how a
    // "no flight items" assertion could stay green on the very defect it targets.
    // At the pre-fix HEAD the trigger exists, opens, and every row below renders.
    const trigger = screen.queryByRole('button', { name: 'Tools' });
    if (trigger) fireEvent.click(trigger);

    for (const name of [
      'Open NASA-trained ML anomaly monitor',
      'Open PSLV-C59 campaign orchestrator',
      'Open instructor injection panel',
      'Open flight operations rulebook',
      'Open CCSDS packet visualiser',
    ]) {
      expect(screen.queryByRole('menuitem', { name }), `flight tool "${name}" reachable on landing`).toBeNull();
      expect(container.querySelector(`[aria-label="${name}"]`)).toBeNull();
    }
  });

  it('links the operational Tools trigger to the labelled menu it opens', () => {
    renderHeader({ viewMode: 'mcc' });
    const trigger = screen.getByRole('button', { name: 'Tools' });
    expect(trigger.classList.contains('od-control')).toBe(true);
    // Label-in-name: the accessible name is the visible "Tools" text (no override).
    expect(trigger.textContent).toContain('Tools');
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe(screen.getByRole('menu', { name: 'Tools' }).id);
    // …and the full flight menu opens, pilot report included.
    expect(screen.getByRole('menuitem', { name: 'Open pilot report' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Open flight operations rulebook' })).toBeTruthy();
  });
});

describe('MissionHeader — audio mute control', () => {  it('offers unmute and reports muted state', () => {
    renderHeader({ isAudioMuted: true });
    const btn = screen.getByRole('button', { name: 'Unmute audio cues' });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: 'Unmute audio cues' })).toBeTruthy();
  });

  it('calls onToggleAudio when clicked', () => {
    const { onToggleAudio } = renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Mute audio cues' }));
    expect(onToggleAudio).toHaveBeenCalledTimes(1);
  });

  it('handles null or undefined activeGroundStation safely in the header readout', () => {
    expect(() => {
      renderHeader({
        satelliteState: {
          ...satelliteState as Partial<SatelliteState>,
          activeGroundStation: undefined,
        },
      });
    }).not.toThrow();
  });
});

describe('WorkspaceGrid — view composition', () => {
  const baseProps = {
    satelliteState,
    alarms: [],
    selectedComponent: null,
    setSelectedComponent: vi.fn(),
    activeScenario: scenario,
    scenarioRunId: 1,
    onAcknowledgeAlarm: vi.fn(),
    onExecuteCommand: vi.fn(),
    onCompleteScenario: vi.fn(),
    onRestartScenario: vi.fn(),
  };

  it('renders the ground-track map and not the 3D viewer in groundtrack mode', () => {
    render(<WorkspaceGrid {...baseProps} viewMode="groundtrack" />);
    expect(screen.getByTestId('ground-track-map')).toBeTruthy();
    expect(screen.queryByTestId('viewer-3d')).toBeNull();
  });

  it('renders the 3D viewer and not the ground-track map in 3d mode', async () => {
    render(<WorkspaceGrid {...baseProps} viewMode="3d" />);
    // W59: the 3D viewer sits behind a React.lazy Suspense boundary (PERF-01),
    // so its chunk resolves asynchronously — a synchronous query would read the
    // "Initializing 3D Digital Twin…" fallback instead of the panel.
    expect(await screen.findByTestId('viewer-3d')).toBeTruthy();
    expect(screen.queryByTestId('ground-track-map')).toBeNull();
  });

  it('always mounts the telemetry dashboard and the FDIR panel', () => {
    render(<WorkspaceGrid {...baseProps} viewMode="3d" />);
    expect(screen.getByTestId('telemetry-dashboard')).toBeTruthy();
    expect(screen.getByTestId('fdir-panel')).toBeTruthy();
  });

  it('exposes a focusable main landmark so a skip link can reach it', () => {
    const { container } = render(<WorkspaceGrid {...baseProps} viewMode="3d" />);
    const main = container.querySelector<HTMLElement>('main#main-content')!;
    expect(main).not.toBeNull();
    // tabIndex=-1 is what makes the skip link able to move focus INTO main.
    expect(main.getAttribute('tabindex')).toBe('-1');
    main.focus();
    expect(document.activeElement).toBe(main);
  });

  it('re-keys the FDIR panel on scenario change so a run starts clean', () => {
    // The key is `${scenario.id}:${scenarioRunId}` — a restarted scenario must
    // remount the checklist, not leave the previous run's completed steps visible.
    const { container, rerender } = render(<WorkspaceGrid {...baseProps} viewMode="3d" />);
    const first = container.querySelector('[data-testid="fdir-panel"]');
    rerender(<WorkspaceGrid {...baseProps} viewMode="3d" scenarioRunId={2} />);
    const second = container.querySelector('[data-testid="fdir-panel"]');
    // A remount yields a fresh DOM node; a no-op key would reuse the element.
    expect(first === second).toBe(false);
  });

  it('handles null or undefined activeScenario gracefully without crashing', () => {
    expect(() => {
      render(<WorkspaceGrid {...baseProps} activeScenario={undefined as never} viewMode="3d" />);
    }).not.toThrow();
    expect(screen.getByText(/no active scenario/i)).toBeTruthy();
  });

  it('handles null or undefined alarms gracefully', () => {
    expect(() => {
      render(<WorkspaceGrid {...baseProps} alarms={undefined as never} viewMode="3d" />);
    }).not.toThrow();
  });

  it('exposes labelled region landmarks for all grid columns and main workspace', () => {
    const { container } = render(<WorkspaceGrid {...baseProps} viewMode="3d" />);
    const main = screen.getByRole('main', { name: /mission console workspace/i });
    expect(main).not.toBeNull();
    const sections = container.querySelectorAll('section[aria-label]');
    expect(sections).toHaveLength(3);
    expect(screen.getByRole('region', { name: /3d digital twin viewport/i })).toBeTruthy();
    expect(screen.getByRole('region', { name: /telemetry and alarms dashboard/i })).toBeTruthy();
    expect(screen.getByRole('region', { name: /fdir checklist and procedures/i })).toBeTruthy();
  });

  it('switches viewport section label to ground-track map in groundtrack mode', () => {
    render(<WorkspaceGrid {...baseProps} viewMode="groundtrack" />);
    expect(screen.getByRole('region', { name: /orbit ground track map/i })).toBeTruthy();
  });
});