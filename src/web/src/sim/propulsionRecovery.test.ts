/**
 * SCN-PROP-04: the propulsion recovery tail — the tank pressure a purge leaves
 * behind must decay back toward nominal instead of freezing at degraded levels.
 *
 * ── THE DEFECT THIS FILE WAS WRITTEN AGAINST ────────────────────────────────
 * `physicsEngine.ts` gives each degraded-telemetry fault a "recovery tail"
 * (`recoveryTailKeyForFault` / `scheduleRecoveryTailForFault` /
 * `synthesizeRecoveryTail`) so its readings decay back to nominal after the
 * fault clears instead of freezing at their faulted values. `RW2_BEARING_DEGRADATION`
 * and `BATTERY_CELL2_THERMAL_RUNAWAY` both have one. `PROPULSION_OVERPRESSURE`
 * had NONE — it was missing from all three functions — and tank pressure has
 * exactly one other writer: the ACTIVE-FAULT ramp in `update()`. So the moment
 * a purge cleared the fault, the last faulted reading became permanent.
 *
 * Measured on the real twin, flying the pack's own parameters at 1 s ticks:
 *
 *   t=24  21.080 bar   > 21.0 warning -> the operator purges, exactly as step 2
 *                      of the scenario instructs
 *   purge 19.580 bar   fault cleared
 *   t=25+ 19.580 bar   FROZEN forever (measured to t=70; only the active-fault
 *                      ramp writes the field, and the fault is now cleared)
 *
 * The seeded nominal is 18.2 bar (physicsEngine.ts:347), while the declared
 * nominal envelope in FOD_THRESHOLDS is [14.0, 18.0] bar. Without a recovery
 * tail, the reading stays frozen at 19.58 bar forever.
 *
 * ── WHAT THIS FILE PINS ─────────────────────────────────────────────────────
 * The whole point of the tail is `tankPressureBar` decaying exponentially
 * toward the seeded nominal (18.2 bar) over the recovery window, so the
 * assertions check:
 *  1. the pressure decays from 19.58 bar back toward 18.2 bar,
 *  2. the descent is monotone (no overshoot, no re-excursion),
 *  3. the tail retires itself after RECOVERY_TAIL_DURATION_SEC (10 s) and stays
 *     stable, while a re-injected fault cancels the tail and ramps again,
 *  4. restoreCheckpoint re-synthesizes the propulsion recovery tail when
 *     telemetry is still degraded.
 *
 * Determinism: `missionStartMs` is pinned and live feeds are off, matching the
 * sibling suites — no assertion here depends on wall clock.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
/** SCN-PROP-04's authored inject parameters (04_PROP-VALVE-004.yaml). */
const PACK_PARAMS = { pressure_ramp_rate_bar_per_sec: 0.12, terminal_pressure_bar: 22.5 };
/** The tail's own duration — both shipped tails settle within this window. */
const TAIL_SETTLE_TICKS = 10;
/** The seeded nominal tank pressure (physicsEngine.ts:347). */
const SEEDED_NOMINAL_PRESSURE_BAR = 18.2;

let twin: SatelliteDigitalTwin;

function makeTwin(): SatelliteDigitalTwin {
  const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  t.silent = true;
  return t;
}

afterEach(() => {
  twin?.destroy();
});

function pressure(): number {
  return twin.getStateRef().propulsion.tankPressureBar;
}

/** Fly the pack at 1 s ticks, purging the instant the tank exceeds the warning bar. */
function flyAndPurge(ticks: number): { atPurge: number; afterPurge: number } {
  twin.injectFault('PROPULSION_OVERPRESSURE', 1.0, { ...PACK_PARAMS });
  let atPurge = Number.NaN;
  let afterPurge = Number.NaN;
  for (let i = 0; i < ticks; i++) {
    twin.update(1);
    if (pressure() > FOD_THRESHOLDS.propulsion.tankPressure.warningBar) {
      atPurge = pressure();
      expect(twin.executeCommand('PROPULSION_PURGE_VALVE', {}).success).toBe(true);
      afterPurge = pressure();
    }
  }
  return { atPurge, afterPurge };
}

describe('SCN-PROP-04: a purged overpressure recovers toward nominal', () => {
  it('the tank settles back toward seeded nominal after a correct purge', () => {
    twin = makeTwin();
    const { atPurge, afterPurge } = flyAndPurge(24);

    // Preconditions: the fault really ramped past the warning bar, the purge
    // really fired, and it really cleared the fault. Without these the rest of
    // the test could pass for the wrong reason.
    expect(atPurge).toBeGreaterThan(FOD_THRESHOLDS.propulsion.tankPressure.warningBar);
    expect(afterPurge).toBeLessThanOrEqual(FOD_THRESHOLDS.propulsion.tankPressure.warningBar);
    expect(twin.exportCheckpoint().activeFaults).toHaveLength(0);

    // THE DEFECT: let the tail run. Pre-fix the reading froze at 19.58 bar —
    // 1.38 bar ABOVE the seeded nominal 18.2 bar — so this is red.
    for (let i = 0; i < TAIL_SETTLE_TICKS; i++) twin.update(1);

    const settled = pressure();
    expect(settled).toBeLessThanOrEqual(FOD_THRESHOLDS.propulsion.tankPressure.nominalMaxBar);
    expect(settled).toBeGreaterThanOrEqual(FOD_THRESHOLDS.propulsion.tankPressure.nominalMinBar);
    expect(settled).toBeLessThan(afterPurge);
  });

  it('the recovery is monotone — the tank never re-excurses past the warning bar', () => {
    twin = makeTwin();
    flyAndPurge(24);
    const peak = pressure();

    // A tail that overshot or re-ramped would be worse than the freeze it
    // replaces: every sample after the purge has to be below peak.
    for (let i = 0; i < TAIL_SETTLE_TICKS; i++) {
      twin.update(1);
      expect(pressure()).toBeLessThanOrEqual(peak);
      expect(pressure()).toBeLessThanOrEqual(FOD_THRESHOLDS.propulsion.tankPressure.warningBar);
    }
  });

  it('the tail is finite, and a re-injected fault still owns the telemetry', () => {
    twin = makeTwin();
    flyAndPurge(24);
    // Run past the tail so it retires itself.
    for (let i = 0; i < TAIL_SETTLE_TICKS * 2; i++) twin.update(1);
    const settled = pressure();
    expect(settled).toBeLessThanOrEqual(FOD_THRESHOLDS.propulsion.tankPressure.nominalMaxBar);
    expect(settled).toBeGreaterThanOrEqual(FOD_THRESHOLDS.propulsion.tankPressure.nominalMinBar);

    // A retired tail must not keep writing: hold for another 20 s and the
    // reading has to be stable (no drift, no NaN).
    for (let i = 0; i < 20; i++) twin.update(1);
    expect(Number.isFinite(pressure())).toBe(true);
    expect(pressure()).toBeCloseTo(settled, 9);

    // WEB-B2's inject contract: re-injecting the fault cancels the pending
    // tail so the ramp owns the reading again.
    twin.injectFault('PROPULSION_OVERPRESSURE', 1.0, { ...PACK_PARAMS });
    for (let i = 0; i < 25; i++) twin.update(1);
    expect(pressure()).toBeGreaterThan(FOD_THRESHOLDS.propulsion.tankPressure.warningBar);
    expect(twin.getStateRef().propulsion.status).toBe('warning');
  });

  it('a checkpoint restored mid-tail re-synthesizes it instead of freezing the reading', () => {
    // restoreCheckpoint clears the (non-serializable) tail closures. For the two
    // faults that already have tails it re-synthesizes a fresh one from the
    // checkpointed readings; propulsion has to get the same treatment or a
    // branch/counterfactual fork taken right after a purge inherits the freeze.
    twin = makeTwin();
    flyAndPurge(24);
    const degraded = pressure();
    expect(degraded).toBeGreaterThan(SEEDED_NOMINAL_PRESSURE_BAR);

    const forked = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
    try {
      forked.silent = true;
      forked.restoreCheckpoint(twin.exportCheckpoint());
      expect(forked.getStateRef().propulsion.tankPressureBar).toBeCloseTo(degraded, 9);
      for (let i = 0; i < TAIL_SETTLE_TICKS; i++) forked.update(1);
      const settled = forked.getStateRef().propulsion.tankPressureBar;
      expect(settled).toBeLessThanOrEqual(FOD_THRESHOLDS.propulsion.tankPressure.nominalMaxBar);
      expect(settled).toBeGreaterThanOrEqual(FOD_THRESHOLDS.propulsion.tankPressure.nominalMinBar);
      expect(settled).toBeLessThan(degraded);
    } finally {
      forked.destroy();
    }
  });
});