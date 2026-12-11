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

// ── Throw/money residuals: diagnostics must never throw on the value they describe ──
// YAML anchors/aliases can produce circular graphs (JSON.stringify throws) and
// null-prototype / hostile-toString objects throw on String() coercion. Every
// pin below fed validateScenarioDocument a value that used to crash the
// validator (web: diagnostics escape; server: 500 instead of 422).
describe('scenarioSchema diagnostics never throw on unserializable/hostile values', () => {
  const nullProto = (): Record<string, unknown> => Object.create(null) as Record<string, unknown>;
  const throwingToString = (): Record<string, unknown> => ({
    toString() { throw new Error('hostile toString'); },
    valueOf() { throw new Error('hostile valueOf'); },
  });
  const circular = (): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    c['self'] = c;
    return c;
  };

  const baseDoc = () => ({
    scenario_id: 'SCN-ADCS-01',
    code: 'ADCS-RW-001',
    title: 'Throw-residual test',
    subsystem: 'adcs',
    difficulty: 'Standard',
    summary: 'Throw-residual test',
    historical_analog: 'test fixture',
    trigger_time_s: 0,
    inject: { fault_type: 'RW2_BEARING_DEGRADATION' },
    steps: [{
      id: 'step_recover',
      phase: 'recover',
      label: 'Recover',
      description: 'Throw-residual test',
      action_required: 'Switch spare',
      consequences_if_skipped: 'Wheel lost',
      time_limit_s: 10,
    }],
    success_criteria: ['Recovered'],
  });

  const exerciseDoc = () => ({
    ...baseDoc(),
    exercise: {
      exercise_id: 'SCN-ADCS-01',
      approval_status: 'approved',
      objectives: [{ id: 'obj-1', statement: 'Recover', test_case_refs: ['step_recover'] }],
      success_criteria: [{
        criterion_ref: 'Recovered',
        witnessed_proof: { steps: ['step_recover'], telemetry: [{ parameter: 'RW_CURRENT_DRAW', op: 'eq', value: 0.42 }] },
      }],
      rubric: [{
        scale: 5,
        acceptable_min: 3,
        unacceptable_below: 2,
        marker_evidence: { steps: ['step_recover'] },
      }],
    },
  });

  it('(a) circular inject.intensity returns errors, never throws', () => {
    const doc = baseDoc();
    (doc.inject as Record<string, unknown>)['intensity'] = circular();
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(doc); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/inject/intensity'));
  });

  it('(a) circular inject.parameters.intensity returns errors, never throws', () => {
    const doc = baseDoc();
    (doc.inject as Record<string, unknown>)['parameters'] = { intensity: circular() };
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(doc); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/inject/parameters/intensity'));
  });

  it('(a) circular rubric scale returns the scale error, never throws', () => {
    const doc = exerciseDoc();
    (doc.exercise.rubric[0] as Record<string, unknown>)['scale'] = circular();
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(doc); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/exercise/rubric/0/scale'));
  });

  it('(b) null-prototype difficulty/subsystem/phase are reported, never thrown', () => {
    const byDifficulty = { ...baseDoc(), difficulty: nullProto() };
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(byDifficulty); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/difficulty'));

    const bySubsystem = { ...baseDoc(), subsystem: nullProto() };
    expect(() => { errors = validateScenarioDocument(bySubsystem); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/subsystem'));

    const byPhase = baseDoc();
    (byPhase.steps[0] as Record<string, unknown>)['phase'] = nullProto();
    expect(() => { errors = validateScenarioDocument(byPhase); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/steps/0/phase'));
  });

  it('(b) hostile-toString difficulty is reported, never thrown', () => {
    const doc = { ...baseDoc(), difficulty: throwingToString() };
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(doc); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/difficulty'));
  });

  it('(b) null-prototype scenario_id in the exercise_id mismatch message never throws', () => {
    const doc = exerciseDoc();
    (doc as Record<string, unknown>)['scenario_id'] = nullProto();
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(doc); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/exercise/exercise_id'));
  });

  it('(b) null-prototype approval_status is reported, never thrown', () => {
    const doc = exerciseDoc();
    (doc.exercise as Record<string, unknown>)['approval_status'] = nullProto();
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(doc); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/exercise/approval_status'));
  });

  it('(b) null-prototype / hostile refs (test_case_refs, proof steps, criterion_ref) never throw', () => {
    const byObjectiveRef = exerciseDoc();
    (byObjectiveRef.exercise.objectives[0] as Record<string, unknown>)['test_case_refs'] = [nullProto()];
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(byObjectiveRef); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/test_case_refs/0'));

    const byHostileRef = exerciseDoc();
    (byHostileRef.exercise.objectives[0] as Record<string, unknown>)['test_case_refs'] = [throwingToString()];
    expect(() => { errors = validateScenarioDocument(byHostileRef); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/test_case_refs/0'));

    const byProofStep = exerciseDoc();
    (byProofStep.exercise.success_criteria[0].witnessed_proof as Record<string, unknown>)['steps'] = [nullProto()];
    expect(() => { errors = validateScenarioDocument(byProofStep); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/witnessed_proof/steps/0'));

    const byMarkerStep = exerciseDoc();
    (byMarkerStep.exercise.rubric[0].marker_evidence as Record<string, unknown>)['steps'] = [nullProto()];
    expect(() => { errors = validateScenarioDocument(byMarkerStep); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/marker_evidence/steps/0'));

    const byCriterionRef = exerciseDoc();
    (byCriterionRef.exercise.success_criteria[0] as Record<string, unknown>)['criterion_ref'] = nullProto();
    expect(() => { errors = validateScenarioDocument(byCriterionRef); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/criterion_ref'));
  });

  it('(c) empty and whitespace-only success_criteria entries are validation errors', () => {
    for (const blank of ['', '   ']) {
      const doc = { ...baseDoc(), success_criteria: [blank] };
      const errors = validateScenarioDocument(doc);
      expect(errors).toContainEqual(expect.stringContaining('/success_criteria/0'));
    }
    expect(validateScenarioDocument(baseDoc())).toEqual([]);
  });

  it('(c) whitespace-only acceptance_criteria (flight-data variant) is a validation error', () => {
    const flightDoc = {
      scenario_id: 'adcs-test-001',
      code: 'ADCS-RW-001',
      title: 'Flight-data fixture',
      subsystem: 'adcs',
      difficulty: 'Standard',
      historical_analog: 'test fixture',
      inject: { fault_type: 'RW2_BEARING_DEGRADATION' },
      fdir_checklist: [{
        id: 'step-1',
        phase: 'detect',
        label: 'Detect',
        description: 'Detect it',
        consequence_if_delayed: 'Wheel lost',
        time_limit_s: 10,
      }],
      acceptance_criteria: ['   '],
    };
    expect(validateScenarioDocument(flightDoc)).toContainEqual(
      expect.stringContaining('/acceptance_criteria/0'),
    );
  });

  it('(e) hostile values at trigger_time_s return errors, never throw (unguarded Number() regression)', () => {
    for (const hostile of [nullProto(), Symbol('trigger'), throwingToString()]) {
      const doc = { ...baseDoc(), trigger_time_s: hostile };
      let errors: string[] = [];
      expect(() => { errors = validateScenarioDocument(doc); }).not.toThrow();
      expect(errors).toContainEqual(expect.stringContaining('/trigger_time_s'));
    }
  });

  it('(e) hostile values at steps[0].time_limit_s return errors, never throw (unguarded Number() regression)', () => {
    for (const hostile of [nullProto(), Symbol('limit'), throwingToString()]) {
      const doc = baseDoc();
      (doc.steps[0] as Record<string, unknown>)['time_limit_s'] = hostile;
      let errors: string[] = [];
      expect(() => { errors = validateScenarioDocument(doc); }).not.toThrow();
      expect(errors).toContainEqual(expect.stringContaining('/steps/0/time_limit_s'));
    }
  });

  it('(f) wrong-type numerics ("45", true) at trigger_time_s/time_limit_s are rejected, not coerced', () => {
    for (const wrongType of ['45', true]) {
      const byTrigger = { ...baseDoc(), trigger_time_s: wrongType };
      expect(validateScenarioDocument(byTrigger)).toContainEqual(
        expect.stringContaining('/trigger_time_s'),
      );

      const byLimit = baseDoc();
      (byLimit.steps[0] as Record<string, unknown>)['time_limit_s'] = wrongType;
      expect(validateScenarioDocument(byLimit)).toContainEqual(
        expect.stringContaining('/steps/0/time_limit_s'),
      );
    }
  });

  it('(f) non-finite numerics (NaN, Infinity) at both numeric fields are rejected', () => {
    for (const nonFinite of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(validateScenarioDocument({ ...baseDoc(), trigger_time_s: nonFinite })).toContainEqual(
        expect.stringContaining('/trigger_time_s'),
      );
      const byLimit = baseDoc();
      (byLimit.steps[0] as Record<string, unknown>)['time_limit_s'] = nonFinite;
      expect(validateScenarioDocument(byLimit)).toContainEqual(
        expect.stringContaining('/steps/0/time_limit_s'),
      );
    }
  });

  it('(g) acceptance_criteria "" and [123] produce per-index errors', () => {
    const flightDocWith = (criteria: unknown[]) => ({
      scenario_id: 'adcs-test-001',
      code: 'ADCS-RW-001',
      title: 'Flight-data fixture',
      subsystem: 'adcs',
      difficulty: 'Standard',
      historical_analog: 'test fixture',
      inject: { fault_type: 'RW2_BEARING_DEGRADATION' },
      fdir_checklist: [{
        id: 'step-1',
        phase: 'detect',
        label: 'Detect',
        description: 'Detect it',
        consequence_if_delayed: 'Wheel lost',
        time_limit_s: 10,
      }],
      acceptance_criteria: criteria,
    });
    for (const criteria of [[''], [123]] as unknown[][]) {
      expect(validateScenarioDocument(flightDocWith(criteria))).toContainEqual(
        expect.stringContaining('/acceptance_criteria/0'),
      );
    }
    expect(validateScenarioDocument({ ...baseDoc(), success_criteria: [123] })).toContainEqual(
      expect.stringContaining('/success_criteria/0'),
    );
  });

  it('(h) hostile-toString subsystem/phase/approval_status/criterion_ref/fault_type/criteria never throw', () => {
    const bySubsystem = { ...baseDoc(), subsystem: throwingToString() };
    let errors: string[] = [];
    expect(() => { errors = validateScenarioDocument(bySubsystem); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/subsystem'));

    const byPhase = baseDoc();
    (byPhase.steps[0] as Record<string, unknown>)['phase'] = throwingToString();
    expect(() => { errors = validateScenarioDocument(byPhase); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/steps/0/phase'));

    const byApproval = exerciseDoc();
    (byApproval.exercise as Record<string, unknown>)['approval_status'] = throwingToString();
    expect(() => { errors = validateScenarioDocument(byApproval); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/exercise/approval_status'));

    const byCriterionRef = exerciseDoc();
    (byCriterionRef.exercise.success_criteria[0] as Record<string, unknown>)['criterion_ref'] = throwingToString();
    expect(() => { errors = validateScenarioDocument(byCriterionRef); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/criterion_ref'));

    const byFault = baseDoc();
    (byFault.inject as Record<string, unknown>)['fault_type'] = throwingToString();
    expect(() => { errors = validateScenarioDocument(byFault); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/inject/fault_type'));

    const byCriteria = { ...baseDoc(), success_criteria: [throwingToString()] };
    expect(() => { errors = validateScenarioDocument(byCriteria); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/success_criteria/0'));
  });
});

import scenarioSchemaJson from '../../web/src/scenarios/scenario.schema.json' with { type: 'json' };

describe('(d) scenario.schema.json op pattern rejects whitespace-only ops', () => {
  type SchemaNode = {
    properties?: Record<string, SchemaNode>;
    items?: SchemaNode;
    pattern?: string;
    minLength?: number;
  };
  const asNode = (v: unknown): SchemaNode => v as SchemaNode;
  const opOf = (root: SchemaNode, section: 'success_criteria' | 'rubric', proofKey: string): SchemaNode => {
    const ex = root.properties?.['exercise'] as SchemaNode;
    const sectionNode = ex.properties?.[section] as SchemaNode;
    const items = sectionNode.items as SchemaNode;
    const proof = items.properties?.[proofKey] as SchemaNode;
    const telemetry = proof.properties?.['telemetry'] as SchemaNode;
    const tItems = telemetry.items as SchemaNode;
    return tItems.properties?.['op'] as SchemaNode;
  };

  it('both telemetry op sites declare pattern \\S alongside minLength 1', () => {
    const root = asNode(scenarioSchemaJson);
    for (const op of [
      opOf(root, 'success_criteria', 'witnessed_proof'),
      opOf(root, 'rubric', 'marker_evidence'),
    ]) {
      expect(op.minLength).toBe(1);
      expect(op.pattern).toBe('\\S');
      const re = new RegExp(op.pattern as string);
      expect(re.test('   ')).toBe(false);
      expect(re.test('')).toBe(false);
      expect(re.test('eq')).toBe(true);
    }
  });
});
