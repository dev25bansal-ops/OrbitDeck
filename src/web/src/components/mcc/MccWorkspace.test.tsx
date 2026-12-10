/**
 * W59 (2026-10-05): MccWorkspace suite — the MCC shell's OWN decisions.
 *
 * MccWorkspace is a large composition root: tab bar, seat badges, docked ⇄
 * floating toggle, tablist keyboard contract, the track memo that feeds the
 * docked MissionTimeline, and the panel-registry handoff. Every heavy child
 * (ConsoleLayout, LaunchSequencer, GoNoGoPoll, MissionTimeline, VoiceLoop,
 * WindowManagerShell) is stubbed with a marker element so this suite measures
 * only what MccWorkspace decides, mirroring ConsoleLayout.test.tsx's policy.
 *
 * BUG-COLD-TWIN (regression, fixed here): the track memo's dependency array
 * read `trackState.spacecraftModel.id` UNGUARDED. That read happens during
 * render, BEFORE the memo body — so a COLD twin (one that has committed a
 * frame before its spacecraft model exists, exactly the K3-28 incident that
 * was fixed in panelRegistry.ts:154) threw a TypeError and took the WHOLE
 * workspace down — tab bar, seat roster, docked console and all — instead of
 * letting the timeline reach its own honest no-track face. panelRegistry
 * already guards the identical read; this suite pins that the workspace does
 * too, so the two cannot drift.
 *
 * House gate policy (mirrors ConsoleLayout.test.tsx): plain DOM assertions,
 * zero jest-dom matchers.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SatelliteState } from '../../types/satellite';
import type { ConsolePositionId } from './consolePositions';
import { CONSOLE_POSITION_IDS, CONSOLE_POSITIONS } from './consolePositions';
import { getActiveConsolePosition } from './panelRegistry';

// ── harness: mocked heavy children + twin store ─────────────────────────────

interface TrackProps {
  trackSamples?: { tMs: number; latDeg: number; lonDeg: number }[];
}

const h = vi.hoisted(() => ({
  /** The twin state every useTwinSlice consumer sees. */
  snap: {
    state: undefined as unknown as SatelliteState,
    history: [] as unknown[],
  },
  timelineProps: undefined as TrackProps | undefined,
  consoleLayoutProps: undefined as { position?: string } | undefined,
  wmShellProps: undefined as { positionId?: string } | undefined,
}));

vi.mock('../../state/twinStoreHooks', () => ({
  useTwinSlice: (getSlice: (snap: typeof h.snap) => unknown): unknown => getSlice(h.snap),
  useTwinTicker: (): void => {},
}));

vi.mock('../../hooks/useSeatOccupancy', () => ({
  useSeatOccupancy: () => ({
    seats: {
      FLIGHT: { seat: 'FLIGHT', occupant: 'CDR Okonkwo', isMe: true },
      EPS: { seat: 'EPS', occupant: 'FLIGHT OFFICER Rao', isMe: false },
    },
    // Overflow is a SeatMember[] (operatorId + displayName), NOT a string[] —
    // occupantLabel reads those fields, so a bare string renders as ''.
    overflow: [
      { operatorId: 'op-rivera', displayName: 'SPEC OPS Rivera' },
      { operatorId: 'op-lindqvist', displayName: 'CAPCOM Lindqvist' },
    ],
    overflowCount: 2,
  }),
}));

vi.mock('./ConsoleLayout', () => ({
  ConsoleLayout: (props: { position?: string }) => {
    h.consoleLayoutProps = props;
    return React.createElement('div', { 'data-testid': 'console-layout-stub' });
  },
  // MccWorkspace renders the shared loading tile as its window-mode Suspense
  // fallback; the stub must provide it or the mock throws on access.
  TileFallback: (props: { title: string }) =>
    React.createElement('div', { 'data-testid': 'tile-fallback-stub' }, `Loading ${props.title}…`),
}));

vi.mock('./LaunchSequencer', () => ({
  LaunchSequencer: () => React.createElement('div', { 'data-testid': 'launch-seq-stub' }),
}));

vi.mock('./GoNoGoPoll', () => ({
  GoNoGoPoll: () => React.createElement('div', { 'data-testid': 'gonogo-stub' }),
}));

vi.mock('./MissionTimeline', () => ({
  MissionTimeline: (props: TrackProps) => {
    h.timelineProps = props;
    return React.createElement('div', { 'data-testid': 'timeline-stub' });
  },
}));

vi.mock('./VoiceLoop', () => ({
  VoiceLoop: () => React.createElement('div', { 'data-testid': 'voice-stub' }),
}));

vi.mock('./WindowManagerShell', () => ({
  WindowManagerShell: (props: { positionId?: string }) => {
    h.wmShellProps = props;
    return React.createElement('div', { 'data-testid': 'wm-shell-stub' });
  },
}));

import { MccWorkspace } from './MccWorkspace';

// ── fixtures ────────────────────────────────────────────────────────────────

/** A twin frame with every field MccWorkspace's own code reads.
 *  W59: `inclinationDeg` + `orbitalPeriodMin` are load-bearing here —
 *  deriveTrackSamples' model path feeds them to groundTrackLatitudeDeg, and
 *  a MISSING period makes asin(NaN) emit NaN latitudes. A fixture that only
 *  carries the fields the workspace reads directly would read as a NaN bug in
 *  the sampler. */
const makeState = (over: Partial<SatelliteState> = {}): SatelliteState =>
  ({
    timestamp: 1_700_000_000_000,
    missionTimeSeconds: 1_234.5,
    spacecraftModel: { id: 'm3-test-bus' },
    latitudeDeg: 12.97,
    longitudeDeg: 77.59,
    altitudeKm: 550,
    inclinationDeg: 28.5,
    orbitalPeriodMin: 95.2,
    ...over,
  }) as unknown as SatelliteState;

let onPosition: (p: ConsolePositionId) => void;

const mount = (position: ConsolePositionId = 'FLIGHT'): ReturnType<typeof render> =>
  render(React.createElement(MccWorkspace, { position, onPosition }));

beforeEach(() => {
  h.snap.state = makeState();
  h.snap.history = [];
  h.timelineProps = undefined;
  h.consoleLayoutProps = undefined;
  h.wmShellProps = undefined;
  window.localStorage.clear();
  onPosition = vi.fn();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

// ── roster → DOM ────────────────────────────────────────────────────────────

describe('MccWorkspace — console tab bar', () => {
  it('renders one tab per console position, in roster order, all with the tab role', () => {
    mount();
    const tabs = Array.from(
      screen.getByRole('tablist').querySelectorAll('[role="tab"]'),
    );
    expect(tabs).toHaveLength(CONSOLE_POSITIONS.length);
    expect(tabs.map((t) => t.getAttribute('data-testid'))).toEqual(
      CONSOLE_POSITION_IDS.map((id) => `console-tab-${id}`),
    );
  });

  it('marks exactly the active position selected and forwards it to ConsoleLayout', () => {
    mount('EPS');
    const selected = Array.from(
      screen.getByRole('tablist').querySelectorAll('[aria-selected="true"]'),
    );
    expect(selected).toHaveLength(1);
    expect(selected[0]!.getAttribute('data-testid')).toBe('console-tab-EPS');
    expect(h.consoleLayoutProps?.position).toBe('EPS');
  });

  it('clicking a tab hands the new position to onPosition', () => {
    mount('FLIGHT');
    fireEvent.click(screen.getByTestId('console-tab-GNC'));
    expect(onPosition).toHaveBeenCalledWith('GNC');
  });

  it('every tab points aria-controls at its docked panel id', () => {
    mount();
    for (const id of CONSOLE_POSITION_IDS) {
      const controlled = screen.getByTestId(`console-tab-${id}`).getAttribute('aria-controls');
      expect(controlled).toBe(`mcc-tabpanel-${id}`);
      expect(document.getElementById(controlled!)?.getAttribute('role')).toBe('tabpanel');
    }
  });
});

// ── A02 MINOR-5: tablist keyboard contract ──────────────────────────────────

describe('MccWorkspace — tablist keyboard navigation', () => {
  it('ArrowRight moves to the next console with wrap-around and moves focus', () => {
    mount('FLIGHT');
    const tablist = screen.getByRole('tablist');
    act(() => {
      fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    });
    expect(onPosition).toHaveBeenCalledWith('GNC');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('console-tab-GNC');
  });

  it('ArrowRight from the LAST console wraps to the first', () => {
    mount('SCIENCE');
    act(() => {
      fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    });
    expect(onPosition).toHaveBeenCalledWith('FLIGHT');
  });

  it('ArrowLeft steps backward with wrap-around', () => {
    mount('FLIGHT');
    act(() => {
      fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowLeft' });
    });
    expect(onPosition).toHaveBeenCalledWith('SCIENCE');
  });

  it('leaves other keys alone (no position change, no preventDefault swallow)', () => {
    mount('FLIGHT');
    const evt = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      screen.getByRole('tablist').dispatchEvent(evt);
    });
    expect(onPosition).not.toHaveBeenCalled();
    expect(evt.defaultPrevented).toBe(false);
  });
});

// ── B08 m9 handoff: the registry follows the docked seat ─────────────────────

describe('MccWorkspace — panel-registry handoff', () => {
  it('publishes the active position to the registry on mount and on switch', () => {
    const { rerender } = mount('FLIGHT');
    expect(getActiveConsolePosition()).toBe('FLIGHT');
    rerender(
      React.createElement(MccWorkspace, {
        position: 'TTC',
        onPosition,
        className: '',
      }),
    );
    expect(getActiveConsolePosition()).toBe('TTC');
  });

  it('publishes in DOCKED mode too — the console owns the store, not the shell', () => {
    // The windowed shell sets it too, but a docked-only operator must still
    // move the windowed STRIPS roster when they re-enter windows mode.
    mount('COMMS');
    expect(window.localStorage.getItem('orbitdeck.wmMode')).toBeNull();
    expect(getActiveConsolePosition()).toBe('COMMS');
  });
});

// ── BUG-COLD-TWIN: the track memo must survive a model-less frame ────────────

describe('MccWorkspace — cold twin (no spacecraft model) does not crash the workspace', () => {
  it('renders the whole workspace when the twin commits a frame before its model exists', () => {
    // The K3-28 shape: a COLD twin commits a frame whose spacecraftModel has
    // not been populated yet. `trackState.spacecraftModel.id` in the memo dep
    // array threw a TypeError here and blanked the ENTIRE workspace.
    h.snap.state = makeState({ spacecraftModel: undefined as never });
    expect(() => mount('FLIGHT')).not.toThrow();
    // The workspace is whole: tab bar + roster label + docked console.
    expect(screen.getByTestId('mcc-workspace')).toBeTruthy();
    expect(screen.getByTestId('console-layout-stub')).toBeTruthy();
    expect(screen.getByTestId('timeline-stub')).toBeTruthy();
  });

  it('hands the timeline a finite track rather than crashing on the cold frame', () => {
    h.snap.state = makeState({ spacecraftModel: undefined as never });
    mount('FLIGHT');
    // With no model there is no TLE, so deriveTrackSamples takes its circular
    // MODEL path — an honest derived track, never an invented one. What matters
    // for this suite is that the unguarded dep-array read no longer throws, and
    // that nothing downstream renders NaN geometry.
    const samples = h.timelineProps?.trackSamples ?? [];
    expect(samples.length).toBeGreaterThan(0);
    for (const s of samples) {
      expect(Number.isFinite(s.latDeg), `latDeg finite (tMs=${s.tMs})`).toBe(true);
      expect(Number.isFinite(s.lonDeg), `lonDeg finite (tMs=${s.tMs})`).toBe(true);
    }
  });

  it('still renders the seat roster and status label with a cold twin', () => {
    h.snap.state = makeState({ spacecraftModel: undefined as never });
    mount('GNC');
    expect(screen.getByTestId('seat-you-FLIGHT')).toBeTruthy();
    expect(screen.getByTestId('seat-overflow-chip').textContent).toContain('+2');
  });
});

// ── the happy path: track samples reach the timeline ────────────────────────

describe('MccWorkspace — docked MissionTimeline track feed', () => {
  it('derives track samples from the twin state and passes them to MissionTimeline', () => {
    mount('FLIGHT');
    const samples = h.timelineProps?.trackSamples;
    expect(Array.isArray(samples)).toBe(true);
    expect(samples!.length).toBeGreaterThan(0);
  });

  it('re-derives when the 10 s mission-time bucket rolls', () => {
    const { rerender } = mount('FLIGHT');
    const first = h.timelineProps?.trackSamples;
    // +10 s of mission time → the memo bucket key changes → a fresh derivation.
    h.snap.state = makeState({ missionTimeSeconds: 1_244.5, timestamp: 1_700_000_010_000 });
    rerender(
      React.createElement(MccWorkspace, { position: 'FLIGHT', onPosition, className: '' }),
    );
    expect(h.timelineProps?.trackSamples).not.toBe(first);
  });

  it('keeps the SAME derived track within one 10 s bucket (memo holds)', () => {
    const { rerender } = mount('FLIGHT');
    const first = h.timelineProps?.trackSamples;
    // +1 s of mission time and a new frame timestamp: inside the same bucket,
    // so the expensive derivation must NOT re-run at 1 Hz.
    h.snap.state = makeState({ missionTimeSeconds: 1_235.5, timestamp: 1_700_000_001_000 });
    rerender(
      React.createElement(MccWorkspace, { position: 'FLIGHT', onPosition, className: '' }),
    );
    expect(h.timelineProps?.trackSamples).toBe(first);
  });
});

// ── docked ⇄ floating toggle ────────────────────────────────────────────────

describe('MccWorkspace — docked / floating mode toggle', () => {
  it('defaults to DOCKED and renders the console grid, not the window shell', () => {
    mount();
    expect(screen.getByTestId('wm-mode-toggle').textContent).toContain('Docked layout');
    expect(screen.getByTestId('console-layout-stub')).toBeTruthy();
    expect(screen.queryByTestId('mcc-window-mode')).toBeNull();
    expect(screen.getByTestId('wm-mode-toggle').getAttribute('aria-pressed')).toBe('false');
  });

  it('toggling swaps to the floating window manager and forwards the position', async () => {
    mount('TTC');
    fireEvent.click(screen.getByTestId('wm-mode-toggle'));
    expect(screen.getByTestId('mcc-window-mode')).toBeTruthy();
    // WindowManagerShell is React.lazy, so its stub arrives on a microtask
    // behind the Suspense fallback — findBy* waits for the resolved tree.
    expect(await screen.findByTestId('wm-shell-stub')).toBeTruthy();
    expect(h.wmShellProps?.positionId).toBe('TTC');
    expect(screen.getByTestId('wm-mode-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('console-layout-stub')).toBeNull();
  });

  it('persists the mode choice so it survives a reload', async () => {
    mount();
    fireEvent.click(screen.getByTestId('wm-mode-toggle'));
    expect(window.localStorage.getItem('orbitdeck.wmMode')).toBe('1');
    cleanup();
    // Remount: the toggle must come back already floating.
    mount();
    expect(screen.getByTestId('wm-mode-toggle').textContent).toContain('Floating windows');
    expect(screen.getByTestId('mcc-window-mode')).toBeTruthy();
    expect(await screen.findByTestId('wm-shell-stub')).toBeTruthy();
  });

  it('withholds aria-controls in windows mode — the docked panel is not mounted', () => {
    mount();
    fireEvent.click(screen.getByTestId('wm-mode-toggle'));
    for (const id of CONSOLE_POSITION_IDS) {
      expect(screen.getByTestId(`console-tab-${id}`).getAttribute('aria-controls')).toBeNull();
      expect(document.getElementById(`mcc-tabpanel-${id}`)).toBeNull();
    }
  });
});

// ── W5B crew overlay ────────────────────────────────────────────────────────

describe('MccWorkspace — seat occupancy overlay', () => {
  it('badges THIS operator YOU on their own seat only', () => {
    mount();
    expect(screen.getByTestId('seat-you-FLIGHT')).toBeTruthy();
    expect(screen.queryByTestId('seat-you-EPS')).toBeNull();
  });

  it('shows the standby chip with the overflow count only when crew overflow', () => {
    mount();
    const chip = screen.getByTestId('seat-overflow-chip');
    expect(chip.textContent).toContain('+2');
    expect(chip.getAttribute('title')).toContain('SPEC OPS Rivera');
    expect(chip.getAttribute('title')).toContain('CAPCOM Lindqvist');
  });

  it('puts the seated operator name in the tab tooltip', () => {
    mount();
    expect(screen.getByTestId('console-tab-FLIGHT').getAttribute('title')).toContain(
      'OCCUPIED BY YOU',
    );
    expect(screen.getByTestId('console-tab-EPS').getAttribute('title')).toContain(
      'SEATED: FLIGHT OFFICER Rao',
    );
    // A free seat says so honestly rather than inventing an occupant.
    expect(screen.getByTestId('console-tab-GNC').getAttribute('title')).toContain('SEAT FREE');
  });

  it('names the active console in the page heading and callsign label', () => {
    mount('SCIENCE');
    const main = screen.getByTestId('mcc-workspace');
    const science = CONSOLE_POSITIONS.find((position) => position.id === 'SCIENCE')!;
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(science.title);
    expect(main.textContent).toContain(`Mission control / ${science.callsign}`);
  });
});