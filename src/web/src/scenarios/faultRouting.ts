import { FDIRScenario, InjectParams } from '../types/satellite';
// ENH-10: the fault vocabulary single-sources from src/shared — the server's
// InjectAnomalySchema zod enum and the physicsEngine's supported set import the
// same constants, so a drift between sides is now a compile error.
export {
  SUPPORTED_FAULT_TYPES,
  DEFAULT_FALLBACK_FAULT,
  LIBRARY_SCENARIO_FAULTS,
} from '@shared/faultNames';
export { normalizeFaultType } from '@shared/faultNames';
export type { SupportedFaultType } from '@shared/faultNames';
// Local re-import for the compile paths below (re-exports don't bind locally).
// W59: SUPPORTED_FAULT_TYPES is NOT re-imported here — it is already publicly
// re-exported above for importers, and nothing in this module's compile paths
// reads it, so a second local binding would be a dead import.
import {
  DEFAULT_FALLBACK_FAULT,
  LIBRARY_SCENARIO_FAULTS,
  normalizeFaultType,
  type SupportedFaultType,
} from '@shared/faultNames';

/**
 * C2/FEAT-2 fix: authored scenarios used to lose their YAML `inject.fault_type` during
 * compilation, so useSatelliteState.handleSelectScenario fell through to its hardcoded
 * `else` branch and injected RW2_BEARING_DEGRADATION for every authored scenario
 * (SCN-<timestamp> ids). This module owns the pure fault-routing decision so it can be
 * unit tested without a React renderer:
 *   - the twin's supported fault set (single-sourced from src/shared/faultNames.ts),
 *   - alias normalization for authored YAML (case-insensitive, friendly names),
 *   - compilation of the YAML `inject` block (used by ScenarioAuthoringModal),
 *   - resolution of "which fault should this scenario inject" (used by the hook).
 */

/** Fault intensity above this is clamped — the twin multiplies effects by intensity. */
export const MAX_INJECT_INTENSITY = 2;

/**
 * A11 MINOR-6: floor for a declared intensity. Positive intensities are clamped to
 * [MIN_INJECT_INTENSITY, MAX_INJECT_INTENSITY]: an intensity below the floor (e.g. 0.01)
 * can never drive the twin's fault ramps across an alarm threshold, so accepting it
 * verbatim would compile a pack that trains nothing — clamping keeps the pack runnable
 * and honest. Non-finite or non-positive declarations fall back to the neutral default
 * 1.0 (documented legacy behavior, pinned by faultRouting.test.ts).
 */
export const MIN_INJECT_INTENSITY = 0.1;

function sanitizeIntensity(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 1.0;
  return Math.min(Math.max(n, MIN_INJECT_INTENSITY), MAX_INJECT_INTENSITY);
}

/** Intensity for an injection, taken from compiled injectParams (default 1.0, clamped). */
export function resolveInjectIntensity(injectParams?: InjectParams): number {
  return sanitizeIntensity(injectParams?.intensity);
}

/**
 * K2-04: the per-fault parameter contract - the ONLY inject.parameters keys each
 * supported fault may carry across the scenario/physics boundary.
 *
 * Before this table existed, normalizeInjectParams copied every finite leaf value an
 * authored pack declared, so `inject.parameters: { tracked_stars_drop_to: 1 }` reached
 * the RW arm of the twin just as happily as it reached the star-tracker arm: the pack
 * looked like it was configuring the fault and silently was not.
 *
 * Each list is the union of the keys the shipped scenario packs declare for that fault
 * (src/web/src/scenarios/library/, plus every .yaml at any depth under src/scenarios/)
 * plus the keys the ScenarioAuthoringModal offers. Anything not listed is dropped by
 * normalizeInjectParams and reported by unknownFaultParameterKeys, which loader.ts
 * turns into a per-pack load-time rejection.
 *
 * ENGINE CONSUMPTION, measured per key against src/web/src/sim/physicsEngine.ts,
 * re-measured 2026-11-06 (the previous pass on 2026-10-14 was already stale by
 * then, and this one found every read site a uniform +13 lines further down -
 * an insertion above `injectFault` shifts every citation below it together; the
 * citation test `faultRouting.test.ts > cites the current physicsEngine read
 * line` is what proves these numbers are current). The twin DOES take a params
 * argument: :555
 * declares `injectFault(faultType, intensity = 1.0, params: InjectParams = {})`
 * and :562 stores a copy on the active fault, which the arms read as
 * `fault.params.<key>`.
 * 4 of the 17 keys below are read today, each at the line cited:
 *   friction_rate_per_sec          -> physicsEngine.ts:1180
 *   tracked_stars_drop_to          -> physicsEngine.ts:1278
 *   pressure_ramp_rate_bar_per_sec -> physicsEngine.ts:1298
 *   terminal_pressure_bar          -> physicsEngine.ts:1299
 * The other 13 are allow-listed but INERT - they clear the loader gate and reach the
 * twin, and no arm reads them, so a pack that configures one looks configured and is
 * not. RW2: friction_coeff_initial, friction_coeff_terminal, motor_torque_constant_kt,
 * thermal_coupling_c_per_amp, noise_variance_rpm, current_ripple_amps. BATTERY (reads
 * no params key at all): internal_short_resistance_ohm,
 * exothermic_heating_rate_c_per_sec, terminal_temperature_c,
 * voltage_decay_rate_v_per_sec. STAR_TRACKER: corrupted_pattern_matching,
 * quaternion_noise_sigma. PROPULSION: burst_threshold_bar. Note the trap: `:1181`
 * hardcodes `Math.min(0.085, 0.011 + ...)` - the same numbers the shipped pack
 * declares for friction_coeff_initial/friction_coeff_terminal - so that pack agrees
 * with the twin by coincidence of value, not by being read. This is NEW-FRICT-1 from
 * this side (the authored 0.085 terminal friction is inert); it is not a licence to
 * delete the key. Making the twin consume the other 13 is owned by another folder,
 * and shrinking this table to the 4 live keys is NOT a doc fix - it also gates the
 * server-side validator and every shipped pack, so a reduction is a product decision.
 * Behaviour is pinned by tests/unit/faultRouting.test.ts; this partition and these
 * four citations are pinned by src/scenarios/faultRouting.test.ts.
 *
 * The cited lines above MOVED on 2026-10-05: physicsEngine.ts gained the RW-2 FOD
 * debounce re-arm (DEFECT-1), which added ~20 lines above the RW-2 arm. The
 * citations are re-measured against the current file, and
 * src/scenarios/faultRouting.test.ts is what makes a stale one fail rather than
 * quietly rot — that is the whole reason this block scrapes source text at all.
 * The prose line numbers (`injectFault`, the `Math.min` trap) are NOT covered by
 * that test: only the four `key -> physicsEngine.ts:NNN` lines are checked, so
 * re-measure those two mentions by hand whenever this block is touched.
 *
 * If src/shared/faultNames.ts is ever given the same table, this one must be deleted in
 * favour of the shared export rather than kept in sync by hand.
 */
export const SUPPORTED_FAULT_PARAMETERS: Readonly<Record<SupportedFaultType, readonly string[]>> = {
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
};

/**
 * Keys that are NOT per-fault parameters and always pass the allow-list: `intensity` is
 * a first-class field of the inject block (read by resolveInjectIntensity and carried on
 * every compiled scenario), not a fault-arm parameter.
 */
const ALWAYS_ALLOWED_INJECT_PARAM_KEYS: ReadonlySet<string> = new Set(['intensity']);

/**
 * K2-04: parameter keys the resolved fault does not declare, sorted for stable
 * diagnostics. Returns [] when no fault resolves - an unresolved fault has no contract,
 * so nothing is claimed to be wrong about its parameters.
 */
export function unknownFaultParameterKeys(
  faultType: unknown,
  injectParams?: Record<string, unknown> | null,
): string[] {
  const fault = normalizeFaultType(faultType);
  if (!fault) return [];
  const allowed = new Set<string>(SUPPORTED_FAULT_PARAMETERS[fault]);
  return Object.keys(injectParams ?? {})
    .filter((key) => !allowed.has(key) && !ALWAYS_ALLOWED_INJECT_PARAM_KEYS.has(key))
    .sort();
}

/**
 * Copy finite numeric injection parameters across the scenario/physics boundary.
 * The returned record is fresh so a later consumer cannot mutate the authored
 * scenario by changing its fault-routing result.
 *
 * K2-04: when `faultType` resolves to a supported fault, only the keys that fault
 * declares survive (SUPPORTED_FAULT_PARAMETERS, plus the always-allowed `intensity`),
 * so an undeclared key can never reach the twin unvalidated. Omit `faultType` (or pass
 * an unsupported one) to keep the legacy pass-through used by callers that route
 * faults outside the scenario library - campaignOrchestrator.firePendingInject, which
 * is not bound to the per-fault contract.
 */
export function normalizeInjectParams(
  injectParams?: Record<string, unknown> | null,
  faultType?: SupportedFaultType | string | null,
): InjectParams {
  // K2-04: bind the copy to the per-fault contract. With no resolvable fault the
  // legacy pass-through is preserved (see the doc comment above).
  const fault = faultType === undefined ? null : normalizeFaultType(faultType);
  const allowed = fault ? new Set<string>(SUPPORTED_FAULT_PARAMETERS[fault]) : null;
  const isAllowed = (key: string): boolean =>
    allowed === null || allowed.has(key) || ALWAYS_ALLOWED_INJECT_PARAM_KEYS.has(key);
  const normalized: InjectParams = {};
  for (const [key, value] of Object.entries(injectParams ?? {})) {
    if (!isAllowed(key)) continue;
    if (typeof value === 'boolean') {
      normalized[key] = value;
      continue;
    }
    const numericValue = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    if (Number.isFinite(numericValue)) normalized[key] = numericValue;
  }
  return normalized;
}

/** Result of compiling a YAML `inject` block (ScenarioAuthoringModal compile path). */
export interface CompiledInject {
  /** Set only when the declared fault_type maps to the twin's supported set. */
  faultType?: SupportedFaultType;
  /** Raw declared value when fault_type was present but NOT supported (drives the warning toast). */
  declaredFaultType?: string;
  /** onset_time_s; falsy/invalid → 5 (same semantics the modal always used). */
  onsetTimeS: number;
  /** inject.intensity ?? inject.parameters.intensity, sanitized (default 1.0, clamped). */
  intensity: number;
  /** Finite numeric and boolean leaf values of inject.parameters. */
  numericParams: InjectParams;
}

export function compileInjectBlock(raw: unknown): CompiledInject {
  const inject =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const rawParams = inject.parameters;
  const parameters =
    rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
      ? (rawParams as Record<string, unknown>)
      : {};

  const faultType = normalizeFaultType(inject.fault_type) ?? undefined;
  // K2-04: the alias has to resolve BEFORE the parameters are normalized, because
  // the resolved fault is what decides which keys may cross into the twin. An
  // unresolved fault keeps the legacy pass-through.
  const numericParams = normalizeInjectParams(parameters, faultType);
  const declaredFaultType =
    !faultType && typeof inject.fault_type === 'string' && inject.fault_type.trim() !== ''
      ? inject.fault_type
      : undefined;

  // A11 MINOR-5: onset_time_s: 0 is a legitimate "inject at mission start". The old
  // `Number(x) || 5` coerced 0 → 5; accept any finite non-negative number instead.
  const onset = Number(inject.onset_time_s);
  const onsetTimeS = Number.isFinite(onset) && onset >= 0 ? onset : 5;

  return {
    ...(faultType ? { faultType } : {}),
    ...(declaredFaultType ? { declaredFaultType } : {}),
    onsetTimeS,
    intensity: sanitizeIntensity(inject.intensity ?? parameters.intensity),
    numericParams,
  };
}

/** Result of the scenario → fault decision consumed by useSatelliteState. */
export interface ScenarioFaultResolution {
  /** Always safe to pass straight to twin.injectFault(). */
  fault: SupportedFaultType;
  /** Finite numeric and boolean parameters from the authored inject block (fresh copy). */
  injectParams: InjectParams;
  /** Intensity for the injection (authored injectParams.intensity when honored, else 1.0). */
  intensity: number;
  /** True when the scenario's authored faultType was honored. */
  usedAuthoredFault: boolean;
  /** Present only when a declared fault_type existed but was NOT honored (drives the warning toast). */
  declaredFaultType?: string;
}

/**
 * Pure decision for which fault a scenario should inject:
 *   1. authored scenario with a supported faultType → that fault (+ its injectParams intensity);
 *   2. known library id → its hardcoded mapping (preserved fallback);
 *   3. anything else (unsupported declaration included) → safe default fallback.
 */
export function resolveScenarioFault(
  sc: Pick<FDIRScenario, 'id' | 'faultType' | 'injectParams'>
): ScenarioFaultResolution {
  const authored = normalizeFaultType(sc.faultType);
  if (authored) {
    return {
      fault: authored,
      injectParams: normalizeInjectParams(sc.injectParams, authored),
      intensity: resolveInjectIntensity(sc.injectParams),
      usedAuthoredFault: true,
    };
  }
  const declared =
    typeof sc.faultType === 'string' && sc.faultType.trim() !== '' ? sc.faultType : undefined;
  // K2-04: the library/fallback fault still gates the parameter copy. Declaring an
  // unsupported fault type is not a licence to pass arbitrary keys through.
  const fault = LIBRARY_SCENARIO_FAULTS[sc.id] ?? DEFAULT_FALLBACK_FAULT;
  return {
    fault,
    injectParams: normalizeInjectParams(sc.injectParams, fault),
    intensity: 1.0,
    usedAuthoredFault: false,
    ...(declared ? { declaredFaultType: declared } : {}),
  };
}
