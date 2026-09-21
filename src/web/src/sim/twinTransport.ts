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

import type { SatelliteState, AlarmItem, SpacecraftModel } from '../types/satellite';
import { SatelliteDigitalTwin } from './physicsEngine';
import type { PhysicsWorkerRequest, PhysicsWorkerResponse } from './physics.worker';

export interface CommandResult {
  success: boolean;
  message: string;
}

const WORKER_CALL_TIMEOUT_MS = 5000;
/** Worker-boot grace: if no snapshot arrives within this window after the
 *  first startTicker, the worker is presumed dead and we fail over. Generous
 *  enough for dev-mode dependency optimization of the worker graph. */
const WORKER_BOOT_GRACE_MS = 8000;
/** Steady-state watchdog: snapshots arrive at 10 Hz while ticking; if none
 *  for this long the worker is presumed dead. */
const WORKER_LIVENESS_TIMEOUT_MS = 3000;

type Mutation =
  | { kind: 'injectFault'; fault: string; intensity: number }
  | { kind: 'clearAllFaults' }
  | { kind: 'acknowledgeAlarm'; id: string }
  | { kind: 'setSpacecraftModel'; model: SpacecraftModel };

export interface TwinTransport {
  readonly mode: 'worker' | 'main';
  /** Register the snapshot consumer (twinStore). Returns unsubscribe. */
  onSnapshot(listener: SnapshotListener): () => void;
  startTicker(): void;
  stopTicker(): void;
  /** Push the CURRENT twin state without advancing physics (live-restore). */
  requestSnapshot(): void;
  executeCommand(cmd: string, params?: Record<string, unknown>): Promise<CommandResult>;
  injectFault(fault: string, intensity: number): void;
  clearAllFaults(): void;
  acknowledgeAlarm(id: string): void;
  setSpacecraftModel(model: SpacecraftModel): void;
  /** Test/introspection hook: resolves after every sent call has been acked. */
  flush(): Promise<void>;
  dispose(): void;
}

type SnapshotListener = (snap: {
  state: SatelliteState;
  alarms: AlarmItem[];
  missionStartMs: number;
  wallMs: number;
}) => void;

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
  private sawFirstSnapshot = false;

  constructor(onDead: (reason: string) => void, trackMutation: (m: Mutation) => void) {
    this.onDead = onDead;
    this.trackMutation = trackMutation;
    this.worker = new Worker(new URL('./physics.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<PhysicsWorkerResponse>) => {
      if (this.dead) return;
      const msg = ev.data;
      if (msg.type === 'snapshot') {
        this.noteAlive();
        for (const l of this.snapshotListeners) l(msg);
      } else if (msg.type === 'result') {
        const p = this.pending.get(msg.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          if (msg.ok) p.resolve(msg.result as CommandResult);
          else p.reject(new Error(msg.error));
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
    }
    // Re-arm the steady-state watchdog; cleared by dispose().
    this.livenessTimer = window.setTimeout(() => {
      this.die(`liveness timeout (${WORKER_LIVENESS_TIMEOUT_MS}ms without a snapshot while ticking)`);
    }, WORKER_LIVENESS_TIMEOUT_MS);
  }

  private die(reason: string): void {
    if (this.dead) return;
    this.dead = true;
    if (this.bootTimer !== null) clearTimeout(this.bootTimer);
    if (this.livenessTimer !== null) clearTimeout(this.livenessTimer);
    for (const [, p] of this.pending) clearTimeout(p.timer);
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
    this.post({ type: 'start' });
  }

  stopTicker(): void {
    this.post({ type: 'stop' });
  }

  requestSnapshot(): void {
    this.post({ type: 'request' });
  }

  executeCommand(cmd: string, params?: Record<string, unknown>): Promise<CommandResult> {
    return this.call('executeCommand', [cmd, params ?? {}]);
  }

  private call(method: 'executeCommand', args: unknown[]): Promise<CommandResult> {
    const id = this.nextId++;
    return new Promise<CommandResult>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        // Keep the resolver with the command until failover transfers ownership.
        this.die(`RPC timeout (${method} after ${WORKER_CALL_TIMEOUT_MS}ms)`);
      }, WORKER_CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer, method, args });
      this.post({ type: 'call', id, method, args });
    });
  }

  injectFault(fault: string, intensity: number): void {
    this.trackMutation({ kind: 'injectFault', fault, intensity });
    this.post({ type: 'call', id: this.nextId++, method: 'injectFault', args: [fault, intensity] });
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

  dispose(): void {
    // Disposal is cancellation, not a failure signal: never spawn a fallback.
    this.dead = true;
    this.rejectFlushes(new WorkerDeadError('disposed'));
    if (this.bootTimer !== null) clearTimeout(this.bootTimer);
    if (this.livenessTimer !== null) clearTimeout(this.livenessTimer);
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
      if (msg.type === 'call') this.outstanding.add(msg.id);
      try {
        this.worker.postMessage(msg);
      } catch {
        this.die('postMessage threw');
      }
    }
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

  injectFault(fault: string, intensity: number): void {
    this.twin.injectFault(fault, intensity);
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

  /** Apply a recorded mutation (failover replay). */
  applyMutation(m: Mutation): void {
    switch (m.kind) {
      case 'injectFault':
        this.twin.injectFault(m.fault, m.intensity);
        break;
      case 'clearAllFaults':
        this.twin.clearAllFaults();
        break;
      case 'acknowledgeAlarm':
        this.twin.acknowledgeAlarm(m.id);
        break;
      case 'setSpacecraftModel':
        this.twin.setSpacecraftModel(m.model);
        break;
    }
  }

  async flush(): Promise<void> {
    /* synchronous transport — nothing in flight */
  }

  dispose(): void {
    this.stopTicker();
    this.twin.destroy();
    this.listeners.clear();
  }

  protected emit(state: SatelliteState, wallMs: number): void {
    const msg = {
      state,
      alarms: this.twin.getAlarms(),
      missionStartMs: this.twin.getMissionStartMs(),
      wallMs,
    };
    for (const l of this.listeners) l(msg);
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
  /** N3 (audit A08): bound the worker-window mutation log. A long-lived
   *  worker session under heavy fault drilling would otherwise grow it
   *  without limit; oldest entries fall off (same policy as the store's
   *  mission journal), so a late failover degrades to replaying the most
   *  recent MUTATIONS_CAP mutations instead of leaking unboundedly. */
  private static readonly MUTATIONS_CAP = 500;
  private recordMutation = (m: Mutation): void => {
    this.mutations.push(m);
    if (this.mutations.length > AutoTwinTransport.MUTATIONS_CAP) {
      this.mutations = this.mutations.slice(this.mutations.length - AutoTwinTransport.MUTATIONS_CAP);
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
        for (const l of this.listeners) l(snap);
      });
    } else {
      this.implMode = 'main';
      const fallback = new MainThreadTwinTransport();
      this.impl = fallback;
      fallback.onSnapshot((snap) => {
        for (const l of this.listeners) l(snap);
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

  onSnapshot(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private failover(reason: string): void {
    if (this.implMode === 'main') return; // already failed over
    this.failoverReasonValue = reason;
    console.warn(`[OrbitDeck] physics worker unavailable (${reason}) — failing over to the main-thread twin.`);
    const client = this.impl as unknown as WorkerClient;
    const pending = client.drainPendingCommands();
    client.dispose();

    const fallback = new MainThreadTwinTransport();
    this.impl = fallback;
    this.implMode = 'main';
    // N1 (audit A08): register the snapshot forwarder BEFORE the replay
    // loops. MainThreadTwinTransport.executeCommand emits its post-mutation
    // snapshot synchronously inside its async body, so with the old ordering
    // (register after the loops) every replayed command's snapshot was
    // dropped — the replay window's state changes never reached consumers.
    // Registering first keeps them in the stream.
    fallback.onSnapshot((snap) => {
      for (const l of this.listeners) l(snap);
    });
    // Replay the mutation history recorded by the dead worker's client, then
    // re-run commands that were awaiting a result (best effort).
    for (const m of this.mutations) fallback.applyMutation(m);
    // N3 (audit A08): the replay list is single-use — record the replayed
    // count for introspection, then release the array (bounded memory; the
    // fallback twin is the live source from here on).
    this.mutationsReplayed = this.mutations.length;
    this.mutations = [];
    for (const cmd of pending) {
      void fallback.executeCommand(
        cmd.args[0] as string, cmd.args[1] as Record<string, unknown>
      ).then(cmd.resolve, cmd.reject);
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

  executeCommand(cmd: string, params?: Record<string, unknown>): Promise<CommandResult> {
    return this.impl.executeCommand(cmd, params);
  }

  injectFault(fault: string, intensity: number): void {
    this.impl.injectFault(fault, intensity);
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

  async flush(): Promise<void> {
    await this.impl.flush();
  }

  dispose(): void {
    this.impl.dispose();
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
