/**
 * ENH-10 / D-26: single source of truth for the scenario DSL schema — the vocabulary
 * AND the validation RULES.
 *
 * Previously the required-field lists, subsystem/phase/difficulty enums, and
 * the SCN-id pattern were hand-copied in TWO validators:
 *   - web:    src/web/src/scenarios/loader.ts (validateScenarioAgainstSchema)
 *   - server: src/server/src/server.ts (validateScenarioPack — the ENH-04 mirror)
 *
 * ENH-10 shared only the constant LISTS, so the ~65 lines of rule LOGIC stayed
 * duplicated (D-26): deleting a rule on one side compiled fine and silently
 * widened what that side accepts. The rules now live HERE once, as
 * `validateScenarioDocument(raw)`; the web loader (src/web/src/scenarios/loader.ts)
 * calls it, and the server must call it too (see the lead handoff below).
 *
 * D-26: the server and web loaders now both parse their input and delegate to
 * `validateScenarioDocument`; no inline server rule mirror remains.
 *
 * D-27: the rule set mirrors scenario.schema.json (src/web/src/scenarios/) —
 * including the `inject.intensity` [0.1, 2] bound and the required
 * `steps[].phase`, both of which the hand-rolled validators used to omit.
 *
 * D-28: this validator also ACCEPTS the legacy flight-data template shape
 * shipped under src/scenarios/** (steps in `fdir_checklist` with
 * `consequence_if_delayed`, pass criteria in `acceptance_criteria`, lowercase
 * slug scenario_ids). Those YAMLs are the authoritative source of that shape —
 * historical reference templates per src/scenarios/README.md — so the variant
 * is recognized here instead of rewriting the files, and the loader compiles
 * both shapes to the same FDIRScenario (see loader.ts normalize).
 */

import { ACCEPTED_SCENARIO_COMMANDS } from './commandVocabulary.js';
// K6R-12: the fault vocabulary is single-sourced in ./faultNames.ts, which imports
// nothing — so pulling it in here cannot form a cycle, and the list can no longer
// drift from physicsEngine's effects or from the web loader's check.
import { normalizeFaultType, SUPPORTED_FAULT_TYPES } from './faultNames.js';

export const SCHEMA_REQUIRED = [
  'scenario_id',
  'code',
  'title',
  'subsystem',
  'difficulty',
  'summary',
  'historical_analog',
  'trigger_time_s',
  'inject',
  'steps',
  'success_criteria',
] as const;

export const SCHEMA_SUBSYSTEMS = ['adcs', 'eps', 'propulsion', 'thermal', 'comms'] as const;

export const SCHEMA_PHASES = ['detect', 'isolate', 'recover', 'verify'] as const;

export const SCHEMA_DIFFICULTIES = ['Standard', 'Elevated', 'Critical'] as const;

export const STEP_REQUIRED = [
  'id',
  'phase',
  'label',
  'description',
  'action_required',
  'consequences_if_skipped',
  'time_limit_s',
] as const;

/** Canonical scenario_id pattern: SCN-<SUBSYSTEM>-<NN> (e.g. SCN-ADCS-01). */
export const SCENARIO_ID_PATTERN = /^SCN-[A-Z0-9]+-[0-9]{2,}$/;

export const SCENARIO_ID_PATTERN_HINT = '/scenario_id: must match SCN-<SUBSYSTEM>-<NN> (e.g. SCN-ADCS-01)';

/**
 * D-28: legacy flight-data template variant — the shipped files under
 * src/scenarios/ (adcs/, eps/, propulsion/). They are reference-template
 * provenance for the runtime library (README under src/scenarios/), and their
 * shape is the authoritative source of truth for that variant:
 *   - steps live in `fdir_checklist`, each with `consequence_if_delayed`
 *     (no `action_required`/`consequences_if_skipped`),
 *   - pass criteria live in `acceptance_criteria`,
 *   - the id is a lowercase slug ending in the 3-digit sequence of its `code`
 *     (e.g. adcs-rw2-bearing-degradation-001 ↔ ADCS-RW-001),
 *   - no `summary`/`trigger_time_s` (timing is `inject.onset_time_s`).
 * A document is treated as this variant only when it has `fdir_checklist` and
 * NO `steps` array; the canonical pack contract is unchanged otherwise.
 */
export const FLIGHT_DATA_TEMPLATE_REQUIRED = [
  'scenario_id',
  'code',
  'title',
  'subsystem',
  'difficulty',
  'historical_analog',
  'inject',
  'fdir_checklist',
  'acceptance_criteria',
] as const;

export const FLIGHT_DATA_TEMPLATE_STEP_REQUIRED = [
  'id',
  'phase',
  'label',
  'description',
  'consequence_if_delayed',
  'time_limit_s',
] as const;

export const FLIGHT_DATA_TEMPLATE_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*-\d{3}$/;

export const FLIGHT_DATA_TEMPLATE_ID_HINT =
  '/scenario_id: flight-data template ids must be a lowercase slug ending in -NNN ' +
  '(e.g. adcs-rw2-bearing-degradation-001, matching the 3-digit suffix of `code`)';

/**
 * D-27: scenario.schema.json bounds `inject.intensity` to [0.1, 2]. The runtime
 * sanitizer (web/src/scenarios/faultRouting.ts MIN/MAX_INJECT_INTENSITY) clamps
 * silently, so without this bound an authored `intensity: 99` validated cleanly on
 * the client and only ever showed up as a different number in the twin.
 */
export const SCHEMA_INTENSITY_MIN = 0.1;
export const SCHEMA_INTENSITY_MAX = 2;

const SCENARIO_COMMAND_NAMES = new Set<string>(ACCEPTED_SCENARIO_COMMANDS);
/**
 * S7 (W56): the reference grammar is EXPORTED so the uplink-surface audit in
 * `commandVocabularyValidation.ts` parses a `command_snippet` with the SAME
 * expression this validator does. It was previously a module-private literal that
 * a second module re-typed, so the two parsers could drift — one accepting a
 * form the other rejects, which is how a half-validated command reference slips
 * through. Single-sourced here instead.
 */
export const SCENARIO_COMMAND_REFERENCE_PATTERN = /^([A-Z][A-Z0-9_]*)(?:\([^)]*\))?$/;

/** Bare command name from a `command_snippet`, or null when it does not parse. */
export function parseScenarioCommandReference(snippet: string): string | null {
  return snippet.trim().match(SCENARIO_COMMAND_REFERENCE_PATTERN)?.[1] ?? null;
}

function commandReferenceErrors(value: unknown, path: string): string[] {
  if (value === undefined) return [];
  if (!isNonEmptyString(value)) return [`${path}: must be a non-empty command reference`];
  const match = value.trim().match(SCENARIO_COMMAND_REFERENCE_PATTERN);
  const commandName = match?.[1] ?? '';
  if (!commandName || !SCENARIO_COMMAND_NAMES.has(commandName)) {
    return [`${path}: unknown command "${value}"`];
  }
  return [];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

/** One intensity declaration: must be a finite number inside the schema bound. */
function intensityErrors(value: unknown, path: string): string[] {
  if (value === undefined) return [];
  const n = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(n) || n < SCHEMA_INTENSITY_MIN || n > SCHEMA_INTENSITY_MAX) {
    return [
      `${path}: must be a number between ${SCHEMA_INTENSITY_MIN} and ${SCHEMA_INTENSITY_MAX}` +
        ` (got ${JSON.stringify(value)} — out-of-range values are silently clamped at runtime)`,
    ];
  }
  return [];
}

/** D-28: a document is a flight-data template only when `fdir_checklist` replaces `steps`. */
function isFlightDataTemplate(doc: Record<string, unknown>): boolean {
  return !Array.isArray(doc['steps']) && Array.isArray(doc['fdir_checklist']);
}

/**
 * D-26/D-27/D-28: THE scenario-document validator — path-qualified
 * human-readable error strings, empty array = valid. Input is an
 * ALREADY-PARSED document (YAML/JSON parse stays at the call site:
 * loader.compileScenario / server.validateScenarioPack).
 *
 * Implements the required/type/enum/range subset of scenario.schema.json with
 * no ajv dependency, exactly as both mirrors did before they were merged, and
 * additionally accepts the legacy flight-data template shape (D-28).
 */
export function validateScenarioDocument(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return ['/: scenario document must be a mapping'];
  }

  const flightData = isFlightDataTemplate(raw);
  const requiredKeys = flightData ? FLIGHT_DATA_TEMPLATE_REQUIRED : SCHEMA_REQUIRED;
  for (const key of requiredKeys) {
    if (raw[key] === undefined) errors.push(`/${key}: required field missing`);
  }
  if (errors.length) return errors;

  const idString = String(raw['scenario_id']);
  const idOk =
    SCENARIO_ID_PATTERN.test(idString) ||
    (flightData && FLIGHT_DATA_TEMPLATE_ID_PATTERN.test(idString));
  if (!idOk) {
    errors.push(flightData ? FLIGHT_DATA_TEMPLATE_ID_HINT : SCENARIO_ID_PATTERN_HINT);
  }
  if (!SCHEMA_DIFFICULTIES.includes(String(raw['difficulty']) as never)) {
    errors.push(`/difficulty: "${String(raw['difficulty'])}" not in ${SCHEMA_DIFFICULTIES.join('|')}`);
  }
  if (!SCHEMA_SUBSYSTEMS.includes(String(raw['subsystem']).toLowerCase() as never)) {
    errors.push(`/subsystem: "${String(raw['subsystem'])}" not in ${SCHEMA_SUBSYSTEMS.join('|')}`);
  }
  // Flight-data templates carry their timing in inject.onset_time_s and have no
  // trigger_time_s key; the canonical pack contract still requires it.
  if (!flightData) {
    const trigger = Number(raw['trigger_time_s']);
    if (!Number.isFinite(trigger) || trigger < 0) {
      errors.push('/trigger_time_s: must be a non-negative number');
    }
  }
  const inject = raw['inject'];
  if (!isPlainObject(inject)) {
    errors.push('/inject: must be a mapping');
  } else {
    if (!isNonEmptyString(inject['fault_type'])) {
      errors.push('/inject/fault_type: required non-empty string');
    } else if (normalizeFaultType(inject['fault_type']) === null) {
      // K6R-12: `fault_type` was only checked as a non-empty string, so any
      // invented name (`warp_core_breach`) validated clean on BOTH sides while the
      // twin had no physics for it and faultRouting quietly substituted
      // DEFAULT_FALLBACK_FAULT — a scenario that runs but does not inject its own
      // fault. Mirrors the command-reference check below and the loader's own
      // message so the two cannot disagree.
      errors.push(
        `/inject/fault_type: "${String(inject['fault_type'])}" is not a supported fault ` +
          `(supported: ${SUPPORTED_FAULT_TYPES.join(', ')} and the alias names in shared/faultNames.ts)`,
      );
    }
    errors.push(...intensityErrors(inject['intensity'], '/inject/intensity'));
    // compileInjectBlock falls back to `parameters.intensity`, so the bound has to
    // cover that path too — otherwise the hole just moves one level down.
    if (isPlainObject(inject['parameters'])) {
      errors.push(...intensityErrors(inject['parameters']['intensity'], '/inject/parameters/intensity'));
    }
  }
  const stepsKey = flightData ? 'fdir_checklist' : 'steps';
  const steps = raw[stepsKey];
  if (!Array.isArray(steps) || steps.length === 0) {
    errors.push(`/${stepsKey}: must be a non-empty array`);
  } else {
    const stepRequired = flightData ? FLIGHT_DATA_TEMPLATE_STEP_REQUIRED : STEP_REQUIRED;
    const seen = new Set<string>();
    steps.forEach((step, i) => {
      const path = `/${stepsKey}/${i}`;
      if (!isPlainObject(step)) {
        errors.push(`${path}: must be a mapping`);
        return;
      }
      for (const key of stepRequired) {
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
      errors.push(...commandReferenceErrors(step['command_snippet'], `${path}/command_snippet`));
      const limit = Number(step['time_limit_s']);
      if (!Number.isFinite(limit) || limit <= 0) {
        errors.push(`${path}/time_limit_s: must be a positive number`);
      }
    });
  }
  const criteriaKey = flightData ? 'acceptance_criteria' : 'success_criteria';
  if (!Array.isArray(raw[criteriaKey]) || (raw[criteriaKey] as unknown[]).length === 0) {
    errors.push(`/${criteriaKey}: must be a non-empty array`);
  }
  return errors;
}
