/**
 * ADV-01: deterministic counterfactual branching ("what-if" time travel).
 *
 * A branch twin is instantiated headless (no live feeds, no ticker, no audio),
 * seeded from a FULL checkpoint reconstructed for a history frame, then
 * fast-forwarded along a command timeline. Because the physics is pure apart
 * from wall-clock (Mulberry32 replay contract — RNG is a pure function of
 * mission time, SGP4 derives from epoch + missionTimeSeconds), two timelines
 * that differ only in their event lists produce bit-comparable trajectories.
 *
 * Checkpoint reconstruction is EVENT-BASED: the store records every mutation
 * (inject/clear/command) with its mission time, so the fault state at any
 * history frame is recomputed by replaying that record. This keeps the design
 * transport-independent (worker, main-thread, and tests all behave
 * identically) at the cost of two documented approximations:
 *   - event phase accuracy ±0.1 s (one tick),
 *   - staleHealthPenalty resets to 0 at the fork (health reads slightly
 *     optimistic right after a mid-run clear; does not affect fault ramps),
 *   - events strictly BEFORE the fork are replayed into the fork CHECKPOINT
 *     (fault anchors, load-shed/purge flags); events AT the fork are applied
 *     by the post-fork timeline — but the fork STATE is still the real frame
 *     — physics that diverged before the fork is not re-simulated.
 *     Post-fork divergence is exact; pre-fork divergence understates the
 *     branch's head start. The baseline timeline re-simulates the recorded
 *     events from the same fork frame, so branch-vs-baseline VERDICTS are
 *     exact comparisons on identical physics (baseline-vs-recorded-history
 *     is a qualitative sanity check, not a bit-exact assertion — the live
 *     run's history is sampled at 1 Hz and its events at ±0.1 s phase).
 */
import { CHECKPOINT_VERSION, SatelliteDigitalTwin, TwinCheckpoint } from './physicsEngine';
import type { SatelliteState, InjectParams } from '../types/satellite';

/** A recorded (or proposed) mutation on the mission timeline. */
export interface BranchEvent {
  /** Mission time (s) at which the mutation was applied / should apply. */
  atMissionTimeSeconds: number;
  kind: 'inject' | 'clear' | 'command';
  faultType?: string;
  intensity?: number;
  injectParams?: InjectParams;
  commandName?: string;
  parameters?: Record<string, unknown>;
  /** Human-readable actor/source (rendered on the debrief timeline). */
  label: string;
}

/** A journal-recorded mutation (twinStore's chronological run history).
 *  Structurally a BranchEvent (assignable wherever timelines are consumed)
 *  plus the bookkeeping the store stamps at record time. */
export interface MissionEvent extends BranchEvent {
  /** Store-unique sequence number (insertion order). */
  seq: number;
  /** Wall-clock stamp (ms) — provenance only, never drives the physics. */
  wallClockMs: number;
}

/** One sampled comparison point (branch and/or baseline). */
export interface BranchSeriesPoint {
  /** Mission time (s) — absolute, same clock as history frames. */
  t: number;
  rw2CurrentAmps: number;
  bodyRateMagDegS: number;
  batterySocPct: number;
  globalHealth: number;
}

export interface BranchSummary {
  peakRw2CurrentAmps: { branch: number; baseline: number };
  /** First time body rates settle < 0.005 °/s (sustained 3 samples); null = never within horizon. */
  settleTimeSeconds: { branch: number | null; baseline: number | null };
  socAtEndPct: { branch: number; baseline: number };
  verdict: string;
}

export interface BranchResult {
  fromMissionTimeSeconds: number;
  horizonSeconds: number;
  /** Re-simulated baseline (validates checkpoint fidelity against real history). */
  baseline: BranchSeriesPoint[];
  /** The counterfactual timeline. */
  branch: BranchSeriesPoint[];
  baselineEvents: BranchEvent[];
  branchEvents: BranchEvent[];
  summary: BranchSummary;
}

const STEP_S = 0.1;
const SAMPLE_EVERY_N_STEPS = 10; // 1 Hz comparison series
const SETTLE_THRESHOLD_DEG_S = 0.005;
const SETTLE_SUSTAIN_SAMPLES = 3;

function bodyRateMag(s: SatelliteState): number {
  const r = s.attitude.ratesDegS;
  return Math.hypot(r[0] ?? 0, r[1] ?? 0, r[2] ?? 0);
}

function rw2Current(s: SatelliteState): number {
  return s.reactionWheels.find((w) => w.id === 2)?.currentDrawAmps ?? 0;
}

function sample(t: number, s: SatelliteState): BranchSeriesPoint {
  return {
    t,
    rw2CurrentAmps: rw2Current(s),
    bodyRateMagDegS: bodyRateMag(s),
    batterySocPct: s.battery.stateOfChargePct,
    globalHealth: s.globalHealth,
  };
}

/** Commands whose engine effect clears faults UNCONDITIONALLY
 *  (physicsEngine.executeCommand calls clearFault internally). Checkpoint
 *  reconstruction must treat them as clears, or the fork keeps re-ramping a
 *  fault the real run had resolved. PROPULSION_PURGE_VALVE is deliberately NOT
 *  listed: the engine clears PROPULSION_OVERPRESSURE there only when the vented
 *  pressure lands at or below PROPULSION_CLEAR_THRESHOLD_BAR, so it is replayed
 *  separately in reconstructCheckpoint against the engine's own ramp. */
const CLEARING_COMMANDS: Record<string, string[]> = {
  ADCS_SWITCH_WHEEL_SPARE: ['RW2_BEARING_DEGRADATION'],
  EPS_ISOLATE_BATTERY_CELL: ['BATTERY_CELL2_THERMAL_RUNAWAY'],
  ADCS_RESET_STAR_TRACKER: ['STAR_TRACKER_LOCK_LOSS'],
  ADCS_SWITCH_SECONDARY_STAR_TRACKER: ['STAR_TRACKER_LOCK_LOSS'],
};

/** Shedding on/off pairs and the purge magnitude — derived from the ENGINE's
 *  own handling (physicsEngine.executeCommand) so reconstruction cannot drift
 *  from the real command semantics. */
const SHED_ON_COMMANDS = new Set(['EPS_ENABLE_EMERGENCY_SHEDDING', 'EPS_SHED_NONESSENTIAL_LOADS']);
const SHED_OFF_COMMANDS = new Set(['EPS_DISABLE_EMERGENCY_SHEDDING', 'EPS_RESTORE_PAYLOAD_POWER']);
const PURGE_RELIEF_PER_COMMAND_BAR = 1.5; // physicsEngine: propulsionPurgeReliefBar += 1.5
const PROPULSION_CLEAR_THRESHOLD_BAR = 21.0; // physicsEngine: the purge clears the fault at pressure <= 21.0
// physicsEngine.update() holds a live overpressure fault at
// clamp(12.0, 24.5, 18.2 + elapsed * 0.12 * intensity - relief); the purge clears
// it exactly when that post-vent expression is <= the threshold above, so the
// reconstruction replays the same two constants to reach the same decision
// instead of approximating it from the command name.
const PROPULSION_RAMP_BASE_BAR = 18.2;
const PROPULSION_RAMP_BAR_PER_S = 0.12;

/**
 * Reconstruct the twin's fault-state at a history frame by replaying recorded
 * events (see module doc). Faults injected before the frame and not cleared
 * by it stay active with their ORIGINAL mission-time anchor, so ramps continue
 * from their real phase instead of restarting.
 *
 * `missionStartMs` is the recorded run's epoch (the caller derives it from the
 * frame: `frameState.timestamp - missionTimeSeconds*1000`, or carries it from
 * the worker request). It is stamped into the checkpoint (3D-I4) so a restored
 * fork continues on the recording's clock; omitted -> the checkpoint carries
 * no epoch and restoreCheckpoint keeps the branch twin's own.
 */
export function reconstructCheckpoint(
  frameState: SatelliteState,
  events: BranchEvent[],
  atMissionTimeSeconds: number,
  missionStartMs?: number,
): TwinCheckpoint {
  const active: TwinCheckpoint['activeFaults'] = [];
  let loadSheddingActive = false;
  let purgeRelief = 0;
  const sorted = [...events].sort((a, b) => a.atMissionTimeSeconds - b.atMissionTimeSeconds);
  for (const e of sorted) {
    // STRICTLY before the fork: at-fork events belong to the post-fork
    // timeline (they are the operator's "switch NOW" semantics), so folding
    // them here too would double-apply them.
    if (e.atMissionTimeSeconds >= atMissionTimeSeconds - 1e-9) break;
    if (e.kind === 'inject' && e.faultType) {
      const existing = active.find((f) => f.type === e.faultType);
      if (existing) {
        existing.intensity = e.intensity ?? existing.intensity;
        existing.params = { ...(e.injectParams ?? existing.params) };
        existing.startMissionTime = e.atMissionTimeSeconds;
      } else {
        active.push({
          type: e.faultType,
          intensity: e.intensity ?? 1.0,
          params: { ...(e.injectParams ?? {}) },
          startTime: frameState.timestamp - (atMissionTimeSeconds - e.atMissionTimeSeconds) * 1000,
          startMissionTime: e.atMissionTimeSeconds,
        });
      }
    } else if (e.kind === 'clear') {
      active.length = 0;
    } else if (e.kind === 'command' && e.commandName) {
      // Engine-faithful command semantics (see the tables above).
      const cleared = CLEARING_COMMANDS[e.commandName];
      if (cleared) {
        for (const faultType of cleared) {
          const idx = active.findIndex((f) => f.type === faultType);
          if (idx >= 0) active.splice(idx, 1);
        }
      }
      if (e.commandName === 'PROPULSION_PURGE_VALVE') {
        // Engine semantics (physicsEngine.executeCommand, PROPULSION_PURGE_VALVE):
        // the vent adds PURGE_RELIEF_PER_COMMAND_BAR and drops the manifold with
        // a 12.0 bar floor, but the fault is cleared (and only then is the
        // accumulated relief reset to 0) when the resulting pressure is at or
        // below PROPULSION_CLEAR_THRESHOLD_BAR. A purge that leaves the manifold
        // above that threshold keeps BOTH the fault and its relief, so replay
        // the engine's own ramp instead of clearing on every purge.
        const overpressure = active.find((f) => f.type === 'PROPULSION_OVERPRESSURE');
        if (!overpressure) {
          // No overpressure ramp in effect, so the manifold is already under the
          // clear threshold; the engine takes the clear branch and zeroes relief.
          purgeRelief = 0;
        } else {
          purgeRelief += PURGE_RELIEF_PER_COMMAND_BAR;
          const elapsed = e.atMissionTimeSeconds - overpressure.startMissionTime;
          const ventedPressureBar =
            PROPULSION_RAMP_BASE_BAR
            + elapsed * PROPULSION_RAMP_BAR_PER_S * overpressure.intensity
            - purgeRelief;
          if (ventedPressureBar <= PROPULSION_CLEAR_THRESHOLD_BAR) {
            active.splice(active.indexOf(overpressure), 1);
            purgeRelief = 0;
          }
        }
      }
      if (SHED_ON_COMMANDS.has(e.commandName)) loadSheddingActive = true;
      if (SHED_OFF_COMMANDS.has(e.commandName)) loadSheddingActive = false;
    }
  }
  return {
    // R-TR-3 (2026-12-02): stamp the CURRENT schema version. This checkpoint is
    // handed straight to restoreCheckpoint (the counterfactual fork), and an
    // ABSENT version is accepted there as v1 under ANY CHECKPOINT_VERSION — so
    // a version-less reconstruction silently bypassed the 3D-I5 refusal on one
    // of the two in-tree restore paths. See TwinCheckpointSeed (twinTransport)
    // for the other.
    version: CHECKPOINT_VERSION,
    state: structuredClone(frameState),
    activeFaults: active,
    alarmSequenceId: 0, // branch alarm ids never surface as live alarms
    staleHealthPenalty: 0, // documented approximation
    loadSheddingActive,
    propulsionPurgeReliefBar: purgeRelief,
    rw2CurrentWarningFrames: 0,
    // 3D-I4 (epoch): the recording's epoch travels with the reconstructed
    // checkpoint, so a fork continues on the same clock its frame was flown
    // under — same rule as the engine's own export (physicsEngine
    // exportCheckpointShell). Optional: absent means "keep the branch twin's".
    missionStartMs:
      typeof missionStartMs === 'number' && Number.isFinite(missionStartMs)
        ? missionStartMs
        : undefined,
    // Determinism contract: there is no engine-private noise cursor to carry.
    // Every seeded draw goes through `seededRandom`, always seeded with
    // `Math.round(missionTimeSeconds * 1000)` plus a fixed per-subsystem offset
    // (RW-2 current and speed, pitch jitter, array voltage, sun-angle jitter), so
    // the stream is a pure function of the mission clock that `SatelliteState`
    // already carries and that is cloned into `state` from the fork frame.
    // `TwinCheckpoint` therefore checkpoints no counter: every engine-private
    // field it declares is carried above, and post-fork draws depend only on the
    // fork's mission time plus the post-fork events. The 0.1 s phase and 1 Hz
    // sampling caveats in the module doc still bound any comparison against the
    // recorded run; baseline-vs-counterfactual is unaffected by them.
  };
}

function firstSettleTime(series: BranchSeriesPoint[]): number | null {
  let streak = 0;
  for (const p of series) {
    streak = p.bodyRateMagDegS < SETTLE_THRESHOLD_DEG_S ? streak + 1 : 0;
    if (streak >= SETTLE_SUSTAIN_SAMPLES) {
      return series[Math.max(0, series.indexOf(p) - (SETTLE_SUSTAIN_SAMPLES - 1))].t;
    }
  }
  return null;
}

/** Upper bound for a counterfactual horizon. Above this the run costs tens of
 *  thousands of engine ticks — past any useful debrief and well beyond the
 *  D-45 worker budget — so it is refused up front with a message the operator
 *  can act on, instead of burning the full timeout. */
export const MAX_BRANCH_HORIZON_SECONDS = 7200;

/** Run one timeline forward from a checkpoint. The branch twin is SILENT
 *  (twin-scoped flag — the live console's audio is never muted, even on the
 *  main-thread fallback path).
 *
 *  D-42 (audit P2): validates the horizon before constructing any engine.
 *  A NaN/0/negative horizon previously produced a vacuous zero-length series
 *  (and `Math.ceil(NaN / STEP_S)` = NaN steps, so the loop never ran); a
 *  multi-day horizon ran unbounded ticks inside the worker. Both now throw a
 *  named RangeError that `runCounterfactual`/the modal's error surface render.
 */
function simulateTimeline(
  checkpoint: TwinCheckpoint,
  missionStartMs: number,
  events: BranchEvent[],
  horizonSeconds: number
): BranchSeriesPoint[] {
  if (typeof horizonSeconds !== 'number' || !Number.isFinite(horizonSeconds) || horizonSeconds <= 0) {
    throw new RangeError(
      `branchSimulator: horizonSeconds must be a positive finite number, got ${String(horizonSeconds)}`,
    );
  }
  if (horizonSeconds > MAX_BRANCH_HORIZON_SECONDS) {
    throw new RangeError(
      `branchSimulator: horizonSeconds ${horizonSeconds} exceeds the ${MAX_BRANCH_HORIZON_SECONDS} s maximum — shorten the horizon or fork at a later frame`,
    );
  }
  if (typeof missionStartMs !== 'number' || !Number.isFinite(missionStartMs)) {
    throw new RangeError(`branchSimulator: missionStartMs must be a finite epoch, got ${String(missionStartMs)}`);
  }

  const twin = new SatelliteDigitalTwin(checkpoint.state.spacecraftModel, {
    missionStartMs,
    enableLiveFeeds: false,
  });
  twin.silent = true;
  twin.restoreCheckpoint(checkpoint);
  const sorted = [...events].sort((a, b) => a.atMissionTimeSeconds - b.atMissionTimeSeconds);
  let pointer = 0;
  const startT = checkpoint.state.missionTimeSeconds;
  const steps = Math.ceil(horizonSeconds / STEP_S);
  const series: BranchSeriesPoint[] = [];
  for (let i = 0; i < steps; i++) {
    const t = startT + i * STEP_S;
    while (pointer < sorted.length && sorted[pointer].atMissionTimeSeconds <= t + 1e-9) {
      const e = sorted[pointer++];
      if (e.kind === 'inject' && e.faultType) twin.injectFault(e.faultType, e.intensity ?? 1.0, e.injectParams ?? {});
      else if (e.kind === 'clear') twin.clearAllFaults();
      else if (e.kind === 'command' && e.commandName) twin.executeCommand(e.commandName, e.parameters ?? {});
    }
    const s = twin.update(STEP_S);
    if (i % SAMPLE_EVERY_N_STEPS === 0) series.push(sample(t, s));
  }
  twin.destroy();
  return series;
}

export interface CounterfactualRequest {
  /** Full state at the fork frame (from the store's 1 Hz history). */
  frameState: SatelliteState;
  /** Epoch of the recorded run (derived: frameState.timestamp − t·1000). */
  missionStartMs: number;
  /** The REAL timeline up to and including the fork (baseline continues from it). */
  baselineEvents: BranchEvent[];
  /** The counterfactual timeline (baseline events kept/dropped + new ones). */
  branchEvents: BranchEvent[];
  horizonSeconds: number;
}

export function runCounterfactual(req: CounterfactualRequest): BranchResult {
  const forkT = req.frameState.missionTimeSeconds;
  const baselineCp = reconstructCheckpoint(req.frameState, req.baselineEvents, forkT, req.missionStartMs);
  const branchCp = reconstructCheckpoint(req.frameState, req.branchEvents, forkT, req.missionStartMs);

  // Event partition (complete + disjoint with the checkpoint reconstruction):
  //   atMissionTimeSeconds <  forkT → folded into the fork checkpoint
  //   atMissionTimeSeconds >= forkT → applied by the post-fork timeline
  // (a strict `>` here would silently DROP at-fork events — the whole point
  // of "act at the fork").
  const atOrAfterFork = (e: BranchEvent) => e.atMissionTimeSeconds >= forkT - 1e-9;
  const baseline = simulateTimeline(baselineCp, req.missionStartMs, req.baselineEvents.filter(atOrAfterFork), req.horizonSeconds);
  const branch = simulateTimeline(branchCp, req.missionStartMs, req.branchEvents.filter(atOrAfterFork), req.horizonSeconds);

  const peak = (s: BranchSeriesPoint[]) => s.reduce((m, p) => Math.max(m, p.rw2CurrentAmps), 0);
  const endSoc = (s: BranchSeriesPoint[]) => s.length ? s[s.length - 1].batterySocPct : 0;
  const settleB = firstSettleTime(branch);
  const settleBase = firstSettleTime(baseline);

  const dPeak = peak(branch) - peak(baseline);
  const parts: string[] = [];
  parts.push(`peak RW-2 current ${peak(branch).toFixed(2)} A vs ${peak(baseline).toFixed(2)} A baseline (${dPeak <= 0 ? '−' : '+'}${Math.abs(dPeak).toFixed(2)} A)`);
  if (settleB !== null && settleBase !== null) {
    const d = settleB - settleBase;
    parts.push(`body rates settle ${settleB.toFixed(0)} s vs ${settleBase.toFixed(0)} s (${d <= 0 ? `${Math.abs(d).toFixed(0)} s sooner` : `${d.toFixed(0)} s later`})`);
  } else if (settleB === null && settleBase !== null) {
    parts.push('branch never settles within the horizon');
  } else if (settleB !== null && settleBase === null) {
    parts.push('branch settles within the horizon where the baseline does not');
  }
  const dSoc = endSoc(branch) - endSoc(baseline);
  parts.push(`end-of-horizon SoC ${endSoc(branch).toFixed(1)}% vs ${endSoc(baseline).toFixed(1)}% (${dSoc >= 0 ? '+' : '−'}${Math.abs(dSoc).toFixed(1)} pts)`);

  return {
    fromMissionTimeSeconds: forkT,
    horizonSeconds: req.horizonSeconds,
    baseline,
    branch,
    baselineEvents: req.baselineEvents,
    branchEvents: req.branchEvents,
    summary: {
      peakRw2CurrentAmps: { branch: peak(branch), baseline: peak(baseline) },
      settleTimeSeconds: { branch: settleB, baseline: settleBase },
      socAtEndPct: { branch: endSoc(branch), baseline: endSoc(baseline) },
      verdict: parts.join(' · '),
    },
  };
}

/**
 * ADV-01: async branch run for the debrief UI. Prefers a ONE-OFF physics
 * worker (spawned per run) so the multi-thousand-tick simulation — plus the
 * worker module's first compilation — never blocks the main thread (measured
 * live: ~20 s frozen without this; the unit-test environment falls back to
 * the synchronous path since jsdom has no Worker).
 */

/** Wall-clock budget for one off-thread branch run before it is declared lost. */
export const BRANCH_WORKER_TIMEOUT_MS = 60_000;

/**
 * D-45: the worker WAS spawned but never returned a result inside the budget.
 * A distinct, named rejection on purpose — such a run must NOT be retried on
 * the main thread. Re-running `runCounterfactual` inline after a timeout
 * reproduced exactly the freeze the worker exists to prevent, only after the
 * operator had also waited out the whole budget, i.e. strictly worse than the
 * thing it guarded. No partial series is recoverable either: the worker
 * protocol (physics.worker.ts) posts a single final `result`, never progress,
 * so the honest report is "timed out", and MissionDebriefModal.onRun already
 * renders a rejection on its error surface.
 */
export class BranchSimulationTimeoutError extends Error {
  constructor(timeoutMs: number = BRANCH_WORKER_TIMEOUT_MS) {
    super(
      `Branch simulation timed out after ${Math.round(timeoutMs / 1000)} s and was aborted ` +
      '(not re-run on the main thread; no partial branch data exists). ' +
      'Shorten the horizon or fork at a later frame.'
    );
    this.name = 'BranchSimulationTimeoutError';
  }
}

/**
 * D-45 (deferred remainder): the worker TOOK the request and the run failed —
 * its reply carried `ok:false` (the physics threw inside `runCounterfactual`
 * off-thread) or the worker died after it had already posted (a mid-run `error`
 * event). Named on the same principle as the timeout class: the worker had the
 * work, so re-running it inline is not a second chance but a second crash —
 * either the same throw lands on the UI thread or the whole multi-thousand-tick
 * budget burns there, which is the freeze this row exists to prevent. The
 * worker's own message is carried through verbatim because it names the
 * criterion the operator has to fix; MissionDebriefModal.onRun already renders
 * a rejection on its error surface.
 */
export class BranchSimulationRuntimeError extends Error {
  constructor(detail: string) {
    super(
      `Branch simulation failed in the physics worker: ${detail} ` +
      '(NOT re-run on the main thread — the physics already failed once off-thread, ' +
      'and repeating it inline is the freeze this guard exists to stop.) ' +
      'Correct the fork frame or the timelines, then run again.'
    );
    this.name = 'BranchSimulationRuntimeError';
  }
}

/**
 * Rejections that must escape `runCounterfactualAsync`'s degrade-to-sync path
 * (D-45): every way the run can fail AFTER the worker got the request. A spawn
 * throw or a pre-start `error` is deliberately NOT here — nothing has been
 * simulated anywhere yet, so the sync run stays the honest fallback.
 */
const mustNotRerunOnMainThread = (e: unknown): boolean =>
  e instanceof BranchSimulationTimeoutError || e instanceof BranchSimulationRuntimeError;

/**
 * Await ONE one-off physics-worker branch run. The TYPE of the rejection is the
 * contract with `runCounterfactualAsync`: the two named errors mean "the worker
 * had the run" (budget expired, failed reply, or death after it started
 * replying) and must not be retried inline; any other error means "the worker
 * never got the request", where degrading is still honest.
 */
function awaitBranchRun(
  w: Worker,
  req: CounterfactualRequest,
  terminateOnce: (worker: Worker) => void
): Promise<BranchResult> {
  return new Promise<BranchResult>((resolve, reject) => {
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
      settle(() => reject(new BranchSimulationTimeoutError(BRANCH_WORKER_TIMEOUT_MS)));
    }, BRANCH_WORKER_TIMEOUT_MS);
    w.onmessage = (ev: MessageEvent) => {
      // ANY message proves the module loaded and its handler ran — so a later
      // `error` event is a mid-run death, not a startup failure. (The one-off
      // protocol posts exactly once, but a non-`result` message still counts:
      // the distinction being made is "took the work" vs "never got it".)
      workerResponded = true;
      const msg = ev.data as { type: string; ok?: boolean; result?: BranchResult; error?: string };
      if (msg.type !== 'result') return;
      if (msg.ok && msg.result) {
        const result = msg.result;
        settle(() => resolve(result));
      } else {
        // D-45 remainder: the physics threw INSIDE the worker. Handing the same
        // job to the main thread would repeat the failure there, or burn the
        // whole tick budget on the UI.
        settle(() => reject(new BranchSimulationRuntimeError(msg.error ?? 'the worker reported a failed run')));
      }
    };
    w.onerror = (e) => {
      if (workerResponded) {
        settle(() => reject(new BranchSimulationRuntimeError(e.message || 'the worker died mid-run')));
        return;
      }
      // Load/startup failure — nothing ever ran off-thread, so the documented
      // degradation to the sync run is honest here.
      settle(() => reject(new Error(e.message || 'Branch worker failed to start')));
    };
    w.postMessage({ type: 'branch', id: 1, request: req });
  });
}

export async function runCounterfactualAsync(req: CounterfactualRequest): Promise<BranchResult> {
  // No Worker in this environment (jsdom, ancient browser): the synchronous
  // run is the ONLY path, and it is the contract the unit tests pin.
  if (typeof Worker === 'undefined') return runCounterfactual(req);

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
    return await awaitBranchRun(worker, req, terminateOnce);
  } catch (e) {
    // A run the worker already took must NOT be retried here (D-45); only a
    // spawn/startup failure — where nothing has been simulated anywhere — may
    // degrade to the synchronous run.
    if (mustNotRerunOnMainThread(e)) throw e;
    if (worker) terminateOnce(worker);
    // Worker spawn failure (dev cold-start race etc.) — degrade to the sync
    // run rather than failing the debrief.
    return runCounterfactual(req);
  }
}
