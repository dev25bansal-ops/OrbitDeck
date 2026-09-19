import { parse } from 'yaml';
import type { FDIRScenario } from '../types/satellite';
import { compileInjectBlock, normalizeFaultType, type SupportedFaultType } from './faultRouting';
// A11 MINOR-4: the supported-fault error string is derived from the shared fault-name
// table (read-only import) instead of a hand-maintained literal that could drift.
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
// ENH-10: schema vocabulary single-sourced from src/shared — the server's
// scenario-pack validator composes from the SAME constants.
import {
  SCHEMA_REQUIRED,
  SCHEMA_SUBSYSTEMS,
  SCHEMA_PHASES,
  SCHEMA_DIFFICULTIES,
  STEP_REQUIRED,
  SCENARIO_ID_PATTERN,
  SCENARIO_ID_PATTERN_HINT,
} from '@shared/scenarioSchema';

/**
 * W39: scenario DSL runtime. The YAML files under ./library/ are now the CANONICAL source
 * of the scenario library — the hand-duplicated TS literals are gone (previously the YAMLs
 * were decorative dead source and the TS objects were hand-synced, so edits to one silently
 * diverged from the other — ARCH-06/S-1).
 *
 * Compile pipeline: raw YAML → parse → validateScenarioAgainstSchema (W40, hand-rolled
 * subset mirroring scenario.schema.json) → compileScenario → FDIRScenario. Any scenario
 * that fails validation is EXCLUDED from the library and reported in loaderDiagnostics —
 * never silently dropped, never partially compiled.
 */

/** W40: hand-rolled validation subset of scenario.schema.json (required/type/enum).
 *  ENH-10: constants single-sourced from src/shared/scenarioSchema.ts. */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

/** W40: returns human-readable, path-qualified errors; empty array = valid. */
export function validateScenarioAgainstSchema(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return ['/: scenario document must be a mapping'];
  }
  for (const key of SCHEMA_REQUIRED) {
    if (raw[key] === undefined) errors.push(`/${key}: required field missing`);
  }
  if (errors.length) return errors;

  if (!SCENARIO_ID_PATTERN.test(String(raw['scenario_id']))) {
    errors.push(SCENARIO_ID_PATTERN_HINT);
  }
  if (!SCHEMA_DIFFICULTIES.includes(String(raw['difficulty']) as never)) {
    errors.push(`/difficulty: "${String(raw['difficulty'])}" not in ${SCHEMA_DIFFICULTIES.join('|')}`);
  }
  if (!SCHEMA_SUBSYSTEMS.includes(String(raw['subsystem']).toLowerCase() as never)) {
    errors.push(`/subsystem: "${String(raw['subsystem'])}" not in ${SCHEMA_SUBSYSTEMS.join('|')}`);
  }
  const trigger = Number(raw['trigger_time_s']);
  if (!Number.isFinite(trigger) || trigger < 0) {
    errors.push('/trigger_time_s: must be a non-negative number');
  }
  const inject = raw['inject'];
  if (!isPlainObject(inject)) {
    errors.push('/inject: must be a mapping');
  } else if (!isNonEmptyString(inject['fault_type'])) {
    errors.push('/inject/fault_type: required non-empty string');
  }
  const steps = raw['steps'];
  if (!Array.isArray(steps) || steps.length === 0) {
    errors.push('/steps: must be a non-empty array');
  } else {
    const seen = new Set<string>();
    steps.forEach((step, i) => {
      const path = `/steps/${i}`;
      if (!isPlainObject(step)) {
        errors.push(`${path}: must be a mapping`);
        return;
      }
      for (const key of STEP_REQUIRED) {
        if (step[key] === undefined) errors.push(`${path}/${key}: required field missing`);
      }
      if (!isNonEmptyString(step['id'])) {
        errors.push(`${path}/id: required non-empty string`);
      } else if (seen.has(String(step['id']))) {
        errors.push(`${path}/id: duplicate step id "${String(step['id'])}"`);
      } else {
        seen.add(String(step['id']));
      }
      if (step['phase'] !== undefined && !SCHEMA_PHASES.includes(String(step['phase']) as never)) {
        errors.push(`${path}/phase: "${String(step['phase'])}" not in ${SCHEMA_PHASES.join('|')}`);
      }
      const limit = Number(step['time_limit_s']);
      if (!Number.isFinite(limit) || limit <= 0) {
        errors.push(`${path}/time_limit_s: must be a positive number`);
      }
    });
  }
  if (!Array.isArray(raw['success_criteria']) || raw['success_criteria'].length === 0) {
    errors.push('/success_criteria: must be a non-empty array');
  }
  return errors;
}

export interface ScenarioDiagnostic {
  source: string;
  errors: string[];
}

/** Diagnostics for every YAML that failed to compile (surfaced, never silent). */
export const loaderDiagnostics: ScenarioDiagnostic[] = [];

/** Raw YAML sources keyed by filename — export/import payload for a future marketplace. */
export const SCENARIO_LIBRARY_YAML_SOURCES: Record<string, string> = {};

/**
 * Compile one raw YAML document. Returns null (after recording diagnostics) when the
 * document is invalid. Injects are compiled through the same compileInjectBlock used by
 * the authoring modal, so authored and library scenarios share one decision path; the
 * compiled scenario carries faultType/injectParams so resolveScenarioFault honors the
 * authored fault directly (the LIBRARY_SCENARIO_FAULTS id map remains a fallback for
 * legacy callers).
 */
export function compileScenario(rawYaml: string, sourceName: string): FDIRScenario | null {
  const fail = (errors: string[]): null => {
    loaderDiagnostics.push({ source: sourceName, errors });
    return null;
  };
  let raw: unknown;
  try {
    raw = parse(rawYaml);
  } catch (e) {
    return fail([`yaml parse error: ${e instanceof Error ? e.message : String(e)}`]);
  }
  const schemaErrors = validateScenarioAgainstSchema(raw);
  if (schemaErrors.length) return fail(schemaErrors);

  const doc = raw as Record<string, unknown>;
  const inject = doc['inject'] as Record<string, unknown>;
  const compiledInject = compileInjectBlock(inject);
  if (!compiledInject.faultType) {
    // A11 MINOR-4: supported list single-sourced from src/shared/faultNames.ts —
    // alias names normalize through the same table (normalizeFaultType).
    return fail([
      `/inject/fault_type: "${String(inject['fault_type'])}" is not a supported fault (supported: ${SUPPORTED_FAULT_TYPES.join(', ')} and the alias names in shared/faultNames.ts)`,
    ]);
  }

  const steps = (doc['steps'] as unknown[]).map((step) => {
    const s = step as Record<string, unknown>;
    return {
      id: String(s['id']),
      phase: String(s['phase']) as 'detect' | 'isolate' | 'recover' | 'verify',
      label: String(s['label']),
      description: String(s['description']),
      ...(s['command_snippet'] !== undefined ? { commandSnippet: String(s['command_snippet']) } : {}),
      actionRequired: String(s['action_required']),
      consequencesIfSkipped: String(s['consequences_if_skipped']),
      completed: false,
      timeLimitSeconds: Number(s['time_limit_s']),
    };
  });

  const scenario: FDIRScenario & { faultType?: SupportedFaultType } = {
    id: String(doc['scenario_id']),
    code: String(doc['code']),
    title: String(doc['title']),
    subsystem: String(doc['subsystem']).toLowerCase() as FDIRScenario['subsystem'],
    difficulty: String(doc['difficulty']) as FDIRScenario['difficulty'],
    summary: String(doc['summary']),
    historicalAnalog: String(doc['historical_analog']),
    triggerTimeSeconds: Number(doc['trigger_time_s']),
    recommendedTelemetryLookups: Array.isArray(doc['recommended_telemetry_lookups'])
      ? (doc['recommended_telemetry_lookups'] as unknown[]).map(String)
      : [],
    steps,
    successCriteria: (doc['success_criteria'] as unknown[]).map(String),
    // W39: library scenarios now carry their authored fault explicitly — same decision
    // path as authored scenarios (resolveScenarioFault honors faultType first).
    faultType: compiledInject.faultType,
    injectParams: { ...compiledInject.numericParams, intensity: compiledInject.intensity },
  };
  return scenario;
}
