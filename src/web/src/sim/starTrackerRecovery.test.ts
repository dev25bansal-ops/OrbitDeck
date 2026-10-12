/**
 * WEB-B2 (asymmetry): the STAR_TRACKER_LOCK_LOSS fault is the ONE fault with no
 * recovery path on a generic clear.
 *
 * The other three degraded-telemetry faults each own a recovery tail
 * (`recoveryTailKeyForFault` / `scheduleRecoveryTailForFault` /
 * `synthesizeRecoveryTail`) so that when the fault clears, its degraded readings
 * decay back to nominal inside update() instead of freezing at their faulted
 * values:
 *   - RW2_BEARING_DEGRADATION       -> 'rw2_recovery'
 *   - BATTERY_CELL2_THERMAL_RUNAWAY -> 'cell2_recovery'
 *   - PROPULSION_OVERPRESSURE       -> 'prop_recovery'
 *
 * STAR_TRACKER_LOCK_LOSS is missing from all three functions (`recoveryTailKeyForFault`
 * returns null for it). The star-tracker fault handler in update() is the ONLY
 * writer of st1.locked / trackedStars / validRate / status, so the moment a
 * generic clear removes the fault (clearFault or clearAllFaults — e.g. the
 * instructor "clear all", a campaign restart, a failover replay) the readings
 * freeze at their faulted values:
 *
 *   Measured on the real twin (this file's repro, before the fix):
 *     inject + 5 ticks      locked=false trackedStars=1 validRate=false status=critical
 *     clearAllFaults + 10s  locked=false trackedStars=1 validRate=false status=critical
 *                           activeFaults=0, globalHealth recovering toward 100
 *
 * i.e. a spacecraft with NO active faults and a recovering health gauge still
 * reports its primary star tracker as CRITICAL and unlocked forever. The
 * command path (ADCS_RESET_STAR_TRACKER / ADCS_SWITCH_SECONDARY_STAR_TRACKER)
 * does restore it, which is why the defect hides in the operator UI — but the
 * generic clear, the campaign restart and the branch/counterfactual fork all go
 * through clearFault/clearAllFaults/restoreCheckpoint and hit the freeze.
 *
 * These tests pin the recovery the other three faults already get. Determinism:
 * missionStartMs pinned, live feeds off — no assertion depends on wall clock.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
/** The tail's own duration (RECOVERY_TAIL_DURATION_SEC = 10 s) — 11 ticks of 1 s
 *  is safely past it, matching the sibling propulsionRecovery suite. */
const TAIL_SETTLE_TICKS = 11;

let twin: SatelliteDigitalTwin;

function makeTwin(): SatelliteDigitalTwin {
  const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  t.silent = true;
  return t;
}

beforeEach(() => {
  twin = makeTwin();
});
afterEach(() => {
  twin.destroy();
});

const st1 = () => twin.getStateRef().starTrackers.find((s) => s.id === 1)!;

/** The seed's nominal ST-1 star count (the authoritative "recovered" target). */
function nominalStarCount(): number {
  const ref = makeTwin();
  const n = ref.getStateRef().starTrackers.find((s) => s.id === 1)!.trackedStars;
  ref.destroy();
  return n;
}

/** Drive the fault until it has actually degraded the tracker, then assert that. */
function armFault(): void {
  twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1.0);
  for (let i = 0; i < 5; i++) twin.update(0.1);
  expect(st1().locked, 'precondition: the fault unlocked the tracker').toBe(false);
  expect(st1().status, 'precondition: the fault drove the tracker to critical').toBe('critical');
}

/** Let the recovery window elapse. */
function settleTail(): void {
  for (let i = 0; i < TAIL_SETTLE_TICKS; i++) twin.update(1);
}

describe('STAR_TRACKER_LOCK_LOSS recovers on a generic clear (WEB-B2 asymmetry)', () => {
  it('clearAllFaults restores the tracker to nominal instead of freezing it critical', () => {
    armFault();
    const beforeClear = twin.exportCheckpoint().activeFaults.length;
    expect(beforeClear).toBe(1);

    twin.clearAllFaults();
    expect(twin.exportCheckpoint().activeFaults).toHaveLength(0);

    settleTail();

    // The whole point of the tail: with no active fault the tracker must be
    // nominal again. Pre-fix every one of these stays frozen at its faulted value.
    expect(st1().status).toBe('nominal');
    expect(st1().locked).toBe(true);
    expect(st1().validRate).toBe(true);
    expect(st1().trackedStars).toBe(nominalStarCount());
  });

  it('a single-fault clearFault (not just clearAll) also recovers the tracker', () => {
    armFault();
    twin.clearFault('STAR_TRACKER_LOCK_LOSS');
    expect(twin.exportCheckpoint().activeFaults).toHaveLength(0);

    settleTail();

    expect(st1().status).toBe('nominal');
    expect(st1().locked).toBe(true);
    expect(st1().validRate).toBe(true);
    expect(st1().trackedStars).toBe(nominalStarCount());
  });

  it('the recovery is not vacuous — a re-injected lock loss re-owns the telemetry', () => {
    armFault();
    twin.clearAllFaults();
    settleTail();
    expect(st1().status, 'settled to nominal first').toBe('nominal');

    // WEB-B2 inject contract: re-injecting cancels any pending tail so the
    // fault ramp owns the reading again.
    twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1.0);
    for (let i = 0; i < 5; i++) twin.update(0.1);
    expect(st1().locked).toBe(false);
    expect(st1().status).toBe('critical');
  });

  it('a checkpoint restored mid-recovery re-synthesizes the tail instead of freezing', () => {
    armFault();
    twin.clearAllFaults();
    // Fork within the recovery window (a few ticks after the clear).
    for (let i = 0; i < 3; i++) twin.update(1);
    const degraded = {
      locked: st1().locked,
      status: st1().status,
    };
    // The fork really captured a not-yet-recovered frame.
    expect(degraded.status).toBe('critical');

    const forked = makeTwin();
    try {
      forked.restoreCheckpoint(twin.exportCheckpoint());
      for (let i = 0; i < TAIL_SETTLE_TICKS; i++) forked.update(1);
      const s1 = forked.getStateRef().starTrackers.find((s) => s.id === 1)!;
      expect(s1.status).toBe('nominal');
      expect(s1.locked).toBe(true);
      expect(s1.validRate).toBe(true);
      expect(s1.trackedStars).toBe(nominalStarCount());
    } finally {
      forked.destroy();
    }
  });
});
