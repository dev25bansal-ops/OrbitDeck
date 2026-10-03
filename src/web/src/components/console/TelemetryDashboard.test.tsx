/**
 * NEW-NOSPEC-1 (2026-10-02, W1) — falsifiable pins for the K4 fixes that landed in
 * `console/TelemetryDashboard.tsx` with no spec on disk. Grep of `K4-\d+` in this file
 * returns exactly K4-19, K4-30 and K4-48; K4-17/18/46 are `ml/MLAnomalyMonitorModal.tsx`
 * (lead W2). Both spec trees were searched first (colocated specs under src/, and
 * tests/unit/): the only prior reference to this component in a spec is the
 * `mcc/ConsoleLayout.test.tsx:261` stub of it, so none of the three was
 * ever executed. Each test below names the input that makes it RED.
 *
 * K4-30 (`:156` `const rw2 = state.reactionWheels.find((w) => w.id === 2)`) — RED INPUT: a
 *   `reactionWheels` array NOT in id order, [RW-1, RW-4-spare, RW-2, RW-3], exactly the shape
 *   `ADCS_SWITCH_WHEEL_SPARE` produces. Position [1] is then the spare (0.950 A / 41.0 °C),
 *   identity 2 is RW-2 (0.412 A / 31.4 °C). Revert the fix (point the tiles back at
 *   `state.reactionWheels[1]`, the pre-fix bytes) and the tile prints 0.950 while the chart
 *   still plots 0.412, and both tiles annunciate critical on a healthy RW-2.
 *
 * K4-19 (`:42` `ALARM_SAMPLE_MIN_INTERVAL_MS = 250`, guard at `:171-178`) — RED INPUT: an
 *   alarm-active frame (`state.activeAlarmsCount > 0`) re-rendered 10x at 10 Hz with
 *   `missionTimeSeconds` FROZEN, under fake timers stepping 100 ms per render. Pre-fix the
 *   branch was `hasAlarm || ...`, so every one of the 10 renders sampled (11 points); the fix
 *   bounds it to the 250 ms floor (4 points). The paired control (no alarm, same 10 renders)
 *   must add ZERO points — that is the M-3 throttle, and it fails if the alarm branch is
 *   restored wholesale.
 *
 * K4-48 (`:107` `nextLogIdRef`, `:218` monotonic id, `:557` `key={log.id}`) — RED INPUT: two
 *   prepends onto a list whose rows were captured as DOM nodes. Pre-fix `key={idx}` re-binds by
 *   POSITION, so the node that held "CCSDS TM/TC SYNC OK" is reused for the newest REJECT line:
 *   it stays at index 0 and its text changes. With the fix the node moves to index 1 and keeps
 *   its own text; the two new rows are fresh nodes. Also asserts no duplicate-key warning, which
 *   is what a broken id mint (`id:` constant) would print.
 *
 * Mocking policy: `./ReactionWheelChart` is the React.lazy `Suspense` child, so it is replaced
 * by a probe whose ROOT ELEMENT is byte-identical to the real one
 * (`<div className="bg-mcc-panel p-3 rounded-xl border border-mcc-line shadow-sm">` + the same
 * two header spans, ReactionWheelChart.tsx:36-45) — a mock that dropped those would silently
 * disarm the assertions. The probe only READS `history`; every number asserted is produced by
 * the component's own accumulator, not by the stub. `../../services/socketService` and
 * `../../utils/audioManager` are mocked at the module boundary (subscribe shapes return
 * unsubscribe functions, as the real ones do: socketService.ts:440/481, audioManager.ts:49).
 *
 * Fixture policy: complete `SatelliteState` literal, no `as unknown as`, no `any` (duplicated
 * from the colocated AI suite because scope forbids a shared fixture module).
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type {
  AlarmItem,
  BatteryCellState,
  ComponentStatus,
  ReactionWheelState,
  SatelliteState,
  SolarArrayState,
  ThermalNodeId,
  ThermalNodeState,
} from '../../types/satellite';
import type { ChartPoint } from './ReactionWheelChart';
import { TelemetryDashboard } from './TelemetryDashboard';

const wheel = (id: number, currentDrawAmps: number, temperatureC: number): ReactionWheelState => ({
  id,
  serialNumber: `RW-${String(id).padStart(4, '0')}`,
  speedRpm: 1800,
  targetSpeedRpm: 1800,
  currentDrawAmps,
  temperatureC,
  frictionCoeff: 0.011,
  health: 99,
  status: 'nominal',
  isActive: true,
});

const cell = (id: number): BatteryCellState => ({
  id,
  voltageV: 4.1,
  temperatureC: 22,
  stateOfChargePct: 91,
  currentDrawAmps: 0.93,
  status: 'nominal',
});

const solar = (panel: SolarArrayState['panel'], powerWatts: number): SolarArrayState => ({
  panel,
  sunAngleDeg: 12,
  voltageV: 28.1,
  currentAmps: powerWatts / 28.1,
  powerWatts,
  isDeployed: true,
  temperatureC: 24,
});

const thermalNode = (id: ThermalNodeId, temperatureC: number, status: ComponentStatus = 'nominal'): ThermalNodeState => ({
  id,
  name: id,
  temperatureC,
  minTempLimitC: -20,
  maxTempLimitC: 50,
  heaterActive: false,
  status,
});

const station = (): SatelliteState['activeGroundStation'] => ({
  id: 'BLR',
  name: 'BLR',
  country: 'IN',
  latitude: 12,
  longitude: 77,
  elevationM: 10,
  frequencyBand: 'S-Band',
  minElevationDeg: 10,
  isInPass: false,
  azimuthDeg: 10,
  elevationDeg: 45,
  slantRangeKm: 900,
  nextPassInSeconds: 100,
  passDurationSeconds: 580,
  maxElevationDeg: 78,
});

/**
 * K4-30 fixture: deliberately NOT in id order. [RW-1, RW-4 spare, RW-2, RW-3] is what the
 * registry holds after ADCS_SWITCH_WHEEL_SPARE promotes the spare, so array POSITION 1 and
 * wheel IDENTITY 2 resolve to different wheels — the only input that separates the two lookups.
 */
const OUT_OF_ORDER_WHEELS: ReactionWheelState[] = [
  wheel(1, 0.25, 24),
  wheel(4, 0.95, 41),
  wheel(2, 0.412, 31.4),
  wheel(3, 0.15, 22.5),
];

const BASE: SatelliteState = {
  timestamp: 0,
  missionTimeSeconds: 42.4,
  spacecraftModel: {
    id: 'pixxel-1',
    name: 'Pixxel-1',
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 62,
    orbitAltitudeKm: 512,
    inclinationDeg: 97.4,
    primaryMission: 'EO',
    payloadType: 'CMS-01',
  },
  spaceWeather: {
    solarXrayFlux: 'B',
    solarXrayMagnitude: 1.4,
    kpIndex: 2,
    solarWindSpeedKmS: 412,
    protonFluxPfu: 0.18,
    isInSaaRegion: false,
    seuRiskLevel: 'NOMINAL',
    atmosphericDensityKgM3: 1e-12,
  },
  altitudeKm: 500,
  velocityKmS: 7.61,
  latitudeDeg: 12,
  longitudeDeg: 77,
  inclinationDeg: 97.4,
  inEclipse: false,
  orbitalPeriodMin: 94.6,
  apogeeKm: 515,
  perigeeKm: 508,
  groundStations: [station()],
  activeGroundStation: station(),
  attitude: {
    rollDeg: 0.08,
    pitchDeg: -0.04,
    yawDeg: 0.15,
    ratesDegS: [0.001, 0.002, 0.001],
    mode: 'NadirPointing',
    targetQuat: [0, 0, 0, 1],
    estimatedQuat: [0, 0, 0, 1],
  },
  reactionWheels: OUT_OF_ORDER_WHEELS,
  magnetorquers: [
    { axis: 'X', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
    { axis: 'Y', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
    { axis: 'Z', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
  ],
  starTrackers: [
    { id: 1, serialNumber: 'ST-1401', locked: true, trackedStars: 8, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
    { id: 2, serialNumber: 'ST-1402', locked: true, trackedStars: 7, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
  ],
  propulsion: {
    propellantMassKg: 2,
    tankPressureBar: 18,
    chamberTempC: 20,
    valveState: 'Closed',
    thrustN: 0.22,
    specificImpulseS: 220,
    status: 'nominal',
  },
  battery: {
    cells: [cell(1), cell(2), cell(3), cell(4)],
    totalVoltageV: 28.1,
    busVoltageV: 28.1,
    totalCurrentAmps: 3.7,
    stateOfChargePct: 91,
    netPowerWatts: 10,
    capacityAh: 12,
    status: 'nominal',
  },
  solarArrays: [solar('Port', 160), solar('Starboard', 158)],
  thermalNodes: [thermalNode('RW_BOX', 25), thermalNode('BAT', 22), thermalNode('OBC', 24)],
  rf: {
    txPowerDbm: 30,
    rxSignalDbm: -90,
    snrDb: 12,
    bitErrorRate: 1e-9,
    downlinkDataRateKbps: 500,
    uplinkDataRateKbps: 50,
    carrierLock: true,
    frequencyMhz: 2265,
    polarization: 'RHCP',
    dopplerShiftHz: -3000,
  },
  globalHealth: 96,
  activeAlarmsCount: 0,
};

const NO_ALARMS: AlarmItem[] = [];

const executeCommand = vi.fn(async () => ({ success: true, message: 'ACK' }));

// The dashboard's four socket imports only need seat truth; the real listeners hand back an
// unsubscribe (`socketService.ts:440/481`), so the stubs do too — a `() => void` return here
// would leak a listener registration error into every test.
vi.mock('../../services/socketService', () => ({
  getRoomRole: (): string | null => null,
  isRoomConnected: (): boolean => false,
  onRoomConnectionChange: (_cb: (connected: boolean) => void): (() => void) => () => undefined,
  onSessionState: (_cb: (view: unknown) => void): (() => void) => () => undefined,
}));

vi.mock('../../utils/audioManager', () => ({
  audioManager: {
    getIsMuted: (): boolean => false,
    subscribe: (_cb: (muted: boolean) => void): (() => void) => () => undefined,
    toggle: (): boolean => false,
  },
}));

// Root element + header labels copied from ReactionWheelChart.tsx:36-45 so the probe cannot
// disarm a structural assertion; the data-* attributes are read-only probes over `history`.
vi.mock('./ReactionWheelChart', () => ({
  ReactionWheelChart: ({ history = [] }: { history?: ChartPoint[] }) => (
    <div className="bg-mcc-panel p-3 rounded-xl border border-mcc-line shadow-sm">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-mono font-bold text-mcc-text">
          REACTION WHEEL MOTOR CURRENT STRIP CHART (AMPS)
        </span>
        <span className="text-[10px] font-mono text-mcc-dim">10 Hz Telemetry Streaming</span>
      </div>
      <div data-testid="rw-chart-probe" data-points={String(history.length)}>
        {history.map((p, i) => (
          <span key={`${p.time}-${i}`} data-testid={`rw-pt-${i}`}>
            {p.rw2_amps.toFixed(3)}
          </span>
        ))}
      </div>
    </div>
  ),
}));

/** The tile is `<div>LABEL</div>` followed by `<div>VALUE</div>` (TelemetryDashboard.tsx:349-367). */
function tileValue(container: HTMLElement, label: string): { text: string; className: string } {
  const labelDiv = Array.from(container.querySelectorAll('div')).find(
    (el) => el.textContent?.trim() === label,
  );
  if (!labelDiv || !labelDiv.nextElementSibling) {
    throw new Error(`tile not found for label "${label}"`);
  }
  const value = labelDiv.nextElementSibling;
  return { text: (value.textContent ?? '').trim(), className: value.className };
}

function chartPoints(container: HTMLElement): number {
  const probe = container.querySelector('[data-testid="rw-chart-probe"]');
  if (!probe) throw new Error('lazy chart subtree never rendered (Suspense fallback still up)');
  return Number(probe.getAttribute('data-points'));
}

function latestChartRw2Amps(container: HTMLElement): string | null {
  const probe = container.querySelector('[data-testid="rw-chart-probe"]');
  if (!probe) throw new Error('lazy chart subtree never rendered');
  const n = Number(probe.getAttribute('data-points'));
  if (n === 0) return null;
  const last = container.querySelector(`[data-testid="rw-pt-${n - 1}"]`);
  return last ? (last.textContent ?? '').trim() : null;
}

/** Renders the lazy chart chunk (React.lazy resolves in a microtask, not a timer). */
async function flushLazyChart(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
}

function logRows(container: HTMLElement): HTMLElement[] {
  const box = container.querySelector('.bg-mcc-void.h-16');
  if (!box) throw new Error('command log box not found');
  return Array.from(box.children).filter((el): el is HTMLElement => el instanceof HTMLElement);
}

function submitTerminal(container: HTMLElement, line: string): void {
  const input = container.querySelector('input[type="text"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('uplink input not found');
  fireEvent.change(input, { target: { value: line } });
  const form = input.closest('form');
  if (!form) throw new Error('uplink form not found');
  fireEvent.submit(form);
}

beforeEach(() => {
  executeCommand.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('K4-30 — RW-2 resolved by identity, so tile and chart cannot disagree', () => {
  it('prints RW-2 (id 2) on both tiles and on the chart for an out-of-order wheels array', async () => {
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    // RED on the pre-fix bytes: the tiles read reactionWheels[1] = the RW-4 spare.
    expect(tileValue(container, 'RW-2 MOTOR CURRENT').text).toBe('0.412 A');
    expect(tileValue(container, 'RW-2 TEMPERATURE').text).toBe('31.4 °C');
    // A position lookup here lands on 0.950 A / 41.0 °C, both over their thresholds, so the
    // pre-fix code ALSO raised a false RW-2 annunciator on a wheel that is nominal.
    expect(tileValue(container, 'RW-2 MOTOR CURRENT').className).not.toContain('text-mcc-critical');
    expect(tileValue(container, 'RW-2 TEMPERATURE').className).not.toContain('text-mcc-critical');
    // The identity the fix promises: tile value === chart series value, by construction.
    expect(latestChartRw2Amps(container)).toBe('0.412');
  });

  it('omitted RW-2 renders NO DATA and never borrows another wheel reading', async () => {
    const noRw2: SatelliteState = {
      ...BASE,
      reactionWheels: [wheel(1, 0.25, 24), wheel(4, 0.95, 41), wheel(3, 0.15, 22.5)],
    };
    const { container } = render(
      <TelemetryDashboard
        state={noRw2}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    // RED two ways: index [1] would print the spare's 0.950 A, and dropping the `?.`/
    // readTelemetry guard throws (audit HIGH: the TypeError escaped to the ErrorBoundary).
    expect(tileValue(container, 'RW-2 MOTOR CURRENT').text).toBe('NO DATA A');
    expect(tileValue(container, 'RW-2 TEMPERATURE').text).toBe('NO DATA °C');
    expect(tileValue(container, 'RW-2 MOTOR CURRENT').className).not.toContain('text-mcc-critical');
    expect(latestChartRw2Amps(container)).toBe('0.000');
  });
});

describe('K4-19 — the alarm branch keeps the sample floor, not the 10 Hz firehose', () => {
  /** 10 parent re-renders at 10 Hz = 1000 ms, missionTimeSeconds frozen so the nominal
   *  once-per-mission-second gate can never fire; only the alarm branch can sample. */
  const RENDER_STEP_MS = 100;
  const RENDERS = 10;
  const WINDOW_MS = RENDER_STEP_MS * RENDERS;
  const FLOOR_MS = 250;
  const MAX_EXTRA_SAMPLES = Math.ceil(WINDOW_MS / FLOOR_MS);

  function runAlarmCadence(activeAlarmsCount: number): number {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const alarmed: SatelliteState = { ...BASE, activeAlarmsCount };
    const { container, rerender } = render(
      <TelemetryDashboard
        state={alarmed}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    const mounted = chartPoints(container);
    const nextFrame = (): SatelliteState => ({ ...BASE, activeAlarmsCount });
    for (let i = 0; i < RENDERS; i += 1) {
      vi.advanceTimersByTime(RENDER_STEP_MS);
      rerender(
        <TelemetryDashboard
          state={nextFrame()}
          alarms={NO_ALARMS}
          onAcknowledgeAlarm={() => undefined}
          onExecuteCommand={executeCommand}
        />,
      );
    }
    return chartPoints(container) - mounted;
  }

  it('bounds alarm sampling at the 250 ms floor (<=4 extra samples in 1000 ms of 10 Hz)', () => {
    const extra = runAlarmCadence(1);
    // RED on the pre-fix `hasAlarm || ...`: every render sampled -> 10 extra points.
    expect(extra).toBeLessThanOrEqual(MAX_EXTRA_SAMPLES);
    // RED on an over-correction that drops the alarm fidelity the branch exists for:
    // with the frozen mission second a nominal-only gate adds 0 points.
    expect(extra).toBeGreaterThanOrEqual(2);
  });

  it('leaves the nominal 1 Hz gate untouched when no alarm is active', () => {
    expect(runAlarmCadence(0)).toBe(0);
  });
});

describe('K4-48 — prepended command log keyed by monotonic id, never by position', () => {
  it('keeps each log row bound to its own entry across two prepends', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );

    const before = logRows(container);
    expect(before).toHaveLength(2);
    const seedNode = before[0]; // "CCSDS TM/TC SYNC OK ..."
    const secondSeedNode = before[1]; // "DOWNLINK CARRIER LOCKED ..."

    submitTerminal(container, 'ZZZ_NOT_A_FLIGHT_COMMAND');
    submitTerminal(container, 'ALSO_NOT_A_FLIGHT_COMMAND');

    const after = logRows(container);
    expect(after).toHaveLength(4);
    expect(after[0].textContent).toContain('ALSO_NOT_A_FLIGHT_COMMAND');
    expect(after[1].textContent).toContain('ZZZ_NOT_A_FLIGHT_COMMAND');
    // RED on the pre-fix `key={idx}`: position 0 is re-bound to the newest entry, so the node
    // that held the CCSDS line survives at index 0 with the REJECT text inside it, and the
    // CCSDS text migrates onto the DOWNLINK node. Identity + text must travel together.
    expect(after[2]).toBe(seedNode);
    expect(after[2].textContent).toContain('CCSDS TM/TC SYNC OK');
    expect(after[3]).toBe(secondSeedNode);
    expect(after[3].textContent).toContain('DOWNLINK CARRIER LOCKED');
    // A broken id mint (constant id) surfaces as React's duplicate-key warning.
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('same key'),
    );
    errorSpy.mockRestore();
  });
});
