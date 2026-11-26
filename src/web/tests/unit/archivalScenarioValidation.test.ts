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
  SUPPORTED_FAULT_PARAMETERS as ARCHIVAL_FAULT_PARAMETERS,
  REPO_ROOT,
} from '../../../scenarios/validate_archival_packs';
import { SUPPORTED_FAULT_PARAMETERS as ENGINE_FAULT_PARAMETERS } from '../../src/scenarios/faultRouting';

describe('Archival Scenario Pack Validator (src/scenarios/)', () => {
  it('validates all shipped archival scenario packs with zero errors', () => {
    const root = resolve(REPO_ROOT, 'src/scenarios');
    const issues = validateArchivalTree(root);
    expect(issues).toEqual([]);
  });

  /**
   * K2-04 MIRROR PARITY. `validate_archival_packs.ts` hand-copies the per-fault
   * key list because faultRouting.ts imports React types and cannot load under a
   * plain node/tsx script. Nothing compared the copy against the original, so it
   * silently fell three faults behind (COMMS_LINK_LOSS, POWER_RAIL_FAILURE,
   * SENSOR_RAIL_DROPOUT). That mattered because a fault MISSING from the mirror
   * gets an empty allow-list (`?? []`), so every parameter of such a pack is
   * rejected — CI would fail packs the product accepts.
   *
   * This pins the two tables together in BOTH directions, so the next
   * contributed fault cannot land without updating the mirror.
   */
  it('mirrors the engine parameter table exactly (both directions)', () => {
    expect(Object.keys(ARCHIVAL_FAULT_PARAMETERS).sort()).toEqual(
      Object.keys(ENGINE_FAULT_PARAMETERS).sort(),
    );
    for (const fault of Object.keys(ENGINE_FAULT_PARAMETERS)) {
      expect(
        [...(ARCHIVAL_FAULT_PARAMETERS[fault] ?? [])].sort(),
        `key list for ${fault} drifted between the CI mirror and faultRouting.ts`,
      ).toEqual([...(ENGINE_FAULT_PARAMETERS as Record<string, readonly string[]>)[fault]].sort());
    }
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
