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
// The single-sourced "something is clearly wrong" trip point the RW-2 tile annunciates
// on — imported, not restated, so the test cannot drift from the value the tile uses.
import { ADCS_FAULT_TRIP_CURRENT_AMPS, FOD_THRESHOLDS, isFodBatteryWarning } from '@shared/fodThresholds';
// MISSION-TIME-AXIS (finding 6): the strip chart's x-axis must speak mission time, the
// same T+ domain every other console surface uses. The expectation is built from the
// shared formatter, not a hand-typed literal, so the test cannot drift from the contract.
import { CLOCK_3H, formatMissionClock } from '../mcc/missionClockFormat';
// FEED-HEALTHY-LIVE (item 7): the banner's warnLow band is resolved live
// through channelResolver. The suite drives it via the REAL resolver's
// setActiveProfile (no mock — the component already imports the real seam),
// restoring the bundled catalog in afterEach.
import { setActiveProfile } from '../../data/channelResolver';
import type { SpacecraftProfile } from '../../data/spacecraftProfile';

// Twin-store seam for the run-generation arm (item 1, route a): the
// dashboard reads `twinStore.getRunGeneration?.()` defensively, so the
// mock supplies a settable counter. Default 0 keeps every pre-existing
// pin on the old generation; the same-vehicle pin bumps it.
const runGenerationMock = vi.hoisted(() => ({ value: 0 }));
vi.mock('../../state/twinStore', () => ({
  twinStore: { getRunGeneration: () => runGenerationMock.value },
}));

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
// ABSENT-SAMPLE (finding 1): the probe exposes every channel raw, so an absent reading must
// arrive as a non-finite number and the test can assert it never became a plotted zero.
vi.mock('./ReactionWheelChart', () => ({
  ReactionWheelChart: ({ history = [] }: { history?: ChartPoint[] }) => (
    <div className="bg-mcc-panel p-3 rounded-xl border border-mcc-line shadow-sm">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-mono font-bold text-mcc-text">
          REACTION WHEEL MOTOR CURRENT STRIP CHART (AMPS)
        </span>
        <span className="text-[10px] font-mono text-mcc-dim">1 Hz · 30-sample window</span>
      </div>
      <div data-testid="rw-chart-probe" data-points={String(history.length)}>
        {history.map((p, i) => {
          const pt = p as ChartPoint & {
            bat_soc?: number | null;
            pitch_rate?: number | null;
            bus_v?: number | null;
            tank_pressure?: number | null;
          };
          return (
            <span
              key={`${p.time}-${i}`}
              data-testid={`rw-pt-${i}`}
              data-time={p.time}
              data-rw1={String(p.rw1_amps)}
              data-rw2={String(p.rw2_amps)}
              data-rw3={String(p.rw3_amps)}
              data-bat-soc={String(pt.bat_soc)}
              data-pitch-rate={String(pt.pitch_rate)}
              data-bus-v={String(pt.bus_v)}
              data-tank-pressure={String(pt.tank_pressure)}
            >
              {p.rw2_amps.toFixed(3)}
            </span>
          );
        })}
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

/** Raw string of the `data-{key}` probe on the most recent history point. */
function latestChannelRaw(container: HTMLElement, key: 'rw1' | 'rw2' | 'rw3'): string {
  const probe = container.querySelector('[data-testid="rw-chart-probe"]');
  if (!probe) throw new Error('lazy chart subtree never rendered');
  const n = Number(probe.getAttribute('data-points'));
  if (n === 0) throw new Error('no history point sampled');
  const last = container.querySelector(`[data-testid="rw-pt-${n - 1}"]`);
  if (!last) throw new Error('most recent chart point not found');
  return last.getAttribute(`data-${key}`) ?? '';
}

/** Raw string of an extra per-sample channel (`bat_soc`, `bus_v`, …) on the latest point. */
function latestAuxRaw(
  container: HTMLElement,
  key: 'bat-soc' | 'pitch-rate' | 'bus-v' | 'tank-pressure',
): string {
  const probe = container.querySelector('[data-testid="rw-chart-probe"]');
  if (!probe) throw new Error('lazy chart subtree never rendered');
  const n = Number(probe.getAttribute('data-points'));
  if (n === 0) throw new Error('no history point sampled');
  const last = container.querySelector(`[data-testid="rw-pt-${n - 1}"]`);
  if (!last) throw new Error('most recent chart point not found');
  return last.getAttribute(`data-${key}`) ?? '';
}

/** The x-axis `time` stamp on every point already in history. */
function chartTimes(container: HTMLElement): string[] {
  const probe = container.querySelector('[data-testid="rw-chart-probe"]');
  if (!probe) throw new Error('lazy chart subtree never rendered');
  return Array.from(probe.querySelectorAll('[data-testid^="rw-pt-"]')).map(
    (el) => el.getAttribute('data-time') ?? '',
  );
}

/** Renders the lazy chart chunk (React.lazy resolves in a microtask, not a timer). */
async function flushLazyChart(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
}

/**
 * Item 1 pin helper: cumulative strip samples across rerenders.
 * `history` only ever holds the 30-point window, so a same-second rerender
 * after a run reset REPLACES the sample — `chartTimes{}`/`data-points`
 * alone cannot tell "kept old point" from "replaced". This watch records
 * every (time, rw2, soc) tuple the probe ever paints, so the pin can
 * prove the pre-restart VALUE never reached the chart under the new run.
 */
function watchChartValues(container: HTMLElement): Set<string> {
  const values = new Set<string>();
  const probe = container.querySelector('[data-testid="rw-chart-probe"]');
  if (!probe) return values;
  for (const el of probe.querySelectorAll('[data-testid^="rw-pt-"]')) {
    values.add(
      `${el.getAttribute('data-time')}|${el.getAttribute('data-rw2')}|${el.getAttribute('data-bat-soc')}`,
    );
  }
  return values;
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

/** Switches the subsystem strip to the EPS tab (the default is ADCS). */
function openEpsTab(container: HTMLElement): void {
  const tab = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.includes('EPS Power'),
  );
  if (!tab) throw new Error('EPS Power tab not found');
  fireEvent.click(tab);
}

beforeEach(() => {
  executeCommand.mockClear();
  runGenerationMock.value = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  // FEED-HEALTHY-LIVE pins activate a profile; the resolver is a module
  // singleton, so the bundled catalog must be restored or the NEXT suite
  // in this file silently resolves channels through the stub profile.
  setActiveProfile(null);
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
    // ABSENT-SAMPLE (finding 1): the chart series for a missing wheel must NOT carry a
    // plausible 0.000 A — that plots as a flat, real-looking zero line beside a tile that
    // says NO DATA. The absent reading now arrives as a non-finite marker the chart can
    // break the line on. (This assertion was `0.000` before the fix: it pinned exactly the
    // defect the audit found — a dropped frame coalesced to a zero.)
    expect(Number.isFinite(Number(latestChannelRaw(container, 'rw2')))).toBe(false);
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

    // SEED-LOG (audit 2026-12-01): the terminal now starts COLD — the two fabricated seed
    // rows ("CCSDS TM/TC SYNC OK …"/"DOWNLINK CARRIER LOCKED …") were removed. This test
    // previously anchored its identity assertion on those seeds; it now anchors on the FIRST
    // REAL row (the first REJECT) and proves the same monotonic-id property against the real
    // list: after a second prepend, the first row's DOM node is reused for the first entry
    // under `key={idx}`, but must carry its own text under `key={log.id}`.
    const before = logRows(container);
    expect(before).toHaveLength(0);

    submitTerminal(container, 'ZZZ_NOT_A_FLIGHT_COMMAND');
    const firstRow = logRows(container)[0];
    expect(firstRow.textContent).toContain('ZZZ_NOT_A_FLIGHT_COMMAND');

    submitTerminal(container, 'ALSO_NOT_A_FLIGHT_COMMAND');

    const after = logRows(container);
    expect(after).toHaveLength(2);
    expect(after[0].textContent).toContain('ALSO_NOT_A_FLIGHT_COMMAND');
    expect(after[1].textContent).toContain('ZZZ_NOT_A_FLIGHT_COMMAND');
    // RED on the pre-fix `key={idx}`: position 0 is re-bound to the newest entry, so the node
    // that held the ZZZ line survives at index 0 with the REJECT-2 text inside it, and the ZZZ
    // text migrates onto the next node. Identity + text must travel together.
    expect(after[1]).toBe(firstRow);
    expect(after[1].textContent).toContain('ZZZ_NOT_A_FLIGHT_COMMAND');
    // A broken id mint (constant id) surfaces as React's duplicate-key warning.
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('same key'),
    );
    errorSpy.mockRestore();
  });
});

/**
 * CELL2-UNBOUNDED (audit) — the EPS "CELL #2 TEMPERATURE" tile was the last
 * `.toFixed` on an OPTIONAL-CHAINED lookup in this file. Its sibling RW-2 tiles were
 * hardened by the `readTelemetry` audit (`:56`) precisely because the twin telemetry
 * layer models a missing node as absent; cell #2 was missed. Two distinct shapes,
 * because `?.` short-circuits the WHOLE chain — they fail differently:
 *
 *  (a) node ABSENT from `cells`. `find(...)` yields undefined and `?.` short-circuits
 *      before `.toFixed`, so nothing throws — the tile silently renders a bare `°C`
 *      with no number beside it. `EPS_ISOLATE_BATTERY_CELL(cellId=2)` produces exactly
 *      this state, and that command is in the single-sourced flight vocabulary
 *      (`@shared/commandVocabulary.ts:39`) so this panel's OWN terminal can uplink it.
 *      A green, unit-only readout is a tile that looks healthy and measures nothing.
 *  (b) node PRESENT but its `temperatureC` field null/undefined — the malformed-frame
 *      case the `readTelemetry` audit was filed for. `?.` no longer short-circuits,
 *      `.toFixed` is reached on null, and the TypeError escapes to the root
 *      ErrorBoundary, blanking the entire console.
 */
describe('CELL2-UNBOUNDED — the cell #2 tile survives a missing reading', () => {
  it('renders NO DATA, not a bare unit, when cell 2 is absent from cells[]', () => {
    const withoutCell2: SatelliteState = {
      ...BASE,
      battery: { ...BASE.battery, cells: [cell(1), cell(3), cell(4)] },
    };
    const { container } = render(
      <TelemetryDashboard
        state={withoutCell2}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    // RED on the unguarded expression: the tile renders '°C' with no reading.
    expect(tileValue(container, 'CELL #2 TEMPERATURE').text).toBe('NO DATA °C');
    // An ABSENT reading must not annunciate — same rule the RW-2 tiles follow.
    expect(tileValue(container, 'CELL #2 TEMPERATURE').className).not.toContain('text-mcc-critical');
  });

  it('renders NO DATA rather than throwing when cell 2 carries a null temperature', () => {
    // The malformed-frame shape: the node exists, the field does not. `?.` cannot
    // save this one, so pre-fix the TypeError escapes to the ErrorBoundary and the
    // whole console blanks. `as unknown as` is scoped to this one deliberately
    // malformed field; every other field is a real value.
    const nullField = {
      ...BASE,
      battery: {
        ...BASE.battery,
        cells: [cell(1), { ...cell(2), temperatureC: null as unknown as number }, cell(3), cell(4)],
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={nullField}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    // RED on the unguarded `.toFixed`: reaching it throws before this line runs.
    expect(tileValue(container, 'CELL #2 TEMPERATURE').text).toBe('NO DATA °C');
    expect(tileValue(container, 'CELL #2 TEMPERATURE').className).not.toContain('text-mcc-critical');
  });

  it('renders NO DATA for a NaN temperature — a non-finite value is not a measurement', () => {
    // `readTelemetry` rejects NaN by contract (`:56-57`); the cell tile must match,
    // or a corrupt frame prints 'NaN °C' where its RW-2 siblings print 'NO DATA'.
    const nanField: SatelliteState = {
      ...BASE,
      battery: {
        ...BASE.battery,
        cells: [cell(1), { ...cell(2), temperatureC: Number.NaN }, cell(3), cell(4)],
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={nanField}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    expect(tileValue(container, 'CELL #2 TEMPERATURE').text).toBe('NO DATA °C');
  });

  it('still renders the present-cell value and its annunciation unchanged', () => {
    // Control: the guard must not swallow a REAL reading. BASE has cell 2 at 22 °C,
    // under the 40 °C limit, so the tile is nominal. This case is GREEN pre-fix, so
    // a guard that over-reached (blanking every cell) would go red here.
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    const tile = tileValue(container, 'CELL #2 TEMPERATURE');
    expect(tile.text).toBe('22.0 °C');
    expect(tile.className).not.toContain('text-mcc-critical');
  });

  it('annunciates a real over-limit reading as critical', () => {
    // Second control: the guard must not break the alarm direction either — 44 °C
    // is a genuine reading over the 40 °C limit and must stay red.
    const hot: SatelliteState = {
      ...BASE,
      battery: { ...BASE.battery, cells: [cell(1), { ...cell(2), temperatureC: 44 }, cell(3), cell(4)] },
    };
    const { container } = render(
      <TelemetryDashboard
        state={hot}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    const tile = tileValue(container, 'CELL #2 TEMPERATURE');
    expect(tile.text).toBe('44.0 °C');
    expect(tile.className).toContain('text-mcc-critical');
  });
});

/**
 * CELL2-UNBOUNDED (matrix) — the BATTERY CELL HEALTH & VOLTAGE DISTRIBUTION grid
 * renders every cell's three numeric fields with bare `.toFixed`. That is the same
 * defect as the cell-#2 tile, but with a wider blast radius: this block renders all
 * N cells, so a single malformed cell node threw out of the whole EPS panel rather
 * than out of one tile. Found by execution, not inspection — the null-temperature case
 * above surfaced `TypeError: Cannot read properties of null (reading 'toFixed')` at
 * this block's line, one frame after the tile's own guard was fixed.
 */
describe('CELL2-UNBOUNDED — the battery cell matrix survives malformed readings', () => {
  /** The matrix row body: `<voltage> V | <temperature>°C` plus a `<current> A Draw` line. */
  function matrixRow(container: HTMLElement, cellId: number): { readings: string; draw: string } {
    const heading = Array.from(container.querySelectorAll('span')).find(
      (el) => el.textContent?.trim() === `Cell #${cellId}`,
    );
    if (!heading?.parentElement?.parentElement) throw new Error(`cell #${cellId} row not found`);
    // Row children: [0] the "Cell #n" + status header, [1] the readings line, [2] the draw line.
    const lines = Array.from(heading.parentElement.parentElement.children) as HTMLElement[];
    return {
      readings: (lines[1]?.textContent ?? '').trim(),
      draw: (lines[2]?.textContent ?? '').trim(),
    };
  }

  it('renders NO DATA for a null field instead of throwing out of the panel', () => {
    const malformed: SatelliteState = {
      ...BASE,
      battery: {
        ...BASE.battery,
        cells: [
          cell(1),
          { ...cell(2), temperatureC: null as unknown as number },
          cell(3),
          cell(4),
        ],
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={malformed}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    // RED on the unguarded `.toFixed`: the render throws before this line runs.
    expect(matrixRow(container, 2).readings).toBe('4.10 V | NO DATA°C');
    // The healthy neighbours must still render real numbers — the guard is per-field,
    // not per-cell, so one bad reading cannot blank the pack summary.
    expect(matrixRow(container, 1).readings).toBe('4.10 V | 22.0°C');
  });

  it('renders NO DATA for NaN and null on every matrix field', () => {
    // All three fields were unguarded. `readTelemetry` rejects NaN by contract, so a
    // corrupt frame prints 'NO DATA' here exactly as its RW-2 siblings do.
    const allBad: SatelliteState = {
      ...BASE,
      battery: {
        ...BASE.battery,
        cells: [
          cell(1),
          {
            ...cell(2),
            voltageV: Number.NaN,
            temperatureC: Number.NaN,
            currentDrawAmps: Number.NaN,
          },
          cell(3),
          cell(4),
        ],
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={allBad}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    const row = matrixRow(container, 2);
    expect(row.readings).toBe('NO DATA V | NO DATA°C');
    expect(row.draw).toBe('NO DATA A Draw');
  });

  it('leaves a healthy matrix row byte-identical to the pre-fix output', () => {
    // Control: BASE cells are all real readings (4.10 V / 22.0 °C / 0.93 A).
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    const row = matrixRow(container, 2);
    expect(row.readings).toBe('4.10 V | 22.0°C');
    expect(row.draw).toBe('0.93 A Draw');
  });

  it('still renders a real zero reading as 0.00, not NO DATA', () => {
    // The falsy-vs-absent trap this repo has been bitten by twice. A cell drawing
    // exactly 0.00 A is a legitimate measurement (an idle or isolated cell) and must
    // NOT be conflated with a missing one.
    const zeroed: SatelliteState = {
      ...BASE,
      battery: {
        ...BASE.battery,
        cells: [cell(1), { ...cell(2), currentDrawAmps: 0, temperatureC: 0 }, cell(3), cell(4)],
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={zeroed}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    const row = matrixRow(container, 2);
    expect(row.draw).toBe('0.00 A Draw');
    expect(row.readings).toBe('4.10 V | 0.0°C');
    expect(row.draw).not.toContain('NO DATA');
    expect(row.readings).not.toContain('NO DATA');
  });
});

describe('TELEMETRY-ROBUSTNESS — subsystem tabs survive null and NaN readings without throwing', () => {
  it('EPS tab renders NO DATA for null bus voltage and state of charge', () => {
    const malformed = {
      ...BASE,
      battery: {
        ...BASE.battery,
        busVoltageV: null as unknown as number,
        stateOfChargePct: Number.NaN,
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={malformed}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);
    expect(tileValue(container, 'BUS VOLTAGE').text).toBe('NO DATA V');
    expect(tileValue(container, 'BATTERY STATE OF CHARGE').text).toBe('NO DATA%');
  });

  it('Thermal tab renders NO DATA for null node temperature', () => {
    const malformed = {
      ...BASE,
      thermalNodes: [
        { id: 'RW_BOX' as const, name: 'RW Box', temperatureC: null as unknown as number, minTempLimitC: -20, maxTempLimitC: 50, heaterActive: false, status: 'nominal' as const },
      ],
    };
    const { container } = render(
      <TelemetryDashboard
        state={malformed}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    const tab = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Thermal Nodes'));
    fireEvent.click(tab!);
    expect(container.textContent).toContain('NO DATA °C');
  });

  it('RF tab renders NO DATA for null snrDb and bitErrorRate', () => {
    const malformed = {
      ...BASE,
      rf: {
        ...BASE.rf,
        snrDb: null as unknown as number,
        bitErrorRate: null as unknown as number,
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={malformed}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    const tab = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('RF Telemetry'));
    fireEvent.click(tab!);
    expect(tileValue(container, 'SIGNAL-TO-NOISE (SNR)').text).toBe('NO DATA dB');
    expect(tileValue(container, 'BIT ERROR RATE (BER)').text).toBe('NO DATA');
  });

  it('Propulsion tab renders NO DATA for null propulsion readings', () => {
    const malformed = {
      ...BASE,
      propulsion: {
        ...BASE.propulsion,
        tankPressureBar: null as unknown as number,
        propellantMassKg: Number.NaN,
        chamberTempC: null as unknown as number,
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={malformed}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    const tab = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Propulsion RCS'));
    fireEvent.click(tab!);
    expect(tileValue(container, 'TANK PRESSURE').text).toBe('NO DATA Bar');
    expect(tileValue(container, 'PROPELLANT REMAINING').text).toBe('NO DATA kg');
    expect(tileValue(container, 'CHAMBER TEMP').text).toBe('NO DATA °C');
  });
});

/**
 * A07 MAJOR-3 (audit) — the uplink terminal's error and in-flight paths. Both are
 * the difference between an honest console and a dishonest one, and neither had a
 * test: the `catch` at `TelemetryDashboard.tsx:252` and the `cmdBusyRef` guard at
 * `:214/:247` were unreachable from the suite, so a regression that swallowed an
 * RPC rejection — leaving the terminal looking idle-and-clean while the uplink
 * silently failed — would not have turned anything red.
 */
describe('A07 MAJOR-3: the uplink terminal surfaces faults and refuses double uplinks', () => {
  /** Clicks the Uplink submit button and lets the pending promise settle. */
  async function uplink(line: string) {
    submitTerminal(dashboard.container, line);
    await act(async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
  }

  let dashboard: ReturnType<typeof render>;

  beforeEach(() => {
    dashboard = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
  });

  it('logs an honest ERR line when the RPC rejects, leaving no clean-looking terminal', async () => {
    executeCommand.mockImplementationOnce(async () => {
      throw new Error('gateway timeout after 30s');
    });
    await uplink('ADCS_ENTER_SAFE_HOLD');

    const rows = logRows(dashboard.container);
    const newest = rows[0].textContent ?? '';
    expect(newest).toContain('ERR:');
    // The actual failure text is surfaced, not swallowed into a generic string.
    expect(newest).toContain('gateway timeout after 30s');
    expect(newest).toContain('ADCS_ENTER_SAFE_HOLD');
    // A rejected uplink must render in the failure style (text-mcc-critical), never
    // the nominal green a successful ACK would use.
    expect(rows[0].className).toContain('text-mcc-critical');
  });

  it('a non-Error rejection still produces an ERR line rather than "undefined"', async () => {
    // A socket/library rejection is not guaranteed to be an Error instance; the
    // message must never render as the string "undefined".
    executeCommand.mockImplementationOnce(async () => {
      throw 'gateway closed'; // eslint-disable-line no-throw-literal
    });
    await uplink('ADCS_ENTER_SAFE_HOLD');

    const newest = logRows(dashboard.container)[0].textContent ?? '';
    expect(newest).toContain('ERR:');
    expect(newest).toContain('Execution fault — no ACK received.');
    expect(newest).not.toContain('undefined');
  });

  it('fires exactly ONE uplink for a double-submit while the first is in flight', async () => {
    // The guard is `cmdBusyRef`, set before the await and cleared in `finally`.
    // Without it a double-click (or button-mash) fires two uplinks of the same
    // command — for a flight command that is two commanding actions, not one.
    let release: (v: { success: boolean; message: string }) => void = () => undefined;
    executeCommand.mockImplementationOnce(
      () => new Promise<{ success: boolean; message: string }>((resolve) => { release = resolve; }),
    );

    // Two submits with no await in between: the second lands while the first is pending.
    submitTerminal(dashboard.container, 'ADCS_ENTER_SAFE_HOLD');
    submitTerminal(dashboard.container, 'ADCS_ENTER_SAFE_HOLD');
    await act(async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });

    expect(executeCommand, 'the busy guard let a second uplink through').toHaveBeenCalledTimes(1);
    release({ success: true, message: 'ACK' });
    await act(async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });

    // And exactly ONE log line for that one uplink — the refused submit adds nothing.
    const ackLines = logRows(dashboard.container).filter((r) =>
      (r.textContent ?? '').includes('ACK'),
    );
    expect(ackLines).toHaveLength(1);
  });

  it('clears the in-flight guard after a fault, so the next uplink still works', async () => {
    // `cmdBusyRef` is cleared in `finally`, NOT only on the success path. A guard
    // left set by a thrown RPC would wedge the terminal permanently: every later
    // command silently dropped with no ERR line and no log entry.
    executeCommand.mockImplementationOnce(async () => {
      throw new Error('uplink rejected');
    });
    await uplink('ADCS_ENTER_SAFE_HOLD');

    const before = logRows(dashboard.container).length;
    executeCommand.mockImplementationOnce(async () => ({ success: true, message: 'ACK' }));
    await uplink('ADCS_SWITCH_WHEEL_SPARE');

    expect(executeCommand).toHaveBeenCalledTimes(2);
    const rows = logRows(dashboard.container);
    expect(rows).toHaveLength(before + 1);
    expect(rows[0].textContent).toContain('ACK');
  });
});

/**
 * THRESHOLD-LABEL (audit) — the RW-2 MOTOR CURRENT tile announces a fault with
 * `(rw2?.currentDrawAmps ?? 0) > 0.6` (TelemetryDashboard.tsx:374), but its caption
 * read `Threshold: < 0.50 A` — a number the code never checks. That is a UI string
 * claiming a threshold the code does not perform: an operator told the limit is
 * 0.50 A watching the tile sit NOMINAL at 0.55 A is being told the satellite is
 * fine when it has already crossed the stated line. The 0.6 trip is the single-
 * sourced `ADCS_FAULT_TRIP_CURRENT_AMPS` (src/shared/fodThresholds.ts), so the
 * caption must name THAT value, never a different literal.
 */
describe('THRESHOLD-LABEL — the RW-2 caption names the value the tile actually trips on', () => {
  /** The `Threshold: …` caption under the RW-2 MOTOR CURRENT tile (ADCS tab). */
  function rw2ThresholdCaption(container: HTMLElement): string {
    const cap = Array.from(container.querySelectorAll('div')).find(
      (el) => (el.textContent ?? '').trim().startsWith('Threshold:'),
    );
    if (!cap) throw new Error('RW-2 threshold caption not found in the ADCS tab');
    return (cap.textContent ?? '').trim();
  }

  it('states the single-sourced fault-trip current, not a different number', () => {
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    const caption = rw2ThresholdCaption(container);
    // RED on the pre-fix `Threshold: < 0.50 A`: the tile trips at 0.6, so a 0.50
    // caption describes a threshold that does not exist.
    // FP-ARTIFACT (reviewer): assert the value the caption ITSELF formats — the caption
    // is `ADCS_FAULT_TRIP_CURRENT_AMPS.toFixed(2)` (TelemetryDashboard.tsx), so match
    // that string, not a rebuilt one. Rebuilding via `0.${ADCS_FAULT_TRIP_CURRENT_AMPS *
    // 100}` is only green today by coincidence (0.6 * 100 === 60 exactly); a trip of 0.55
    // would rebuild to "55.00000000000001" and the assertion would falsely fail even though
    // the caption correctly prints "0.55". Matching `.toFixed(2)` is what the code does.
    expect(caption).toContain(ADCS_FAULT_TRIP_CURRENT_AMPS.toFixed(2));
    expect(caption).not.toContain('0.50');
  });
});

/**
 * CELL2-WARN-TIER (audit) — the EPS "CELL #2 TEMPERATURE" tile annunciates a fault with
 * the private literal `(…?.temperatureC ?? 0) > 40` (TelemetryDashboard.tsx:436), and its
 * caption prints the SECOND private literal "Limit: 45°C" (TelemetryDashboard.tsx:450).
 * Neither is a value the tile actually trips on, and neither is the tier the twin classifies
 * with.
 *
 * The twin classifies cell #2's temperature with ONE single-sourced tier: the engine fires
 * `bat_cell2_warn` on `isFodBatteryWarning(cell2.temperatureC)`
 * (physicsEngine.ts:1091-1097), whose tier is `FOD_THRESHOLDS.eps.batteryCell.warningTempC`
 * (35 °C). The `> 40` in the tile is a private copy that drifts from it in BOTH directions:
 *
 *   - 35 < T ≤ 40: the twin has already raised a battery warning, yet the tile stays NOMINAL.
 *     An operator watching cell #2 climb reads "fine" across the whole 35–40 °C band the
 *     engine is already alarming on.
 *   - 40 < T ≤ 45: the tile turns red on a tier (40) the twin has no notion of, and the
 *     caption then names 45 — a tier (emergency, which is temperature AND low voltage via
 *     `isFodBatteryEmergency`) the tile never checks.
 *
 * This is the exact defect W60 (CCS-THRESH) closed for the SAME field in the sibling
 * CCSDS packet inspector: that suite (CCSDSPacketInspectorModal.thresholds.test.tsx:12,311)
 * names `> 40` as "a number that corresponds to nothing in [the] [shared] [thresholds]" and
 * routes the gate to `isFodBatteryWarning` / the 35 °C tier. The TelemetryDashboard tile is
 * the same private-literal defect W60 left here — a different surface reading the same
 * reading with a threshold the single source does not publish.
 *
 * The single-sourced value (not a restated 35) drives the assertion, so the test cannot
 * drift from the tier it is checking.
 */
describe('CELL2-WARN-TIER — the cell #2 tile trips on the single-sourced warning tier', () => {
  /** The "Limit: …" caption under the CELL #2 TEMPERATURE tile (EPS tab). */
  function cell2LimitCaption(container: HTMLElement): string {
    const cap = Array.from(container.querySelectorAll('div')).find(
      (el) => (el.textContent ?? '').trim().startsWith('Limit:'),
    );
    if (!cap) throw new Error('cell #2 limit caption not found in the EPS tab');
    return (cap.textContent ?? '').trim();
  }

  it('annunciates a warning-tier excursion the private > 40 literal misses', () => {
    // 38 °C is over the single-sourced warning tier (35) — the twin already raises
    // `bat_cell2_warn` at it — but under the tile's private `> 40` trip, so the tile
    // stays NOMINAL while the engine is alarming.
    const excursion: SatelliteState = {
      ...BASE,
      battery: {
        ...BASE.battery,
        cells: [cell(1), { ...cell(2), temperatureC: 38 }, cell(3), cell(4)],
      },
    };
    const { container } = render(
      <TelemetryDashboard
        state={excursion}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    // Guard the premise: 38 °C IS a warning-tier excursion per the single source.
    expect(isFodBatteryWarning(38)).toBe(true);
    expect(38 > FOD_THRESHOLDS.eps.batteryCell.warningTempC).toBe(true);

    // RED on the pre-fix `> 40` trip: 38 is below it, so the tile stays nominal even
    // though the twin classifies this cell as warning.
    const tile = tileValue(container, 'CELL #2 TEMPERATURE');
    expect(tile.text).toBe('38.0 °C');
    expect(tile.className).toContain('text-mcc-critical');
  });

  it('names the single-sourced warning tier in its caption, not the 45 it does not check', () => {
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);

    const caption = cell2LimitCaption(container);
    // RED on the pre-fix "Limit: 45°C": 45 is the EMERGENCY tier, which the engine only
    // reaches as a temperature-AND-low-voltage conjunction (isFodBatteryEmergency), and
    // this tile checks neither. The caption must name the tier the tile actually trips on.
    expect(caption).toContain(String(FOD_THRESHOLDS.eps.batteryCell.warningTempC));
    expect(caption).not.toContain('45');
  });
});

/**
 * RW2-TEMP-TIER (fix-console) — the ADCS "RW-2 TEMPERATURE" tile annunciated a fault with
 * the private literal `(rw2?.temperatureC ?? 0) > 35` (TelemetryDashboard.tsx:387). 35 °C is
 * the BATTERY-CELL warning tier (`FOD_THRESHOLDS.eps.batteryCell.warningTempC` — the tier the
 * engine raises `bat_cell2_warn` on), NOT the reaction wheel's. The wheel's red trip is the
 * single-sourced CRITICAL temperature the twin classifies with: `physicsEngine.ts:1018` alarms
 * `adcs_rw2_critical` on `rw2.temperatureC > THRESHOLDS.rw2Temp.critC`, and
 * `fodThresholdPhysicsContract.test.ts:9` pins `THRESHOLDS.rw2Temp.critC ===
 * FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC` (45 °C). So across the whole 36–44 °C band the
 * dashboard painted the wheel critical-red while the twin held it healthy. The sibling CELL #2
 * tile was already routed to its single-sourced tier (CELL2-WARN-TIER) one tab over, and the
 * RW-2 MOTOR CURRENT trip is the shared `ADCS_FAULT_TRIP_CURRENT_AMPS`; this was the one RW-2
 * tile left on a private literal, with no caption naming the trip, so the drift was invisible.
 *
 * The single-sourced value (not a restated 45) drives the assertions, so the test cannot drift
 * from the tier it is checking.
 */
describe('RW2-TEMP-TIER — the RW-2 temperature tile trips on the single-sourced wheel crit tier', () => {
  /**
   * The RW-2 TEMPERATURE tile (ADCS tab) is `<div>LABEL</div><div>VALUE</div><div>CAPTION</div>`.
   * Returns the value element (for text + className) and the caption text, so the trip and its
   * label are asserted from the SAME single source and cannot drift apart.
   */
  function rw2TempTile(container: HTMLElement): { valueEl: HTMLElement; caption: string } {
    const labelDiv = Array.from(container.querySelectorAll('div')).find(
      (el) => el.textContent?.trim() === 'RW-2 TEMPERATURE',
    );
    if (!labelDiv) throw new Error('RW-2 TEMPERATURE tile not found in the ADCS tab');
    const valueEl = labelDiv.nextElementSibling;
    if (!(valueEl instanceof HTMLElement)) throw new Error('RW-2 TEMPERATURE value not found');
    const caption = (valueEl.nextElementSibling?.textContent ?? '').trim();
    return { valueEl, caption };
  }

  const withRw2Temp = (temperatureC: number): SatelliteState => ({
    ...BASE,
    reactionWheels: [wheel(1, 0.25, 24), wheel(2, 0.412, temperatureC)],
  });

  it('stays NOMINAL in the 35–45 °C band the old battery-tier literal painted critical', async () => {
    // 38 °C: over the BATTERY warning tier (35) but under the WHEEL crit tier (45).
    const { container } = render(
      <TelemetryDashboard
        state={withRw2Temp(38)}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    // Load-bearing preconditions (mirror the CCSDS threshold pin): 38 IS a battery-warning
    // excursion but NOT a wheel-critical one — the band the old `> 35` got wrong.
    expect(38 > FOD_THRESHOLDS.eps.batteryCell.warningTempC).toBe(true);
    expect(38 > FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC).toBe(false);

    const { valueEl } = rw2TempTile(container);
    expect((valueEl.textContent ?? '').trim()).toBe('38.0 °C');
    // RED on the pre-fix `> 35`: 38 is above it, so the tile was critical-red while the
    // twin (critC 45) classifies this wheel healthy.
    expect(valueEl.className).not.toContain('text-mcc-critical');
  });

  it('goes critical once the wheel crosses the single-sourced crit tier', async () => {
    const { container } = render(
      <TelemetryDashboard
        state={withRw2Temp(FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC + 1)}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    expect(FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC + 1 > FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC).toBe(true);
    const { valueEl } = rw2TempTile(container);
    expect(valueEl.className).toContain('text-mcc-critical');
  });

  it('names the single-sourced wheel crit tier in its caption, not the battery tier it never checks', async () => {
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    const { caption } = rw2TempTile(container);
    // RED on the pre-fix caption "Bearing Friction Bay": it named no trip at all, so a
    // 35→45 change stayed green.
    expect(caption).toContain(String(FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC));
    // 35 is the battery tier — the value the pre-fix trip wrongly used.
    expect(caption).not.toContain(String(FOD_THRESHOLDS.eps.batteryCell.warningTempC));
  });
});

/**
 * RW2-CURRENT-TIER (fix-console, sweep) — the RW-2 MOTOR CURRENT tile annunciated with the
 * private literal `(rw2?.currentDrawAmps ?? 0) > 0.6` (TelemetryDashboard.tsx:377). 0.6 is
 * exactly the single-sourced `ADCS_FAULT_TRIP_CURRENT_AMPS` (src/shared/fodThresholds.ts) — the
 * value the sibling tile was documented to already use — so this is a value-preserving
 * single-source (no behavioral regression to catch): the literal now points at the constant, and
 * the caption is derived from it, so trip and label cannot drift. The THRESHOLD-LABEL test above
 * pins the caption; this pins the TRIP boundary itself.
 */
describe('RW2-CURRENT-TIER — the RW-2 current tile trips on the single-sourced fault-trip constant', () => {
  const withRw2Current = (currentDrawAmps: number): SatelliteState => ({
    ...BASE,
    reactionWheels: [wheel(1, 0.25, 24), wheel(2, currentDrawAmps, 30)],
  });

  it('annunciates critical above ADCS_FAULT_TRIP_CURRENT_AMPS', async () => {
    const { container } = render(
      <TelemetryDashboard
        state={withRw2Current(ADCS_FAULT_TRIP_CURRENT_AMPS + 0.05)}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();
    expect(tileValue(container, 'RW-2 MOTOR CURRENT').className).toContain('text-mcc-critical');
  });

  it('stays nominal below the trip', async () => {
    const { container } = render(
      <TelemetryDashboard
        state={withRw2Current(ADCS_FAULT_TRIP_CURRENT_AMPS - 0.05)}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();
    expect(tileValue(container, 'RW-2 MOTOR CURRENT').className).not.toContain('text-mcc-critical');
  });
});

/**
 * ABSENT-SAMPLE (audit) — the strip-chart history accumulator coalesced an ABSENT reading to
 * 0 (TelemetryDashboard.tsx:183-198: `rw1_amps … || 0`, `bat_soc: … ?? 0`, `pitch_rate: …
 * ?? 0`, `bus_v: … ?? 0`, `tank_pressure: … ?? 0`). The tiles beside the chart render
 * `NO DATA` for exactly this case (readTelemetry, :59); the chart path bypassed it. A dropped
 * frame therefore plotted a flat 0 A / 0 V / 0 Bar line — indistinguishable from a real zero —
 * under a tile that says NO DATA. The fix carries the absence through as a non-finite marker
 * (NaN) so the line can BREAK at the gap.
 *
 * Red-on-revert: revert any field to `?? 0`/`|| 0` and its sample becomes a finite 0, so the
 * matching `Number.isFinite(...) === false` assertion below fails with "... expected false,
 * received true".
 */
describe('ABSENT-SAMPLE — an absent reading is carried as absence, not a plotted zero', () => {
  /** Number of finite samples among the RW channels that a missing wheel would zero. */
  function finiteCount(container: HTMLElement): number {
    const probe = container.querySelector('[data-testid="rw-chart-probe"]');
    if (!probe) throw new Error('lazy chart subtree never rendered');
    return Array.from(probe.querySelectorAll('[data-testid^="rw-pt-"]')).reduce((n, el) => {
      return (
        n +
        (['data-rw1', 'data-rw2', 'data-rw3'].filter((a) =>
          Number.isFinite(Number(el.getAttribute(a))),
        ).length > 0
          ? 1
          : 0)
      );
    }, 0);
  }

  it('carries an absent wheel current through as non-finite, never 0 A', async () => {
    const missingAll: SatelliteState = { ...BASE, reactionWheels: [] };
    const { container } = render(
      <TelemetryDashboard
        state={missingAll}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    // RED on `|| 0`: each absent wheel rendered a finite 0.000 A.
    for (const key of ['rw1', 'rw2', 'rw3'] as const) {
      expect(Number.isFinite(Number(latestChannelRaw(container, key))), `${key} was coalesced`).toBe(false);
    }
    // The whole sample is absent — there is no finite series value to plot.
    expect(finiteCount(container)).toBe(0);
  });

  it('carries absent bus voltage / SoC / pitch rate / tank pressure through as non-finite', async () => {
    const missing: SatelliteState = {
      ...BASE,
      battery: { ...BASE.battery, busVoltageV: null as unknown as number, stateOfChargePct: null as unknown as number },
      attitude: { ...BASE.attitude, ratesDegS: [0.001, null as unknown as number, 0.001] },
      propulsion: { ...BASE.propulsion, tankPressureBar: null as unknown as number },
    };
    const { container } = render(
      <TelemetryDashboard
        state={missing}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    // RED on `?? 0`: every one of these plotted a plausible 0.
    expect(Number.isFinite(Number(latestAuxRaw(container, 'bat-soc')))).toBe(false);
    expect(Number.isFinite(Number(latestAuxRaw(container, 'pitch-rate')))).toBe(false);
    expect(Number.isFinite(Number(latestAuxRaw(container, 'bus-v')))).toBe(false);
    expect(Number.isFinite(Number(latestAuxRaw(container, 'tank-pressure')))).toBe(false);
  });

  it('still plots a REAL zero reading as a finite 0, not as absence (control)', async () => {
    // The falsy-vs-absent trap: a genuine 0 A wheel / 0 Bar tank is telemetry and must plot.
    const zeroed: SatelliteState = {
      ...BASE,
      reactionWheels: [wheel(1, 0, 24), wheel(2, 0, 30), wheel(3, 0, 22.5)],
      propulsion: { ...BASE.propulsion, tankPressureBar: 0 },
    };
    const { container } = render(
      <TelemetryDashboard
        state={zeroed}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    expect(latestChannelRaw(container, 'rw2')).toBe('0');
    expect(latestChannelRaw(container, 'rw1')).toBe('0');
    expect(latestAuxRaw(container, 'tank-pressure')).toBe('0');
  });
});

/**
 * SOLAR-ABSENT (audit) — the SOLAR GENERATION tile summed `(solarArrays[0]?.powerWatts ?? 0) +
 * (solarArrays[1]?.powerWatts ?? 0)` (TelemetryDashboard.tsx:451). A missing array silently
 * contributed 0, so one missing → half the real total shown as if it were the whole, both
 * missing → a confident "0.0 W". Both are absent data dressed as a measurement. Every sibling
 * tile routes through readTelemetry; this one did not.
 */
describe('SOLAR-ABSENT — the solar tile never fabricates a total from missing arrays', () => {
  it('renders NO DATA when BOTH arrays are missing (was "0.0 W")', () => {
    const noSolar: SatelliteState = { ...BASE, solarArrays: [] };
    const { container } = render(
      <TelemetryDashboard
        state={noSolar}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);
    // RED on the pre-fix expression: both `?? 0` → "0.0 W".
    expect(tileValue(container, 'SOLAR GENERATION').text).toBe('NO DATA W');
  });

  it('renders NO DATA, not half the total, when ONE array is missing', () => {
    // Port present (160 W), starboard absent. The pre-fix sum yields "160.0 W" — which
    // reads as the FULL generation while the starboard wing is simply not reported.
    const oneWing: SatelliteState = { ...BASE, solarArrays: [solar('Port', 160)] };
    const { container } = render(
      <TelemetryDashboard
        state={oneWing}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);
    expect(tileValue(container, 'SOLAR GENERATION').text).toBe('NO DATA W');
  });

  it('still renders the real total when both arrays report (control)', () => {
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    openEpsTab(container);
    // BASE: Port 160 + Starboard 158 = 318.0 W.
    expect(tileValue(container, 'SOLAR GENERATION').text).toBe('318.0 W');
  });
});

/**
 * ALARM-EMPTY (audit) — the annunciator keyed GREEN on LIST EMPTINESS (TelemetryDashboard.tsx:
 * 280-286: `alarms.length === 0 ? <span>ALL SUBSYSTEMS NOMINAL (GREEN)</span>`). An empty or
 * absent alarm FEED is not, by itself, a healthy reading — it is the absence of a reading.
 * Claiming "ALL SUBSYSTEMS NOMINAL (GREEN)" there asserts a health the console has not been told.
 * GREEN now requires a POSITIVE health signal: a present feed AND a healthy real measurement
 * (globalHealth finite and ≥ the flt-health warnLow band, channelCatalog.ts:66 = 70).
 */
describe('ALARM-EMPTY — green requires a healthy reading, not merely an empty list', () => {
  it('does NOT claim ALL SUBSYSTEMS NOMINAL on an empty feed with no healthy reading', () => {
    // The unevaluated/cold case: an empty list AND no health measurement in state.
    const noHealth = { ...BASE, globalHealth: Number.NaN };
    const { container } = render(
      <TelemetryDashboard
        state={noHealth}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    // RED on `alarms.length === 0`: an empty list alone announced GREEN.
    expect(container.textContent).not.toContain('ALL SUBSYSTEMS NOMINAL');
    expect(container.textContent).toContain('ALARM FEED — NO DATA');
  });

  it('does NOT claim ALL SUBSYSTEMS NOMINAL when global health is below the warnLow band', () => {
    // 60% is under the flt-health warnLow (70) — an unhealthy real reading. The pre-fix banner
    // ignored health entirely and went green on the empty list.
    const unhealthy = { ...BASE, globalHealth: 60 };
    const { container } = render(
      <TelemetryDashboard
        state={unhealthy}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    expect(container.textContent).not.toContain('ALL SUBSYSTEMS NOMINAL');
    expect(container.textContent).toContain('ALARM FEED — NO DATA');
  });

  it('does not throw and does not claim GREEN on an ABSENT (undefined) alarm feed', () => {
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={undefined as unknown as AlarmItem[]}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    // RED on `alarms.length`: an absent feed threw on `.length` before the fix and also
    // asserted GREEN.
    expect(container.textContent).not.toContain('ALL SUBSYSTEMS NOMINAL');
    expect(container.textContent).toContain('ALARM FEED — NO DATA');
  });

  it('DOES claim ALL SUBSYSTEMS NOMINAL when the feed is present and the reading is healthy (control)', () => {
    // A live, evaluated feed with no active alarms AND a healthy globalHealth (96 ≥ 70) is a
    // positive health signal, so GREEN is honest here.
    const { container } = render(
      <TelemetryDashboard
        state={BASE /* globalHealth: 96 */}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    expect(container.textContent).toContain('ALL SUBSYSTEMS NOMINAL');
  });

  it('still annunciates a real active alarm (control)', () => {
    const active: AlarmItem[] = [
      {
        id: 'e1',
        timestamp: 0,
        subsystem: 'adcs',
        component: 'RW-2',
        severity: 'critical',
        title: 'RW2 overcurrent',
        message: 'RW2 overcurrent',
        acknowledged: false,
        cleared: false,
      },
    ];
    const { container } = render(
      <TelemetryDashboard
        state={{ ...BASE, activeAlarmsCount: 1 }}
        alarms={active}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    expect(container.textContent).toContain('RW2 overcurrent');
  });
});

/**
 * FEED-HEALTHY-LIVE (item 7) — the banner's warnLow band is resolved LIVE
 * through channelResolver (`getChannel('flt-health')?.limits?.warnLow ?? 70`,
 * TelemetryDashboard.tsx:377-ish), not frozen as a module const. These pins
 * drive the REAL resolver via setActiveProfile (restored to the bundled
 * catalog by the suite's afterEach). RED-before: a hardcoded 70 would keep
 * globalHealth 80 GREEN under a profile that moved warnLow to 90, and would
 * keep 60 NO DATA under a profile that moved it to 50.
 */
function profileWithWarnLow(warnLow: number | undefined): SpacecraftProfile {
  const def = {
    id: 'flt-health',
    title: 'GLOBAL HEALTH',
    unit: '%',
    range: { min: 0, max: 100 },
    nominalValue: 95,
    ...(warnLow === undefined ? {} : { limits: { warnLow, redlineLow: 40 } }),
  };
  return {
    id: 'warnlow-pin',
    name: 'warnLow pin',
    schemaVersion: 1,
    channels: [def],
    faults: { enabled: [], defaults: {} },
    spacecraft: null,
    packets: null,
    getChannel: (id: string) => (id === 'flt-health' ? def : undefined),
    isTelemetered: () => false,
    getExtractor: () => undefined,
  };
}

describe('FEED-HEALTHY-LIVE — the banner threshold follows the active profile', () => {
  it('treats globalHealth 80 as NO DATA when the profile moves warnLow to 90', () => {
    setActiveProfile(profileWithWarnLow(90));
    const { container } = render(
      <TelemetryDashboard
        state={{ ...BASE, globalHealth: 80 }}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    // 80 ≥ bundled 70 (GREEN pre-fix) but < profile 90.
    expect(container.textContent).not.toContain('ALL SUBSYSTEMS NOMINAL');
    expect(container.textContent).toContain('ALARM FEED — NO DATA');
  });

  it('treats globalHealth 60 as GREEN when the profile moves warnLow to 50', () => {
    setActiveProfile(profileWithWarnLow(50));
    const { container } = render(
      <TelemetryDashboard
        state={{ ...BASE, globalHealth: 60 }}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    // 60 < bundled 70 (NO DATA pre-fix) but ≥ profile 50.
    expect(container.textContent).toContain('ALL SUBSYSTEMS NOMINAL');
  });

  it('falls back to 70 when the profile channel carries no limits', () => {
    setActiveProfile(profileWithWarnLow(undefined));
    const { container } = render(
      <TelemetryDashboard
        state={{ ...BASE, globalHealth: 60 }}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    // No limits → `?? 70`: 60 is still below the band.
    expect(container.textContent).not.toContain('ALL SUBSYSTEMS NOMINAL');
    expect(container.textContent).toContain('ALARM FEED — NO DATA');
  });
});

/**
 * SEED-LOG (audit) — two HARDCODED uplink-terminal entries were seeded at first paint
 * (TelemetryDashboard.tsx:111-114):
 *   "CCSDS TM/TC SYNC OK — 100 Hz PHYSICS / 10 Hz TELEMETRY" at T-00:02:15
 *   "DOWNLINK CARRIER LOCKED (2.048 Mbps) — ISTRAC GS-1"        at T-00:01:40
 * They are fabricated success events, stamped with fabricated T- times, as if they occurred
 * this run — and "100 Hz PHYSICS" restates a rate this transport does not run (the tick is
 * 100 ms / 10 Hz). A cold terminal must read cold, not as a run that already succeeded.
 */
describe('SEED-LOG — the terminal is cold at first paint, with no fabricated run events', () => {
  it('starts with no fabricated command-log entries', () => {
    const { container } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    // RED on the seed array: two rows are present before any command is sent.
    expect(logRows(container)).toHaveLength(0);
    expect(container.textContent).not.toContain('CCSDS TM/TC SYNC OK');
    expect(container.textContent).not.toContain('DOWNLINK CARRIER LOCKED');
    // And the unbacked rate claim is gone with it.
    expect(container.textContent).not.toContain('100 Hz PHYSICS');
  });

  it('stamps a real uplink log line with mission time (T+), not the wall clock', () => {
    // MISSION-TIME-AXIS (finding 6, surfacing on the terminal): the same wall-clock domain
    // drift the strip x-axis carried. CommandConsole (the sibling uplink surface) stamps T+;
    // this terminal used `new Date().toLocaleTimeString` → "HH:MM:SS", a different domain.
    const { container } = render(
      <TelemetryDashboard
        state={BASE /* missionTimeSeconds: 42.4 */}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    submitTerminal(container, 'ZZZ_NOT_A_FLIGHT_COMMAND');
    const row = logRows(container)[0]?.textContent ?? '';
    const stampMatch = row.match(/^\[([^\]]+)\]/);
    expect(stampMatch, `no [stamp] on log row: ${row}`).not.toBeNull();
    // RED on the wall-clock stamp: renders "HH:MM:SS" with no T+ prefix.
    expect(stampMatch![1]).toMatch(/^T\+\d{3}:\d{2}:\d{2}$/);
    expect(stampMatch![1]).toBe(formatMissionClock(BASE.missionTimeSeconds, CLOCK_3H));
  });
});

/**
 * MISSION-TIME-AXIS (audit) — the strip chart stamped each sample with
 * `new Date().toLocaleTimeString('en-US', …)` (TelemetryDashboard.tsx:189): WALL clock, on a
 * console where every other surface speaks mission time (T+). During a mission-clock HOLD the
 * twin keeps ticking while mission time freezes, so the strip's x-axis advanced on a different
 * domain than the data it labelled.
 */
describe('MISSION-TIME-AXIS — the strip chart x-axis is mission time, not wall clock', () => {
  it('stamps each sample with a T+ mission-clock label', async () => {
    const { container } = render(
      <TelemetryDashboard
        state={BASE /* missionTimeSeconds: 42.4 */}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    const times = chartTimes(container);
    expect(times.length).toBeGreaterThan(0);
    for (const t of times) {
      // Mission-clock shape: T+HH:MM:SS. RED on the wall-clock toLocaleTimeString stamp,
      // which renders "HH:MM:SS" with no T+ prefix.
      expect(t).toMatch(/^T\+\d{3}:\d{2}:\d{2}$/);
    }
    // And it carries the actual mission-elapsed value, via the shared formatter.
    expect(times[times.length - 1]).toBe(formatMissionClock(BASE.missionTimeSeconds, CLOCK_3H));
  });
});


/**
 * RUN-RESTART — the private 30-point strip must reset when the run identity
 * changes, exactly as twinStore clears its own history on spacecraft/scenario
 * restart (twinStore commits { history: [] }; trendRecorder.ts:482-484).
 * Pre-fix the dashboard accumulator had no reset: the old vehicle's T+18000
 * samples persisted and the new run appended at T+0 BEHIND them, plotting
 * two vehicles as one continuous trace. RED-before: rerendering across the
 * reset with a rewound mission clock kept the old T+18000 point in
 * `chartTimes`; GREEN-after: only the new-run samples remain.
 * Spacecraft-model identity is the second arm of the same detection.
 * (The wall-clock alarm-sampling cadence is a separate design item and is
 * not touched here.)
 */
describe('RUN-RESTART — strip history resets when the run identity changes', () => {
  it('drops old-run T+18000 samples across a mission-time rewind', async () => {
    const oldRun: SatelliteState = { ...BASE, missionTimeSeconds: 18000.9 };
    const { container, rerender } = render(
      <TelemetryDashboard
        state={oldRun}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();
    const oldTimes = chartTimes(container);
    expect(oldTimes.length).toBeGreaterThan(0);
    expect(oldTimes[oldTimes.length - 1]).toBe(formatMissionClock(18000.9, CLOCK_3H));

    // twinStore reset boundary: mission time rewound to a fresh run's T+0.
    const newRun: SatelliteState = { ...BASE, missionTimeSeconds: 0.9 };
    rerender(
      <TelemetryDashboard
        state={newRun}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    const after = chartTimes(container);
    // RED-before: [T+18000…, T+000:00:00] — two vehicles as one trace.
    expect(after).not.toContain(formatMissionClock(18000.9, CLOCK_3H));
    expect(after).toEqual([formatMissionClock(0.9, CLOCK_3H)]);
  });

  it('drops old-run samples when the spacecraft model changes at the same mission second', async () => {
    // Item 2 discrimination: the new vehicle carries DIFFERENT telemetry at
    // the SAME mission second. The pre-fix pin reused identical BASE
    // telemetry and asserted only the data-time label [42] — the sampler
    // gate (`curSec !== lastSampleSecondRef`) yields that same [42] with
    // NO reset at all, so the pin passed on the defective code. Now the
    // chart VALUES must replace: old SOC/RW2 must be gone, new ones shown.
    const otherModel = { ...BASE.spacecraftModel, id: 'other-vehicle' };
    const oldAmps = BASE.reactionWheels.map((w) => wheel(w.id, 0.111, 24));
    const newAmps = BASE.reactionWheels.map((w) => wheel(w.id, 0.222, 24));
    const oldRun: SatelliteState = {
      ...BASE,
      reactionWheels: oldAmps,
      battery: { ...BASE.battery, stateOfChargePct: 55 },
    };
    const { container, rerender } = render(
      <TelemetryDashboard
        state={oldRun /* missionTimeSeconds: 42.4, pixxel-1 */}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();
    expect(chartTimes(container)).toEqual([formatMissionClock(BASE.missionTimeSeconds, CLOCK_3H)]);
    expect(latestAuxRaw(container, 'bat-soc')).toBe('55');
    const seen = watchChartValues(container);

    rerender(
      <TelemetryDashboard
        state={{
          ...oldRun,
          spacecraftModel: otherModel,
          reactionWheels: newAmps,
          battery: { ...BASE.battery, stateOfChargePct: 77 },
        }}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();
    for (const v of watchChartValues(container)) seen.add(v);

    // Same mission second, new vehicle: the strip must restart (and the
    // sampler re-fires for the new run's first second rather than being
    // gated out by lastSampleSecondRef) — and the VALUES must be the new
    // vehicle's. RED-before (no reset): the sampler gate keeps the old
    // point, so bat_soc stays 55 and rw2 stays 0.111.
    expect(chartTimes(container)).toEqual([formatMissionClock(BASE.missionTimeSeconds, CLOCK_3H)]);
    expect(latestAuxRaw(container, 'bat-soc')).toBe('77');
    expect(latestChannelRaw(container, 'rw2')).toBe('0.222');
    // The old vehicle's tuple never reappears under the new run's label.
    const t42 = formatMissionClock(BASE.missionTimeSeconds, CLOCK_3H);
    expect(seen.has(`${t42}|0.111|55`)).toBe(true); // it WAS the old run's point
    expect([...seen].filter((v) => v.startsWith(`${t42}|`))).toEqual([`${t42}|0.111|55`, `${t42}|0.222|77`]);
  });

  it('does NOT reset on a normal forward tick (control)', async () => {
    const { container, rerender } = render(
      <TelemetryDashboard
        state={{ ...BASE, missionTimeSeconds: 10.4 }}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();
    rerender(
      <TelemetryDashboard
        state={{ ...BASE, missionTimeSeconds: 11.4 }}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();

    // Forward seconds accumulate; a reset here would silently truncate
    // every normal run's strip to a single point.
    expect(chartTimes(container)).toEqual([
      formatMissionClock(10.4, CLOCK_3H),
      formatMissionClock(11.4, CLOCK_3H),
    ]);
  });

  it('drops T+18000 samples on a same-vehicle scenario restart at the same second (generation arm)', async () => {
    // Item 1 pin: handleSelectScenario commits { history: [] } WITHOUT
    // rewinding missionTimeSeconds or changing the model (same vehicle,
    // same-or-any second), so neither the rewind arm nor the identity arm
    // can see the restart. Only the run-generation bump (route a) fires.
    // RED-before: the pre-restart T+18000 point survives and the
    // post-restart sample continues the trace behind it.
    const oldRun: SatelliteState = { ...BASE, missionTimeSeconds: 18000.9 };
    const { container, rerender } = render(
      <TelemetryDashboard
        state={oldRun}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();
    const seen = watchChartValues(container);
    expect([...seen].some((v) => v.startsWith(`${formatMissionClock(18000.9, CLOCK_3H)}|`))).toBe(true);

    // Same vehicle, same mission second, NEW telemetry — the restart frame.
    // twinStore's bump is driven through the mocked accessor (beforeEach
    // reset it to 0), exactly as the real store bumps it inside
    // handleSelectScenario's history-clearing commit.
    const restarted: SatelliteState = {
      ...BASE,
      missionTimeSeconds: 18000.9,
      reactionWheels: BASE.reactionWheels.map((w) => wheel(w.id, 0.333, 24)),
      battery: { ...BASE.battery, stateOfChargePct: 66 },
    };
    runGenerationMock.value = 1;
    rerender(
      <TelemetryDashboard
        state={restarted}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    await flushLazyChart();
    for (const v of watchChartValues(container)) seen.add(v);

    // Strip cleared + sampler re-armed: exactly the post-restart point.
    expect(chartTimes(container)).toEqual([formatMissionClock(18000.9, CLOCK_3H)]);
    expect(latestChannelRaw(container, 'rw2')).toBe('0.333');
    expect(latestAuxRaw(container, 'bat-soc')).toBe('66');
    const t18000 = formatMissionClock(18000.9, CLOCK_3H);
    // The pre-restart VALUE (0.412 A / 91%) never appears under the new run.
    expect(seen.has(`${t18000}|0.412|91`)).toBe(true); // it WAS the old run's point
    expect([...seen].filter((v) => v.startsWith(`${t18000}|`))).toEqual([
      `${t18000}|0.412|91`,
      `${t18000}|0.333|66`,
    ]);
  });

  it('clears the command log when the vehicle changes (item 6)', async () => {
    const { container, rerender } = render(
      <TelemetryDashboard
        state={BASE}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );
    submitTerminal(container, 'ZZZ_NOT_A_FLIGHT_COMMAND');
    expect(logRows(container)).toHaveLength(1);
    expect(logRows(container)[0]!.textContent).toContain('REJECT');

    const otherModel = { ...BASE.spacecraftModel, id: 'other-vehicle' };
    rerender(
      <TelemetryDashboard
        state={{ ...BASE, spacecraftModel: otherModel }}
        alarms={NO_ALARMS}
        onAcknowledgeAlarm={() => undefined}
        onExecuteCommand={executeCommand}
      />,
    );

    // RED-before: commandLogs was never reset, so the old vehicle's REJECT
    // line survived the switch and read as part of the new run's log.
    expect(logRows(container)).toHaveLength(0);
  });
});
