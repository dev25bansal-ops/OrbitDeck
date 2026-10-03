/**
 * D22: scenarioSchema shared module test depth.
 * Covers SCHEMA_REQUIRED completeness, subsystem/phase/difficulty enums,
 * STEP_REQUIRED fields, and SCENARIO_ID_PATTERN regex behavior.
 */
import { describe, it, expect } from 'vitest';
import {
  SCHEMA_REQUIRED,
  SCHEMA_SUBSYSTEMS,
  SCHEMA_PHASES,
  SCHEMA_DIFFICULTIES,
  STEP_REQUIRED,
  SCENARIO_ID_PATTERN,
  SCENARIO_ID_PATTERN_HINT,
  validateScenarioDocument,
} from '../../shared/scenarioSchema.js';

describe('D22: SCHEMA_REQUIRED', () => {
  it('contains at least 10 required fields', () => {
    expect(SCHEMA_REQUIRED.length).toBeGreaterThanOrEqual(10);
  });

  it('includes the core identity fields', () => {
    expect(SCHEMA_REQUIRED).toContain('scenario_id');
    expect(SCHEMA_REQUIRED).toContain('code');
    expect(SCHEMA_REQUIRED).toContain('title');
    expect(SCHEMA_REQUIRED).toContain('subsystem');
  });

  it('includes the scenario content fields', () => {
    expect(SCHEMA_REQUIRED).toContain('difficulty');
    expect(SCHEMA_REQUIRED).toContain('summary');
    expect(SCHEMA_REQUIRED).toContain('inject');
    expect(SCHEMA_REQUIRED).toContain('steps');
    expect(SCHEMA_REQUIRED).toContain('success_criteria');
  });

  it('has no duplicates', () => {
    expect(new Set(SCHEMA_REQUIRED).size).toBe(SCHEMA_REQUIRED.length);
  });

  it('all entries are non-empty strings', () => {
    for (const f of SCHEMA_REQUIRED) {
      expect(typeof f).toBe('string');
      expect(f.length).toBeGreaterThan(0);
    }
  });
});

describe('D22: SCHEMA_SUBSYSTEMS', () => {
  it('contains the 5 canonical spacecraft subsystems', () => {
    expect(SCHEMA_SUBSYSTEMS).toContain('adcs');
    expect(SCHEMA_SUBSYSTEMS).toContain('eps');
    expect(SCHEMA_SUBSYSTEMS).toContain('propulsion');
    expect(SCHEMA_SUBSYSTEMS).toContain('thermal');
    expect(SCHEMA_SUBSYSTEMS).toContain('comms');
  });

  it('all entries are lowercase', () => {
    for (const s of SCHEMA_SUBSYSTEMS) {
      expect(s).toBe(s.toLowerCase());
    }
  });
});

describe('D22: SCHEMA_PHASES', () => {
  it('contains the 4 FDIR phases in order', () => {
    expect(SCHEMA_PHASES).toEqual(['detect', 'isolate', 'recover', 'verify']);
  });
});

describe('D22: SCHEMA_DIFFICULTIES', () => {
  it('contains 3 difficulty levels', () => {
    expect(SCHEMA_DIFFICULTIES.length).toBe(3);
    expect(SCHEMA_DIFFICULTIES).toContain('Standard');
    expect(SCHEMA_DIFFICULTIES).toContain('Elevated');
    expect(SCHEMA_DIFFICULTIES).toContain('Critical');
  });

  it('all entries are capitalized', () => {
    for (const d of SCHEMA_DIFFICULTIES) {
      expect(d[0]).toBe(d[0].toUpperCase());
    }
  });
});

describe('D22: STEP_REQUIRED', () => {
  it('contains at least 7 required step fields', () => {
    expect(STEP_REQUIRED.length).toBeGreaterThanOrEqual(7);
  });

  it('includes the core step fields', () => {
    expect(STEP_REQUIRED).toContain('id');
    expect(STEP_REQUIRED).toContain('phase');
    expect(STEP_REQUIRED).toContain('label');
    expect(STEP_REQUIRED).toContain('description');
    expect(STEP_REQUIRED).toContain('action_required');
    expect(STEP_REQUIRED).toContain('time_limit_s');
  });
});

describe('D22: SCENARIO_ID_PATTERN', () => {
  it('matches canonical scenario IDs', () => {
    expect(SCENARIO_ID_PATTERN.test('SCN-ADCS-01')).toBe(true);
    expect(SCENARIO_ID_PATTERN.test('SCN-EPS-02')).toBe(true);
    expect(SCENARIO_ID_PATTERN.test('SCN-PROPULSION-12')).toBe(true);
  });

  it('rejects lowercase canonical IDs', () => {
    expect(SCENARIO_ID_PATTERN.test('scn-adcs-01')).toBe(false);
    expect(SCENARIO_ID_PATTERN.test('Scn-Adcs-01')).toBe(false);
  });

  it('rejects malformed IDs', () => {
    expect(SCENARIO_ID_PATTERN.test('SCN-ADCS')).toBe(false);
    expect(SCENARIO_ID_PATTERN.test('SCN-ADCS-1')).toBe(false);
    expect(SCENARIO_ID_PATTERN.test('ADCS-01')).toBe(false);
    expect(SCENARIO_ID_PATTERN.test('SCN--01')).toBe(false);
    expect(SCENARIO_ID_PATTERN.test('')).toBe(false);
  });

  it('accepts 2+ digit sequence numbers', () => {
    expect(SCENARIO_ID_PATTERN.test('SCN-ADCS-99')).toBe(true);
    expect(SCENARIO_ID_PATTERN.test('SCN-ADCS-100')).toBe(true);
    expect(SCENARIO_ID_PATTERN.test('SCN-ADCS-9999')).toBe(true);
  });

  it('HINT is a non-empty string mentioning the pattern', () => {
    expect(SCENARIO_ID_PATTERN_HINT.length).toBeGreaterThan(10);
    expect(SCENARIO_ID_PATTERN_HINT).toContain('SCN');
  });
});

describe('D22: scenario command references', () => {
  const documentWithCommand = (command: string) => ({
    scenario_id: 'SCN-ADCS-01',
    code: 'ADCS-RW-001',
    title: 'Command reference test',
    subsystem: 'adcs',
    difficulty: 'Standard',
    summary: 'Command reference test',
    historical_analog: 'test fixture',
    trigger_time_s: 0,
    inject: { fault_type: 'RW2_BEARING_DEGRADATION' },
    steps: [{
      id: 'step_command',
      phase: 'recover',
      label: 'Command',
      description: 'Command reference test',
      action_required: 'Uplink command',
      consequences_if_skipped: 'No recovery',
      time_limit_s: 10,
      command_snippet: command,
    }],
    success_criteria: ['Recovered'],
  });

  it('accepts a flight-qualified command and a documented engine alias', () => {
    expect(validateScenarioDocument(documentWithCommand('ADCS_SWITCH_WHEEL_SPARE'))).toEqual([]);
    expect(validateScenarioDocument(documentWithCommand('EPS_ENABLE_EMERGENCY_SHEDDING'))).toEqual([]);
  });

  it('rejects an unknown command with a path-qualified error', () => {
    expect(validateScenarioDocument(documentWithCommand('EPS_MAKE_COFFEE'))).toContain(
      '/steps/0/command_snippet: unknown command "EPS_MAKE_COFFEE"',
    );
  });

  it('rejects a valid command name followed by an invalid suffix', () => {
    expect(validateScenarioDocument(documentWithCommand('ADCS_SWITCH_WHEEL_SPARE_EVIL'))).toContain(
      '/steps/0/command_snippet: unknown command "ADCS_SWITCH_WHEEL_SPARE_EVIL"',
    );
  });
});

describe('K6R-12: inject.fault_type is checked against the shared fault vocabulary', () => {
  const documentWithFault = (faultType: unknown) => ({
    scenario_id: 'SCN-ADCS-01',
    code: 'ADCS-RW-001',
    title: 'Fault vocabulary test',
    subsystem: 'adcs',
    difficulty: 'Standard',
    summary: 'Fault vocabulary test',
    historical_analog: 'test fixture',
    trigger_time_s: 0,
    inject: { fault_type: faultType },
    steps: [{
      id: 'step_recover',
      phase: 'recover',
      label: 'Recover',
      description: 'Fault vocabulary test',
      action_required: 'Switch spare',
      consequences_if_skipped: 'Wheel lost',
      time_limit_s: 10,
    }],
    success_criteria: ['Recovered'],
  });

  it('accepts the canonical twin fault strings and the shipped alias names', () => {
    expect(validateScenarioDocument(documentWithFault('RW2_BEARING_DEGRADATION'))).toEqual([]);
    // The physical alias names the shipped library YAMLs actually use.
    expect(validateScenarioDocument(documentWithFault('friction_ramp'))).toEqual([]);
    expect(validateScenarioDocument(documentWithFault('thermal_overpressure_ramp'))).toEqual([]);
    expect(validateScenarioDocument(documentWithFault('  STAR_TRACKER_LOCK_LOSS  '))).toEqual([]);
  });

  it('rejects a non-empty fault_type that names NO supported fault', () => {
    // Pre-fix only `typeof === 'string' && trim() !== ''` was checked, so this
    // document validated CLEAN and the gateway served a scenario whose fault has
    // no physics: faultRouting falls back to DEFAULT_FALLBACK_FAULT.
    const errors = validateScenarioDocument(documentWithFault('warp_core_breach'));
    expect(errors).toContainEqual(expect.stringContaining('/inject/fault_type'));
    expect(errors.join('\n')).toContain('warp_core_breach');
  });

  it('still reports the non-empty-string error for a blank value (one error, not two)', () => {
    const errors = validateScenarioDocument(documentWithFault('   '));
    expect(errors).toEqual(['/inject/fault_type: required non-empty string']);
  });
});
