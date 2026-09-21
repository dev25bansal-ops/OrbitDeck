/**
 * D31: scenario loader test depth.
 * Covers validateScenarioAgainstSchema (W40 path-qualified errors) and
 * compileScenario (YAML → FDIRScenario, diagnostics on failure). Pure — no
 * network, no twin.
 */
import { describe, it, expect } from 'vitest';
import { parse } from 'yaml';
import {
  validateScenarioAgainstSchema,
  compileScenario,
  LOADER_DIAGNOSTICS_CAP,
  loaderDiagnostics,
} from './loader';

const VALID_DOC = {
  scenario_id: 'SCN-ADCS-99',
  code: 'ADCS-TEST-99',
  title: 'Test Reaction Wheel Fault',
  subsystem: 'adcs',
  difficulty: 'Elevated',
  summary: 'A synthetic scenario used only to exercise the schema validator.',
  historical_analog: 'FOD-ADCS-01',
  trigger_time_s: 120,
  inject: { fault_type: 'RW2_BEARING_DEGRADATION', intensity: 0.8 },
  steps: [
    {
      id: 'detect-1',
      phase: 'detect',
      label: 'Notice the anomaly',
      description: 'Observe the RW2 current trending high.',
      action_required: 'Acknowledge the alarm',
      consequences_if_skipped: 'Fault ramps unattended.',
      time_limit_s: 60,
    },
    {
      id: 'recover-1',
      phase: 'recover',
      label: 'Switch to spare wheel',
      description: 'Command ADCS_SWITCH_WHEEL_SPARE.',
      action_required: 'Uplink the command',
      consequences_if_skipped: 'Attitude drift grows.',
      time_limit_s: 90,
    },
  ],
  success_criteria: ['RW2 current returns to nominal', 'Attitude stable'],
};

describe('D31: validateScenarioAgainstSchema', () => {
  it('accepts a fully valid document (no errors)', () => {
    expect(validateScenarioAgainstSchema(VALID_DOC)).toEqual([]);
  });

  it('rejects a non-object document', () => {
    expect(validateScenarioAgainstSchema('not an object')).toEqual([
      '/: scenario document must be a mapping',
    ]);
    expect(validateScenarioAgainstSchema(null)).toEqual([
      '/: scenario document must be a mapping',
    ]);
  });

  it('reports every missing required field', () => {
    const errors = validateScenarioAgainstSchema({});
    expect(errors.some((e) => e.includes('scenario_id') && e.includes('required'))).toBe(true);
    expect(errors.some((e) => e.includes('steps') && e.includes('required'))).toBe(true);
  });

  it('rejects a malformed scenario_id', () => {
    const errors = validateScenarioAgainstSchema({ ...VALID_DOC, scenario_id: 'BAD-ID' });
    expect(errors.some((e) => e.includes('scenario_id'))).toBe(true);
  });

  it('rejects an unknown difficulty', () => {
    const errors = validateScenarioAgainstSchema({ ...VALID_DOC, difficulty: 'Impossible' });
    expect(errors.some((e) => e.includes('difficulty'))).toBe(true);
  });

  it('accepts subsystem case-insensitively', () => {
    expect(validateScenarioAgainstSchema({ ...VALID_DOC, subsystem: 'ADCS' })).toEqual([]);
  });

  it('rejects an unknown subsystem', () => {
    const errors = validateScenarioAgainstSchema({ ...VALID_DOC, subsystem: 'warp-core' });
    expect(errors.some((e) => e.includes('subsystem'))).toBe(true);
  });

  it('rejects a negative trigger_time_s', () => {
    const errors = validateScenarioAgainstSchema({ ...VALID_DOC, trigger_time_s: -5 });
    expect(errors.some((e) => e.includes('trigger_time_s'))).toBe(true);
  });

  it('rejects an inject block without fault_type', () => {
    const errors = validateScenarioAgainstSchema({ ...VALID_DOC, inject: { intensity: 1 } });
    expect(errors.some((e) => e.includes('inject/fault_type'))).toBe(true);
  });

  it('rejects an empty steps array', () => {
    const errors = validateScenarioAgainstSchema({ ...VALID_DOC, steps: [] });
    expect(errors.some((e) => e.includes('steps'))).toBe(true);
  });

  it('rejects duplicate step ids', () => {
    const dup = {
      ...VALID_DOC,
      steps: [VALID_DOC.steps[0], { ...VALID_DOC.steps[1], id: 'detect-1' }],
    };
    const errors = validateScenarioAgainstSchema(dup);
    expect(errors.some((e) => e.includes('duplicate step id'))).toBe(true);
  });

  it('rejects an invalid step phase', () => {
    const bad = { ...VALID_DOC, steps: [{ ...VALID_DOC.steps[0], phase: 'panic' }] };
    const errors = validateScenarioAgainstSchema(bad);
    expect(errors.some((e) => e.includes('phase'))).toBe(true);
  });

  it('rejects a non-positive step time_limit_s', () => {
    const bad = { ...VALID_DOC, steps: [{ ...VALID_DOC.steps[0], time_limit_s: 0 }] };
    const errors = validateScenarioAgainstSchema(bad);
    expect(errors.some((e) => e.includes('time_limit_s'))).toBe(true);
  });

  it('rejects an empty success_criteria', () => {
    const errors = validateScenarioAgainstSchema({ ...VALID_DOC, success_criteria: [] });
    expect(errors.some((e) => e.includes('success_criteria'))).toBe(true);
  });
});

describe('D31: compileScenario', () => {
  const yaml = `
scenario_id: SCN-ADCS-77
code: ADCS-COMPILE-77
title: Compile Test
subsystem: adcs
difficulty: Standard
summary: Exercises compileScenario happy path.
historical_analog: FOD-ADCS-01
trigger_time_s: 60
inject:
  fault_type: RW2_BEARING_DEGRADATION
  intensity: 0.5
steps:
  - id: s1
    phase: detect
    label: Detect
    description: See it
    action_required: Ack
    consequences_if_skipped: Bad
    time_limit_s: 30
success_criteria:
  - Nominal
`;

  it('compiles a valid YAML into an FDIRScenario', () => {
    const s = compileScenario(yaml, 'test.yaml');
    expect(s).not.toBeNull();
    expect(s!.id).toBe('SCN-ADCS-77');
    expect(s!.code).toBe('ADCS-COMPILE-77');
    expect(s!.subsystem).toBe('adcs');
    expect(s!.difficulty).toBe('Standard');
    expect(s!.steps.length).toBe(1);
    expect(s!.steps[0].completed).toBe(false);
    expect(s!.steps[0].timeLimitSeconds).toBe(30);
  });

  it('carries the authored faultType through compileInjectBlock', () => {
    const s = compileScenario(yaml, 'test.yaml');
    expect((s as { faultType?: string }).faultType).toBe('RW2_BEARING_DEGRADATION');
  });

  it('returns null for malformed YAML', () => {
    expect(compileScenario('scenario_id: [unclosed', 'bad.yaml')).toBeNull();
  });

  it('returns null for a schema-invalid document', () => {
    expect(compileScenario('scenario_id: NOPE\n', 'invalid.yaml')).toBeNull();
  });

  it('returns null when the fault_type is unsupported', () => {
    const unsupported = yaml.replace('RW2_BEARING_DEGRADATION', 'NOT_A_REAL_FAULT');
    expect(compileScenario(unsupported, 'unsupported.yaml')).toBeNull();
  });
});

describe('D-27: schema intensity bounds are enforced by the loader validator', () => {
  const yaml = `
scenario_id: SCN-ADCS-88
code: ADCS-INT-88
title: Intensity Bound Test
subsystem: adcs
difficulty: Standard
summary: Exercises the inject.intensity bound.
historical_analog: FOD-ADCS-01
trigger_time_s: 60
inject:
  fault_type: RW2_BEARING_DEGRADATION
  intensity: 99
steps:
  - id: s1
    phase: detect
    label: Detect
    description: See it
    action_required: Ack
    consequences_if_skipped: Bad
    time_limit_s: 30
success_criteria:
  - Nominal
`;

  it('rejects an out-of-range inject.intensity that used to pass and be clamped', () => {
    const errors = validateScenarioAgainstSchema({
      ...VALID_DOC,
      inject: { fault_type: 'RW2_BEARING_DEGRADATION', intensity: 99 },
    });
    expect(errors.some((e) => e.includes('/inject/intensity'))).toBe(true);
  });

  it('rejects an out-of-range inject.parameters.intensity (the fallback path)', () => {
    const errors = validateScenarioAgainstSchema({
      ...VALID_DOC,
      inject: { fault_type: 'RW2_BEARING_DEGRADATION', parameters: { intensity: 0.001 } },
    });
    expect(errors.some((e) => e.includes('/inject/parameters/intensity'))).toBe(true);
  });

  it('accepts intensity at the exact schema bounds [0.1, 2]', () => {
    for (const intensity of [0.1, 2]) {
      expect(
        validateScenarioAgainstSchema({
          ...VALID_DOC,
          inject: { fault_type: 'RW2_BEARING_DEGRADATION', intensity },
        }),
      ).toEqual([]);
    }
  });

  it('compileScenario rejects a document whose intensity is out of range', () => {
    expect(compileScenario(yaml, 'intensity-99.yaml')).toBeNull();
  });
});

describe('D-47: bounded loader diagnostics ring', () => {
  it('caps loaderDiagnostics at LOADER_DIAGNOSTICS_CAP and drops the oldest entries', () => {
    for (let i = 0; i < LOADER_DIAGNOSTICS_CAP + 3; i++) {
      expect(compileScenario('scenario_id: [unclosed\n', `ring-${i}.yaml`)).toBeNull();
    }
    expect(loaderDiagnostics.length).toBe(LOADER_DIAGNOSTICS_CAP);
    const sources = loaderDiagnostics.map((d) => d.source);
    expect(sources).toContain(`ring-${LOADER_DIAGNOSTICS_CAP + 2}.yaml`);
    expect(sources).not.toContain('ring-0.yaml');
  });
});
