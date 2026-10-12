/**
 * ADV-06: physics-grounded scenario pack validation ("flight-tested packs").
 *
 * Before an instructor publishes a pack, the compiler SIMULATES it: a
 * headless digital twin (the same class the main-thread transport fallback
 * runs — no DOM, no worker) is pinned to a fixed epoch, the pack's declared
 * fault is injected at its declared onset and intensity, and the procedure's
 * command snippets are replayed as a trainee following the checklist would.
 *
 * The report answers three questions the YAML validator cannot:
 *   1. REACHABILITY — does each step's command execute successfully on the
 *      twin (no CMD REJ) — and does the FAULT's telemetry actually reach the
 *      alarm thresholds at the declared intensity (an intensity-0.1 pack
 *      that never alarms at compile time is a mistuned pack)?
 *   2. COMPLETABILITY — can the full procedure run within the steps'
 *      declared time limits? Each step spends its own time_limit_s from the
 *      point it became actionable — the first from the moment the fault
 *      MANIFESTS (first warn/crit alarm), each later one from the previous
 *      step execution — so the total allowance is the SUM of the step
 *      limits, and the onset-to-manifest ramp is charged to nobody.
 *   3. ALARM BOUNDS — when do warn/crit alarms fire relative to onset, so
 *      the pack's declared trigger_time_s can be sanity-checked
 *      (a pack declaring "first alarm at 120 s" while the ramp alarms at
 *      42 s gets flagged).
 *
 * Deterministic: fixed missionStartMs, fixed 0.1 s step, no RNG in the
 * harness itself (the twin's Mulberry32 seeded noise is deterministic per
 * mission-time). Time-bounded: MAX_FLIGHT_TEST_SECONDS caps the simulation;
 * a non-progressing simulation (no state change across a window) aborts.
 *
 * The "flight-tested" stamp is honest: it means "this exact pack compiled,
 * and a headless twin ran the procedure at the declared intensity without a
 * CMD REJ" — not that a human operator can execute it in time.
 */
import { SatelliteDigitalTwin } from './physicsEngine';
import type { SpacecraftModel, InjectParams } from '../types/satellite';

export interface FlightTestConfig {
  /** Twin epoch (ms) — pin for determinism. */
  missionStartMs: number;
  /** Fixed tick in seconds (0.1 matches the live transport). */
  tickSeconds?: number;
  /** Hard simulation cap in mission seconds. */
  maxSimSeconds?: number;
  /** Model under test (defaults to the first bundled model). */
  spacecraftModel?: SpacecraftModel;
}

export interface FlightTestStep {
  id: string;
  phase: 'detect' | 'isolate' | 'recover' | 'verify';
  snippet: string;
  timeLimitS: number;
  /** When the replay executed this step (mission time). */
  executedAt?: number;
  /** true = command uplinked (CMD ACK), false = CMD REJ (unreachable step). */
  reachable: boolean;
  /** The engine's ACK/REJ message. */
  message?: string;
  /**
   * Executed steps only — how long after the operator was given the step:
   * the first step from the fault-manifest instant, later steps from the
   * previous step execution. This is the allowance the tempo check spends
   * against each step own timeLimitS.
   */
  deltaS?: number;
}

export interface AlarmTiming {
  id: string;
  /** Mission-time when the alarm first appeared. */
  firedAt: number;
  severity: string;
  subsystem: string;
}

export interface FlightTestReport {
  /** true = every step reached AND completed within bounds. */
  pass: boolean;
  verdict: string;
  faultType: string;
  intensity: number;
  injectParams?: InjectParams;
  onsetTimeS: number;
  /**
   * DEFECT-2: the id of the vehicle this report was actually flown on.
   *
   * WHY THIS EXISTS: `config.spacecraftModel` is threaded from the authoring
   * modal → the worker RPC → this harness (A11 MINOR-9 fixed a worker that
   * silently STRIPPED it), but NOTHING in the returned report recorded which
   * vehicle the run used. Every other field is a model-INDEPENDENT quantity —
   * measured across all five bundled models and the no-model default, the full
   * report signature (verdict, step execution times, reachability, alarm
   * timings, simulatedSeconds) is BYTE-IDENTICAL in all six cases. So a test
   * could not distinguish "the model crossed the boundary" from "the model was
   * dropped", which is exactly the regression A11 MINOR-9 names.
   *
   * Echoing the id makes the field observable and the contract testable. It is
   * `string | null` rather than a defaulted literal: null means "no model was
   * supplied, so the harness flew the default vehicle", which is itself the
   * state the regression would produce, and a caller must be able to see it.
   */
  vehicleId: string | null;
  steps: FlightTestStep[];
  /** Warn/crit alarm timings observed during the run. */
  alarmTimings: AlarmTiming[];
  /** Steps that failed reachability (the "exact failing criterion"). */
  failures: FlightTestStep[];
  /** Total simulated seconds. */
  simulatedSeconds: number;
  /** false when the harness aborted on the time cap or non-progress. */
  completed: boolean;
}

// D-56: the flight test used to carry its own lenient copy of this parser (a
// `kv.length === 2` filter, no `error` field), so the packs were "flight-tested"
// against a parser the product does not use — a snippet the checklist rejects
// passed the harness silently, which is how D-55 stayed invisible to unit tests.
// There is now exactly one parser, and a rejected step is recorded as
// unreachable instead of silently succeeding.
import { parseCommandSnippet } from '../components/mcc/commandConsoleLogic';
export { parseCommandSnippet };

const DEFAULT_TICK_S = 0.1;
const DEFAULT_MAX_SIM_S = 600;
/**
 * W59: a tick is a CONTRACT value in seconds, not a free knob. `tickSeconds`
 * arrives from a pack's compiled config and crosses the worker boundary
 * (physics.worker.ts forwards `config` verbatim), so a pack carrying 0 — or a
 * negative value — used to divide the budget into a non-terminating loop:
 *
 *   const totalBudget = Math.ceil(maxSim / tick)   // 600 / 0 -> Infinity
 *   while (tickCount < totalBudget && !aborted)    // never ends
 *
 * `tickCount` stayed 0 because `t = tickCount * tick` was 0, so the onset
 * check `t >= onsetTimeS` never fired, `injected` stayed false, and the
 * progress watchdog — which is gated on `&& injected` — could never abort
 * either. The call hung forever, pinned a physics worker, and on the main-thread
 * fallback path froze the tab. Reproduced: a one-step scenario with
 * `tickSeconds: 0` and `onsetTimeS: 5` never returned.
 *
 * Clamping at the boundary (rather than deep in the loop) keeps the report's
 * `simulatedSeconds`, the tempo math and the alarm timings all consistent with
 * the tick actually used, and keeps every caller — worker and sync path alike —
 * out of a non-terminating loop.
 */
const MIN_TICK_S = 1e-3;
const MAX_TICK_S = 10;
const PROGRESS_WINDOW_TICKS = 500; // 50 s without ANY state change aborts
const POST_PROCEDURE_OBSERVE_TICKS = 300; // 30 s post-procedure observation window

export interface FlightTestScenario {
  faultType: string;
  intensity: number;
  injectParams?: InjectParams;
  onsetTimeS: number;
  steps: Array<{
    id: string;
    phase: 'detect' | 'isolate' | 'recover' | 'verify';
    commandSnippet?: string;
    timeLimitS?: number;
  }>;
}

/**
 * Run the flight test. Pure apart from the twin's deterministic noise;
 * safe to call on the main thread (headless, no feeds — enableLiveFeeds
 * false) or inside the worker.
 */
export function flightTestScenario(scenario: FlightTestScenario, config: FlightTestConfig): FlightTestReport {
  // W59: clamp the tick and the cap BEFORE the budget division — see MIN_TICK_S
  // for the non-terminating loop a zero/negative tick produced. The effective
  // tick is reported back through `simulatedSeconds` so the verdict can never
  // disagree with the step times it measured.
  const requestedTick = config.tickSeconds ?? DEFAULT_TICK_S;
  const tick = clampFinite(requestedTick, MIN_TICK_S, MAX_TICK_S, DEFAULT_TICK_S);
  const maxSim = clampFinite(config.maxSimSeconds ?? DEFAULT_MAX_SIM_S, MIN_TICK_S, Number.MAX_SAFE_INTEGER, DEFAULT_MAX_SIM_S);
  if (tick !== requestedTick) {
    // W59/ISS-22: never reject a pack silently. The report below still
    // reaches the authoring modal; this line names the criterion that was
    // corrected and why, at the moment it happened.
    console.warn(
      `[OrbitDeck] flight test: tickSeconds ${String(config.tickSeconds)} is out of range — ` +
      `clamped to ${tick}s (a non-positive tick makes the tick budget non-terminating).`
    );
  }
  const twin = new SatelliteDigitalTwin(
    config.spacecraftModel,
    { missionStartMs: config.missionStartMs, enableLiveFeeds: false }
  );
  twin.silent = true;

  const alarmTimings: AlarmTiming[] = [];
  const seenAlarmIds = new Set<string>();
  const steps: FlightTestStep[] = scenario.steps.map((s) => ({
    id: s.id,
    phase: s.phase,
    snippet: s.commandSnippet ?? '',
    timeLimitS: s.timeLimitS ?? 300,
    reachable: false,
  }));

  let injected = false;
  let tickCount = 0;
  const totalBudget = Math.ceil(maxSim / tick);
  let lastProgressTick = 0;
  let lastStateFingerprint = fingerprint(twin.getState());
  let aborted = false;
  let abortReason = '';
  // Track the earliest step-completion tick so the run can end early and the
  // report can compute tempo bounds from real execution times.
  let allStepsExecutedAt: number | null = null;

  while (tickCount < totalBudget && !aborted) {
    const t = tickCount * tick;
    if (!injected && t >= scenario.onsetTimeS) {
      twin.injectFault(scenario.faultType, scenario.intensity, scenario.injectParams ?? {});
      injected = true;
    }
    // Sequential replay: find the first unexecuted step whose turn it is.
    // A11 MINOR-9 — BEHAVIORAL SEMANTICS CHANGE: a step's turn begins only after the
    // fault has MANIFESTED, i.e. the first warn/crit alarm has been observed (and the
    // previous step executed). Pre-fix, steps fired within a tick of onset, so a
    // slow-ramp pack (e.g. SCN-EPS-02: the cell crosses its 35 °C alarm threshold
    // ~16.5 s after onset) had its fault cleared by the checklist's own isolate step
    // before its telemetry ever crossed a threshold — the pack could never observe its
    // alarm and always failed. A trainee acknowledges the alarm first, then works the
    // procedure; the replay now models that ordering.
    const faultManifested = alarmTimings.length > 0;
    const current = steps.find((st, i) => st.executedAt === undefined && (i === 0 || steps[i - 1].executedAt !== undefined));
    if (current && injected && faultManifested) {
      if (current.snippet) {
        const parsed = parseCommandSnippet(current.snippet);
        // D-56: a snippet the checklist would reject is a step the pack's own
        // harness must report as unreachable — never a silent success.
        if (parsed.error) {
          current.reachable = false;
          current.message = `CMD REJ — ${parsed.error}`;
        } else {
          const res = parsed.isQueryOnly
            ? { success: true, message: 'Read-only diagnostic captured (no uplink)' }
            : twin.executeCommand(parsed.name, parsed.params);
          current.reachable = res.success;
          current.message = res.message;
        }
      } else {
        // No command snippet = a telemetry-observation step. Its "reachable"
        // property is observability: the fault exists (injected) and the
        // engine has alarms/telemetry to observe (implied by injection).
        current.reachable = true;
        current.message = 'Telemetry observation step (no uplink) — observable once the fault exists';
      }
      current.executedAt = t;
      // First step measures from the fault-manifest instant (the A11 rule
      // above), never from the onset the operator could not act through.
      current.deltaS = current.executedAt - (steps[steps.indexOf(current) - 1]?.executedAt ?? alarmTimings[0].firedAt);
    }

    const state = twin.update(tick);
    tickCount++;

    // Alarm observation.
    for (const alarm of twin.getAlarms()) {
      if (!seenAlarmIds.has(alarm.id)) {
        seenAlarmIds.add(alarm.id);
        alarmTimings.push({
          id: alarm.id,
          firedAt: state.missionTimeSeconds,
          severity: alarm.severity,
          subsystem: alarm.subsystem,
        });
      }
    }

    // Progress watchdog: the fault's ramp guarantees SOME state change per
    // second; a fully frozen twin means a broken pack (e.g. clearing itself).
    const fp = fingerprint(state);
    if (fp !== lastStateFingerprint) {
      lastStateFingerprint = fp;
      lastProgressTick = tickCount;
    } else if (tickCount - lastProgressTick > PROGRESS_WINDOW_TICKS && injected) {
      aborted = true;
      abortReason = `simulation froze for ${PROGRESS_WINDOW_TICKS * tick}s of mission time after fault onset — the pack cannot progress`;
    }
    // All steps executed — keep simulating a POST-PROCEDURE OBSERVATION
    // WINDOW (default 30 s) so the fault ramp has time to cross its
    // thresholds; alarm validation needs the ramp, not the procedure.
    if (allStepsExecutedAt === null && steps.every((st) => st.executedAt !== undefined)) {
      allStepsExecutedAt = tickCount;
    }
    if (allStepsExecutedAt !== null && tickCount - allStepsExecutedAt >= POST_PROCEDURE_OBSERVE_TICKS) break;
  }

  if (tickCount >= totalBudget) {
    aborted = true;
    abortReason = `simulation hit the ${maxSim}s flight-test cap before all steps completed`;
  }

  const failures = steps.filter((s) => !s.reachable);
  const allStepsDone = steps.every((s) => s.executedAt !== undefined);
  // K1-19: the operator clock starts when the fault MANIFESTS (the first
  // warn/crit alarm), not when it is injected — a step only becomes actionable
  // then, so measuring from the ONSET charged the onset-to-manifest ramp to
  // the first step and left later steps no budget at all. `deltaS` is exactly
  // the allowance each step was given: the first from the manifest instant,
  // later steps from the previous step execution. The tempo check therefore
  // spends each step own timeLimitS against that allowance — cumulatively the
  // SUM of the step limits, which is the contract the header states.
  const overBudget = steps.find((s) => (s.deltaS ?? Infinity) > s.timeLimitS + 1e-6);
  const withinTime = overBudget === undefined;
  const pass = !aborted && failures.length === 0 && allStepsDone && withinTime && alarmTimings.length > 0 && injected;

  const parts: string[] = [];
  if (failures.length) {
    for (const f of failures) {
      parts.push(`step ${f.id} unreachable: ${f.message ?? 'not executed'}`);
    }
  }
  if (!allStepsDone && !failures.length) parts.push('procedure did not complete within the flight-test window');
  if (!withinTime && overBudget) {
    // The same step and the same quantity the pass criterion used, so the
    // reported number can never disagree with the verdict.
    const over = overBudget.deltaS;
    parts.push(
      over === undefined
        ? `step ${overBudget.id} never executed within the flight-test window`
        : `step ${overBudget.id} ran ${over.toFixed(0)}s vs its ${overBudget.timeLimitS}s limit`
    );
  }
  if (!injected) parts.push(`fault never injected (onset ${scenario.onsetTimeS}s beyond the window)`);
  if (alarmTimings.length === 0) parts.push('no alarms fired at the declared intensity — the fault never crossed a threshold');
  if (aborted) parts.push(abortReason);
  const verdict = pass
    ? `FLIGHT-TESTED: ${steps.length} steps reachable and tempo-plausible; first warn/crit alarm at T+${alarmTimings.length ? alarmTimings[0].firedAt.toFixed(0) + 's' : '—'}`
    : `REJECTED: ${parts.join('; ')}`;

  // DEFECT-2: read the identity off the twin the run ACTUALLY built, not off
  // `config.spacecraftModel` — echoing the config would report the field even
  // if the constructor had silently ignored it, which is the regression this
  // makes observable. Captured BEFORE destroy() so the read cannot depend on
  // post-teardown state.
  const vehicleId: string | null = twin.getStateRef().spacecraftModel.id ?? null;

  twin.destroy();
  return {
    pass,
    verdict,
    faultType: scenario.faultType,
    intensity: scenario.intensity,
    onsetTimeS: scenario.onsetTimeS,
    // `null` means "no model was supplied, so the default vehicle was flown" —
    // itself the state a dropped field would produce, and visible for that reason.
    vehicleId,
    steps,
    alarmTimings,
    failures,
    simulatedSeconds: tickCount * tick,
    completed: !aborted,
  };
}

/** W59: clamp a config scalar into a finite range, falling back when the value
 *  is not a usable number at all (NaN/Infinity from a hand-edited pack). */
function clampFinite(value: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(hi, Math.max(lo, value));
}

/** Cheap telemetry fingerprint for the progress watchdog. */
function fingerprint(state: ReturnType<SatelliteDigitalTwin['getState']>): string {
  const rw = state.reactionWheels.map((w) => `${w.currentDrawAmps.toFixed(6)},${w.speedRpm.toFixed(3)},${w.status}`);
  const cells = state.battery.cells.map((c) => `${c.temperatureC.toFixed(4)},${c.status}`);
  return [
    state.missionTimeSeconds.toFixed(6),
    state.globalHealth.toFixed(4),
    state.battery.stateOfChargePct.toFixed(5),
    state.propulsion.tankPressureBar.toFixed(5),
    state.attitude.ratesDegS.map((r) => r.toFixed(6)).join(','),
    rw.join('|'),
    cells.join('|'),
    state.activeAlarmsCount,
  ].join('#');
}

/**
 * ADV-06: async flight test via a one-off worker (same pattern as the
 * ADV-01 counterfactual runs — the multi-hundred-tick simulation must never
 * block the main thread; the unit-test environment falls back to sync).
 */

/** Wall-clock budget for one off-thread flight test before it is declared lost. */
export const FLIGHT_TEST_WORKER_TIMEOUT_MS = 90_000;

/**
 * D-45: the worker WAS spawned but never returned a report inside the budget.
 * Named so the caller can tell it apart from a plain failure — and so the run
 * is NOT retried on the main thread, which used to reproduce the freeze the
 * worker exists to prevent (plus the wasted wait for the whole budget).
 * A timeout carries no partial report: physics.worker.ts posts a single final
 * `result`, never progress, so ScenarioAuthoringModal renders this message on
 * its existing flight-test failure surface.
 */
export class FlightTestTimeoutError extends Error {
  constructor(timeoutMs: number = FLIGHT_TEST_WORKER_TIMEOUT_MS) {
    super(
      `Flight test timed out after ${Math.round(timeoutMs / 1000)} s and was aborted ` +
      '(not re-run on the main thread; no partial report exists). ' +
      'Shorten the procedure or lower its step time limits.'
    );
    this.name = 'FlightTestTimeoutError';
  }
}

/**
 * D-45 (deferred remainder): the worker TOOK the pack and the flight test
 * failed — its reply carried `ok:false` (the headless twin threw inside
 * `flightTestScenario` off-thread) or the worker died after it had already
 * started replying (a mid-run `error` event). Named for the same reason as the
 * timeout class: the physics already failed once off-thread, so handing the
 * same multi-hundred-tick job to the main thread either rethrows on the UI or
 * burns the whole budget there — the freeze this guard exists to stop. The
 * worker's message is carried through verbatim (it names the failing
 * criterion); ScenarioAuthoringModal renders the rejection on its existing
 * flight-test failure surface.
 */
export class FlightTestRuntimeError extends Error {
  constructor(detail: string) {
    super(
      `Flight test failed in the physics worker: ${detail} ` +
      '(NOT re-run on the main thread — the twin already failed once off-thread, ' +
      'and repeating it inline is the freeze this guard exists to stop.) ' +
      'Correct the pack and flight-test it again.'
    );
    this.name = 'FlightTestRuntimeError';
  }
}

/**
 * Rejections that must escape `flightTestScenarioAsync`'s degrade-to-sync path
 * (D-45): every way the run can fail AFTER the worker got the pack. A spawn
 * throw or a pre-start `error` is deliberately NOT here — nothing has been
 * simulated anywhere yet, so the sync flight test stays the honest fallback.
 */
const mustNotRerunOnMainThread = (e: unknown): boolean =>
  e instanceof FlightTestTimeoutError || e instanceof FlightTestRuntimeError;

/**
 * Await ONE one-off physics-worker flight test. The TYPE of the rejection is
 * the contract with `flightTestScenarioAsync`: the two named errors mean "the
 * worker had the run" (budget expired, failed reply, or death after it started
 * replying) and must not be retried inline; any other error means "the worker
 * never got the pack", where degrading is still honest.
 */
function awaitFlightTestRun(
  w: Worker,
  scenario: FlightTestScenario,
  config: FlightTestConfig,
  terminateOnce: (worker: Worker) => void
): Promise<FlightTestReport> {
  return new Promise<FlightTestReport>((resolve, reject) => {
    let settled = false;
    let workerResponded = false;
    let timer: number | undefined;
    /** First outcome wins: clear the guard, retire the worker, then settle. */
    const settle = (fn: () => void): void => {
      if (settled) return; // a late reply after timeout/error changes nothing
      settled = true;
      window.clearTimeout(timer);
      terminateOnce(w);
      fn();
    };
    timer = window.setTimeout(() => {
      // D-45: fail explicitly instead of falling through to a sync rerun.
      settle(() => reject(new FlightTestTimeoutError(FLIGHT_TEST_WORKER_TIMEOUT_MS)));
    }, FLIGHT_TEST_WORKER_TIMEOUT_MS);
    w.onmessage = (ev: MessageEvent) => {
      // ANY message proves the module loaded and its handler ran — so a later
      // `error` event is a mid-run death, not a startup failure.
      workerResponded = true;
      const msg = ev.data as { type: string; ok?: boolean; result?: FlightTestReport; error?: string };
      if (msg.type !== 'result') return;
      if (msg.ok && msg.result) {
        const result = msg.result;
        settle(() => resolve(result));
      } else {
        // D-45 remainder: the twin threw INSIDE the worker — never give the
        // authoring modal's thread the same job.
        settle(() => reject(new FlightTestRuntimeError(msg.error ?? 'the worker reported a failed run')));
      }
    };
    w.onerror = (e) => {
      if (workerResponded) {
        settle(() => reject(new FlightTestRuntimeError(e.message || 'the worker died mid-run')));
        return;
      }
      // Load/startup failure — nothing ever ran off-thread, so the documented
      // degradation to the sync run is honest here.
      settle(() => reject(new Error(e.message || 'Flight-test worker failed to start')));
    };
    w.postMessage({
      type: 'flightTest',
      id: 1,
      scenario,
      // A11 MINOR-9: forward spacecraftModel through the worker path. It used to be
      // stripped here (`spacecraftModel: undefined`), so the "model under test"
      // config field silently flight-tested the default ship instead of the
      // requested one. SpacecraftModel is a plain serializable record — structured
      // clone safe — and physics.worker.ts now passes it to flightTestScenario.
      config,
    });
  });
}

export async function flightTestScenarioAsync(
  scenario: FlightTestScenario,
  config: FlightTestConfig
): Promise<FlightTestReport> {
  // No Worker in this environment (jsdom, ancient browser): the synchronous
  // run is the ONLY path, and it is the contract the unit tests pin.
  if (typeof Worker === 'undefined') return flightTestScenario(scenario, config);

  let worker: Worker | null = null;
  let terminated = false;
  /** Cleanup guard: a dead worker is terminated exactly once. */
  const terminateOnce = (w: Worker): void => {
    if (terminated) return;
    terminated = true;
    w.terminate();
  };

  try {
    worker = new Worker(new URL('./physics.worker.ts', import.meta.url), { type: 'module' });
    return await awaitFlightTestRun(worker, scenario, config, terminateOnce);
  } catch (e) {
    // A run the worker already took must NOT be retried here (D-45); only a
    // spawn/startup failure — where nothing has been simulated anywhere — may
    // degrade to the synchronous run.
    if (mustNotRerunOnMainThread(e)) throw e;
    if (worker) terminateOnce(worker);
    // Worker spawn failure (dev cold-start race etc.) — degrade rather than
    // failing the authoring modal. D-45: a timeout never reaches this point.
    return flightTestScenario(scenario, config);
  }
}