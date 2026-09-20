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

  it('is case-insensitive', () => {
    expect(SCENARIO_ID_PATTERN.test('scn-adcs-01')).toBe(true);
    expect(SCENARIO_ID_PATTERN.test('Scn-Adcs-01')).toBe(true);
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
