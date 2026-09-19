import { FDIRScenario } from '../types/satellite';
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
import {
  SUPPORTED_FAULT_TYPES,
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
export function resolveInjectIntensity(injectParams?: Record<string, number>): number {
  return sanitizeIntensity(injectParams?.intensity);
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
  /** Finite numeric leaf values of inject.parameters (non-numeric entries dropped). */
  numericParams: Record<string, number>;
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

  const numericParams: Record<string, number> = {};
  for (const [key, value] of Object.entries(parameters)) {
    const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    if (Number.isFinite(n)) numericParams[key] = n;
  }

  const faultType = normalizeFaultType(inject.fault_type) ?? undefined;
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
      intensity: resolveInjectIntensity(sc.injectParams),
      usedAuthoredFault: true,
    };
  }
  const declared =
    typeof sc.faultType === 'string' && sc.faultType.trim() !== '' ? sc.faultType : undefined;
  return {
    fault: LIBRARY_SCENARIO_FAULTS[sc.id] ?? DEFAULT_FALLBACK_FAULT,
    intensity: 1.0,
    usedAuthoredFault: false,
    ...(declared ? { declaredFaultType: declared } : {}),
  };
}
