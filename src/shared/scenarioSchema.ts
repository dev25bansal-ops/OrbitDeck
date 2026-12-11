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

/**
 * Diagnostics must never throw on the value they describe. YAML anchors/aliases
 * can produce circular graphs (JSON.stringify throws) and null-prototype or
 * hostile-toString objects throw on String() coercion — either crash turned a
 * 422 validation answer into a 500 (server) or an escaped diagnostics path
 * (web). So: interpolate a string verbatim, use a typeof tag for everything
 * else, and JSON-stringify only behind try/catch with a fixed placeholder.
 */
function describeUnvalidated(v: unknown): string {
  return typeof v === 'string' ? v : `[${typeof v}]`;
}

function safeJsonStringify(v: unknown): string {
  try {
    return JSON.stringify(v) ?? '[unserializable]';
  } catch {
    return '[unserializable]';
  }
}

/** One intensity declaration: must be a finite number inside the schema bound. */
function intensityErrors(value: unknown, path: string): string[] {
  if (value === undefined) return [];
  const n = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(n) || n < SCHEMA_INTENSITY_MIN || n > SCHEMA_INTENSITY_MAX) {
    return [
      `${path}: must be a number between ${SCHEMA_INTENSITY_MIN} and ${SCHEMA_INTENSITY_MAX}` +
        ` (got ${safeJsonStringify(value)} — out-of-range values are silently clamped at runtime)`,
    ];
  }
  return [];
}

export const EXERCISE_APPROVAL_STATUSES = ['draft', 'approved', 'suspended'] as const;

/**
 * Optional top-level `exercise:` block (the exercise-control overlay). Checked ONLY
 * when the key is present — an absent block is today's behaviour byte-for-byte, and
 * `exercise` is deliberately NOT in SCHEMA_REQUIRED. Field vocabulary:
 *   exercise_id (must === scenario_id), approved_by, approval_status
 *   (draft|approved|suspended — ADVISORY metadata only in v1: it is NOT a run
 *   gate; a draft or suspended exercise still compiles and runs exactly like an
 *   undeclared one), authority {exercise_director, command_chain[],
 *   abort_authority, abort_conditions[]}, preconditions[] {id, description},
 *   objectives[] {id, statement, test_case_refs[] ⊆ step ids}, anomalies[]
 *   {inject_ref resolving via normalizeFaultType to the single inject.fault_type,
 *   inject_authority}, success_criteria[] {criterion_ref ∈ the document's
 *   success_criteria strings, witnessed_proof {steps[] ⊆ step ids (same
 *   membership rule as test_case_refs — NOT freeform labels), telemetry[{parameter, op,
 *   value}]}, rerun_rule}, baseline_pin {derived: 'scenarioSourceHash'} (ADVISORY:
 *   the runtime scenarioSourceHash always wins — the pin never overrides it),
 *   simulation_limitations[] strings, rubric[] {element, marker_evidence {steps[] ⊆ step ids,
 *   telemetry[]}, scale === 5, acceptable_min >= unacceptable_below,
 *   explanation_required, retest_rule}.
 * Unknown keys inside the block are PERMITTED — the document schema is
 * additionalProperties:true today and this block follows that permissive stance
 * rather than introducing strictness the schema lacks.
 */
export function exerciseErrors(raw: Record<string, unknown>): string[] {
  const ex = raw['exercise'];
  if (ex === undefined) return [];
  if (!isPlainObject(ex)) return ['/exercise: must be a mapping'];

  const errors: string[] = [];

  const exerciseId = ex['exercise_id'];
  // Strict on BOTH sides: comparing against String(scenario_id) let an array
  // scenario_id (e.g. ['SCN-ADCS-99'] from a YAML flow sequence) stringify-equal
  // a string exercise_id and stamp a coerced id downstream. When scenario_id is
  // not a string the document-level check reports it; here it simply cannot match.
  const scenarioId = raw['scenario_id'];
  if (!isNonEmptyString(exerciseId)) {
    errors.push('/exercise/exercise_id: must be a non-empty string equal to scenario_id');
  } else if (typeof scenarioId !== 'string' || exerciseId !== scenarioId) {
    errors.push(
      `/exercise/exercise_id: must equal scenario_id "${describeUnvalidated(scenarioId)}" (got "${exerciseId}")`,
    );
  }
  if (!EXERCISE_APPROVAL_STATUSES.includes(ex['approval_status'] as never)) {
    errors.push(
      `/exercise/approval_status: "${describeUnvalidated(ex['approval_status'])}" not in ${EXERCISE_APPROVAL_STATUSES.join('|')}`,
    );
  }
  if (ex['approved_by'] !== undefined && !isNonEmptyString(ex['approved_by'])) {
    errors.push('/exercise/approved_by: must be a non-empty string when present');
  }

  const authority = ex['authority'];
  if (authority !== undefined) {
    if (!isPlainObject(authority)) {
      errors.push('/exercise/authority: must be a mapping');
    } else {
      for (const key of ['exercise_director', 'abort_authority'] as const) {
        if (authority[key] !== undefined && !isNonEmptyString(authority[key])) {
          errors.push(`/exercise/authority/${key}: must be a non-empty string`);
        }
      }
      for (const key of ['command_chain', 'abort_conditions'] as const) {
        const list = authority[key];
        if (list === undefined) continue;
        if (!Array.isArray(list)) {
          errors.push(`/exercise/authority/${key}: must be an array of strings`);
        } else {
          list.forEach((entry, i) => {
            if (!isNonEmptyString(entry)) {
              errors.push(`/exercise/authority/${key}/${i}: must be a non-empty string`);
            }
          });
        }
      }
    }
  }

  const flightData = isFlightDataTemplate(raw);
  const stepsKey = flightData ? 'fdir_checklist' : 'steps';
  const stepIds = new Set<string>();
  if (Array.isArray(raw[stepsKey])) {
    for (const step of raw[stepsKey] as unknown[]) {
      if (isPlainObject(step) && typeof step['id'] === 'string') stepIds.add(step['id']);
    }
  }
  const criteriaKey = flightData ? 'acceptance_criteria' : 'success_criteria';
  const criterionStrings = new Set<string>();
  if (Array.isArray(raw[criteriaKey])) {
    // String-only, mirroring stepIds above: String(c) let a non-string entry
    // ([123], [null], [['a','b']]) resolve a criterion_ref that stringifies to
    // it ("123", "null", "a,b") — the web loader then excludes the pack.
    // Blank strings are excluded too (isNonEmptyString, not typeof): an
    // ''/'   ' entry must not resolve a criterion_ref — validateScenarioDocument
    // now reports such entries per-index below, and a ref to one stays unresolved.
    for (const c of raw[criteriaKey] as unknown[]) {
      if (isNonEmptyString(c)) criterionStrings.add(c);
    }
  }

  const listField = (key: string): unknown[] | null => {
    const v = ex[key];
    if (v === undefined) return null;
    if (!Array.isArray(v)) {
      errors.push(`/exercise/${key}: must be an array when present`);
      return null;
    }
    return v;
  };

  listField('preconditions')?.forEach((entry, i) => {
    const path = `/exercise/preconditions/${i}`;
    if (!isPlainObject(entry)) {
      errors.push(`${path}: must be a mapping`);
      return;
    }
    if (!isNonEmptyString(entry['id'])) errors.push(`${path}/id: required non-empty string`);
    if (entry['description'] !== undefined && !isNonEmptyString(entry['description'])) {
      errors.push(`${path}/description: must be a non-empty string`);
    }
  });

  listField('objectives')?.forEach((entry, i) => {
    const path = `/exercise/objectives/${i}`;
    if (!isPlainObject(entry)) {
      errors.push(`${path}: must be a mapping`);
      return;
    }
    if (!isNonEmptyString(entry['id'])) errors.push(`${path}/id: required non-empty string`);
    if (!isNonEmptyString(entry['statement'])) {
      errors.push(`${path}/statement: required non-empty string`);
    }
    const refs = entry['test_case_refs'];
    if (refs === undefined) return;
    if (!Array.isArray(refs)) {
      errors.push(`${path}/test_case_refs: must be an array of step ids`);
      return;
    }
    refs.forEach((ref, j) => {
      if (typeof ref !== 'string' || !stepIds.has(ref)) {
        errors.push(`${path}/test_case_refs/${j}: "${describeUnvalidated(ref)}" is not a step id in /${stepsKey}`);
      }
    });
  });

  const injectFault = isPlainObject(raw['inject'])
    ? normalizeFaultType(raw['inject']['fault_type'])
    : null;
  listField('anomalies')?.forEach((entry, i) => {
    const path = `/exercise/anomalies/${i}`;
    if (!isPlainObject(entry)) {
      errors.push(`${path}: must be a mapping`);
      return;
    }
    const ref = entry['inject_ref'];
    if (!isNonEmptyString(ref)) {
      errors.push(`${path}/inject_ref: required non-empty string`);
      return;
    }
    const resolved = normalizeFaultType(ref);
    if (resolved === null) {
      errors.push(`${path}/inject_ref: "${ref}" does not resolve to a supported fault`);
    } else if (injectFault !== null && resolved !== injectFault) {
      errors.push(
        `${path}/inject_ref: "${ref}" resolves to ${resolved}, but the scenario injects ${injectFault} — an exercise anomaly must name the single inject.fault_type`,
      );
    }
    if (entry['inject_authority'] !== undefined && !isNonEmptyString(entry['inject_authority'])) {
      errors.push(`${path}/inject_authority: must be a non-empty string`);
    }
  });

  const witnessedProofErrors = (proof: unknown, path: string): void => {
    if (proof === undefined) return;
    if (!isPlainObject(proof)) {
      errors.push(`${path}: must be a mapping`);
      return;
    }
    const proofSteps = proof['steps'];
    if (proofSteps !== undefined) {
      if (!Array.isArray(proofSteps)) {
        errors.push(`${path}/steps: must be an array when present`);
      } else {
        proofSteps.forEach((stepRef, j) => {
          if (typeof stepRef !== 'string' || !stepIds.has(stepRef)) {
            errors.push(`${path}/steps/${j}: "${describeUnvalidated(stepRef)}" is not a step id in /${stepsKey}`);
          }
        });
      }
    }
    const telemetry = proof['telemetry'];
    if (telemetry === undefined) return;
    if (!Array.isArray(telemetry)) {
      errors.push(`${path}/telemetry: must be an array when present`);
      return;
    }
    telemetry.forEach((t, j) => {
      if (!isPlainObject(t)) {
        errors.push(`${path}/telemetry/${j}: must be a mapping`);
        return;
      }
      if (!isNonEmptyString(t['parameter'])) {
        errors.push(`${path}/telemetry/${j}/parameter: required non-empty string`);
      }
      if (t['op'] !== undefined && !isNonEmptyString(t['op'])) {
        errors.push(`${path}/telemetry/${j}/op: must be a non-empty string when present`);
      }
    });
  };

  listField('success_criteria')?.forEach((entry, i) => {
    const path = `/exercise/success_criteria/${i}`;
    if (!isPlainObject(entry)) {
      errors.push(`${path}: must be a mapping`);
      return;
    }
    const ref = entry['criterion_ref'];
    if (typeof ref !== 'string' || !criterionStrings.has(ref)) {
      errors.push(
        `${path}/criterion_ref: "${describeUnvalidated(ref)}" is not one of the document's /${criteriaKey} strings`,
      );
    }
    witnessedProofErrors(entry['witnessed_proof'], `${path}/witnessed_proof`);
    if (entry['rerun_rule'] !== undefined && !isNonEmptyString(entry['rerun_rule'])) {
      errors.push(`${path}/rerun_rule: must be a non-empty string`);
    }
  });

  const baselinePin = ex['baseline_pin'];
  if (baselinePin !== undefined) {
    if (!isPlainObject(baselinePin)) {
      errors.push('/exercise/baseline_pin: must be a mapping');
    } else if (
      baselinePin['derived'] !== undefined &&
      baselinePin['derived'] !== 'scenarioSourceHash'
    ) {
      errors.push(
        '/exercise/baseline_pin/derived: must be "scenarioSourceHash" when present (the pin is advisory — the runtime hash always wins)',
      );
    }
  }

  listField('simulation_limitations')?.forEach((entry, i) => {
    if (!isNonEmptyString(entry)) {
      errors.push(`/exercise/simulation_limitations/${i}: must be a non-empty string`);
    }
  });

  listField('rubric')?.forEach((entry, i) => {
    const path = `/exercise/rubric/${i}`;
    if (!isPlainObject(entry)) {
      errors.push(`${path}: must be a mapping`);
      return;
    }
    if (entry['element'] !== undefined && !isNonEmptyString(entry['element'])) {
      errors.push(`${path}/element: must be a non-empty string`);
    }
    witnessedProofErrors(entry['marker_evidence'], `${path}/marker_evidence`);
    if (entry['scale'] !== 5) {
      errors.push(`${path}/scale: must be 5 (got ${safeJsonStringify(entry['scale'])})`);
    }
    const acceptable = entry['acceptable_min'];
    const unacceptable = entry['unacceptable_below'];
    const acceptableOk = typeof acceptable === 'number' && Number.isFinite(acceptable);
    const unacceptableOk = typeof unacceptable === 'number' && Number.isFinite(unacceptable);
    if (!acceptableOk) errors.push(`${path}/acceptable_min: must be a finite number`);
    if (!unacceptableOk) errors.push(`${path}/unacceptable_below: must be a finite number`);
    if (acceptableOk && unacceptableOk && (acceptable as number) < (unacceptable as number)) {
      errors.push(
        `${path}: acceptable_min (${acceptable}) must be >= unacceptable_below (${unacceptable})`,
      );
    }
    if (
      entry['explanation_required'] !== undefined &&
      typeof entry['explanation_required'] !== 'boolean'
    ) {
      errors.push(`${path}/explanation_required: must be a boolean`);
    }
    if (entry['retest_rule'] !== undefined && !isNonEmptyString(entry['retest_rule'])) {
      errors.push(`${path}/retest_rule: must be a non-empty string`);
    }
  });

  return errors;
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

  // Type-strict before pattern/enum: String() coercion let ['SCN-ADCS-99']
  // pattern-match the canonical id and ['Elevated']/['adcs'] match the enums,
  // validating clean while the loader stamps String(scenario_id) downstream.
  const scenarioId = raw['scenario_id'];
  if (typeof scenarioId !== 'string') {
    errors.push('/scenario_id: must be a string');
  } else if (
    !SCENARIO_ID_PATTERN.test(scenarioId) &&
    !(flightData && FLIGHT_DATA_TEMPLATE_ID_PATTERN.test(scenarioId))
  ) {
    errors.push(flightData ? FLIGHT_DATA_TEMPLATE_ID_HINT : SCENARIO_ID_PATTERN_HINT);
  }
  if (
    typeof raw['difficulty'] !== 'string' ||
    !SCHEMA_DIFFICULTIES.includes(raw['difficulty'] as never)
  ) {
    errors.push(`/difficulty: "${describeUnvalidated(raw['difficulty'])}" not in ${SCHEMA_DIFFICULTIES.join('|')}`);
  }
  if (
    typeof raw['subsystem'] !== 'string' ||
    !SCHEMA_SUBSYSTEMS.includes(raw['subsystem'].toLowerCase() as never)
  ) {
    errors.push(`/subsystem: "${describeUnvalidated(raw['subsystem'])}" not in ${SCHEMA_SUBSYSTEMS.join('|')}`);
  }
  // Flight-data templates carry their timing in inject.onset_time_s and have no
  // trigger_time_s key; the canonical pack contract still requires it.
  if (!flightData) {
    // typeof-guard, NOT Number(): Number() throws on null-prototype/Symbol/
    // hostile-valueOf inputs and silently coerces "45"/true — both contradict
    // this validator's never-throw, path-qualified-diagnostics contract.
    // Mirrors loader.ts isFiniteNumber.
    const trigger = raw['trigger_time_s'];
    if (typeof trigger !== 'number' || !Number.isFinite(trigger) || trigger < 0) {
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
        `/inject/fault_type: "${describeUnvalidated(inject['fault_type'])}" is not a supported fault ` +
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
      } else if (seen.has(step['id'])) {
        errors.push(`${path}/id: duplicate step id "${step['id']}"`);
      } else {
        seen.add(step['id']);
      }
      if (step['phase'] !== undefined && (typeof step['phase'] !== 'string' || !SCHEMA_PHASES.includes(step['phase'] as never))) {
        errors.push(`${path}/phase: "${describeUnvalidated(step['phase'])}" not in ${SCHEMA_PHASES.join('|')}`);
      }
      errors.push(...commandReferenceErrors(step['command_snippet'], `${path}/command_snippet`));
      // typeof-guard, NOT Number(): see trigger_time_s above — Number() throws
      // on hostile inputs and silently coerces "45"/true.
      const limit = step['time_limit_s'];
      if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
        errors.push(`${path}/time_limit_s: must be a positive number`);
      }
    });
  }
  const criteriaKey = flightData ? 'acceptance_criteria' : 'success_criteria';
  if (!Array.isArray(raw[criteriaKey]) || (raw[criteriaKey] as unknown[]).length === 0) {
    errors.push(`/${criteriaKey}: must be a non-empty array`);
  } else {
    // Per-entry discipline (mirrors the loader shape gate): a non-empty array of
    // blanks/non-strings used to validate clean here — `['']`/`['   ']` passed
    // the array check and compiled to placeholder criteria downstream.
    (raw[criteriaKey] as unknown[]).forEach((entry, i) => {
      if (!isNonEmptyString(entry)) {
        errors.push(`/${criteriaKey}/${i}: must be a non-empty string, got ${describeUnvalidated(entry)}`);
      }
    });
  }
  // Optional exercise-control overlay: exerciseErrors returns [] when the key
  // is absent, so an undeclared exercise block is byte-identical to before.
  errors.push(...exerciseErrors(raw));
  return errors;
}
