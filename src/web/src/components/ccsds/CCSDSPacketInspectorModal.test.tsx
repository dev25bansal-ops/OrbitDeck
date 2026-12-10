/**
 * NEW-CCS-1 (2026-10-02) — the ADCS anomaly term of the demo packet builder.
 *
 * `CCSDSPacketInspectorModal.tsx` used to re-state the RW-2 fault gate locally as
 * `rw2 && (currentDrawAmps > 0.6 || temperatureC > 35)` and feed it to `hasAnomaly`.
 * The authoritative predicate — `isRw2Fault` in saraswatiToolUseService.ts:118 (K1-15) —
 * carries a third clause, `frictionCoeff > 0.03`, and friction is the DRIVING variable of
 * the engine's RW2_BEARING_DEGRADATION fault: physicsEngine.ts:949-950 derive
 * `currentDrawAmps` and `temperatureC` FROM `frictionCoeff`. So a wheel at nominal amps
 * and nominal temperature but mu=0.0500 was stamped VALID here while the SARASWATI tools
 * on the very same state printed the RW-2 root cause.
 *
 * Pinned at the DOM, not at the expression: the STATUS cell of the generated packet row.
 * Against the pre-fix bytes the friction-only case renders 'VALID' (RED); after routing
 * the gate through the shared predicate it renders 'ANOMALY'. The healthy control proves
 * the change did not make the term constant-true, and the amps-only case proves the two
 * clauses the local copy DID have still work (parity, not regression).
 *
 * Determinism: `Math.random` is stubbed as 0 on the FIRST call and 0.5 afterwards. That
 * fixes the APID pick at `apids[0]` (0x101 ADCS_ATTITUDE_ESTIMATION) and keeps the 2 %
 * CRC-corruption roll negative, so the STATUS cell is decided by `hasAnomaly` alone —
 * the CRC-FAIL branch takes precedence over the ANOMALY branch and would mask it.
 * The randomness itself is deliberately untouched by the fix (fleet lead declined it);
 * stubbing it here only makes the assertion deterministic.
 *
 * Fixture policy: complete `SatelliteState` literals, no `as unknown as` — a field rename
 * in types/satellite.ts must fail here, not pass silently. Duplicated from the colocated
 * service suite because scope forbids me from creating a shared fixture module.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type {
  BatteryCellState,
  ComponentStatus,
  ReactionWheelState,
  SatelliteState,
  SolarArrayState,
  ThermalNodeState,
  ThermalNodeId,
} from '../../types/satellite';
import { CCSDSPacketInspectorModal } from './CCSDSPacketInspectorModal';

const wheel = (overrides: Partial<ReactionWheelState> = {}): ReactionWheelState => ({
  id: 2,
  serialNumber: 'RW-SIN-0143',
  speedRpm: 1800,
  targetSpeedRpm: 1800,
  currentDrawAmps: 0.38,
  temperatureC: 24.1,
  frictionCoeff: 0.011,
  health: 99,
  status: 'nominal',
  isActive: true,
  ...overrides,
});

const cell = (id: number, overrides: Partial<BatteryCellState> = {}): BatteryCellState => ({
  id,
  voltageV: 4.1,
  temperatureC: 22,
  stateOfChargePct: 91,
  currentDrawAmps: 0.93,
  status: 'nominal',
  ...overrides,
});

const array = (panel: SolarArrayState['panel'], powerWatts: number): SolarArrayState => ({
  panel,
  sunAngleDeg: 12,
  voltageV: 28.1,
  currentAmps: powerWatts / 28.1,
  powerWatts,
  isDeployed: true,
  temperatureC: 24,
});

const node = (id: ThermalNodeId, temperatureC: number, status: ComponentStatus = 'nominal'): ThermalNodeState => ({
  id,
  name: id,
  temperatureC,
  minTempLimitC: -20,
  maxTempLimitC: 50,
  heaterActive: false,
  status,
});

const station = (name: string, nextPassInSeconds: number, isInPass = false): SatelliteState['groundStations'][number] => ({
  id: name,
  name,
  country: 'IN',
  latitude: 12,
  longitude: 77,
  elevationM: 10,
  frequencyBand: 'S-Band',
  minElevationDeg: 10,
  isInPass,
  azimuthDeg: 10,
  elevationDeg: 45,
  slantRangeKm: 900,
  nextPassInSeconds,
  passDurationSeconds: 580,
  maxElevationDeg: 78,
});

const BASE: SatelliteState = {
  timestamp: 0,
  missionTimeSeconds: 0,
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
  groundStations: [station('BLR', 100)],
  activeGroundStation: station('BLR', 100),
  attitude: {
    rollDeg: 0.08,
    pitchDeg: -0.04,
    yawDeg: 0.15,
    ratesDegS: [0.001, 0.002, 0.001],
    mode: 'NadirPointing',
    targetQuat: [0, 0, 0, 1],
    estimatedQuat: [0, 0, 0, 1],
  },
  reactionWheels: [wheel()],
  magnetorquers: [
    { axis: 'X', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
    { axis: 'Y', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
    { axis: 'Z', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
  ],
  starTrackers: [
    { id: 1, serialNumber: 'ST-1401', locked: true, trackedStars: 8, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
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
  solarArrays: [array('Port', 160), array('Starboard', 158)],
  thermalNodes: [node('RW_BOX', 25), node('BAT', 22), node('OBC', 24)],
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

/**
 * Renders the inspector, lets exactly one 400 ms ingest tick fire, and returns the
 * text of the single generated stream-table row (header row excluded).
 */
const firstPacketRowText = (reactionWheels: ReactionWheelState[]): string => {
  const randomSpy = vi.spyOn(Math, 'random');
  let calls = 0;
  randomSpy.mockImplementation(() => {
    calls += 1;
    // Call 1 selects the APID; every later roll (payload bytes, 2 % CRC corruption)
    // lands mid-range so no frame is corrupted and the CRC-FAIL branch stays cold.
    return calls === 1 ? 0 : 0.5;
  });

  vi.useFakeTimers();
  let rows: HTMLElement[];
  try {
    render(<CCSDSPacketInspectorModal state={{ ...BASE, reactionWheels }} onClose={() => undefined} />);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    rows = screen.getAllByRole('row');
  } finally {
    vi.useRealTimers();
    randomSpy.mockRestore();
  }

  // thead row + exactly one generated packet row
  expect(rows.length).toBe(2);
  return rows[1].textContent ?? '';
};

describe('CCSDS demo packet ADCS anomaly gate (NEW-CCS-1)', () => {
  afterEach(() => {
    cleanup();
  });

  it('generates an ADCS frame with no CRC fault under the stubbed roll — STATUS is the gate\'s', () => {
    const row = firstPacketRowText([wheel({ currentDrawAmps: 0.4, temperatureC: 25, frictionCoeff: 0.05 })]);
    expect(row).toContain('ADCS_ATTITUDE_ESTIMATION');
    expect(row).toContain('0x101');
    expect(row).not.toContain('CRC FAIL');
  });

  it('flags an anomaly for a bearing-friction-only RW-2 (mu>0.03, amps and temp nominal)', () => {
    // RED against the pre-fix bytes: the local 2-clause copy read this wheel as healthy
    // and the row rendered 'VALID'.
    const row = firstPacketRowText([wheel({ currentDrawAmps: 0.4, temperatureC: 25, frictionCoeff: 0.05 })]);
    expect(row).toContain('ANOMALY');
  });

  it('still flags the clauses the local copy already had: current draw above 0.6 A', () => {
    const row = firstPacketRowText([wheel({ currentDrawAmps: 0.72, temperatureC: 24.1, frictionCoeff: 0.011 })]);
    expect(row).toContain('ANOMALY');
  });

  it('leaves a genuinely healthy RW-2 packet VALID — the gate did not become constant-true', () => {
    const row = firstPacketRowText([wheel({ currentDrawAmps: 0.38, temperatureC: 24.1, frictionCoeff: 0.011 })]);
    expect(row).toContain('VALID');
    expect(row).not.toContain('ANOMALY');
  });
});

describe('CCSDS inspector — dark MCC palette and responsive layout', () => {
  it('renders with no light-mode classes, a responsive split, and focus-visible rings', () => {
    const { container } = render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);

    const html = container.innerHTML;
    for (const forbidden of ['bg-white', 'bg-slate-50', 'bg-slate-100', 'text-slate-900', 'bg-sky-600', 'rounded-2xl']) {
      expect(html).not.toContain(forbidden);
    }

    // No sky/rose/emerald hard-coded palette survives; semantics come from the token layer.
    expect(html).not.toContain('text-sky-800');
    expect(html).not.toContain('bg-slate-900 ');

    const select = screen.getByLabelText('APID Filter:');
    expect(select.className).toContain('focus-visible:ring-mcc-accent');
    expect(select.className).not.toContain('focus:outline-none');

    // Keyboard users can focus the named table scroll region independently of the details.
    const tableRegion = screen.getByRole('region', { name: 'CCSDS packet table' });
    expect(tableRegion.tabIndex).toBe(0);
    expect(tableRegion.querySelector('table')).not.toBeNull();

    // The side-by-side columns collapse to one column below lg.
    expect(container.querySelector('.flex-col.lg\\:flex-row')).not.toBeNull();
    expect(container.querySelector('.w-full.lg\\:w-7\\/12')).not.toBeNull();
    expect(container.querySelector('.w-full.lg\\:w-5\\/12')).not.toBeNull();
  });
});
