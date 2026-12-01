/**
 * W59: `src/sim/physics.worker.ts` had ZERO coverage — it is the file that
 * actually executes in production whenever the worker transport is available
 * (the default), and every existing suite drove `MainThreadTwinTransport`
 * instead. So the whole worker protocol was unexercised: the `start`/`stop`
 * ticker lifecycle, the RPC dispatch table, the snapshot shape, and the
 * `branch` / `flightTest` one-off request handlers.
 *
 * The repo already ships `tests/helpers/workerHarness.ts`, whose own header
 * names physics.worker.ts as the module it was built for — but no suite ever
 * called `loadWorker('sim/physics.worker')`, so the harness's promise went
 * unclaimed. This file is that caller.
 *
 * Two invariants are load-bearing beyond "does it run":
 *
 *  1. M1 (parity): a successful `call` must push a snapshot WITHOUT advancing
 *     physics. The pre-fix worker ran `t.update(dt)` after every mutation, so a
 *     command on the worker path moved `tickIndex`/`missionTimeSeconds` one step
 *     further than the same command on the main-thread path, and the two
 *     transports drifted by one timestep per commanded mutation.
 *  2. Errors must be REPORTED, not swallowed: an unknown method or a throwing
 *     command has to come back as `{ok:false, error}` on the caller's id.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadWorker, workerUrl, type LoadedWorker } from '../../tests/helpers/workerHarness';
import type { PhysicsWorkerResponse } from './physics.worker';
import { SPACECRAFT_MODELS } from './spacecraftModels';
import { flightTestScenario } from './packFlightTest';

type SnapshotMsg = Extract<PhysicsWorkerResponse, { type: 'snapshot' }>;
/**
 * The worker's RESULT wire shape as the harness actually observes it.
 *
 * `PhysicsWorkerResponse` declares the result as a union discriminated on `ok`
 * (`{ok:true, result}` | `{ok:false, error}`), so indexing `.result` on the
 * union is a type error even though every runtime message carries the right
 * field for its branch. These assertions read BOTH fields (they check `ok`
 * first, then the matching payload), so they model the wire shape rather than
 * the narrowed union — which is also what a non-TypeScript consumer sees.
 */
interface ResultMsg {
  type: 'result';
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

let worker: LoadedWorker;

/** Latest snapshot posted by the worker. */
const lastSnapshot = (): SnapshotMsg => worker.last<SnapshotMsg>();

beforeEach(async () => {
  // The twin's audio cues are the one side effect a headless worker must not
  // produce; `silent` is twin-scoped and the worker never sets it, so stub the
  // manager rather than the engine.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  worker = await loadWorker(workerUrl('sim/physics.worker'));
});

afterEach(() => {
  // Always halt the ticker: a live 100 ms interval would keep posting into a
  // harness that has been torn down, and vitest would hang on the open handle.
  worker.send({ type: 'stop' });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('W59: physics.worker — snapshot protocol', () => {
  it('a request message pushes a full snapshot with a checkpoint', () => {
    worker.send({ type: 'request' });
    const snap = lastSnapshot();
    expect(snap.type).toBe('snapshot');
    // The four fields the transport's snapshot stream consumes...
    expect(snap.state).toBeTruthy();
    expect(Array.isArray(snap.alarms)).toBe(true);
    expect(typeof snap.missionStartMs).toBe('number');
    expect(typeof snap.wallMs).toBe('number');
    // ...plus the S4 (W56+1) checkpoint the same message carries.
    expect(snap.checkpoint).toBeTruthy();
    expect(snap.checkpoint.state).toBeTruthy();
    expect(Array.isArray(snap.checkpoint.activeFaults)).toBe(true);
  });

  it('M1 parity: `request` does NOT advance physics', () => {
    worker.send({ type: 'request' });
    const first = lastSnapshot().state.missionTimeSeconds;
    worker.send({ type: 'request' });
    const second = lastSnapshot().state.missionTimeSeconds;
    // The live-restore path exists precisely so a restore does not cost a tick.
    expect(second).toBe(first);
  });

  it('the snapshot checkpoint shares the snapshot state (3D-I2) and the wire still detaches it', () => {
    worker.send({ type: 'request' });
    const snap = lastSnapshot();
    // 3D-I2 CONTRACT CHANGE: the worker-side message is pre-postMessage, so
    // this harness sees the raw references. Pre-fix, exportCheckpoint()
    // deep-cloned the state first, and postMessage then cloned BOTH copies —
    // three state copies per tick. Post-fix the checkpoint carries the SAME
    // live reference the snapshot does, so postMessage's single structured
    // clone serialises the graph once and the wire's reference preservation
    // delivers one safe copy shared by both fields.
    expect(snap.checkpoint.state).toBe(snap.state);
    expect(snap.checkpoint.state.missionTimeSeconds).toBe(snap.state.missionTimeSeconds);
    // The protection the old identity assertion existed for — "a mutation of
    // the reported state must not reach the checkpoint the transport seeds
    // from" — binds at the WIRE boundary: the delivered copy is detached from
    // the worker's live state, and `state`/`checkpoint.state` inside it are
    // ONE object (reference preservation — the single clone). So a consumer
    // mutation shows in both WIRE fields but can never reach the engine.
    const wire = structuredClone(snap);
    expect(wire.checkpoint.state).not.toBe(snap.state);
    expect(wire.checkpoint.state).toBe(wire.state); // one wire copy, shared
    wire.state.missionTimeSeconds = -999;
    expect(snap.state.missionTimeSeconds).toBe(0); // the worker's state is untouched
  });
});

describe('W59: physics.worker — RPC dispatch', () => {
  it('executeCommand resolves with the engine ACK and then pushes a snapshot', () => {
    worker.send({ type: 'call', id: 7, method: 'executeCommand', args: ['ADCS_ENTER_SAFE_HOLD', {}] });
    const result = worker.ofType<ResultMsg>('result')[0];
    expect(result.ok).toBe(true);
    expect((result.result as { success: boolean }).success).toBe(true);
    // M1: the fresh snapshot must follow the result, not be missing.
    expect(worker.ofType('snapshot')).toHaveLength(1);
    expect(lastSnapshot().state.attitude.mode).toBe('SafeHold');
  });

  it('M1 parity: a mutation does NOT advance mission time', () => {
    worker.send({ type: 'request' });
    const before = lastSnapshot().state.missionTimeSeconds;
    worker.send({ type: 'call', id: 1, method: 'acknowledgeAlarm', args: ['nope'] });
    expect(lastSnapshot().state.missionTimeSeconds).toBe(before);
  });

  it('an unknown method is REPORTED as ok:false, never swallowed', () => {
    worker.send({ type: 'call', id: 99, method: 'notARealMethod' as never, args: [] });
    const result = worker.ofType<ResultMsg>('result')[0];
    expect(result.id).toBe(99);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/unknown method/i);
    // A failed call must NOT also push a snapshot (nothing changed).
    expect(worker.ofType('snapshot')).toHaveLength(0);
  });

  it('exportCheckpoint (S4) round-trips the engine checkpoint', () => {
    worker.send({ type: 'call', id: 5, method: 'exportCheckpoint', args: [] });
    const result = worker.ofType<ResultMsg>('result').find((r) => r.id === 5)!;
    expect(result.ok).toBe(true);
    const cp = result.result as { state: { missionTimeSeconds: number }; activeFaults: unknown[] };
    expect(cp.state.missionTimeSeconds).toBe(0);
    expect(Array.isArray(cp.activeFaults)).toBe(true);
  });

  it('injectFault then clearAllFaults round-trips through the worker', () => {
    worker.send({ type: 'call', id: 1, method: 'injectFault', args: ['RW2_BEARING_DEGRADATION', 1.5, {}] });
    worker.send({ type: 'call', id: 2, method: 'exportCheckpoint', args: [] });
    let cp = worker.ofType<ResultMsg>('result').find((r) => r.id === 2)!.result as { activeFaults: Array<{ type: string }> };
    expect(cp.activeFaults.map((f) => f.type)).toContain('RW2_BEARING_DEGRADATION');

    worker.send({ type: 'call', id: 3, method: 'clearAllFaults', args: [] });
    worker.send({ type: 'call', id: 4, method: 'exportCheckpoint', args: [] });
    cp = worker.ofType<ResultMsg>('result').find((r) => r.id === 4)!.result as { activeFaults: Array<{ type: string }> };
    expect(cp.activeFaults).toHaveLength(0);
  });

  it('setSpacecraftModel switches the twin and reports a fresh nominal', () => {
    const model = SPACECRAFT_MODELS[3]!;
    worker.send({ type: 'call', id: 8, method: 'setSpacecraftModel', args: [model] });
    expect(lastSnapshot().state.spacecraftModel.id).toBe(model.id);
  });

  it('a command the engine rejects comes back as ok:true with success:false', () => {
    // The engine REJECT is a legitimate ACK-shaped answer, not a transport
    // failure — collapsing the two would hide every CMD REJ from the console.
    worker.send({ type: 'call', id: 11, method: 'executeCommand', args: ['NOT_A_COMMAND', {}] });
    const result = worker.ofType<ResultMsg>('result')[0];
    expect(result.ok).toBe(true);
    expect((result.result as { success: boolean }).success).toBe(false);
  });
});

describe('W59: physics.worker — ticker lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('start ticks, stop halts: the snapshot rate follows the ticker', () => {
    vi.useFakeTimers();
    worker.send({ type: 'start' });
    // A snapshot arrives only from the interval, so nothing is posted yet.
    expect(worker.ofType('snapshot')).toHaveLength(0);
    vi.advanceTimersByTime(350);
    const during = worker.ofType('snapshot').length;
    expect(during).toBeGreaterThan(0);

    worker.send({ type: 'stop' });
    const atStop = worker.ofType('snapshot').length;
    vi.advanceTimersByTime(1_000);
    // Stopped means stopped — a leaked interval would keep the worker posting
    // (and keep the harness handle alive).
    expect(worker.ofType('snapshot')).toHaveLength(atStop);
  });

  it('a ticked snapshot ADVANCES mission time by the clamped dt', () => {
    vi.useFakeTimers();
    worker.send({ type: 'start' });
    vi.advanceTimersByTime(1_000);
    const snap = lastSnapshot();
    expect(snap.state.missionTimeSeconds).toBeGreaterThan(0);
    // WEB-B8 clamp: dt is clamped to [0, 1] s per tick, so 10 ticks of a 1 s
    // fake-timer jump cannot exceed ~10 s of mission time.
    expect(snap.state.missionTimeSeconds).toBeLessThanOrEqual(10 * 1 + 1e-9);
  });

  it('a second start does not double the tick rate', () => {
    vi.useFakeTimers();
    worker.send({ type: 'start' });
    vi.advanceTimersByTime(500);
    const once = worker.ofType('snapshot').length;
    worker.send({ type: 'start' });
    vi.advanceTimersByTime(500);
    // If start re-armed a second interval this would be ~2x.
    expect(worker.ofType('snapshot').length).toBeCloseTo(once * 2, 0);
  });
});

describe('W59: physics.worker — one-off branch and flight-test requests', () => {
  // A minimal frame the branch simulator can fork from. Built from the engine
  // itself so the state shape is guaranteed current rather than hand-copied.
  function forkFrame() {
    worker.send({ type: 'request' });
    const snap = lastSnapshot();
    return { frameState: snap.state, missionStartMs: snap.missionStartMs };
  }

  it('branch runs the counterfactual and replies with a result', () => {
    const { frameState, missionStartMs } = forkFrame();
    worker.send({
      type: 'branch',
      id: 21,
      request: { frameState, missionStartMs, baselineEvents: [], branchEvents: [], horizonSeconds: 2 },
    });
    const result = worker.ofType<ResultMsg>('result').find((r) => r.id === 21)!;
    expect(result.ok).toBe(true);
    const branch = result.result as { baseline: unknown[]; branch: unknown[]; summary: { verdict: string } };
    expect(Array.isArray(branch.baseline)).toBe(true);
    expect(Array.isArray(branch.branch)).toBe(true);
    expect(branch.summary.verdict).toBeTruthy();
  });

  it('branch is DETERMINISTIC — the same request yields the same verdict', () => {
    const { frameState, missionStartMs } = forkFrame();
    const request = {
      frameState, missionStartMs, baselineEvents: [], branchEvents: [], horizonSeconds: 2,
    };
    worker.send({ type: 'branch', id: 31, request });
    const first = worker.ofType<ResultMsg>('result').find((r) => r.id === 31)!.result as { summary: unknown };
    worker.send({ type: 'branch', id: 32, request });
    const second = worker.ofType<ResultMsg>('result').find((r) => r.id === 32)!.result as { summary: unknown };
    expect(second).toEqual(first);
  });

  it('a throwing branch request is REPORTED as ok:false', () => {
    worker.send({
      type: 'branch',
      id: 41,
      // A frame with no spacecraftModel cannot be forked — the engine would
      // throw reading it. The worker must convert that into a failed result
      // rather than letting the exception escape the handler.
      request: { frameState: {}, missionStartMs: 0, baselineEvents: [], branchEvents: [], horizonSeconds: 1 } as never,
    });
    const result = worker.ofType<ResultMsg>('result').find((r) => r.id === 41)!;
    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe('string');
  });

  it('flightTest runs the harness and replies with a report', () => {
    worker.send({
      type: 'flightTest',
      id: 51,
      scenario: {
        faultType: 'RW2_BEARING_DEGRADATION',
        intensity: 1,
        onsetTimeS: 0,
        steps: [{ id: 's1', phase: 'detect', commandSnippet: 'ADCS_ENTER_SAFE_HOLD', timeLimitS: 300 }],
      },
      config: { missionStartMs: Date.UTC(2026, 0, 1), maxSimSeconds: 60 },
    });
    const result = worker.ofType<ResultMsg>('result').find((r) => r.id === 51)!;
    expect(result.ok).toBe(true);
    const report = result.result as { steps: unknown[]; verdict: string; completed: boolean };
    expect(Array.isArray(report.steps)).toBe(true);
    expect(report.verdict).toBeTruthy();
    expect(typeof report.completed).toBe('boolean');
  });

  it('A11 MINOR-9: the requested spacecraftModel actually crosses the boundary', () => {
    // VACUITY FIX (this audit). The original assertion was
    //   `expect(simulatedSeconds).toBeGreaterThan(0)`
    // with a comment claiming that "asserting the run completes at all pins that
    // the field survived the structured clone". It does not. `simulatedSeconds`
    // is model-INDEPENDENT: measured across all five bundled models AND the
    // no-model default, the whole report signature (verdict, step executedAt /
    // reachable, alarmTimings, simulatedSeconds) is byte-identical in all six
    // cases — across all four fault types and both a 30 s and a 200 s window.
    // So the test could not distinguish "the model crossed" from "the model was
    // dropped", i.e. it could not detect the exact regression it names.
    //
    // The fix is on the PRODUCTION side, not the test side: `FlightTestReport`
    // published no vehicle identity at all (DEFECT-2 in packFlightTest.ts added
    // `vehicleId`, read off the twin the run actually built). With that field the
    // assertion below is discriminating — it goes RED if the worker strips the
    // field again.
    const model = SPACECRAFT_MODELS[2]!;
    worker.send({
      type: 'flightTest',
      id: 61,
      scenario: {
        faultType: 'RW2_BEARING_DEGRADATION', intensity: 1, onsetTimeS: 0,
        steps: [{ id: 's1', phase: 'detect', commandSnippet: '', timeLimitS: 300 }],
      },
      config: { missionStartMs: Date.UTC(2026, 0, 1), maxSimSeconds: 30, spacecraftModel: model },
    });
    const result = worker.ofType<ResultMsg>('result').find((r) => r.id === 61)!;
    expect(result.ok).toBe(true);
    const report = result.result as { vehicleId: string | null; simulatedSeconds: number };
    // THE DISCRIMINATING ASSERTION: the report must name the vehicle that was
    // requested. Pre-fix (field stripped) the harness flew the default
    // pixxel-firefly-01 and this reads 'pixxel-firefly-01' → RED.
    expect(report.vehicleId).toBe(model.id);
    expect(report.vehicleId).not.toBe(SPACECRAFT_MODELS[0]!.id);
    // Kept as a liveness guard (the run really executed), not as the proof.
    expect(report.simulatedSeconds).toBeGreaterThan(0);
  });

  it('the flight test reports which vehicle it flew, so a dropped model is visible', () => {
    // The other half of DEFECT-2, at the unit level: with NO model supplied the
    // report must say so (null) rather than implying a named vehicle, and the
    // default that actually flew is named. This is the state a stripped
    // spacecraftModel field produces on the worker path, so pinning it here
    // keeps the two tests from disagreeing about what "dropped" looks like.
    const scenario = {
      faultType: 'RW2_BEARING_DEGRADATION', intensity: 1, onsetTimeS: 0,
      steps: [{ id: 's1', phase: 'detect' as const, commandSnippet: '', timeLimitS: 300 }],
    };
    const withModel = flightTestScenario(scenario, {
      missionStartMs: Date.UTC(2026, 0, 1), maxSimSeconds: 30,
      spacecraftModel: SPACECRAFT_MODELS[4]!,
    });
    expect(withModel.vehicleId).toBe(SPACECRAFT_MODELS[4]!.id);

    const withoutModel = flightTestScenario(scenario, {
      missionStartMs: Date.UTC(2026, 0, 1), maxSimSeconds: 30,
    });
    // It flew the DEFAULT vehicle — named, not hidden behind a null.
    expect(withoutModel.vehicleId).toBe(SPACECRAFT_MODELS[0]!.id);
    expect(withoutModel.vehicleId).not.toBe(withModel.vehicleId);
  });

  it('a throwing flight test is REPORTED as ok:false', () => {
    worker.send({
      type: 'flightTest',
      id: 71,
      scenario: null as never,
      config: { missionStartMs: 0 },
    });
    const result = worker.ofType<ResultMsg>('result').find((r) => r.id === 71)!;
    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe('string');
  });
});