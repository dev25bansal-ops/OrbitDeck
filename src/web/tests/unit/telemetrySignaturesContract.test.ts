/**
 * K2-03: `telemetry_signatures` is declared in scenario.schema.json and populated by all four
 * shipped packs, but compileScenario never read it and the compiled scenario had no field for
 * it, so the documented surface did not ship. These tests pin the field to the pack YAML.
 *
 * RED INPUTS (what makes each of these go red):
 *   - revert the compileTelemetrySignatures() call in loader.ts (or drop the field from the
 *     compiled object): every test below fails, the first with `telemetrySignatures` undefined;
 *   - change a pack's telemetry_signatures (e.g. critical_threshold: 3 -> 4 in
 *     03_ADCS-ST-003.yaml): 'compiled == declared YAML' fails for that pack;
 *   - accept a malformed entry instead of rejecting the pack: the three EXCLUDED cases fail.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { compileScenario, loaderDiagnostics } from '../../src/scenarios/loader';
import type { ScenarioDiagnostic } from '../../src/scenarios/loader';

const libraryRoot = resolve(process.cwd(), 'src/scenarios/library');
const templatesRoot = resolve(process.cwd(), '../../src/scenarios');

const packFiles = [
  join(libraryRoot, '01_ADCS-RW-001.yaml'),
  join(libraryRoot, '02_EPS-BAT-002.yaml'),
  join(libraryRoot, '03_ADCS-ST-003.yaml'),
  join(libraryRoot, '04_PROP-VALVE-004.yaml'),
  join(templatesRoot, 'adcs/ADCS-RW-001.yaml'),
  join(templatesRoot, 'eps/EPS-BAT-002.yaml'),
  join(templatesRoot, 'adcs/ADCS-ST-003.yaml'),
  join(templatesRoot, 'propulsion/PROP-VALVE-004.yaml'),
];

describe('K2-03: every shipped pack compiles the telemetry_signatures it declares', () => {
  for (const file of packFiles) {
    const name = file.slice((file.includes('/library/') ? libraryRoot : templatesRoot).length + 1);

    it(`${name}: compiled signatures match the YAML declarations exactly`, () => {
      const raw = readFileSync(file, 'utf8');
      const declared = (parse(raw) as { telemetry_signatures?: Record<string, unknown>[] })
        .telemetry_signatures;
      expect(declared, `${name} is expected to declare telemetry_signatures`).toBeDefined();
      const scenario = compileScenario(raw, `test://k2-03/${name}`);
      expect(scenario, `${name} must compile`).not.toBeNull();
      // Bind once: `scenario?.telemetrySignatures.map(...)` type-checks only while the
      // optional chain is the ENTIRE expression, so the compiled field is asserted
      // present here instead of being dereferenced through a chain.
      const signatures = scenario?.telemetrySignatures;
      expect(signatures, `${name} must compile telemetry signatures`).toBeDefined();
      expect(signatures).toEqual(declared);
      expect(signatures!.map((s) => s.parameter)).toEqual(
        declared!.map((s) => s['parameter']),
      );
    });
  }
});

describe('K2-03: the compiled field carries the star-tracker 3-star critical threshold', () => {
  it('03_ADCS-ST-003.yaml compiles ADCS_ST1_TRACKED_STARS with critical_threshold 3', () => {
    const scenario = compileScenario(
      readFileSync(join(libraryRoot, '03_ADCS-ST-003.yaml'), 'utf8'),
      'test://k2-03/st-tracked-stars.yaml',
    );
    expect(scenario).not.toBeNull();
    const signatures = scenario?.telemetrySignatures;
    expect(signatures, 'the pack must compile telemetry signatures').toBeDefined();
    const stars = signatures!.find((s) => s.parameter === 'ADCS_ST1_TRACKED_STARS');
    expect(stars).toBeDefined();
    expect(stars?.critical_threshold).toBe(3);
    expect(stars?.nominal_envelope).toEqual([12, 20]);
  });

  it('preserves the per-pack keys the schema does not name (expected_nominal/fault_value)', () => {
    const scenario = compileScenario(
      readFileSync(join(libraryRoot, '03_ADCS-ST-003.yaml'), 'utf8'),
      'test://k2-03/st-locked-flag.yaml',
    );
    const lock = scenario?.telemetrySignatures!.find((s) => s.parameter === 'ADCS_ST1_LOCKED_FLAG');
    expect(lock?.['expected_nominal']).toBe(true);
    expect(lock?.['fault_value']).toBe(false);
  });
});

describe('K2-03: a pack with no telemetry_signatures compiles to an empty list', () => {
  it('absent field -> [] rather than undefined', () => {
    const file = join(libraryRoot, '01_ADCS-RW-001.yaml');
    const doc = parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    delete doc['telemetry_signatures'];
    const scenario = compileScenario(stringify(doc), 'test://k2-03-no-signatures.yaml');
    expect(scenario).not.toBeNull();
    expect(scenario?.telemetrySignatures).toEqual([]);
  });
});

describe('K2-03: a malformed telemetry_signatures entry EXCLUDES the pack', () => {
  const file = join(libraryRoot, '01_ADCS-RW-001.yaml');
  const base = () => parse(readFileSync(file, 'utf8')) as Record<string, any>;

  // A4 narrowing (mirrors shippedErrorDiagnostics in scenarioLoader.test.ts):
  // the base pack declares inert inject parameters by design, so the loader
  // records a `fault/inert-parameter` WARNING diagnostic (errors: []) during
  // compile BEFORE the exclusion is recorded. The exclusion claim is therefore
  // "exactly one ERROR-bearing record", not "exactly one diagnostic record".
  const errorRecords = (records: readonly ScenarioDiagnostic[]): ScenarioDiagnostic[] =>
    records.filter((r) => r.errors.length > 0);

  function expectExcluded(doc: Record<string, any>, source: string, expectedError: string): void {
    const before = loaderDiagnostics.length;
    expect(compileScenario(stringify(doc), source), source).toBeNull();
    const errorRecordList = errorRecords(loaderDiagnostics.slice(before));
    expect(errorRecordList.length).toBe(1);
    expect(errorRecordList[0].source).toBe(source);
    expect(errorRecordList[0].errors.join(' ')).toContain(expectedError);
  }

  it('the error-record filter keeps exactly the error-bearing record (non-vacuous)', () => {
    // Non-vacuity pin for the A4 narrowing above: if the predicate were
    // inverted (warnings-aware) or broken, this fails instead of letting
    // expectExcluded pass vacuously on a warning-only record.
    const errorBearing: ScenarioDiagnostic = {
      source: 'synthetic://error-bearing.yaml',
      errors: ['/telemetry_signatures: synthetic exclusion'],
    };
    const warningOnly: ScenarioDiagnostic = {
      source: 'synthetic://warning-only.yaml',
      errors: [],
      warnings: [
        {
          code: 'fault/inert-parameter',
          message: 'synthetic inert-parameter warning',
          fault: 'BATTERY_CELL2_THERMAL_RUNAWAY',
          keys: ['internal_short_resistance_ohm'],
        },
      ],
    };
    const mixed: ScenarioDiagnostic[] = [warningOnly, errorBearing];
    expect(errorRecords(mixed)).toEqual([errorBearing]);
    expect(errorRecords(mixed).length).toBe(1);
    // An inverted predicate would keep the warning-only record instead:
    expect(() => expect(mixed.filter((r) => r.errors.length === 0)).toEqual([errorBearing])).toThrow();
  });

  it('the field must be an array when present', () => {
    const doc = base();
    doc.telemetry_signatures = { parameter: 'ADCS_RW2_CURRENT_AMPS' };
    expectExcluded(doc, 'test://k2-03-not-an-array.yaml', '/telemetry_signatures: must be an array');
  });

  it('every entry must be an object carrying a non-empty parameter', () => {
    const doc = base();
    doc.telemetry_signatures = [{ critical_threshold: 1 }];
    expectExcluded(doc, 'test://k2-03-no-parameter.yaml', '/telemetry_signatures/0/parameter');

    const doc2 = base();
    doc2.telemetry_signatures = ['ADCS_RW2_CURRENT_AMPS'];
    expectExcluded(doc2, 'test://k2-03-not-an-object.yaml', '/telemetry_signatures/0: must be an object');
  });

  it('a non-numeric critical_threshold is rejected, not silently dropped', () => {
    const doc = base();
    doc.telemetry_signatures = [{ parameter: 'ADCS_RW2_CURRENT_AMPS', critical_threshold: 'high' }];
    expectExcluded(doc, 'test://k2-03-bad-threshold.yaml', '/telemetry_signatures/0/critical_threshold');
  });

  it('a non-numeric nominal_envelope is rejected', () => {
    const doc = base();
    doc.telemetry_signatures = [{ parameter: 'ADCS_RW2_CURRENT_AMPS', nominal_envelope: ['lo', 'hi'] }];
    expectExcluded(doc, 'test://k2-03-bad-envelope.yaml', '/telemetry_signatures/0/nominal_envelope');
  });
});
