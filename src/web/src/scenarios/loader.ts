import { parse } from 'yaml';
import type { ExerciseDefinition, FDIRScenario, ScenarioTelemetrySignature } from '../types/satellite';

import {
  compileInjectBlock,
  inertFaultParameterProblem,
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

export interface ScenarioDiagnosticWarning {
  readonly code: 'fault/inert-parameter';
  readonly message: string;
  readonly fault: SupportedFaultType;
  readonly keys: readonly string[];
}

export interface ScenarioDiagnostic {
  source: string;
  errors: string[];
  /** Additive warnings (e.g. `fault/inert-parameter`); absent on validation failures. */
  warnings?: readonly ScenarioDiagnosticWarning[];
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
  if (diagnostic.errors.length > 0) {
    console.warn(
      `[scenarioLoader] ${diagnostic.source} failed validation:\n` +
        diagnostic.errors.map((e) => `  - ${e}`).join('\n'),
    );
  }
  for (const warning of diagnostic.warnings ?? []) {
    console.warn(
      `[scenarioLoader] ${diagnostic.source} warning (${warning.code}): ${warning.message}`,
    );
  }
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

/** `typeof`-flavoured name for a rejected value, for a path-qualified message. */
function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
}

/**
 * W59: a REAL number, not merely `typeof === 'number'`. The shared validator guards its
 * own numeric reads with Number.isFinite, but this loader has to repeat the check for the
 * fields it reads: `typeof NaN === 'number'` and `typeof Infinity === 'number'` are both
 * true, so a bare typeof check would admit exactly the values that later divide into a NaN
 * score or an Infinity duration.
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// ── W59: the strict SHAPE gate ──────────────────────────────────────────────
// validateScenarioDocument (src/shared/scenarioSchema.ts) owns the SEMANTIC rules
// — required keys, enums, id pattern, step budget, intensity bound. It reads most
// fields with `String()`/`Number()` coercion, because that forgiving reading is the one the four
// bundled YAML packs and the flight-data templates under ../../src/scenarios were
// authored against. (Its two timing fields, trigger_time_s/time_limit_s, are
// typeof-guarded there since the Number() throw sweep: a mis-typed value on those
// is reported by the shared validator itself and never reaches this gate — the
// checks below for them are now belt-and-braces mirrors.) What it does NOT do is check that a field has the TYPE the schema
// declares, so all of the following validated CLEAN and were compiled anyway:
//
//   title: 42                             -> compiled title "42"
//   summary: null                         -> compiled summary "null"
//   steps[0].label: 7                     -> compiled label "7"
//   steps[0].time_limit_s: "45"           -> compiled timeLimitSeconds 45
//   trigger_time_s: "12"                  -> compiled triggerTimeSeconds 12
//   recommended_telemetry_lookups: "RW_CURRENT"  -> [] (the string is DROPPED)
//   success_criteria: [1, 2]              -> ["1", "2"]
//
//   inject.onset_time_s: true             -> compiled triggerTimeSeconds 1   (Number(true) === 1)
//   inject.onset_time_s: "45"             -> compiled triggerTimeSeconds 45  (Number("45") === 45)
//   inject.parameters.<key>: .nan          -> parameter DROPPED, pack compiles clean
//
// The last two lines were found LATER than the rest, by the W59-CAMP-1 block below, and
// they are the same defect one level down: a value the DSL forbids is read with Number(),
// which answers a number for it. `onset_time_s: true` is the sharpest of all — it is the one
// input that decides WHEN the fault fires, so a pack can arm the twin at T+1 s while
// claiming an onset of its own choosing, and nothing anywhere says the pack was malformed.
// `inject.parameters` had the same hole with the opposite failure: a non-finite leaf is
// silently DROPPED, so the pack trains the default ramp instead of the one it authored.
//
// The blank cases are the sharpest: `title: ""`, `summary: null` and
// `consequences_if_skipped: "   "` all passed a minLength-1 INTENT and compiled to an
// empty/placeholder string, so a pack could ship with a blank title in the scenario
// picker and a blank per-step consequence in the FDIR checklist — rendered as a missing
// row of content, with nothing anywhere saying the pack was malformed.
//
// This gate runs AFTER the shared validator (so that file stays the single source of
// rule LOGIC and the server keeps mirroring byte-for-byte the same rule set) and BEFORE
// any field is read, so a rejected pack is EXCLUDED through the same loaderDiagnostics
// path as every other defect rather than half-compiled.
//
// SCOPE, DELIBERATELY NARROW — it type-checks only fields this loader READS and
// scenario.schema.json declares as string / number / string[]:
//   - `code` is NOT checked. The schema says `"type": "string"` with no minLength, and
//     the loader only ever stringifies it for display.
//   - Unknown keys are NOT rejected. scenario.schema.json sets
//     `"additionalProperties": true`, and the flight-data templates depend on that
//     (spacecraft_compatibility, orbit_conditions, validation_benchmark,
//     steps[].expected_alarm). Enforcing the absence of extras would reject the shipped
//     ground truth.

/**
 * Schema-declared top-level string fields, with the minLength-1 intent the schema states.
 *
 * W59: `summary` is CANONICAL-ONLY. The D-28 flight-data template variant has no `summary`
 * key at all (its required set is FLIGHT_DATA_TEMPLATE_REQUIRED in
 * src/shared/scenarioSchema.ts, which omits it), so requiring it unconditionally rejected
 * the four shipped templates under ../../src/scenarios — the exact "a rule change must not
 * reject a bundled pack" case. The template's own `summary: ''` default in compileScenario
 * is the documented behaviour for that variant, so the key is checked only when the
 * document actually claims to have one.
 */
const CANONICAL_NON_EMPTY_STRING_KEYS: ReadonlyArray<readonly [key: string, path: string]> = [
  ['title', '/title'],
  ['summary', '/summary'],
  ['historical_analog', '/historical_analog'],
];

/** String fields the flight-data template variant also declares (FLIGHT_DATA_TEMPLATE_REQUIRED). */
const FLIGHT_DATA_NON_EMPTY_STRING_KEYS: ReadonlyArray<readonly [key: string, path: string]> = [
  ['title', '/title'],
  ['historical_analog', '/historical_analog'],
];

/** Step fields scenario.schema.json declares `{"type": "string", "minLength": 1}`. */
const CANONICAL_STEP_STRING_KEYS: readonly string[] = [
  'id',
  'label',
  'description',
  'action_required',
  'consequences_if_skipped',
];

/** The flight-data template step variant (D-28): no action_required, one consequence key. */
const FLIGHT_DATA_STEP_STRING_KEYS: readonly string[] = [
  'id',
  'label',
  'description',
  'consequence_if_delayed',
];

/**
 * W59: value-level type errors for the fields this loader reads. Returns [] for a
 * well-typed document. `flightData` selects the flight-data template step shape, using
 * the same discriminator validateScenarioDocument uses (`fdir_checklist` present,
 * `steps` absent).
 */
function scenarioShapeErrors(raw: Record<string, unknown>, flightData: boolean): string[] {
  const errors: string[] = [];

  for (const [key, path] of flightData
    ? FLIGHT_DATA_NON_EMPTY_STRING_KEYS
    : CANONICAL_NON_EMPTY_STRING_KEYS) {
    const value = raw[key];
    // typeof, NOT String(): `String(null)` is "null" and `String(42)` is "42", so a
    // coercion here is exactly the hole being closed. A blank-but-real string is a
    // separate defect and lands in the same branch via trim() === ''.
    if (typeof value !== 'string' || value.trim() === '') {
      errors.push(`${path}: must be a non-empty string, got ${typeName(value)}`);
    }
  }

  // W59: trigger_time_s is CANONICAL-ONLY for the same reason `summary` is — flight-data
  // templates carry their timing in inject.onset_time_s and declare no trigger_time_s key
  // (FLIGHT_DATA_TEMPLATE_REQUIRED omits it). When a template DOES declare one it is read
  // (compileScenario: `doc['trigger_time_s'] ?? inject.onset_time_s`), so it is checked;
  // when it is absent, the loader's own default of 0 applies and compileScenario's
  // K2-02 guard is what validates the onset it actually used.
  const trigger = raw['trigger_time_s'];
  if (trigger !== undefined) {
    // isFiniteNumber, NOT Number(value): `Number(true)` is 1 and `Number("45")` is 45, so
    // a boolean or a numeric string would sail through a coercion. Number.isFinite also
    // rejects NaN and +/-Infinity - which a bare `typeof === 'number'` check does NOT.
    if (!isFiniteNumber(trigger)) {
      errors.push(`/trigger_time_s: must be a finite number, got ${typeName(trigger)}`);
    } else if (trigger < 0) {
      errors.push(`/trigger_time_s: must be a non-negative number, got ${trigger}`);
    }
  } else if (!flightData) {
    errors.push('/trigger_time_s: must be a finite number, got undefined');
  }

  // inject.onset_time_s is the OTHER timing input: it is a canonical pack's own inject
  // onset AND, for a flight-data template, the value compileScenario actually promotes
  // into `triggerTimeSeconds` when no top-level trigger_time_s exists (loader.ts:434).
  // It was the one number the shape gate skipped.
  //
  // Observed compile-but-cannot-run cases, each of which reached the compiled scenario as a
  // plausible-looking number because the promotion is `Number(declared)`:
  //   onset_time_s: true   -> triggerTimeSeconds 1    (Number(true) === 1)
  //   onset_time_s: "45"   -> triggerTimeSeconds 45   (Number("45") === 45)
  //   onset_time_s: []     -> triggerTimeSeconds 0    (Number([]) === 0)
  //   onset_time_s: null   -> triggerTimeSeconds 0    (`??` fires, so the default applies)
  // The first is the dangerous direction: a fault fires one second into the run instead of at
  // the authored onset, which is exactly the timing the FDIR exercise measures, and nothing
  // anywhere said the pack was malformed. Unlike trigger_time_s, `null` and an ABSENT onset
  // are legitimate here — 0 means "inject at mission start" (A11 MINOR-5) — so only a
  // PRESENT, non-finite or negative value is a defect.
  const onset = isPlainRecord(raw['inject']) ? raw['inject']['onset_time_s'] : undefined;
  if (onset !== undefined && onset !== null) {
    if (!isFiniteNumber(onset)) {
      // `.nan` / `.inf` ARE numbers, so `typeName` would print "a number" for a value the
      // message is really about — print the value itself whenever the type is a number.
      errors.push(
        `/inject/onset_time_s: must be a finite number, got ${
          typeof onset === 'number' ? String(onset) : typeName(onset)
        }`,
      );
    } else if (onset < 0) {
      errors.push(`/inject/onset_time_s: must be a non-negative number, got ${onset}`);
    }
  }

  // inject.parameters carries the fault's configuration across the scenario/physics boundary.
  // K2-04 already rejects a key the resolved fault does not DECLARE, and the shared validator
  // bounds an `intensity` key there — but neither looks at the VALUE of any other key. Every
  // value is read with Number(value), so a non-finite or non-numeric leaf does not fail the
  // pack: normalizeInjectParams (faultRouting.ts) drops it and the pack compiles with the
  // parameter silently missing. A pack that configures `friction_rate_per_sec: .nan` trains
  // the exact ramp it says it configures — with the ramp absent.
  const injectParameters = isPlainRecord(raw['inject']) ? raw['inject']['parameters'] : undefined;
  if (injectParameters !== undefined) {
    if (!isPlainRecord(injectParameters)) {
      errors.push(`/inject/parameters: must be a mapping, got ${typeName(injectParameters)}`);
    } else {
      for (const [key, value] of Object.entries(injectParameters)) {
        // `intensity` is excluded deliberately: it is a first-class inject-block field, not a
        // fault-arm parameter (ALWAYS_ALLOWED_INJECT_PARAM_KEYS), and the SHARED validator
        // already bounds it on both the `intensity` and `parameters.intensity` paths. This
        // check is deliberately narrow so the two cannot disagree about the [0.1, 2] rule.
        if (key === 'intensity') continue;
        // Booleans are legal (the shipped STAR_TRACKER_LOCK_LOSS pack declares
        // `corrupted_pattern_matching: true`) and Number("0.25") === 0.25 is the documented
        // reading, so a numeric STRING is a working value, not a defect. A blank string is
        // not: Number("") is 0, which would silently configure a fault parameter with zero.
        if (typeof value === 'string') {
          if (value.trim() === '') {
            errors.push(
              `/inject/parameters/${key}: must be a finite number or a boolean, got an empty string`,
            );
          } else if (!Number.isFinite(Number(value))) {
            errors.push(
              `/inject/parameters/${key}: must be a finite number, got ${typeName(value)}`,
            );
          }
        } else if (typeof value === 'number') {
          // NaN and +/-Infinity are REAL YAML scalars (`.nan`, `.inf`), so a pack can declare
          // one; `typeof` alone admits them and normalizeInjectParams then drops them.
          if (!Number.isFinite(value)) {
            errors.push(`/inject/parameters/${key}: must be a finite number, got ${String(value)}`);
          }
        } else if (typeof value !== 'boolean') {
          errors.push(
            `/inject/parameters/${key}: must be a finite number or a boolean, got ${typeName(value)}`,
          );
        }
      }
    }
  }

  const lookups = raw['recommended_telemetry_lookups'];
  if (lookups !== undefined) {
    if (!Array.isArray(lookups)) {
      errors.push(`/recommended_telemetry_lookups: must be an array of strings, got ${typeName(lookups)}`);
    } else {
      lookups.forEach((entry, index) => {
        if (typeof entry !== 'string' || entry.trim() === '') {
          errors.push(`/recommended_telemetry_lookups/${index}: must be a non-empty string`);
        }
      });
    }
  }

  // The shared validator already proved the criteria key is a non-empty ARRAY; the
  // per-entry check is the part it does not do, and compileScenario's `map(String)`
  // turns a number into a string that reads like authored prose.
  const criteriaKey = flightData ? 'acceptance_criteria' : 'success_criteria';
  const criteria = raw[criteriaKey];
  if (Array.isArray(criteria)) {
    criteria.forEach((entry, index) => {
      if (typeof entry !== 'string' || entry.trim() === '') {
        errors.push(`/${criteriaKey}/${index}: must be a non-empty string, got ${typeName(entry)}`);
      }
    });
  }

  const stepsKey = flightData ? 'fdir_checklist' : 'steps';
  const stepStringKeys = flightData ? FLIGHT_DATA_STEP_STRING_KEYS : CANONICAL_STEP_STRING_KEYS;
  const steps = raw[stepsKey];
  if (Array.isArray(steps)) {
    steps.forEach((step, index) => {
      const path = `/${stepsKey}/${index}`;
      if (!isPlainRecord(step)) return; // the shared validator already reported this
      for (const key of stepStringKeys) {
        const value = step[key];
        if (typeof value !== 'string' || value.trim() === '') {
          errors.push(`${path}/${key}: must be a non-empty string, got ${typeName(value)}`);
        }
      }
      const limit = step['time_limit_s'];
      // Same reasoning as trigger_time_s: `"45"` is a string the schema forbids, and
      // Number("45") produced a working-looking step budget from it.
      if (!isFiniteNumber(limit)) {
        errors.push(`${path}/time_limit_s: must be a finite number, got ${typeName(limit)}`);
      } else if (limit <= 0) {
        errors.push(`${path}/time_limit_s: must be a positive number, got ${limit}`);
      }
    });
  }

  return errors;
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
 * Compile the optional top-level `exercise:` block (the exercise-control overlay),
 * mirroring compileTelemetrySignatures: absent -> `undefined` (the compiled scenario
 * gains NO exercise key, so today's behaviour is byte-for-byte unchanged); present
 * but not a mapping -> a path-qualified error that EXCLUDES the pack through
 * loaderDiagnostics. The SEMANTIC rules (id equality, ref resolution, rubric
 * bounds) already ran in validateScenarioAgainstSchema via exerciseErrors; this is
 * the loader-side shape gate, gated on presence only. `approval_status` is advisory
 * metadata in v1 — NOT a run gate — and `baseline_pin` never overrides the runtime
 * scenarioSourceHash.
 */
export function compileExerciseBlock(raw: unknown): {
  exercise: ExerciseDefinition | undefined;
  errors: string[];
} {
  if (raw === undefined) return { exercise: undefined, errors: [] };
  if (!isPlainRecord(raw)) {
    return { exercise: undefined, errors: [`/exercise: must be a mapping, got ${typeName(raw)}`] };
  }
  const exercise = { ...raw } as unknown as ExerciseDefinition;
  return { exercise, errors: [] };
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

  // W59: the shared validator is the semantic gate; this is the TYPE gate. It runs
  // before any field is read so a mis-typed field is EXCLUDED with a path-qualified
  // reason instead of being coerced by String()/Number() into a plausible-looking
  // scenario (see the scenarioShapeErrors block comment for the observed cases).
  const doc = raw as Record<string, unknown>;
  const shapeErrors = scenarioShapeErrors(doc, !Array.isArray(doc['steps']));
  if (shapeErrors.length) return fail(shapeErrors);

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

  // A4 warning (additive only): inert keys ARE declared for this fault, so they
  // clear the K2-04 gate above and cross into the twin verbatim — but no engine
  // arm reads them, so a pack that configures one looks configured and is not.
  // Shipped packs declare inert keys by design, so this records a
  // `fault/inert-parameter` WARNING diagnostic and compilation continues
  // unchanged; rejecting here would break those packs and change load outcomes.
  const inertProblem = inertFaultParameterProblem(compiledInject.faultType, declaredParams);
  if (inertProblem) {
    recordDiagnostic({
      source: sourceName,
      errors: [],
      warnings: [inertProblem],
    });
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

  // Optional exercise-control overlay: stamped ONLY when the pack declared an
  // `exercise:` block, so a pack without one compiles byte-identically to before
  // (no exercise key). Malformed (present but not a mapping) EXCLUDES the pack.
  const exerciseBlock = compileExerciseBlock(doc['exercise']);
  if (exerciseBlock.errors.length) return fail(exerciseBlock.errors);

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
    // G2: stamp `intensity` ONLY when the pack declared one — on either
    // source path compileInjectBlock reads (`inject.intensity ??
    // inject.parameters.intensity`, faultRouting.ts:394; the shared
    // validator bounds both paths to [0.1, 2], so a declared value passes
    // through compiledInject.intensity unsanitized-by-clamping). Presence
    // of the key IS the authored-vs-defaulted distinction
    // resolveScenarioIntensity consumes: absent = the profile's
    // faults.defaults may speak next, declared (even 1.0) = the pack
    // pinned nominal and the profile must not override it. compileInjectBlock
    // keeps its always-number contract for its other consumers; only this
    // stamp is conditional. Under the bundled default profile (no defaults
    // declared) the omission is invisible: resolution lands on 1.0 either way.
    injectParams: {
      ...compiledInject.numericParams,
      ...((inject['intensity'] ?? declaredParams['intensity']) !== undefined
        ? { intensity: compiledInject.intensity }
        : {}),
    },
    telemetrySignatures: telemetrySignatures.signatures,
    // Optional exercise overlay: key present ONLY when the pack declared one
    // (omitted-when-absent, like telemetrySignatures' precedent in reverse —
    // here absence must not even add the key).
    ...(exerciseBlock.exercise !== undefined ? { exercise: exerciseBlock.exercise } : {}),
    // Evidence pack step 2: retain the raw YAML text on the compiled scenario
    // so producers can stamp `scenarioSourceHash` (SHA-256 of this text) into
    // the AAR. Server packs take this path too (`loadScenarioPacks` compiles
    // with the same function), so a pack run names its source bytes, not only
    // its pack id. Additive field; absent only on hand-built scenarios.
    customYamlSource: rawYaml,
  };
  return scenario;
}
