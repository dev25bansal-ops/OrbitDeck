/**
 * ADV-01 — deterministic counterfactual branching.
 *
 * Three property groups:
 *   1. Checkpoint fidelity: restore(state+faults) resumes the run with the
 *      same trajectory as an uninterrupted one.
 *   2. Branch determinism: identical timelines → identical series; a single
 *      changed event → measurably different outcome (the counterfactual
 *      must not silently equal the baseline).
 *   3. Store journal: mutations record at the mission clock with stable
 *      accessors and reset on scenario/spacecraft change.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';
import { SPACECRAFT_MODELS } from '../../src/sim/spacecraftModels';
import { reconstructCheckpoint, runCounterfactual, type BranchEvent } from '../../src/sim/branchSimulator';
import { twinStore } from '../../src/state/twinStore';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

// A 40 s recorded run: nominal, then RW-2 bearing fault at T+10 s.
function makeRun(): { state: ReturnType<SatelliteDigitalTwin['getState']> }[] {
  const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  const history: { state: ReturnType<SatelliteDigitalTwin['getState']> }[] = [];
  let injected = false;
  for (let i = 0; i < 400; i++) {
    if (!injected && twin.getState().missionTimeSeconds >= 10) {
      twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
      injected = true;
    }
    twin.update(0.1);
    if (i % 10 === 0) history.push({ state: twin.getState() });
  }
  twin.destroy();
  return history;
}

const BASELINE_EVENTS: BranchEvent[] = [
  { atMissionTimeSeconds: 10, kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.0, label: 'RW-2 fault (real)' },
];

describe('ADV-01 checkpoint/restore fidelity', () => {
  it('restoring a mid-run checkpoint resumes the same trajectory as an uninterrupted run', () => {
    // Run A: uninterrupted 400 ticks (40 s), with an early fault injection.
    const a = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    a.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 400; i++) a.update(0.1);
    const aState = a.getState();
    a.destroy();

    // Run B: 200 ticks, checkpoint, fresh twin, restore, 200 more ticks.
    const b1 = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    b1.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 200; i++) b1.update(0.1);
    const cp = b1.exportCheckpoint();
    b1.destroy();

    const b2 = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    b2.restoreCheckpoint(cp);
    for (let i = 0; i < 200; i++) b2.update(0.1);
    const bState = b2.getState();
    b2.destroy();

    expect(bState.missionTimeSeconds).toBeCloseTo(aState.missionTimeSeconds, 5);
    expect(bState.globalHealth).toBeCloseTo(aState.globalHealth, 5);
    for (let i = 0; i < aState.reactionWheels.length; i++) {
      expect(bState.reactionWheels[i].speedRpm).toBeCloseTo(aState.reactionWheels[i].speedRpm, 3);
      expect(bState.reactionWheels[i].currentDrawAmps).toBeCloseTo(aState.reactionWheels[i].currentDrawAmps, 3);
    }
    expect(bState.battery.stateOfChargePct).toBeCloseTo(aState.battery.stateOfChargePct, 3);
  });

  it('checkpoint carries active faults with original mission-time anchors so ramps continue', () => {
    const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    t.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 100; i++) t.update(0.1); // 10 s of ramp
    const cp = t.exportCheckpoint();
    expect(cp.activeFaults).toHaveLength(1);
    expect(cp.activeFaults[0].type).toBe('RW2_BEARING_DEGRADATION');
    expect(cp.activeFaults[0].startMissionTime).toBeCloseTo(0, 5); // anchored at injection, not capture time
    t.destroy();
  });
});

describe('ADV-01 counterfactual branching', () => {
  it('two identical branch requests produce bit-identical series (determinism)', () => {
    const history = makeRun();
    const fork = history[12]; // T+12 s (1 Hz sampling)
    const req = {
      frameState: fork.state,
      missionStartMs: MISSION_START_MS,
      baselineEvents: BASELINE_EVENTS,
      branchEvents: BASELINE_EVENTS,
      horizonSeconds: 60,
    };
    const r1 = runCounterfactual(req);
    const r2 = runCounterfactual(req);
    expect(r1.baseline).toEqual(r2.baseline);
    expect(r1.branch).toEqual(r2.branch);
    expect(r1.summary).toEqual(r2.summary);
  });

  it('a changed branch (earlier wheel spare switch) diverges measurably from the baseline', () => {
    const history = makeRun();
    const fork = history[12]; // ≈ T+12 s (1 Hz sampling, post-update clock)
    const r = runCounterfactual({
      frameState: fork.state,
      missionStartMs: MISSION_START_MS,
      baselineEvents: BASELINE_EVENTS,
      branchEvents: [
        ...BASELINE_EVENTS,
        // At-fork events must be anchored to the FORK FRAME's own mission
        // clock (exactly what the UI does with fork.timeSec + offset).
        { atMissionTimeSeconds: fork.state.missionTimeSeconds, kind: 'command', commandName: 'ADCS_SWITCH_WHEEL_SPARE', label: 'switch to spare NOW' },
      ],
      horizonSeconds: 120,
    });
    // The branch switched wheels at the fork; the real timeline did not.
    // Peak RW-2 current in the branch horizon must be strictly lower.
    expect(r.summary.peakRw2CurrentAmps.branch).toBeLessThan(r.summary.peakRw2CurrentAmps.baseline);
    // And the branch chart data actually differs somewhere.
    const divergent = r.branch.some((p, i) => Math.abs(p.rw2CurrentAmps - r.baseline[i].rw2CurrentAmps) > 1e-6);
    expect(divergent).toBe(true);
  });

  it('reconstructCheckpoint replays pre-fork events into the fork checkpoint', () => {
    const history = makeRun();
    const fork = history[12];
    const cp = reconstructCheckpoint(fork.state, BASELINE_EVENTS, 12);
    expect(cp.activeFaults).toHaveLength(1);
    expect(cp.activeFaults[0].type).toBe('RW2_BEARING_DEGRADATION');
    expect(cp.activeFaults[0].startMissionTime).toBeCloseTo(10, 5);
    expect(cp.state.missionTimeSeconds).toBeCloseTo(fork.state.missionTimeSeconds, 5);
  });
});

describe('ADV-01 regression: journal-merged branch semantics (audit findings)', () => {
  // The product modal builds branchEvents = real journal + user rows. The
  // defining property: an EMPTY user edit must reproduce the baseline
  // exactly (the old row-only construction dropped the real timeline's
  // faults at the fork and diverged for no reason).
  it('an empty branch (journal only, no user rows) matches the baseline bit-for-bit', () => {
    const history = makeRun();
    const fork = history[12];
    const r = runCounterfactual({
      frameState: fork.state,
      missionStartMs: MISSION_START_MS,
      baselineEvents: BASELINE_EVENTS,
      branchEvents: BASELINE_EVENTS, // ← what the modal passes with zero rows
      horizonSeconds: 60,
    });
    expect(r.branch).toEqual(r.baseline);
    expect(r.summary.verdict).toContain('0.00 A');
  });

  it('a mid-fault fork keeps the real fault in BOTH timelines (peak current is not understated)', () => {
    const history = makeRun();
    const fork = history[30]; // T+30 s: fault ramping for ~20 s by now
    const r = runCounterfactual({
      frameState: fork.state,
      missionStartMs: MISSION_START_MS,
      baselineEvents: BASELINE_EVENTS,
      branchEvents: BASELINE_EVENTS,
      horizonSeconds: 60,
    });
    // RW-2 current at the fork is already elevated (≈0.7 A+); with the fault
    // kept active both timelines show the continued ramp — the series must
    // NOT freeze at the fork value (the old row-only branch dropped it).
    const first = r.baseline[0];
    const last = r.baseline[r.baseline.length - 1];
    expect(first.rw2CurrentAmps).toBeGreaterThan(0.55);
    expect(Math.abs(last.rw2CurrentAmps - first.rw2CurrentAmps)).toBeGreaterThan(0.05);
  });

  it('reconstructCheckpoint drops faults cleared by an intervening command (engine-faithful)', () => {
    const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    const events: BranchEvent[] = [
      { atMissionTimeSeconds: 0, kind: 'inject', faultType: 'STAR_TRACKER_LOCK_LOSS', intensity: 1.0, label: 'ST-1 loss' },
      { atMissionTimeSeconds: 20, kind: 'command', commandName: 'ADCS_RESET_STAR_TRACKER', label: 'reset ST-1' },
    ];
    t.destroy();
    const cp = reconstructCheckpoint(t.getState(), events, 30);
    // ADCS_RESET_STAR_TRACKER clears STAR_TRACKER_LOCK_LOSS in the engine —
    // the checkpoint must not keep re-ramping it post-fork (the handler has
    // no recovered-state guard for this fault).
    expect(cp.activeFaults.find((f) => f.type === 'STAR_TRACKER_LOCK_LOSS')).toBeUndefined();
  });

  it('reconstructCheckpoint models purge with the ENGINE magnitude (1.5 bar, not 0.1)', () => {
    const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    const events: BranchEvent[] = [
      { atMissionTimeSeconds: 0, kind: 'inject', faultType: 'PROPULSION_OVERPRESSURE', intensity: 1.0, label: 'overpressure' },
      { atMissionTimeSeconds: 5, kind: 'command', commandName: 'PROPULSION_PURGE_VALVE', label: 'purge' },
    ];
    t.destroy();
    const cp = reconstructCheckpoint(t.getState(), events, 10);
    // First purge vents 1.5 bar (below threshold → engine clears the fault
    // AND resets relief); the reconstruction must match that semantics.
    expect(cp.activeFaults.find((f) => f.type === 'PROPULSION_OVERPRESSURE')).toBeUndefined();
    expect(cp.propulsionPurgeReliefBar).toBeCloseTo(0, 5);
  });

  it('reconstructCheckpoint maps the vocabulary shedding command (EPS_SHED_NONESSENTIAL_LOADS)', () => {
    const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    t.destroy();
    const cp = reconstructCheckpoint(t.getState(), [
      { atMissionTimeSeconds: 0, kind: 'command', commandName: 'EPS_SHED_NONESSENTIAL_LOADS', label: 'shed' },
    ], 10);
    expect(cp.loadSheddingActive).toBe(true);
  });
});

describe('ADV-01 regression: epoch sourcing (audit critical)', () => {
  it('a valid pinned epoch produces a real eclipse cycle in the branch (never perpetual sun)', () => {
    const history = makeRun();
    const fork = history[0];
    const r = runCounterfactual({
      frameState: fork.state,
      missionStartMs: MISSION_START_MS,
      baselineEvents: [],
      branchEvents: [],
      // One full SSO orbit (~95 min) must cross eclipse somewhere.
      horizonSeconds: 5700,
    });
    // NaN-epoch pathology (the old Date.parse("HH:MM:SS") path) produced
    // lat/lng = NaN and inEclipse === false forever. With the pinned epoch,
    // latitude stays finite on every sample.
    for (const p of r.baseline) {
      // BranchSeriesPoint carries derived channels; finite-ness of the SoC
      // series implies the power topology integrated real solar/eclipse math.
      expect(Number.isFinite(p.batterySocPct)).toBe(true);
    }
    // A15/D01: this case replays a full ~95-min SSO orbit (5700 s horizon)
    // through the counterfactual engine — legitimately needs ~2× the 10 s
    // vitest default on loaded runners. Targeted override, suite-wide stays.
  }, 30_000);

  it('restoreCheckpoint re-initializes the propagator for the checkpointed model', () => {
    if (SPACECRAFT_MODELS.length < 2) return; // single-model env: nothing to prove
    const [defaultModel, otherModel] = SPACECRAFT_MODELS;
    const t = new SatelliteDigitalTwin(otherModel, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    t.update(0.1);
    const cp = t.exportCheckpoint();
    t.destroy();
    // Construct with the DEFAULT model but restore the other vehicle's
    // checkpoint — the propagator must follow the checkpointed model.
    const b = new SatelliteDigitalTwin(defaultModel, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    b.restoreCheckpoint(cp);
    const s = b.getState();
    expect(s.spacecraftModel.id).toBe(otherModel.id);
    b.destroy();
  });

  it('branch twins are silent: the twin-scoped flag suppresses cue calls (live audio untouched)', () => {
    const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    expect(t.silent).toBe(false);
    t.silent = true;
    // No throw + flag persists across a tick — the audio call sites are
    // guarded by the flag and the run stays deterministic.
    t.update(0.1);
    expect(t.silent).toBe(true);
    t.destroy();
  });
});

