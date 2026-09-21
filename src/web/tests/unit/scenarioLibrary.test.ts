/**
 * D26: scenarioLibrary test depth.
 * Covers SCENARIO_LIBRARY completeness: all scenarios have required fields,
 * valid IDs, correct subsystem values, and non-empty steps.
 */
import { describe, it, expect } from 'vitest';
import { SCENARIO_LIBRARY } from '../../src/scenarios/scenarioLibrary';

describe('D26: SCENARIO_LIBRARY registry', () => {
  it('contains at least 4 compiled scenarios', () => {
    expect(SCENARIO_LIBRARY.length).toBeGreaterThanOrEqual(4);
  });

  it('all scenario IDs are non-empty strings', () => {
    for (const s of SCENARIO_LIBRARY) {
      expect(typeof s.id).toBe('string');
      expect(s.id.length).toBeGreaterThan(0);
    }
  });

  it('every scenario has a non-empty title', () => {
    for (const s of SCENARIO_LIBRARY) {
      expect(s.title.length).toBeGreaterThan(3);
    }
  });

  it('every scenario has a valid subsystem', () => {
    const validSubsystems = ['adcs', 'eps', 'propulsion', 'thermal', 'comms'];
    for (const s of SCENARIO_LIBRARY) {
      expect(validSubsystems, `${s.id} bad subsystem`).toContain(s.subsystem);
    }
  });

  it('every scenario has a valid difficulty', () => {
    const validDifficulties = ['Standard', 'Elevated', 'Critical'];
    for (const s of SCENARIO_LIBRARY) {
      expect(validDifficulties, `${s.id} bad difficulty`).toContain(s.difficulty);
    }
  });

  it('every scenario has at least 3 steps', () => {
    for (const s of SCENARIO_LIBRARY) {
      expect(s.steps.length, `${s.id} too few steps`).toBeGreaterThanOrEqual(3);
    }
  });

  it('every scenario has a non-empty summary', () => {
    for (const s of SCENARIO_LIBRARY) {
      expect(s.summary.length).toBeGreaterThan(10);
    }
  });

  it('every scenario has a summary field', () => {
    for (const s of SCENARIO_LIBRARY) {
      expect(typeof s.summary).toBe('string');
    }
  });

  it('every step has required fields (id, phase, label, description)', () => {
    for (const s of SCENARIO_LIBRARY) {
      for (const step of s.steps) {
        expect(step.id, `${s.id} step missing id`).toBeTruthy();
        expect(step.phase, `${s.id} step missing phase`).toBeTruthy();
        expect(step.label, `${s.id} step missing label`).toBeTruthy();
        expect(step.description, `${s.id} step missing description`).toBeTruthy();
      }
    }
  });

  it('every step phase is a valid FDIR phase', () => {
    const validPhases = ['detect', 'isolate', 'recover', 'verify'];
    for (const s of SCENARIO_LIBRARY) {
      for (const step of s.steps) {
        expect(validPhases, `${s.id}/${step.id} bad phase`).toContain(step.phase);
      }
    }
  });

  it('every step has an id and a label', () => {
    for (const s of SCENARIO_LIBRARY) {
      for (const step of s.steps) {
        expect(step.id, `${s.id}/${step.id}`).toBeTruthy();
        expect(step.label, `${s.id}/${step.id}`).toBeTruthy();
      }
    }
  });

  it('every scenario has a code field', () => {
    for (const s of SCENARIO_LIBRARY) {
      expect(typeof s.code).toBe('string');
      expect(s.code.length).toBeGreaterThan(0);
    }
  });

  it('scenario codes are unique', () => {
    const codes = SCENARIO_LIBRARY.map((s) => s.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
