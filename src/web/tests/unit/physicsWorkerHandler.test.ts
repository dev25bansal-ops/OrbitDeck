/**
 * WAVE-3: the physics Web Worker's message handler, executed for the first time.
 *
 * Before this, every suite stubbed the global `Worker`, so `physics.worker.ts`
 * was never imported and NONE of the handler body ran. The worker is the
 * production path for the whole simulation on browsers that support it (the
 * main-thread transport is only a failover), so the untested surface was the
 * primary one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadWorker, workerUrl, type LoadedWorker } from '../helpers/workerHarness';

interface SnapshotMsg {
  type: 'snapshot';
  state: { missionTimeSeconds: number };
  checkpoint: { tickIndex?: number };
}
interface ResultMsg {
  type: 'result';
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

let worker: LoadedWorker;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-26T00:00:00Z'));
  worker = await loadWorker(workerUrl('sim/physics.worker'));
});

afterEach(() => {
  // Always stop the ticker so a leaked interval cannot fire into the next test.
  worker.send({ type: 'stop' });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('physics.worker — ticker lifecycle', () => {
  it('start posts snapshots at the 10 Hz cadence', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(300);
    // TICK_MS is 100, so 300 ms of virtual time is 3 ticks.
    expect(worker.ofType<SnapshotMsg>('snapshot')).toHaveLength(3);
  });

  it('a repeated start does NOT create a second ticker', async () => {
    // The handler guards on `if (!ticker)`. Without that guard a remount
    // (StrictMode double-effect, hot reload) would double the tick rate and
    // advance physics twice as fast.
    worker.send({ type: 'start' });
    worker.send({ type: 'start' });
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(300);
    expect(worker.ofType<SnapshotMsg>('snapshot')).toHaveLength(3);
  });

  it('stop clears the ticker — no further snapshots', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(200);
    expect(worker.ofType<SnapshotMsg>('snapshot')).toHaveLength(2);

    worker.send({ type: 'stop' });
    const after = worker.ofType<SnapshotMsg>('snapshot').length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(worker.ofType<SnapshotMsg>('snapshot')).toHaveLength(after);
  });

  it('request pushes a snapshot WITHOUT advancing physics (live-restore)', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(200);
    const before = worker.ofType<SnapshotMsg>('snapshot').at(-1)!.state.missionTimeSeconds;

    worker.posted.length = 0;
    worker.send({ type: 'request' });

    const snaps = worker.ofType<SnapshotMsg>('snapshot');
    expect(snaps).toHaveLength(1);
    // Same mission time — a `request` must not integrate a step.
    expect(snaps[0]!.state.missionTimeSeconds).toBe(before);
  });
});

describe('physics.worker — call dispatch', () => {
  it('injectFault returns ok and pushes a fresh snapshot immediately', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(100);
    worker.posted.length = 0;

    await worker.sendAsync({ type: 'call', id: 7, method: 'injectFault', args: ['RW2_BEARING_DEGRADATION', 1] });

    const results = worker.ofType<ResultMsg>('result');
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe(7);
    expect(results[0]!.ok).toBe(true);
    // The snapshot must come AFTER the result, and without waiting for a tick —
    // that immediate refresh is what keeps the store's alarms in step.
    expect(worker.posted.map((p) => (p.payload as { type: string }).type)).toEqual(['result', 'snapshot']);
  });

  it('an unknown method returns ok:false and does NOT throw out of the handler', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(100);
    worker.posted.length = 0;

    await worker.sendAsync({ type: 'call', id: 3, method: 'nope', args: [] });

    const results = worker.ofType<ResultMsg>('result');
    expect(results).toHaveLength(1);
    expect(results[0]!.ok).toBe(false);
    expect(results[0]!.error).toMatch(/unknown method 'nope'/);
    // A failed call must not also push a snapshot.
    expect(worker.ofType<SnapshotMsg>('snapshot')).toHaveLength(0);
  });

  it('an unknown COMMAND is reported as a failed result object, not a throw', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(100);
    worker.posted.length = 0;

    await worker.sendAsync({
      type: 'call', id: 11, method: 'executeCommand', args: ['NOT_A_REAL_COMMAND', {}],
    });

    // `executeCommand` RETURNS {success,message} rather than throwing, so the
    // worker's ok:true is correct — the failure is inside the result payload.
    // The transport-level contract is what matters here: the main thread must
    // be able to read the verdict without the handler throwing.
    const results = worker.ofType<ResultMsg>('result');
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe(11);
    const verdict = results[0]!.result as { success: boolean; message: string };
    expect(verdict.success).toBe(false);
    expect(typeof verdict.message).toBe('string');
  });

  it('every response carries the id it was asked for (correlation contract)', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(100);
    worker.posted.length = 0;

    for (const id of [1, 2, 3]) {
      await worker.sendAsync({ type: 'call', id, method: 'clearAllFaults', args: [] });
    }
    expect(worker.ofType<ResultMsg>('result').map((r) => r.id)).toEqual([1, 2, 3]);
  });
});

describe('physics.worker — checkpoint integrity across the boundary', () => {
  it('the snapshot carries a checkpoint with the noise cursor (DETERMINISM-1)', async () => {
    worker.send({ type: 'start' });
    await vi.advanceTimersByTimeAsync(500);

    const snap = worker.ofType<SnapshotMsg>('snapshot').at(-1)!;
    // Without tickIndex a failover twin restarts its random stream at 0 and
    // diverges from the recording it was seeded from.
    expect(snap.checkpoint.tickIndex).toBeGreaterThan(0);
  });
});
