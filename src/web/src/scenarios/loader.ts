import { parse } from 'yaml';
import type { FDIRScenario } from '../types/satellite';
import { compileInjectBlock, normalizeFaultType, type SupportedFaultType } from './faultRouting';
// A11 MINOR-4: the supported-fault error string is derived from the shared fault-name
// table (read-only import) instead of a hand-maintained literal that could drift.
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
// ENH-10 / D-26: the schema VOCABULARY and the validation RULES both live in
// src/shared/scenarioSchema.ts, and this loader is wired to the shared rules so
// a rule can no longer be dropped on the web side only. The server's pack
// validator (validateScenarioPack) still carries an inline mirror and is
// lead-owned — the adoption swap is documented in src/shared/scenarioSchema.ts.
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

  const scenario: FDIRScenario & { faultType?: SupportedFaultType } = {
    id: String(doc['scenario_id']),
    code: String(doc['code']),
    title: String(doc['title']),
    subsystem: String(doc['subsystem']).toLowerCase() as FDIRScenario['subsystem'],
    difficulty: String(doc['difficulty']) as FDIRScenario['difficulty'],
    summary: String(doc['summary'] ?? ''),
    historicalAnalog: String(doc['historical_analog']),
    // Flight-data templates carry their timing in inject.onset_time_s;
    // canonical packs in trigger_time_s (guaranteed present by the validator).
    triggerTimeSeconds: Number(doc['trigger_time_s'] ?? inject['onset_time_s'] ?? 0),
    recommendedTelemetryLookups: Array.isArray(doc['recommended_telemetry_lookups'])
      ? (doc['recommended_telemetry_lookups'] as unknown[]).map(String)
      : [],
    steps,
    successCriteria: ((flightDataTemplate ? doc['acceptance_criteria'] : doc['success_criteria']) as unknown[]).map(String),
    // W39: library scenarios now carry their authored fault explicitly — same decision
    // path as authored scenarios (resolveScenarioFault honors faultType first).
    faultType: compiledInject.faultType,
    injectParams: { ...compiledInject.numericParams, intensity: compiledInject.intensity },
  };
  return scenario;
}
