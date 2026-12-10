/**
 * A11Y regression suite: the MCC workspace's tab ⇄ tabpanel contract.
 *
 * Two verified static-audit defects pinned here:
 *
 *  1. DUPLICATE DOM ID — MccWorkspace's docked tabpanel `<section>` and
 *     ConsoleLayout's docked console `<section>` both rendered
 *     `id="mcc-console-<position>"`. In DOCKED mode both mount, so each tab's
 *     `aria-controls` resolved to two elements (`querySelector('#…')` silently
 *     returned the first match, and the e2e specs probing `#mcc-console-FLIGHT`
 *     were one DOM reorder away from targeting the wrong landmark). The id now
 *     lives ONLY on ConsoleLayout's console section — the element the e2e specs
 *     assert visible/absent across the docked⇄windows toggle
 *     (wm-toggle.spec.ts:26,35,49; mcc-keyboard.spec.ts:208), and the one
 *     id-anchored unit pin at ConsoleLayout.test.tsx:524 already measures.
 *
 *  2. DANGLING aria-labelledby — the tabpanel named `console-tab-<position>`,
 *     but the tab button carried only `data-testid="console-tab-…"` and no id,
 *     so the panel had no accessible name. Each tab now carries
 *     `id="console-tab-<id>"`.
 *
 * House gate policy (mirrors MccWorkspace.test.tsx / ConsoleLayout.test.tsx):
 * the REAL MccWorkspace is mounted — only its heavy children and the twin
 * store are mocked — so the assertions run against the actual tab bar and the
 * actual docked tabpanel, not a stand-in. Plain DOM assertions, zero jest-dom
 * matchers.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { SatelliteState } from '../../types/satellite';
import type { ConsolePositionId } from './consolePositions';
import { CONSOLE_POSITION_IDS } from './consolePositions';
import { resetActiveConsolePosition } from './panelRegistry';

// ── harness: mocked heavy children + twin store (same shape as MccWorkspace.test) ──

const h = vi.hoisted(() => ({
  snap: {
    state: undefined as unknown as SatelliteState,
    history: [] as unknown[],
  },
}));

vi.mock('../../state/twinStoreHooks', () => ({
  useTwinSlice: (getSlice: (snap: typeof h.snap) => unknown): unknown => getSlice(h.snap),
  useTwinTicker: (): void => {},
}));

vi.mock('../../hooks/useSeatOccupancy', () => ({
  useSeatOccupancy: () => ({
    seats: {
      FLIGHT: { seat: 'FLIGHT', occupant: 'CDR Okonkwo', isMe: true },
    },
    overflow: [],
    overflowCount: 0,
  }),
}));

// The regressions live in the RELATION between the tab bar and the docked
// console section: the tabpanel's aria-labelledby must resolve to the tab, and
// the `mcc-console-<id>` id must be unique. ConsoleLayout is the id's rightful
// owner; stub it faithfully enough to keep that landmark.
vi.mock('./ConsoleLayout', () => ({
  ConsoleLayout: (props: { position: ConsolePositionId }) =>
    React.createElement('section', {
      id: `mcc-console-${props.position}`,
      'data-testid': `console-${props.position}`,
    }),
}));

vi.mock('./LaunchSequencer', () => ({
  LaunchSequencer: () => React.createElement('div', { 'data-testid': 'launch-seq-stub' }),
}));

vi.mock('./GoNoGoPoll', () => ({
  GoNoGoPoll: () => React.createElement('div', { 'data-testid': 'gonogo-stub' }),
}));

vi.mock('./MissionTimeline', () => ({
  MissionTimeline: () => React.createElement('div', { 'data-testid': 'timeline-stub' }),
}));

vi.mock('./VoiceLoop', () => ({
  VoiceLoop: () => React.createElement('div', { 'data-testid': 'voice-stub' }),
}));

vi.mock('./WindowManagerShell', () => ({
  WindowManagerShell: () => React.createElement('div', { 'data-testid': 'wm-shell-stub' }),
}));

import { MccWorkspace } from './MccWorkspace';

const makeState = (): SatelliteState =>
  ({
    timestamp: 1_700_000_000_000,
    missionTimeSeconds: 1_234.5,
    spacecraftModel: { id: 'm3-test-bus' },
    latitudeDeg: 12.97,
    longitudeDeg: 77.59,
    altitudeKm: 550,
    inclinationDeg: 28.5,
    orbitalPeriodMin: 95.2,
  }) as unknown as SatelliteState;

const mount = (position: ConsolePositionId = 'FLIGHT'): ReturnType<typeof render> =>
  render(React.createElement(MccWorkspace, { position, onPosition: vi.fn() }));

beforeEach(() => {
  h.snap.state = makeState();
  h.snap.history = [];
  window.localStorage.clear(); // force DOCKED (wmMode absent)
  resetActiveConsolePosition();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetActiveConsolePosition();
});

describe('MccWorkspace — tabpanel accessible name (aria-labelledby)', () => {
  it('names the docked tabpanel from its tab, resolving to exactly one element', () => {
    mount('FLIGHT');
    const panel = screen.getByRole('tabpanel') as HTMLElement;
    const labelledby = panel.getAttribute('aria-labelledby');
    expect(labelledby).toBe('console-tab-FLIGHT');

    // The relation must resolve: exactly one element carries that id ...
    const named = document.querySelectorAll(`[id="${labelledby}"]`);
    expect(named).toHaveLength(1);
    // ... and it is the tab for the docked panel, not some unrelated node.
    expect(named[0]!.getAttribute('role')).toBe('tab');
    expect(named[0]!.getAttribute('data-testid')).toBe('console-tab-FLIGHT');
  });

  it('resolves the relation for every console position, not just FLIGHT', () => {
    for (const id of CONSOLE_POSITION_IDS) {
      const { unmount } = mount(id);
      const panel = screen.getByRole('tabpanel') as HTMLElement;
      const labelledby = panel.getAttribute('aria-labelledby')!;
      expect(labelledby).toBe(`console-tab-${id}`);
      expect(document.querySelectorAll(`[id="${labelledby}"]`)).toHaveLength(1);
      unmount();
    }
  });
});

describe('MccWorkspace — tab controls the live tabpanel', () => {
  it('points every tab at its own tabpanel and exposes only the selected panel across a seat change', () => {
    const onPosition = vi.fn();
    const { rerender } = render(<MccWorkspace position="FLIGHT" onPosition={onPosition} />);

    const assertActivePanel = (position: ConsolePositionId) => {
      const panel = screen.getByRole('tabpanel');
      for (const id of CONSOLE_POSITION_IDS) {
        const tab = screen.getByTestId(`console-tab-${id}`);
        const target = tab.getAttribute('aria-controls');
        expect(target).toBeTruthy();
        expect(document.querySelectorAll(`[id="${target}"]`)).toHaveLength(1);
        const controlled = document.getElementById(target!)!;
        expect(controlled.getAttribute('role')).toBe('tabpanel');
        expect(controlled.getAttribute('aria-labelledby')).toBe(tab.id);
        expect(controlled.hidden).toBe(id !== position);
        if (id === position) expect(controlled).toBe(panel);
      }
    };

    assertActivePanel('FLIGHT');
    rerender(<MccWorkspace position="EPS" onPosition={onPosition} />);
    assertActivePanel('EPS');
  });
});

describe('MccWorkspace — the mcc-console-<id> id is unique (no duplicate DOM id)', () => {
  it('renders exactly one #mcc-console-<seat> for a docked seat', () => {
    for (const id of CONSOLE_POSITION_IDS) {
      const { unmount } = mount(id);
      // The audit defect: the workspace tabpanel ALSO carried this id, so a
      // docked mount produced two matches and querySelector picked whichever
      // came first. Exactly one is the contract the e2e specs rely on.
      expect(document.querySelectorAll(`#mcc-console-${id}`)).toHaveLength(1);
      // And the surviving owner is ConsoleLayout's console landmark, which is
      // what wm-toggle.spec asserts visible/absent across the toggle.
      const owner = document.querySelector(`#mcc-console-${id}`) as HTMLElement;
      expect(owner.getAttribute('data-testid')).toBe(`console-${id}`);
      unmount();
    }
  });

  it('keeps the controlled tabpanel distinct from the original console landmark', () => {
    mount('EPS');
    const tab = screen.getByTestId('console-tab-EPS');
    const controls = tab.getAttribute('aria-controls');
    expect(controls).toBe('mcc-tabpanel-EPS');
    expect(document.querySelectorAll(`#${controls}`)).toHaveLength(1);
    expect(document.getElementById(controls!)?.contains(document.getElementById('mcc-console-EPS'))).toBe(true);
  });
});

describe('MccWorkspace — tab button keeps its data-testid', () => {
  it('retains data-testid="console-tab-<id>" alongside the new id', () => {
    mount('FLIGHT');
    for (const id of CONSOLE_POSITION_IDS) {
      const tab = screen.getByTestId(`console-tab-${id}`);
      expect(tab.getAttribute('id')).toBe(`console-tab-${id}`);
      expect(tab.getAttribute('data-testid')).toBe(`console-tab-${id}`);
    }
  });
});
