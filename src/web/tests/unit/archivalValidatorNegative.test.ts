/**
 * W-camparch (2026-10-13): negative tests for the two HOLE CLASSES in
 * validate_archival_packs.ts that the existing W56 suite
 * (tests/unit/archivalScenarioValidation.test.ts) does not cover.
 *
 *   FIX 3 — the code-suffix check (validate_archival_packs.ts, contract point 5)
 *     computed `codeDigits = /(\d{3})$/.exec(code)` and only errored when BOTH
 *     idDigits and codeDigits were non-null AND differed. A `code` WITHOUT a
 *     3-digit suffix (e.g. "ADCS-RW-04") yields codeDigits === null, so the
 *     conjunction was false and the pack SILENTLY PASSED even though its
 *     scenario_id ends in -001. The shared validator only pins the scenario_id
 *     shape (it must END in -NNN); it says nothing about whether `code` carries
 *     that same suffix. A code without the suffix is a mismatch, not a match.
 *
 *   ONSET COERCION — contract point 4 read `onset_time_s` with `Number(...)`,
 *     which answers a number for a boolean / numeric-string / empty-array
 *     (`Number(true) === 1`, `Number("45") === 45`, `Number([]) === 0`). The
 *     loader (loader.ts:261-274) rejects exactly these with a `typeof ===
 *     'number'` type check, because a pack that arms the twin at T+1 s while
 *     claiming a different onset is a malformed pack, not a default. The
 *     archival validator — which exists to catch a pack the loader would EXCLUDE
 *     on promotion — had the same hole, so it must reject them too.
 *
 * Each assertion is RED against the pre-fix validator (which accepted the input)
 * and GREEN against the fixed one.
 */
import { describe, expect, it } from 'vitest';
import { validateArchivalPack } from '../../../scenarios/validate_archival_packs';

/** A pack that satisfies every contract point — the base to mutate for each case. */
function validBase(): Record<string, unknown> {
  return {
    scenario_id: 'adcs-rw2-bearing-degradation-001',
    code: 'ADCS-RW-001',
    title: 'Reaction Wheel Fault',
    subsystem: 'adcs',
    difficulty: 'Standard',
    historical_analog: 'Historical incident',
    inject: {
      fault_type: 'friction_ramp',
      onset_time_s: 5,
      parameters: { friction_coeff_initial: 0.011 },
    },
    fdir_checklist: [
      {
        id: 'step_1',
        phase: 'detect',
        label: 'Acknowledge Alarm',
        description: 'Inspect telemetry',
        consequence_if_delayed: 'Damage occurs',
        time_limit_s: 30,
      },
    ],
    acceptance_criteria: ['System recovered'],
  };
}

describe('W-camparch: validateArchivalPack rejects the hole-class inputs', () => {
  it('a valid pack passes (guards the fixtures themselves)', () => {
    expect(validateArchivalPack('base/pack.yaml', validBase())).toEqual([]);
  });

  describe('FIX 3: code without a 3-digit suffix is a mismatch, not a pass', () => {
    it('rejects code "ADCS-RW-04" against a -001 id', () => {
      const pack = validBase();
      pack.code = 'ADCS-RW-04';
      const errors = validateArchivalPack('fix3/no-suffix.yaml', pack);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.includes('no 3-digit suffix'))).toBe(true);
    });

    it('rejects code "ADCS-RW-001A" (suffix not at the end) against a -001 id', () => {
      const pack = validBase();
      pack.code = 'ADCS-RW-001A';
      const errors = validateArchivalPack('fix3/trailing-char.yaml', pack);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.includes('no 3-digit suffix'))).toBe(true);
    });

    it('still accepts a correctly-suffixed code (no over-rejection)', () => {
      const pack = validBase();
      pack.code = 'ADCS-RW-001';
      expect(validateArchivalPack('fix3/ok.yaml', pack)).toEqual([]);
    });

    it('still rejects two DIFFERENT 3-digit suffixes (the pre-existing path)', () => {
      const pack = validBase();
      pack.code = 'ADCS-RW-999';
      const errors = validateArchivalPack('fix3/differing.yaml', pack);
      expect(
        errors.some((e) => e.includes('3-digit suffix') && e.includes('must match code')),
      ).toBe(true);
    });
  });

  describe('onset_time_s: non-number declarations the loader rejects are rejected here too', () => {
    it('rejects onset_time_s: true (Number(true) === 1 would have sailed through)', () => {
      const pack = validBase();
      (pack.inject as Record<string, unknown>).onset_time_s = true;
      const errors = validateArchivalPack('onset/bool.yaml', pack);
      expect(errors.some((e) => e.includes('/inject/onset_time_s'))).toBe(true);
    });

    it('rejects onset_time_s: "45" (a numeric string)', () => {
      const pack = validBase();
      (pack.inject as Record<string, unknown>).onset_time_s = '45';
      const errors = validateArchivalPack('onset/string.yaml', pack);
      expect(errors.some((e) => e.includes('/inject/onset_time_s'))).toBe(true);
    });

    it('rejects onset_time_s: [] (Number([]) === 0)', () => {
      const pack = validBase();
      (pack.inject as Record<string, unknown>).onset_time_s = [];
      const errors = validateArchivalPack('onset/array.yaml', pack);
      expect(errors.some((e) => e.includes('/inject/onset_time_s'))).toBe(true);
    });

    it('rejects a negative number', () => {
      const pack = validBase();
      (pack.inject as Record<string, unknown>).onset_time_s = -5;
      const errors = validateArchivalPack('onset/negative.yaml', pack);
      expect(errors.some((e) => e.includes('/inject/onset_time_s'))).toBe(true);
    });

    it('accepts a finite non-negative number and an absent onset (the legitimate cases)', () => {
      const withOnset = validBase();
      (withOnset.inject as Record<string, unknown>).onset_time_s = 0;
      expect(validateArchivalPack('onset/zero.yaml', withOnset)).toEqual([]);

      const absent = validBase();
      delete (absent.inject as Record<string, unknown>).onset_time_s;
      expect(validateArchivalPack('onset/absent.yaml', absent)).toEqual([]);
    });
  });
});
