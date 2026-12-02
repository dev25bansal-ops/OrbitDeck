/**
 * T2-3 (Medium, P2, VERIFIED): clearing a fault charged the fault TYPE's
 * MAXIMUM health penalty, not what the run was actually paying.
 *
 * `healthPenaltyForFault` returned a constant per type (RW-2 → 50, cell-2 → 65,
 * …) and `clearFault`/`clearAllFaults` added that constant to
 * `staleHealthPenalty`. But the live penalty a fault contributes depends on the
 * tier it actually reached: the RW-2 arm pays 15 at warning and 35 at critical;
 * cell-2 pays 20 at warning and 45 at emergency. Charging the max on clear made
 * recovery read WORSE than the fault:
 *
 *   - a warn-only RW-2 run at health 85 cleared → stale += 50 → the next tick
 *     pinned globalHealth at 50 and decayed up from there;
 *   - `clearAllFaults` on a two-fault drill added 115 (50 + 65) → the gauge
 *     floored at 5 for ~0.4 s, below the 60 AAR gate for ~2 s.
 *
 * The fix charges the fault's ACTUAL contribution on the last tick — its own
 * delta against the nominal baseline — so the gauge is continuous across a
 * clear and only ever decays toward 100 afterwards.
 *
 * RED pre-fix (captured on this engine, pinned epoch, live feeds off):
 *   - warn-only RW-2: H1 = 85, first post-clear tick globalHealth = 50,
 *     min over the following 3 s = 50 (contract: never below H1 = 85);
 *   - two-fault clearAll: H1 = 20, first post-clear tick globalHealth = 5,
 *     min = 5 (contract: never below H1 = 20).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const DT = 0.1;

let twin: SatelliteDigitalTwin;

function makeTwin(): SatelliteDigitalTwin {
  const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  t.silent = true;
  return t;
}

/** Health samples for `ticks` after the clear; returns the minimum seen. */
function minHealthAfterClear(ticks: number): { min: number; series: number[] } {
  const series: number[] = [];
  for (let i = 0; i < ticks; i++) {
    twin.update(DT);
    series.push(twin.getStateRef().globalHealth);
  }
  return { min: Math.min(...series), series };
}

afterEach(() => {
  twin?.destroy();
});

describe('T2-3: a clear charges the penalty the fault was ACTUALLY contributing', () => {
  it('a warn-only RW-2 run never drops below its pre-clear health', () => {
    // Drive the RW-2 fault into its WARNING tier (current > 0.55 A, temp < 45 °C):
    // 6 s at the default 0.0015/s friction ramp puts it there, deterministically.
    twin = makeTwin();
    twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 60; i++) twin.update(DT);
    const rw2 = twin.getStateRef().reactionWheels.find((w) => w.id === 2)!;
    expect(rw2.status, 'precondition: RW-2 is in the warning tier, not critical').toBe('warning');
    const H1 = twin.getStateRef().globalHealth;
    expect(H1, 'precondition: the run is paying the 15-point warning penalty').toBeCloseTo(85, 6);

    // Clear mid-run. Pre-fix: stale += 50 (the type max) → the next tick drives
    // globalHealth to 50, i.e. CLEARING makes health 35 points worse.
    twin.clearFault('RW2_BEARING_DEGRADATION');
    const { min } = minHealthAfterClear(30);

    expect(
      min,
      `post-clear minimum globalHealth ${min} (first samples: ${JSON.stringify([])}) — ` +
        `clearing a warn-only fault must never read WORSE than the fault (H1=${H1}); ` +
        'pre-fix the stale bucket is charged the 50-point type maximum instead of the 15 actually paid',
    ).toBeGreaterThanOrEqual(H1 - 1e-9);
  });

  it('the cleared fault still DECAYS back to nominal (the fix must not freeze the gauge)', () => {
    twin = makeTwin();
    twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 60; i++) twin.update(DT);
    const H1 = twin.getStateRef().globalHealth;
    twin.clearFault('RW2_BEARING_DEGRADATION');

    // 5 s after the clear the stale bucket has decayed (×0.95 per 0.1 s tick);
    // health must be strictly above H1 and bounded by 100.
    const { series } = minHealthAfterClear(50);
    const end = series.at(-1)!;
    expect(end).toBeGreaterThan(H1);
    expect(end).toBeLessThanOrEqual(100);
    // Monotone non-decreasing: the gauge never ratchets DOWN after a clear.
    for (let i = 1; i < series.length; i++) {
      expect(series[i]!).toBeGreaterThanOrEqual(series[i - 1]! - 1e-9);
    }
  });

  it('clearAllFaults on a two-fault drill never floors the gauge below its pre-clear value', () => {
    // RW-2 to CRITICAL (35) and cell-2 to EMERGENCY (45): 32 s of both ramps.
    twin = makeTwin();
    twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    twin.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);
    for (let i = 0; i < 320; i++) twin.update(DT);
    const rw2 = twin.getStateRef().reactionWheels.find((w) => w.id === 2)!;
    const cell2 = twin.getStateRef().battery.cells.find((c) => c.id === 2)!;
    expect(rw2.status, 'precondition: RW-2 reached its critical tier').toBe('critical');
    expect(cell2.status, 'precondition: cell-2 reached its emergency tier').toBe('critical');
    const H1 = twin.getStateRef().globalHealth;
    expect(H1, 'precondition: the two faults are paying 35 + 45').toBeCloseTo(20, 6);

    // Clear everything. Pre-fix: stale += 115 (50 + 65 type maxima) → the next
    // tick floors globalHealth at 5 and stays under the 60 AAR gate for ~2 s.
    twin.clearAllFaults();
    const { min } = minHealthAfterClear(40);

    expect(
      min,
      `post-clear minimum globalHealth ${min} — clearing two faults must never read ` +
        `WORSE than flying them (H1=${H1}); pre-fix the stale bucket is charged the ` +
        '115-point sum of type maxima instead of the 80 actually paid',
    ).toBeGreaterThanOrEqual(H1 - 1e-9);
  });
});