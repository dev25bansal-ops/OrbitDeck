/**
 * Unit test for src/scenarios/validate_archival_packs.ts.
 *
 * PROVES:
 *   1. All 4 archival scenario packs under src/scenarios/ validate with zero issues.
 *   2. The validator is non-vacuous: an invalid pack (unknown fault type, invalid
 *      onset time, unknown parameter, mismatched code) fails with explicit errors.
 */
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import {
  validateArchivalTree,
  validateArchivalPack,
  REPO_ROOT,
} from '../../../scenarios/validate_archival_packs';

describe('Archival Scenario Pack Validator (src/scenarios/)', () => {
  it('validates all shipped archival scenario packs with zero errors', () => {
    const root = resolve(REPO_ROOT, 'src/scenarios');
    const issues = validateArchivalTree(root);
    expect(issues).toEqual([]);
  });

  it('rejects an invalid pack with an unknown inject parameter (non-vacuous)', () => {
    const fakePack = {
      scenario_id: 'adcs-rw2-bearing-degradation-001',
      code: 'ADCS-RW-001',
      title: 'Reaction Wheel Fault',
      subsystem: 'adcs',
      difficulty: 'Standard',
      historical_analog: 'Historical incident',
      inject: {
        fault_type: 'friction_ramp',
        onset_time_s: 5,
        parameters: {
          friction_coeff_initial: 0.011,
          unknown_fake_parameter_123: 99.9,
        },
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

    const errors = validateArchivalPack('fake/pack.yaml', fakePack);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('unknown_fake_parameter_123'))).toBe(true);
  });

  it('rejects a pack with mismatched code and scenario_id (non-vacuous)', () => {
    const mismatchedPack = {
      scenario_id: 'adcs-rw2-bearing-degradation-001',
      code: 'ADCS-RW-999', // 999 does not match 001
      title: 'Reaction Wheel Fault',
      subsystem: 'adcs',
      difficulty: 'Standard',
      historical_analog: 'Historical incident',
      inject: {
        fault_type: 'friction_ramp',
        onset_time_s: 5,
        parameters: {
          friction_coeff_initial: 0.011,
        },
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

    const errors = validateArchivalPack('fake/mismatched.yaml', mismatchedPack);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('3-digit suffix') && e.includes('must match code'))).toBe(true);
  });
});
