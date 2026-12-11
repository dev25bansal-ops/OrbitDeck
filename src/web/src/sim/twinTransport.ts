/**
 * ENH-03: twin transport — every twin access in the app goes through this
 * facade instead of touching SatelliteDigitalTwin directly.
 *
 * Three transports:
 *   - AutoTwinTransport (default): tries the worker, WATCHES it for liveness,
 *     and transparently fails over to a main-thread twin if the worker dies
 *     (spawn failure, module-load crash, runtime exception — e.g. the vite
 *     dev cold-start race where the worker spawns before its dependency graph
 *     is optimized). Mutations issued during the dead window are replayed
 *     onto the fallback twin so the scenario state survives the switchover.
 *   - WorkerTwinTransport: the twin lives in physics.worker.ts; calls are
 *     postMessage RPCs with correlation ids, snapshots arrive as push
 *     messages. The mission clock no longer competes with 3D/GC on the main
 *     thread and tab throttling stops distorting dt.
 *   - MainThreadTwinTransport: direct SatelliteDigitalTwin, identical call
 *     shapes — vitest/jsdom, forced via VITE_TWIN_TRANSPORT=main, and the
 *     failover target. The determinism suites keep running against the class
 *     with zero changes.
 *
 * Call-shape rules:
 *   - State/alarms are ALWAYS read from twinStore snapshots (the transport
 *     pushes after every tick and every mutation) — no sync getState() RPC.
 *   - `executeCommand` is the only result-bearing call; it is async
 *     everywhere (worker RPC resolves across a task boundary).
 *   - Fire-and-forget mutations (injectFault, clearAllFaults, acknowledgeAlarm,
 *     setSpacecraftModel) stay sync-shaped: each is followed by a fresh
 *     snapshot push, so outcomes are visible within one tick (≤100 ms).
 */

import type { SatelliteState, AlarmItem, SpacecraftModel, InjectParams } from '../types/satellite';
import { CHECKPOINT_VERSION, SatelliteDigitalTwin } from './physicsEngine';
import type { PhysicsWorkerRequest, PhysicsWorkerResponse } from './physics.worker';

export interface CommandResult {
  success: boolean;
  message: string;
}

/** S4 (W56+1): result type for checkpoint export. */
export type TwinCheckpoint = import('./physicsEngine').TwinCheckpoint;

const WORKER_CALL_TIMEOUT_MS = 5000;
/**
 * AUDIT P2: deadline for a FIRE-AND-FORGET mutation ack. Deliberately longer
 * than the awaited-call deadline: a mutation ack normally lands within one
 * tick, so twice the RPC budget is unambiguous silence, and keeping the two
 * windows distinct means a flush() racing an ack reports its own named
 * "flush timeout" rather than being pre-empted by this watchdog.
 */
const WORKER_MUTATION_ACK_TIMEOUT_MS = WORKER_CALL_TIMEOUT_MS * 2;
/** Worker-boot grace: if no snapshot arrives within this window after the
 *  first startTicker, the worker is presumed dead and we fail over. Generous
 *  enough for dev-mode dependency optimization of the worker graph. */
const WORKER_BOOT_GRACE_MS = 8000;
/** Steady-state watchdog: snapshots arrive at 10 Hz while ticking; if none
 *  for this long the worker is presumed dead. */
const WORKER_LIVENESS_TIMEOUT_MS = 3000;

type Mutation =
  | { kind: 'injectFault'; fault: string; intensity: number; params: InjectParams }
  | { kind: 'clearAllFaults' }
  | { kind: 'acknowledgeAlarm'; id: string }
  | { kind: 'setSpacecraftModel'; model: SpacecraftModel };

/** Serializable restore payload plus the epoch needed to seed a fresh twin. */
export type TwinCheckpointSeed = {
  checkpoint: TwinCheckpoint;
  missionStartMs: number;
  alarms: AlarmItem[];
};

/** Seed payload type used by transport implementations. */
export type TwinCheckpointSeedPayload = TwinCheckpointSeed;

/** The last observed transport frame, optionally carrying engine checkpoint data. */
export interface TwinSnapshot {
  state: SatelliteState;
  alarms: AlarmItem[];
  missionStartMs: number;
  wallMs: number;
  checkpoint?: TwinCheckpoint;
}

/**
 * Build a transport-neutral checkpoint seed from the last observed snapshot.
 * The state clone is intentionally detached from the producer so worker
 * messages, store history, and later ticks cannot mutate the failover seed.
 * Engine-private checkpoint fields are preserved when the caller supplies an
 * engine-exported checkpoint; otherwise the visible telemetry frame is the
 * complete payload available at this boundary.
 *
 * 3D-I2: since WorkerClient adopts the postMessage-cloned snapshot by
 * reference (no per-tick re-clone), snapshot.state is the object the seed's
 * callers would otherwise mutate in place (e.g. twinTransport.test.ts sets
 * checkpoint.activeFaults = [] to force a seed state). This clone is the
 * boundary that keeps that mutation out of the recorded frame — it runs per
 * FAILOVER SEED, not per tick, which is where the old cost belonged.
 */
export function TwinCheckpointSeed(
  snapshot: TwinSnapshot,
): TwinCheckpointSeedPayload {
  const sourceCheckpoint = snapshot.checkpoint;
  return {
    checkpoint: {
      // R-TR-3 (2026-12-02): stamp the CURRENT schema version. This payload is
      // the one a failover twin is actually restored from, and restoreCheckpoint
      // treats an ABSENT version as v1 under ANY CHECKPOINT_VERSION — so a
      // version-less seed was accepted after every schema bump, defeating the
      // 3D-I5 refusal on the one path that restores in production. The engine's
      // own exportCheckpoint stamps the same constant (physicsEngine.ts).
      version: CHECKPOINT_VERSION,
      state: structuredClone(snapshot.state),
      activeFaults: sourceCheckpoint ? structuredClone(sourceCheckpoint.activeFaults) : [],
      alarmSequenceId: sourceCheckpoint?.alarmSequenceId ?? 0,
      staleHealthPenalty: sourceCheckpoint?.staleHealthPenalty ?? 0,
      loadSheddingActive: sourceCheckpoint?.loadSheddingActive ?? false,
      propulsionPurgeReliefBar: sourceCheckpoint?.propulsionPurgeReliefBar ?? 0,
      rw2CurrentWarningFrames: sourceCheckpoint?.rw2CurrentWarningFrames ?? 0,
      // DETERMINISM-1: the noise cursor must cross the transport boundary too,
      // or a failover twin resumes the random stream at tick 0 and diverges
      // from the recording it was seeded from.
      tickIndex: sourceCheckpoint?.tickIndex ?? 0,
      // 3D-I4 (epoch): the epoch the state was produced under belongs to the
      // checkpoint for the same reason the cursor does. The snapshot's
      // missionStartMs is the producer's authoritative clock; an engine
      // checkpoint from an older build may lack the field, so prefer the
      // checkpoint's own stamp and fall back to the snapshot.
      missionStartMs: sourceCheckpoint?.missionStartMs ?? snapshot.missionStartMs,
      // T2-3 completeness: the per-fault paid-penalty ledger must cross the
      // failover boundary too, or a clear in the same tick as a failover
      // charges 0 instead of what the fault actually paid.
      faultPaidHealthPenalty: sourceCheckpoint?.faultPaidHealthPenalty,
    },
    missionStartMs: snapshot.missionStartMs,
    alarms: structuredClone(snapshot.alarms),
  };
}

/** Descriptive alias for callers that prefer a verb-shaped helper name. */
export const buildTwinCheckpointSeed = TwinCheckpointSeed;

/**
 * K1-08 (audit 2026-09-30): collapse the failover replay against the seed it
 * is replayed ON TOP of. The seed is the live session's state at the last
 * observed frame, so applying the raw log re-ran mutations the seed had
 * already absorbed — destructively, in this order:
 *   - setSpacecraftModel rebuilds a FRESH T+0 nominal (physicsEngine.ts:221),
 *     discarding the restored mission time, attitude and orbit;
 *   - injectFault re-stamps startTime/startMissionTime from the CURRENT state
 *     (physicsEngine.ts:370-375), restarting every fault ramp at phase 0 even
 *     though the seed carries activeFaults verbatim, with the true phase.
 * Treat the last model swap as a reset boundary before comparing mutations
 * with the seed. Within the same vehicle, an active fault in the seed counts
 * as already reflected and keeps its ramp phase; missing fault types may be
 * replayed. Keep clears that affect the active set during replay.
 */
function planFailoverReplay(
  mutations: readonly Mutation[],
  seed: TwinCheckpointSeedPayload | null,
): Mutation[] {
  if (!seed) return [...mutations];
  // A model swap resets per-vehicle state. Mutations before the last swap
  // belong to the previous run, even if the seed already shows the new model.
  let replayFrom = 0;
  for (let i = mutations.length - 1; i >= 0; i--) {
    const m = mutations[i];
    if (m.kind !== 'setSpacecraftModel') continue;
    if (m.model.id !== seed.checkpoint.state.spacecraftModel.id) {
      // The seed is from a different model. Replay the reset and everything
      // after it in order, without comparing new faults with the old seed.
      return mutations.slice(i);
    }
    replayFrom = i + 1;
    break;
  }
  // Fault types the seed already carries, at their real ramp phase.
  const live = new Set(seed.checkpoint.activeFaults.map((f) => f.type));
  const plan: Mutation[] = [];
  for (let i = replayFrom; i < mutations.length; i++) {
    const m = mutations[i];
    if (m.kind === 'injectFault') {
      // W59: `live` is the running model of what is active AFTER the plan
      // built so far is applied — a replayed injection makes the fault active,
      // so it must join the set. Without this, a logged `inject` followed by a
      // logged `clear` replayed the injection but DROPPED its own clear (the
      // gate below saw an empty set), resurrecting a fault the operator had
      // just cleared.
      if (!live.has(m.fault)) {
        live.add(m.fault);
        plan.push(m);
      }
    } else if (m.kind === 'clearAllFaults') {
      // W59 (regression): this branch was gated on `live.size > 0` to avoid
      // emptying the seed's restored alarm list "for nothing". That reasoning
      // was wrong, and the gate SILENTLY DROPPED the mutation:
      //
      //   inject(RW2) → clearAllFaults → worker pushes a snapshot carrying
      //   activeFaults: [] (the fault really is cleared) → worker dies.
      //
      // The seed's `live` set is empty, so the clear was dropped and the
      // fallback twin resumed with the fault RE-RAMPING from phase 0 — the
      // exact opposite of the operator's command. Verified: RW-2 friction
      // climbed 0.011 → 0.0137 with `adcs_rw2_warn`/`adcs_rw2_critical`
      // latched and globalHealth pinned at 65 on a vehicle the operator had
      // explicitly recovered. The comment right above it ("Symmetrically, a
      // non-empty ledger proves a logged clearAllFaults postdates the frame")
      // describes the opposite test than the code implements.
      //
      // The correct rule: a `clearAllFaults` is a no-op only when the seed's
      // fault list is ALREADY empty — nothing left for it to clear. When the
      // seed carries faults, the operator's clear provably did NOT reach them
      // (they are active at the captured frame), so it MUST replay. The
      // alarm-list cost it was avoiding is not "for nothing": the seed's
      // alarms belong to a frame in which those faults were still live, so
      // they should have been cleared by the same command.
      if (live.size > 0) {
        live.clear();
        plan.push(m);
      }
    } else if (m.kind === 'acknowledgeAlarm') {
      plan.push(m); // idempotent field set
    }
  }
  return plan;
}

export interface TwinTransport {
  readonly mode: 'worker' | 'main';
  /** Register the snapshot consumer (twinStore). Returns unsubscribe. */
  onSnapshot(listener: SnapshotListener): () => void;
  startTicker(): void;
  stopTicker(): void;
  /** Push the CURRENT twin state without advancing physics (live-restore). */
  requestSnapshot(): void;
  executeCommand(cmd: string, params?: Record<string, unknown>): Promise<CommandResult>;
  injectFault(fault: string, intensity: number, params?: InjectParams): void;
  clearAllFaults(): void;
  acknowledgeAlarm(id: string): void;
  setSpacecraftModel(model: SpacecraftModel): void;
  /** Test/introspection hook: resolves after every sent call has been acked. */
  flush(): Promise<void>;
  /** Apply a pre-failover checkpoint seed before normal operation resumes. */
  applyCheckpointSeed(seed: TwinCheckpointSeedPayload): void;
  /** S4 (W56+1): export full mission state for server-side persistence. */
  exportCheckpoint(): Promise<TwinCheckpoint>;
  dispose(): void;
}

type SnapshotListener = (snap: {
  state: SatelliteState;
  alarms: AlarmItem[];
  missionStartMs: number;
  wallMs: number;
}) => void;

/**
 * K1-10 (audit 2026-09-30): per-listener isolation at the TRANSPORT boundary.
 * twinStore.notify and windowManager already isolate at their own commit level
 * (twinStore.ts:520-528), but the fan-out below sits outside both — a throw
 * from one listener aborted the whole loop, and on the worker path escaped
 * into WorkerClient's onmessage, taking the rest of the handler with it.
 */
function notifySnapshotListeners(
  listeners: Iterable<SnapshotListener>,
  snap: Parameters<SnapshotListener>[0],
): void {
  for (const l of listeners) {
    try {
      l(snap);
    } catch (e) {
      console.error('[OrbitDeck] snapshot listener failed', e);
    }
  }
}

// ── worker transport ───────────────────────────────────────────────────────

export class WorkerDeadError extends Error {
  constructor(detail: string) {
    super(`physics worker ${detail}`);
    this.name = 'WorkerDeadError';
  }
}

/**
 * Worker RPC client + snapshot receiver. On any death signal (onerror,
 * onmessageerror, RPC timeout, boot silence, liveness silence) it invokes
 * `onDead(reason)` exactly once; the owning AutoTwinTransport then fails
 * over. Pending executeCommand RPCs are re-run against the fallback.
 */
export class WorkerClient implements TwinTransport {
  readonly mode = 'worker' as const;
  readonly worker: Worker;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (r: CommandResult) => void; reject: (e: Error) => void; timer: number; method: string; args: unknown[] }
  >();
  private outstanding = new Set<number>();
  /** AUDIT P2: fire-and-forget mutations (injectFault/clearAllFaults/
   *  acknowledgeAlarm/setSpacecraftModel) are posted with a correlation id but
   *  nothing awaited the ack — so a worker that stopped REPLying while its
   *  event loop stayed alive left those ids in `outstanding` forever, and every
   *  later flush() waited on them until its own 5 s deadline killed the worker.
   *  Each unawaited id now gets its own deadline: on expiry the id is retired
   *  (so flush stops waiting on a reply that will never come) and the worker is
   *  declared dead through the normal failover path — the same signal the RPC
   *  timeout uses. A mutation ack normally lands within one tick (the worker
   *  pushes a snapshot right after every mutation), so the generous 5 s window
   *  never fires on a healthy worker. */
  private mutationAckTimers = new Map<number, number>();
  private flushWaiters = new Set<{
    ids: Set<number>;
    resolve: () => void;
    reject: (error: Error) => void;
    timer: number;
  }>();
  private snapshotListeners = new Set<SnapshotListener>();
  private dead = false;
  private onDead: (reason: string) => void;
  private bootTimer: number | null = null;
  private livenessTimer: number | null = null;
  private livenessArmed = false;
  private lastSnapshot: TwinSnapshot | null = null;
  private sawFirstSnapshot = false;

  constructor(onDead: (reason: string) => void, trackMutation: (m: Mutation) => void) {
    this.onDead = onDead;
    this.trackMutation = trackMutation;
    this.worker = new Worker(new URL('./physics.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<PhysicsWorkerResponse>) => {
      if (this.dead) return;
      // AUDIT P2: `ev.data` is untrusted at the transport boundary — a null,
      // primitive, or foreign payload (a rogue message, a serialization
      // artifact) previously reached `msg.type` and threw a TypeError inside
      // this handler, which took the rest of the turn with it. Drop it.
      const msg = ev.data as PhysicsWorkerResponse | null | undefined;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
      if (msg.type === 'snapshot') {
        // 3D-I2: postMessage ALREADY structured-cloned this message — the
        // arrays in msg.state/msg.alarms are this thread's own copy and were
        // never shared with the worker (that is structured clone's whole
        // contract), so re-cloning them here made the snapshot's state graph
        // get deep-copied twice per tick on the receiving side for nothing.
        // The one mutation hazard is internal: getLastSnapshot() feeds a seed
        // whose `state` downstream callers mutate (twinTransport.test.ts
        // empties checkpoint.activeFaults; the room path writes fsScopeIndex)
        // — TwinCheckpointSeed() re-clones right before that handoff, at the
        // exact boundary the aliasing left, instead of on every tick.
        this.lastSnapshot = {
          state: msg.state,
          alarms: msg.alarms as AlarmItem[],
          missionStartMs: msg.missionStartMs,
          wallMs: msg.wallMs,
          checkpoint: msg.checkpoint,
        };
        this.noteAlive();
        notifySnapshotListeners(this.snapshotListeners, msg);
      } else if (msg.type === 'result') {
        const p = this.pending.get(msg.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          if (msg.ok) p.resolve(msg.result as CommandResult);
          else p.reject(new Error(msg.error));
        }
        const mutationTimer = this.mutationAckTimers.get(msg.id);
        if (mutationTimer !== undefined) {
          window.clearTimeout(mutationTimer);
          this.mutationAckTimers.delete(msg.id);
        }
        if (this.outstanding.delete(msg.id)) {
          for (const waiter of this.flushWaiters) {
            if (!waiter.ids.delete(msg.id)) continue;
            if (!msg.ok || waiter.ids.size === 0) {
              clearTimeout(waiter.timer);
              this.flushWaiters.delete(waiter);
              if (msg.ok) waiter.resolve();
              else waiter.reject(new Error(msg.error));
            }
          }
        }
      }
    };
    this.worker.onerror = () => this.die('crashed (onerror)');
    this.worker.onmessageerror = () => this.die('postMessage serialization failed (onmessageerror)');
  }

  /** Every mutation is recorded so the failover twin can replay it. */
  private trackMutation: (m: Mutation) => void;

  onSnapshot(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  /** Arm the boot watchdog (called on the first startTicker). */
  armBootWatchdog(): void {
    if (this.bootTimer !== null) return;
    this.bootTimer = window.setTimeout(() => {
      if (!this.sawFirstSnapshot) this.die(`silent during boot (${WORKER_BOOT_GRACE_MS}ms, no snapshot)`);
    }, WORKER_BOOT_GRACE_MS);
  }

  private armLivenessWatchdog(): void {
    if (this.livenessTimer !== null) clearTimeout(this.livenessTimer);
    this.livenessTimer = window.setTimeout(() => {
      this.die(`liveness timeout (${WORKER_LIVENESS_TIMEOUT_MS}ms without a snapshot while ticking)`);
    }, WORKER_LIVENESS_TIMEOUT_MS);
  }

  private noteAlive(): void {
    if (!this.sawFirstSnapshot) {
      this.sawFirstSnapshot = true;
      if (this.bootTimer !== null) {
        clearTimeout(this.bootTimer);
        this.bootTimer = null;
      }
    }
    if (this.livenessTimer !== null) {
      clearTimeout(this.livenessTimer);
      this.livenessTimer = null;
    }
    // A paused worker intentionally produces no snapshots. Only arm this
    // deadline while the caller has explicitly requested ticking.
    if (this.livenessArmed) this.armLivenessWatchdog();
  }

  private die(reason: string): void {
    if (this.dead) return;
    this.dead = true;
    this.livenessArmed = false;
    if (this.bootTimer !== null) clearTimeout(this.bootTimer);
    if (this.livenessTimer !== null) clearTimeout(this.livenessTimer);
    for (const [, p] of this.pending) clearTimeout(p.timer);
    for (const [, timer] of this.mutationAckTimers) window.clearTimeout(timer);
    this.mutationAckTimers.clear();
    this.rejectFlushes(new WorkerDeadError(reason));
    this.onDead(reason);
  }

  /** Wait for calls outstanding now; later calls belong to another boundary. */
  flush(): Promise<void> {
    if (this.dead) return Promise.reject(new WorkerDeadError('disposed or unavailable'));
    if (this.outstanding.size === 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.die(`flush timeout (${WORKER_CALL_TIMEOUT_MS}ms)`);
      }, WORKER_CALL_TIMEOUT_MS);
      this.flushWaiters.add({ ids: new Set(this.outstanding), resolve, reject, timer });
    });
  }

  private rejectFlushes(error: Error): void {
    for (const waiter of this.flushWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.flushWaiters.clear();
    this.outstanding.clear();
  }

  get isDead(): boolean {
    return this.dead;
  }

  /** Last worker snapshot for failover continuity, if one was observed. */
  getLastSnapshot(): TwinSnapshot | null {
    return this.lastSnapshot;
  }

  /** Pending RPCs (method + args) for re-execution after failover. */
  drainPendingCommands() {
    const out: { id: number; method: string; args: unknown[]; resolve: (r: CommandResult) => void; reject: (e: Error) => void }[] = [];
    for (const [id, p] of this.pending) {
      out.push({ id, method: p.method, args: p.args, resolve: p.resolve, reject: p.reject });
      clearTimeout(p.timer);
    }
    this.pending.clear();
    return out;
  }

  startTicker(): void {
    this.armBootWatchdog();
    this.livenessArmed = true;
    // A resumed worker may take a task turn to deliver its first snapshot;
    // arm immediately after the initial boot grace has been satisfied.
    if (this.sawFirstSnapshot) this.armLivenessWatchdog();
    this.post({ type: 'start' });
  }

  stopTicker(): void {
    this.disarmLivenessWatchdog();
    this.post({ type: 'stop' });
  }

  /** Disarm snapshot liveness while physics is deliberately paused. */
  disarmLivenessWatchdog(): void {
    this.livenessArmed = false;
    if (this.livenessTimer !== null) {
      clearTimeout(this.livenessTimer);
      this.livenessTimer = null;
    }
  }

  requestSnapshot(): void {
    this.post({ type: 'request' });
  }

  /** Worker-side seed application is a no-op; the worker owns its live twin. */
  applyCheckpointSeed(_seed: TwinCheckpointSeedPayload): void {
    /* The worker cannot be rewound after death; AutoTwinTransport applies the
     * seed to the fresh main-thread fallback before exposing it. */
  }

  /** Generic call for result-bearing worker requests (executeCommand + checkpoint export). */
  private call<T extends CommandResult | TwinCheckpoint>(method: 'executeCommand' | 'exportCheckpoint', args: unknown[]): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.die(`RPC timeout (${method} after ${WORKER_CALL_TIMEOUT_MS}ms)`);
      }, WORKER_CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve as any, reject: reject as any, timer, method, args });
      this.post({ type: 'call', id, method, args });
    });
  }

  executeCommand(cmd: string, params?: Record<string, unknown>): Promise<CommandResult> {
    return this.call('executeCommand', [cmd, params ?? {}]);
  }

  injectFault(fault: string, intensity: number, params: InjectParams = {}): void {
    this.trackMutation({ kind: 'injectFault', fault, intensity, params: { ...params } });
    this.post({ type: 'call', id: this.nextId++, method: 'injectFault', args: [fault, intensity, params] });
  }

  clearAllFaults(): void {
    this.trackMutation({ kind: 'clearAllFaults' });
    this.post({ type: 'call', id: this.nextId++, method: 'clearAllFaults', args: [] });
  }

  acknowledgeAlarm(id: string): void {
    this.trackMutation({ kind: 'acknowledgeAlarm', id });
    this.post({ type: 'call', id: this.nextId++, method: 'acknowledgeAlarm', args: [id] });
  }

  setSpacecraftModel(model: SpacecraftModel): void {
    this.trackMutation({ kind: 'setSpacecraftModel', model });
    this.post({ type: 'call', id: this.nextId++, method: 'setSpacecraftModel', args: [model] });
  }

  /** S4 (W56+1): export full mission state for server-side persistence. */
  async exportCheckpoint(): Promise<TwinCheckpoint> {
    return this.call('exportCheckpoint', []);
  }

  dispose(): void {
    // Disposal is cancellation, not a failure signal: never spawn a fallback.
    this.dead = true;
    this.disarmLivenessWatchdog();
    this.rejectFlushes(new WorkerDeadError('disposed'));
    if (this.bootTimer !== null) clearTimeout(this.bootTimer);
    if (this.livenessTimer !== null) clearTimeout(this.livenessTimer);
    for (const [, timer] of this.mutationAckTimers) window.clearTimeout(timer);
    this.mutationAckTimers.clear();
    for (const pending of this.drainPendingCommands()) {
      pending.reject(new Error('Twin transport disposed'));
    }
    this.snapshotListeners.clear();
    try {
      this.worker.terminate();
    } catch {
      /* already gone */
    }
  }

  private post(msg: PhysicsWorkerRequest): void {
    if (!this.dead) {
      if (msg.type === 'call') {
        this.outstanding.add(msg.id);
        // AUDIT P2: a fire-and-forget mutation has no `pending` entry to carry
        // its own deadline, so give the unawaited ack one here. Result-bearing
        // calls (executeCommand/exportCheckpoint) manage their deadline in
        // call(); arming a second one would die the worker on a healthy reply.
        if (!this.pending.has(msg.id)) this.armMutationAckDeadline(msg.id);
      }
      try {
        this.worker.postMessage(msg);
      } catch {
        this.die('postMessage threw');
      }
    }
  }

  /** Retire a fire-and-forget mutation id on its deadline and fail over.
   *  See `mutationAckTimers` for why an unawaited id must not live forever. */
  private armMutationAckDeadline(id: number): void {
    this.mutationAckTimers.set(id, window.setTimeout(() => {
      this.mutationAckTimers.delete(id);
      this.outstanding.delete(id);
      this.die(`mutation ack timeout (no reply for mutation id ${id} within ${WORKER_MUTATION_ACK_TIMEOUT_MS}ms)`);
    }, WORKER_MUTATION_ACK_TIMEOUT_MS));
  }
}

// ── main-thread transport (jsdom/tests/fallback) ───────────────────────────

export class MainThreadTwinTransport implements TwinTransport {
  readonly mode = 'main' as const;
  protected twin: SatelliteDigitalTwin;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastTickWallMs = 0;
  private listeners = new Set<SnapshotListener>();

  constructor(twin?: SatelliteDigitalTwin) {
    this.twin = twin ?? new SatelliteDigitalTwin();
    this.lastTickWallMs = Date.now();
  }

  /**
   * Failover-replay plumbing ONLY (finding 4): AutoTwinTransport snapshots
   * the fallback's alarm stamps around each re-run pending command and
   * strips stamps the re-run minted from the seed-era clock. Not part of the
   * TwinTransport interface; `twin` stays protected for every other reader.
   */
  getAlarmsForReplayStrip(): AlarmItem[] {
    return this.twin.getAlarms();
  }

  setAlarmsForReplayStrip(list: AlarmItem[]): void {
    this.twin.setAlarms(list);
  }

  onSnapshot(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  startTicker(): void {
    if (!this.ticker) {
      this.lastTickWallMs = Date.now();
      this.ticker = setInterval(() => {
        // WEB-B8 clamp carried over verbatim.
        const now = Date.now();
        const dt = Math.min(1, Math.max(0, (now - this.lastTickWallMs) / 1000));
        this.lastTickWallMs = now;
        // M1 (audit A08): update() RETURNS the engine's live mutable state
        // (physicsEngine.ts:1028 `return this.state`). Emitting that reference
        // aliased every snapshot to one object — twinStore history frames all
        // mutated together and the useSyncExternalStore identity contract
        // (twinStore.ts:66 "fresh identity per tick") was broken. Advance the
        // twin, then emit getStateForRender() (physicsEngine.ts:1130): the
        // sanctioned 10 Hz render clone — fresh top-level object plus fresh
        // copies of every nested object/array the engine mutates in place
        // (attitude + ratesDegS/targetQuat/estimatedQuat, battery + cells[],
        // reactionWheels[], magnetorquers[], starTrackers[] + quaternion,
        // thermalNodes[], solarArrays[], groundStations[],
        // activeGroundStation, spaceWeather, propulsion, rf). spacecraftModel
        // is only ever REPLACED (setSpacecraftModel builds a new state),
        // never mutated, so sharing its reference is safe. Much cheaper than
        // the worker path's structuredClone and mutation-proof for every
        // render-relevant field.
        this.twin.update(dt);
        this.emit(this.twin.getStateForRender(), now);
      }, 100);
    }
  }

  stopTicker(): void {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  requestSnapshot(): void {
    this.emit(this.twin.getStateForRender(), Date.now());
  }

  async executeCommand(cmd: string, params?: Record<string, unknown>): Promise<CommandResult> {
    const result = this.twin.executeCommand(cmd, params ?? {});
    // Parity with the worker transport: push a fresh snapshot right after the
    // mutation so the store's alarms/state slices refresh immediately.
    this.emit(this.twin.getStateForRender(), Date.now());
    return result;
  }

  injectFault(fault: string, intensity: number, params: InjectParams = {}): void {
    this.twin.injectFault(fault, intensity, params);
    this.emit(this.twin.getStateForRender(), Date.now());
  }

  clearAllFaults(): void {
    this.twin.clearAllFaults();
    this.emit(this.twin.getStateForRender(), Date.now());
  }

  acknowledgeAlarm(id: string): void {
    this.twin.acknowledgeAlarm(id);
    this.emit(this.twin.getStateForRender(), Date.now());
  }

  setSpacecraftModel(model: SpacecraftModel): void {
    this.twin.setSpacecraftModel(model);
    this.emit(this.twin.getStateForRender(), Date.now());
  }

  /** Apply a pure checkpoint seed to this transport's twin. */
  applyCheckpointSeed(seed: TwinCheckpointSeedPayload): void {
    // 3D-I4 (epoch): a seed persisted before the checkpoint carried an epoch
    // (e.g. a legacy room checkpoint) still carries it at SEED level. Bridge
    // it into the checkpoint so the ENGINE restores it — the display-only
    // override this transport used to keep could not, and the next tick
    // re-derived the ground track from this twin's construction clock.
    if (seed.checkpoint.missionStartMs === undefined && typeof seed.missionStartMs === 'number') {
      seed.checkpoint.missionStartMs = seed.missionStartMs;
    }
    this.twin.restoreCheckpoint(seed.checkpoint);
    // M2 (failover parity): restoreCheckpoint clears the alarm list, and the
    // old code never fed it back, so a failover twin had NO alarms and every
    // `acknowledgeAlarm` afterward was a silent no-op — the panel could not be
    // cleared for the session. The seed already carries the deep-cloned list.
    this.twin.setAlarms(seed.alarms);
  }

  /** Apply a recorded mutation (failover replay). */
  applyMutation(m: Mutation): void {
    switch (m.kind) {
      case 'injectFault':
        this.twin.injectFault(m.fault, m.intensity, m.params);
        break;
      case 'clearAllFaults': {
        // Step-5 fix (3): a replayed clear re-runs the engine on THIS twin,
        // whose state.timestamp at replay time is the seed-era clock — the
        // engine would mint a clearedAt nobody recorded, fabricating the
        // clear's T+ (and any downstream latency). The Mutation log carries
        // no stamp: WorkerClient records the mutation BEFORE the worker mints
        // one and the worker never echoes it back, so the original
        // acknowledgedAt/clearedAt cannot be carried across without a wire
        // change. Smallest honest outcome: the TRANSITION replays (alarms do
        // clear), the replay-MINTED stamp does not — strip it so the history
        // renders '—' instead of a fabricated time. Snapshot-diff scoped:
        // only stamps the replay itself minted are removed; stamps the seed
        // already carried survive untouched.
        // Finding 1 (4d5ab5 re-review): the diff is POSITIONAL — before[i] vs
        // after[i]. Engine clears preserve list order and length (they only
        // flip flags in place), so position identifies the lifecycle exactly.
        // The pre-fix Map keyed by alarm id collapsed several lifecycles of
        // one id to a single (oldest) entry, so a replay-minted clearedAt on
        // the NEWEST lifecycle survived the strip.
        const beforeCleared = this.twin.getAlarms().map((a) => a.clearedAt);
        this.twin.clearAllFaults();
        // setAlarms deep-clones, so write the stripped list back explicitly:
        // a bare mutation of the getAlarms() clone would not reach the engine.
        this.twin.setAlarms(
          this.twin.getAlarms().map((a, i) => {
            if (a.clearedAt !== undefined && beforeCleared[i] === undefined) {
              const { clearedAt: _drop, ...rest } = a;
              return rest;
            }
            return a;
          }),
        );
        break;
      }
      case 'acknowledgeAlarm': {
        // Step-5 fix (3), ack half — same reasoning as clearAllFaults above:
        // the replayed ack would mint acknowledgedAt from the fallback twin's
        // seed-era clock, silently understating ack latency. Replay the ack,
        // strip the replay-minted stamp (seed-carried stamps survive).
        // Finding 2 (4d5ab5 re-review): strip POSITIONALLY. The engine acks
        // the first entry WITH THIS ID iff it is unacknowledged
        // (physicsEngine.acknowledgeAlarm uses find(a => a.id === id) and
        // checks only !acknowledged — no cleared guard), and never reorders
        // the list, so the acked slot is the first pre-replay entry with
        // this id. The pre-fix strip keyed `before` by that first match but
        // applied the strip to EVERY same-id entry, deleting genuine seed
        // acknowledgedAt stamps from older lifecycles.
        const beforeList = this.twin.getAlarms();
        const ackIndex = beforeList.findIndex((a) => a.id === m.id);
        this.twin.acknowledgeAlarm(m.id);
        this.twin.setAlarms(
          this.twin.getAlarms().map((a, i) => {
            if (
              i === ackIndex &&
              !beforeList[i]?.acknowledged &&
              a.acknowledgedAt !== undefined &&
              beforeList[i]?.acknowledgedAt === undefined
            ) {
              const { acknowledgedAt: _drop, ...rest } = a;
              return rest;
            }
            return a;
          }),
        );
        break;
      }
      case 'setSpacecraftModel':
        this.twin.setSpacecraftModel(m.model);
        break;
    }
  }

  /** S4 (W56+1): export full mission state for server-side persistence. */
  async exportCheckpoint(): Promise<TwinCheckpoint> {
    return this.twin.exportCheckpoint();
  }

  async flush(): Promise<void> {
    /* synchronous transport — nothing in flight */
  }

  dispose(): void {
    this.stopTicker();
    this.twin.destroy();
    this.listeners.clear();
    // Same contract as AutoTwinTransport.dispose(): a disposed transport must
    // not be handed out again. On this (fallback) path the singleton IS this
    // object, so nothing else can clear it — without this line,
    // getTwinTransport() keeps returning the destroyed twin and the console
    // stays dark after a StrictMode teardown, exactly as it did on the worker
    // path before 911946fb.
    if (instance === this) instance = null;
  }

  protected emit(state: SatelliteState, wallMs: number): void {
    const msg = {
      state,
      alarms: this.twin.getAlarms(),
      // 3D-I4 (epoch): the engine's OWN epoch, which restoreCheckpoint now
      // restores from the checkpoint. The old `missionStartMsOverride` here
      // was display-only — it made the snapshot agree with the worker while
      // the physics kept deriving its ground track from this twin's
      // construction clock, i.e. it HID the failover epoch teleport instead
      // of preventing it. Every failover seed carries the epoch inside the
      // checkpoint (TwinCheckpointSeed), and legacy seed-level epochs are
      // bridged in applyCheckpointSeed, so there is nothing left to override.
      missionStartMs: this.twin.getMissionStartMs(),
      wallMs,
    };
    notifySnapshotListeners(this.listeners, msg);
  }
}

// ── auto transport: worker with transparent main-thread failover ───────────

/**
 * Default transport. Starts the worker; on ANY death signal swaps the
 * implementation for a main-thread twin, replays the boot-window mutations
 * (fault injections, acks, model switches) and re-runs pending commands, so
 * the console degrades to the pre-ENH-03 architecture instead of freezing.
 */
export class AutoTwinTransport implements TwinTransport {
  private impl: TwinTransport;
  private implMode: 'worker' | 'main';
  private mutations: Mutation[] = [];
  /** N3 (audit A08): count of mutations replayed at the last failover; -1
   *  while still on the worker (the live list length is reported instead). */
  private mutationsReplayed = -1;
  /** M8: cumulative count of mutations EVICTED by MUTATIONS_CAP. When non-zero
   *  a failover replayed only the most recent window and silently lost older
   *  mutations — this surfaced that loss instead of hiding it. */
  private mutationsDropped = 0;
  /** N3 (audit A08): bound the worker-window mutation log. A long-lived
   *  worker session under heavy fault drilling would otherwise grow it
   *  without limit; oldest entries fall off (same policy as the store's
   *  mission journal), so a late failover degrades to replaying the most
   *  recent MUTATIONS_CAP mutations instead of leaking unboundedly. */
  private static readonly MUTATIONS_CAP = 500;
  private recordMutation = (m: Mutation): void => {
    this.mutations.push(m);
    if (this.mutations.length > AutoTwinTransport.MUTATIONS_CAP) {
      // M8: dropping recent-window mutations is a data loss, not just a bound.
      // Count the eviction so the failover path can report it, and reset the
      // tally when the list is consumed so it reports per-window, not forever.
      const excess = this.mutations.length - AutoTwinTransport.MUTATIONS_CAP;
      this.mutationsDropped += excess;
      this.mutations = this.mutations.slice(-AutoTwinTransport.MUTATIONS_CAP);
    }
  };
  private listeners = new Set<SnapshotListener>();
  private tickerWanted = false;

  constructor(startWithWorker: boolean) {
    let client: WorkerClient | null = null;
    if (startWithWorker) {
      // Construction can throw (CSP blocking workers, exotic embedders) — that
      // is a spawn failure and must degrade, not crash the console.
      try {
        client = new WorkerClient((reason) => this.failover(reason), (m) => this.recordMutation(m));
      } catch (e) {
        console.warn(
          `[OrbitDeck] physics worker spawn failed (${e instanceof Error ? e.message : String(e)}) — using the main-thread twin.`
        );
        client = null;
      }
    }
    if (client) {
      this.implMode = 'worker';
      this.impl = client;
      // Forward snapshots through to the outer listeners.
      client.onSnapshot((snap) => {
        notifySnapshotListeners(this.listeners, snap);
      });
    } else {
      this.implMode = 'main';
      const fallback = new MainThreadTwinTransport();
      this.impl = fallback;
      fallback.onSnapshot((snap) => {
        notifySnapshotListeners(this.listeners, snap);
      });
    }
  }

  get mode(): 'worker' | 'main' {
    return this.implMode;
  }

  get failoverReason(): string | null {
    return this.failoverReasonValue;
  }
  private failoverReasonValue: string | null = null;

  get activeImpl(): TwinTransport {
    return this.impl;
  }

  /** Failover bookkeeping for tests: mutations recorded while on the worker;
   *  after a failover the replayed count (N3 clears the live list post-replay). */
  get replayedMutationCount(): number {
    return this.mutationsReplayed >= 0 ? this.mutationsReplayed : this.mutations.length;
  }

  /** M8: how many mutations were EVICTED by MUTATIONS_CAP while on the worker.
   *  A non-zero value means a failover could not replay the full history — the
   *  oldest mutations are gone for good and the replayed state is incomplete. */
  get droppedMutationCount(): number {
    return this.mutationsDropped;
  }

  onSnapshot(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private failover(reason: string): void {
    if (this.implMode === 'main') return; // already failed over
    this.failoverReasonValue = reason;
    console.warn(`[OrbitDeck] physics worker unavailable (${reason}) — failing over to the main-thread twin.`);
    const client = this.impl as unknown as WorkerClient;
    const lastSnapshot = client.getLastSnapshot();
    const pending = client.drainPendingCommands();
    client.dispose();

    const fallback = new MainThreadTwinTransport();
    const seed = lastSnapshot ? TwinCheckpointSeed(lastSnapshot) : null;
    if (seed) fallback.applyCheckpointSeed(seed);
    this.impl = fallback;
    this.implMode = 'main';
    // N1 (audit A08): register the snapshot forwarder BEFORE the replay
    // loops. MainThreadTwinTransport.executeCommand emits its post-mutation
    // snapshot synchronously inside its async body, so with the old ordering
    // (register after the loops) every replayed command's snapshot was
    // dropped — the replay window's state changes never reached consumers.
    // Registering first keeps them in the stream.
    fallback.onSnapshot((snap) => {
      notifySnapshotListeners(this.listeners, snap);
    });
    // Replay the mutation history recorded by the dead worker's client, then
    // re-run commands that were awaiting a result (best effort).
    for (const m of planFailoverReplay(this.mutations, seed)) fallback.applyMutation(m);
    // N3 (audit A08): the replay list is single-use — record the replayed
    // count for introspection, then release the array (bounded memory; the
    // fallback twin is the live source from here on).
    this.mutationsReplayed = this.mutations.length;
    this.mutations = [];
    for (const cmd of pending) {
      // Finding 4 (4d5ab5 re-review): a re-run command can internally clear
      // faults (ADCS_SWITCH_WHEEL_SPARE, EPS_ISOLATE_BATTERY_CELL, …) and the
      // fallback engine mints clearedAt from its seed-era clock — the same
      // fabrication the mutation replay strips above. Wrap each re-run in
      // the same snapshot-diff strip, aligned by (id, raise-timestamp)
      // occurrence: the n-th same-id entry carrying a given raise stamp in
      // `after` corresponds to the n-th such entry in `before`. Occurrence
      // alignment (not raw index) because a re-run command may addAlarm new
      // entries (unshifted to the head), shifting every pre-existing entry's
      // index; entries with no `before` counterpart are the command's own
      // fresh raises and keep whatever the command minted on them.
      const beforeAlarms = fallback.getAlarmsForReplayStrip();
      void fallback.executeCommand(
        cmd.args[0] as string, cmd.args[1] as Record<string, unknown>
      ).then((result) => {
        const after = fallback.getAlarmsForReplayStrip();
        const seen = new Map<string, number>();
        const stripped = after.map((a) => {
          const key = `${a.id} ${a.timestamp}`;
          const n = seen.get(key) ?? 0;
          seen.set(key, n + 1);
          const prev = beforeAlarms.filter((b) => b.id === a.id && b.timestamp === a.timestamp)[n];
          if (!prev) return a;
          let next = a;
          if (a.clearedAt !== undefined && prev.clearedAt === undefined) {
            const { clearedAt: _drop, ...rest } = next;
            next = rest;
          }
          if (next.acknowledgedAt !== undefined && prev.acknowledgedAt === undefined) {
            const { acknowledgedAt: _drop2, ...rest } = next;
            next = rest;
          }
          return next;
        });
        if (stripped.some((a, i) => a !== after[i])) fallback.setAlarmsForReplayStrip(stripped);
        cmd.resolve(result);
      }, cmd.reject);
    }
    if (this.tickerWanted) fallback.startTicker();
    // One immediate snapshot so consumers re-sync from the fallback twin now.
    fallback.requestSnapshot();
  }

  startTicker(): void {
    this.tickerWanted = true;
    this.impl.startTicker();
  }

  stopTicker(): void {
    this.tickerWanted = false;
    this.impl.stopTicker();
  }

  requestSnapshot(): void {
    this.impl.requestSnapshot();
  }

  applyCheckpointSeed(seed: TwinCheckpointSeedPayload): void {
    this.impl.applyCheckpointSeed(seed);
  }

  executeCommand(cmd: string, params?: Record<string, unknown>): Promise<CommandResult> {
    return this.impl.executeCommand(cmd, params);
  }

  injectFault(fault: string, intensity: number, params: InjectParams = {}): void {
    this.impl.injectFault(fault, intensity, params);
  }

  clearAllFaults(): void {
    this.impl.clearAllFaults();
  }

  acknowledgeAlarm(id: string): void {
    this.impl.acknowledgeAlarm(id);
  }

  setSpacecraftModel(model: SpacecraftModel): void {
    this.impl.setSpacecraftModel(model);
  }

  /** S4 (W56+1): export full mission state for server-side persistence. */
  async exportCheckpoint(): Promise<TwinCheckpoint> {
    return this.impl.exportCheckpoint();
  }

  async flush(): Promise<void> {
    await this.impl.flush();
  }

  dispose(): void {
    this.impl.dispose();
    // THE SINGLETON MUST FORGET A DISPOSED TRANSPORT.
    //
    // `getTwinTransport()` creates an instance only when `instance` is null.
    // Until this line, disposal killed the transport but left it cached, so the
    // next `getTwinTransport()` — and therefore the next `startTicker()` —
    // handed back the SAME dead object. Every `post()` then hit `if (!this.dead)`
    // and silently dropped, which is why the console reported "CONSOLE LIVE —
    // DATA 1 HZ" with zero readings.
    //
    // React StrictMode makes this fatal rather than rare: App's teardown effect
    // runs its cleanup immediately after the first mount, disposing the
    // singleton, and the second mount reuses the corpse. The App comment claimed
    // "the singleton is only dead until the next getTwinTransport() call, which
    // rebuilds it" — that claim was false, and this is the line that makes it
    // true. Nulling here means the next call constructs a fresh transport.
    instance = null;
  }
}

// ── selection ───────────────────────────────────────────────────────────────

let instance: TwinTransport | null = null;

/** Environment override: VITE_TWIN_TRANSPORT=main forces the fallback. */
function workerSupported(): boolean {
  if (typeof Worker === 'undefined') return false;
  try {
    const env = (import.meta as unknown as { env?: Record<string, string> }).env;
    if (env?.VITE_TWIN_TRANSPORT === 'main') return false;
  } catch {
    /* non-vite environment — ignore */
  }
  return true;
}

export function getTwinTransport(): TwinTransport {
  if (!instance) {
    instance = workerSupported() ? new AutoTwinTransport(true) : new MainThreadTwinTransport();
  }
  return instance;
}

/** Test-only: reset the singleton (each test gets a fresh transport). */
export function __resetTwinTransport(): void {
  instance?.dispose();
  instance = null;
}

export type { PhysicsWorkerRequest, PhysicsWorkerResponse };
