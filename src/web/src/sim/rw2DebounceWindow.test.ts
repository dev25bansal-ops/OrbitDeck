/**
 * DEFECT 1 (physics, numeric): the RW-2 FOD debounce counter never resets.
 *
 * The FOD rule (`@shared/fodThresholds` → `isFodAdcsWarning`) is "current above
 * the warning band for N **consecutive** frames". The engine's counter honours
 * the "N frames" half and silently drops the "**consecutive**" half:
 * `rw2CurrentWarningFrames` is incremented at physicsEngine.ts:962 and is NEVER
 * reset, decremented, or bounded anywhere in the file. An exhaustive trace of
 * the symbol shows exactly five sites — the declaration, the increment, the
 * gate, the checkpoint export, the checkpoint restore — and no write other
 * than `+= 1`.
 *
 * Two measurable consequences, both established by probe before the fix:
 *
 *  (a) A frame that drops BELOW the warning band contributes to the window
 *      forever. Measured: with the fault injected, the current trace is
 *          t=2.70 A=0.5522 frames=0→1   t=2.80 A=0.5035 (BELOW 0.55) frames=1
 *          t=3.00 A=0.5747 frames=1→2   t=3.10 A=0.5440 (BELOW 0.55) frames=2
 *      so the warning latched at t=3.30 s on frames=3, where only TWO of those
 *      three frames were above 0.55 A. Under a true consecutive rule it must
 *      not latch here.
 *
 *  (b) The counter LATCHES a warning on a FRESH fault with a single frame.
 *      Measured: run 30 ticks (leaving frames=2, no alarm), clearAllFaults(),
 *      then re-inject the same fault. The very first excursion latches the
 *      warning at frames=3 — three frames were never observed in that episode.
 *
 * The observable that is wrong is the ENGINE behaviour, not the private field,
 * so the tests below assert the latched/unlatched verdict and the alarm.
 * `exportCheckpoint().rw2CurrentWarningFrames` is asserted only as the
 * corroborating numeric read-out, and it is a real read of real state, not a
 * re-implementation of the rule.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';
import { SPACECRAFT_MODELS } from './spacecraftModels';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const WARN_AMPS = FOD_THRESHOLDS.adcs.rwCurrent.warningAmps;
const REQUIRED_FRAMES = FOD_THRESHOLDS.adcs.rwCurrent.warningConsecutiveFrames;

let twin: SatelliteDigitalTwin;

beforeEach(() => {
  twin = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  twin.silent = true;
});
afterEach(() => twin.destroy());

const rw2 = () => twin.getStateRef().reactionWheels.find((w) => w.id === 2)!;
const frames = () => twin.exportCheckpoint().rw2CurrentWarningFrames;
const warned = () => twin.getAlarms().some((a) => a.id === 'adcs_rw2_warn' && !a.cleared);

/** Ticks until `adcs_rw2_warn` latches, or -1 within the horizon. */
function ticksUntilLatched(horizon: number): { latchedAt: number; readings: number[] } {
  const readings: number[] = [];
  for (let i = 1; i <= horizon; i++) {
    twin.update(0.1);
    if (warned()) return { latchedAt: i, readings };
    readings.push(rw2().currentDrawAmps);
  }
  return { latchedAt: -1, readings };
}

describe('DEFECT 1: the RW-2 FOD debounce window counts CONSECUTIVE frames', () => {
  it('a below-threshold frame breaks the run, so two separated excursions do not latch', () => {
    // The excursion trace measured pre-fix (tick n = n * 0.1 s of mission time):
    //   n=27 I=0.5522 ABOVE   n=28 I=0.5035 below   n=29 I=0.5114 below
    //   n=30 I=0.5747 ABOVE   n=31 I=0.5440 below   n=32 I=0.5325 below
    //   n=33 I=0.5776 ABOVE   <- pre-fix latched HERE, on frames=3
    // So every excursion is a run of exactly ONE above-band frame, separated by
    // below-band frames, and a consecutive rule can never reach 3.
    twin.injectFault('RW2_BEARING_DEGRADATION', 1);
    for (let i = 0; i < 26; i++) twin.update(0.1);
    expect(rw2().currentDrawAmps).toBeLessThan(WARN_AMPS);

    // n = 27: above the band — frame 1 of run #1.
    twin.update(0.1);
    expect(rw2().currentDrawAmps).toBeGreaterThan(WARN_AMPS);
    expect(frames()).toBe(1);

    // n = 28, 29: back BELOW the band. These frames must break the run.
    twin.update(0.1);
    expect(rw2().currentDrawAmps).toBeLessThan(WARN_AMPS);
    expect(frames(), 'a below-threshold frame must not count toward the window').toBe(0);
    twin.update(0.1);
    expect(rw2().currentDrawAmps).toBeLessThan(WARN_AMPS);
    expect(frames()).toBe(0);

    // n = 30: above again — frame 1 of run #2, not frame 2 of run #1.
    twin.update(0.1);
    expect(rw2().currentDrawAmps).toBeGreaterThan(WARN_AMPS);
    expect(frames()).toBe(1);
    expect(warned(), 'two isolated frames cannot satisfy a 3-frame window').toBe(false);

    // n = 31, 32: below again.
    twin.update(0.1);
    expect(rw2().currentDrawAmps).toBeLessThan(WARN_AMPS);
    expect(frames()).toBe(0);
    twin.update(0.1);
    expect(rw2().currentDrawAmps).toBeLessThan(WARN_AMPS);
    expect(frames()).toBe(0);

    // n = 33: above again — frame 1 of run #3. The pre-fix code latched the
    // warning HERE (frames=3) off three non-consecutive frames.
    twin.update(0.1);
    expect(rw2().currentDrawAmps).toBeGreaterThan(WARN_AMPS);
    expect(frames()).toBe(1);
    expect(
      warned(),
      'the FOD rule is N CONSECUTIVE frames; three excursions separated by ' +
        'below-band frames must not raise adcs_rw2_warn',
    ).toBe(false);
  });

  it('a genuine run of N consecutive above-band frames still latches', () => {
    // Anti-vacuity: the test above must not be satisfiable by simply never
    // latching. The fault ramps, so a long enough run does produce N consecutive
    // frames above the band; the fix must preserve that.
    twin.injectFault('RW2_BEARING_DEGRADATION', 1);
    const { latchedAt } = ticksUntilLatched(2000);
    expect(latchedAt, 'a sustained excursion must still raise the FOD warning').toBeGreaterThan(0);
    expect(frames()).toBeGreaterThanOrEqual(REQUIRED_FRAMES);
  });

  it('the window is re-armed on fault clear, so a re-injected fault cannot latch instantly', () => {
    // Drive until the window is part-accumulated. The exact count depends on
    // where the noise trace last crossed the band, so the test asserts only
    // that a non-zero window exists to carry — that is the precondition the
    // clear must destroy.
    twin.injectFault('RW2_BEARING_DEGRADATION', 1);
    for (let i = 0; i < 120 && frames() === 0; i++) twin.update(0.1);
    expect(frames(), 'precondition: the fault builds a non-zero debounce window').toBeGreaterThan(0);
    const carried = frames();

    twin.clearAllFaults();
    expect(frames(), 'clearing the fault must re-arm the debounce window').toBe(0);

    // The pre-fix engine carried `carried` stale frames into the new episode and
    // latched the warning at REQUIRED_FRAMES total — frames this episode never
    // observed. Post-fix the new episode must earn the latch on its own run.
    twin.injectFault('RW2_BEARING_DEGRADATION', 1);
    let latchedAt = -1;
    let firstExcursionAt = -1;
    for (let i = 1; i <= 200; i++) {
      twin.update(0.1);
      if (firstExcursionAt < 0 && rw2().currentDrawAmps > WARN_AMPS) firstExcursionAt = i;
      if (warned()) { latchedAt = i; break; }
    }
    expect(latchedAt, 'the re-armed window must still be able to latch').toBeGreaterThan(0);
    expect(
      latchedAt - firstExcursionAt + 1,
      `the warning latched ${carried} frame(s) after the first above-band frame of ` +
        'the NEW episode — evidence it was counting the PREVIOUS episode',
    ).toBeGreaterThanOrEqual(REQUIRED_FRAMES);
  });

  it('a model swap re-arms the window instead of inheriting the previous vehicle', () => {
    twin.injectFault('RW2_BEARING_DEGRADATION', 1);
    for (let i = 0; i < 120 && frames() === 0; i++) twin.update(0.1);
    expect(frames()).toBeGreaterThan(0);

    twin.setSpacecraftModel(SPACECRAFT_MODELS[2]!);
    expect(
      frames(),
      'setSpacecraftModel clears every other piece of per-vehicle fault state; ' +
        'the RW-2 FOD window must not survive the swap',
    ).toBe(0);
  });

  it('a cleared fault does not leave the wheel latched in the warning status', () => {
    // Status follows the recovery tail. A generic clear schedules `rw2_recovery`,
    // which drives the wheel's telemetry back to nominal over the tail window and
    // snaps status to 'nominal' only at settlement (~10 s). The meaningful
    // contract is the END state: after the tail the wheel is NOMINAL (not
    // 'warning', not 'critical') — asserting one single tick's `not 'critical'`
    // proved nothing (status is 'warning' at 0.1 s, which the old assertion
    // accepted vacuously).
    twin.injectFault('RW2_BEARING_DEGRADATION', 1);
    ticksUntilLatched(400);
    twin.clearAllFaults();
    // 110 ticks of 0.1 s = 11 s of nominal mission time — comfortably past the
    // 10 s tail duration. (Not exactly 100 ticks: 100×0.1 accumulates to
    // 9.999…s in floating point, one tick short of the boundary, so the snap
    // would not yet have fired. The sibling propulsionRecovery suite uses the
    // same over-margin.)
    for (let i = 0; i < 110; i++) twin.update(0.1);
    expect(rw2().status).toBe('nominal');
    expect(rw2().currentDrawAmps).toBeLessThanOrEqual(FOD_THRESHOLDS.adcs.rwCurrent.nominalMaxAmps + 0.01);
  });
});
