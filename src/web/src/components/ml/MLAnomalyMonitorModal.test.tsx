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
  thermalNodes: [node('RW_BOX', 25), node('BAT', 22), node('OBC', 24), node('OBC', 24), node('OBC', 24)],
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
describe('ENH-08 slider moves the z-score fallback decision line, not the model verdict', () => {
  const scoreCell = () => screen.getByText('50.0%');

  it('paints the score rose once it crosses the operator line and emerald below it', async () => {
    svc.evaluateTelemetryVectorsBatch.mockImplementation(batchReturning('z-score'));
    mountModal();
    await tick(400);
    // Default line 0.55 > score 0.50 -> below threshold.
    expect(scoreCell().className).toContain('text-emerald-700');
    fireEvent.change(screen.getByLabelText('Anomaly detection threshold (z-score fallback mode)'), {
      target: { value: '0.45' },
    });
    // The component must push the new line into the service, not merely re-paint itself.
    expect(svc.setFallbackThreshold).toHaveBeenCalledWith(0.45);
    await tick(400);
    expect(scoreCell().className).toContain('text-rose-600');
    // ...while the model verdict badge stays NOMINAL: colour follows the operator line,
    // the badge follows isAnomaly. RED if either is hardwired to the other.
    expect(screen.getAllByText('NOMINAL').length).toBe(3);
  });
});
