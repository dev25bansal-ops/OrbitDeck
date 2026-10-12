/**
 * WAVE-4 follow-up regression pin — a criterion whose OWN number is malformed
 * must degrade to `unevaluable`, not a definitive `fail`.
 *
 * ── THE DEFECT ─────────────────────────────────────────────────────────────
 * Every numeric rule in successCriteria.ts captures its threshold with
 * `([\d.]+)`, which admits more than a number — `0.0.5`, `1.2.3`, `. ` — and the
 * predicate then does `Number(m[1])`. `Number("0.0.5")` is `NaN`, and every
 * comparison against `NaN` (`<`, `<=`, `>`, `>=`) is `false`, so the rule fell
 * through to its `fail` branch and reported the criterion as DEFINITIVELY NOT
 * MET — on a healthy spacecraft.
 *
 * That `fail` is load-bearing in the wrong direction: `evaluateScenario` counts
 * it into `failedCount`, `assessMissionSuccess` (successCriteriaWiring.ts) maps
 * `failedCount > 0` to `outcome: 'not-met'`, and `canonicalAssessment` writes
 * that outcome into the AAR record that the certificate hash signs. A typo'd
 * number in an author's criterion text therefore minted a SIGNED "not met"
 * verdict for a criterion that was never actually checked.
 *
 * The module's own contract is honest degradation (see its header): "an
 * unmatchable criterion, or one whose telemetry field does not exist, is
 * `unevaluable` — which is NOT a pass." It ALREADY degrades non-finite
 * TELEMETRY to `unevaluable` (maxAbs → `!Number.isFinite`); a non-finite
 * THRESHOLD must be treated the same way. A criterion number that isn't a
 * number means the predicate cannot evaluate — not that the spacecraft failed.
 *
 * Reachability: `scenarioSchema.ts` validates `success_criteria` as only "a
 * non-empty array of strings" — it never checks that an authored number parses,
 * so a malformed value is a legitimate input to `evaluateCriterion`.
 *
 * ── Why this file is .tsx ──────────────────────────────────────────────────
 * Same reason as aarHashOrderIndependence.test.tsx: a colocated `.test.ts` under
 * src/shared is swept into the SERVER tsconfig (whose `include` recursively
 * covers every `.ts` in `src/shared`) and reds `tsc --noEmit` (TS2307, no
 * `vitest` resolvable there). A `.tsx` stays outside that glob and runs under
 * `npx vitest run -r ../shared <file>`.
 */
import { describe, expect, it } from 'vitest';
import {
  evaluateCriterion,
  type CriteriaState,
  type CriterionContext,
} from '../../shared/successCriteria.js';

/** A clearly-healthy spacecraft: stable rates, a deselected (0 A) RW-2, RW-4
 *  spun up, tank pressure mid-envelope, all finite. Every malformed-number case
 *  below is evaluated against THIS state, so a `fail` can only come from the
 *  malformed threshold, never from the telemetry. */
const healthyState = {
  timestamp: 1_000_000,
  missionTimeSeconds: 120,
  reactionWheels: [
    { id: 1, speedRpm: 1800, currentDrawAmps: 0.2, temperatureC: 24, isActive: true, targetSpeedRpm: 1800, status: 'nominal', frictionCoeff: 0.011 },
    { id: 2, speedRpm: 0, currentDrawAmps: 0.0, temperatureC: 24.1, isActive: false, targetSpeedRpm: 0, status: 'nominal', frictionCoeff: 0.011 },
    { id: 4, speedRpm: 1800, currentDrawAmps: 0.2, temperatureC: 24, isActive: true, targetSpeedRpm: 1800, status: 'nominal', frictionCoeff: 0.011 },
  ],
  battery: {
    busVoltageV: 28,
    stateOfChargePct: 78,
    totalCurrentAmps: 4,
    netPowerWatts: 120,
    cells: [
      { id: 1, status: 'nominal', currentDrawAmps: 2, temperatureC: 22, voltageV: 4.0 },
      { id: 2, status: 'nominal', currentDrawAmps: 0.1, temperatureC: 23, voltageV: 4.0 },
    ],
  },
  attitude: { pitchDeg: 0, yawDeg: 0, rollDeg: 0, ratesDegS: [0.001, 0.001, 0.001], targetQuat: [0, 0, 0, 1], estimatedQuat: [0, 0, 0, 1] },
  starTrackers: [
    { id: 1, locked: true, trackedStars: 18 },
    { id: 2, locked: true, trackedStars: 15 },
  ],
  propulsion: { tankPressureBar: 16, chamberTempC: 20, propellantMassKg: 42, isPurging: false, valveState: 'Open' },
  rf: { carrierLock: true, downlinkMbps: 12 },
} as unknown as CriteriaState;

// history present so the "maintained"/"throughout" rules reach their comparison.
const ctx: CriterionContext = {
  state: healthyState,
  history: [healthyState, healthyState],
  elapsedSeconds: 120,
};

function statusOf(text: string): string {
  return evaluateCriterion(text, ctx).status;
}

describe('successCriteria: a malformed criterion number degrades to unevaluable, not fail', () => {
  it('body-rates rule: "0.0.5 deg/s" on finite, stable rates is unevaluable (was fail)', () => {
    // RED-ON-REVERT: pre-fix `0.001 < Number("0.0.5")` → `0.001 < NaN` → false →
    // `fail: not below 0.0.5`. The spacecraft's rates (0.001 deg/s) are finite and
    // well under any sane bound; only the AUTHOR's number is garbage.
    expect(statusOf('Spacecraft body rates < 0.0.5°/s')).toBe('unevaluable');
  });

  it('RW-2 current rule: "drops to 1.2.3 A" is unevaluable (was fail)', () => {
    // Healthy deselected wheel reads 0.000 A. Pre-fix `0 <= Number("1.2.3")` →
    // `0 <= NaN` → false → `fail: above 1.2.3 A` on a wheel that is doing exactly
    // what the criterion wants.
    expect(statusOf('RW-2 current draw drops to 1.2.3 A')).toBe('unevaluable');
  });

  it('RW-4 RPM rule: "commanded to 18.0.0 RPM" is unevaluable (was fail)', () => {
    // RW-4 reads 1800 rpm. Pre-fix `1800 >= Number("18.0.0")` → `>= NaN` → false →
    // `fail: below 18.0.0 rpm` on a wheel at full target.
    expect(statusOf('RW-4 successfully commanded to 18.0.0 RPM')).toBe('unevaluable');
  });

  it('nominal-envelope rule: "[1.2.3, 18.0] Bar" is unevaluable (was fail)', () => {
    // Pressure reads 16 bar, inside any sane envelope. Pre-fix `16 >= NaN` → false
    // → `fail: outside [1.2.3, 18.0] bar`.
    expect(statusOf('Tank pressure back inside the nominal envelope [1.2.3, 18.0] Bar')).toBe('unevaluable');
  });

  it('warning-level rule: "1.2.3 Bar warning level" is unevaluable (was fail)', () => {
    // Pre-fix `peak < NaN` → false → `fail: reached or exceeded 1.2.3 bar`.
    expect(statusOf('Pressure remains below the 1.2.3 Bar warning level with no re-excursion')).toBe('unevaluable');
  });

  it('bus-voltage rule: "> 2.7.5 V" with history is unevaluable (was fail)', () => {
    // Bus reads 28 V. Pre-fix `min(28) > NaN` → false → `fail: sagged to or below
    // 2.7.5 V`.
    expect(statusOf('Bus voltage maintained > 2.7.5 V')).toBe('unevaluable');
  });

  it('propellant-loss rule: "< 0.1.2 kg" is unevaluable (was fail)', () => {
    // Pre-fix `loss < NaN` → false → `fail: not under 0.1.2 kg`.
    const withPropellant: CriterionContext = { ...ctx, initialPropellantKg: 42.5 };
    expect(evaluateCriterion('Propellant loss < 0.1.2 kg', withPropellant).status).toBe('unevaluable');
  });

  // ── Guard against over-degrading: a WELL-FORMED number still evaluates. ────
  it('well-formed numbers are unaffected (control)', () => {
    expect(statusOf('Spacecraft body rates < 0.05°/s')).toBe('pass'); // 0.001 < 0.05
    expect(statusOf('RW-2 current draw drops to 0.0A')).toBe('pass'); // 0.000 <= 0.0
    expect(statusOf('RW-4 successfully commanded to 1800 RPM')).toBe('pass'); // 1800 >= 1800
    expect(statusOf('Tank pressure back inside the nominal envelope [14.0, 18.0] Bar')).toBe('pass'); // 16 in [14,18]
    expect(statusOf('Bus voltage maintained > 26.5 V')).toBe('pass'); // 28 > 26.5
    // And a well-formed number the state genuinely fails on still says fail.
    expect(statusOf('Spacecraft body rates < 0.0001°/s')).toBe('fail'); // 0.001 > 0.0001
  });
});
