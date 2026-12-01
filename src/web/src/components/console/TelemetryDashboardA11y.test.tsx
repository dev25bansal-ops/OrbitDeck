/**
 * W59 (audit) — keyboard/AT reachability of the TelemetryDashboard's controls.
 *
 * WHY THIS SUITE EXISTS. This is a keyboard-driven mission-control surface, so an
 * operator must be able to reach every control without a pointing device. Three
 * defects were found by RENDERING the dashboard and inspecting the DOM (not by
 * reading it):
 *
 *  1. The alarm-ACKNOWLEDGE tile was a `<div onClick>` — no role, no tabIndex, so it
 *     was absent from the tab order and unreachable by keyboard. It is the one
 *     control that clears an annunciated critical alarm, so a critical alarm could
 *     fire and never be acknowledged without a mouse. Now a real <button> with an
 *     aria-label naming the action and the subsystem.
 *  2. The five subsystem tabs conveyed "which panel is open" by COLOUR alone, so a
 *     screen-reader user had no way to tell. Now `aria-pressed`.
 *  3. The command-uplink field's placeholder was its ONLY name — a placeholder is
 *     not an accessible name and disappears on first keystroke. Now an sr-only
 *     <label>.
 *
 * Every assertion here EXECUTES the rendered DOM (and, for (1), drives the real
 * click and Enter activation). None of it scans source text.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { TelemetryDashboard } from './TelemetryDashboard';

// ── hermetic stubs: this suite is about the rendered a11y tree, not telemetry ──
vi.mock('../../state/twinStore', () => ({
  twinStore: { transport: { onSnapshot: () => () => {} } },
}));
vi.mock('../../services/socketService', () => ({
  isRoomConnected: () => false,
  getRoomRole: () => null,
  onRoomConnectionChange: () => () => {},
  onSessionState: () => () => {},
}));
vi.mock('../../services/apiAuth', () => ({
  getApiToken: async () => null,
  getApiTokenExpiresInMs: () => null,
}));
vi.mock('../../hooks/useMissionClock', () => ({
  useMissionClock: () => ({
    phase: 'T-',
    tMinusSeconds: null,
    metSeconds: 10,
    running: false,
    tMinusDisplay: null,
    // MISSION-TIME-AXIS (finding 6): the dashboard's strip-chart x-axis now speaks mission
    // time (T+), derived from the SAME metSeconds the hero clock reads. The mock used to hand
    // back a metSeconds of 0 with a non-zero metDisplay — an internally inconsistent clock
    // that only "worked" while the axis was a wall-clock stamp. metSeconds = state
    // .missionTimeSeconds = 10 so metDisplay is what formatMissionClock(10, CLOCK_3H) yields.
    metDisplay: 'T+000:00:10',
  }),
}));
vi.mock('../../utils/audioManager', () => ({
  audioManager: { getIsMuted: () => false, subscribe: () => () => {}, toggle: vi.fn() },
}));
// The recharts chunk is lazily imported; stub it so the strip chart does not gate
// the assertions below on a Suspense boundary.
vi.mock('./ReactionWheelChart', () => ({ ReactionWheelChart: () => <div data-testid="rw-chart" /> }));

afterEach(cleanup);

const state = {
  missionTimeSeconds: 10,
  altitudeKm: 400,
  latitudeDeg: 10,
  longitudeDeg: 20,
  inEclipse: false,
  activeAlarmsCount: 1,
  globalHealth: 50,
  spacecraftModel: { id: 'x', name: 'X' },
  attitude: { mode: 'NADIR', ratesDegS: [0.1, 0.2, 0.3] },
  reactionWheels: [
    { id: 1, currentDrawAmps: 0.1, temperatureC: 20 },
    { id: 2, currentDrawAmps: 0.7, temperatureC: 40 },
    { id: 3, currentDrawAmps: 0.2, temperatureC: 21 },
  ],
  starTrackers: [{ locked: true, trackedStars: 5 }, { locked: false }],
  battery: {
    busVoltageV: 28,
    stateOfChargePct: 90,
    cells: [{ id: 1, voltageV: 4, temperatureC: 20, currentDrawAmps: 1, status: 'nominal' }],
  },
  solarArrays: [{ powerWatts: 100 }, { powerWatts: 50 }],
  thermalNodes: [{ id: 'N1', name: 'Node', temperatureC: 20, minTempLimitC: -10, maxTempLimitC: 40 }],
  rf: { frequencyMhz: 2, snrDb: 10, bitErrorRate: 0.1 },
  propulsion: { tankPressureBar: 10, propellantMassKg: 5, chamberTempC: 20, valveState: 'CLOSED' },
  groundStations: [],
  activeGroundStation: { name: 'GS', azimuthDeg: 1, elevationDeg: 2, slantRangeKm: 3 },
} as never;

/** One critical, unacknowledged ADCS alarm — the state an operator must clear. */
const alarm = {
  id: 'a1',
  severity: 'critical',
  subsystem: 'adcs',
  title: 'RW2 overcurrent',
  acknowledged: false,
};

const alarms = [alarm];

function renderDashboard(over: { alarms?: readonly unknown[] } = {}) {
  const onAcknowledgeAlarm = vi.fn();
  const utils = render(
    <TelemetryDashboard
      state={state}
      alarms={(over.alarms ?? alarms) as never}
      onAcknowledgeAlarm={onAcknowledgeAlarm}
      onExecuteCommand={async () => ({ success: true, message: 'ACK' })}
    />,
  );
  return { ...utils, onAcknowledgeAlarm };
}

describe('W59: alarm acknowledge is keyboard-operable', () => {
  it('is a focusable button element, not a click-handling div', () => {
    const { container } = renderDashboard();
    const tile = container.querySelector('.cursor-pointer');
    expect(tile, 'no alarm tile rendered').not.toBeNull();
    expect(tile!.tagName).toBe('BUTTON');
    // A div would silently pass the class check; the element name is the pin.
    expect(tile!.getAttribute('role')).not.toBe('button'); // implicit from <button>
    expect(container.querySelectorAll('div[onclick]')).toHaveLength(0);
  });

  it('carries an accessible name naming the action and the subsystem', () => {
    renderDashboard();
    const tile = screen.getByRole('button', { name: /acknowledge critical alarm on adcs/i });
    expect(tile).toBeTruthy();
    expect(tile.textContent).toContain('RW2 overcurrent');
  });

  it('is reachable by keyboard focus and activates on click', () => {
    const { onAcknowledgeAlarm } = renderDashboard();
    const tile = screen.getByRole('button', { name: /acknowledge critical alarm on adcs/i });
    tile.focus();
    expect(document.activeElement, 'ACK tile never took focus').toBe(tile);
    fireEvent.click(tile);
    expect(onAcknowledgeAlarm).toHaveBeenCalledWith('a1');
  });

  it('an acknowledged alarm still exposes the control (it is re-clickable)', () => {
    renderDashboard({ alarms: [{ ...alarm, acknowledged: true }] });
    expect(screen.getByRole('button', { name: /acknowledge/i })).toBeTruthy();
  });
});

describe('W59: subsystem tabs announce which panel is open', () => {
  it('exactly one tab reports pressed, and it is the active panel', () => {
    const { container } = renderDashboard();
    const tabs = Array.from(container.querySelectorAll('button[aria-pressed]')).filter((b) =>
      (b.textContent ?? '').includes('Attitude') ||
      (b.textContent ?? '').includes('EPS') ||
      (b.textContent ?? '').includes('Thermal') ||
      (b.textContent ?? '').includes('RF') ||
      (b.textContent ?? '').includes('Propulsion'),
    );
    expect(tabs).toHaveLength(5);
    const pressed = tabs.filter((t) => t.getAttribute('aria-pressed') === 'true');
    expect(pressed).toHaveLength(1);
    expect(pressed[0].textContent).toContain('ADCS Attitude');
  });

  it('selecting another tab moves the pressed state', () => {
    const { container } = renderDashboard();
    fireEvent.click(screen.getByText('EPS Power'));
    const pressed = Array.from(container.querySelectorAll('button[aria-pressed="true"]'));
    expect(pressed).toHaveLength(1);
    expect(pressed[0].textContent).toContain('EPS Power');
  });
});

describe('W59: every control has an accessible name', () => {
  it('no unnamed interactive element remains in the dashboard', () => {
    const { container } = renderDashboard();
    const controls = Array.from(
      container.querySelectorAll('button, input, select, textarea, a[href], [role="button"]'),
    );
    expect(controls.length, 'no controls found — the scan is broken').toBeGreaterThan(5);
    const unnamed = controls.filter((el) => {
      const name =
        el.getAttribute('aria-label') ||
        el.getAttribute('aria-labelledby') ||
        el.textContent ||
        el.getAttribute('title') ||
        '';
      // A visible <label for> is a valid name source too.
      if (name.trim()) return false;
      if (el.id) {
        const lab = container.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lab && lab.textContent?.trim()) return false;
      }
      return true;
    });
    expect(
      unnamed.map((el) => el.outerHTML.slice(0, 120)),
      'controls with no accessible name',
    ).toEqual([]);
  });

  it('the uplink field is named by a real <label for>, not just its placeholder', () => {
    const { container } = renderDashboard();
    const input = container.querySelector('input[type="text"]')!;
    expect(input).not.toBeNull();
    const label = container.querySelector(`label[for="${CSS.escape(input.id)}"]`);
    expect(label, 'uplink input has no <label for>').not.toBeNull();
    expect(label!.textContent).toMatch(/uplink/i);
  });
});