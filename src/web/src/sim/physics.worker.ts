/**
 * ENH-03 (2026-09-09): physics Web Worker — the twin's tick loop moves OFF
 * the main thread.
 *
 * Why: useSatelliteState's dt-clamp comment documents the failure mode — the
 * 100 ms interval fires late under main-thread load (3D render spikes, GC),
 * and the clamp distorted the mission clock. Tab throttling compounded it.
 * Here the worker owns the SatelliteDigitalTwin and its ticker; the main
 * thread only consumes 10 Hz snapshots and issues RPCs.
 *
 * Protocol (all messages plain objects; SatelliteState is structured-clone
 * safe — plain objects/arrays/numbers):
 *   → { type: 'start' }                       begin the 100 ms ticker
 *   → { type: 'stop' }                        halt the ticker
 *   → { type: 'request' }                     push current state without advancing physics
 *   → { type: 'call', id, method, args }      RPC; reply { type: 'result', id, ok, result? , error? }
 *   ← { type: 'snapshot', state, alarms, missionStartMs, wallMs }   every tick
 *
 * Methods: executeCommand, injectFault, clearAllFaults, acknowledgeAlarm,
 * setSpacecraftModel.
 *
 * jsdom/tests never spawn this module (the transport feature-detects Worker);
 * the determinism suites run against SatelliteDigitalTwin directly and are
 * unaffected.
 */

import { SatelliteDigitalTwin } from './physicsEngine';
import { runCounterfactual, type CounterfactualRequest, type BranchResult } from './branchSimulator';
import { flightTestScenario, type FlightTestScenario, type FlightTestReport, type FlightTestConfig } from './packFlightTest';
import type { SatelliteState, AlarmItem, SpacecraftModel, InjectParams } from '../types/satellite';

export type PhysicsWorkerRequest =
  | { type: 'start' }
  | { type: 'stop' }
  | { type: 'request' }
  | {
      type: 'call';
      id: number;
      method:
        | 'executeCommand'
        | 'injectFault'
        | 'clearAllFaults'
        | 'acknowledgeAlarm'
        | 'setSpacecraftModel'
        | 'exportCheckpoint'; // S4 (W56+1): export mission state for server persistence
      args: unknown[];
    }
  // ADV-01: counterfactual branch run. A ONE-OFF worker instance is spawned
  // per debrief run so the simulation (hundreds of twin ticks + module
  // compilation on first run) never blocks the live twin's worker or the
  // main thread.
  | { type: 'branch'; id: number; request: CounterfactualRequest }
  // ADV-06: physics-grounded pack validation — a one-off worker run.
  // A11 MINOR-9: the FULL FlightTestConfig (incl. spacecraftModel) now crosses the
  // worker boundary — the model under test must be the model that was requested.
  | { type: 'flightTest'; id: number; scenario: FlightTestScenario; config: FlightTestConfig };

export type PhysicsWorkerResponse =
  | {
      type: 'snapshot';
      state: SatelliteState;
      alarms: AlarmItem[];
      missionStartMs: number;
      wallMs: number;
      checkpoint: ReturnType<SatelliteDigitalTwin['exportCheckpoint']>;
    }
  | { type: 'result'; id: number; ok: true; result: unknown }
  | { type: 'result'; id: number; ok: false; error: string };

const TICK_MS = 100;

const ctx = self as unknown as DedicatedWorkerGlobalScope;

let twin: SatelliteDigitalTwin | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
let lastTickWallMs = 0;

function ensureTwin(): SatelliteDigitalTwin {
  if (!twin) {
    twin = new SatelliteDigitalTwin();
    lastTickWallMs = Date.now();
  }
  return twin;
}

function tick(): void {
  const t = ensureTwin();
  // WEB-B8 clamp carried over verbatim from the main-thread loop.
  const now = Date.now();
  const dt = Math.min(1, Math.max(0, (now - lastTickWallMs) / 1000));
  lastTickWallMs = now;
  const state = t.update(dt);
  // 3D-I2: ONE state copy per tick. This message used to carry THREE deep
  // copies of the same state graph: `checkpoint: t.exportCheckpoint()`
  // structured-cloned this.state (physicsEngine.ts exportCheckpoint), and
  // postMessage then cloned BOTH `state` (the live ref) and the already-
  // distinct `checkpoint.state`. Handing the checkpoint the SAME reference
  // the snapshot carries means postMessage's single structured clone clones
  // the graph once and preserves the shared reference — the main thread
  // receives one safe copy shared by `snap.state` and `snap.checkpoint.state`
  // (structured clone semantics; the worker's live state is unreachable from
  // there by construction). The standalone deep clone stays on the explicit
  // exportCheckpoint RPC, whose result is held past the tick and must not
  // alias. Alarms: getAlarmsRef() is the live array for the same reason.
  const msg: PhysicsWorkerResponse = {
    type: 'snapshot',
    state,
    alarms: t.getAlarmsRef() as AlarmItem[],
    missionStartMs: t.getMissionStartMs(),
    wallMs: now,
    checkpoint: t.exportCheckpointForPostMessage(),
  };
  ctx.postMessage(msg);
}

/** Push the current state WITHOUT advancing physics (live-restore path). */
function pushCurrentSnapshot(): void {
  const t = ensureTwin();
  // Same reference discipline as tick(): one wire clone; the checkpoint shares
  // the snapshot's state reference (3D-I2).
  ctx.postMessage({
    type: 'snapshot',
    state: t.getStateRef(),
    alarms: t.getAlarmsRef() as AlarmItem[],
    missionStartMs: t.getMissionStartMs(),
    wallMs: Date.now(),
    checkpoint: t.exportCheckpointForPostMessage(),
  } satisfies PhysicsWorkerResponse);
}

function handleCall(id: number, method: string, args: unknown[]): void {
  const t = ensureTwin();
  try {
    let result: unknown;
    switch (method) {
      case 'executeCommand':
        result = t.executeCommand(args[0] as string, (args[1] as Record<string, unknown>) ?? {});
        break;
      case 'injectFault':
        t.injectFault(
          args[0] as string,
          args[1] as number,
          (args[2] as InjectParams | undefined) ?? {},
        );
        result = null;
        break;
      case 'clearAllFaults':
        t.clearAllFaults();
        result = null;
        break;
      case 'acknowledgeAlarm':
        t.acknowledgeAlarm(args[0] as string);
        result = null;
        break;
      case 'setSpacecraftModel':
        t.setSpacecraftModel(args[0] as SpacecraftModel);
        result = null;
        break;
      case 'exportCheckpoint': // S4 (W56+1): export mission state for server persistence
        result = t.exportCheckpoint();
        break;
      default:
        throw new Error(`physics.worker: unknown method '${method}'`);
    }
    ctx.postMessage({ type: 'result', id, ok: true, result } satisfies PhysicsWorkerResponse);
    // M1 (parity): push a fresh snapshot right after every successful mutation
    // so the store's alarms/state slices refresh immediately — WITHOUT advancing
    // physics. The old `tick()` ran `t.update(dt)` here, so a mutation on the
    // worker path advanced `tickIndex` and `missionTimeSeconds` once more than
    // the same mutation on the main-thread path (MainThreadTwinTransport
    // `executeCommand` just emits). The two transports therefore drifted by one
    // timestep per commanded mutation, and a failover resumed from a different
    // point than the recording being replayed. `pushCurrentSnapshot` is the
    // live-restore path that posts state with no `update()`.
    pushCurrentSnapshot();
  } catch (e) {
    ctx.postMessage({
      type: 'result',
      id,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    } satisfies PhysicsWorkerResponse);
  }
}

ctx.onmessage = (ev: MessageEvent<PhysicsWorkerRequest>) => {
  // AUDIT P2: `ev.data` is caller-controlled at the worker's trust boundary —
  // a null/undefined or non-protocol payload (a rogue postMessage, a future
  // caller passing a transfer list wrong) previously hit `msg.type` and threw
  // a TypeError inside the handler, silently killing that turn with no reply.
  // A malformed message is dropped, not crashed on; well-formed requests are
  // unaffected.
  const msg = ev.data as PhysicsWorkerRequest | null | undefined;
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
  if (msg.type === 'start') {
    ensureTwin();
    if (!ticker) {
      lastTickWallMs = Date.now();
      ticker = setInterval(tick, TICK_MS);
    }
  } else if (msg.type === 'stop') {
    if (ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  } else if (msg.type === 'request') {
    pushCurrentSnapshot();
  } else if (msg.type === 'call') {
    handleCall(msg.id, msg.method, msg.args);
  } else if (msg.type === 'branch') {
    try {
      const result: BranchResult = runCounterfactual(msg.request);
      ctx.postMessage({ type: 'result', id: msg.id, ok: true, result } satisfies PhysicsWorkerResponse);
    } catch (e) {
      ctx.postMessage({
        type: 'result',
        id: msg.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      } satisfies PhysicsWorkerResponse);
    }
  } else if (msg.type === 'flightTest') {
    try {
      const result: FlightTestReport = flightTestScenario(msg.scenario, {
        missionStartMs: msg.config.missionStartMs,
        tickSeconds: msg.config.tickSeconds,
        maxSimSeconds: msg.config.maxSimSeconds,
        // A11 MINOR-9: honor the requested model under test (plain serializable record).
        spacecraftModel: msg.config.spacecraftModel,
      });
      ctx.postMessage({ type: 'result', id: msg.id, ok: true, result } satisfies PhysicsWorkerResponse);
    } catch (e) {
      ctx.postMessage({
        type: 'result',
        id: msg.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      } satisfies PhysicsWorkerResponse);
    }
  }
};
