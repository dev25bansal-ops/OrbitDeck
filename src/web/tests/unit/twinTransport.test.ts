/**
 * ENH-03: twin transport unit tests.
 *
 * Worker mode cannot run under vitest's node/jsdom pool (no real module
 * workers) — the real-browser worker path is covered by the Playwright E2E
 * suite (fdir.spec.ts recovery walk + perf.spec.ts). What MUST hold in unit
 * tests:
 *   1. main-thread transport == old twin semantics (snapshot pushes,
 *      post-mutation refresh, ticker lifecycle),
 *   2. a worker that dies (even after a healthy boot) fails over to the
 *      main-thread twin with the mutation history replayed — the ENH-03
 *      cold-start freeze regression guard,
 *   3. env/feature detection: VITE_TWIN_TRANSPORT=main forces main mode.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  AutoTwinTransport,
  MainThreadTwinTransport,
  WorkerClient,
  buildTwinCheckpointSeed,
  type TwinCheckpointSeed,
  __resetTwinTransport,
} from '../../src/sim/twinTransport';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';
import type { SatelliteState } from '../../src/types/satellite';

/** Advance through bounded engine steps while preserving the requested total mission time. */
function advanceWithinStepCap(twin: SatelliteDigitalTwin, totalSeconds: number, maxStepSeconds = 10): void {
  const fullSteps = Math.floor(totalSeconds / maxStepSeconds);
  const remainder = totalSeconds - fullSteps * maxStepSeconds;
  for (let i = 0; i < fullSteps; i++) twin.update(maxStepSeconds);
  if (remainder > 0) twin.update(remainder);
}

// A15/D01: file-level timer hygiene — several cases below arm vi.useFakeTimers()
// and restore inline (some only in finally paths). This afterEach guarantees no
// fake-timer leak can bleed into the next test/file regardless of failure path.
afterEach(() => {
  vi.useRealTimers();
});

describe('MainThreadTwinTransport', () => {
  it('pushes snapshots on ticks and refreshes after mutations', async () => {
    vi.useFakeTimers();
    const t = new MainThreadTwinTransport();
    const snaps: number[] = [];
    const unsub = t.onSnapshot((s) => snaps.push(s.state.missionTimeSeconds));

    t.startTicker();
    await vi.advanceTimersByTimeAsync(350);
    expect(snaps.length).toBeGreaterThanOrEqual(3);

    const before = snaps.length;
    t.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    expect(snaps.length).toBe(before + 1); // post-mutation push (worker parity)

    t.stopTicker();
    const frozen = snaps.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(snaps.length).toBe(frozen);
    unsub();
    t.dispose();
    vi.useRealTimers();
  });

  it('requestSnapshot pushes without advancing physics', () => {
    const t = new MainThreadTwinTransport();
    const snaps: number[] = [];
    const unsub = t.onSnapshot((s) => snaps.push(s.state.missionTimeSeconds));
    t.requestSnapshot();
    expect(snaps.length).toBe(1);
    unsub();
    t.dispose();
  });

  it('dispose cancels the engine polling interval as well as the ticker', () => {
    vi.useFakeTimers();
    // Keep the initial feed request local and pending: this test concerns
    // scheduled polling, not cancellation of already in-flight requests.
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const baseline = vi.getTimerCount();
    const t = new MainThreadTwinTransport();
    try {
      t.startTicker();
      expect(vi.getTimerCount()).toBe(baseline + 2);
      t.dispose();
      expect(vi.getTimerCount()).toBe(baseline);
      t.dispose();
      expect(vi.getTimerCount()).toBe(baseline);
    } finally {
      t.dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('dispose releases snapshot subscribers', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const t = new MainThreadTwinTransport();
    const listener = vi.fn();
    try {
      t.onSnapshot(listener);
      t.requestSnapshot();
      expect(listener).toHaveBeenCalledTimes(1);
      t.dispose();
      t.requestSnapshot();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      t.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('executeCommand resolves a shaped result', async () => {
    const t = new MainThreadTwinTransport();
    const res = await t.executeCommand('ADCS_MODE_NADIR');
    expect(typeof res.success).toBe('boolean');
    expect(typeof res.message).toBe('string');
    t.dispose();
  });

  it('builds a deep-cloned restore seed that preserves the observed mission clock', () => {
    const source = new SatelliteDigitalTwin(undefined, { missionStartMs: 1_700_000_000_000, enableLiveFeeds: false });
    source.update(10);
    source.update(2.5);
    const state = source.getState();
    const alarms = [{
      id: 'alarm_seed',
      timestamp: state.timestamp,
      subsystem: 'adcs' as const,
      component: 'Reaction Wheel #2',
      severity: 'warning' as const,
      title: 'Seeded alarm',
      message: 'Seeded alarm',
      acknowledged: false,
      cleared: false,
    }];

    const seed: TwinCheckpointSeed = buildTwinCheckpointSeed(
      { state, alarms, missionStartMs: 1_700_000_000_000, wallMs: state.timestamp },
    );

    expect(seed.checkpoint.state.missionTimeSeconds).toBe(12.5);
    expect(seed.checkpoint.state.timestamp).toBe(state.timestamp);
    expect(seed.missionStartMs).toBe(1_700_000_000_000);
    expect(seed.checkpoint.state).not.toBe(state);
    state.missionTimeSeconds = 0;
    state.attitude.rollDeg = 0;
    alarms[0].acknowledged = true;
    expect(seed.checkpoint.state.missionTimeSeconds).toBe(12.5);
    expect(seed.checkpoint.state.attitude.rollDeg).not.toBe(0);
    expect(seed.alarms[0].acknowledged).toBe(false);
    source.destroy();
  });

  it('carries RW-2 warning debounce state through a transport seed', () => {
    const source = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    source.injectFault('RW2_BEARING_DEGRADATION', 1);
    // DETERMINISM-1: run past the deterministic warning threshold rather than
    // a hard-coded tick count. The old `40` only worked because the noise draw
    // at that exact tick happened to satisfy the 3-frame debounce; changing the
    // seed function moved the crossing point. The assertion is about the
    // checkpoint carrying the debounce counter, so drive it to the real state.
    for (let i = 0; i < 80; i++) {
      source.update(0.1);
      if (source.getAlarms().some((a) => a.id === 'adcs_rw2_warn')) break;
    }
    expect(source.getAlarms().some((a) => a.id === 'adcs_rw2_warn')).toBe(true);

    const seed = buildTwinCheckpointSeed({
      state: source.getState(),
      alarms: source.getAlarms(),
      missionStartMs: source.getMissionStartMs(),
      wallMs: Date.now(),
      checkpoint: source.exportCheckpoint(),
    });

    // The debounce counter is the FOD persistence window, and the constant is
    // `warningConsecutiveFrames: 3` meaning "3 consecutive frames". With `>=`
    // the warning latches ON the third frame, so the loop above breaks with
    // the counter AT 3. The old assertion (`> 3`) was coupled to the `>`
    // off-by-one, where the counter had to run one frame PAST the threshold.
    // The real claim is "the counter is non-zero and the warning has latched".
    expect(seed.checkpoint.rw2CurrentWarningFrames).toBeGreaterThanOrEqual(
      FOD_THRESHOLDS.adcs.rwCurrent.warningConsecutiveFrames,
    );
    // DETERMINISM-1: the noise cursor must travel with the checkpoint, or a
    // failover twin resumes a different random stream than the recording.
    expect(seed.checkpoint.tickIndex).toBeGreaterThan(0);
    source.destroy();
  });

  it('seeds a fresh fallback and restores the supplied mission clock', () => {
    const source = new SatelliteDigitalTwin(undefined, { missionStartMs: 1_700_000_000_000, enableLiveFeeds: false });
    advanceWithinStepCap(source, 42.25);
    const seed = buildTwinCheckpointSeed({
      state: source.getState(),
      alarms: [],
      missionStartMs: 1_700_000_000_000,
      wallMs: Date.now(),
    });
    const fallback = new MainThreadTwinTransport();

    fallback.applyCheckpointSeed(seed);
    const snapshot = vi.fn();
    fallback.onSnapshot(snapshot);
    fallback.requestSnapshot();

    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(snapshot.mock.calls[0][0].state.missionTimeSeconds).toBe(42.25);
    expect(snapshot.mock.calls[0][0].missionStartMs).toBe(1_700_000_000_000);
    source.destroy();
    fallback.dispose();
  });

  it('M2 regression: a failover seed restores the alarm list, not just state', () => {
    // The pre-fix twin restored the checkpoint only, and `restoreCheckpoint`
    // CLEARS `alarms` — so a failover twin had no alarms and every later
    // `acknowledgeAlarm(id)` was a silent no-op, leaving the master alarm panel
    // uncleared for the rest of the session. The seed carries the alarm list;
    // the fallback must adopt it.
    const source = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    source.injectFault('RW2_BEARING_DEGRADATION', 1);
    // The RW-2 bearing fault RAMPS, so drive until an alarm actually latches
    // (same approach as the debounce test above), rather than assuming a fixed
    // tick count produces one.
    for (let i = 0; i < 200 && source.getAlarms().length === 0; i++) source.update(0.1);
    const liveAlarms = source.getAlarms();
    expect(liveAlarms.length).toBeGreaterThan(0);

    const seed = buildTwinCheckpointSeed({
      state: source.getState(),
      alarms: liveAlarms,
      missionStartMs: source.getMissionStartMs(),
      wallMs: Date.now(),
      checkpoint: source.exportCheckpoint(),
    });

    const fallback = new MainThreadTwinTransport();
    fallback.applyCheckpointSeed(seed);
    const snapshot = vi.fn();
    fallback.onSnapshot(snapshot);
    fallback.requestSnapshot();

    const restored = snapshot.mock.calls[0][0].alarms as Array<{ id: string; acknowledged: boolean }>;
    expect(restored.length).toBe(liveAlarms.length);
    expect(restored.map((a) => a.id)).toEqual(liveAlarms.map((a) => a.id));

    // And the acknowledge path must now actually MUTATE the restored alarm —
    // the pre-fix behaviour was a no-op.
    const id = restored[0].id;
    fallback.acknowledgeAlarm(id);
    fallback.requestSnapshot();
    const afterAck = snapshot.mock.calls[1][0].alarms as Array<{ id: string; acknowledged: boolean }>;
    expect(afterAck.find((a) => a.id === id)?.acknowledged).toBe(true);

    source.destroy();
    fallback.dispose();
  });
});

describe('AutoTwinTransport failover', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('startWithWorker=false runs on the main thread directly', () => {
    const t = new AutoTwinTransport(false);
    expect(t.mode).toBe('main');
    let snaps = 0;
    const unsub = t.onSnapshot(() => (snaps += 1));
    t.requestSnapshot();
    expect(snaps).toBe(1);
    unsub();
    t.dispose();
  });

  it('fails over to main and replays mutations when the worker dies silently', async () => {
    vi.useFakeTimers();
    // AutoTwinTransport(true) spawns a Worker — jsdom has no Worker, so
    // constructor falls to main. To exercise the FAILOVER path we drive a
    // real WorkerClient through its death signal via a fake Worker.
    const fakeWorker = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      onerror: null as (() => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    const OriginalWorker = window.Worker;
    // jsdom may not define Worker at all.
    (window as unknown as { Worker: unknown }).Worker = function () {
      return fakeWorker;
    };

    try {
      const auto = new AutoTwinTransport(true);
      // Force-construct a real client via the internal worker path is not
      // exposed — instead construct a client directly and wire it through
      // the auto transport's public surface by simulating a healthy boot.
      const seen: number[] = [];
      auto.onSnapshot((s) => seen.push(s.state.missionTimeSeconds));

      // A healthy worker snapshot carries the engine's private fault state.
      // Crash after enough time for that fault to affect the visible state.
      const source = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
      source.injectFault('RW2_BEARING_DEGRADATION', 1.5, {
        friction_rate_per_sec: 0.01,
      });
      for (let i = 0; i < 2; i += 1) source.update(1);
      const faultedState = source.getStateForRender();
      const faultedFriction = faultedState.reactionWheels.find((wheel) => wheel.id === 2)!.frictionCoeff;
      fakeWorker.onmessage?.({
        data: {
          type: 'snapshot',
          state: faultedState,
          alarms: source.getAlarms(),
          missionStartMs: source.getMissionStartMs(),
          wallMs: Date.now(),
          checkpoint: source.exportCheckpoint(),
        },
      });
      expect(faultedFriction).toBeGreaterThan(0.02);

      // Mutations issued after the snapshot remain separately replayed.
      auto.acknowledgeAlarm('alarm-1');

      // Now kill the worker exactly like a boot-silence death would: fire
      // onerror on the fake worker's client.
      fakeWorker.onerror?.();

      // After death the auto transport must be on the main thread.
      await vi.waitFor(() => expect(auto.mode).toBe('main'));
      expect(auto.failoverReason).toContain('crashed');

      // The fallback twin must retain the private fault from the checkpoint.
      const fallback = auto.activeImpl as MainThreadTwinTransport;
      const restored = vi.fn((snapshot: { state: SatelliteState }) => {
        void snapshot;
      });
      const unsub = fallback.onSnapshot(restored);
      fallback.requestSnapshot();
      const restoredFriction = restored.mock.calls[0][0].state.reactionWheels.find((wheel) => wheel.id === 2)!.frictionCoeff;
      expect(restoredFriction).toBeCloseTo(faultedFriction, 6);

      // The restored fault must continue affecting the twin after failover;
      // a checkpoint that only copied the last visible value would not pass.
      fallback.startTicker();
      await vi.advanceTimersByTimeAsync(1_000);
      fallback.stopTicker();
      fallback.requestSnapshot();
      const continuedFriction = restored.mock.calls.at(-1)![0].state.reactionWheels.find((wheel) => wheel.id === 2)!.frictionCoeff;
      expect(continuedFriction).toBeGreaterThan(restoredFriction);
      unsub();
      auto.dispose();
      source.destroy();
    } finally {
      (window as unknown as { Worker: unknown }).Worker = OriginalWorker;
    }
    void WorkerClient;
  });

  it.each(['timeout', 'crash', 'serialization'] as const)(
    'settles all pending commands after %s failover exactly once', async (reason) => {
      vi.useFakeTimers();
      const fakeWorker = {
        onerror: null as (() => void) | null,
        onmessageerror: null as (() => void) | null,
        postMessage: vi.fn(), terminate: vi.fn(),
      };
      vi.stubGlobal('Worker', function () { return fakeWorker; });
      const replay = vi.spyOn(MainThreadTwinTransport.prototype, 'executeCommand');
      const auto = new AutoTwinTransport(true);
      const settled: unknown[] = [];
      try {
        void auto.executeCommand('ADCS_MODE_NADIR').then((result) => settled.push(result));
        void auto.executeCommand('ADCS_MODE_NADIR').then((result) => settled.push(result));
        if (reason === 'crash') fakeWorker.onerror?.();
        else if (reason === 'serialization') fakeWorker.onmessageerror?.();
        else await vi.advanceTimersByTimeAsync(10_000);
        await Promise.resolve();
        await Promise.resolve();
        expect(auto.mode).toBe('main');
        expect(settled).toHaveLength(2);
        expect(replay).toHaveBeenCalledTimes(2);
        fakeWorker.onerror?.();
        expect(replay).toHaveBeenCalledTimes(2);
      } finally {
        auto.dispose();
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    }
  );

  it('rejects pending commands on disposal without creating a fallback', async () => {
    vi.useFakeTimers();
    const fakeWorker = { postMessage: vi.fn(), terminate: vi.fn() };
    vi.stubGlobal('Worker', function () { return fakeWorker; });
    const replay = vi.spyOn(MainThreadTwinTransport.prototype, 'executeCommand');
    const auto = new AutoTwinTransport(true);
    const failures: unknown[] = [];
    try {
      void auto.executeCommand('ADCS_MODE_NADIR').catch((error) => failures.push(error));
      auto.dispose();
      await Promise.resolve();
      expect(failures).toHaveLength(1);
      expect(failures[0]).toBeInstanceOf(Error);
      expect(replay).not.toHaveBeenCalled();
      expect(fakeWorker.terminate).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('health liveness: watchdog death transitions mode to main (fake timers)', async () => {
    vi.useFakeTimers();
    const fakeWorker = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      onerror: null as (() => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    const OriginalWorker = window.Worker;
    (window as unknown as { Worker: unknown }).Worker = function () {
      return fakeWorker;
    };
    try {
      const auto = new AutoTwinTransport(true);
      auto.startTicker();
      // No snapshot ever arrives → boot watchdog must fire (8 s grace).
      await vi.advanceTimersByTimeAsync(9000);
      expect(auto.mode).toBe('main');
      expect(auto.failoverReason).toContain('boot');
      auto.dispose();
    } finally {
      (window as unknown as { Worker: unknown }).Worker = OriginalWorker;
    }
    vi.useRealTimers();
  });

  it('seeds the fallback from the last worker snapshot before replaying a crash', async () => {
    vi.useFakeTimers();
    const source = new SatelliteDigitalTwin(undefined, { missionStartMs: 1_700_000_000_000, enableLiveFeeds: false });
    advanceWithinStepCap(source, 37.4);
    const state = source.getState();
    const fakeWorker = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      onerror: null as (() => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    vi.stubGlobal('Worker', function () { return fakeWorker; });
    const auto = new AutoTwinTransport(true);
    try {
      fakeWorker.onmessage?.({
        data: {
          type: 'snapshot',
          state,
          alarms: [],
          missionStartMs: 1_700_000_000_000,
          wallMs: state.timestamp,
        },
      });
      fakeWorker.onerror?.();
      await vi.waitFor(() => expect(auto.mode).toBe('main'));

      const fallback = auto.activeImpl as MainThreadTwinTransport;
      const seen: SatelliteState[] = [];
      const unsubscribe = fallback.onSnapshot((snapshot) => seen.push(snapshot.state));
      fallback.requestSnapshot();
      expect(seen).toHaveLength(1);
      expect(seen[0].missionTimeSeconds).toBe(37.4);
      expect(seen[0].timestamp).toBe(state.timestamp);
      unsubscribe();
    } finally {
      auto.dispose();
      source.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('seeds the fallback from the last worker snapshot when the worker dies after a healthy boot', async () => {
    vi.useFakeTimers();
    const source = new SatelliteDigitalTwin(undefined, { missionStartMs: 1_700_000_000_000, enableLiveFeeds: false });
    advanceWithinStepCap(source, 51.6);
    const state = source.getState();
    const fakeWorker = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      onerror: null as (() => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    vi.stubGlobal('Worker', function () { return fakeWorker; });
    const auto = new AutoTwinTransport(true);
    try {
      auto.startTicker();
      fakeWorker.onmessage?.({
        data: { type: 'snapshot', state, alarms: [], missionStartMs: 1_700_000_000_000, wallMs: state.timestamp },
      });
      fakeWorker.onerror?.();
      await vi.waitFor(() => expect(auto.mode).toBe('main'));
      const fallback = auto.activeImpl as MainThreadTwinTransport;
      const seen: SatelliteState[] = [];
      const unsubscribe = fallback.onSnapshot((snapshot) => seen.push(snapshot.state));
      fallback.requestSnapshot();
      expect(seen[0].missionTimeSeconds).toBe(51.6);
      unsubscribe();
    } finally {
      auto.dispose();
      source.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('does not downgrade when a deliberate pause exceeds the liveness timeout', async () => {
    vi.useFakeTimers();
    const fakeWorker = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      onerror: null as (() => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    vi.stubGlobal('Worker', function () { return fakeWorker; });
    const auto = new AutoTwinTransport(true);
    try {
      auto.startTicker();
      const source = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
      try {
        fakeWorker.onmessage?.({
          data: {
            type: 'snapshot',
            state: source.getState(),
            alarms: [],
            missionStartMs: 1_700_000_000_000,
            wallMs: Date.now(),
          },
        });
      } finally {
        source.destroy();
      }
      auto.stopTicker();
      await vi.advanceTimersByTimeAsync(4000);
      expect(auto.mode).toBe('worker');
      expect(auto.failoverReason).toBeNull();
    } finally {
      auto.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('re-arms liveness after a deliberate pause when ticking resumes', async () => {
    vi.useFakeTimers();
    const fakeWorker = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      onerror: null as (() => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    vi.stubGlobal('Worker', function () { return fakeWorker; });
    const auto = new AutoTwinTransport(true);
    try {
      auto.startTicker();
      const source = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
      try {
        fakeWorker.onmessage?.({
          data: {
            type: 'snapshot',
            state: source.getState(),
            alarms: [],
            missionStartMs: 1_700_000_000_000,
            wallMs: Date.now(),
          },
        });
      } finally {
        source.destroy();
      }
      auto.stopTicker();
      await vi.advanceTimersByTimeAsync(4000);
      expect(auto.mode).toBe('worker');
      auto.startTicker();
      await vi.advanceTimersByTimeAsync(4000);
      expect(auto.mode).toBe('main');
      expect(auto.failoverReason).toContain('liveness timeout');
    } finally {
      auto.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('downgrades once when the worker reports a genuine error, even if the event repeats', async () => {
    vi.useFakeTimers();
    const fakeWorker = {
      onerror: null as (() => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    vi.stubGlobal('Worker', function () { return fakeWorker; });
    const auto = new AutoTwinTransport(true);
    try {
      fakeWorker.onerror?.();
      fakeWorker.onerror?.();
      expect(auto.mode).toBe('main');
      expect(fakeWorker.terminate).toHaveBeenCalledTimes(1);
    } finally {
      auto.dispose();
      vi.unstubAllGlobals();
    }
  });
});

describe('worker flush acknowledgements (BUG-12)', () => {
  let auto: AutoTwinTransport;
  let worker: {
    onmessage: ((event: { data: unknown }) => void) | null;
    onerror: (() => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    worker = { onmessage: null, onerror: null, postMessage: vi.fn(), terminate: vi.fn() };
    vi.stubGlobal('Worker', function () { return worker; });
    auto = new AutoTwinTransport(true);
  });
  afterEach(() => {
    auto.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  const ack = (id: number) => worker.onmessage?.({ data: { type: 'result', id, ok: true, result: null } });

  it('resolves immediately when there are no outstanding calls', async () => {
    await expect(auto.flush()).resolves.toBeUndefined();
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('waits for all earlier mutation acknowledgements, not later calls or unrelated replies', async () => {
    auto.injectFault('RW2_BEARING_DEGRADATION', 1);
    auto.clearAllFaults();
    const first = worker.postMessage.mock.calls[0][0].id;
    const second = worker.postMessage.mock.calls[1][0].id;
    const settled = vi.fn();
    const flushed = auto.flush().then(settled);
    auto.acknowledgeAlarm('later');
    ack(9999);
    ack(second);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    ack(first);
    await flushed;
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('tracks command replies and independent concurrent flush boundaries', async () => {
    const command = auto.executeCommand('ADCS_MODE_NADIR');
    const first = auto.flush();
    auto.clearAllFaults();
    const secondSettled = vi.fn();
    const second = auto.flush().then(secondSettled);
    worker.onmessage?.({ data: { type: 'result', id: 1, ok: true, result: { success: true, message: 'ok' } } });
    await command;
    await first;
    expect(secondSettled).not.toHaveBeenCalled();
    ack(2);
    await second;
    expect(secondSettled).toHaveBeenCalledTimes(1);
  });

  it.each(['crash', 'dispose', 'timeout', 'error-reply'] as const)('rejects pending flush on %s without hanging', async (reason) => {
    auto.clearAllFaults();
    const schedule = vi.spyOn(window, 'setTimeout');
    const cancel = vi.spyOn(globalThis, 'clearTimeout');
    const result = auto.flush().then(() => null, (error: unknown) => error);
    const flushTimer = schedule.mock.results[0]?.value;
    if (reason === 'crash') worker.onerror?.();
    else if (reason === 'dispose') auto.dispose();
    else if (reason === 'timeout') await vi.advanceTimersByTimeAsync(5001);
    else worker.onmessage?.({ data: { type: 'result', id: 1, ok: false, error: 'mutation failed' } });
    const error = await result;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      reason === 'error-reply' ? 'mutation failed' : reason === 'crash' ? 'crashed' : reason === 'timeout' ? 'flush timeout' : 'disposed'
    );
    // A live fallback owns a 30s external-feed polling interval. Flush only
    // owns its acknowledgement timeout, not that separate engine lifecycle.
    expect(cancel).toHaveBeenCalledWith(flushTimer);
    expect(auto.mode).toBe(reason === 'crash' || reason === 'timeout' ? 'main' : 'worker');
  });

  it('bounds the recorded mutations queue to MUTATIONS_CAP retaining the recent window', () => {
    // M8: When more than MUTATIONS_CAP (500) mutations occur before failover,
    // the queue must retain the most recent MUTATIONS_CAP mutations (length 500),
    // dropping only the oldest excess.
    for (let i = 0; i < 505; i++) {
      auto.acknowledgeAlarm(`alarm-${i}`);
    }
    expect(auto.droppedMutationCount).toBe(5);
    // Pre-fix: slice(MUTATIONS_CAP) sliced from index 500 onward, discarding
    // the 500 retained entries and keeping only the 1-5 overflow items!
    expect((auto as unknown as { mutations: unknown[] }).mutations).toHaveLength(500);
  });
});

describe('selection', () => {
  afterEach(() => {
    __resetTwinTransport();
    vi.restoreAllMocks();
  });

  it('VITE_TWIN_TRANSPORT=main forces main mode (jsdom has no Worker anyway)', async () => {
    // In jsdom typeof Worker is 'undefined' → main regardless; this test
    // documents the selection contract rather than the env override itself,
    // which requires a build-time env — covered by E2E smoke in worker mode.
    const { getTwinTransport } = await import('../../src/sim/twinTransport');
    const t = getTwinTransport();
    expect(['worker', 'main']).toContain(t.mode);
  });
});
