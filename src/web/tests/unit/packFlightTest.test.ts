/**
 * ADV-06 — physics-grounded scenario pack validation.
 *
 * The compiler properties:
 *   1. Determinism: identical scenario + config → identical reports (the
 *      flag-ship "rounds reproducible" analog for packs).
 *   2. Reachability: a step whose command the twin rejects is flagged with
 *      the exact engine message; a well-formed scenario passes.
 *   3. Alarm bounds: the report carries first-alarm timings; an intensity
 *      low enough to never alarm fails honestly.
 *   4. Time-bounded: the sim cap aborts (never hangs the modal).
 *   5. Non-progress: a frozen simulation aborts.
 *   6. D-45: the WORKER timeout AND a worker-reported failure both fail
 *      honestly — neither may re-run the flight test synchronously on the main
 *      thread (see the last suite).
 */
import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';
import {
  flightTestScenario,
  flightTestScenarioAsync,
  FlightTestRuntimeError,
  FlightTestTimeoutError,
  FLIGHT_TEST_WORKER_TIMEOUT_MS,
  parseCommandSnippet,
  type FlightTestReport,
  type FlightTestScenario,
} from '../../src/sim/packFlightTest';

const EPOCH = Date.UTC(2026, 0, 1, 0, 0, 0);

/** The canonical ADCS pack: RW-2 fault, then the spare-wheel recovery. */
const GOOD_ADCS_PACK: FlightTestScenario = {
  faultType: 'RW2_BEARING_DEGRADATION',
  intensity: 1.0,
  onsetTimeS: 5,
  steps: [
    { id: 'detect-rw2', phase: 'detect', commandSnippet: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)', timeLimitS: 60 },
    { id: 'isolate-switch', phase: 'isolate', commandSnippet: 'ADCS_SWITCH_WHEEL_SPARE()', timeLimitS: 60 },
    { id: 'recover-verify', phase: 'verify', commandSnippet: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)', timeLimitS: 60 },
  ],
};

describe('ADV-06 flight-test compiler', () => {
  it('a correctly-authored ADCS pack passes with steps reachable and alarm timings', () => {
    const report = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH, maxSimSeconds: 180 });
    expect(report.pass).toBe(true);
    expect(report.failures).toHaveLength(0);
    expect(report.steps.every((s) => s.reachable)).toBe(true);
  });

  it('determinism: identical scenarios produce bit-identical reports', () => {
    const a = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH });
    const b = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH });
    expect(a.verdict).toBe(b.verdict);
    expect(a.alarmTimings).toEqual(b.alarmTimings);
    expect(a.steps.map((s) => s.executedAt)).toEqual(b.steps.map((s) => s.executedAt));
    expect(a.simulatedSeconds).toBe(b.simulatedSeconds);
  });

  it('an UNREACHABLE step fails the pack with the engine message as the exact criterion', () => {
    const report = flightTestScenario({
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1.0,
      onsetTimeS: 5,
      steps: [
        { id: 'bad-step', phase: 'isolate', commandSnippet: 'NOT_A_REAL_COMMAND()', timeLimitS: 60 },
      ],
    }, { missionStartMs: EPOCH, maxSimSeconds: 120 });
    expect(report.pass).toBe(false);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0].id).toBe('bad-step');
    expect(report.failures[0].message).toContain('CMD REJ');
    expect(report.verdict).toContain('unreachable');
  });

  it('an intensity so low no alarm ever fires fails honestly (mistuned pack)', () => {
    const report = flightTestScenario({
      faultType: 'PROPULSION_OVERPRESSURE',
      intensity: 0.01, // ramp 0.0012 bar/s — never crosses 21 bar in 180 s
      onsetTimeS: 5,
      steps: [{ id: 'purge', phase: 'recover', commandSnippet: 'PROPULSION_PURGE_VALVE()', timeLimitS: 30 }],
    }, { missionStartMs: EPOCH, maxSimSeconds: 180 });
    // The purge succeeds, the procedure completes — but NO alarm ever fired,
    // so the pack cannot train the fault it declares.
    expect(report.pass).toBe(false);
    expect(report.verdict).toContain('no alarms');
  });

  it('the sim cap aborts instead of hanging (time-bounded guarantee)', () => {
    const MAX_SIM_S = 60;
    const TICK_S = 0.1;
    const report = flightTestScenario({
      faultType: 'STAR_TRACKER_LOCK_LOSS',
      intensity: 1.0,
      onsetTimeS: 40000, // onset far beyond the cap — never injected
      steps: [{ id: 'reset-st', phase: 'recover', commandSnippet: 'ADCS_RESET_STAR_TRACKER()', timeLimitS: 60 }],
    }, { missionStartMs: EPOCH, maxSimSeconds: MAX_SIM_S, tickSeconds: TICK_S });
    expect(report.pass).toBe(false);
    expect(report.completed).toBe(false);
    expect(report.verdict).toContain('never injected');
    // "Aborted instead of hung" is a statement about the TICK budget, so that is
    // the unit this bounds: the loop stops at exactly ceil(maxSim/tick) = 600
    // ticks and can never report more simulated time than the cap. The previous
    // `Date.now() - t0 < 5000` assert could not catch a hang at all (it is only
    // evaluated once the call returns, and a true hang never returns) — it could
    // only flake under parallel CPU pressure, which is how this suite landed in
    // GRAND_FLEET Wave 39's timing-heavy trio. A wall-clock ceiling DOES belong
    // here, but only where the runner can enforce it mid-flight: the 30 s
    // per-test timeout below fails a hang instead of racing a slow pass.
    expect(report.simulatedSeconds).toBeLessThanOrEqual(MAX_SIM_S);
    expect(report.simulatedSeconds / TICK_S).toBeCloseTo(Math.ceil(MAX_SIM_S / TICK_S), 6);
    expect(report.verdict).toContain(`${MAX_SIM_S}s flight-test cap`);
  }, 30_000);

  it('alarm timings bound the declared trigger time (first alarm observed)', () => {
    const report = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH, maxSimSeconds: 120 });
    expect(report.alarmTimings.length).toBeGreaterThan(0);
    const first = report.alarmTimings[0];
    expect(first.firedAt).toBeGreaterThanOrEqual(GOOD_ADCS_PACK.onsetTimeS);
    expect(first.subsystem).toBe('adcs');
  });

  it('the async wrapper falls back to sync in jsdom (no Worker) with the same result', async () => {
    const sync = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH, maxSimSeconds: 90 });
    const asyncReport = await flightTestScenarioAsync(GOOD_ADCS_PACK, { missionStartMs: EPOCH, maxSimSeconds: 90 });
    expect(asyncReport.verdict).toBe(sync.verdict);
    expect(asyncReport.pass).toBe(sync.pass);
  });

  it('parseCommandSnippet handles bare names, params, and query-only detection', () => {
    expect(parseCommandSnippet('ADCS_SWITCH_WHEEL_SPARE()')).toEqual({ name: 'ADCS_SWITCH_WHEEL_SPARE', params: {}, isQueryOnly: false });
    expect(parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(cellId=2, force=yes)')).toEqual({
      name: 'EPS_ISOLATE_BATTERY_CELL',
      params: { cellId: 2, force: 'yes' },
      isQueryOnly: false,
    });
    expect(parseCommandSnippet('TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)').isQueryOnly).toBe(true);
  });

  // D-56: the harness used its own lenient parser, so a snippet the checklist
  // rejects (positional arg on an uplinking command) flew through as a silent
  // success. Converged on the one parser: the step is unreachable, with the
  // rejection as the message, and the pack fails honestly.
  it('a snippet the checklist would reject makes the step unreachable, not silently reachable', () => {
    const report = flightTestScenario({
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1.0,
      onsetTimeS: 5,
      steps: [
        { id: 'malformed-step', phase: 'isolate', commandSnippet: 'ADCS_SWITCH_WHEEL_SPARE(positional)', timeLimitS: 60 },
      ],
    }, { missionStartMs: EPOCH, maxSimSeconds: 120 });
    expect(report.pass).toBe(false);
    const step = report.steps.find((s) => s.id === 'malformed-step');
    expect(step?.reachable).toBe(false);
    expect(step?.message).toMatch(/CMD REJ — Malformed parameter/);
  });
});

/**
 * D-45 — the ADV-06 worker timeout must FAIL HONESTLY.
 *
 * `flightTestScenarioAsync` used to terminate the timed-out worker and then
 * re-run `flightTestScenario` inline inside the catch: the instructor waited
 * the full 90 s budget AND THEN froze the authoring modal with the very
 * simulation the worker exists to keep off the main thread. jsdom has no
 * Worker, so the suite above can only reach the "no worker at all" branch;
 * these tests stub one and drive the wrapper's own `window.setTimeout` guard
 * by hand. They pin:
 *   1. timeout → rejects with FlightTestTimeoutError, ZERO physics on this
 *      thread (no twin tick, no fault injection);
 *   2. the dead worker is terminated exactly once, and a late reply after the
 *      timeout cannot revive the run;
 *   3. the success path clears the guard, terminates once, and forwards the
 *      full config across the boundary (A11 MINOR-9 stays fixed on this path);
 *   4. the documented degradation contracts (no Worker / worker that never
 *      started) still run synchronously;
 *   5. D-45's deferred remainder: a worker-reported runtime failure (`ok:false`
 *      reply, or the `error` event AFTER the worker started replying) rejects
 *      with FlightTestRuntimeError and likewise never touches this thread —
 *      degrade is reserved for "the worker never got the pack".
 */

type FakeWorkerHandler = ((ev: { data?: unknown; message?: string }) => void) | null;

/** Minimal Web Worker stand-in: records requests, counts terminate() calls. */
class FakeFlightWorker {
  static instances: FakeFlightWorker[] = [];
  static throwOnConstruct = false;

  onmessage: FakeWorkerHandler = null;
  onerror: FakeWorkerHandler = null;
  posted: Array<Record<string, unknown>> = [];
  terminateCalls = 0;

  constructor() {
    if (FakeFlightWorker.throwOnConstruct) throw new Error('cold-start spawn failure');
    FakeFlightWorker.instances.push(this);
  }

  postMessage(msg: Record<string, unknown>): void {
    this.posted.push(msg);
  }

  terminate(): void {
    this.terminateCalls += 1;
  }

  /** Deliver the final reply exactly as physics.worker.ts posts it. */
  reply(report: unknown): void {
    this.onmessage?.({ data: { type: 'result', id: 1, ok: true, result: report } });
  }

  /** The worker's own failure path: the twin threw, so it posts `ok:false`. */
  failReply(error: string): void {
    this.onmessage?.({ data: { type: 'result', id: 1, ok: false, error } });
  }

  /** Liveness signal: the module loaded and its handler ran (a message that is
   *  NOT this run's reply), so a later `error` event is a mid-run death. The
   *  one-off protocol never actually sends this — it exists to isolate the
   *  "had the work" half of the wrapper's classification. */
  announce(): void {
    this.onmessage?.({ data: { type: 'ready' } });
  }

  /** A worker module that failed to compile/load (the `error` event). */
  failToStart(message: string): void {
    this.onerror?.({ message });
  }

  /** The SAME `error` event after `announce()`: the wrapper's liveness flag is
   *  what tells a mid-run death from a startup failure, not the event. */
  dieMidRun(message: string): void {
    this.onerror?.({ message });
  }

  static last(): FakeFlightWorker {
    const w = FakeFlightWorker.instances[FakeFlightWorker.instances.length - 1];
    if (!w) throw new Error('expected the wrapper to have spawned a worker');
    return w;
  }
}

/** Every inline flight test drives a headless twin — if the wrapper degrades
 *  after a timeout, these spies light up. (A namespace spy on
 *  `flightTestScenario` cannot intercept a same-module call: ESM binds the
 *  local function, so the engine itself is observed instead.) */
function spyTwinEngine() {
  return {
    update: vi.spyOn(SatelliteDigitalTwin.prototype, 'update'),
    injectFault: vi.spyOn(SatelliteDigitalTwin.prototype, 'injectFault'),
  };
}

describe('ADV-06 D-45: flight-test worker timeout fails instead of freezing the modal', () => {
  const CONFIG = { missionStartMs: EPOCH, maxSimSeconds: 12 } as const;
  let guard: (() => void) | null = null;
  let clearedHandles: unknown[] = [];

  beforeEach(() => {
    guard = null;
    clearedHandles = [];
    FakeFlightWorker.instances = [];
    FakeFlightWorker.throwOnConstruct = false;
    vi.stubGlobal('Worker', FakeFlightWorker as unknown as typeof Worker);
    // Capture the guard the wrapper arms (and its cancellation) — no 90 s
    // wait and no fake-timer coupling to `window`.
    vi.spyOn(window, 'setTimeout').mockImplementation(((cb: () => void) => {
      guard = cb;
      return 11;
    }) as unknown as typeof window.setTimeout);
    vi.spyOn(window, 'clearTimeout').mockImplementation(((handle?: unknown) => {
      clearedHandles.push(handle);
    }) as unknown as typeof window.clearTimeout);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const fireTimeout = (): void => {
    if (!guard) throw new Error('expected the wrapper to have armed a timeout guard');
    guard();
  };

  it('rejects with the timeout error and runs no physics on this thread', async () => {
    const engine = spyTwinEngine();

    const pending = flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    fireTimeout();

    const err = await pending.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(FlightTestTimeoutError);
    expect((err as Error).message).toMatch(/timed out after 90 s/i);
    expect((err as Error).message).toMatch(/not re-run on the main thread/i);
    expect(engine.update).not.toHaveBeenCalled();
    expect(engine.injectFault).not.toHaveBeenCalled();
  });

  it('terminates the dead worker exactly once, and a late reply cannot revive the run', async () => {
    const engine = spyTwinEngine();

    const pending = flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    const worker = FakeFlightWorker.last();
    expect(worker.posted[0]).toMatchObject({
      type: 'flightTest',
      id: 1,
      scenario: { faultType: 'RW2_BEARING_DEGRADATION' },
      // A11 MINOR-9: the whole config (incl. the model-under-test slot) crosses.
      config: { missionStartMs: EPOCH, maxSimSeconds: 12 },
    });

    fireTimeout();
    await expect(pending).rejects.toThrow(FlightTestTimeoutError);
    expect(worker.terminateCalls).toBe(1);

    worker.reply({ pass: true, verdict: 'late' } satisfies Partial<FlightTestReport>);
    expect(worker.terminateCalls).toBe(1);
    expect(engine.update).not.toHaveBeenCalled();
  });

  it('the guard budget is the exported constant (no magic number drift)', async () => {
    const pending = flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    expect(window.setTimeout).toHaveBeenCalledWith(expect.any(Function), FLIGHT_TEST_WORKER_TIMEOUT_MS);
    fireTimeout();
    await expect(pending).rejects.toThrow(FlightTestTimeoutError);
  });

  it('a successful worker reply resolves with its report, clears the guard and terminates once', async () => {
    const engine = spyTwinEngine();
    const report = { pass: true, verdict: 'FLIGHT-TESTED (from worker)' } as unknown as FlightTestReport;

    const pending = flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    const worker = FakeFlightWorker.last();
    worker.reply(report);

    await expect(pending).resolves.toBe(report);
    expect(clearedHandles).toEqual([11]);
    expect(worker.terminateCalls).toBe(1);
    expect(engine.update).not.toHaveBeenCalled();
  });

  it('a worker reply with ok:false rejects with FlightTestRuntimeError and never re-runs inline', async () => {
    const engine = spyTwinEngine();

    const pending = flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    const worker = FakeFlightWorker.last();
    // The twin threw INSIDE the worker (physics.worker.ts posts ok:false + the
    // engine message): the pre-D-45 remainder re-ran the whole flight test on
    // this thread from here.
    worker.failReply('TypeError: cannot read ramp of undefined');

    const err = await pending.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(FlightTestRuntimeError);
    expect((err as Error).message).toContain('cannot read ramp of undefined');
    expect((err as Error).message).toMatch(/not re-run on the main thread/i);
    expect(engine.update).not.toHaveBeenCalled();
    expect(worker.terminateCalls).toBe(1);
    expect(clearedHandles).toEqual([11]);
  });

  it('onerror AFTER the worker started rejects with FlightTestRuntimeError, not a sync rerun', async () => {
    const engine = spyTwinEngine();

    const pending = flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    const worker = FakeFlightWorker.last();
    worker.announce(); // the worker is live: the pack is in play off-thread
    worker.dieMidRun('ScriptError: worker self.globalThis reset');

    const err = await pending.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(FlightTestRuntimeError);
    expect(engine.update).not.toHaveBeenCalled();
    expect(worker.terminateCalls).toBe(1);
    // Mirror case (the pre-start half of the same event): identical `error`
    // event with NO prior message still degrades — pinned by the existing
    // "contract kept: a worker that never started (cold spawn / module load
    // error) degrades to sync" case below.
  });

  it('a late reply or second error after a mid-run failure cannot revive or re-terminate the run', async () => {
    const engine = spyTwinEngine();

    const pending = flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    const worker = FakeFlightWorker.last();
    worker.announce();
    worker.dieMidRun('boom');
    await expect(pending).rejects.toThrow(FlightTestRuntimeError);
    expect(worker.terminateCalls).toBe(1);

    // Death certificate already issued: the run stays rejected and the worker
    // stays dead — no second terminate(), no late resolve, no inline rerun.
    worker.reply({ pass: true, verdict: 'late' } satisfies Partial<FlightTestReport>);
    worker.dieMidRun('boom again');
    expect(worker.terminateCalls).toBe(1);
    expect(clearedHandles).toEqual([11]);
    expect(engine.update).not.toHaveBeenCalled();
  });

  it('contract kept: no Worker in the environment still flight-tests synchronously', async () => {
    vi.unstubAllGlobals(); // jsdom has no Worker — the documented fallback path
    const engine = spyTwinEngine();
    const report = await flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    expect(report.simulatedSeconds).toBeGreaterThan(0);
    expect(engine.update).toHaveBeenCalled();
  });

  it('contract kept: a worker that never started (cold spawn / module load error) degrades to sync', async () => {
    FakeFlightWorker.throwOnConstruct = true;
    const spawnFailed = await flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    expect(spawnFailed.simulatedSeconds).toBeGreaterThan(0);

    FakeFlightWorker.throwOnConstruct = false;
    const engine = spyTwinEngine();
    const pending = flightTestScenarioAsync(GOOD_ADCS_PACK, CONFIG);
    FakeFlightWorker.last().failToStart('physics.worker.ts: module not found');
    const loadFailed = await pending;
    expect(loadFailed.simulatedSeconds).toBeGreaterThan(0);
    expect(engine.update).toHaveBeenCalled();
    expect(FakeFlightWorker.last().terminateCalls).toBe(1);
  });
});