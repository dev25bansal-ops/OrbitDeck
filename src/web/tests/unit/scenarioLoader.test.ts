import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { SCENARIO_LIBRARY } from '../../src/scenarios/scenarioLibrary';
import {
  compileScenario,
  loaderDiagnostics,
  validateScenarioAgainstSchema,
  type ScenarioDiagnostic,
} from '../../src/scenarios/loader';
import { LIBRARY_SCENARIO_FAULTS, SUPPORTED_FAULT_TYPES } from '../../src/scenarios/faultRouting';

/**
 * W39/W40: the YAML files in src/web/src/scenarios/library/ are the canonical scenario
 * source; scenarioLibrary.ts compiles them at module load. These tests pin the data
 * contract the rest of the app depends on (ids used by useSatelliteState, the fault-routing
 * decision path, and the pslv-c59.json campaign references).
 *
 * FLAKE FIX (this audit): `loaderDiagnostics` is a PROCESS-WIDE append-only array, and
 * every case below that deliberately compiles a broken document writes to it. The
 * "compiles the 4 canonical scenarios … with no diagnostics" assertion was therefore only
 * true if it ran BEFORE any of them. In the declared order it does — but
 * `vitest run --sequence.shuffle` reorders freely and a shuffled run failed:
 *
 *   $ npx vitest run tests/unit/scenarioLoader.test.ts --sequence.shuffle
 *   × compiles the 4 canonical scenarios from YAML with no diagnostics
 *   AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal []
 *
 * (reproduced 4 of 6 shuffles). The claim under test is a property of the SHIPPED
 * library, so it is measured against a snapshot taken HERE, at module scope — after
 * `scenarioLibrary`'s eager import has compiled the four YAML files and before any test
 * body has run. That snapshot is order-independent by construction: no test can append
 * to the array before the module body finished. (The first fix attempt kept reading the
 * live array inside the test body and was still order-dependent — that is the whole
 * point of snapshotting here rather than there.)
 */
const SHIPPED_LIBRARY_DIAGNOSTICS = loaderDiagnostics.map((d) => ({ ...d, errors: [...d.errors] }));

/** The diagnostics THIS case appended, relative to its own entry baseline. */
const diagnosticsSince = (baseline: number): typeof loaderDiagnostics =>
  loaderDiagnostics.slice(baseline);

/**
 * A4 loader-warning wave narrowing (see HARDENING-LOOP-LOG.md "A4 loader
 * wiring"): shipped packs that declare inert keys by design now record a
 * `fault/inert-parameter` WARNING diagnostic (errors: []) while still loading.
 * The shipped-library claim is therefore "no shipped pack has validation
 * ERRORS", not "no diagnostics at all" — warning visibility is the intended
 * gain and is pinned in src/scenarios/loader.test.ts (A4 describe block),
 * mirroring the error-filter narrowing already applied there (W59).
 */
const shippedErrorDiagnostics = (diagnostics: readonly ScenarioDiagnostic[]): ScenarioDiagnostic[] =>
  diagnostics.filter((d) => d.errors.length > 0);

describe('W39 scenario DSL runtime', () => {
  it('compiles the 10 canonical scenarios from YAML with no validation errors', () => {
    // The module-load snapshot, not the live array: the ten SHIPPED packs compiled
    // without validation ERRORS, regardless of what any sibling test deliberately
    // broke. A4: warning-bearing records (errors: []) are expected here — shipped
    // packs declare inert keys by design and the loader records a
    // `fault/inert-parameter` WARNING for them while still loading the pack;
    // that warning visibility is pinned in src/scenarios/loader.test.ts (A4 block).
    const shippedErrors = shippedErrorDiagnostics(SHIPPED_LIBRARY_DIAGNOSTICS);
    expect(shippedErrors).toEqual([]);
    // RED-ON-REVERT PROBE: with a shipped pack broken this reads a non-empty array.
    expect(shippedErrors.length).toBe(0);
    expect(SCENARIO_LIBRARY.map((s) => s.id)).toEqual([
      'SCN-ADCS-01',
      'SCN-EPS-02',
      'SCN-ADCS-03',
      'SCN-PROP-04',
      'SCN-EPS-05',
      'SCN-ADCS-06',
      'SCN-PROP-07',
      'SCN-ADCS-08',
      'SCN-EPS-09',
      'SCN-ADCS-10',
    ]);
  });

  it('the shipped-library error filter still catches a synthetic error-bearing record (non-vacuous)', () => {
    // Sanity proof for the A4 narrowing above: a record with validation errors
    // must survive the error filter and fail the filtered [] / length-0
    // assertions, so a genuinely broken shipped pack cannot pass vacuously.
    const synthetic: ScenarioDiagnostic = {
      source: 'synthetic://broken-shipped-pack.yaml',
      errors: ['synthetic validation error'],
    };
    const filtered = shippedErrorDiagnostics([...SHIPPED_LIBRARY_DIAGNOSTICS, synthetic]);
    expect(() => expect(filtered).toEqual([])).toThrow();
    expect(() => expect(filtered.length).toBe(0)).toThrow();
    expect(filtered).toEqual([synthetic]);
  });

  it('preserves the public shape the UI depends on (steps, criteria, lookups)', () => {
    const adcs = SCENARIO_LIBRARY.find((s) => s.id === 'SCN-ADCS-01')!;
    expect(adcs.code).toBe('ADCS-RW-001');
    expect(adcs.difficulty).toBe('Standard');
    expect(adcs.triggerTimeSeconds).toBe(5);
    expect(adcs.steps).toHaveLength(4);
    expect(adcs.steps.every((st) => st.completed === false)).toBe(true);
    expect(adcs.steps.map((st) => st.id)).toEqual([
      'step_detect',
      'step_telemetry_confirm',
      'step_isolate_rw',
      'step_verify_recovery',
    ]);
    expect(adcs.successCriteria).toContain('RW-2 current draw drops to 0.0A');
    expect(adcs.recommendedTelemetryLookups).toContain('RW_CURRENT_DRAW');
    expect(adcs.steps.some((st) => st.commandSnippet === 'ADCS_SWITCH_WHEEL_SPARE')).toBe(true);
  });

  it('library scenarios carry their authored fault through the supported set', () => {
    for (const scenario of SCENARIO_LIBRARY) {
      expect(SUPPORTED_FAULT_TYPES).toContain(scenario.faultType);
      expect(Object.keys(scenario.injectParams ?? {}).length).toBeGreaterThan(0);
    }
    // The legacy id-based mapping stays consistent with the compiled faultTypes.
    for (const scenario of SCENARIO_LIBRARY) {
      expect(scenario.faultType).toBe(LIBRARY_SCENARIO_FAULTS[scenario.id]);
    }
  });

  it('all pslv-c59.json campaign scenario_ids resolve in the compiled library', async () => {
    const campaign = (await import('../../src/data/pslv-c59.json')).default as {
      scenarios: Array<{ scenario_id: string }>;
    };
    const ids = new Set(SCENARIO_LIBRARY.map((s) => s.id));
    for (const entry of campaign.scenarios) {
      expect(ids.has(entry.scenario_id)).toBe(true);
    }
  });

  it('a deliberately broken YAML lands in diagnostics and is excluded', () => {
    const baseline = loaderDiagnostics.length;
    const broken = compileScenario(
      'scenario_id: SCN-BAD-99\nsubsystem: warp_drive\nsteps: []\n',
      'test://broken.yaml'
    );
    expect(broken).toBeNull();
    const added = diagnosticsSince(baseline);
    expect(added).toHaveLength(1);
    expect(added[0].source).toBe('test://broken.yaml');
    expect(added[0].errors.length).toBeGreaterThan(0);
  });
});

describe('W40 schema validation', () => {
  const validMinimal = `scenario_id: SCN-TST-01
code: TST-001
title: "Test Scenario"
subsystem: eps
difficulty: Standard
summary: "x"
historical_analog: "y"
trigger_time_s: 0
inject:
  fault_type: exothermic_thermal_runaway
  onset_time_s: 1
steps:
  - id: s1
    phase: detect
    label: "L"
    description: "D"
    action_required: "A"
    consequences_if_skipped: "C"
    time_limit_s: 10
success_criteria:
  - "done"
`;

  it('accepts a valid minimal document with no errors', () => {
    expect(validateScenarioAgainstSchema(parse(validMinimal))).toEqual([]);
    expect(compileScenario(validMinimal, 'test://valid.yaml')).not.toBeNull();
  });

  it('rejects a missing required field with a path-qualified error', () => {
    const missing = validMinimal.replace('title: "Test Scenario"\n', '');
    const errors = validateScenarioAgainstSchema(parse(missing));
    expect(errors).toContainEqual('/title: required field missing');
  });

  it('rejects a bad subsystem enum', () => {
    const bad = validMinimal.replace('subsystem: eps', 'subsystem: warp_drive');
    expect(validateScenarioAgainstSchema(parse(bad))).toContainEqual(
      expect.stringContaining('/subsystem')
    );
  });

  it('rejects duplicate step ids', () => {
    const dup = validMinimal.replace(
      'success_criteria:',
      `  - id: s1
    phase: detect
    label: "L2"
    description: "D"
    action_required: "A"
    consequences_if_skipped: "C"
    time_limit_s: 5
success_criteria:`
    );
    expect(validateScenarioAgainstSchema(parse(dup))).toContainEqual(
      expect.stringContaining('duplicate step id')
    );
  });

  it('rejects a bad phase enum', () => {
    const badPhase = validMinimal.replace('phase: detect', 'phase: panic');
    expect(validateScenarioAgainstSchema(parse(badPhase))).toContainEqual(
      expect.stringContaining('/steps/0/phase')
    );
  });

  it('compiles only supported fault types (unsupported → diagnostics, not silent)', () => {
    const baseline = loaderDiagnostics.length;
    const badFault = validMinimal.replace(
      'fault_type: exothermic_thermal_runaway',
      'fault_type: warp_core_breach'
    );
    expect(compileScenario(badFault, 'test://badfault.yaml')).toBeNull();
    const added = diagnosticsSince(baseline);
    expect(added).toHaveLength(1);
    expect(added[0].source).toBe('test://badfault.yaml');
  });
});
