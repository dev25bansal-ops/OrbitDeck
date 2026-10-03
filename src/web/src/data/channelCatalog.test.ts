/**
 * K2-07 (wave W69 · X2): the engineering-channel catalog must resolve every
 * member of a twin array by its DECLARED identity, never by array position.
 *
 * Why this is a real defect class and not a style nit — this fleet's own
 * evidence: TelemetryDashboard's RW-2 tiles read `reactionWheels[1]` while
 * its strip chart read `find(w => w.id === 2)`, so `ADCS_SWITCH_WHEEL_SPARE`
 * reordering the array let a tile print another wheel's current and raise a
 * FALSE annunciator. Fixed in W66, pinned by TelemetryDashboard.test (K4-30).
 *
 * Two positional sites survived in the catalog, found by enumerating every
 * array-member accessor in CHANNEL_EXTRACTORS:
 *
 *  - `sci-bay-temp` ("PAYLOAD BAY TEMP") read `thermalNodes[0]` — and index 0
 *    is 'OBC' in EVERY frame the twin ships (physicsEngine seeds OBC, BAT,
 *    PAYLOAD, RW_BOX, TX_S_BAND, PROPULSION and no path ever reorders it).
 *    LIVE: it plotted 28.5 C of On-Board-Computer core on a strip whose own
 *    definition says nominalValue 20 with a 35 C warn high, while the real
 *    payload node sits at 18.2 C. Wrong member on frame one — no reorder
 *    required to observe it.
 *  - `eps-batt-t` ("BATT CELL-1 TEMP") read `cells[0]`. LATENT: grepping every
 *    write to `battery.cells` found no reorder/splice/sort path at all, so
 *    index 0 == id 1 today. The test below still pins the contract, exactly
 *    as W66 did for the wheels, because `BatteryCellState.id` makes the order
 *    assumption observable.
 *
 * The last case pins the deliberate compromise in `byIdentity()`: a frame
 * that does not carry the target member at all falls back to the first
 * member instead of going NO DATA, because four sibling suites feed this
 * catalog id-less or PAYLOAD-less fixtures. Deleting that fallback is a
 * follow-up row, not an accident waiting to happen.
 *
 * House style: plain assertions, no jest-dom matchers, no timers, no DOM,
 * no mocks — this catalog is a pure leaf, so the spec is pure too.
 */
import { describe, expect, it } from 'vitest';
import type { SatelliteState } from '../types/satellite';
import { CHANNEL_EXTRACTORS } from './channelCatalog';

/** Resolve one channel the same way ConsoleLayout / trendRecorder do. */
const read = (id: string, s: SatelliteState): number | null => {
  const extract = CHANNEL_EXTRACTORS[id];
  if (!extract) throw new Error(`channel ${id} has no extractor`);
  return extract(s);
};

/** Nominal twin frame — every field the catalog's extractors read, seeded
 *  with physicsEngine.getInitialNominalState values and in the order that
 *  module actually ships them in (OBC first, cell 1 first). */
const makeState = (over: Partial<SatelliteState> = {}): SatelliteState => ({
  timestamp: 1_700_000_000_000,
  missionTimeSeconds: 1_234.5,
  spacecraftModel: {
    id: 'k2-07-bus',
    name: 'K2-07 Test Bus',
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 16,
    orbitAltitudeKm: 550,
    inclinationDeg: 28.5,
    primaryMission: 'channelCatalog identity contract',
    payloadType: 'camera',
    orbitalPeriodMin: 95.2,
  },
  spaceWeather: {
    solarXrayFlux: 'B',
    solarXrayMagnitude: 2.8e-7,
    kpIndex: 1.2,
    solarWindSpeedKmS: 418,
    protonFluxPfu: 0.18,
    isInSaaRegion: false,
    seuRiskLevel: 'NOMINAL',
    atmosphericDensityKgM3: 4.8e-13,
  },
  altitudeKm: 550,
  velocityKmS: 7.61,
  latitudeDeg: 12.9716,
  longitudeDeg: 77.5946,
  inclinationDeg: 28.5,
  inEclipse: false,
  orbitalPeriodMin: 95.2,
  apogeeKm: 554.5,
  perigeeKm: 546.2,
  groundStations: [],
  activeGroundStation: {
    id: 'istrac-blr',
    name: 'ISTRAC Bangalore',
    country: 'IN',
    latitude: 12.9716,
    longitude: 77.5946,
    elevationM: 850,
    frequencyBand: 'S-Band',
    minElevationDeg: 5,
    isInPass: false,
    azimuthDeg: 0,
    elevationDeg: 0,
    slantRangeKm: 600,
    nextPassInSeconds: 0,
    passDurationSeconds: 0,
    maxElevationDeg: 0,
  },
  attitude: {
    rollDeg: 0.08,
    pitchDeg: -0.04,
    yawDeg: 0.15,
    ratesDegS: [0.5, -1.25, 2],
    mode: 'NadirPointing',
    targetQuat: [0, 0, 0, 1],
    estimatedQuat: [0.001, -0.001, 0.002, 0.999],
  },
  reactionWheels: [
    { id: 1, serialNumber: 'RW-1', speedRpm: 2450, targetSpeedRpm: 2400, currentDrawAmps: 0.42, temperatureC: 23.5, frictionCoeff: 0.012, health: 98, status: 'nominal', isActive: true },
    { id: 2, serialNumber: 'RW-2', speedRpm: 1820, targetSpeedRpm: 1800, currentDrawAmps: 0.38, temperatureC: 24.1, frictionCoeff: 0.011, health: 99, status: 'nominal', isActive: true },
    { id: 3, serialNumber: 'RW-3', speedRpm: 2100, targetSpeedRpm: 2150, currentDrawAmps: 0.4, temperatureC: 22.8, frictionCoeff: 0.013, health: 97, status: 'nominal', isActive: true },
    { id: 4, serialNumber: 'RW-4', speedRpm: 0, targetSpeedRpm: 0, currentDrawAmps: 0.02, temperatureC: 19.5, frictionCoeff: 0.01, health: 100, status: 'nominal', isActive: false },
  ],
  magnetorquers: [
    { axis: 'X', dipoleMomentAm2: 0.15, currentAmps: 0.08, isActive: true },
    { axis: 'Y', dipoleMomentAm2: -0.12, currentAmps: 0.07, isActive: true },
    { axis: 'Z', dipoleMomentAm2: 0.05, currentAmps: 0.03, isActive: true },
  ],
  starTrackers: [
    { id: 1, serialNumber: 'ST-1', locked: true, trackedStars: 18, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
    { id: 2, serialNumber: 'ST-2', locked: false, trackedStars: 0, quaternion: [0, 0, 0, 1], validRate: false, status: 'nominal' },
  ],
  propulsion: {
    propellantMassKg: 3.45,
    tankPressureBar: 18.2,
    chamberTempC: 21,
    valveState: 'Closed',
    thrustN: 0,
    specificImpulseS: 220,
    status: 'nominal',
  },
  battery: {
    cells: [
      { id: 1, voltageV: 4.12, temperatureC: 21.4, stateOfChargePct: 91.2, currentDrawAmps: 0.93, status: 'nominal' },
      { id: 2, voltageV: 4.11, temperatureC: 21.8, stateOfChargePct: 91, currentDrawAmps: 0.92, status: 'nominal' },
      { id: 3, voltageV: 4.13, temperatureC: 21.2, stateOfChargePct: 91.5, currentDrawAmps: 0.94, status: 'nominal' },
      { id: 4, voltageV: 4.12, temperatureC: 22, stateOfChargePct: 91.3, currentDrawAmps: 0.93, status: 'nominal' },
    ],
    totalVoltageV: 16.48,
    busVoltageV: 28.12,
    totalCurrentAmps: 3.72,
    stateOfChargePct: 91.25,
    netPowerWatts: 25.1,
    capacityAh: 20,
    status: 'nominal',
  },
  solarArrays: [
    { panel: 'Port', sunAngleDeg: 14.2, voltageV: 32.4, currentAmps: 2.1, powerWatts: 68, isDeployed: true, temperatureC: 45.2 },
    { panel: 'Starboard', sunAngleDeg: 14.8, voltageV: 32.2, currentAmps: 2.05, powerWatts: 66, isDeployed: true, temperatureC: 44.8 },
  ],
  thermalNodes: [
    { id: 'OBC', name: 'On-Board Computer Core', temperatureC: 28.5, minTempLimitC: -10, maxTempLimitC: 55, heaterActive: false, status: 'nominal' },
    { id: 'BAT', name: 'Battery Module Assembly', temperatureC: 21.6, minTempLimitC: 0, maxTempLimitC: 40, heaterActive: false, status: 'nominal' },
    { id: 'PAYLOAD', name: 'Optical/SAR Payload Assembly', temperatureC: 18.2, minTempLimitC: -20, maxTempLimitC: 35, heaterActive: false, status: 'nominal' },
    { id: 'RW_BOX', name: 'ADCS Reaction Wheel Bay', temperatureC: 23.5, minTempLimitC: -15, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
    { id: 'TX_S_BAND', name: 'S-Band Transmitter Amplifier', temperatureC: 34.2, minTempLimitC: -10, maxTempLimitC: 65, heaterActive: false, status: 'nominal' },
    { id: 'PROPULSION', name: 'RCS Propellant Manifold', temperatureC: 21, minTempLimitC: -15, maxTempLimitC: 60, heaterActive: false, status: 'nominal' },
  ],
  rf: {
    txPowerDbm: 33,
    rxSignalDbm: -85,
    snrDb: 14,
    bitErrorRate: 0,
    downlinkDataRateKbps: 256,
    uplinkDataRateKbps: 32,
    carrierLock: true,
    frequencyMhz: 2250,
    polarization: 'RHCP',
    dopplerShiftHz: 1000,
  },
  globalHealth: 95,
  activeAlarmsCount: 0,
  ...over,
});

describe('channelCatalog — sci-bay-temp is the PAYLOAD node, not whatever sits at 0', () => {
  it('plots the payload temperature on the twin\'s own nominal frame', () => {
    const s = makeState();
    // The frame is not reordered — index 0 is OBC and has always been. The
    // positional accessor simply named the wrong member from frame one.
    expect(s.thermalNodes[0]?.id).toBe('OBC');
    expect(read('sci-bay-temp', s)).toBe(18.2);
  });

  it('follows ThermalNodeId PAYLOAD when the node array is rotated', () => {
    const nodes = makeState().thermalNodes;
    const rotated = [...nodes.slice(3), ...nodes.slice(0, 3)];
    expect(rotated[0]?.id).toBe('RW_BOX');
    expect(read('sci-bay-temp', makeState({ thermalNodes: rotated }))).toBe(18.2);
  });

  it('tracks a hot payload past its own 35 C warn-high, not the OBC reading', () => {
    const s = makeState({
      thermalNodes: makeState().thermalNodes.map((n) =>
        n.id === 'PAYLOAD' ? { ...n, temperatureC: 36.5 } : { ...n, temperatureC: 20 },
      ),
    });
    expect(read('sci-bay-temp', s)).toBe(36.5);
  });
});

describe('channelCatalog — eps-batt-t is cell #1 by declared id', () => {
  it('reads cell 1 when the pack ships out of id order', () => {
    const cells = makeState().battery.cells;
    const shuffled = cells.filter((c) => c.id !== 1).concat(cells.filter((c) => c.id === 1));
    expect(shuffled[0]?.id).toBe(2);
    expect(read('eps-batt-t', makeState({ battery: { ...makeState().battery, cells: shuffled } }))).toBe(21.4);
  });

  it('reads cell 1 on the in-order pack too (no behaviour change today)', () => {
    expect(read('eps-batt-t', makeState())).toBe(21.4);
  });
});

describe('channelCatalog — the identity-based accessors stay order-independent', () => {
  it('resolves wheels, star trackers and both solar wings by identity', () => {
    const s = makeState();
    const reversed: SatelliteState = {
      ...s,
      reactionWheels: [...s.reactionWheels].reverse(),
      starTrackers: [...s.starTrackers].reverse(),
      solarArrays: [...s.solarArrays].reverse(),
    };
    expect(read('gnc-rw2-current', reversed)).toBe(0.38);
    expect(read('gnc-rw2-speed', reversed)).toBe(1820);
    // ST-1 locked, ST-2 unlocked: reversing must not swap the lock bit.
    expect(read('gnc-st1-lock', reversed)).toBe(1);
    expect(read('eps-sa-cur-p', reversed)).toBe(2.1);
    expect(read('eps-sa-cur-s', reversed)).toBe(2.05);
  });

  it('gnc-rate-x keeps the X axis of the fixed 3-tuple (position IS its identity)', () => {
    expect(read('gnc-rate-x', makeState())).toBe(0.5);
  });
});

describe('channelCatalog — absent members never fabricate a trace', () => {
  it('an empty array resolves to null, the documented NO DATA value', () => {
    const s = makeState({
      battery: { ...makeState().battery, cells: [] },
      thermalNodes: [],
      reactionWheels: [],
      solarArrays: [],
      starTrackers: [],
    });
    expect(read('eps-batt-t', s)).toBeNull();
    expect(read('sci-bay-temp', s)).toBeNull();
    expect(read('gnc-rw2-current', s)).toBeNull();
    expect(read('eps-sa-cur-p', s)).toBeNull();
    expect(read('gnc-st1-lock', s)).toBeNull();
  });

  it('PINS THE COMPROMISE: a non-empty frame without the target falls back to member 0', () => {
    // byIdentity() prefers the declared id and only then takes index 0, so the
    // sibling suites that feed this catalog id-less cell/node fixtures keep
    // working. That means a pack that DROPS cell 1 would plot cell 3 here —
    // no producer does that today (see report X2/W69 grep evidence), and this
    // assertion exists so removing the fallback is a deliberate act.
    const onlyOtherCells = makeState().battery.cells.filter((c) => c.id === 3);
    expect(read('eps-batt-t', makeState({ battery: { ...makeState().battery, cells: onlyOtherCells } }))).toBe(21.2);
    expect(read('sci-bay-temp', makeState({ thermalNodes: [makeState().thermalNodes[1]] }))).toBe(21.6);
  });
});
