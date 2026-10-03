import { parse } from 'yaml';
import type { FDIRScenario, ScenarioTelemetrySignature } from '../types/satellite';

import {
  compileInjectBlock,
  normalizeFaultType,
  unknownFaultParameterKeys,
  type SupportedFaultType,
} from './faultRouting';
// A11 MINOR-4: the supported-fault error string is derived from the shared fault-name
// table (read-only import) instead of a hand-maintained literal that could drift.
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
// ENH-10 / D-26: the schema VOCABULARY and the validation RULES both live in
// src/shared/scenarioSchema.ts, and this loader is wired to the shared rules so
// a rule cannot be dropped on the web side only. The server pack validator
// parses YAML and delegates to the same shared contract.
import { validateScenarioDocument } from '@shared/scenarioSchema';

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

/**
 * W40/D-26/D-27: human-readable, path-qualified schema errors; empty array = valid.
 * Thin re-export of the shared rule set (kept under this name because the authoring
 * modal and the tests import it from the loader).
 */
export function validateScenarioAgainstSchema(raw: unknown): string[] {
  return validateScenarioDocument(raw);
}

export interface ScenarioDiagnostic {
  source: string;
  errors: string[];
}

/**
 * D-47: ring capacity for the diagnostics list. scenarioPackService compiles every
 * server-supplied pack through compileScenario on each catalog refresh, so an
 * attacker-controlled (or merely broken) pack store used to grow loaderDiagnostics
 * forever — unbounded client-side memory. Oldest entries fall off past the cap,
 * matching LOG_CAP / TTY_RING_CAP / TREND_RING_CAP elsewhere in the repo.
 */
export const LOADER_DIAGNOSTICS_CAP = 200;

/** Diagnostics for every YAML that failed to compile (surfaced, never silent). */
export const loaderDiagnostics: ScenarioDiagnostic[] = [];

/** Bounded append (drop-oldest) — the only writer of loaderDiagnostics. */
function recordDiagnostic(diagnostic: ScenarioDiagnostic): void {
  loaderDiagnostics.push(diagnostic);
  if (loaderDiagnostics.length > LOADER_DIAGNOSTICS_CAP) {
    loaderDiagnostics.splice(0, loaderDiagnostics.length - LOADER_DIAGNOSTICS_CAP);
  }
  // D-28: LOUD, never a silent skip. The scalar library load path aggregates
  // these once after eager import; logging here makes an invalid scenario
  // visible on EVERY compile path (pack sync, authoring modal, tests) as soon
  // as it fails.
  console.warn(
    `[scenarioLoader] ${diagnostic.source} failed validation:\n` +
      diagnostic.errors.map((e) => `  - ${e}`).join('\n'),
  );
}

/** Raw YAML sources keyed by filename — export/import payload for a future marketplace. */
export const SCENARIO_LIBRARY_YAML_SOURCES: Record<string, string> = {};

/**
 * K2-03: one `telemetry_signatures[]` entry. The field is declared in scenario.schema.json
 * and populated by all four shipped packs, but nothing ever read it: compileScenario dropped
 * it and FDIRScenario had no field to hold it, so the documented surface never shipped.
 *
 * The schema-named keys are typed; any further per-pack key (the packs use expected_nominal,
 * fault_value and nominal_value) is preserved verbatim, so compiling the field loses nothing
 * a pack declares.
 */

/** Schema-declared finite-number fields of a telemetry signature (scenario.schema.json). */
const TELEMETRY_SIGNATURE_NUMERIC_KEYS = [
  'warning_threshold',
  'critical_threshold',
  'emergency_threshold',
  'apid',
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * K2-03: compile the optional telemetry_signatures array. Absent -> an empty array (the
 * field is optional in the schema). Present but malformed -> path-qualified errors, so a bad
 * entry EXCLUDES the pack through the same path as every other schema defect instead of
 * silently vanishing.
 */
export function compileTelemetrySignatures(raw: unknown): {
  signatures: ScenarioTelemetrySignature[];
  errors: string[];
} {
  if (raw === undefined || raw === null) return { signatures: [], errors: [] };
  if (!Array.isArray(raw)) {
    return { signatures: [], errors: ['/telemetry_signatures: must be an array when present'] };
  }
  const errors: string[] = [];
  const signatures: ScenarioTelemetrySignature[] = [];
  raw.forEach((entry, index) => {
    const path = `/telemetry_signatures/${index}`;
    if (!isPlainRecord(entry)) {
      errors.push(`${path}: must be an object`);
      return;
    }
    const parameter = entry['parameter'];
    if (typeof parameter !== 'string' || parameter.trim() === '') {
      errors.push(`${path}/parameter: must be a non-empty string`);
      return;
    }
    const envelope = entry['nominal_envelope'];
    if (
      envelope !== undefined &&
      (!Array.isArray(envelope) || !envelope.every((n) => typeof n === 'number' && Number.isFinite(n)))
    ) {
      errors.push(`${path}/nominal_envelope: must be an array of finite numbers`);
      return;
    }
    for (const key of TELEMETRY_SIGNATURE_NUMERIC_KEYS) {
      const value = entry[key];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`${path}/${key}: must be a finite number`);
        return;
      }
    }
    const signature: ScenarioTelemetrySignature = { parameter };
    for (const [key, value] of Object.entries(entry)) {
      if (key !== 'parameter') signature[key] = value;
    }
    signatures.push(signature);
  });
  return { signatures, errors };
}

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
    recordDiagnostic({ source: sourceName, errors });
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

  // K2-04: a pack may only declare inject.parameters keys that its fault actually
  // consumes (SUPPORTED_FAULT_PARAMETERS in ./faultRouting). normalizeInjectParams
  // silently dropped every other key, so a pack that spelled a parameter for the
  // wrong arm compiled clean and then did nothing. Naming the offending keys here
  // keeps the failure at load time, in loaderDiagnostics, where the "invalid is
  // EXCLUDED, never silently dropped" contract above applies.
  const rawInjectParams = inject['parameters'];
  const declaredParams =
    rawInjectParams && typeof rawInjectParams === 'object' && !Array.isArray(rawInjectParams)
      ? (rawInjectParams as Record<string, unknown>)
      : {};
  const undeclaredParamKeys = unknownFaultParameterKeys(compiledInject.faultType, declaredParams);
  if (undeclaredParamKeys.length) {
    const named = undeclaredParamKeys.map((key) => `"${key}"`).join(', ');
    const verb =
      undeclaredParamKeys.length === 1
        ? 'is not a supported parameter of'
        : 'are not supported parameters of';
    return fail([`/inject/parameters: ${named} ${verb} ${compiledInject.faultType}`]);
  }

  // D-28: flight-data templates (src/scenarios/**) list their checkout steps
  // under fdir_checklist with consequence_if_delayed, and acceptance_criteria
  // instead of success_criteria. Normalize to the canonical step/criteria
  // record so both shapes compile to the same FDIRScenario (the shared
  // validator has already established which shape this document is).
  const flightDataTemplate = !Array.isArray(doc['steps']);
  const stepSource = (flightDataTemplate ? doc['fdir_checklist'] : doc['steps']) as Record<
    string,
    unknown
  >[];
  const steps = stepSource.map((s) => {
    return {
      id: String(s['id']),
      phase: String(s['phase']) as 'detect' | 'isolate' | 'recover' | 'verify',
      label: String(s['label']),
      description: String(s['description']),
      ...(s['command_snippet'] !== undefined ? { commandSnippet: String(s['command_snippet']) } : {}),
      actionRequired: String(s['action_required'] ?? ''),
      consequencesIfSkipped: String(s['consequences_if_skipped'] ?? s['consequence_if_delayed'] ?? ''),
      completed: false,
      timeLimitSeconds: Number(s['time_limit_s']),
    };
  });

  // K2-02: the old `Number(doc['trigger_time_s'] ?? inject['onset_time_s'] ?? 0)`
  // was not a guard. `??` only fires on null/undefined, so a declaration that
  // Number() cannot parse produced NaN, and NaN is not nullish, so it flowed
  // straight into the compiled scenario and on into the campaign clock. The
  // shared validator (src/shared/scenarioSchema.ts:197) only checks
  // trigger_time_s on the CANONICAL path — it skips the check entirely for
  // flight-data templates (no `steps` array), which read their timing from
  // inject.onset_time_s. That skip is exactly where the NaN got in, so the
  // guard belongs here, next to the read. Reject rather than default, matching
  // the "invalid → EXCLUDED from the library" contract this module states above.
  const injectBlock = (inject ?? {}) as Record<string, unknown>;
  const declaredTrigger = doc['trigger_time_s'] ?? injectBlock['onset_time_s'];
  // An ABSENT trigger is a default, not a defect: 0 means "inject at mission
  // start" and compileInjectBlock already treats onset 0 as legitimate.
  // A PRESENT-but-unparseable one is a defect and is rejected below.
  const triggerTimeSeconds =
    declaredTrigger === undefined || declaredTrigger === null ? 0 : Number(declaredTrigger);
  if (!Number.isFinite(triggerTimeSeconds) || triggerTimeSeconds < 0) {
    return fail([`/trigger_time_s: must be a finite non-negative number (got ${String(declaredTrigger)})`]);
  }

  // K2-03: the schema-declared telemetry_signatures now ship on the compiled scenario. Before
  // this, every pack committed to a telemetry threshold in its YAML and nothing downstream
  // could read it, because the field was never compiled and the scenario had nowhere to put
  // it. Malformed entries EXCLUDE the pack, matching the contract above.
  const telemetrySignatures = compileTelemetrySignatures(doc['telemetry_signatures']);
  if (telemetrySignatures.errors.length) return fail(telemetrySignatures.errors);

  const scenario: FDIRScenario & {
    faultType?: SupportedFaultType;
    telemetrySignatures: ScenarioTelemetrySignature[];
  } = {
    id: String(doc['scenario_id']),
    code: String(doc['code']),
    title: String(doc['title']),
    subsystem: String(doc['subsystem']).toLowerCase() as FDIRScenario['subsystem'],
    difficulty: String(doc['difficulty']) as FDIRScenario['difficulty'],
    summary: String(doc['summary'] ?? ''),
    historicalAnalog: String(doc['historical_analog']),
    // Flight-data templates carry their timing in inject.onset_time_s;
    // canonical packs in trigger_time_s (guaranteed present by the validator).
    triggerTimeSeconds,
    recommendedTelemetryLookups: Array.isArray(doc['recommended_telemetry_lookups'])
      ? (doc['recommended_telemetry_lookups'] as unknown[]).map(String)
      : [],
    steps,
    successCriteria: ((flightDataTemplate ? doc['acceptance_criteria'] : doc['success_criteria']) as unknown[]).map(String),
    // W39: library scenarios now carry their authored fault explicitly — same decision
    // path as authored scenarios (resolveScenarioFault honors faultType first).
    faultType: compiledInject.faultType,
    injectParams: { ...compiledInject.numericParams, intensity: compiledInject.intensity },
    telemetrySignatures: telemetrySignatures.signatures,
  };
  return scenario;
}
