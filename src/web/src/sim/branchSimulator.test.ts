/**
 * W59: checkpoint reconstruction (`reconstructCheckpoint`) — the event replay
 * that decides what a forked "what-if" run inherits.
 *
 * `runCounterfactual`'s validity rests entirely on this function rebuilding the
 * fork frame's fault state from a recorded event log. The existing suites cover
 * the happy path (inject → fork) and the verdict strings; the branches below
 * were measured at 0% and are where a silent divergence would hide:
 *
 *   - a RE-injection of an already-active fault (it updates intensity/params/
 *     anchor IN PLACE rather than pushing a second entry),
 *   - the engine-faithful clearing commands,
 *   - the PROPULSION_PURGE_VALVE replay, which is deliberately NOT treated as
 *     an unconditional clear — it only clears once the vented manifold reaches
 *     the engine's own 21.0 bar threshold,
 *   - load-shedding latch state,
 *   - the `at-fork` boundary: an event AT the fork belongs to the POST-fork
 *     timeline and must NOT be folded into the checkpoint.
 */
import { describe, it, expect } from 'vitest';
import { reconstructCheckpoint, type BranchEvent } from './branchSimulator';
import { CHECKPOINT_VERSION, SatelliteDigitalTwin } from './physicsEngine';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

/** A frame at a known mission time, produced by the real engine. */
function frameAt(missionTimeSeconds: number) {
  const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  // Tick-COUNTED, not time-accumulated: summing 0.1 in a loop drifts, and the
  // reconstruction assertions below compare against exact mission times.
  for (let i = 0, n = Math.round(missionTimeSeconds / 0.1); i < n; i++) twin.update(0.1);
  const state = twin.getState();
  twin.destroy();
  return state;
}

const ev = (partial: Partial<BranchEvent> & { atMissionTimeSeconds: number; kind: BranchEvent['kind'] }): BranchEvent => ({
  label: partial.kind,
  ...partial,
} as BranchEvent);

describe('W59: reconstructCheckpoint — injection replay', () => {
  const frame = frameAt(10);

  it('an injection BEFORE the fork is reconstructed with its original ramp anchor', () => {
    const cp = reconstructCheckpoint(frame, [ev({ atMissionTimeSeconds: 4, kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.5 })], 10);
    expect(cp.activeFaults).toHaveLength(1);
    // The ramp must continue from the REAL phase, not restart at the fork.
    expect(cp.activeFaults[0]!.startMissionTime).toBe(4);
    expect(cp.activeFaults[0]!.intensity).toBe(1.5);
  });

  it('an injection AT the fork is NOT folded in — it belongs to the post-fork timeline', () => {
    // Strictly-before is the rule (`>= forkT` breaks). Folding an at-fork event
    // here would double-apply it against the post-fork timeline that owns it.
    const cp = reconstructCheckpoint(frame, [ev({ atMissionTimeSeconds: 10, kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION' })], 10);
    expect(cp.activeFaults).toHaveLength(0);
  });

  it('a RE-injection updates in place rather than pushing a second fault entry', () => {
    const cp = reconstructCheckpoint(frame, [
      ev({ atMissionTimeSeconds: 2, kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1.0 }),
      ev({ atMissionTimeSeconds: 6, kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 2.0 }),
    ], 10);
    expect(cp.activeFaults).toHaveLength(1);
    expect(cp.activeFaults[0]!.intensity).toBe(2);
    // The anchor moves to the re-injection, which restarts the ramp by design.
    expect(cp.activeFaults[0]!.startMissionTime).toBe(6);
  });

  it('events are replayed in mission-time order regardless of array order', () => {
    const shuffled = [
      ev({ atMissionTimeSeconds: 8, kind: 'inject', faultType: 'STAR_TRACKER_LOCK_LOSS' }),
      ev({ atMissionTimeSeconds: 2, kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION' }),
    ];
    const cp = reconstructCheckpoint(frame, shuffled, 10);
    // Order matters because a clear at t=5 must wipe the t=2 injection but
    // leave the t=8 one standing.
    expect(cp.activeFaults.map((f) => f.type).sort()).toEqual(['RW2_BEARING_DEGRADATION', 'STAR_TRACKER_LOCK_LOSS']);
  });

  it('a clear wipes every active fault', () => {
    const cp = reconstructCheckpoint(frame, [
      ev({ atMissionTimeSeconds: 2, kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION' }),
      ev({ atMissionTimeSeconds: 3, kind: 'inject', faultType: 'STAR_TRACKER_LOCK_LOSS' }),
      ev({ atMissionTimeSeconds: 5, kind: 'clear' }),
    ], 10);
    expect(cp.activeFaults).toHaveLength(0);
  });

  it('the returned state is a deep clone — mutating it cannot reach the frame', () => {
    const cp = reconstructCheckpoint(frame, [], 10);
    cp.state.globalHealth = 1;
    expect(frame.globalHealth).not.toBe(1);
  });
});

describe('W59: reconstructCheckpoint — engine-faithful command replay', () => {
  const frame = frameAt(10);
  const injected = (faultType: string, at = 2) => ev({ atMissionTimeSeconds: at, kind: 'inject', faultType });

  it.each([
    ['ADCS_SWITCH_WHEEL_SPARE', 'RW2_BEARING_DEGRADATION'],
    ['EPS_ISOLATE_BATTERY_CELL', 'BATTERY_CELL2_THERMAL_RUNAWAY'],
    ['ADCS_RESET_STAR_TRACKER', 'STAR_TRACKER_LOCK_LOSS'],
    ['ADCS_SWITCH_SECONDARY_STAR_TRACKER', 'STAR_TRACKER_LOCK_LOSS'],
  ])('%s clears %s', (commandName, faultType) => {
    const cp = reconstructCheckpoint(frame, [injected(faultType), ev({ atMissionTimeSeconds: 5, kind: 'command', commandName })], 10);
    expect(cp.activeFaults.map((f) => f.type)).not.toContain(faultType);
  });

  it('a clearing command leaves UNRELATED faults active', () => {
    const cp = reconstructCheckpoint(frame, [
      injected('RW2_BEARING_DEGRADATION'),
      injected('STAR_TRACKER_LOCK_LOSS', 3),
      ev({ atMissionTimeSeconds: 5, kind: 'command', commandName: 'ADCS_SWITCH_WHEEL_SPARE' }),
    ], 10);
    expect(cp.activeFaults.map((f) => f.type)).toEqual(['STAR_TRACKER_LOCK_LOSS']);
  });

  it('an unknown command is a no-op, not a blanket clear', () => {
    const cp = reconstructCheckpoint(frame, [
      injected('RW2_BEARING_DEGRADATION'),
      ev({ atMissionTimeSeconds: 5, kind: 'command', commandName: 'SOME_COMMAND_THAT_DOES_NOT_EXIST' }),
    ], 10);
    expect(cp.activeFaults).toHaveLength(1);
  });
});

describe('W59: reconstructCheckpoint — propulsion purge semantics', () => {
  // NB: the fork must be at or AFTER every event replayed below — the loop
  // breaks on `atMissionTimeSeconds >= forkT` because at-fork events belong to
  // the post-fork timeline. The frame itself is just a shape carrier.
  const frame = frameAt(10);
  const FORK_T = 30;
  const purge = (at: number) => ev({ atMissionTimeSeconds: at, kind: 'command', commandName: 'PROPULSION_PURGE_VALVE' });

  it('a purge with NO overpressure ramp zeroes the relief and changes nothing', () => {
    // Matches the engine: nothing to vent, so the relief accumulator resets.
    const cp = reconstructCheckpoint(frame, [purge(3)], FORK_T);
    expect(cp.propulsionPurgeReliefBar).toBe(0);
    expect(cp.activeFaults).toHaveLength(0);
  });

  it('a purge that cannot reach the clear threshold KEEPS the fault and the relief', () => {
    // Engine ramp (branchSimulator module constants):
    //   vented = 18.2 + elapsed*0.12*intensity - relief,  cleared at <= 21.0
    // Injected at t=1, purged at t=26, intensity 3:
    //   18.2 + 25*0.12*3 - 1.5 = 25.7 bar, still above 21.0 -> the fault AND
    // the accumulated relief must BOTH survive. This is exactly why the purge
    // is replayed against the ramp instead of being treated as a clearing
    // command — a single vent is not a recovery.
    const cp = reconstructCheckpoint(frame, [
      ev({ atMissionTimeSeconds: 1, kind: 'inject', faultType: 'PROPULSION_OVERPRESSURE', intensity: 3 }),
      purge(26),
    ], FORK_T);
    expect(cp.activeFaults.map((f) => f.type)).toContain('PROPULSION_OVERPRESSURE');
    expect(cp.propulsionPurgeReliefBar).toBeCloseTo(1.5, 9);
  });

  it('a ramp still under the threshold at its BASE clears on the first vent', () => {
    // The seeded manifold is 18.2 bar, already below 21.0, so a fault injected
    // this recently has nothing to vent — the engine's clear branch fires and
    // zeroes the relief. Pins that the replay is genuinely arithmetic and not
    // "always clear" / "never clear".
    const cp = reconstructCheckpoint(frame, [
      ev({ atMissionTimeSeconds: 25, kind: 'inject', faultType: 'PROPULSION_OVERPRESSURE', intensity: 1 }),
      purge(26),
    ], FORK_T);
    expect(cp.activeFaults).toHaveLength(0);
    expect(cp.propulsionPurgeReliefBar).toBe(0);
  });

  it('repeated purges DO clear a high-pressure ramp and zero the relief', () => {
    // Same engine arithmetic, driven far enough that the vent reaches 21.0.
    const cp = reconstructCheckpoint(frame, [
      ev({ atMissionTimeSeconds: 1, kind: 'inject', faultType: 'PROPULSION_OVERPRESSURE', intensity: 2 }),
      purge(2), purge(3), purge(4), purge(5), purge(6), purge(7), purge(8),
    ], FORK_T);
    expect(cp.activeFaults.map((f) => f.type)).not.toContain('PROPULSION_OVERPRESSURE');
    // The engine zeroes the accumulator on the clearing vent, not before.
    expect(cp.propulsionPurgeReliefBar).toBe(0);
  });

  it('relief accumulates across purges that do NOT clear', () => {
    const cp = reconstructCheckpoint(frame, [
      ev({ atMissionTimeSeconds: 1, kind: 'inject', faultType: 'PROPULSION_OVERPRESSURE', intensity: 10 }),
      purge(26), purge(27),
    ], FORK_T);
    // 18.2 + 26*0.12*10 - 3.0 = 46.4 bar — far above the threshold, so both
    // vents accumulate instead of resetting.
    expect(cp.activeFaults.map((f) => f.type)).toContain('PROPULSION_OVERPRESSURE');
    expect(cp.propulsionPurgeReliefBar).toBeCloseTo(3.0, 9);
  });
});

describe('W59: reconstructCheckpoint — load shedding latch', () => {
  const frame = frameAt(10);
  const shed = (at: number, commandName: string) => ev({ atMissionTimeSeconds: at, kind: 'command', commandName });

  it.each(['EPS_ENABLE_EMERGENCY_SHEDDING', 'EPS_SHED_NONESSENTIAL_LOADS'])('%s latches shedding on', (commandName) => {
    expect(reconstructCheckpoint(frame, [shed(5, commandName)], 10).loadSheddingActive).toBe(true);
  });

  it.each(['EPS_DISABLE_EMERGENCY_SHEDDING', 'EPS_RESTORE_PAYLOAD_POWER'])('%s releases the latch', (commandName) => {
    const cp = reconstructCheckpoint(frame, [shed(3, 'EPS_ENABLE_EMERGENCY_SHEDDING'), shed(5, commandName)], 10);
    expect(cp.loadSheddingActive).toBe(false);
  });

  it('the latch reflects the LAST shed command, not the first', () => {
    const on = reconstructCheckpoint(frame, [shed(2, 'EPS_SHED_NONESSENTIAL_LOADS'), shed(4, 'EPS_RESTORE_PAYLOAD_POWER')], 10);
    expect(on.loadSheddingActive).toBe(false);
    const off = reconstructCheckpoint(frame, [shed(4, 'EPS_SHED_NONESSENTIAL_LOADS')], 10);
    expect(off.loadSheddingActive).toBe(true);
  });
});
// ── R-TR-3 (2026-12-02): producers must stamp the checkpoint schema version ──
//
// THE DEFECT. `restoreCheckpoint` accepts an ABSENT `version` as v1 under ANY
// CHECKPOINT_VERSION (physicsEngine.ts: "an ABSENT version is accepted as v1").
// In-tree producers emitted version-less payloads, so the I5 refusal never
// guarded the two paths that actually restore checkpoints. `reconstructCheckpoint`
// is one of them; `TwinCheckpointSeed` (twinTransport.ts) is the other, pinned
// in its own suite. Producer output must carry version === CHECKPOINT_VERSION.
describe('R-TR-3: reconstructCheckpoint stamps the checkpoint schema version', () => {
  it('the reconstructed checkpoint carries version === CHECKPOINT_VERSION', () => {
    const cp = reconstructCheckpoint(frameAt(10), [
      ev({ atMissionTimeSeconds: 4, kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION' }),
    ], 10);
    // RED pre-fix: undefined — restoreCheckpoint then accepted it as v1 under
    // any current schema, so the I5 refusal could never fire on this path.
    expect(cp.version).toBe(CHECKPOINT_VERSION);
  });

  it('an events-free reconstruction carries the version too', () => {
    // The empty-timeline path shares the same return literal; a version added
    // on only one branch would leave the common baseline fork unguarded.
    expect(reconstructCheckpoint(frameAt(10), [], 10).version).toBe(CHECKPOINT_VERSION);
  });

  it('the engine round-trips a reconstructed checkpoint without refusal', () => {
    const cp = reconstructCheckpoint(frameAt(10), [], 10);
    const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    try {
      expect(() => twin.restoreCheckpoint(cp)).not.toThrow();
    } finally {
      twin.destroy();
    }
  });
});

// ── 3D-I4 (epoch): the reconstruction carries the recording's clock ─────────
//
// The fork frame was flown under the RECORDING's epoch, and the branch twin
// used to be constructed with that same epoch, which masked the gap. Once the
// checkpoint carries the epoch (and restoreCheckpoint adopts it), the
// reconstruction must supply it — otherwise a fork restored into a twin with
// any other clock re-derives its SGP4 track from the wrong instant. The
// request already carries it (`missionStartMs`), so the producer stamps it.
describe('3D-I4: reconstructCheckpoint carries the mission epoch', () => {
  it('stamps the supplied epoch into the checkpoint', () => {
    const cp = reconstructCheckpoint(frameAt(10), [], 10, MISSION_START_MS);
    expect(cp.missionStartMs).toBe(MISSION_START_MS);
  });

  it('an omitted epoch leaves the field absent (restore keeps the twin clock)', () => {
    expect(reconstructCheckpoint(frameAt(10), [], 10).missionStartMs).toBeUndefined();
  });

  it('a fork restored into a drifted twin adopts the recording epoch', () => {
    // Same consume path runCounterfactual uses (simulateTimeline): construct
    // with any clock, restore the reconstruction, end on the recording's.
    const frameState = frameAt(10);
    const cp = reconstructCheckpoint(frameState, [], 10, MISSION_START_MS);
    const twin = new SatelliteDigitalTwin(undefined, {
      missionStartMs: MISSION_START_MS + 20 * 60_000, // drifted construction clock
      enableLiveFeeds: false,
    });
    try {
      twin.restoreCheckpoint(cp);
      expect(twin.getMissionStartMs()).toBe(MISSION_START_MS);
    } finally {
      twin.destroy();
    }
  });
});
