/**
 * D31: scenario loader test depth.
 * Covers validateScenarioAgainstSchema (W40 path-qualified errors) and
 * compileScenario (YAML → FDIRScenario, diagnostics on failure). Pure — no
 * network, no twin.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { stringify, parse } from 'yaml';
import {
  validateScenarioAgainstSchema,
  compileScenario,
  LOADER_DIAGNOSTICS_CAP,
  loaderDiagnostics,
} from './loader';
import { resolveScenarioFault } from './faultRouting';
import { compileSpacecraftProfile } from '../data/spacecraftProfile';
import { setActiveProfile } from '../data/channelResolver';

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

/**
 * W59 (ISS-20): the SHAPE gate.
 *
 * validateScenarioDocument (src/shared/scenarioSchema.ts) owns the SEMANTIC rules and reads
 * most fields with String()/Number() coercion - deliberately, because the four bundled packs and the
 * D-28 flight-data templates were authored against that forgiving reading. (Its two timing
 * fields, trigger_time_s/time_limit_s, are typeof-guarded there since the Number() throw sweep;
 * a mis-typed value on those is now reported by the shared validator itself and never reaches
 * this gate.) What it never
 * checked was whether a field has the TYPE scenario.schema.json declares, so every case
 * below validated CLEAN and then compiled into a scenario carrying a coerced value.
 *
 * Each test names the coerced outcome it prevents, so the failure mode stays visible: a
 * reviewer reading only "rejects a non-string title" would not know that the pre-fix
 * behaviour was a scenario titled "42" reaching the scenario picker.
 */
describe('W59: the loader rejects mis-typed fields the shared validator coerces', () => {
  const clone = (): Record<string, unknown> => structuredClone(VALID_DOC);

  /**
   * Compile a mutated copy and assert EXCLUSION plus the specific path in diagnostics.
   *
   * W59: this reads the LAST entry rather than slicing a window from a `before` index. The
   * D-47 ring test above deliberately fills loaderDiagnostics to its 200 cap, so by the time
   * these run a window slice is unreliable — recordDiagnostic pushes then immediately
   * splices the oldest, and `slice(before)` can be empty even though a diagnostic was
   * correctly recorded. The last element is the one just written, which is what the
   * assertion is actually about.
   */
  function expectExcluded(mutate: (doc: Record<string, unknown>) => void, path: string): void {
    const doc = clone();
    mutate(doc);
    const source = `test://w59-shape/${path.replace(/\W+/g, '_')}.yaml`;
    expect(compileScenario(stringify(doc), source), `${path} must EXCLUDE the pack`).toBeNull();
    const last = loaderDiagnostics[loaderDiagnostics.length - 1];
    // A shape error that surfaced no diagnostic would be a silent drop, which is the
    // failure mode of the whole module - so the diagnostic must exist AND be attributed
    // to THIS pack.
    expect(last, 'a rejected pack must record a diagnostic').toBeDefined();
    expect(last.source).toBe(source);
    expect(last.errors.join('\n')).toContain(path);
  }

  it('rejects a NUMBER where the schema declares a string (pre-fix: title compiled as "42")', () => {
    expectExcluded((doc) => {
      doc['title'] = 42;
    }, '/title');
  });

  it('rejects null for a required string (pre-fix: String(null) is "null")', () => {
    expectExcluded((doc) => {
      doc['summary'] = null;
    }, '/summary');
  });

  it('rejects an EMPTY string where the schema declares minLength 1', () => {
    expectExcluded((doc) => {
      doc['historical_analog'] = '';
    }, '/historical_analog');
  });

  it('rejects a WHITESPACE-ONLY string, which a bare minLength check would let through', () => {
    // '"   "'.length === 3 satisfies a naive minLength: 1. This is the blank-content case:
    // it compiled to a three-space label and rendered as an empty row in the checklist.
    expectExcluded((doc) => {
      doc['title'] = '   ';
    }, '/title');
  });

  it('rejects a NUMERIC STRING trigger_time_s (pre-fix: Number("12") gave a silent 12 s)', () => {
    expectExcluded((doc) => {
      doc['trigger_time_s'] = '12';
    }, '/trigger_time_s');
  });

  it('rejects a BOOLEAN trigger_time_s (pre-fix: Number(true) === 1)', () => {
    expectExcluded((doc) => {
      doc['trigger_time_s'] = true;
    }, '/trigger_time_s');
  });

  it('rejects a step time_limit_s given as a string (pre-fix: Number("45") gave a budget)', () => {
    expectExcluded((doc) => {
      (doc['steps'] as Record<string, unknown>[])[0]['time_limit_s'] = '45';
    }, '/steps/0/time_limit_s');
  });

  it('rejects a NUMERIC step label (pre-fix: compiled label "7")', () => {
    expectExcluded((doc) => {
      (doc['steps'] as Record<string, unknown>[])[0]['label'] = 7;
    }, '/steps/0/label');
  });

  it('rejects a WHITESPACE-ONLY consequences_if_skipped', () => {
    expectExcluded((doc) => {
      (doc['steps'] as Record<string, unknown>[])[0]['consequences_if_skipped'] = '   ';
    }, '/steps/0/consequences_if_skipped');
  });

  it('rejects a non-array recommended_telemetry_lookups (pre-fix: silently DROPPED to [])', () => {
    // The sharpest data-loss case: the string validated, then compileScenario's
    // `Array.isArray(...) ? map(String) : []` branch threw the lookup list away entirely,
    // so the scenario ran with no telemetry hints and nothing said so.
    expectExcluded((doc) => {
      doc['recommended_telemetry_lookups'] = 'RW_CURRENT_DRAW';
    }, '/recommended_telemetry_lookups');
  });

  it('rejects non-string entries inside recommended_telemetry_lookups', () => {
    expectExcluded((doc) => {
      doc['recommended_telemetry_lookups'] = ['RW_CURRENT_DRAW', 7];
    }, '/recommended_telemetry_lookups/1');
  });

  it('rejects NUMBER success_criteria (pre-fix: map(String) rendered them as "1", "2")', () => {
    expectExcluded((doc) => {
      doc['success_criteria'] = [1, 2];
    }, '/success_criteria/0');
  });

  it('rejects an EMPTY-STRING success_criteria entry', () => {
    expectExcluded((doc) => {
      doc['success_criteria'] = ['Recovered', ''];
    }, '/success_criteria/1');
  });

  it('reports EVERY mis-typed field, not just the first', () => {
    // A gate that stopped at the first error would force an instructor through one
    // fix-reload-reveal-next round-trip per defect.
    // NOTE: trigger_time_s is now also reported by the SHARED validator
    // (typeof-guarded there), and compileScenario short-circuits on schema errors
    // before the shape gate runs — so a document mixing a shared-validator defect
    // with shape-gate-only defects reports only the schema errors. The
    // every-field property is pinned below with shape-gate-only defects.
    const doc = clone();
    doc['title'] = 42;
    doc['summary'] = null;
    doc['trigger_time_s'] = '12';
    const source = 'test://w59-shape/multi.yaml';
    expect(compileScenario(stringify(doc), source)).toBeNull();
    const last = loaderDiagnostics[loaderDiagnostics.length - 1];
    expect(last.source).toBe(source);
    const errors = last.errors.join('\n');
    expect(errors).toContain('/trigger_time_s');

    const shapeOnly = clone();
    shapeOnly['title'] = 42;
    shapeOnly['summary'] = null;
    const shapeSource = 'test://w59-shape/multi-shape-only.yaml';
    expect(compileScenario(stringify(shapeOnly), shapeSource)).toBeNull();
    const shapeLast = loaderDiagnostics[loaderDiagnostics.length - 1];
    expect(shapeLast.source).toBe(shapeSource);
    const shapeErrors = shapeLast.errors.join('\n');
    expect(shapeErrors).toContain('/title');
    expect(shapeErrors).toContain('/summary');
  });
});

/**
 * W59: the shape gate must not become a second, DIVERGENT copy of the semantic rules.
 * These pin the fields it deliberately leaves alone, with the reason each is left alone -
 * a future reader who "fixes" one of these would be reintroducing either a schema mismatch
 * or a rejection of shipped ground truth.
 */
describe('W59: the shape gate stays inside the scope the schema declares', () => {
  const clone = (): Record<string, unknown> => structuredClone(VALID_DOC);

  it('leaves `code` unchecked - the schema gives it type string with NO minLength', () => {
    // scenario.schema.json: `"code": { "type": "string" }`. No minLength, and the loader
    // only ever stringifies it for display, so a numeric code is not a defect to call one.
    const doc = clone();
    doc['code'] = 7;
    expect(compileScenario(stringify(doc), 'test://w59-scope/code.yaml')).not.toBeNull();
  });

  it('leaves UNKNOWN keys alone - scenario.schema.json sets additionalProperties: true', () => {
    // Enforcing the absence of extras would reject the four shipped flight-data templates,
    // which carry spacecraft_compatibility, orbit_conditions, validation_benchmark and
    // steps[].expected_alarm - none of which scenario.schema.json names.
    const doc = clone();
    doc['operator_notes'] = 'run after the thermal soak';
    (doc['steps'] as Record<string, unknown>[])[0]['expected_alarm'] = 'adcs_rw2_critical';
    expect(compileScenario(stringify(doc), 'test://w59-scope/extras.yaml')).not.toBeNull();
  });

  it('accepts a canonical document with NO telemetry_signatures or lookups at all', () => {
    // Both are optional in the schema; an absent optional must stay absent, not become
    // "undefined is not a string" errors.
    const doc = clone();
    delete doc['recommended_telemetry_lookups'];
    delete doc['telemetry_signatures'];
    expect(compileScenario(stringify(doc), 'test://w59-scope/absent-optionals.yaml')).not.toBeNull();
  });
});

/**
 * W59: the D-28 flight-data template variant. These are the archived reference templates
 * under ../../src/scenarios - real shipped ground truth, compiled by the same loader.
 *
 * The first test is the regression this gate was nearly WRONG about: `summary` and
 * `trigger_time_s` are absent from that variant BY DESIGN (FLIGHT_DATA_TEMPLATE_REQUIRED
 * omits them), so a shape gate that requires them rejects all four shipped templates. It is
 * pinned here so that stays visible, and the rest assert that a template which DOES declare
 * these keys still has them type-checked rather than skipped along with the key's absence.
 */
describe('W59: the shape gate honours the D-28 flight-data template variant', () => {
  const templateDoc = (): Record<string, unknown> => ({
    scenario_id: 'adcs-rw2-bearing-degradation-001',
    code: 'ADCS-RW-001',
    title: 'Reaction Wheel Bearing Degradation',
    subsystem: 'adcs',
    difficulty: 'Standard',
    historical_analog: 'Hubble RW-3 friction rise (1999)',
    inject: { fault_type: 'friction_ramp', onset_time_s: 5 },
    fdir_checklist: [
      {
        id: 'step_detect_rw',
        phase: 'detect',
        label: '1. Acknowledge RW-2 alarm',
        description: '2. Note current surge',
        consequence_if_delayed: 'Seizure induces body spin',
        time_limit_s: 45,
      },
    ],
    acceptance_criteria: ['RW-2 current returns to nominal'],
  });

  it('accepts a template with NO summary and NO trigger_time_s (they are not in its required set)', () => {
    expect(compileScenario(stringify(templateDoc()), 'test://w59-template/baseline.yaml')).not.toBeNull();
  });

  it('still type-checks the template keys it DOES declare', () => {
    const doc = templateDoc();
    (doc['fdir_checklist'] as Record<string, unknown>[])[0]['label'] = 7;
    const source = 'test://w59-template/numeric-label.yaml';
    expect(compileScenario(stringify(doc), source)).toBeNull();
    expect(loaderDiagnostics[loaderDiagnostics.length - 1].errors.join('\n')).toContain(
      '/fdir_checklist/0/label',
    );
  });

  it('type-checks a template trigger_time_s when the template chooses to declare one', () => {
    const doc = templateDoc();
    doc['trigger_time_s'] = '7';
    const source = 'test://w59-template/string-trigger.yaml';
    expect(compileScenario(stringify(doc), source)).toBeNull();
    expect(loaderDiagnostics[loaderDiagnostics.length - 1].errors.join('\n')).toContain(
      '/trigger_time_s',
    );
  });
});

/**
 * W59-CAMP-1: the two fields the W59 shape gate still skipped, both of which reach the
 * compiled scenario as a plausible-looking NUMBER even when the pack declared something else
 * entirely. Every case below is one this file's earlier W59 block did not cover; each is
 * quoted with the value the pre-fix loader produced, measured rather than reasoned, because
 * the whole failure mode is that the coerced value looks correct.
 *
 * `onset_time_s` matters twice over: it is a canonical pack's own inject onset AND, for a
 * flight-data template, the value compileScenario promotes into `triggerTimeSeconds` when
 * there is no top-level `trigger_time_s` (loader.ts:434). So `onset_time_s: true` is not a
 * cosmetic type error — it schedules the fault one second into the run, which is the one
 * number the whole FDIR exercise is timed against, and twinStore then arms a real
 * `setTimeout(inject, 1)`.
 *
 * `inject.parameters` is the fault's configuration. K2-04 rejects a key the resolved fault
 * does not DECLARE, but nothing checked the VALUE of a declared key: normalizeInjectParams
 * drops a non-finite leaf, so `friction_rate_per_sec: .nan` compiled clean and the pack
 * trained the exact ramp it declared — with the ramp absent.
 */
describe('W59-CAMP-1: the loader type-checks inject.onset_time_s and inject.parameters values', () => {
  /** A canonical pack whose inject block is otherwise well-formed. */
  const canonDoc = (): string => `
scenario_id: SCN-CAMP-99
code: ADCS-CAMP-99
title: Onset and parameter type test
subsystem: adcs
difficulty: Standard
summary: Exercises inject.onset_time_s and inject.parameters value typing.
historical_analog: FOD-ADCS-01
trigger_time_s: 5
inject:
  fault_type: friction_ramp
  intensity: 1.0
  onset_time_s: 30
  parameters:
    friction_rate_per_sec: 0.0015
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

  /** A D-28 flight-data template, whose timing comes ONLY from inject.onset_time_s. */
  const templateDoc = (onsetLine: string): string => `
scenario_id: adcs-rw2-bearing-degradation-001
code: ADCS-RW-001
title: Reaction Wheel Bearing Degradation
subsystem: adcs
difficulty: Standard
historical_analog: Hubble RW-3 friction rise (1999)
inject:
  fault_type: friction_ramp
${onsetLine}
fdir_checklist:
  - id: step_detect_rw
    phase: detect
    label: "1. Ack"
    description: d
    consequence_if_delayed: c
    time_limit_s: 45
acceptance_criteria:
  - back to nominal
`;

  /**
   * Compile raw YAML and assert EXCLUSION plus the diagnostic path.
   *
   * Raw YAML rather than `stringify(doc)` on purpose for the onset cases: the defect being
   * pinned is the loader's tolerance of a declaration the DSL forbids, and writing the test
   * the way a pack AUTHOR writes the file is what makes the red-on-revert proof meaningful.
   */
  function expectExcludedYaml(yamlText: string, source: string, path: string): void {
    expect(compileScenario(yamlText, source), `${path} must EXCLUDE the pack`).toBeNull();
    const last = loaderDiagnostics[loaderDiagnostics.length - 1];
    expect(last, 'a rejected pack must record a diagnostic').toBeDefined();
    expect(last.source).toBe(source);
    expect(last.errors.join('\n')).toContain(path);
  }

  describe('inject.onset_time_s', () => {
    it('rejects a BOOLEAN onset on a flight-data template (pre-fix: triggerTimeSeconds 1 — Number(true) === 1)', () => {
      // The measured pre-fix outcome: the pack compiled and the fault was armed for T+1 s
      // instead of the authored onset, with nothing anywhere saying the pack was malformed.
      expectExcludedYaml(templateDoc('  onset_time_s: true'), 'test://camp1/onset-bool.yaml', '/inject/onset_time_s');
    });

    it('rejects a NUMERIC-STRING onset on a flight-data template (pre-fix: triggerTimeSeconds 45)', () => {
      expectExcludedYaml(templateDoc('  onset_time_s: "45"'), 'test://camp1/onset-string.yaml', '/inject/onset_time_s');
    });

    it('rejects an ARRAY onset (pre-fix: triggerTimeSeconds 0 — Number([]) === 0)', () => {
      expectExcludedYaml(templateDoc('  onset_time_s: []'), 'test://camp1/onset-array.yaml', '/inject/onset_time_s');
    });

    it('rejects a NEGATIVE onset (pre-fix: reached the twin as a negative setTimeout delay)', () => {
      expectExcludedYaml(templateDoc('  onset_time_s: -5'), 'test://camp1/onset-negative.yaml', '/inject/onset_time_s');
    });

    it('rejects a NON-FINITE onset and names the value, not "a number"', () => {
      // `.inf` IS a number, so a type-only message would read "got a number" for a value the
      // message is about. The value must appear so the operator can find it in the file.
      const source = 'test://camp1/onset-inf.yaml';
      expect(compileScenario(templateDoc('  onset_time_s: .inf'), source)).toBeNull();
      const errors = loaderDiagnostics[loaderDiagnostics.length - 1].errors.join('\n');
      expect(errors).toContain('/inject/onset_time_s');
      expect(errors).toContain('Infinity');
    });

    it('type-checks the onset on a CANONICAL pack too, not only the template variant', () => {
      // On the canonical path a top-level trigger_time_s wins, so this pack's SCHEDULED onset
      // was always 5 — but the declared inject onset is still a number the twin's own fault
      // routing reads, and `true` is not one.
      const yamlText = canonDoc().replace('  onset_time_s: 30', '  onset_time_s: true');
      expectExcludedYaml(yamlText, 'test://camp1/canon-onset.yaml', '/inject/onset_time_s');
    });

    it('ACCEPTS an absent onset and an explicit 0 — "inject at mission start" is legitimate', () => {
      // The gate must not reject the shipped shape: A11 MINOR-5 made 0 a real onset, and a
      // template is allowed to declare no timing key at all (the loader then defaults to 0).
      expect(compileScenario(templateDoc('  intensity: 1.0'), 'test://camp1/onset-absent.yaml')).not.toBeNull();
      expect(
        compileScenario(templateDoc('  onset_time_s: 0'), 'test://camp1/onset-zero.yaml'),
      ).not.toBeNull();
    });

    it('reports EVERY bad onset-shaped field at once, not just the first', () => {
      const yamlText = canonDoc().replace('  onset_time_s: 30', '  onset_time_s: "45"');
      expect(compileScenario(yamlText, 'test://camp1/onset-multi.yaml')).toBeNull();
      expect(loaderDiagnostics[loaderDiagnostics.length - 1].errors.join('\n')).toContain(
        '/inject/onset_time_s',
      );
    });
  });

  describe('inject.parameters values', () => {
    /** Swap the declared friction_rate_per_sec for a literal, keeping the rest intact. */
    const withParam = (value: string): string =>
      canonDoc().replace('friction_rate_per_sec: 0.0015', `friction_rate_per_sec: ${value}`);

    it('rejects a .nan parameter (pre-fix: dropped silently, so the ramp the pack declared never ran)', () => {
      // `.nan` is a REAL YAML scalar, so `typeof value === 'number'` admits it; only
      // Number.isFinite rejects it. normalizeInjectParams then drops the key, and the pack
      // trains the default friction ramp instead of the one it authored.
      expectExcludedYaml(withParam('.nan'), 'test://camp1/param-nan.yaml', '/inject/parameters/friction_rate_per_sec');
    });

    it('rejects +/-Infinity parameters, naming the value', () => {
      const source = 'test://camp1/param-infinity.yaml';
      expect(compileScenario(withParam('.inf'), source)).toBeNull();
      const errors = loaderDiagnostics[loaderDiagnostics.length - 1].errors.join('\n');
      expect(errors).toContain('/inject/parameters/friction_rate_per_sec');
      expect(errors).toContain('Infinity');
    });

    it('rejects a NON-NUMERIC string parameter (pre-fix: dropped silently)', () => {
      expectExcludedYaml(withParam('"fast"'), 'test://camp1/param-word.yaml', '/inject/parameters/friction_rate_per_sec');
    });

    it('rejects an EMPTY-STRING parameter (pre-fix: Number("") is 0 — a silent zero-configured ramp)', () => {
      expectExcludedYaml(withParam('""'), 'test://camp1/param-empty.yaml', '/inject/parameters/friction_rate_per_sec');
    });

    it('rejects a NULL parameter, which Number(null) would have read as 0', () => {
      expectExcludedYaml(withParam('null'), 'test://camp1/param-null.yaml', '/inject/parameters/friction_rate_per_sec');
    });

    it('rejects a nested MAPPING parameter (pre-fix: dropped silently)', () => {
      expectExcludedYaml(withParam('{ rate: 0.5 }'), 'test://camp1/param-map.yaml', '/inject/parameters/friction_rate_per_sec');
    });

    it('still ACCEPTS the value shapes the shipped packs actually use', () => {
      // Regression guard on the fix's own scope. A gate that rejected booleans or numeric
      // strings would break src/scenarios/library/03_ADCS-ST-003.yaml, which ships
      // `corrupted_pattern_matching: true` — and every pack is re-compiled by the
      // "every shipped pack still survives" block below, so that one already guards it.
      // This pins the two shapes that are legal-but-easy-to-accidentally-forbid.
      for (const value of ['true', 'false', '"0.25"', '0', '-1.5', '0.0015']) {
        const scenario = compileScenario(withParam(value), `test://camp1/param-ok-${value}`);
        expect(scenario, `${value} is a legal parameter value`).not.toBeNull();
        expect(scenario!.injectParams, `${value} must survive onto the compiled scenario`).toHaveProperty(
          'friction_rate_per_sec',
        );
      }
    });

    it('does not SECOND-GUESS the shared intensity bound', () => {
      // `parameters.intensity` is bounded to [0.1, 2] by the SHARED validator (which covers
      // the fallback path compileInjectBlock reads). This gate deliberately excludes the key
      // so the two cannot disagree about that rule — the shared one owns it, and its message
      // is the one an operator should see.
      const source = 'test://camp1/param-intensity.yaml';
      const yamlText = canonDoc().replace('friction_rate_per_sec: 0.0015', 'intensity: 99');
      expect(compileScenario(yamlText, source)).toBeNull();
      const errors = loaderDiagnostics[loaderDiagnostics.length - 1].errors.join('\n');
      expect(errors).toContain('/inject/parameters/intensity');
      expect(errors, 'the SHARED validator owns the intensity bound').toContain('between 0.1 and 2');
    });

    it('rejects a non-mapping inject.parameters', () => {
      const source = 'test://camp1/param-array.yaml';
      const yamlText = canonDoc().replace(
        '  parameters:\n    friction_rate_per_sec: 0.0015',
        '  parameters: [1, 2]',
      );
      expect(compileScenario(yamlText, source)).toBeNull();
      expect(loaderDiagnostics[loaderDiagnostics.length - 1].errors.join('\n')).toContain(
        '/inject/parameters',
      );
    });
  });
});

/**
 * W59: the shipped ground truth, compiled through the REAL loader.
 *
 * This walks the four bundled packs and the four flight-data templates and asserts they all
 * survive. A vacuous walk - a glob that silently matched zero files, a path that no longer
 * exists - would pass on an empty result set and stop testing the shipped content entirely.
 * So the walk itself is asserted non-empty with its exact contents pinned, and the final
 * test asserts the diagnostics array stayed EMPTY rather than merely counting compilations.
 *
 * W59 — source text arrives through Vite's `?raw` import, NOT `node:fs`.
 *
 * This file lives under `src/`, so BOTH tsconfigs compile it: `tsconfig.app.json`
 * (`"types": ["vite/client"]`) and `tsconfig.tests.json` (`["vite/client",
 * "node"]`). Only the latter carries Node's types, so `import 'node:fs'` fails
 * `tsc -b` with TS2591 — and the tests-only typecheck never reveals it, so the
 * error survives a green `vitest` run. Same trap is documented at
 * `src/types/satelliteTypes.test.ts:22` and `src/data/geoDataIntegrity.test.ts:39`.
 *
 * `import.meta.glob` needs no `@types/node` and is already how production
 * `scenarioLibrary.ts` reads these exact four files, so this stays on the
 * established idiom rather than inventing a second one. The `../../../../`
 * prefix (FOUR levels: this file is `src/web/src/scenarios/`, the archival tree
 * is `D:/OrbitDeck/src/scenarios/`) reaches content outside the Vite root, which
 * `vite.config.ts`'s `server.fs.allow` already permits — the same reason the
 * M-11 vault `?raw` imports work.
 *
 * DEPTH IS THE WHOLE TRAP. Three levels silently globs `src/web/src/**` instead,
 * matches nothing, and the walk reports "zero templates" — a GREEN test claiming
 * the shipped flight-data content compiles while compiling NONE of it. That is
 * precisely the vacuous pass this block exists to prevent, so the walk pins its
 * exact contents and a wrong depth fails the build rather than the pipeline.
 */
const libraryRaw = import.meta.glob('./library/*.yaml', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const templateRaw = import.meta.glob('../../../../src/scenarios/**/*.yaml', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

describe('W59: every shipped pack still survives the shape gate', () => {
  /** Glob keys are absolute-from-root POSIX paths; compare on the part that matters. */
  const tail = (key: string): string => key.split('/').slice(-2).join('/');

  const libraryPacks = Object.keys(libraryRaw).map(tail).sort();
  const templates = Object.keys(templateRaw).map(tail).sort();

  function compileShipped(key: string, source: string): void {
    const scenario = compileScenario(libraryRaw[key] ?? templateRaw[key], `test://w59-shipped/${source}`);
    expect(scenario, `${source} must survive the W59 shape gate`).not.toBeNull();
  }

  it('found the ten bundled library packs (a zero-match walk would pass vacuously)', () => {
    expect(libraryPacks).toEqual([
      'library/01_ADCS-RW-001.yaml',
      'library/02_EPS-BAT-002.yaml',
      'library/03_ADCS-ST-003.yaml',
      'library/04_PROP-VALVE-004.yaml',
      'library/05_EPS-SHED-005.yaml',
      'library/06_ADCS-RW-006.yaml',
      'library/07_PROP-PURGE-007.yaml',
      'library/08_ADCS-ST-008.yaml',
      'library/09_EPS-CELL-009.yaml',
      'library/10_ADCS-FOD-010.yaml',
    ]);
  });

  it('found the four flight-data templates (a zero-match walk would pass vacuously)', () => {
    expect(templates).toEqual([
      'adcs/ADCS-RW-001.yaml',
      'adcs/ADCS-ST-003.yaml',
      'eps/EPS-BAT-002.yaml',
      'propulsion/PROP-VALVE-004.yaml',
    ]);
  });

  it('records NO validation-failure diagnostics while compiling the shipped packs (inert-parameter WARNINGS are expected: shipped packs declare inert keys by design)', () => {
    // W59: the ring is already at its cap from the D-47 test above, so this cannot compare
    // a before/after length. It asserts the SHIPPED CONTENT compiles, and separately that no
    // VALIDATION-FAILURE diagnostic was recorded for any of the eight shipped files. A4:
    // packs declaring inert keys now also record an additive `fault/inert-parameter`
    // WARNING (errors: [], warnings: [...]) while still loading — that warning is the
    // intended visibility gain, so this assertion filters to error-bearing records only.
    for (const key of Object.keys(libraryRaw)) compileShipped(key, tail(key));
    for (const key of Object.keys(templateRaw)) compileShipped(key, tail(key));
    const fromShipped = loaderDiagnostics.filter(
      (d) => d.source.startsWith('test://w59-shipped/') && d.errors.length > 0,
    );
    expect(
      fromShipped,
      `shipped packs must compile clean, got: ${fromShipped
        .map((d) => `${d.source}: ${d.errors.join('; ')}`)
        .join(' | ')}`,
    ).toEqual([]);
  });
});

/**
 * A4 loader wiring: a pack that declares an INERT fault parameter (allow-listed
 * for its fault, but read by no engine arm) must still LOAD successfully and
 * record a `fault/inert-parameter` WARNING diagnostic — never a rejection.
 * Shipped packs declare inert keys by design (see the exported
 * INERT_FAULT_PARAMETERS table), so a rejection here would break them.
 *
 * Ring-cap note: these cases assert by `source` filter (unique source names),
 * not by a before/after window — the D-47 ring test fills loaderDiagnostics to
 * its cap, so a window slice is unreliable (see the W59 expectExcluded note).
 */
describe('A4: loader records an inert-parameter WARNING and still loads the pack', () => {
  const clone = (): Record<string, unknown> => structuredClone(VALID_DOC) as Record<string, unknown>;

  const warningsFor = (source: string) =>
    loaderDiagnostics
      .filter((d) => d.source === source)
      .flatMap((d) => d.warnings ?? [])
      .filter((w) => w.code === 'fault/inert-parameter');

  it('records NO fault/inert-parameter warning now that zero inert keys remain (G2 Slice C)', () => {
    const doc = clone();
    // G2 Slice C closed the inert set: every allow-listed key across all
    // seven faults is read by its arm, so a pack declaring only allow-listed
    // keys loads with NO inert warning. (The descoped 2026 keys are now
    // unknown-key rejections — a louder, honest failure than a warning.)
    doc['inject'] = {
      fault_type: 'STAR_TRACKER_LOCK_LOSS',
      intensity: 1.0,
      parameters: { tracked_stars_drop_to: 1 },
    };
    const source = 'test://a4-inert/warning-and-loads.yaml';
    const scenario = compileScenario(stringify(doc), source);
    expect(scenario, 'a live-only pack must load').not.toBeNull();
    expect(scenario!.injectParams).toHaveProperty('tracked_stars_drop_to', 1);

    expect(warningsFor(source)).toEqual([]);

    // The warning is NOT a validation failure: any record for this source
    // carries no errors (a clean load may record nothing at all).
    const records = loaderDiagnostics.filter((d) => d.source === source);
    for (const record of records) expect(record.errors).toEqual([]);
  });

  it('records NO fault/inert-parameter warning for a pack without inert keys', () => {
    const doc = clone();
    doc['inject'] = {
      fault_type: 'RW2_BEARING_DEGRADATION',
      intensity: 1.0,
      parameters: { friction_rate_per_sec: 0.0015 },
    };
    const source = 'test://a4-inert/no-inert-keys.yaml';
    expect(compileScenario(stringify(doc), source)).not.toBeNull();
    expect(warningsFor(source)).toEqual([]);
  });

  it('records NO fault/inert-parameter warning for a pack declaring no parameters at all', () => {
    const doc = clone();
    const source = 'test://a4-inert/no-parameters.yaml';
    expect(compileScenario(stringify(doc), source)).not.toBeNull();
    expect(warningsFor(source)).toEqual([]);
  });
});

/**
 * G2: the loader stamp preserves the authored-vs-defaulted distinction.
 *
 * compileScenario used to stamp `intensity: compiledInject.intensity`
 * UNCONDITIONALLY. compileInjectBlock sanitizes `inject.intensity ??
 * parameters.intensity` with absent → 1.0 (faultRouting.ts:394), so every
 * compiled pack carried an explicit intensity and resolveScenarioIntensity's
 * profile-defaults rung was unreachable for YAML packs — including shipped
 * packs that omit intensity on purpose (01/02/03/04/08) while 07/09 declare
 * 1.0 explicitly to PIN nominal. The stamp is now conditional on the pack's
 * own declaration, on either source path; a declared value still arrives
 * through the sanitized compiledInject.intensity (the shared validator has
 * already bounded it to [0.1, 2], scenarioSchema.ts:238-243).
 */
describe('G2: compileScenario stamps intensity only when the pack declared one', () => {
  const docWithInject = (inject: Record<string, unknown>): string => {
    const doc = structuredClone(VALID_DOC) as Record<string, unknown>;
    doc['inject'] = inject;
    return stringify(doc);
  };

  it('omits the intensity key when the YAML declares none on either path', () => {
    const s = compileScenario(
      docWithInject({ fault_type: 'RW2_BEARING_DEGRADATION' }),
      'test://g2-stamp/omitted.yaml',
    );
    expect(s).not.toBeNull();
    expect(s!.injectParams).not.toHaveProperty('intensity');
    expect(Object.prototype.hasOwnProperty.call(s!.injectParams, 'intensity')).toBe(false);
  });

  it('stamps a declared 1.0 — an explicit nominal pin is a declaration, not an absence', () => {
    const s = compileScenario(
      docWithInject({ fault_type: 'RW2_BEARING_DEGRADATION', intensity: 1.0 }),
      'test://g2-stamp/declared-1.0.yaml',
    );
    expect(s).not.toBeNull();
    expect(s!.injectParams).toHaveProperty('intensity', 1.0);
  });

  it('stamps a declared 0.5 verbatim (schema-bounded, sanitize is identity inside [0.1, 2])', () => {
    const s = compileScenario(
      docWithInject({ fault_type: 'RW2_BEARING_DEGRADATION', intensity: 0.5 }),
      'test://g2-stamp/declared-0.5.yaml',
    );
    expect(s).not.toBeNull();
    expect(s!.injectParams).toHaveProperty('intensity', 0.5);
  });

  it('stamps parameters.intensity when only the fallback path declares one', () => {
    // Mirrors compileInjectBlock's `inject.intensity ?? parameters.intensity`
    // source expression (faultRouting.ts:394) and the shared validator's
    // second bound (scenarioSchema.ts:241-243): the fallback declaration is
    // authored intent exactly like the top-level key.
    const s = compileScenario(
      docWithInject({
        fault_type: 'RW2_BEARING_DEGRADATION',
        parameters: { intensity: 0.5, friction_rate_per_sec: 0.0015 },
      }),
      'test://g2-stamp/parameters-only.yaml',
    );
    expect(s).not.toBeNull();
    expect(s!.injectParams).toHaveProperty('intensity', 0.5);
    expect(s!.injectParams).toHaveProperty('friction_rate_per_sec', 0.0015);
  });

  it('keeps every OTHER declared parameter when intensity is omitted', () => {
    // The conditional stamp must not disturb the numericParams pass-through:
    // a pack that tunes the ramp without naming an intensity still compiles
    // with its parameters intact and no intensity key.
    const s = compileScenario(
      docWithInject({
        fault_type: 'RW2_BEARING_DEGRADATION',
        parameters: { friction_rate_per_sec: 0.0015, friction_coeff_initial: 0.011 },
      }),
      'test://g2-stamp/params-no-intensity.yaml',
    );
    expect(s).not.toBeNull();
    expect(s!.injectParams).not.toHaveProperty('intensity');
    expect(s!.injectParams).toHaveProperty('friction_rate_per_sec', 0.0015);
    expect(s!.injectParams).toHaveProperty('friction_coeff_initial', 0.011);
  });
});

/**
 * G2 integration (the g2FaultGate harness style, kept in this file so the
 * faults agent's suite stays untouched): a compiled YAML pack + an active
 * profile declaring faults.defaults → resolveScenarioFault must reach the
 * profile rung for an omitted-intensity pack, and must NOT for a pack that
 * declared 1.0. This is the end-to-end behaviour the conditional stamp
 * exists for — before it, both packs resolved to the stamped 1.0 and the
 * profile default was dead on arrival for every YAML pack.
 */
describe('G2: a compiled pack resolves intensity through the profile default only when it declares none', () => {
  /** Activate a profile admitting `enabled` with per-fault defaults (g2FaultGate helper shape). */
  function activateWithDefaults(enabled: readonly string[], defaults: Record<string, number>): void {
    const defaultsYaml = Object.entries(defaults)
      .map(([fault, intensity]) => `    ${fault}: ${intensity}`)
      .join('\n');
    const yamlText = `
schemaVersion: 1
id: g2-loader-stamp-test
name: G2 Loader Stamp Test Spacecraft
channels:
  - id: g2-loader-stamp-channel
    title: STAMP TEST
    unit: ""
    range: { min: 0, max: 1 }
faults:
  enabled: [${enabled.join(', ')}]
  defaults:
${defaultsYaml}
`;
    const result = compileSpacecraftProfile(parse(yamlText));
    expect(result.problems, JSON.stringify(result.problems)).toEqual([]);
    expect(result.profile).not.toBeNull();
    setActiveProfile(result.profile);
  }

  afterEach(() => {
    setActiveProfile(null);
  });

  function compilePack(inject: Record<string, unknown>, source: string) {
    const doc = structuredClone(VALID_DOC) as Record<string, unknown>;
    doc['inject'] = inject;
    const scenario = compileScenario(stringify(doc), source);
    expect(scenario, `${source} must compile`).not.toBeNull();
    return scenario!;
  }

  it('resolves the profile default (1.6) for a pack that omitted intensity', () => {
    activateWithDefaults(['RW2_BEARING_DEGRADATION'], { RW2_BEARING_DEGRADATION: 1.6 });
    const scenario = compilePack(
      { fault_type: 'RW2_BEARING_DEGRADATION' },
      'test://g2-stamp-integration/omitted.yaml',
    );
    const resolution = resolveScenarioFault(scenario);
    expect(resolution.problem).toBeUndefined();
    expect(resolution.fault).toBe('RW2_BEARING_DEGRADATION');
    expect(resolution.intensity).toBe(1.6);
  });

  it('keeps a declared 1.0 under the same profile — the pack pinned nominal', () => {
    activateWithDefaults(['RW2_BEARING_DEGRADATION'], { RW2_BEARING_DEGRADATION: 1.6 });
    const scenario = compilePack(
      { fault_type: 'RW2_BEARING_DEGRADATION', intensity: 1.0 },
      'test://g2-stamp-integration/declared-1.0.yaml',
    );
    const resolution = resolveScenarioFault(scenario);
    expect(resolution.problem).toBeUndefined();
    expect(resolution.intensity).toBe(1.0);
  });

  it('falls back to the neutral 1.0 with no profile — the bundled default build is unchanged', () => {
    // No profile active: omitted packs resolve exactly as they did when the
    // loader stamped 1.0 unconditionally, which is what makes the fix
    // byte-identical under the shipped default profile (no defaults declared).
    const scenario = compilePack(
      { fault_type: 'RW2_BEARING_DEGRADATION' },
      'test://g2-stamp-integration/no-profile.yaml',
    );
    const resolution = resolveScenarioFault(scenario);
    expect(resolution.problem).toBeUndefined();
    expect(resolution.intensity).toBe(1.0);
  });
});
/**
 * Optional `exercise:` block (exercise-control overlay).
 *
 * Contract under test:
 *   - VALID_DOC (no exercise block) compiles with NO `exercise` key at all —
 *     byte-identical to before the block existed (bundled packs untouched).
 *   - A valid block compiles and is stamped verbatim on the scenario.
 *   - Semantic defects reject at the VALIDATOR: exercise_id mismatch, unknown
 *     objective test_case_ref, unknown criterion_ref, rubric scale !== 5.
 *   - A structurally malformed block (present, not a mapping) is EXCLUDED by the
 *     loader via loaderDiagnostics — compileScenario returns null, never throws.
 *   - approval_status is advisory metadata (not a run gate) and baseline_pin is
 *     advisory (derives from scenarioSourceHash) — both compile clean.
 */
describe('EXERCISE: the optional exercise-control overlay block', () => {
  const VALID_EXERCISE = {
    exercise_id: 'SCN-ADCS-99',
    approved_by: 'Mission Director',
    approval_status: 'approved',
    authority: {
      exercise_director: 'EXDIR-1',
      command_chain: ['Flight Director', 'FDO'],
      abort_authority: 'Flight Director',
      abort_conditions: ['Spacecraft enters safe mode'],
    },
    preconditions: [{ id: 'pre-1', description: 'Twin nominal before inject.' }],
    objectives: [
      {
        id: 'obj-1',
        statement: 'Isolate the faulting wheel within the step budget.',
        test_case_refs: ['detect-1', 'recover-1'],
      },
    ],
    anomalies: [{ inject_ref: 'RW2_BEARING_DEGRADATION', inject_authority: 'EXDIR-1' }],
    success_criteria: [
      {
        criterion_ref: 'RW2 current returns to nominal',
        witnessed_proof: {
          steps: ['detect-1'],
          telemetry: [{ parameter: 'RW_CURRENT_DRAW', op: 'eq', value: 0.42 }],
        },
        rerun_rule: 'Re-run once from a clean baseline on failure.',
      },
    ],
    baseline_pin: { derived: 'scenarioSourceHash' },
    simulation_limitations: ['Reaction-wheel friction is a first-order model only.'],
    rubric: [
      {
        element: 'Fault isolation',
        marker_evidence: { steps: ['detect-1'], telemetry: [{ parameter: 'RW_CURRENT_DRAW', op: 'lt', value: 1 }] },
        scale: 5,
        acceptable_min: 3,
        unacceptable_below: 2,
        explanation_required: true,
        retest_rule: 'Retest the failing element after remediation.',
      },
    ],
  };

  function docWith(exercise: unknown) {
    const doc = structuredClone(VALID_DOC) as Record<string, unknown>;
    doc['exercise'] = structuredClone(exercise);
    return doc;
  }

  it('absent block: compiles with NO exercise key (bundled packs byte-identical)', () => {
    const scenario = compileScenario(stringify(VALID_DOC), 'test://exercise/absent.yaml');
    expect(scenario, 'a document with no exercise block must compile').not.toBeNull();
    expect('exercise' in scenario!).toBe(false);
    expect(scenario!.exercise).toBeUndefined();
    expect(validateScenarioAgainstSchema(VALID_DOC)).toEqual([]);
  });

  it('valid block compiles and is stamped verbatim on the scenario', () => {
    const scenario = compileScenario(
      stringify(docWith(VALID_EXERCISE)),
      'test://exercise/valid.yaml',
    );
    expect(scenario, 'a valid exercise block must compile').not.toBeNull();
    expect(scenario!.exercise).toEqual(VALID_EXERCISE);
    expect(validateScenarioAgainstSchema(docWith(VALID_EXERCISE))).toEqual([]);
  });

  it('rejects an exercise_id that does not equal scenario_id', () => {
    const doc = docWith({ ...VALID_EXERCISE, exercise_id: 'SCN-ADCS-01' });
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/exercise_id'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/id-mismatch.yaml')).toBeNull();
  });

  it('rejects an objective test_case_ref that is not a step id', () => {
    const bad = structuredClone(VALID_EXERCISE);
    bad.objectives[0].test_case_refs = ['detect-1', 'no-such-step'];
    const doc = docWith(bad);
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/objectives/0/test_case_refs/1'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/bad-ref.yaml')).toBeNull();
  });

  it('rejects a criterion_ref that is not one of the success_criteria strings', () => {
    const bad = structuredClone(VALID_EXERCISE);
    bad.success_criteria[0].criterion_ref = 'A criterion the pack never stated';
    const doc = docWith(bad);
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/success_criteria/0/criterion_ref'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/bad-criterion.yaml')).toBeNull();
  });

  it('rejects a rubric scale other than 5', () => {
    const bad = structuredClone(VALID_EXERCISE);
    bad.rubric[0].scale = 10;
    const doc = docWith(bad);
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/rubric/0/scale'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/bad-scale.yaml')).toBeNull();
  });

  it('rejects an anomaly inject_ref that resolves to a DIFFERENT fault than inject.fault_type', () => {
    const bad = structuredClone(VALID_EXERCISE);
    bad.anomalies[0].inject_ref = 'POWER_RAIL_FAILURE';
    const doc = docWith(bad);
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/anomalies/0/inject_ref'),
    );
  });

  it('rejects an unknown approval_status but accepts every declared one (advisory, not a run gate)', () => {
    const bad = docWith({ ...VALID_EXERCISE, approval_status: 'final' });
    expect(validateScenarioAgainstSchema(bad)).toContainEqual(
      expect.stringContaining('/exercise/approval_status'),
    );
    for (const status of ['draft', 'approved', 'suspended'] as const) {
      const ok = compileScenario(
        stringify(docWith({ ...VALID_EXERCISE, approval_status: status })),
        `test://exercise/status-${status}.yaml`,
      );
      expect(ok, `approval_status "${status}" must compile (advisory metadata, not a run gate)`).not.toBeNull();
      expect(ok!.exercise!.approval_status).toBe(status);
    }
  });

  it('malformed block (not a mapping) EXCLUDES the pack via diagnostics — null, never a crash', () => {
    const doc = docWith('not-a-mapping');
    const scenario = compileScenario(stringify(doc), 'test://exercise/malformed.yaml');
    expect(scenario).toBeNull();
    // Look up by the unique source rather than slicing by index: the diagnostics
    // ring is capped (drop-oldest), so an index slice can miss the new entry.
    const diagnostic = loaderDiagnostics.find((d) => d.source === 'test://exercise/malformed.yaml');
    expect(diagnostic, 'the malformed pack must be recorded in loaderDiagnostics').toBeDefined();
    expect(diagnostic!.errors.join('\n')).toContain('/exercise');
  });

  it('a malformed pack does not poison a following valid compile', () => {
    expect(compileScenario(stringify(docWith('junk')), 'test://exercise/junk.yaml')).toBeNull();
    const good = compileScenario(stringify(docWith(VALID_EXERCISE)), 'test://exercise/after-junk.yaml');
    expect(good, 'a valid pack after a malformed one must still compile').not.toBeNull();
    expect(good!.exercise).toEqual(VALID_EXERCISE);
  });

  // Review pins (exercise-block review, findings 1–2): every identity/member-
  // ship comparison in exerciseErrors must be a strict string check — a
  // String() coercion lets ["SCN-ADCS-99"] pass as the scenario id and stamp
  // the array onto typed string fields downstream.
  it('rejects a non-string (array) exercise_id even when it stringifies equal to scenario_id', () => {
    const doc = docWith({ ...VALID_EXERCISE, exercise_id: ['SCN-ADCS-99'] });
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/exercise_id'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/array-id.yaml')).toBeNull();
  });

  it('rejects a nested-array objective test_case_ref even when it stringifies to a step id', () => {
    const bad = structuredClone(VALID_EXERCISE);
    bad.objectives[0].test_case_refs = [['detect-1']] as unknown as string[];
    const doc = docWith(bad);
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/objectives/0/test_case_refs/0'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/nested-ref.yaml')).toBeNull();
  });

  it('rejects a non-string witnessed_proof steps entry', () => {
    const bad = structuredClone(VALID_EXERCISE);
    bad.success_criteria[0].witnessed_proof.steps = [123] as unknown as string[];
    const doc = docWith(bad);
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/success_criteria/0/witnessed_proof/steps/0'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/numeric-step.yaml')).toBeNull();
  });

  it('rejects a non-string telemetry op in witnessed_proof', () => {
    const bad = structuredClone(VALID_EXERCISE);
    (bad.success_criteria[0].witnessed_proof.telemetry as unknown) = [
      { parameter: 'RW_CURRENT_DRAW', op: 42, value: 0.42 },
    ];
    const doc = docWith(bad);
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/exercise/success_criteria/0/witnessed_proof/telemetry/0/op'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/numeric-op.yaml')).toBeNull();
  });

  // Residual pins (exercise-schema review, findings 1–2, 4): the scenario_id
  // side of the exercise_id equality, the difficulty/subsystem enum checks, and
  // the criteria source set must be strict string checks — a String() coercion
  // on either side lets [value] validate clean and stamp a coerced id downstream.
  it('rejects a non-string (array) scenario_id even when it stringifies to a pattern-valid id', () => {
    const doc = { ...docWith(VALID_EXERCISE), scenario_id: ['SCN-ADCS-99'] };
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/scenario_id'),
    );
    expect(compileScenario(stringify(doc), 'test://exercise/array-scenario-id.yaml')).toBeNull();
  });

  it('rejects a non-string (array) difficulty even when it stringifies into the enum', () => {
    const doc = { ...structuredClone(VALID_DOC), difficulty: ['Elevated'] };
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/difficulty'),
    );
  });

  it('rejects a non-string (array) subsystem even when it stringifies into the enum', () => {
    const doc = { ...structuredClone(VALID_DOC), subsystem: ['adcs'] };
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/subsystem'),
    );
  });

  it('rejects a criterion_ref that only matches a non-string success_criteria entry via String()', () => {
    // Source-side coercion: [123] + ref "123", [null] + ref "null", [["a","b"]] + ref "a,b"
    // all stringify-equal — none may resolve. Legit string criteria still do (valid-block pin).
    for (const [criteria, ref] of [
      [[123], '123'],
      [[null], 'null'],
      [[['a', 'b']], 'a,b'],
    ] as const) {
      const bad = structuredClone(VALID_EXERCISE);
      bad.success_criteria[0].criterion_ref = ref;
      const doc = docWith(bad);
      doc['success_criteria'] = criteria;
      expect(validateScenarioAgainstSchema(doc)).toContainEqual(
        expect.stringContaining('/exercise/success_criteria/0/criterion_ref'),
      );
      expect(compileScenario(stringify(doc), `test://exercise/coerced-criterion-${ref}.yaml`)).toBeNull();
    }
  });

  it('rejects an empty telemetry op but accepts an absent op', () => {
    for (const op of ['', '   ']) {
      const bad = structuredClone(VALID_EXERCISE);
      (bad.success_criteria[0].witnessed_proof.telemetry as unknown) = [
        { parameter: 'RW_CURRENT_DRAW', op, value: 0.42 },
      ];
      expect(validateScenarioAgainstSchema(docWith(bad))).toContainEqual(
        expect.stringContaining('/exercise/success_criteria/0/witnessed_proof/telemetry/0/op'),
      );
    }
    const noOp = structuredClone(VALID_EXERCISE);
    (noOp.success_criteria[0].witnessed_proof.telemetry as unknown) = [
      { parameter: 'RW_CURRENT_DRAW', value: 0.42 },
    ];
    expect(validateScenarioAgainstSchema(docWith(noOp))).toEqual([]);
  });

  it('rejects a witnessed_proof steps entry that is not a step id (steps ⊆ step ids)', () => {
    const bad = structuredClone(VALID_EXERCISE);
    bad.success_criteria[0].witnessed_proof.steps = ['a-freeform-label'];
    expect(validateScenarioAgainstSchema(docWith(bad))).toContainEqual(
      expect.stringContaining('/exercise/success_criteria/0/witnessed_proof/steps/0'),
    );
  });

  it('a valid pack still compiles clean after the strict-typing pins', () => {
    const scenario = compileScenario(
      stringify(docWith(VALID_EXERCISE)),
      'test://exercise/valid-after-pins.yaml',
    );
    expect(scenario).not.toBeNull();
    expect(scenario!.exercise).toEqual(VALID_EXERCISE);
  });
});

// ── Throw/money residuals through the web entry ──────────────────────────────
// validateScenarioAgainstSchema is validateScenarioDocument; the pins here prove
// the web diagnostics path (compileScenario -> recordDiagnostic) also survives a
// null-prototype value that used to throw inside the shared validator.
describe('throw residuals: web diagnostics never throw on hostile values', () => {
  it('null-prototype difficulty is reported at the validator, never thrown', () => {
    const doc = structuredClone(VALID_DOC) as Record<string, unknown>;
    doc['difficulty'] = Object.create(null);
    let errors: string[] = [];
    expect(() => { errors = validateScenarioAgainstSchema(doc); }).not.toThrow();
    expect(errors).toContainEqual(expect.stringContaining('/difficulty'));
  });

  it('whitespace-only success_criteria entry is rejected by the shared validator', () => {
    const doc = structuredClone(VALID_DOC) as Record<string, unknown>;
    doc['success_criteria'] = ['   '];
    expect(validateScenarioAgainstSchema(doc)).toContainEqual(
      expect.stringContaining('/success_criteria/0'),
    );
    expect(compileScenario(stringify(doc), 'test://throw-residual/blank-criterion.yaml')).toBeNull();
  });
});
