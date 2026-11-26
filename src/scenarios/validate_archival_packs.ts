/**
 * W56 T3 — archival scenario pack validator (`src/scenarios/**`).
 *
 * WHY THIS EXISTS
 * The 4 packs under src/scenarios/{adcs,eps,propulsion}/ are "flight-data
 * template" documents: steps live in `fdir_checklist` (with
 * `consequence_if_delayed`) and pass criteria in `acceptance_criteria`. That
 * variant is recognized by src/shared/scenarioSchema.ts (D-28), which exposes
 * the single shared rule set `validateScenarioDocument`. Nothing, however,
 * actually RAN that validator against this tree — the loaders only consume the
 * runtime library under src/web/src/scenarios/library/. So drift here was
 * invisible: a malformed pack in an archival folder produced no error anywhere,
 * and `faultRouting.ts` cited a test ("this partition and these four citations
 * are pinned by src/scenarios/faultRouting.test.ts") that did not exist.
 *
 * WHAT IT CHECKS
 *   1. Every .yaml at any depth under src/scenarios/ parses as YAML.
 *   2. It passes the SHARED validator verbatim — no second rule set is
 *      re-implemented here, so this file cannot disagree with the loaders.
 *   3. The per-fault inject-parameter contract holds: every `inject.parameters`
 *      key is declared for the pack's own normalized fault type. This is the
 *      same check loader.ts applies at load time (faultRouting.unknownFault-
 *      ParameterKeys); running it here catches an archival pack that would be
 *      EXCLUDED from the library if it were ever promoted to runtime.
 *   4. `inject.onset_time_s` is a finite non-negative number (loader.ts
 *      rejects an unparseable one, so an archival pack must not carry one).
 *   5. The pack's declared `code` matches the 3-digit suffix of `scenario_id`
 *      (the flight-data id convention in scenarioSchema.ts FLIGHT_DATA_TEMPLATE_ID_PATTERN).
 *
 * SCOPE HONESTY — `telemetry_signatures` is NOT checked here. The shared
 * `validateScenarioDocument` does not inspect it either; the ONLY rule set for
 * that field is `compileTelemetrySignatures` in src/web/src/scenarios/loader.ts.
 * It cannot be imported from this script: the loader imports `faultRouting.ts`
 * and `@shared/*`, and `@shared` is a tsconfig path alias (not a package), so a
 * plain `node`/`tsx` run of this file — the invocation documented above and used
 * by CI — resolves it to `Cannot find package '@shared/...'`. Re-implementing the
 * telemetry-signature rules here would create exactly the second rule set this
 * file exists to prevent (the W56 T3 anti-drift rule), so it is deliberately
 * NOT copied. The gap is covered instead by
 * src/web/tests/unit/telemetrySignaturesContract.test.ts, which compiles EVERY
 * archival pack through the real `compileScenario` (and therefore the real
 * `compileTelemetrySignatures`), so a malformed entry still fails a gate — just
 * the web package's, not this script's. If the loader ever becomes
 * dependency-free (no `@shared` alias, no React type import), import
 * `compileTelemetrySignatures` verbatim here and delete this paragraph.
 *
 * NOTE ON FAULT-TYPE RESOLUTION
 * The per-fault parameter contract (`SUPPORTED_FAULT_PARAMETERS`,
 * `unknownFaultParameterKeys`) is owned by src/web/src/scenarios/faultRouting.ts.
 * That module is owned by another agent this wave and it imports React types
 * (`../types/satellite`), so this script does NOT import it directly. It
 * re-implements only the mechanical, value-level half of that one check —
 * "is each declared key listed for the resolved fault?" — against
 * SUPPORTED_FAULT_TYPES/normalizeFaultType from src/shared/faultNames.ts,
 * which is dependency-free. The authoritative contract test that pins the
 * real table is src/web/tests/unit/faultParameterContract.test.ts; if the two
 * ever disagree, that test is the one to believe and this file is the one wrong.
 *
 * The schema check itself is NOT reimplemented: `validateScenarioDocument` from
 * src/shared/scenarioSchema.ts is imported and called verbatim (rule 2 below),
 * so there is exactly one rule set in play.
 *
 * USAGE (from the repo root; `yaml` is installed under src/server and src/web,
 * so run it from either package):
 *   cd src/server ; npx tsx ../scenarios/validate_archival_packs.ts
 * Exit code 0 = all packs valid; 1 = at least one pack is invalid.
 *
 * NOTE: run via `npx tsx` (or vite-node) — the `.js` extensions on the
 * `../shared/*` imports below are intentional: tsx resolves them to the
 * sibling `.ts` files, while plain `node` fails with ERR_MODULE_NOT_FOUND
 * (node cannot load `.ts`). Do not strip the extensions.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { validateScenarioDocument } from '../shared/scenarioSchema.js';
import {
  SUPPORTED_FAULT_TYPES,
  normalizeFaultType,
} from '../shared/faultNames.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');

// `yaml` is a dependency of `src/server` and `src/web`, not `src/scenarios`.
// Resolve via createRequire anchored at `src/server` so this script can run
// from any cwd without MODULE_NOT_FOUND.
const req = createRequire(resolve(REPO_ROOT, 'src/server/package.json'));
const { parse } = req('yaml') as { parse: (text: string) => unknown };

/**
 * Mirror of src/web/src/scenarios/faultRouting.ts SUPPORTED_FAULT_PARAMETERS
 * (K2-04 contract), kept as data here because that module has a React type
 * import and cannot be loaded by a plain node/tsx script. Only the KEY LIST per
 * fault is mirrored — the semantics being checked are "every key a pack
 * declares must appear in its own fault's list".
 */
export const SUPPORTED_FAULT_PARAMETERS: Readonly<Record<string, readonly string[]>> = {
  RW2_BEARING_DEGRADATION: [
    'friction_coeff_initial',
    'friction_rate_per_sec',
    'friction_coeff_terminal',
    'motor_torque_constant_kt',
    'thermal_coupling_c_per_amp',
    'noise_variance_rpm',
    'current_ripple_amps',
  ],
  BATTERY_CELL2_THERMAL_RUNAWAY: [
    'internal_short_resistance_ohm',
    'exothermic_heating_rate_c_per_sec',
    'terminal_temperature_c',
    'voltage_decay_rate_v_per_sec',
  ],
  STAR_TRACKER_LOCK_LOSS: [
    'corrupted_pattern_matching',
    'tracked_stars_drop_to',
    'quaternion_noise_sigma',
  ],
  PROPULSION_OVERPRESSURE: [
    'pressure_ramp_rate_bar_per_sec',
    'terminal_pressure_bar',
    'burst_threshold_bar',
  ],
  // K2-04 mirror drift: the three contributed faults were missing here long
  // after they shipped in faultRouting.ts, and because a fault absent from this
  // table gets an EMPTY allow-list (`?? []` below), a pack using one would have
  // had every parameter rejected — failing CI's archival gate on exactly the
  // packs the product accepts. Latent until someone archives such a drill;
  // no shipped pack uses these faults yet.
  COMMS_LINK_LOSS: ['drop_rate_db_per_sec', 'link_down_to_db'],
  POWER_RAIL_FAILURE: ['rail_drop_rate_v_per_sec', 'bus_voltage_floor_v'],
  SENSOR_RAIL_DROPOUT: ['sensor_temp_drop_c_per_sec', 'sensor_temp_floor_c'],
};

/** `intensity` is an inject-block field, not a per-fault arm parameter. */
const ALWAYS_ALLOWED_INJECT_PARAM_KEYS: ReadonlySet<string> = new Set(['intensity']);

/**
 * Keys the resolved fault does not declare, sorted. Mirrors
 * faultRouting.unknownFaultParameterKeys; an unresolved fault claims nothing.
 */
export function unknownFaultParameterKeys(
  faultType: unknown,
  injectParams?: Record<string, unknown> | null,
): string[] {
  const fault = normalizeFaultType(faultType);
  if (!fault) return [];
  const allowed = new Set<string>(SUPPORTED_FAULT_PARAMETERS[fault] ?? []);
  return Object.keys(injectParams ?? {})
    .filter((key) => !allowed.has(key) && !ALWAYS_ALLOWED_INJECT_PARAM_KEYS.has(key))
    .sort();
}

export interface PackIssue {
  file: string;
  errors: string[];
}

/** Every .yaml at any depth under `dir`, sorted, recursively. */
export function collectScenarioYamls(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectScenarioYamls(full));
    else if (entry.endsWith('.yaml')) out.push(full);
  }
  return out.sort();
}

/**
 * Pure: validate one already-parsed pack document. Returns a list of problems
 * (empty = valid). Split out from I/O so the rules are unit-testable without a
 * filesystem or a YAML parser.
 */
export function validateArchivalPack(
  fileLabel: string,
  doc: unknown,
): string[] {
  // (2) the shared rule set, verbatim. A pack this rejects would also be
  // rejected by loader.ts, so it must not sit here looking authoritative.
  const errors = validateScenarioDocument(doc);
  if (errors.length) return errors;

  const d = doc as Record<string, unknown>;
  const inject = (d['inject'] ?? {}) as Record<string, unknown>;

  // (3) per-fault parameter contract — the loader's load-time rejection.
  const declared = inject['parameters'];
  const params =
    declared && typeof declared === 'object' && !Array.isArray(declared)
      ? (declared as Record<string, unknown>)
      : {};
  const fault = normalizeFaultType(inject['fault_type']);
  const unknownKeys = unknownFaultParameterKeys(fault, params);
  if (unknownKeys.length) {
    errors.push(
      `/inject/parameters: ${unknownKeys.map((k) => `"${k}"`).join(', ')} ` +
        `are not supported parameters of ${String(fault)}`,
    );
  }

  // (4) onset_time_s must be a finite non-negative NUMBER. Mirror the loader's
  // strict gate (loader.ts:261-274, `isFiniteNumber`), NOT a `Number()` coercion:
  // `Number(true)` is 1, `Number("45")` is 45 and `Number([])` is 0, so a boolean /
  // numeric-string / empty-array onset would SAIL THROUGH a coercion while the
  // loader — which reads the value with a `typeof === 'number'` type check — rejects
  // it. An archival pack that this accepts but the loader would EXCLUDE is exactly
  // the drift this validator exists to catch, so the type check must match. Absent
  // and `null` are legitimate (0 = "inject at mission start", A11 MINOR-5) and are
  // allowed, matching the loader.
  const onset = inject['onset_time_s'];
  if (onset !== undefined && onset !== null) {
    if (typeof onset !== 'number' || !Number.isFinite(onset) || onset < 0) {
      errors.push(
        `/inject/onset_time_s: must be a finite non-negative number (got ${String(onset)})`,
      );
    }
  }

  // (5) flight-data id convention: the slug's 3-digit suffix == code's suffix.
  // The shared validator already guarantees a flight-data id ENDS in -NNN
  // (FLIGHT_DATA_TEMPLATE_ID_PATTERN), so for a pack that reached this point
  // `idDigits` is always present; `code` must carry the SAME 3-digit suffix.
  const code = String(d['code'] ?? '');
  const id = String(d['scenario_id'] ?? '');
  const idDigits = /-(\d{3})$/.exec(id)?.[1];
  const codeDigits = /(\d{3})$/.exec(code)?.[1];
  if (idDigits && codeDigits && idDigits !== codeDigits) {
    errors.push(
      `/scenario_id: "${id}" 3-digit suffix (${idDigits}) must match code "${code}" (${codeDigits})`,
    );
  } else if (idDigits && !codeDigits) {
    // The id ends in -NNN but the code has NO 3-digit suffix at all (e.g.
    // code "ADCS-RW-04"). The old `idDigits && codeDigits &&` guard made this
    // case silently PASS: `codeDigits` is null, so the conjunction was false and
    // no error was pushed — even though the code plainly cannot carry the id's
    // sequence. That is a mismatch, not a match.
    errors.push(
      `/scenario_id: "${id}" ends in -${idDigits} but code "${code}" has no 3-digit suffix to match it`,
    );
  }
  return errors;
}

/** I/O wrapper: walk the archival tree and validate every pack found. */
export function validateArchivalTree(rootDir: string): PackIssue[] {
  return collectScenarioYamls(rootDir).flatMap((abs) => {
    const label = abs.slice(rootDir.length + 1);
    let doc: unknown;
    try {
      doc = parse(readFileSync(abs, 'utf8'));
    } catch (e) {
      return [{ file: label, errors: [`yaml parse error: ${e instanceof Error ? e.message : String(e)}`] }];
    }
    const errors = validateArchivalPack(label, doc);
    return errors.length ? [{ file: label, errors }] : [];
  });
}

// Only print a report when executed directly (not when imported by a test).
const invokedDirectly =
  typeof process.argv[1] === 'string' &&
  /validate_archival_packs(\.[cm]?js|\.ts)?$/.test(process.argv[1]);
if (invokedDirectly) {
  // Anchored to this file's own location, not process.cwd(), so the report is
  // the same tree no matter which package the script is launched from.
  const rootDir = resolve(HERE, '.');
  const issues = validateArchivalTree(rootDir);
  if (!issues.length) {
    console.log(
      `OK: ${collectScenarioYamls(rootDir).length} archival pack(s) under src/scenarios ` +
        `validate against src/shared/scenarioSchema.ts`,
    );
  } else {
    for (const issue of issues) {
      console.error(`INVALID ${issue.file}`);
      for (const e of issue.errors) console.error(`    ${e}`);
    }
    process.exitCode = 1;
  }
}

// Referenced in the doc comment above so the table is not "unused" if the
// contract ever shrinks; also documents which faults this file assumes exist.
export const ASSUMED_FAULTS = Object.keys(SUPPORTED_FAULT_PARAMETERS);