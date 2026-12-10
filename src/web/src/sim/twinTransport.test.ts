/**
 * W59 regression: `planFailoverReplay` must not DROP a logged `clearAllFaults`.
 *
 * The bug: the clear branch was gated on `live.size > 0` — where `live` is the
 * fault set carried by the SEED — to avoid "emptying the restored alarm list for
 * nothing". That gate silently discarded the operator's recovery command in the
 * one case that matters most:
 *
 *   inject(RW2) → clearAllFaults → worker pushes a snapshot carrying
 *   activeFaults: [] → worker dies → failover.
 *
 * The seed's fault set is empty (the clear really did land on the worker), so
 * the gate fired, the clear was dropped, and the fallback twin resumed with the
 * fault RE-RAMPING from phase 0 — the exact opposite of what was commanded.
 * Measured before the fix: RW-2 friction climbed 0.011 → 0.0137 with
 * `adcs_rw2_warn` + `adcs_rw2_critical` latched and globalHealth pinned at 65
 * on a vehicle the operator had explicitly recovered.
 *
 * A second, related defect: `live` was never updated for a REPLAYED injection,
 * so a logged `inject` followed by a logged `clear` replayed the injection but
 * dropped its own clear — resurrecting the fault it was supposed to resolve.
 *
 * Both paths are driven end-to-end through the real `AutoTwinTransport`
 * failover (a fake Worker + a real headless twin), not by calling the private
 * planner, so the test proves the behaviour a user would actually see.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AutoTwinTransport, MainThreadTwinTransport, TwinCheckpointSeed } from './twinTransport';
import { CHECKPOINT_VERSION, SatelliteDigitalTwin } from './physicsEngine';
import type { SpacecraftModel } from '../types/satellite';

const MISSION_START = Date.UTC(2026, 0, 1, 0, 0, 0);

/** A clean post-recovery frame, as the worker would report it. */
function healthySnapshot() {
  const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START, enableLiveFeeds: false });
  const snap = {
    type: 'snapshot' as const,
    state: twin.getStateForRender(),
    alarms: [] as never[],
    missionStartMs: twin.getMissionStartMs(),
    wallMs: Date.now(),
    checkpoint: twin.exportCheckpoint(),
  };
  return { twin, snap };
}

describe('W59: failover replay must honour a logged clearAllFaults', () => {
  let fakeWorker: {
    onmessage: ((ev: { data: unknown }) => void) | null;
    onerror: (() => void) | null;
    onmessageerror: (() => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fakeWorker = { onmessage: null, onerror: null, onmessageerror: null, postMessage: vi.fn(), terminate: vi.fn() };
    vi.stubGlobal('Worker', function () { return fakeWorker; } as unknown as typeof Worker);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Kill the worker and return the live fallback transport. */
  async function failOver(auto: AutoTwinTransport): Promise<MainThreadTwinTransport> {
    fakeWorker.onerror?.();
    await vi.waitFor(() => expect(auto.mode).toBe('main'));
    return auto.activeImpl as MainThreadTwinTransport;
  }

  it('a clear the worker had already absorbed is NOT replayed (the idempotent case)', async () => {
    // The gate exists for this case and must survive: the seed carries no
    // faults, so there is genuinely nothing left for the clear to do, and
    // replaying it would only discard the seed's restored alarm list. The
    // observable claim is that a REPLAYED clear would clear the alarms — so
    // drive a seed that HAS an alarm and assert the alarm survives.
    const faulted = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START, enableLiveFeeds: false });
    faulted.injectFault('RW2_BEARING_DEGRADATION', 2.0, { friction_rate_per_sec: 0.02 });
    for (let i = 0; i < 200 && faulted.getAlarms().length === 0; i++) faulted.update(0.1);
    expect(faulted.getAlarms().length).toBeGreaterThan(0);
    const snap = {
      type: 'snapshot' as const,
      state: faulted.getStateForRender(),
      alarms: faulted.getAlarms(),
      missionStartMs: faulted.getMissionStartMs(),
      wallMs: Date.now(),
      checkpoint: faulted.exportCheckpoint(),
    };
    // Force the seed's FAULT list empty while keeping its alarms, which is the
    // "nothing to clear" state the gate is meant to recognise.
    snap.checkpoint.activeFaults = [];

    const auto = new AutoTwinTransport(true);
    try {
      auto.clearAllFaults();
      fakeWorker.onmessage?.({ data: snap });
      const fallback = await failOver(auto);
      let seen: { alarms: Array<{ id: string }> } | null = null;
      fallback.onSnapshot((s) => { seen = s as never; });
      fallback.requestSnapshot();
      expect(seen!.alarms.length).toBeGreaterThan(0);
    } finally {
      auto.dispose();
      faulted.destroy();
    }
  });

  it('does NOT resurrect a fault the operator cleared before the worker died', async () => {
    const { snap } = healthySnapshot();
    const auto = new AutoTwinTransport(true);
    try {
      // The operator's sequence: drill a fault, then recover it.
      auto.injectFault('RW2_BEARING_DEGRADATION', 2.0);
      auto.clearAllFaults();
      // The worker reports the post-clear frame, then dies.
      fakeWorker.onmessage?.({ data: snap });

      const fallback = await failOver(auto);
      let seen: { state: { reactionWheels: Array<{ id: number; frictionCoeff: number }>; globalHealth: number; activeAlarmsCount: number }; alarms: Array<{ id: string }> } | null = null;
      fallback.onSnapshot((s) => { seen = s as never; });
      fallback.requestSnapshot();

      // Immediately after failover the wheel must still be at nominal.
      expect(seen!.state.reactionWheels.find((w) => w.id === 2)!.frictionCoeff).toBeCloseTo(0.011, 6);

      // And it must STAY nominal — the pre-fix twin kept ramping (measured
      // 0.011 → 0.0137 friction, rw2 warn+crit latched, health pinned at 65).
      fallback.startTicker();
      await new Promise((r) => setTimeout(r, 1500));
      fallback.stopTicker();
      fallback.requestSnapshot();
      // VACUITY FIX (this audit): was `toBeCloseTo(0.011, 3)`, whose band is
      // ±0.0005 — it would accept a wheel still sitting at 0.0115, i.e. one
      // that never finished decaying back to nominal. Measured over the same
      // trajectory, the value is EXACTLY 0.011000000 from tick 1 onward (the
      // recovery tail's `approach()` reaches nominal with no residual at this
      // precision), so precision 8 states the real contract: the wheel is AT
      // nominal, not merely near it. The pre-fix buggy value (0.0137, still
      // ramping) fails at any of these precisions, so the regression pin is
      // tightened rather than replaced.
      expect(seen!.state.reactionWheels.find((w) => w.id === 2)!.frictionCoeff).toBeCloseTo(0.011, 8);
      expect(seen!.alarms.filter((a) => a.id.startsWith('adcs_rw2'))).toHaveLength(0);
      expect(seen!.state.activeAlarmsCount).toBe(0);
    } finally {
      auto.dispose();
    }
  });

  it('a fault still ACTIVE in the seed keeps its clear in the replay plan', async () => {
    // Mirror case: the seed was captured BEFORE the clear reached the worker,
    // so the fault is active there. The clear MUST replay, otherwise the
    // fallback keeps a fault the operator has already recovered.
    const faulted = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START, enableLiveFeeds: false });
    faulted.injectFault('RW2_BEARING_DEGRADATION', 2.0, { friction_rate_per_sec: 0.02 });
    for (let i = 0; i < 30; i++) faulted.update(0.1);
    const snap = {
      type: 'snapshot' as const,
      state: faulted.getStateForRender(),
      alarms: faulted.getAlarms(),
      missionStartMs: faulted.getMissionStartMs(),
      wallMs: Date.now(),
      checkpoint: faulted.exportCheckpoint(),
    };
    expect(snap.checkpoint.activeFaults.length).toBe(1);

    const auto = new AutoTwinTransport(true);
    try {
      auto.clearAllFaults();
      fakeWorker.onmessage?.({ data: snap });
      const fallback = await failOver(auto);

      let seen: { state: { reactionWheels: Array<{ id: number; frictionCoeff: number }>; globalHealth: number } } | null = null;
      fallback.onSnapshot((s) => { seen = s as never; });
      const seedFriction = snap.state.reactionWheels.find((w) => w.id === 2)!.frictionCoeff;

      fallback.startTicker();
      await new Promise((r) => setTimeout(r, 1500));
      fallback.stopTicker();
      fallback.requestSnapshot();
      // The clear replayed, so the RAMP is gone and the degraded reading is
      // decaying through the documented recovery tail (physicsEngine
      // RECOVERY_TAIL_TAU_SEC = 2.5 s). Pre-fix the fault stayed latched and
      // this value CLIMBED toward the 0.085 ceiling.
      const friction = seen!.state.reactionWheels.find((w) => w.id === 2)!.frictionCoeff;
      expect(friction).toBeLessThan(seedFriction);
      expect(seen!.state.globalHealth).toBeGreaterThan(50);
    } finally {
      auto.dispose();
      faulted.destroy();
    }
  });

  it('an inject followed by a clear in the SAME window nets to clear', async () => {
    // The `live` set was never updated for a replayed injection, so this pair
    // replayed the injection and dropped its own clear.
    const { snap } = healthySnapshot();
    const auto = new AutoTwinTransport(true);
    try {
      auto.injectFault('RW2_BEARING_DEGRADATION', 2.0);
      auto.clearAllFaults();
      fakeWorker.onmessage?.({ data: snap });
      const fallback = await failOver(auto);

      let seen: { state: { reactionWheels: Array<{ id: number; frictionCoeff: number }> } } | null = null;
      fallback.onSnapshot((s) => { seen = s as never; });
      fallback.startTicker();
      await new Promise((r) => setTimeout(r, 1500));
      fallback.stopTicker();
      fallback.requestSnapshot();
      // VACUITY FIX (this audit): was `toBeCloseTo(0.011, 3)`, whose band is
      // ±0.0005 — it would accept a wheel still sitting at 0.0115, i.e. one
      // that never finished decaying back to nominal. Measured over the same
      // trajectory, the value is EXACTLY 0.011000000 from tick 1 onward (the
      // recovery tail's `approach()` reaches nominal with no residual at this
      // precision), so precision 8 states the real contract: the wheel is AT
      // nominal, not merely near it. The pre-fix buggy value (0.0137, still
      // ramping) fails at any of these precisions, so the regression pin is
      // tightened rather than replaced.
      expect(seen!.state.reactionWheels.find((w) => w.id === 2)!.frictionCoeff).toBeCloseTo(0.011, 8);
    } finally {
      auto.dispose();
    }
  });

  it('a logged injection the seed already carries is still collapsed away', async () => {
    // The OTHER half of the K1-08 contract must not regress: re-injecting a
    // fault the seed carries restarts its ramp at phase 0, so it is dropped.
    const faulted = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START, enableLiveFeeds: false });
    faulted.injectFault('RW2_BEARING_DEGRADATION', 1.0, { friction_rate_per_sec: 0.02 });
    for (let i = 0; i < 30; i++) faulted.update(0.1);
    const captured = faulted.getStateForRender().reactionWheels.find((w) => w.id === 2)!.frictionCoeff;
    const snap = {
      type: 'snapshot' as const,
      state: faulted.getStateForRender(),
      alarms: faulted.getAlarms(),
      missionStartMs: faulted.getMissionStartMs(),
      wallMs: Date.now(),
      checkpoint: faulted.exportCheckpoint(),
    };

    const auto = new AutoTwinTransport(true);
    try {
      auto.injectFault('RW2_BEARING_DEGRADATION', 1.0, { friction_rate_per_sec: 0.02 });
      fakeWorker.onmessage?.({ data: snap });
      const fallback = await failOver(auto);
      let seen: { state: { reactionWheels: Array<{ id: number; frictionCoeff: number }> } } | null = null;
      fallback.onSnapshot((s) => { seen = s as never; });
      fallback.requestSnapshot();
      // The seed's ramp phase is preserved — NOT restarted from nominal.
      expect(seen!.state.reactionWheels.find((w) => w.id === 2)!.frictionCoeff).toBeCloseTo(captured, 6);
    } finally {
      auto.dispose();
      faulted.destroy();
    }
  });

  it.each(['before', 'after'] as const)('keeps only faults for the new vehicle when the last snapshot was %s the swap', async (capture) => {
    // Keep the real main-thread fallback synthetic: its initial weather poll
    // must not reach the gateway (or the secondary public feeds).
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    const { twin, snap } = healthySnapshot();
    const swapped = { ...snap.state.spacecraftModel, id: 'swap-target' };
    const auto = new AutoTwinTransport(true);
    try {
      fakeWorker.onmessage?.({ data: snap });
      auto.injectFault('RW2_BEARING_DEGRADATION', 1);
      auto.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1);
      auto.setSpacecraftModel(swapped);
      if (capture === 'after') {
        twin.injectFault('RW2_BEARING_DEGRADATION', 1);
        twin.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1);
        twin.setSpacecraftModel(swapped);
        twin.update(3);
        fakeWorker.onmessage?.({ data: {
          ...snap, state: twin.getStateForRender(), alarms: twin.getAlarms(), checkpoint: twin.exportCheckpoint(),
        } });
      }
      auto.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 2);
      const checkpoint = await (await failOver(auto)).exportCheckpoint();
      expect(checkpoint.state.spacecraftModel.id).toBe(swapped.id);
      expect(checkpoint.state.missionTimeSeconds).toBe(capture === 'after' ? 3 : 0);
      expect(checkpoint.activeFaults.map(({ type, intensity }) => ({ type, intensity })))
        .toEqual([{ type: 'BATTERY_CELL2_THERMAL_RUNAWAY', intensity: 2 }]);
    } finally {
      auto.dispose();
      twin.destroy();
    }
  });

  it('a model swap is replayed ahead of any fault injection it would wipe', () => {
    // Ordering guarantee from K1-08, kept honest here because the planner is
    // the shared code path the clear fix also touched.
    const source = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START, enableLiveFeeds: false });
    const swapped: SpacecraftModel = { ...source.getState().spacecraftModel, id: 'swap-target' };
    source.destroy();

    const { snap } = healthySnapshot();
    const auto = new AutoTwinTransport(true);
    try {
      auto.setSpacecraftModel(swapped);
      auto.injectFault('RW2_BEARING_DEGRADATION', 1.0);
      fakeWorker.onmessage?.({ data: snap });
      const posted = fakeWorker.postMessage.mock.calls.map((c) => (c[0] as { method?: string }).method);
      // Both were issued to the worker in that order, so a faithful replay keeps it.
      expect(posted.indexOf('setSpacecraftModel')).toBeLessThan(posted.indexOf('injectFault'));
    } finally {
      auto.dispose();
    }
  });
});
// ── R-TR-3 (2026-12-02): the failover seed must stamp the schema version ────
//
// THE DEFECT. `TwinCheckpointSeed` (the payload a failover twin is restored
// from) emitted a version-less checkpoint. `restoreCheckpoint` accepts an
// absent version as v1 under ANY CHECKPOINT_VERSION, so the 3D-I5 refusal
// never guarded this — the producer path that actually restores checkpoints in
// production. The seed must carry the CURRENT schema version so a future
// CHECKPOINT_VERSION bump makes `restoreCheckpoint` refuse a stale seed loudly
// instead of defaulting fields into a wrong-but-plausible twin.

describe('R-TR-3: TwinCheckpointSeed stamps the checkpoint schema version', () => {
  it('the seed checkpoint carries version === CHECKPOINT_VERSION', () => {
    const { snap } = healthySnapshot();
    const seed = TwinCheckpointSeed(snap);
    // RED pre-fix: undefined — accepted as v1 by restoreCheckpoint under any
    // schema, so the I5 refusal was dead on the failover path.
    expect(seed.checkpoint.version).toBe(CHECKPOINT_VERSION);
  });

  it('a seed built WITHOUT an engine checkpoint (bare frame) carries it too', () => {
    // The engine-checkpoint-less branch builds the payload field-by-field;
    // a version stamped on only one branch would leave failover-from-frame
    // unguarded.
    const { snap } = healthySnapshot();
    const bare = { ...snap, checkpoint: undefined };
    expect(TwinCheckpointSeed(bare).checkpoint.version).toBe(CHECKPOINT_VERSION);
  });

  it('a restored fallback accepts the seed without refusal', () => {
    const { snap } = healthySnapshot();
    const seed = TwinCheckpointSeed(snap);
    const fallback = new MainThreadTwinTransport();
    try {
      expect(() => fallback.applyCheckpointSeed(seed)).not.toThrow();
    } finally {
      fallback.dispose();
    }
  });
});
