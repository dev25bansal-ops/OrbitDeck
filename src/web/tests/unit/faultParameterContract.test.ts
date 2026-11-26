/**
 * K2-04 + K2-01 + K2-02: the per-fault inject-parameter contract, pinned at both
 * ends - the declared table (faultRouting.ts) and the load-time rejection (loader.ts).
 *
 * Before this contract existed, a pack could declare any inject.parameters key and it
 * compiled clean; the key was copied verbatim and the physics never read it, so the pack
 * looked configured and was not. These tests fail the moment a pack, the table, or the
 * loader check drifts apart.
 *
 * RED INPUTS (what makes each of these go red):
 *   - add a foreign-arm key to any library pack, e.g. tracked_stars_drop_to: 1 in
 *     01_ADCS-RW-001.yaml (RW2 arm) -> the per-pack contract test AND the loader
 *     rejection test both fail;
 *   - delete a key from SUPPORTED_FAULT_PARAMETERS that a shipped pack still declares
 *     -> the per-pack contract test fails and the pack is EXCLUDED from the library;
 *   - revert the unknownFaultParameterKeys() check in loader.ts -> the loader rejection
 *     test fails;
 *   - revert the finite/non-negative trigger guard in loader.ts -> the K2-02 test fails.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import {
  SUPPORTED_FAULT_PARAMETERS,
  normalizeFaultType,
  normalizeInjectParams,
  unknownFaultParameterKeys,
} from '../../src/scenarios/faultRouting';
import { compileScenario, loaderDiagnostics } from '../../src/scenarios/loader';

// Suites run from the package root (src/web); anchor on process.cwd().
const libraryRoot = resolve(process.cwd(), 'src/scenarios/library');
const templatesRoot = resolve(process.cwd(), '../../src/scenarios');

function collectYamlFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectYamlFiles(full));
    else if (entry.endsWith('.yaml')) out.push(full);
  }
  return out.sort();
}

const packFiles = collectYamlFiles(libraryRoot);

describe('K2-04: the declared table covers exactly the supported fault vocabulary', () => {
  it('has one entry per supported fault type, and no others', () => {
    expect(Object.keys(SUPPORTED_FAULT_PARAMETERS).sort()).toEqual([
      'BATTERY_CELL2_THERMAL_RUNAWAY',
      'COMMS_LINK_LOSS',
      'POWER_RAIL_FAILURE',
      'PROPULSION_OVERPRESSURE',
      'RW2_BEARING_DEGRADATION',
      'SENSOR_RAIL_DROPOUT',
      'STAR_TRACKER_LOCK_LOSS',
    ]);
  });

  it('declares no empty fault entry (an empty list would reject every pack)', () => {
    for (const [fault, keys] of Object.entries(SUPPORTED_FAULT_PARAMETERS)) {
      expect(keys.length, `${fault} must declare at least one parameter`).toBeGreaterThan(0);
    }
  });

  it('claims nothing is wrong when the fault does not resolve', () => {
    expect(unknownFaultParameterKeys('not_a_fault', { anything: 1 })).toEqual([]);
    expect(unknownFaultParameterKeys(undefined, { friction_rate_per_sec: 1 })).toEqual([]);
  });
});

describe('K2-04: normalizeInjectParams binds the copy to the fault it is handed', () => {
  it('drops a key the resolved fault does not declare', () => {
    const out = normalizeInjectParams({ friction_rate_per_sec: 0.01, tracked_stars_drop_to: 1 }, 'RW2_BEARING_DEGRADATION');
    expect(out).toEqual({ friction_rate_per_sec: 0.01 });
  });

  it('resolves the alias BEFORE deciding (friction_ramp is the RW2 arm)', () => {
    const out = normalizeInjectParams({ friction_rate_per_sec: 0.01, quaternion_noise_sigma: 0.25 }, 'friction_ramp');
    expect(out).toEqual({ friction_rate_per_sec: 0.01 });
  });

  it('keeps the legacy pass-through when no fault is given', () => {
    // campaignOrchestrator.firePendingInject is not bound to the per-fault contract
    // and deliberately calls normalizeInjectParams with one argument.
    const out = normalizeInjectParams({
      friction_rate_per_sec: 0.01,
      corrupted_pattern_matching: true,
    });
    expect(out).toEqual({ friction_rate_per_sec: 0.01, corrupted_pattern_matching: true });
  });

  it('always allows intensity - it is an inject-block field, not a fault parameter', () => {
    const out = normalizeInjectParams({ intensity: 0.5, quaternion_noise_sigma: 0.25 }, 'STAR_TRACKER_LOCK_LOSS');
    expect(out).toEqual({ intensity: 0.5, quaternion_noise_sigma: 0.25 });
  });
});

describe('K2-04 + K2-01: every shipped pack declares only parameters its fault supports', () => {
  it('found the library packs (guards against a silently empty walk)', () => {
    expect(packFiles.length).toBeGreaterThan(0);
  });

  for (const file of packFiles) {
    const name = file.slice(libraryRoot.length + 1);

    it(`${name}: every inject.parameters key is declared for its normalized fault`, () => {
      const doc = parse(readFileSync(file, 'utf8')) as Record<string, any>;
      const inject = (doc.inject ?? {}) as Record<string, any>;
      const fault = normalizeFaultType(inject.fault_type);
      expect(fault, `${name} must declare a supported fault_type`).not.toBeNull();
      const declared = Object.keys(inject.parameters ?? {});
      expect(declared.length, `${name} is expected to configure its fault`).toBeGreaterThan(0);
      expect(unknownFaultParameterKeys(fault, inject.parameters ?? {})).toEqual([]);
    });

    it(`${name}: still compiles - the contract does not exclude the shipped pack`, () => {
      const scenario = compileScenario(readFileSync(file, 'utf8'), `test://k2-04/${name}`);
      expect(scenario, `${name} must survive the K2-04 gate`).not.toBeNull();
    });
  }
});

describe('K2-04: a pack that spells a parameter for the wrong arm is EXCLUDED', () => {
  const foreignKey = 'tracked_stars_drop_to'; // star-tracker arm only

  it('loader.ts rejects the pack and names the offending key and fault', () => {
    const file = join(libraryRoot, '01_ADCS-RW-001.yaml');
    const doc = parse(readFileSync(file, 'utf8')) as Record<string, any>;
    doc.inject.parameters[foreignKey] = 1;
    const before = loaderDiagnostics.length;
    const source = 'test://k2-04-foreign-parameter.yaml';
    const scenario = compileScenario(stringify(doc), source);
    expect(scenario).toBeNull();
    const added = loaderDiagnostics.slice(before);
    expect(added.length).toBe(1);
    expect(added[0].source).toBe(source);
    expect(added[0].errors.some((e) => e.includes(foreignKey))).toBe(true);
    expect(added[0].errors.some((e) => e.includes('RW2_BEARING_DEGRADATION'))).toBe(true);
  });
});

describe('K2-02: an unparseable trigger is rejected, never silently NaN', () => {
  const templateFile = join(templatesRoot, 'adcs', 'ADCS-ST-003.yaml');

  it('a flight-data template with a non-numeric onset_time_s is EXCLUDED', () => {
    const doc = parse(readFileSync(templateFile, 'utf8')) as Record<string, any>;
    delete doc.trigger_time_s;
    doc.inject.onset_time_s = 'later';
    expect(compileScenario(stringify(doc), 'test://k2-02-bad-onset.yaml')).toBeNull();
  });

  it('the same template with a numeric onset_time_s compiles to a finite trigger', () => {
    const doc = parse(readFileSync(templateFile, 'utf8')) as Record<string, any>;
    delete doc.trigger_time_s;
    doc.inject.onset_time_s = 7;
    const scenario = compileScenario(stringify(doc), 'test://k2-02-good-onset.yaml');
    expect(scenario).not.toBeNull();
    expect(scenario?.triggerTimeSeconds).toBe(7);
  });

  it('an absent trigger defaults to 0 (inject at mission start), not NaN', () => {
    const doc = parse(readFileSync(templateFile, 'utf8')) as Record<string, any>;
    delete doc.trigger_time_s;
    delete doc.inject.onset_time_s;
    const scenario = compileScenario(stringify(doc), 'test://k2-02-absent-onset.yaml');
    expect(scenario).not.toBeNull();
    expect(scenario?.triggerTimeSeconds).toBe(0);
  });
});
