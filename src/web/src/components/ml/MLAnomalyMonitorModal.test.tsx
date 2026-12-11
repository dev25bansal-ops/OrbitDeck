/**
 * NEW-NOSPEC-1 (2026-10-02, W2) — execution pins for the three K4 fixes that actually
 * live in MLAnomalyMonitorModal.tsx: K4-17, K4-18, K4-46.
 *
 * The finding was that six K4 fixes landed with zero component specs, so none of them is
 * verified by execution. The other three ids (K4-19, K4-30, K4-48) are marked in
 * console/TelemetryDashboard.tsx and belong to lead W1 — nothing here reaches into that file.
 *
 * Each pin names the input that makes it RED:
 *
 *  K4-17  Model Verification cell. A catalog row with NO `evaluation.computedAt` while the
 *         TOP-LEVEL metadata.retrainedOn is present (the real metadata carries
 *         "2026-09-05 — real downloaded agency datasets", mlTrainedModelsMetadata.json:5).
 *         Pre-fix bytes stamped "RETRAINED ON REAL DATA" on every row unconditionally
 *         (backup/lead-B-k4-ui/MLAnomalyMonitorModal.tsx:560-563) — so the UNVERIFIED
 *         assertion is RED there and GREEN here.
 *
 *  K4-18  Federated training window ring. `TelemetryRingBuffer(capacity, channels)` takes the
 *         per-frame vector WIDTH second. The pin asserts the ring handed to
 *         `federatedLearningService.trainLocal` is capacity=cap × channels=32 and that channel
 *         31 of every frame survives the copy. NOTE (recorded in the report): reverting this
 *         fix cannot make anything red — the pre-fix expression was
 *         `liveRing.getCapacity() ? 32 : 32`, which evaluates to 32 on BOTH branches, i.e.
 *         byte-for-byte the same buffer as today. This pin is therefore forward-looking: it is
 *         RED against the mutations a future editor is likely to write while "deriving" the
 *         width (`(cap, liveRing.getCapacity())`, `(cap, cap)`, or swapping the two args).
 *
 *  K4-46  `stateRef` mirror. The interval must read the LATEST COMMITTED state through the
 *         ref, and the interval must not be torn down by the parent's 10 Hz re-renders.
 *         RED input: giving the mirror a dependency array —
 *         `useLayoutEffect(() => { stateRef.current = state; }, [])` — freezes the vector at
 *         the mount values, so the second tick still reports RW-2 at 0.38 A.
 *         The layout-effect↔render-write swap itself is NOT observable from this boundary and
 *         is declared as such in the report rather than faked with a green test.
 *
 *  ENH-08 Operator threshold decision line (not one of the six ids; pinned because it is the
 *         only threshold decision this component owns). RED input: making the slider
 *         display-only again (`r.anomalyScore >= 0.55`), or routing the colour through the
 *         model verdict (`r.isAnomaly`) — the score cell and the verdict badge then move
 *         together instead of independently.
 *
 * Determinism / mocking policy:
 *  - The detector service, the federated service and the room socket id are mocked at their
 *    module boundaries. No ONNX session, no WASM, no Web Worker, no fetch, no network.
 *  - `TelemetryRingBuffer` is deliberately NOT mocked: K4-18 is precisely about how the
 *    component constructs it, so the real class must be the thing under test.
 *  - `federatedLearningService`'s mock exports REAL error classes for `RoundError` /
 *    `FederatedAuthError` because the component branches on `e instanceof RoundError`.
 *  - The component itself is never mocked, so its landmarks and `aria-pressed` /
 *    `aria-label` attributes stay assertable.
 *  - All cadence runs on fake timers with the clock pinned; nothing depends on wall clock.
 *  - Gate policy (house rule, see CCSDSPacketInspectorModal.test.tsx / AlarmHistoryModal.test.tsx):
 *    ZERO jest-dom matchers.
 *  - Fixture policy: complete `SatelliteState` literals, no `as unknown as` — a field rename in
 *    types/satellite.ts must fail here, not pass silently.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal } from '../layout/Modal';
import type { MutableRefObject } from 'react';
import type {
  BatteryCellState,
  ComponentStatus,
  ReactionWheelState,
  SatelliteState,
  SolarArrayState,
  ThermalNodeState,
  ThermalNodeId,
} from '../../types/satellite';
import type { MLInferenceResult, ModelStatus, SubsystemName } from '../../services/mlAnomalyDetectorService';
import { TelemetryRingBuffer } from '../../utils/telemetryRingBuffer';
import { MLAnomalyMonitorModal } from './MLAnomalyMonitorModal';

/** The subset of the metadata catalog shape this component actually reads. */
interface CatalogEntry {
  modelType?: string;
  trainingSamples?: number;
  threshold?: number;
  trainedChannel?: Array<{ channelId: string }>;
  evaluation?: { computedAt?: string; dataset?: string };
}
type ModelCatalog = Record<string, CatalogEntry>;

// ─── hoisted module-boundary spies ───────────────────────────────────────────
const svc = vi.hoisted(() => ({
  getEffectiveFallbackThreshold: vi.fn(),
  setFallbackThreshold: vi.fn(),
  getModelCatalog: vi.fn(),
  getModelStatuses: vi.fn(),
  evaluateTelemetryVectorsBatch: vi.fn(),
  initialize: vi.fn(),
  getTrainedChannelId: vi.fn(),
}));

const fed = vi.hoisted(() => ({
  trainLocal: vi.fn(),
  sendUpdate: vi.fn(),
  fetchRoundAccounting: vi.fn(),
  closeRound: vi.fn(),
  trainAndContributeToRound: vi.fn(),
}));

const room = vi.hoisted(() => ({ getJoinedRoomId: vi.fn() }));

const faultLedger = vi.hoisted(() => ({ getActiveFaults: vi.fn() }));

/**
 * Deferred (5)(6) seams: the modal's rescore count and history cap, observable
 * without touching production code. The mock below wraps the REAL scorer
 * (call-through) and counts scoreAlarmHistory invocations; the cap is a
 * getter over this mutable cell so truncation is reachable in a handful of
 * beats (the production constant 9000 is pinned in eventAwareScoring.test.ts).
 */
const scoringMock = vi.hoisted(() => ({ cap: 9000, scoreCalls: 0 }));

vi.mock('../../services/mlAnomalyDetectorService', () => ({
  mlAnomalyDetectorService: {
    getEffectiveFallbackThreshold: svc.getEffectiveFallbackThreshold,
    setFallbackThreshold: svc.setFallbackThreshold,
    getModelCatalog: svc.getModelCatalog,
    getModelStatuses: svc.getModelStatuses,
    evaluateTelemetryVectorsBatch: svc.evaluateTelemetryVectorsBatch,
    initialize: svc.initialize,
    get initInFlight() {
      return false;
    },
  },
  getTrainedChannelId: svc.getTrainedChannelId,
}));

vi.mock('../../services/federatedLearningService', async () => {
  /** Real subclasses so the component's `e instanceof RoundError` branches stay live. */
  class RoundError extends Error {}
  class FederatedAuthError extends Error {}
  return {
    RoundError,
    FederatedAuthError,
    FEDERATED_PRIVACY_DISCLAIMER: 'privacy noise sigma=1e-4, not formal differential privacy',
    FEDERATED_ROUND_DISCLAIMER: 'authenticated participants, non-private updates',
    federatedLearningService: {
      trainLocal: fed.trainLocal,
      sendUpdate: fed.sendUpdate,
      fetchRoundAccounting: fed.fetchRoundAccounting,
      closeRound: fed.closeRound,
      trainAndContributeToRound: fed.trainAndContributeToRound,
    },
  };
});

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: room.getJoinedRoomId,
}));

// Event-aware ground truth: the modal reads the twin fault ledger through
// the twinStore singleton. Mocked at the module boundary (no live twin in
// this suite); default no-faults keeps every pre-existing pin's behaviour.
vi.mock('../../state/twinStore', () => ({
  twinStore: { twin: { getActiveFaults: faultLedger.getActiveFaults } },
}));

vi.mock('./eventAwareScoring', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./eventAwareScoring')>();
  return {
    ...actual,
    get WATCH_HISTORY_CAP() {
      return scoringMock.cap;
    },
    scoreAlarmHistory: (...args: Parameters<typeof actual.scoreAlarmHistory>) => {
      scoringMock.scoreCalls++;
      return actual.scoreAlarmHistory(...args);
    },
  };
});

// ─── SatelliteState fixture (complete literals, no casts) ────────────────────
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

const cell = (id: number): BatteryCellState => ({
  id,
  voltageV: 4.1,
  temperatureC: 22,
  stateOfChargePct: 91,
  currentDrawAmps: 0.93,
  status: 'nominal',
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

const station = (name: string, nextPassInSeconds: number): SatelliteState['groundStations'][number] => ({
  id: name,
  name,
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
  // Q13 fixture correction: this array previously held OBC three times and omitted
  // PAYLOAD/TX_S_BAND, so every tick silently fed the 18.2/34.2 nominal seeds for the
  // two missing nodes — the fabrication Q13 removes. The complete node set below
  // mirrors the engine seed (physicsEngine.ts getInitialNominalState).
  thermalNodes: [node('OBC', 28.5), node('BAT', 21.6), node('PAYLOAD', 18.2), node('RW_BOX', 23.5), node('TX_S_BAND', 34.2)],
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

// ─── detector-service fixture ────────────────────────────────────────────────
const SUBSYSTEMS: SubsystemName[] = ['ADCS', 'POWER_EPS', 'THERMAL', 'SENSOR_SOLAR'];

const result = (subsystem: SubsystemName, overrides: Partial<MLInferenceResult> = {}): MLInferenceResult => ({
  subsystem,
  isAnomaly: false,
  anomalyScore: 0.1,
  rawDecisionScore: -0.1,
  confidencePct: 86,
  threshold: 0.55,
  featuresEvaluated: 26,
  trainingSamples: 4000,
  modelType: 'IsolationForest(100 Trees) + StandardScaler (ONNX/WASM)',
  inferenceMode: 'onnx-isolation-forest',
  trainedChannelId: 'A-1',
  ...overrides,
});

/**
 * K4-17 fixture: ADCS and SENSOR_SOLAR carry per-model retrain evidence; POWER_EPS has no
 * `evaluation` block at all and THERMAL has one without `computedAt`. Both of the latter two
 * must render the unverified state even though the top-level metadata.retrainedOn is present.
 */
const CATALOG: ModelCatalog = {
  ADCS: {
    modelType: 'IsolationForest(100 Trees)',
    trainingSamples: 4000,
    threshold: 0.5512,
    trainedChannel: [{ channelId: 'A-1' }],
    evaluation: { computedAt: '2026-09-05T11:12:13Z', dataset: 'NASA Telemanom test split' },
  },
  POWER_EPS: {
    modelType: 'IsolationForest(100 Trees)',
    trainingSamples: 3000,
    threshold: 0.4890,
    trainedChannel: [{ channelId: 'E-1' }],
  },
  THERMAL: {
    modelType: 'IsolationForest(100 Trees)',
    trainingSamples: 2000,
    threshold: 0.6100,
    trainedChannel: [{ channelId: 'F-1' }],
    evaluation: { dataset: 'NASA Telemanom test split' },
  },
  SENSOR_SOLAR: {
    modelType: 'IsolationForest(100 Trees)',
    trainingSamples: 1000,
    threshold: 0.4000,
    trainedChannel: [{ channelId: 'S-1' }],
    evaluation: { computedAt: '2026-08-22T09:00:00Z' },
  },
};

const fallbackStatuses = (): ModelStatus[] =>
  SUBSYSTEMS.map((subsystem) => ({
    subsystem,
    mode: 'z-score' as const,
    modelType: 'Window z-score heuristic (not the trained model)',
    trainingSamples: 0,
    featuresCount: 26,
    loaded: false,
    trainedChannelId: null,
    scoreTransform: null,
  }));

interface BatchRequest {
  subsystem: SubsystemName;
  telemetryValues: number[];
}

/**
 * Every detection tick the component makes is recorded here, in call order, so an
 * assertion can name WHICH tick it is talking about. Reading only the last call would
 * make the K4-46 "latest state" pin pass vacuously.
 */
const ticks: BatchRequest[][] = [];

/** Score per subsystem, so each card's displayed percentage is a unique query target. */
const SCORE_BY_SUBSYSTEM: Record<string, number> = {
  ADCS: 0.5,
  POWER_EPS: 0.3,
  THERMAL: 0.1,
  SENSOR_SOLAR: 0.2,
};

const recordTick = (requests: BatchRequest[]): void => {
  ticks.push(requests);
};

const batchReturning = (mode: MLInferenceResult['inferenceMode']): ((requests: BatchRequest[]) => Promise<Map<SubsystemName, MLInferenceResult>>) => {
  return async (requests) => {
    recordTick(requests);
    const out = new Map<SubsystemName, MLInferenceResult>();
    for (const r of requests) {
      out.set(r.subsystem, result(r.subsystem, {
        inferenceMode: mode,
        anomalyScore: SCORE_BY_SUBSYSTEM[r.subsystem] ?? 0.1,
        isAnomaly: false,
      }));
    }
    return out;
  };
};

const batchCallCount = (): number => ticks.length;

const adcVectorOf = (call: number): number[] | undefined =>
  ticks[call]?.find((r) => r.subsystem === 'ADCS')?.telemetryValues;

const mountModal = (state: SatelliteState = BASE) => {
  const ringBufferRef: MutableRefObject<TelemetryRingBuffer> = { current: new TelemetryRingBuffer(600, 32) };
  const view = render(
    <MLAnomalyMonitorModal state={state} ringBufferRef={ringBufferRef} onClose={() => undefined} />,
  );
  return { ...view, ringBufferRef };
};

const tick = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
};

beforeEach(() => {
  ticks.length = 0;
  svc.getEffectiveFallbackThreshold.mockReturnValue(0.55);
  svc.setFallbackThreshold.mockReset();
  svc.getModelCatalog.mockReturnValue(CATALOG);
  svc.getModelStatuses.mockReturnValue(fallbackStatuses());
  svc.evaluateTelemetryVectorsBatch.mockImplementation(batchReturning('onnx-isolation-forest'));
  svc.initialize.mockResolvedValue(fallbackStatuses());
  svc.getTrainedChannelId.mockImplementation((catalog: ModelCatalog, sub: string) => {
    const first = catalog[sub]?.trainedChannel?.[0];
    return typeof first?.channelId === 'string' ? first.channelId : null;
  });
  fed.trainLocal.mockReset();
  fed.sendUpdate.mockResolvedValue(null);
  fed.fetchRoundAccounting.mockResolvedValue(null);
  room.getJoinedRoomId.mockReturnValue(null);
  faultLedger.getActiveFaults.mockReturnValue([]);
  scoringMock.cap = 9000;
  scoringMock.scoreCalls = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ─── K4-17 ───────────────────────────────────────────────────────────────────
describe('K4-17 per-model retrain claim is gated on that model\'s own metadata', () => {
  const verificationCell = (subsystem: string): HTMLElement => {
    const row = screen
      .getAllByRole('row')
      .find((r) => r.textContent?.startsWith(subsystem));
    if (!row) throw new Error(`no catalog row for ${subsystem}`);
    const cells = row.querySelectorAll('td');
    return cells[cells.length - 1];
  };

  it('renders UNVERIFIED for a row whose own metadata has no evaluation.computedAt', () => {
    mountModal();
    // RED against pre-fix bytes: that cell read "RETRAINED ON REAL DATA" unconditionally.
    for (const sub of ['POWER_EPS', 'THERMAL']) {
      const text = verificationCell(sub).textContent ?? '';
      expect(text).toContain('UNVERIFIED');
      expect(text).not.toContain('RETRAINED ON REAL DATA');
    }
  });

  it('renders the evaluated date only for rows whose own metadata carries it', () => {
    mountModal();
    expect(verificationCell('ADCS').textContent).toContain('RETRAINED ON REAL DATA · 2026-09-05');
    expect(verificationCell('SENSOR_SOLAR').textContent).toContain('RETRAINED ON REAL DATA · 2026-08-22');
  });

  it('does not let the top-level metadata.retrainedOn promote an unsubstantiated row', () => {
    // The real mlTrainedModelsMetadata.json top-level block DOES claim a retrain date.
    // The decision under test is per-row, so one catalog where every row lacks the field
    // must produce four UNVERIFIED cells and zero verified badges.
    svc.getModelCatalog.mockReturnValue({
      ADCS: { modelType: 'IF', trainingSamples: 1, threshold: 0.5 },
      POWER_EPS: { modelType: 'IF', trainingSamples: 1, threshold: 0.5 },
      THERMAL: { modelType: 'IF', trainingSamples: 1, threshold: 0.5 },
      SENSOR_SOLAR: { modelType: 'IF', trainingSamples: 1, threshold: 0.5 },
    });
    mountModal();
    const badges = screen.getAllByText('UNVERIFIED');
    expect(badges.length).toBe(4);
    expect(screen.queryByText(/RETRAINED ON REAL DATA/)).toBeNull();
  });
});

// ─── K4-18 ───────────────────────────────────────────────────────────────────
describe('K4-18 federated training window is sized capacity x 32 channels', () => {
  /** A live ring built exactly like twinStore.ts:183 — `new TelemetryRingBuffer(600, 32)`. */
  const fillLiveRing = (frames: number): TelemetryRingBuffer => {
    const ring = new TelemetryRingBuffer(600, 32);
    for (let i = 0; i < frames; i++) {
      const values = new Array<number>(32).fill(0);
      values[0] = i; // frame ordinal
      values[31] = 1000 + i; // last channel — the one a narrow `channels` would truncate
      ring.push(100 + i, values);
    }
    return ring;
  };

  const trainWith = async (frames: number): Promise<TelemetryRingBuffer> => {
    const rings: TelemetryRingBuffer[] = [];
    fed.trainLocal.mockImplementation(async (windowRing: TelemetryRingBuffer) => {
      rings.push(windowRing);
      return null; // honest no-update path; the assertion is about the ring, not the result
    });
    const { ringBufferRef } = mountModal();
    ringBufferRef.current = fillLiveRing(frames);
    await tick(400);
    fireEvent.click(screen.getByRole('button', { name: 'Train Local Delta & Contribute' }));
    await tick(0);
    const windowRing = rings[rings.length - 1];
    if (!windowRing) throw new Error('trainLocal was never called with a window ring');
    return windowRing;
  };

  it('passes a 200-frame x 32-channel window for a 250-frame live ring', async () => {
    const windowRing = await trainWith(250);
    // FIRST arg = frame capacity (capped at 200), SECOND arg = channel width (fixed 32).
    expect(windowRing.getCapacity()).toBe(200);
    const frame = windowRing.getFrame(0);
    // RED inputs: `new TelemetryRingBuffer(cap, liveRing.getCapacity())` -> 600,
    // `new TelemetryRingBuffer(cap, cap)` -> 200, `(32, cap)` -> swapped args (capacity 32).
    expect(frame?.values.length).toBe(32);
    expect(frame?.values[31]).toBe(1050); // start = 250 - 200 = 50, so frame 0 is live frame 50
    expect(windowRing.getCount()).toBe(200);
  });

  it('keeps every channel of the newest frame through the copy', async () => {
    const windowRing = await trainWith(250);
    const newest = windowRing.getFrame(199);
    expect(newest?.values.length).toBe(32);
    expect(newest?.values[0]).toBe(249);
    expect(newest?.values[31]).toBe(1249);
  });

  it('reports the window it actually built, not the ring it was handed', async () => {
    const windowRing = await trainWith(250);
    // trainLocal answered null above, so the component's own status line names the window
    // depth it constructed — the operator-visible form of the same decision.
    expect(screen.getByText(/produced no update on 200 real ring frames/)).toBeTruthy();
    expect(windowRing.getFrame(200)).toBeNull();
  });
});

// ─── K4-46 ───────────────────────────────────────────────────────────────────
describe('K4-46 the 400 ms detection tick reads the latest committed state', () => {
  it('sends the mounted RW-2 values on the first tick', async () => {
    mountModal();
    await tick(400);
    expect(adcVectorOf(0)).toEqual([0.38, 24.1, 0.001, 0.002, 0.001, 1800]);
  });

  it('sends the re-rendered RW-2 values on the next tick, not the mount snapshot', async () => {
    const { rerender } = mountModal();
    await tick(400);
    rerender(
      <MLAnomalyMonitorModal
        state={{
          ...BASE,
          attitude: { ...BASE.attitude, ratesDegS: [0.5, 0.6, 0.7] },
          reactionWheels: [wheel({ currentDrawAmps: 0.91, temperatureC: 41.2, speedRpm: 5400 })],
        }}
        ringBufferRef={{ current: new TelemetryRingBuffer(600, 32) }}
        onClose={() => undefined}
      />,
    );
    await tick(400);
    // RED input: `useLayoutEffect(() => { stateRef.current = state; }, [])` freezes the ref,
    // so this second tick still reports the mount snapshot [0.38, 24.1, 0.001, 0.002, 0.001, 1800].
    expect(adcVectorOf(1)).toEqual([0.91, 41.2, 0.5, 0.6, 0.7, 5400]);
  });

  it('does not tear the interval down when the parent re-renders at 10 Hz (C-1 premise)', async () => {
    const { rerender } = mountModal();
    for (let i = 0; i < 3; i++) {
      await tick(100);
      rerender(
        <MLAnomalyMonitorModal
          state={{ ...BASE, timestamp: i }}
          ringBufferRef={{ current: new TelemetryRingBuffer(600, 32) }}
          onClose={() => undefined}
        />,
      );
    }
    await tick(100);
    // 300 ms of 10 Hz re-renders must not have fired a tick yet, and the 400 ms boundary
    // must still be measured from MOUNT. Re-attaching `state` to the interval deps resets the
    // 400 ms clock on every rerender, so this lands at 0 calls instead of 1.
    expect(batchCallCount()).toBe(1);
  });

  it('skips the tick entirely when solar array 1 has no power reading yet', async () => {
    mountModal({ ...BASE, solarArrays: [] });
    await tick(400);
    expect(batchCallCount()).toBe(0);
  });
});

// ─── ENH-08 operator threshold decision (extra pin, not one of the six ids) ──
it('exposes exactly one dialog and keeps its controls in the shared modal', () => {
  const { container } = render(
    <Modal title="ML anomaly monitor">
      <MLAnomalyMonitorModal state={BASE} ringBufferRef={{ current: new TelemetryRingBuffer(600, 32) }} onClose={() => undefined} />
    </Modal>,
  );
  expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  const dialog = screen.getByRole('dialog', { name: 'ML anomaly monitor' });
  expect(dialog.contains(screen.getByRole('button', { name: 'Close NASA ML anomaly monitor' }))).toBe(true);
});

describe('ENH-08 slider moves the z-score fallback decision line, not the model verdict', () => {
  const scoreCell = () => screen.getByText('50.0%');

  it('paints the score critical once it crosses the operator line and nominal below it', async () => {
    svc.evaluateTelemetryVectorsBatch.mockImplementation(batchReturning('z-score'));
    mountModal();
    await tick(400);
    // Default line 0.55 > score 0.50 -> below threshold. The dark MCC palette
    // expresses the below/above pair as mcc-nominal / mcc-critical (the light
    // text-emerald-700 / text-rose-600 tokens this assertion used to read).
    expect(scoreCell().className).toContain('text-mcc-nominal');
    fireEvent.change(screen.getByLabelText('Anomaly detection threshold (z-score fallback mode)'), {
      target: { value: '0.45' },
    });
    // The component must push the new line into the service, not merely re-paint itself.
    expect(svc.setFallbackThreshold).toHaveBeenCalledWith(0.45);
    await tick(400);
    expect(scoreCell().className).toContain('text-mcc-critical');
    // ...while the model verdict badge stays NOMINAL: colour follows the operator line,
    // the badge follows isAnomaly. RED if either is hardwired to the other.
    expect(screen.getAllByText('NOMINAL').length).toBe(3);
  });
});

/**
 * W59 — first coverage for the parts of this component the K4 suites never reached: the
 * Evaluation Evidence tab, the engine-status badge, and the room-scoped federated round
 * panel. All three are operator-facing, and two of them carry honesty claims.
 *
 * W59 (ML-LABEL-1) is the one the lead asked for specifically: `FEDERATED_PRIVACY_DISCLAIMER`
 * and `FEDERATED_ROUND_DISCLAIMER` are the honesty surface of the whole federated-learning
 * feature (W59/ISS-06 removed two "GDPR-compliant" comments because nothing supports them).
 * Those two constants are imported, mocked and pinned in this file — but nothing asserted
 * they are ever RENDERED. An imported-but-unrendered disclaimer is the same defect as a
 * mis-worded one: the operator is left believing a privacy label exists when the panel shows
 * none. These tests read them out of the DOM.
 *
 * W59 (ML-EVAL-2) is a data-honesty pin on the Evaluation tab. The subsystem-level table
 * reads `evaluation.eventLevel`, where `labeledEvents` is a COUNT, while the per-channel
 * table below reads `evaluation.perChannel[*].labeledEvents`, where it is an ARRAY OF ANOMALY
 * TIME WINDOWS. The two shapes are easy to confuse and both land in the same panel. These
 * tests read the shipped `mlTrainedModelsMetadata.json` and assert each subsystem's rendered
 * detected/total equals its own metadata figures, so a future edit that transposes the two
 * shapes fails here rather than quietly reporting the wrong recall.
 *
 * Gate policy (house rule, unchanged): ZERO jest-dom matchers.
 */
import mlTrainedModelsMetadata from '../../data/mlTrainedModelsMetadata.json';

describe('W59 (ML-LABEL-1) both federated honesty labels are actually RENDERED', () => {
  it('shows the privacy disclaimer verbatim, in the panel that describes the mechanism', () => {
    mountModal();

    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    // The constant, not a paraphrase of it: this is the pinned string the service exports.
    expect(text).toContain('Privacy label: privacy noise sigma=1e-4, not formal differential privacy.');
    // It sits next to the block that describes the mechanism, so the operator reads the
    // claim and its limit in the same place.
    expect(text).toContain('Federated learning (room-scoped rounds)');
  });

  it('renders the round disclaimer as a badge, not only as a code comment', () => {
    mountModal();

    const badge = Array.from(document.querySelectorAll('span')).find(
      (el) => el.textContent?.trim() === 'authenticated participants, non-private updates',
    );
    expect(badge, 'the FEDERATED_ROUND_DISCLAIMER badge must be in the DOM').toBeDefined();
  });

  // The two strings exist precisely because these claims are NOT supportable here. Assert
  // the absence so a future "improvement" that reintroduces one is caught at the DOM.
  it('states no compliance claim anywhere in the federated sections', () => {
    mountModal();

    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    for (const banned of [/gdpr/i, /hipaa/i, /ccpa/i, /\bISO ?\d/i, /\bcertified\b/i, /\bcompliant\b/i]) {
      expect(text, `compliance claim ${banned} rendered in the ML monitor`).not.toMatch(banned);
    }
    // Guard against vacuity: the panel must have really rendered.
    expect(text.length).toBeGreaterThan(500);
    expect(text).toContain('Train Local Delta & Contribute');
  });

  it('says a federated round needs a room instead of offering a dead button', () => {
    room.getJoinedRoomId.mockReturnValue(null);
    mountModal();

    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('Not in a mission room');
    // No contribute/close controls without a room — the round panel must not render buttons
    // that would silently no-op (both handlers early-return on a null room id).
    expect(screen.queryByRole('button', { name: /Contribute to room round/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Close round/ })).toBeNull();
  });
});

describe('W59 (ML-EVAL-2) Evaluation Evidence tab renders each level from its own metadata shape', () => {
  it('shows the Evaluation Evidence tab on demand and returns to the monitor', () => {
    mountModal();
    // "Real-Time Monitor" is only mounted on the monitor tab.
    expect(screen.queryByLabelText('Anomaly detection threshold (z-score fallback mode)')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Evaluation Evidence/ }));
    expect(screen.queryByLabelText('Anomaly detection threshold (z-score fallback mode)')).toBeNull();
    expect(document.body.textContent ?? '').toContain('Subsystem operating points');

    fireEvent.click(screen.getByRole('button', { name: /Real-Time Monitor/ }));
    expect(screen.getByLabelText('Anomaly detection threshold (z-score fallback mode)')).toBeTruthy();
  });

  it('renders every subsystem row with its OWN labeled-event counts', () => {
    svc.getModelCatalog.mockReturnValue(mlTrainedModelsMetadata.subsystems as unknown as ModelCatalog);
    mountModal();
    fireEvent.click(screen.getByRole('button', { name: /Evaluation Evidence/ }));

    const body = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    for (const [sub, meta] of Object.entries(mlTrainedModelsMetadata.subsystems)) {
      const ev = (
        meta as { evaluation?: { eventLevel?: { labeledEvents?: number; labeledEventsDetected?: number } } }
      ).evaluation;
      if (!ev?.eventLevel) continue;
      const { labeledEvents, labeledEventsDetected } = ev.eventLevel;
      expect(body, `${sub} row must be present`).toContain(sub);
      // The subsystem-level cell is detected/total, where the total is a COUNT.
      expect(body, `${sub} detected/total`).toContain(`${labeledEventsDetected}/${labeledEvents}`);
    }
  });

  it('renders the per-channel table with internally consistent event ratios', () => {
    svc.getModelCatalog.mockReturnValue(mlTrainedModelsMetadata.subsystems as unknown as ModelCatalog);
    mountModal();
    fireEvent.click(screen.getByRole('button', { name: /Evaluation Evidence/ }));

    // The per-channel block names itself; if it never renders, nothing below is asserted.
    expect(document.body.textContent ?? '').toContain('Per-Channel Evaluation');
    const channelSections = document.querySelectorAll('details');
    expect(channelSections.length).toBeGreaterThan(0);
    expect(Array.from(channelSections).every((section) => !section.open)).toBe(true);
    for (const section of channelSections) fireEvent.click(section.querySelector('summary')!);
    expect(Array.from(channelSections).every((section) => section.open)).toBe(true);

    const rows = Array.from(document.querySelectorAll('tbody tr')).filter((r) =>
      /^[A-Z]-\d+$/.test((r.querySelector('td')?.textContent ?? '').trim()),
    );
    expect(rows.length).toBeGreaterThan(10);

    // Every detected/total cell must be internally consistent: a detector cannot hit more
    // events than exist, and cannot report zero labeled events on a labeled channel. These
    // are the visible symptoms of the two metadata shapes (count vs window-array) being
    // transposed by accident, which is the failure this table is uniquely positioned to make.
    const seen: string[] = [];
    for (const r of rows) {
      const channel = (r.querySelector('td')?.textContent ?? '').trim();
      const cell = (r.querySelectorAll('td')[5]?.textContent ?? '').trim();
      const m = /^(\d+)\/(\d+)$/.exec(cell);
      if (!m) throw new Error(`malformed Labeled Events Hit cell for ${channel}: ${JSON.stringify(cell)}`);
      expect(Number(m[2]), `${channel} claims fewer events than it hit (${cell})`).toBeGreaterThanOrEqual(
        Number(m[1]),
      );
      expect(Number(m[2]), `${channel} reports zero labeled events`).toBeGreaterThan(0);
      seen.push(`${channel}:${cell}`);
    }
    // Pin the one multi-window channel explicitly. G-7 carries THREE anomaly windows
    // ([[3650,3750],[5050,5100],[7560,7675]]) and detected 3, so the cell must read 3/3 —
    // which it does only because `labeledEventsDetected` counts windows too. A future
    // generator that emits per-window hits would make this read 1/3 and fail here.
    expect(seen).toContain('G-7:3/3');
  });

  it('reports the metadata own validation standard instead of a hardcoded corpus name', () => {
    mountModal();
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    const metadata = (
      mlTrainedModelsMetadata as unknown as { metadata?: { validationStandard?: string } }
    ).metadata;
    expect(text).toContain(metadata?.validationStandard ?? '');
  });
});

describe('W59 · engine badge reports the engine that is actually live', () => {
  it('says the worker is unavailable when no ONNX session comes up', async () => {
    svc.initialize.mockResolvedValue(fallbackStatuses());
    mountModal();
    await tick(0);
    // initInFlight is stubbed false and init resolved, so the honest third state is the
    // one that must render — not a permanent "loading".
    expect(document.body.textContent ?? '').toContain('Z-Score Baseline (ONNX worker unavailable)');
  });

  it('counts live ONNX engines when the worker reports sessions', async () => {
    svc.initialize.mockResolvedValue(fallbackStatuses());
    svc.getModelStatuses.mockReturnValue(
      SUBSYSTEMS.map((subsystem) => ({
        subsystem,
        mode: 'onnx-isolation-forest' as const,
        modelType: 'IsolationForest(100 Trees)',
        trainingSamples: 4000,
        featuresCount: 26,
        loaded: subsystem === 'ADCS' || subsystem === 'POWER_EPS',
        trainedChannelId: 'A-1',
        scoreTransform: null,
      })),
    );
    mountModal();
    await tick(0);
    expect(document.body.textContent ?? '').toContain('ONNX IsolationForest (worker) — 2/4 engines live');
  });

  // W59 (A11Y-3): this badge changes on its own — "Starting ONNX engines…" ->
  // "ONNX … 4/4 engines live", or -> "Z-Score Baseline (ONNX worker unavailable)". That
  // last transition is the one that matters: the same anomaly score means something
  // different once the trained model is gone and a window heuristic is answering, and it
  // happens on a worker timeout with no user action. A screen-reader user is never told
  // unless the badge is a status region. RED against the pre-fix bytes (a bare <span>).
  it('exposes the engine badge as a status region so a seat hears a silent fallback', async () => {
    svc.initialize.mockResolvedValue(fallbackStatuses());
    mountModal();
    await tick(0);

    const status = document.querySelector('[role="status"]');
    expect(status, 'the engine badge must be a live status region').not.toBeNull();
    // …and it is the ENGINE badge, not some other status region on the page.
    expect(status?.textContent ?? '').toContain('Z-Score Baseline');
  });
});
// ─── W59 (NAN-3): an absent detector result is ABSENT, not "0.0% NOMINAL" ─────────
describe('W59 · an unreadable detector reading is reported as absent, not invented', () => {
  // This state is REACHABLE, not hypothetical. `adcsResult`/`epsResult`/`thermalResult`
  // all initialise to `null`, and the 400 ms inference interval EARLY-RETURNS without
  // setting any of them when `state.solarArrays[0]` is absent:
  //
  //     const array1PowerW = s.solarArrays[0]?.powerWatts;
  //     if (array1PowerW === undefined) return;   // <- tick skipped entirely
  //
  // (That guard exists because feeding a fabricated 0 W into the EPS model would
  // mis-detect — the code is RIGHT to skip. The renderer is what is wrong.)
  //
  // Before this fix each of the three subsystem cards rendered, for a result that does
  // not exist yet:
  //   • badge          "NOMINAL"            (line 457/496/535)
  //   • score          "0.0%"               (line 465/504/543)
  //   • bar width      0% of an EMERALD bar (line 473/512/551)
  //   • confidence     "undefined%"         (line 477/516/555)
  //
  // A green bar at zero with "NOMINAL" beside it is the most reassuring possible reading,
  // and it is what an operator sees for every subsystem in the window between opening the
  // panel and the first successful inference — and forever, on the solar-array guard path.
  // An absent measurement drawn as a perfect score is the same defect the AAR folder fixed
  // for the debrief panel (W59/NAN-1/2), on the surface an operator reads DURING a run
  // rather than after one.
  const noTelemetry = (): SatelliteState => ({ ...BASE, solarArrays: [] });

  const TITLES = ['ADCS Attitude Model', 'EPS Power Model', 'Thermal Control Model'];

  /** Resolve the article itself so one subsystem cannot satisfy another’s assertions. */
  const subsystemCard = (container: HTMLElement, title: string): HTMLElement => {
    const own = container.querySelector<HTMLElement>(`article[aria-label="${title}"]`);
    if (!own) throw new Error(`could not resolve the ${title} card`);
    return own;
  };
  const cardsOf = (container: HTMLElement): HTMLElement[] => TITLES.map(title => subsystemCard(container, title));

  /**
   * The bar TRACK elements belonging to `card` itself. The dark MCC palette draws
   * the recessed track in `bg-mcc-void` (the light `bg-slate-100` this locator
   * originally read); `overflow-hidden` remains the clipping marker.
   */
  const tracksOwnedBy = (card: HTMLElement): HTMLElement[] =>
    Array.from(card.querySelectorAll<HTMLElement>('div')).filter(
      (d) => d.className.includes('bg-mcc-void') && d.className.includes('overflow-hidden'),
    );

  it('renders "—" and a neutral bar for a detector that has not produced a reading', () => {
    const { container } = mountModal(noTelemetry());

    // Measured, not assumed: nothing has been inferred, so every card is in the absent state.
    expect(batchCallCount()).toBe(0);

    for (const card of cardsOf(container)) {
      const text = (card.textContent ?? '').replace(/\s+/g, ' ');
      // The score is NOT a number. Scoped to the "Anomaly Score:" line: a bare /0%/ over
      // the whole card also matches unrelated percentages printed elsewhere on it, which
      // would make this assertion fail for the wrong reason (it did, once).
      // The em dash is immediately followed by "Display" (no separating space survives the
      // whitespace collapse, since the score lives in its own <strong>), so the score is
      // taken as "whatever sits between the label and the next word" rather than by class.
      const scoreLine = text.match(/Anomaly Score:(.*?)Display confidence/)?.[1] ?? '';
      expect(scoreLine, `no readable Anomaly Score line on this card: ${text}`).not.toBe('');
      expect(scoreLine.trim(), 'an absent score must not begin with a digit').not.toMatch(/^\d/);
      // The confidence is not "undefined%".
      expect(text).not.toMatch(/undefined/);
      // The absent marker is shown instead.
      expect(text).toMatch(/—/);
    }
  });

  it('does not draw an absent reading as NOMINAL, in any of the three cards', () => {
    const { container } = mountModal(noTelemetry());

    // "NOMINAL" is a VERDICT. With no inference result there is no verdict to render, and
    // rendering one is the actual harm here — it is what an operator acts on.
    const badges = cardsOf(container)
      .map((c) => Array.from(c.querySelectorAll('span')).map((s) => s.textContent?.trim() ?? ''))
      .flat()
      .filter((t) => t.length > 0);

    expect(badges.length).toBeGreaterThan(0);
    expect(badges.filter((t) => t === 'NOMINAL')).toHaveLength(0);
    expect(badges.filter((t) => t === 'ANOMALY DETECTED')).toHaveLength(0);
  });

  it('renders an empty bar track for an absent reading, never a filled green one', () => {
    const { container } = mountModal(noTelemetry());

    // The bar is a <div> whose inline width is the score. For an absent reading the track
    // must be EMPTY — the fix renders no fill element at all rather than a 0%-wide one,
    // because "0% width, emerald coloured" is still a drawn bar.
    //
    // VACUOUS-PASS FIX (this test previously asserted nothing). The fill is gated on
    // `{adcsResult && (...)}`, so with noTelemetry() NO fill div exists. The old body
    // collected those non-existent fills into an array and asserted
    // `fills.every(d => !/bg-emerald-500/.test(d.className))` — and `every` over an EMPTY
    // array is vacuously true. Measured: 0 width-bearing divs existed. The test therefore
    // passed for the absent case AND would have passed if every bar had been emerald, so it
    // could not go red on any regression of the property it names.
    //
    // The claim is now made positively, in the form that cannot pass on absence:
    //   1. the empty TRACK exists for each card (so a missing track fails), and
    //   2. it has NO fill child at all — `children.length === 0` is an equality, not a
    //      universal quantifier, so an injected emerald fill fails it.
    // The real-reading half is already pinned separately by 'still renders the real score
    // and verdict once inference has run', which requires the fill to reappear.
    for (const title of TITLES) {
      const card = subsystemCard(container, title);
      const ownTracks = tracksOwnedBy(card);
      expect(ownTracks.length, `the ${title} card must render exactly one bar track`).toBe(1);
      // An absent reading draws no fill: the track is empty. `children.length === 0` is an
      // equality, so an injected emerald fill fails it.
      expect(
        ownTracks[0].children.length,
        'an absent reading must leave the bar track with no fill element',
      ).toBe(0);
      // Belt and braces: no width-bearing div anywhere on the card may claim a fill width.
      const widthDivs = Array.from(card.querySelectorAll<HTMLElement>('div[style*="width"]'));
      expect(widthDivs.every((d) => (d.style.width ?? '') === '')).toBe(true);
    }
  });

  // The paired positive control: the track IS fillable, and a real score fills it. This is
  // what makes the assertion above meaningful — without it, "no fill exists" would also be
  // true for a panel that never draws a bar at all.
  it('fills the same track once a real score exists', async () => {
    const { container } = mountModal();
    await tick(500);

    // ADCS — SCORE_BY_SUBSYSTEM.ADCS = 0.5.
    const adcs = subsystemCard(container, 'ADCS Attitude Model');
    const track = tracksOwnedBy(adcs)[0];
    expect(track, 'the bar track must still exist once inference has run').toBeDefined();

    const fill = track!.querySelector<HTMLElement>('div[style*="width"]');
    expect(fill, 'a real reading must draw a fill inside the track').not.toBeNull();
    // SCORE_BY_SUBSYSTEM.ADCS is 0.5, so barWidthFor yields exactly '50%'. Asserting the
    // value (rather than only "not empty") is what pins the width to the score.
    expect(fill!.style.width).toBe('50%');
  });

  // The other half of the contract: a REAL reading still renders normally. Without this,
  // a "fix" that just blanked the whole panel would pass the three tests above.
  it('still renders the real score and verdict once inference has run', async () => {
    mountModal();
    await tick(500);

    expect(batchCallCount()).toBeGreaterThan(0);
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    // A real inference produced a real score; the honest rendering is back.
    expect(text).toMatch(/\d+\.\d%/);
    expect(text).toMatch(/NOMINAL|ANOMALY DETECTED/);
  });
});

describe('W60 (ML-DATE-SPREAD) the evaluation caption must not present one model\'s date as the table\'s', () => {
  /**
   * RED ON THE PRE-FIX BYTES. The caption over the Subsystem-Level Operating
   * Points table read:
   *
   *     Computed {modelCatalog.ADCS?.evaluation?.computedAt} against the test split…
   *
   * — a single model's date, printed above all four rows. In the SHIPPED metadata
   * that is false: ADCS and SENSOR_SOLAR carry 2026-09-05, POWER_EPS carries
   * 2026-09-21, and THERMAL carries 2026-10-08 — THREE distinct evaluation dates.
   * One date above four rows asserts they were
   * evaluated together; the row order gives no hint which one differs, and the
   * per-row verification cell shows only a green tick plus a date for the rows
   * that have one.
   *
   * `src/models/ml/mlMetadataHonesty.ts` names this exact hazard
   * ("A single 'computed <date>' caption above the table implies one evaluation
   * run; that was never true") and ships `distinctEvaluationDates` for it — but
   * no UI imported that module, so nothing was gated. These pins assert the
   * caption against the REAL metadata fixture, which is the mixed case.
   *
   * Sensitivity: restore the ADCS-only caption and the first assertion goes red
   * (it finds ADCS's date with no mention of the second date or the row count).
   */
  const captionText = (): string => {
    svc.getModelCatalog.mockReturnValue(
      mlTrainedModelsMetadata.subsystems as unknown as ModelCatalog,
    );
    mountModal();
    fireEvent.click(screen.getByRole('button', { name: /Evaluation Evidence/ }));
    return (document.body.textContent ?? '').replace(/\s+/g, ' ');
  };

  it('names the date SPREAD when the models were evaluated on different dates', () => {
    const dates = [
      ...new Set(
        Object.values(mlTrainedModelsMetadata.subsystems).map(
          (m) => m.evaluation.computedAt.slice(0, 10),
        ),
      ),
    ].sort();
    // The fixture must actually be a spread, or this test asserts nothing.
    expect(dates.length, 'fixture no longer mixes dates — the pin is vacuous').toBeGreaterThan(1);

    const body = captionText();
    for (const d of dates) {
      expect(body, `caption must name evaluation date ${d}`).toContain(d);
    }
    // And it must say the rows differ rather than implying one shared run.
    expect(body).toContain(`${dates.length} different dates`);
    expect(body).toContain("each row's date is its own");
  });

  it('does NOT claim a single computed date for the mixed table', () => {
    const adcsDate = mlTrainedModelsMetadata.subsystems.ADCS.evaluation.computedAt.slice(0, 10);
    const body = captionText();
    // The old caption's literal shape: "Computed 2026-09-05 against the test split".
    // With a spread present, that sentence must not appear.
    expect(
      body.includes(`Computed ${adcsDate} against the test split`),
      `caption still presents ADCS's ${adcsDate} as the table's single date`,
    ).toBe(false);
  });

  it('still reports a SINGLE date when every model agrees on one', () => {
    // The anti-false-negative control: the honest caption must not degenerate into
    // always saying "different dates" — with a uniform catalog it reports the date.
    const uniform = {
      ADCS: {
        ...mlTrainedModelsMetadata.subsystems.ADCS,
        evaluation: {
          ...mlTrainedModelsMetadata.subsystems.ADCS.evaluation,
          computedAt: '2026-09-05T00:00:00Z',
        },
      },
      POWER_EPS: {
        ...mlTrainedModelsMetadata.subsystems.POWER_EPS,
        evaluation: {
          ...mlTrainedModelsMetadata.subsystems.POWER_EPS.evaluation,
          computedAt: '2026-09-05T00:00:00Z',
        },
      },
    };
    svc.getModelCatalog.mockReturnValue(uniform as unknown as ModelCatalog);
    mountModal();
    fireEvent.click(screen.getByRole('button', { name: /Evaluation Evidence/ }));
    const body = (document.body.textContent ?? '').replace(/\s+/g, ' ');

    expect(body).toContain('Computed 2026-09-05 against the test split');
    expect(body).not.toContain('different dates');
  });
});

// ─── Queue #13: absent subsystems are WITHHELD, never fed nominal seeds ───────
describe('Q13 an absent subsystem is withheld from inference, not fed nominal inputs', () => {
  const cardOf = (container: HTMLElement, title: string): HTMLElement => {
    const own = container.querySelector<HTMLElement>(`article[aria-label="${title}"]`);
    if (!own) throw new Error(`could not resolve the ${title} card`);
    return own;
  };
  const subsystemsOf = (call: number): string[] =>
    (ticks[call] ?? []).map((r) => r.subsystem);
  const vectorOf = (call: number, sub: string): number[] | undefined =>
    ticks[call]?.find((r) => r.subsystem === sub)?.telemetryValues;
  const badgesOf = (card: HTMLElement): string[] =>
    Array.from(card.querySelectorAll('span'))
      .map((s) => s.textContent?.trim() ?? '')
      .filter((t) => t.length > 0);
  const cardText = (card: HTMLElement): string =>
    (card.textContent ?? '').replace(/\s+/g, ' ');

  it('withholds ADCS when RW-2 is absent and still infers EPS + THERMAL that tick', async () => {
    const { container } = mountModal({ ...BASE, reactionWheels: [] });
    await tick(400);
    // RED pre-fix: ADCS reached the batch carrying the fabricated seeds
    // 0.38 A / 24.1 °C / 1800 rpm and produced a verdict about a wheel that is not there.
    expect(subsystemsOf(0)).toEqual(['POWER_EPS', 'THERMAL']);
    expect(vectorOf(0, 'ADCS')).toBeUndefined();
    // EPS vector is byte-identical to the all-present tick (fixture cell 2: 4.1 V / 22 °C).
    expect(vectorOf(0, 'POWER_EPS')).toEqual([28.1, 3.7, 4.1, 22, 91, 160]);

    const adcs = cardOf(container, 'ADCS Attitude Model');
    expect(cardText(adcs)).toContain('INSUFFICIENT DATA');
    expect(cardText(adcs)).toContain('RW-2 absent');
    expect(badgesOf(adcs).filter((t) => t === 'NOMINAL' || t === 'ANOMALY DETECTED')).toHaveLength(0);
  });

  it('withholds EPS when battery cell 2 is absent and still infers ADCS + THERMAL', async () => {
    const state: SatelliteState = {
      ...BASE,
      battery: { ...BASE.battery, cells: BASE.battery.cells.filter((c) => c.id !== 2) },
    };
    const { container } = mountModal(state);
    await tick(400);
    // RED pre-fix: EPS reached the batch carrying fabricated 4.12 V / 21.8 °C for cell 2.
    expect(subsystemsOf(0)).toEqual(['ADCS', 'THERMAL']);
    expect(vectorOf(0, 'POWER_EPS')).toBeUndefined();

    const eps = cardOf(container, 'EPS Power Model');
    expect(cardText(eps)).toContain('INSUFFICIENT DATA');
    expect(cardText(eps)).toContain('cell 2 absent');
    expect(badgesOf(eps).filter((t) => t === 'NOMINAL' || t === 'ANOMALY DETECTED')).toHaveLength(0);
  });

  it('withholds THERMAL when the PAYLOAD node is absent', async () => {
    const state: SatelliteState = {
      ...BASE,
      thermalNodes: BASE.thermalNodes.filter((n) => n.id !== 'PAYLOAD'),
    };
    const { container } = mountModal(state);
    await tick(400);
    // RED pre-fix: the PAYLOAD slot silently carried the 18.2 °C nominal seed.
    expect(subsystemsOf(0)).toEqual(['ADCS', 'POWER_EPS']);
    expect(vectorOf(0, 'THERMAL')).toBeUndefined();

    const thermal = cardOf(container, 'Thermal Control Model');
    expect(cardText(thermal)).toContain('INSUFFICIENT DATA');
    expect(cardText(thermal)).toContain('PAYLOAD absent');
  });

  it('withholds THERMAL when the TX_S_BAND node is absent', async () => {
    const state: SatelliteState = {
      ...BASE,
      thermalNodes: BASE.thermalNodes.filter((n) => n.id !== 'TX_S_BAND'),
    };
    const { container } = mountModal(state);
    await tick(400);
    // RED pre-fix: the TX_S_BAND slot silently carried the 34.2 °C nominal seed.
    expect(subsystemsOf(0)).toEqual(['ADCS', 'POWER_EPS']);

    const thermal = cardOf(container, 'Thermal Control Model');
    expect(cardText(thermal)).toContain('INSUFFICIENT DATA');
    expect(cardText(thermal)).toContain('TX_S_BAND absent');
  });

  it('clears a stale ADCS verdict the tick after RW-2 drops out', async () => {
    const view = mountModal();
    await tick(400);
    expect(cardText(cardOf(view.container, 'ADCS Attitude Model'))).toContain('NOMINAL');

    view.rerender(
      <MLAnomalyMonitorModal
        state={{ ...BASE, reactionWheels: [] }}
        ringBufferRef={{ current: new TelemetryRingBuffer(600, 32) }}
        onClose={() => undefined}
      />,
    );
    await tick(400);

    // RED pre-fix: the second tick still sent the nominal-seeded ADCS vector and the
    // card kept showing the previous live verdict as if it were current.
    expect(subsystemsOf(1)).toEqual(['POWER_EPS', 'THERMAL']);
    const adcs = cardOf(view.container, 'ADCS Attitude Model');
    expect(cardText(adcs)).toContain('INSUFFICIENT DATA');
    expect(cardText(adcs)).not.toContain('50.0%');
    expect(badgesOf(adcs).filter((t) => t === 'NOMINAL' || t === 'ANOMALY DETECTED')).toHaveLength(0);
  });

  it('calls no inference at all when every monitored subsystem input is absent', async () => {
    const state: SatelliteState = {
      ...BASE,
      reactionWheels: [],
      battery: { ...BASE.battery, cells: BASE.battery.cells.filter((c) => c.id !== 2) },
      thermalNodes: [],
    };
    const { container } = mountModal(state);
    await tick(400);
    // RED pre-fix: one batch carrying three fully-fabricated vectors.
    expect(batchCallCount()).toBe(0);
    for (const title of ['ADCS Attitude Model', 'EPS Power Model', 'Thermal Control Model']) {
      expect(cardText(cardOf(container, title)), title).toContain('INSUFFICIENT DATA');
    }
  });

  it('sends byte-identical vectors for the all-present tick (every value distinct from every nominal seed)', async () => {
    const state: SatelliteState = {
      ...BASE,
      reactionWheels: [wheel({ currentDrawAmps: 0.55, temperatureC: 31.5, speedRpm: 2200 })],
      attitude: { ...BASE.attitude, ratesDegS: [0.11, 0.22, 0.33] },
      battery: {
        ...BASE.battery,
        busVoltageV: 27.9,
        totalCurrentAmps: 4.2,
        stateOfChargePct: 77,
        cells: [{ ...cell(2), voltageV: 3.97, temperatureC: 27.3 }],
      },
      thermalNodes: [
        node('OBC', 26.5),
        node('BAT', 20.5),
        node('PAYLOAD', 17.5),
        node('RW_BOX', 29.5),
        node('TX_S_BAND', 36.5),
      ],
    };
    mountModal(state);
    await tick(400);

    expect(subsystemsOf(0)).toEqual(['ADCS', 'POWER_EPS', 'THERMAL']);
    expect(vectorOf(0, 'ADCS')).toEqual([0.55, 31.5, 0.11, 0.22, 0.33, 2200]);
    expect(vectorOf(0, 'POWER_EPS')).toEqual([27.9, 4.2, 3.97, 27.3, 77, 160]);
    const thermal = vectorOf(0, 'THERMAL');
    expect(thermal?.slice(0, 5)).toEqual([26.5, 20.5, 17.5, 29.5, 36.5]);
    expect(thermal?.[5]).toBeCloseTo(1, 9); // 1e-12 kg/m³ × 1e12
  });
});

// ─── Event-aware live scoring: spam must not look responsive ──────────────────
describe('event-aware live panel: precision-weighted quality, spam taxed', () => {
  const sectionText = (): string => {
    const el = document.querySelector('section[aria-label="Event-aware detection this session"]');
    if (!el) throw new Error('event-aware section not rendered');
    return (el.textContent ?? '').replace(/\s+/g, ' ');
  };

  /** Batch impl whose per-subsystem anomaly flag is driven by `alarmed`. */
  const batchAlarming = (alarmed: (subsystem: string, call: number) => boolean) => {
    let call = 0;
    return async (requests: BatchRequest[]) => {
      recordTick(requests);
      const out = new Map<SubsystemName, MLInferenceResult>();
      for (const r of requests) {
        const on = alarmed(r.subsystem, call);
        out.set(r.subsystem, result(r.subsystem, {
          inferenceMode: 'onnx-isolation-forest',
          anomalyScore: on ? 0.9 : 0.1,
          isAnomaly: on,
        }));
      }
      call++;
      return out;
    };
  };

  it('shows ABSENT (—) quality before any known fault event, never a default number', async () => {
    mountModal();
    await tick(400);
    const text = sectionText();
    expect(text).toContain('No known fault event observed yet');
    expect(text).toContain('Event quality F0.5');
    // No numeric quality claim exists to game.
    expect(text).not.toMatch(/event quality \d/);
  });

  it('precise alarming inside fault ticks scores event quality 1.00', async () => {
    // Fault active for ticks 0..2 (calls), detector alarms exactly then.
    let call = 0;
    faultLedger.getActiveFaults.mockImplementation(() =>
      call < 3 ? [{ type: 'RW2_BEARING_DEGRADATION', intensity: 1 }] : [],
    );
    svc.evaluateTelemetryVectorsBatch.mockImplementation(batchAlarming((_s, c) => c < 3));
    const orig = svc.evaluateTelemetryVectorsBatch.getMockImplementation();
    void orig;
    mountModal();
    for (let i = 0; i < 5; i++) {
      await tick(400);
      call++;
    }
    const text = sectionText();
    expect(text).toContain('1/1 events detected');
    expect(text).toContain('event quality 1.00');
  });

  it('always-alarm spam detects 1/1 yet event quality collapses below 0.50', async () => {
    // RED against a hit-rate-only display: this pattern "detects" the fault
    // on every tick while alarming on all nominal ticks too.
    let call = 0;
    faultLedger.getActiveFaults.mockImplementation(() =>
      call >= 5 && call < 8 ? [{ type: 'RW2_BEARING_DEGRADATION', intensity: 1 }] : [],
    );
    svc.evaluateTelemetryVectorsBatch.mockImplementation(batchAlarming(() => true));
    mountModal();
    for (let i = 0; i < 10; i++) {
      await tick(400);
      call++;
    }
    const text = sectionText();
    expect(text).toContain('1/1 events detected');
    // Per subsystem: precision 3/10, recall 1 → F0.5 ≈ 0.35 (f(0.3, 1) =
    // 1.25·0.3/(0.25·0.3+1) = 0.3488…, renders "0.35"). All three subsystems
    // share the fault and the spam, so the headline mean is the same 0.35 —
    // defects (2)/(3) do not move it: every subsystem has trueEvents 1 here.
    expect(text).not.toContain('event quality 1.00');
    expect(text).toContain('event quality 0.35');
    expect(text).toContain('nominal alarm rate 100%');
  });

  it('evaluation tab shows event P/R/F1 and false alarm events per row', () => {
    svc.getModelCatalog.mockReturnValue(mlTrainedModelsMetadata.subsystems as unknown as ModelCatalog);
    mountModal();
    fireEvent.click(screen.getByRole('button', { name: /Evaluation Evidence/ }));
    const body = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(body).toContain('Event P / R / F1 (per-event)');
    expect(body).toContain('False Alarm Events');
    expect(body).toContain('Read event-wise, not point-wise');
    // ADCS event figures from the shipped metadata (P 7.5% / R 64.7% / F1 13.5%,
    // false events = 146 predicted − 11 true-positive predicted = 135).
    expect(body).toContain('7.5% / 64.7% / 13.5%');
    // #8 (tightened pin): the ADCS False Alarm Events cell is exactly 135 —
    // predictedEvents (146) − predictedEventsTruePositives (11). A bare
    // "False Alarm Events" header assertion would pass with any cell content.
    // Cells are pinned to the shipped metadata: threshold 0.5854… → "58.5%",
    // point 2.49/3.53/2.92 (%), event 7.5/64.7/13.5 (%), 11/17 labeled, then
    // the false-event count 135. The Scored Points cell is locale-formatted
    // ("115,463"), left unpinned here — its shape varies by runtime locale.
    const adcsRow = screen
      .getAllByRole('row')
      .find((r) => r.textContent?.startsWith('ADCS'));
    expect(adcsRow, 'ADCS operating-point row').toBeTruthy();
    const adcsCells = Array.from(adcsRow!.querySelectorAll('td')).map((c) =>
      (c.textContent ?? '').trim(),
    );
    expect(adcsCells.slice(0, 6)).toEqual([
      'ADCS',
      '58.5%',
      '2.5% / 3.5% / 2.9%',
      '7.5% / 64.7% / 13.5%',
      '11/17',
      '135',
    ]);
    expect(body).toContain('gameable');
  });

  // ─── Defect (2): a faulted-but-silent subsystem must drag the headline ────
  it('THERMAL 1.00 + ADCS silent-missed fault → headline 0.50, not 1.00', async () => {
    // The reviewer's exact case. Fault RW2_BEARING_DEGRADATION covers ADCS
    // and THERMAL. THERMAL alarms precisely inside the fault; ADCS never
    // alarms (its eventQualityF05 is null — no alarm ticks at all).
    // POWER_RAIL_FAILURE would cover POWER_EPS only, so the fault type is
    // kept on ADCS+THERMAL; POWER_EPS records no true event and stays out
    // of the mean entirely. Old headline averaged only non-null F0.5s →
    // THERMAL's 1.00 alone. Mean with ADCS contributing 0: (1+0)/2 = 0.50.
    let call = 0;
    faultLedger.getActiveFaults.mockImplementation(() =>
      call >= 2 && call < 5 ? [{ type: 'RW2_BEARING_DEGRADATION', intensity: 1 }] : [],
    );
    svc.evaluateTelemetryVectorsBatch.mockImplementation(batchAlarming(
      (sub, c) => sub === 'THERMAL' && c >= 2 && c < 5,
    ));
    mountModal();
    for (let i = 0; i < 10; i++) {
      await tick(400);
      call++;
    }
    const text = sectionText();
    // Headline element: the strong right after the F0.5 label.
    const headline = Array.from(document.querySelectorAll('strong'))
      .find((el) => /^\d\.\d\d$/.test(el.textContent ?? ''));
    expect(headline?.textContent).toBe('0.50');
    // ADCS card shows the miss; THERMAL shows its detection.
    expect(text).toContain('0/1 events detected');
    expect(text).toContain('1/1 events detected');
  });

  // ─── Defect (3): ground truth captured with the telemetry snapshot ───────
  it('a fault starting mid-inference does NOT pair its nominal ticks as faultActive', async () => {
    // The reviewer's scenario: the batch resolves AFTER the fault ledger
    // flips. The modal must record the fault state captured synchronously
    // with the telemetry snapshot (BEFORE awaiting inference), so the tick
    // is scored nominal — not as 3/3 alarming inside a fault it predates.
    let faultActive = false;
    faultLedger.getActiveFaults.mockImplementation(() =>
      faultActive ? [{ type: 'RW2_BEARING_DEGRADATION', intensity: 1 }] : [],
    );
    // Batch impl: flip the fault WHILE the inference is in flight, alarm
    // every subsystem, return nominal-shaped vectors after the flip.
    svc.evaluateTelemetryVectorsBatch.mockImplementation(async (requests: BatchRequest[]) => {
      recordTick(requests);
      const out = new Map<SubsystemName, MLInferenceResult>();
      for (const r of requests) {
        out.set(r.subsystem, result(r.subsystem, {
          inferenceMode: 'onnx-isolation-forest',
          anomalyScore: 0.9,
          isAnomaly: true,
        }));
      }
      // Fault starts mid-inference, before the await resolves.
      faultActive = true;
      return out;
    });
    mountModal();
    // Tick 1: snapshot (nominal) → batch (flips fault) → record. Post-fix
    // the sample is faultActive=false: no true event, alarm on nominal time.
    await tick(400);
    const text = sectionText();
    // Scored correctly: no true event yet, the nominal alarm tax shows
    // (#7: rendered in the trueEvents===0 branch), headline still absent.
    expect(text).toContain('No fault event yet');
    expect(text).toContain('false alarms');
    expect(text).toContain('No known fault event observed yet');
    // RED pre-fix: getActiveFaults() ran after the batch, so tick 1 paired
    // alarming=true with faultActive=true → "1/1 events detected … confirmed
    // at 1 attempt" and the headline showed a numeric quality instead.
    expect(text).not.toContain('events detected');
    // Tick 2: snapshot now legitimately sees the fault (captured before the
    // batch), alarm again → a real 1/1 detection. Tick 1's alarm was scored
    // on nominal time, so per-subsystem tickPrecision = 1/2 and the
    // distance-shaped recall = 1 (the alarm sits inside the event) →
    // F0.5 = f(0.5, 1) = 1.25·0.5/(0.25·0.5+1) ≈ 0.56 — the pre-fault alarm
    // is taxed, not erased.
    await tick(400);
    const text2 = sectionText();
    expect(text2).toContain('1/1 events detected');
    expect(text2).toContain('event quality 0.56');
  });
});

// ─── Deferred (4)(5)(6): clock compression, rolling-window disclosure, rescore skip ──
describe('defects (4)(5)(6): beat clock honesty, rolling-window disclosure, unchanged-input rescore skip', () => {
  const sectionText = (): string => {
    const el = document.querySelector('section[aria-label="Event-aware detection this session"]');
    if (!el) throw new Error('event-aware section not rendered');
    return (el.textContent ?? '').replace(/\s+/g, ' ');
  };

  const batchAlarming = (alarmed: (subsystem: string, call: number) => boolean) => {
    let call = 0;
    return async (requests: BatchRequest[]) => {
      recordTick(requests);
      const out = new Map<SubsystemName, MLInferenceResult>();
      for (const r of requests) {
        const on = alarmed(r.subsystem, call);
        out.set(r.subsystem, result(r.subsystem, {
          inferenceMode: 'onnx-isolation-forest',
          anomalyScore: on ? 0.9 : 0.1,
          isAnomaly: on,
        }));
      }
      call++;
      return out;
    };
  };

  it('discloses the beat clock: ticks are completed inference beats, skipped beats compress time', async () => {
    // (4) disclosure pin. The snapshot carries no inference-beat number
    // (missionTimeSeconds is sim-warp time; timestamp refreshes on every
    // parent render), so the tick identity is the completed-batch count and
    // a skipped/skipped-batch beat records no sample — compressing the
    // clock. The copy must say so, and must name the consequence for event
    // fusion (no quiet sample observed across the skip ⇒ one event).
    mountModal();
    await tick(400);
    const text = sectionText();
    expect(text).toContain('completed inference batches');
    expect(text).toContain('ticks watched');
    expect(text).toContain('skipped beat');
    expect(text).toContain('count as one event');
  });

  it('discloses the rolling cap once the history has truncated', async () => {
    // (5) disclosure pin. Production cap is WATCH_HISTORY_CAP = 9000 (pinned
    // at that exact value in eventAwareScoring.test.ts, which imports the
    // REAL module). This suite's module mock shrinks the cap through the
    // exported getter so truncation is reachable in a handful of beats; the
    // modal formats the imported constant into its copy, so with the seam
    // at 3 the disclosure reads "last 3 samples …" — proving the formatting
    // path that renders "last 9,000 samples" in production.
    scoringMock.cap = 3;
    svc.evaluateTelemetryVectorsBatch.mockImplementation(batchAlarming(() => false));
    mountModal();
    await tick(400);
    // Before any truncation the rolling-window disclosure must NOT appear
    // (the beat-clock disclosure always renders — pinned separately above).
    expect(sectionText()).not.toContain('samples of this watch session per subsystem');
    await tick(400);
    await tick(400);
    await tick(400);
    const text = sectionText();
    expect(text).toContain('last 3 samples of this watch session');
    expect(text).toContain('earlier samples');
    // Per-subsystem: the cap is real — samples held stay at the (seam) cap.
    expect(text).toContain('(3 ticks watched)');
  });

  it('does not rescore a subsystem whose inputs are unchanged since its last score', async () => {
    // (6) skip pin, measured by scoreAlarmHistory's own call count through
    // the call-through module mock above. Beat 1 scores all three present
    // subsystems (3 calls). Beat 2 is driven with RW-2 ABSENT in the latest
    // committed state, so ADCS records no sample: EPS and THERMAL rescore
    // (+2), ADCS must NOT rescore (+0) — its rendered score is reused. Beat 3
    // (RW-2 back, still no fault, still nominal) adds a sample to every
    // subsystem, so all three rescore (+3): the skip is per-subsystem and
    // keyed on that subsystem's own inputs, not a global freeze.
    const withoutRw2: SatelliteState = {
      ...BASE,
      reactionWheels: BASE.reactionWheels.filter((w) => w.id !== 2),
    };
    const { rerender } = mountModal();
    await tick(400);
    expect(scoringMock.scoreCalls).toBe(3);
    expect(sectionText()).toContain('(1 ticks watched)');
    rerender(
      <MLAnomalyMonitorModal state={withoutRw2} ringBufferRef={{ current: new TelemetryRingBuffer(600, 32) }} onClose={() => undefined} />,
    );
    await tick(400);
    expect(scoringMock.scoreCalls).toBe(5);
    // ADCS held at 1 sample; EPS/THERMAL advanced to 2.
    expect(sectionText()).toContain('(1 ticks watched)');
    expect(sectionText()).toContain('(2 ticks watched)');
    rerender(
      <MLAnomalyMonitorModal state={BASE} ringBufferRef={{ current: new TelemetryRingBuffer(600, 32) }} onClose={() => undefined} />,
    );
    await tick(400);
    expect(scoringMock.scoreCalls).toBe(8);
  });

  it('rescores when a recorded sample changes a subsystem (fault starts)', async () => {
    // (6) counterpart: the skip must not freeze a subsystem whose inputs
    // DID change. The fault ledger flips for beat 2; every subsystem
    // records a faultActive sample, so all three rescore and the ALARM
    // beating inside the fault is credited in the same beat it lands.
    let call = 0;
    faultLedger.getActiveFaults.mockImplementation(() =>
      call >= 1 ? [{ type: 'POWER_RAIL_FAILURE', intensity: 1 }] : [],
    );
    svc.evaluateTelemetryVectorsBatch.mockImplementation(batchAlarming(() => true));
    mountModal();
    await tick(400);
    call++;
    expect(scoringMock.scoreCalls).toBe(3);
    await tick(400);
    expect(scoringMock.scoreCalls).toBe(6);
    expect(sectionText()).toContain('1/1 events detected');
  });
});
