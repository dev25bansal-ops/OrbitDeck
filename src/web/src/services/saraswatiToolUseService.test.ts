import { describe, it, expect, vi, afterEach } from 'vitest';
import { executeTool, streamSaraswatiResponse, isRw2Fault } from './saraswatiToolUseService';
import { FOD_THRESHOLDS, isFodBatteryEmergency } from '@shared/fodThresholds';
import type {
  SatelliteState,
  ReactionWheelState,
  BatteryCellState,
  SolarArrayState,
  ThermalNodeState,
  ThermalNodeId,
  ComponentStatus,
} from '../types/satellite';

/**
 * Q3 wave (2026-10-02) — K1-14 and K1-15 in saraswatiToolUseService.
 * The sibling suite (tests/unit/saraswatiToolUseService.test.ts) covers WEB-S1 / ADV-03 /
 * D-10 and never calls predict_propagation; this file is the first spec for that branch and
 * the only pin on the RW-2 gate that used to be written twice with different conditions.
 *
 * Clock discipline: the service is time-dependent and other writers share this machine, so
 * every test that reads a clock fakes Date ONLY (`toFake: ['Date']`). The stream awaits real
 * setTimeout(180/120/35) between tool calls; faking those would deadlock the generator, so
 * they stay genuine and are never asserted on.
 *
 * Fixtures are complete SatelliteState objects built from the declared interfaces — no
 * `as unknown as`, so a field rename in types/satellite.ts fails here instead of passing
 * silently.
 */

const propagator = vi.hoisted(() => ({ propagatedAt: [] as Date[] }));

vi.mock('../sim/orbitPropagator', () => ({
  OrbitPropagator: class {
    constructor(_tleLine1: string, _tleLine2: string) {}
    propagate(at: Date) {
      propagator.propagatedAt.push(at);
      return { latitudeDeg: 1.5, longitudeDeg: -77.5, altitudeKm: 512, velocityKmS: 7.61 };
    }
  },
}));

type GroundStationFixture = SatelliteState['groundStations'][number];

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

const station = (name: string, nextPassInSeconds: number, isInPass = false): GroundStationFixture => ({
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

const stateWith = (overrides: Partial<SatelliteState>): SatelliteState => ({ ...BASE, ...overrides });

/** predict_propagation's result payload, keyed exactly as the tool serialises it. */
interface NextGsPassReport {
  name: string;
  nextPassInSeconds: number;
  in_pass_now: boolean;
  inside_prediction_window: boolean;
}

interface PredictPayload {
  minutes_ahead: number;
  next_gs_pass: NextGsPassReport | string;
}

// A twin handle for the propagation tests: predict_propagation never executes a command,
// so the stub only exists to satisfy the twinRef contract the production type requires.
const twinStub = (getMissionStartMs: () => number) => ({
  executeCommand: async (cmd: string) => ({ success: false, message: `unreachable from predict_propagation: ${cmd}` }),
  getMissionStartMs,
});

const predict = async (
  minutesAhead: number,
  state: SatelliteState,
  twinRef?: ReturnType<typeof twinStub>,
): Promise<PredictPayload> => {
  const res = await executeTool(
    { id: 'p1', name: 'predict_propagation', input: { minutes_ahead: minutesAhead } },
    { state, twinRef },
  );
  expect(res.is_error).toBeUndefined();
  const parsed: PredictPayload = JSON.parse(res.content);
  return parsed;
};

afterEach(() => {
  vi.useRealTimers();
  propagator.propagatedAt.length = 0;
});

// ─── K1-15: one RW-2 gate, not two copies ────────────────────────────────────────

describe('isRw2Fault single exported gate (K1-15)', () => {
  it('counts bearing friction alone as a fault — the term the stream copy dropped', () => {
    expect(isRw2Fault(wheel({ currentDrawAmps: 0.4, temperatureC: 25, frictionCoeff: 0.05 }))).toBe(true);
  });

  it('counts current draw or temperature alone as a fault', () => {
    expect(isRw2Fault(wheel({ currentDrawAmps: 0.61, temperatureC: 25, frictionCoeff: 0.011 }))).toBe(true);
    expect(isRw2Fault(wheel({ currentDrawAmps: 0.4, temperatureC: 35.1, frictionCoeff: 0.011 }))).toBe(true);
  });

  it('is false on the nominal wheel seed and when RW-2 is absent', () => {
    expect(isRw2Fault(wheel())).toBe(false);
    expect(isRw2Fault(undefined)).toBe(false);
  });

  // RED against the pre-fix bytes: explain_physicsAnomaly (3-clause copy) reported the RW-2
  // root cause while streamSaraswatiResponse (2-clause copy) reported no fault at all.
  it('router and tool agree on a friction-only RW-2 state', async () => {
    const frictionOnly = stateWith({
      reactionWheels: [wheel({ currentDrawAmps: 0.4, temperatureC: 25, frictionCoeff: 0.05, status: 'warning' })],
    });

    const tool = await executeTool({ id: 'e1', name: 'explain_physicsAnomaly', input: {} }, { state: frictionOnly });
    expect(tool.content).toContain('ROOT-CAUSE: Reaction Wheel #2');
    expect(tool.content).toContain('mu=0.0500');

    let rulebookCalls = 0;
    let streamed = '';
    for await (const evt of streamSaraswatiResponse('how is the wheel doing', { state: frictionOnly })) {
      // One router push emits two events (tool_call + tool_result); count the call.
      if (evt.type === 'tool_call' && evt.tool?.name === 'check_fdir_rulebook') rulebookCalls += 1;
      if (evt.type === 'text') streamed += evt.content;
    }
    // The router must fetch the friction rulebook entry the tool just cited.
    expect(rulebookCalls).toBe(1);
    expect(streamed).toContain('[SYNTHESIZED ROOT-CAUSE]');
    expect(streamed).toContain('mu=0.0500');
  });

  it('leaves a healthy RW-2 unflagged in both consumers', async () => {
    const healthy = stateWith({ reactionWheels: [wheel()] });
    const tool = await executeTool({ id: 'e2', name: 'explain_physicsAnomaly', input: {} }, { state: healthy });
    expect(tool.content).toContain('NOMINAL');

    let rulebookCalls = 0;
    for await (const evt of streamSaraswatiResponse('how is the wheel doing', { state: healthy })) {
      if (evt.type === 'tool_call' && evt.tool?.name === 'check_fdir_rulebook') rulebookCalls += 1;
    }
    expect(rulebookCalls).toBe(0);
  });
});

// ─── NEW-POSCELL: battery cell #2 by id, not by pack position ─────────────────────

describe('battery cell identity (NEW-POSCELL)', () => {
  it('explain_physicsAnomaly does not declare a runaway when the hot cell sits at index 1 but id 2 is cool', async () => {
    const shuffled = stateWith({
      battery: {
        ...BASE.battery,
        // Shuffled pack: index 0 = cool cell-2, index 1 = hot cell-1. A positional
        // cells[1] read declares a CRITICAL runaway that cell identity says does not
        // exist — RED against the pre-fix bytes.
        cells: [
          cell(2, { temperatureC: 22 }),
          cell(1, { temperatureC: 55, status: 'critical' }),
          cell(3),
          cell(4),
        ],
      },
    });
    const tool = await executeTool({ id: 'pc1', name: 'explain_physicsAnomaly', input: {} }, { state: shuffled });
    expect(tool.content).toContain('NOMINAL');
    expect(tool.content).not.toContain('exothermic runaway');
  });
});

// ─── K1-14: next GS pass ranking ─────────────────────────────────────────────────

describe('predict_propagation next GS pass (K1-14)', () => {
  // RED against the pre-fix bytes: `nextPassInSeconds - mins * 60` then `> 0` turned the
  // in-pass station (0 s) into -1800 s and dropped it, so the answer was DLN reported as 1090.
  it('reports the station already in a pass instead of filtering it out', async () => {
    const inPass = stateWith({
      groundStations: [station('DLN', 2890), station('ISB', 840), station('BNO', 420), station('TRV', 0, true)],
    });
    expect(await predict(30, inPass)).toMatchObject({
      next_gs_pass: { name: 'TRV', nextPassInSeconds: 0, in_pass_now: true, inside_prediction_window: true },
    });
  });

  // RED against the pre-fix bytes for the same window: 420 - 1800 < 0 dropped BNO, and the
  // surviving value was the countdown minus the horizon rather than the countdown.
  it('keeps a pass that lands inside the window and reports the raw countdown', async () => {
    const soon = stateWith({ groundStations: [station('DLN', 2890), station('BNO', 420)] });
    expect(await predict(30, soon)).toMatchObject({
      next_gs_pass: { name: 'BNO', nextPassInSeconds: 420, in_pass_now: false, inside_prediction_window: true },
    });
  });

  // Matched control: with nothing sooner, the far station is still the answer — and its
  // countdown is no longer rewritten by the horizon.
  it('returns the only station past the window when nothing is sooner', async () => {
    const far = stateWith({ groundStations: [station('DLN', 2890)] });
    expect(await predict(30, far)).toMatchObject({
      next_gs_pass: { name: 'DLN', nextPassInSeconds: 2890, in_pass_now: false, inside_prediction_window: false },
    });
  });

  it('says there is no station rather than no pass, when the state has none', async () => {
    const none = stateWith({ groundStations: [] });
    expect((await predict(30, none)).next_gs_pass).toBe('no ground station in state');
  });
});

// ─── K1-14: propagation time base ────────────────────────────────────────────────

describe('predict_propagation anchors to the twin epoch, not the wall clock (K1-14)', () => {
  const WALL_MS = Date.UTC(2026, 8, 30, 12, 0, 0); // 2026-09-30T12:00:00.000Z
  const MET_S = 1500; // missionTimeSeconds
  const TWIN_EPOCH_MS = WALL_MS - 3_600_000; // the twin runs one hour behind wall clock
  const MISSION_START_MS = TWIN_EPOCH_MS - MET_S * 1000;
  const MINUTES = 30;
  const MINUTES_MS = MINUTES * 60_000;

  const tleState = (missionTimeSeconds: number): SatelliteState => stateWith({
    missionTimeSeconds,
    spacecraftModel: {
      ...BASE.spacecraftModel,
      tleLine1: '1 58664U 23093A   26273.50000000  .00000000  00000-0  00000-0 0  0000',
      tleLine2: '2 58664  97.4000  10.0000 0001000  10.0000  10.0000 15.00000000 00000',
    },
  });

  // RED against the pre-fix bytes: `new Date(Date.now() + mins * 60 * 1000)` would hand the
  // propagator WALL_MS + 30 min, one hour later than the twin's own epoch.
  it('propagates from missionStart + MET when the twin clock diverges from wall clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WALL_MS);

    await predict(MINUTES, tleState(MET_S), twinStub(() => MISSION_START_MS));

    expect(propagator.propagatedAt).toHaveLength(1);
    const anchoredMs = propagator.propagatedAt[0].getTime();
    expect(anchoredMs).toBe(TWIN_EPOCH_MS + MINUTES_MS);
    expect(anchoredMs).not.toBe(WALL_MS + MINUTES_MS);
  });

  // Matched control: when the twin epoch equals wall clock, both time bases agree, so the
  // divergence above is the twin/wall gap and not an artefact of the fixture.
  it('matches on both time bases when the twin epoch equals wall clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WALL_MS);

    await predict(MINUTES, tleState(MET_S), twinStub(() => WALL_MS - MET_S * 1000));
    const fromTwin = propagator.propagatedAt[0].getTime();
    propagator.propagatedAt.length = 0;
    await predict(MINUTES, tleState(MET_S));
    const fromWall = propagator.propagatedAt[0].getTime();

    expect(fromTwin).toBe(fromWall);
  });

  it('falls back to the wall clock when the caller holds no twin', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WALL_MS);

    await predict(MINUTES, tleState(MET_S));

    expect(propagator.propagatedAt[0].getTime()).toBe(WALL_MS + MINUTES_MS);
  });

  it('ignores a twin that reports a non-finite epoch instead of propagating to NaN', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WALL_MS);

    await predict(MINUTES, tleState(MET_S), twinStub(() => Number.NaN));

    expect(propagator.propagatedAt[0].getTime()).toBe(WALL_MS + MINUTES_MS);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// NEW-SAR-1 (W62) — the FOD-EPS-01 cache string described the EPS emergency with
// the WRONG CONNECTIVE: `'T>45C or V<3.2V'`, while the twin classifies cell #2 with
// `isFodBatteryEmergency` (`shared/fodThresholds.ts`, called at physicsEngine.ts:997),
// a CONJUNCTION. An `or` invites the copilot to isolate a cell for heat alone.
// The numbers were prose too, which is how they could drift from the fault model.
//
// The expectations below parse the numbers OUT OF THE TOOL OUTPUT and feed them back
// through the engine's own predicate, so the pinned behaviour is the fault model's —
// not a second copy of the string under test.
// ─────────────────────────────────────────────────────────────────────────────

describe('check_fdir_rulebook FOD-EPS-01 threshold string (NEW-SAR-1)', () => {
  /** The FOD-EPS-01 entry the rulebook tool returns for the deck's own query. */
  const epsRule = async (query = 'battery thermal'): Promise<Record<string, string>> => {
    const res = await executeTool(
      { id: 'sar1', name: 'check_fdir_rulebook', input: { query } },
      { state: BASE },
    );
    const rules = JSON.parse(res.content) as Array<Record<string, string>>;
    const hit = rules.find((r) => r.id === 'FOD-EPS-01');
    if (!hit) throw new Error(`FOD-EPS-01 missing from tool output: ${res.content}`);
    return hit;
  };

  it('states the runaway gate the twin enforces: temperature AND low voltage', async () => {
    const shown = (await epsRule()).threshold;
    const parsed = /^T>\s*([\d.]+)\s*C\s+AND\s+V<\s*([\d.]+)\s*V$/.exec(shown);
    expect(parsed, `EPS-01 threshold is not a temp+voltage conjunction: "${shown}"`).not.toBeNull();
    expect(shown.toLowerCase(), `EPS-01 still offers either symptom: "${shown}"`).not.toContain(' or ');

    const tempC = Number(parsed?.[1]);
    const voltageV = Number(parsed?.[2]);
    // Both past the printed gate → the twin calls it an emergency.
    expect(isFodBatteryEmergency(tempC + 0.1, voltageV - 0.1)).toBe(true);
    // The gate is strict `>`/`<`, so the printed boundary alone is not runaway.
    expect(isFodBatteryEmergency(tempC, voltageV - 0.1)).toBe(false);
    // THE `or` REGRESSION: hot cell, healthy voltage — runaway under `or`, refused here.
    expect(isFodBatteryEmergency(tempC + 0.1, voltageV + 0.1)).toBe(false);
    // Cold cell, sagging voltage — the other half of the disjunction, also refused.
    expect(isFodBatteryEmergency(tempC - 0.1, voltageV - 0.1)).toBe(false);
  });

  it('quotes the same emergency pair the tool publishes as live thresholds', async () => {
    // Cross-consumer consistency inside one module: `query_telemetry` (eps) publishes
    // the emergency tiers structurally and the rulebook publishes them as prose. If
    // either is re-hardcoded the operator sees two different numbers for one gate.
    const shown = (await epsRule()).threshold;
    const [tempText, voltageText] = [
      Number(/^T>\s*([\d.]+)\s*C/.exec(shown)?.[1]),
      Number(/V<\s*([\d.]+)\s*V$/.exec(shown)?.[1]),
    ];
    const telemetry = JSON.parse(
      (await executeTool(
        { id: 'sar1b', name: 'query_telemetry', input: { subsystem: 'eps' } },
        { state: BASE },
      )).content,
    ) as { thresholds: Record<string, number> };

    expect(tempText).toBe(telemetry.thresholds.cell_temp_emergency_C);
    expect(voltageText).toBe(telemetry.thresholds.cell_voltage_emergency_V);
    // …and that shared pair is the flight rule, not a local copy of it.
    expect(tempText).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
    expect(voltageText).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV);
  });

  it('still resolves the rule by trigger, id and action after the wording change', async () => {
    // Guards the consumer contract checked by hand: AICoPilotModal.tsx:102-103 parses
    // this payload for `.action` only, so `threshold` must stay prose — matching must
    // not depend on it either way.
    for (const query of ['battery thermal', 'FOD-EPS-01', 'isolate battery cell']) {
      const hit = await epsRule(query);
      expect(hit.action).toBe('EPS_ISOLATE_BATTERY_CELL');
    }
    const nominal = await executeTool(
      { id: 'sar1c', name: 'check_fdir_rulebook', input: { query: 'what is the status' } },
      { state: BASE },
    );
    expect(JSON.parse(nominal.content)).toHaveProperty('message', 'No direct FOD match');
  });
});

// ─── NOMINAL branch: the thermal claim must be true of the state it describes ────

/**
 * The NOMINAL fallback asserts a positive fact about the WHOLE spacecraft —
 * "thermal nodes within configured envelopes" — but the four gates above it
 * only test RW-2, battery cell 2, star tracker and tank pressure. A thermal
 * node over its OWN `maxTempLimitC` therefore produces a green NOMINAL verdict
 * from the co-pilot while the thermal panel beside it flags the same node.
 *
 * Reachable from the engine, not hand-built: RW-2 bearing degradation at full
 * intensity heats the reaction-wheel bay through physicsEngine's node-coupling
 * block (nodeTarget('RW_BOX', maxRwTemp)). The fault is then CLEARED, and the
 * bay cools on the 2.5 s recovery tail much more slowly than the wheel does —
 * RW_BOX is still ~56 °C against its 50 °C limit on a tick where every one of
 * the four gates is already false. That is the window this pins.
 */
describe('NOMINAL branch honesty: the thermal claim is about real node limits', () => {
  it('does not claim "thermal nodes within configured envelopes" while a node is over its limit', async () => {
    const hotBay = stateWith({
      reactionWheels: [wheel()], // RW-2 nominal: isRw2Fault() is false
      battery: { ...BASE.battery, cells: [cell(1), cell(2), cell(3), cell(4)] },
      propulsion: { ...BASE.propulsion, tankPressureBar: 18 },
      starTrackers: [{ ...BASE.starTrackers[0], locked: true }],
      // RW_BOX at 56 °C against the fixture's own 50 °C ceiling, status still
      // 'nominal' — exactly the state the recovery tail leaves behind.
      thermalNodes: [node('RW_BOX', 56), node('BAT', 22), node('OBC', 24)],
    });

    // Precondition: every one of the four existing gates really is false, so the
    // assertion below is about the thermal claim and not about a missed fault.
    expect(isRw2Fault(hotBay.reactionWheels.find((w) => w.id === 2))).toBe(false);
    expect(hotBay.thermalNodes.find((n) => n.id === 'RW_BOX')!.temperatureC)
      .toBeGreaterThan(hotBay.thermalNodes.find((n) => n.id === 'RW_BOX')!.maxTempLimitC);

    const res = await executeTool(
      { id: 'nom-thermal', name: 'explain_physicsAnomaly', input: {} },
      { state: hotBay },
    );

    expect(
      res.content,
      'a node over its configured limit must not be reported as within it',
    ).not.toContain('thermal nodes within configured envelopes');
    // …and the hot node is named with its own live reading, so the answer says
    // what is actually wrong instead of merely dropping the all-clear.
    expect(res.content).toContain('RW_BOX');
    expect(res.content).toContain('OUT OF ENVELOPE');
  });

  it('still reports the all-clear, with the node count, when every node is inside its envelope', async () => {
    // The other half of the contract: the gate must not be permanently negative.
    // A healthy thermal stack has to reach the same green verdict as before, and
    // the count is what makes it non-vacuous (an all-clear over ZERO nodes would
    // be the vacuous form of this claim).
    const healthy = stateWith({
      reactionWheels: [wheel()],
      starTrackers: [{ ...BASE.starTrackers[0], locked: true }],
      propulsion: { ...BASE.propulsion, tankPressureBar: 18 },
      thermalNodes: [node('RW_BOX', 25), node('BAT', 22), node('OBC', 24)],
    });
    const res = await executeTool(
      { id: 'nom-thermal-ok', name: 'explain_physicsAnomaly', input: {} },
      { state: healthy },
    );
    expect(res.content).toContain('thermal nodes (3) within configured envelopes');
    expect(res.content).not.toContain('OUT OF ENVELOPE');
  });
});
