/**
 * 3D-I2 (Medium, P2): the physics tick path performed a TRIPLE state clone per
 * tick. Three independent deep copies of the same state graph left the engine
 * on EVERY worker tick, at 10 Hz:
 *
 *   1. physics.worker.ts:109  `checkpoint: t.exportCheckpoint()`
 *        → physicsEngine.ts:1797 `structuredClone(this.state)`
 *   2. postMessage(msg)       structured-clones `msg.state` (the live ref)
 *   3. postMessage(msg)       structured-clones `msg.checkpoint.state`, which
 *        exportCheckpoint had already made a DISTINCT object — so the wire
 *        clone walks the same graph a second time
 *
 * The fix reduces this to ONE copy per tick — the postMessage wire clone at
 * the transport boundary — by handing the checkpoint the SAME state reference
 * as the snapshot: structured clone preserves internal references, so the
 * wire serialises the state graph once and both fields share the clone.
 *
 * Evidence pinning this file provides:
 *   - RED-FIRST: the clone budget itself (3 pre-fix, 1 post-fix), counted the
 *     way the production boundary actually behaves — an in-worker spy on
 *     structuredClone plus a structuredClone of the captured wire message
 *     (exactly what postMessage does) counting distinct state objects.
 *   - Snapshot immutability: mutating a delivered snapshot (render or wire)
 *     must not corrupt the next tick.
 *   - Checkpoint freshness: sharing the reference must NOT make the checkpoint
 *     stale — every tick still carries current metadata, and a wire-cloned
 *     snapshot still seeds a failover twin exactly.
 *   - Determinism: two twins, same inputs, identical hashes; and two workers,
 *     same message sequence, byte-identical snapshots (the changed path).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadWorker, workerUrl, type LoadedWorker } from '../../tests/helpers/workerHarness';
import { SatelliteDigitalTwin, type TwinCheckpoint } from './physicsEngine';
import { MainThreadTwinTransport, buildTwinCheckpointSeed } from './twinTransport';
import type { SatelliteState, AlarmItem } from '../types/satellite';

const PARITY_EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const DT = 0.1;

type SnapshotMsg = {
  type: 'snapshot';
  state: SatelliteState;
  alarms: AlarmItem[];
  missionStartMs: number;
  wallMs: number;
  checkpoint: TwinCheckpoint;
};

let worker: LoadedWorker;
const extraWorkers: LoadedWorker[] = [];

async function loadTwinWorker(): Promise<LoadedWorker> {
  const w = await loadWorker(workerUrl('sim/physics.worker'));
  extraWorkers.push(w);
  return w;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
  // The worker's twin is constructed with live feeds enabled; a pending fetch
  // keeps the poller out of the tick stream so the only clones counted are the
  // tick path's own.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  worker = await loadTwinWorker();
});

afterEach(() => {
  for (const w of extraWorkers) w.send({ type: 'stop' });
  extraWorkers.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Local FNV-1a over doubles — same primitive the parity suite hashes with. */
function fnv1a64(values: number[]): string {
  let h = 14695981039346656037n;
  const PRIME = 1099511628211n;
  const MASK = 0xffffffffffffffffn;
  const view = new DataView(new ArrayBuffer(8));
  for (const d of values) {
    view.setFloat64(0, d, true);
    for (let b = 0; b < 8; b++) {
      h ^= BigInt(view.getUint8(b));
      h = (h * PRIME) & MASK;
    }
  }
  return h.toString(16);
}

describe('3D-I2: one state copy per worker tick', () => {
  it('RED-FIRST: a tick performs exactly ONE deep copy of the state graph (was 3)', async () => {
    worker.send({ type: 'start' });
    expect(worker.ofType('snapshot')).toHaveLength(0);

    // Count the engine-side clones the tick itself makes. Pre-fix this is 1 —
    // exportCheckpoint()'s structuredClone(this.state) (physicsEngine.ts:1797,
    // reached from physics.worker.ts:109). Post-fix it must be 0: the engine
    // hands its internal state and the checkpoint shares that one reference.
    const cloneSpy = vi.spyOn(globalThis, 'structuredClone');
    let engineCopies = -1;
    try {
      await vi.advanceTimersByTimeAsync(100); // exactly one 10 Hz tick
      engineCopies = cloneSpy.mock.calls.length; // read BEFORE restore clears the call log
    } finally {
      cloneSpy.mockRestore();
    }

    expect(worker.ofType('snapshot')).toHaveLength(1);
    const msg = worker.last<SnapshotMsg>();
    expect(msg.type).toBe('snapshot');

    // Count what postMessage itself would copy on the wire. In a real worker
    // the wire clone is opaque, but it is reproducible with the same
    // structured clone: distinct state objects in the received message =
    // separate state-graph copies the serialiser walked.
    const wire = structuredClone(msg) as SnapshotMsg;
    const wireStateObjects = new Set([wire.state, wire.checkpoint.state]).size;

    // The headline contract. RED pre-fix: 1 (engine) + 2 (wire) = 3.
    expect(
      engineCopies + wireStateObjects,
      `state copies per tick: ${engineCopies} inside the worker + ${wireStateObjects} on the wire`,
    ).toBe(1);
    expect(engineCopies, 'engine-side structuredClone calls inside one tick').toBe(0);
    expect(wireStateObjects, 'distinct state objects in the cloned wire message').toBe(1);
  });

  it('the wire checkpoint stays FRESH every tick — sharing the reference does not stale it', async () => {
    worker.send({ type: 'call', id: 1, method: 'injectFault', args: ['RW2_BEARING_DEGRADATION', 1.5, {}] });
    worker.send({ type: 'start' });
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(100);

    const snaps = worker.ofType<SnapshotMsg>('snapshot');
    // First snapshot comes from the mutation ack (tickIndex 0), then one per tick.
    expect(snaps.map((s) => s.checkpoint.tickIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    const last = snaps.at(-1)!;
    // The checkpoint reflects the fault injected before this run, at the
    // CURRENT tick — the export is rebuilt per tick, not cached.
    expect(last.checkpoint.activeFaults.map((f) => f.type)).toContain('RW2_BEARING_DEGRADATION');
  });

  it('a wire-cloned snapshot still seeds a failover twin exactly (failover fidelity)', async () => {
    worker.send({ type: 'call', id: 1, method: 'injectFault', args: ['RW2_BEARING_DEGRADATION', 1.5, {}] });
    worker.send({ type: 'start' });
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(100);

    // Exactly what the main thread receives from a real postMessage:
    const wire = structuredClone(worker.last<SnapshotMsg>());

    // Seed built BEFORE the mutation below — this is the case the old
    // physics.worker.test.ts assertion ('checkpoint detached from state')
    // existed to protect. The protection now lives where it was always
    // consumed: TwinCheckpointSeed re-clones snapshot.state (twinTransport.ts:99).
    const seed = buildTwinCheckpointSeed(wire);
    wire.state.missionTimeSeconds = -999;
    wire.state.altitudeKm = Number.NaN;

    expect(seed.checkpoint.state.missionTimeSeconds).toBeGreaterThan(-1);
    expect(Number.isFinite(seed.checkpoint.state.altitudeKm)).toBe(true);

    const fallback = new MainThreadTwinTransport();
    try {
      fallback.applyCheckpointSeed(seed);
      let seen: { state: SatelliteState } | null = null;
      fallback.onSnapshot((s) => { seen = s as never; });
      fallback.requestSnapshot();
      // The resurrected twin resumes at the exact frame the worker reported...
      expect(seen!.state.missionTimeSeconds).toBe(seed.checkpoint.state.missionTimeSeconds);
      // ...with the fault topology restored.
      const restored = await fallback.exportCheckpoint();
      expect(restored.activeFaults.map((f) => f.type)).toContain('RW2_BEARING_DEGRADATION');
    } finally {
      fallback.dispose();
    }
  });

  it('the wire checkpoint carries the exact same payload exportCheckpoint() deep-clones', () => {
    // The single-clone change must not alter WHAT crosses the wire, only how
    // many copies of it are made. Structural equality pins the payload.
    const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: PARITY_EPOCH_MS, enableLiveFeeds: false });
    try {
      twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1);
      twin.update(DT);
      const wireCp = twin.exportCheckpointForPostMessage();
      const deepCp = twin.exportCheckpoint();
      expect(wireCp).toEqual(deepCp); // deep structural equality
      // ...and the wire variant is the live reference by design (@internal).
      expect(wireCp.state).toBe(twin.getStateRef());
      expect(deepCp.state).not.toBe(twin.getStateRef());
    } finally {
      twin.destroy();
    }
  });
});

describe('3D-I2: snapshot immutability is preserved', () => {
  it('mutating a delivered wire snapshot cannot corrupt the worker twin (next tick)', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(100);
    const first = worker.last<SnapshotMsg>();
    const beforeMission = first.state.missionTimeSeconds;

    // The frame the main thread actually holds is the wire clone; mutate it
    // the way a buggy consumer would (checkpoint.state is the SAME object
    // post-fix, so this also proves that sharing is safe across the boundary).
    const wire = structuredClone(first);
    wire.state.missionTimeSeconds = -1;
    wire.state.altitudeKm = Number.NaN;
    wire.checkpoint.state.battery.stateOfChargePct = -42;

    await vi.advanceTimersByTimeAsync(100);
    const next = worker.last<SnapshotMsg>();
    expect(next.state.missionTimeSeconds).toBeCloseTo(beforeMission + DT, 10);
    // Altitude moves ~5e-4 km per 0.1 s tick under SGP4 — "not corrupted"
    // means near the previous value, not bit-identical to it.
    expect(next.state.altitudeKm).toBeCloseTo(first.state.altitudeKm, 2);
    expect(next.state.battery.stateOfChargePct).toBeGreaterThan(0);
    expect(wire.checkpoint.state.battery.stateOfChargePct).toBe(-42); // the mutation stayed in OUR copy
  });

  it('mutating a render snapshot cannot corrupt the engine (main-thread 10 Hz edge)', () => {
    const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: PARITY_EPOCH_MS, enableLiveFeeds: false });
    try {
      twin.update(DT);
      const snap = twin.getStateForRender();
      snap.missionTimeSeconds = -999;
      snap.attitude.rollDeg = 12345;
      snap.battery.cells[0]!.temperatureC = 999;
      snap.reactionWheels.push({ id: 99 } as never);

      twin.update(DT);
      const next = twin.getState();
      expect(next.missionTimeSeconds).toBeCloseTo(2 * DT, 10);
      expect(next.attitude.rollDeg).not.toBe(12345);
      expect(next.battery.cells[0]!.temperatureC).toBeLessThan(900);
      expect(next.reactionWheels).toHaveLength(4);
    } finally {
      twin.destroy();
    }
  });
});

describe('3D-I2: determinism after the change', () => {
  it('two twins, same inputs, identical 21-double hashes (mirror of the parity self-test)', () => {
    // Mirror of tsCppParity.test.ts's self-determinism run, scoped to this
    // change: same fault + spare-switch sequence, 21 doubles per step in the
    // C++ snapshot() order, FNV-1a hashed.
    const run = (): { hash: string; checkpoint: TwinCheckpoint } => {
      const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: PARITY_EPOCH_MS, enableLiveFeeds: false });
      twin.silent = true;
      const flat: number[] = [];
      try {
        twin.injectFault('RW2_BEARING_DEGRADATION', 1.0, { friction_rate_per_sec: 0.0015 });
        for (let s = 0; s < 200; s++) {
          if (s === 100) twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
          twin.update(DT);
          const st = twin.getState();
          flat.push(
            st.latitudeDeg,
            st.longitudeDeg,
            st.velocityKmS,
            st.battery.busVoltageV,
            st.battery.stateOfChargePct,
            ...st.reactionWheels.map((w) => w.speedRpm),
            ...st.reactionWheels.map((w) => w.currentDrawAmps),
            ...st.reactionWheels.map((w) => w.temperatureC),
            ...st.reactionWheels.map((w) => w.frictionCoeff),
          );
        }
        return { hash: fnv1a64(flat), checkpoint: twin.exportCheckpointForPostMessage() };
      } finally {
        twin.destroy();
      }
    };

    const a = run();
    const b = run();
    expect(a.hash).toBe(b.hash);
    expect(a.checkpoint.tickIndex).toBe(200);
    // activeFaults[].startTime is wall-clock (Date.now() at inject time), so it
    // is NOT compared across runs — the hash above is the determinism claim.
  });

  it('two workers, same message sequence, byte-identical snapshots (the changed tick path)', async () => {
    const workerB = await loadTwinWorker();
    const sequence = (w: LoadedWorker) => {
      w.send({ type: 'call', id: 1, method: 'injectFault', args: ['RW2_BEARING_DEGRADATION', 1.0] });
      w.send({ type: 'start' });
    };
    sequence(worker);
    sequence(workerB);
    await vi.advanceTimersByTimeAsync(500); // 5 lockstep ticks on the shared fake clock

    const a = worker.last<SnapshotMsg>();
    const b = workerB.last<SnapshotMsg>();
    expect(a.state.missionTimeSeconds).toBe(b.state.missionTimeSeconds);
    expect(JSON.stringify(a.state)).toBe(JSON.stringify(b.state));
    expect(a.checkpoint.tickIndex).toBe(b.checkpoint.tickIndex);
    expect(a.checkpoint.activeFaults).toEqual(b.checkpoint.activeFaults);
  });
});
