import { FDIRScenario, InjectParams } from '../types/satellite';
import { getActiveFaultSelection } from '../data/channelResolver';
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
 * G2: the active profile's per-fault default intensity (`faults.defaults`),
 * sanitized through the same path every other intensity crosses ([MIN, MAX]
 * clamp; non-finite/non-positive → neutral 1.0 — though a compiled profile
 * only ever stores sanitized values, so this is defensive). Undefined when no
 * profile is active or the profile declares no default for the fault.
 * Exported for the instructor deck's neutral slider position.
 */
export function profileFaultDefaultIntensity(faultType: unknown): number | undefined {
  const fault = normalizeFaultType(faultType);
  if (!fault) return undefined;
  const dflt = getActiveFaultSelection()?.defaults[fault];
  return dflt === undefined ? undefined : sanitizeIntensity(dflt);
}

/**
 * G2: intensity precedence for a resolved fault, highest first:
 *   1. the scenario's explicit `injectParams.intensity` — a PRESENT key wins
 *      after sanitizing (a present-but-invalid declaration sanitizes to the
 *      neutral 1.0, the documented legacy behaviour, and still wins:
 *      "explicit" means the scenario spoke, however poorly);
 *   2. the active profile's `faults.defaults[fault]`;
 *   3. the neutral 1.0.
 * Presence is key-based (`!== undefined`), NOT truthiness: `intensity: 0` is a
 * declaration (sanitizing to 1.0), not an absence.
 */
function resolveScenarioIntensity(
  fault: SupportedFaultType,
  injectParams?: InjectParams,
): number {
  const raw = injectParams?.intensity;
  if (raw !== undefined) return sanitizeIntensity(raw);
  return profileFaultDefaultIntensity(fault) ?? 1.0;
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
 * re-measured 2026-12-10 (G2 Slice C; citations shifted +34 by the T2-B1
 * attitude-mode fix).
 * The twin DOES take a params argument: physicsEngine.ts:611
 * declares `injectFault(faultType, intensity = 1.0, params: InjectParams = {})`
 * and stores a copy on the active fault, which the arms read as
 * `fault.params.<key>`.
 * 16 of the 16 keys below are read today, each at the line cited:
 *   friction_coeff_initial         -> physicsEngine.ts:1424
 *   friction_rate_per_sec          -> physicsEngine.ts:1425
 *   friction_coeff_terminal        -> physicsEngine.ts:1426
 *   exothermic_heating_rate_c_per_sec -> physicsEngine.ts:1497
 *   terminal_temperature_c         -> physicsEngine.ts:1498
 *   voltage_decay_rate_v_per_sec   -> physicsEngine.ts:1499
 *   tracked_stars_drop_to          -> physicsEngine.ts:1536
 *   pressure_ramp_rate_bar_per_sec -> physicsEngine.ts:1557
 *   terminal_pressure_bar          -> physicsEngine.ts:1558
 *   burst_threshold_bar            -> physicsEngine.ts:1566
 *   drop_rate_db_per_sec           -> physicsEngine.ts:1599
 *   link_down_to_db                -> physicsEngine.ts:1600
 *   rail_drop_rate_v_per_sec       -> physicsEngine.ts:1639
 *   bus_voltage_floor_v            -> physicsEngine.ts:1640
 *   sensor_temp_drop_c_per_sec     -> physicsEngine.ts:1678
 *   sensor_temp_floor_c            -> physicsEngine.ts:1679
 * ZERO inert keys remain: every allow-listed key is read by its arm (G2
 * Slices A-C, 2026-12-10 - see docs/g2-inert-parameter-plan-2026-12-10.md).
 * The INERT_FAULT_PARAMETERS table below is therefore empty for every
 * fault and stays as the machine-checkable statement of that fact.
 * Behaviour is pinned by tests/unit/faultRouting.test.ts; this partition and these
 * sixteen citations are pinned by src/scenarios/faultRouting.test.ts.
 *
 * A4 hardening wave: the inert half of this partition is also stated in code as
 * INERT_FAULT_PARAMETERS below (0 keys by fault), so a diagnostic can name the
 * declared-but-unread keys instead of prose having to. The table is read-only —
 * nothing in the compile/resolve paths consults it, and removing a key from it
 * (because the twin started reading it) must be accompanied by the citation
 * above moving into the live list, which the scraper tests enforce.
 *
 * The cited lines above MOVED on 2026-10-05: physicsEngine.ts gained the RW-2 FOD
 * debounce re-arm (DEFECT-1), which added ~20 lines above the RW-2 arm. The
 * citations are re-measured against the current file, and
 * src/scenarios/faultRouting.test.ts is what makes a stale one fail rather than
 * quietly rot — that is the whole reason this block scrapes source text at all.
 *
 * If src/shared/faultNames.ts is ever given the same table, this one must be deleted in
 * favour of the shared export rather than kept in sync by hand.
 */
export const SUPPORTED_FAULT_PARAMETERS: Readonly<Record<SupportedFaultType, readonly string[]>> = {
  RW2_BEARING_DEGRADATION: [
    'friction_coeff_initial',
    'friction_rate_per_sec',
    'friction_coeff_terminal',
  ],
  BATTERY_CELL2_THERMAL_RUNAWAY: [
    'exothermic_heating_rate_c_per_sec',
    'terminal_temperature_c',
    'voltage_decay_rate_v_per_sec',
  ],
  STAR_TRACKER_LOCK_LOSS: [
    'tracked_stars_drop_to',
  ],
  PROPULSION_OVERPRESSURE: [
    'pressure_ramp_rate_bar_per_sec',
    'terminal_pressure_bar',
    'burst_threshold_bar',
  ],
  // G2: both keys are read by the engine arm (physicsEngine.ts FAULT 5) — the
  // terminal SNR floor and the ramp rate. No inert keys: the G2 effect suite
  // machine-checks every declared key against a real fault.params access.
  COMMS_LINK_LOSS: [
    'drop_rate_db_per_sec',
    'link_down_to_db',
  ],
  // G2: both keys read by the engine arm (physicsEngine.ts FAULT 6).
  POWER_RAIL_FAILURE: [
    'rail_drop_rate_v_per_sec',
    'bus_voltage_floor_v',
  ],
  // G2: both keys read by the engine arm (physicsEngine.ts FAULT 7). The fault
  // is a SENSOR supply-rail collapse, not a main-bus fault: only the sensor's
  // own reading moves, the bus and pack stay regulated.
  SENSOR_RAIL_DROPOUT: [
    'sensor_temp_drop_c_per_sec',
    'sensor_temp_floor_c',
  ],
};

/**
 * A4: the inert half of the ENGINE CONSUMPTION partition above, stated in code.
 * These 0 keys are allow-listed in SUPPORTED_FAULT_PARAMETERS (G2 Slices A-C
 * wired or descoped all 13 original inert keys); the table is empty for every
 * fault and the scraper tests pin that emptiness against the engine text.
 * The other 16 keys are
 * the live half (each cited at its `fault.params.<key>` line above); the
 * scraper tests in src/scenarios/faultRouting.test.ts pin that SUPPORTED minus
 * INERT is exactly the set the engine text reads.
 *
 * ADDITIVE ONLY: nothing in the compile/resolve paths consults this table.
 * Inert keys keep crossing the boundary verbatim (pinned by
 * tests/unit/faultRouting.test.ts) — surfacing drift is a diagnostic's job,
 * not a filter's. When the twin learns to read a key, delete it here, add
 * its `key -> physicsEngine.ts:NNN` citation to the comment above, and the
 * partition tests fail until BOTH changes land together.
 */
export const INERT_FAULT_PARAMETERS: Readonly<Record<SupportedFaultType, readonly string[]>> = {
  // G2 Slice A (2026-12-10): friction_coeff_initial/terminal wired into the
  // RW-2 arm; motor_torque_constant_kt, thermal_coupling_c_per_amp,
  // noise_variance_rpm and current_ripple_amps descoped (see plan doc).
  RW2_BEARING_DEGRADATION: [],
  // G2 Slice B (2026-12-10): the three thermal-curve keys wired into the
  // battery arm; internal_short_resistance_ohm descoped (fixed 0.05 A/s
  // extra-current ramp, WEB-B20 — no resistance quantity in the arm).
  BATTERY_CELL2_THERMAL_RUNAWAY: [],
  // G2 Slice C (2026-12-10): corrupted_pattern_matching and
  // quaternion_noise_sigma descoped (unconditional lock-loss arm; no
  // quaternion state exists for a noise sigma to act on).
  STAR_TRACKER_LOCK_LOSS: [],
  // G2 Slice C (2026-12-10): burst_threshold_bar wired as the authored
  // burst guard — no inert keys remain for PROPULSION either.
  PROPULSION_OVERPRESSURE: [],
  // G2: both keys are read by the engine arm — no inert keys.
  COMMS_LINK_LOSS: [],
  // G2: both keys are read by the engine arm — no inert keys.
  POWER_RAIL_FAILURE: [],
  // G2: both keys are read by the engine arm — no inert keys.
  SENSOR_RAIL_DROPOUT: [],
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
 * A4: allow-listed keys the resolved fault declares that the twin never reads
 * (INERT_FAULT_PARAMETERS), sorted for stable diagnostics. Mirrors
 * unknownFaultParameterKeys exactly: returns [] when no fault resolves (an
 * unresolved fault has no contract), for null/undefined params, and when only
 * live keys are declared. Pure and read-only — declaring an inert key is a
 * diagnostics finding, never a compile/resolve behaviour change.
 */
export function inertFaultParameterKeys(
  faultType: unknown,
  injectParams?: Record<string, unknown> | null,
): string[] {
  const fault = normalizeFaultType(faultType);
  if (!fault) return [];
  const inert = new Set<string>(INERT_FAULT_PARAMETERS[fault]);
  return Object.keys(injectParams ?? {})
    .filter((key) => inert.has(key))
    .sort();
}

/**
 * A4: structured form of inertFaultParameterKeys, in the same shape family as
 * FaultNotSelectedProblem below: `code` is the stable machine token a caller
 * branches on, `message` is human text naming the fault and keys, `keys` is
 * the sorted offending set. Returns null when no inert keys are declared.
 * Not yet wired into loader.ts — that is a deliberate follow-up ticket so this
 * wave stays zero-behaviour-change.
 */
export interface InertFaultParameterProblem {
  readonly code: 'fault/inert-parameter';
  readonly message: string;
  /** The normalized fault whose inject block declared inert keys. */
  readonly fault: SupportedFaultType;
  /** Declared keys the twin does not read, sorted. */
  readonly keys: readonly string[];
}

export function inertFaultParameterProblem(
  faultType: unknown,
  injectParams?: Record<string, unknown> | null,
): InertFaultParameterProblem | null {
  const fault = normalizeFaultType(faultType);
  if (!fault) return null;
  const keys = inertFaultParameterKeys(fault, injectParams);
  if (keys.length === 0) return null;
  return {
    code: 'fault/inert-parameter',
    message: `Inject parameters ${keys.join(', ')} are not read by the twin for ${fault}; the fault will run without them.`,
    fault,
    keys,
  };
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

/**
 * G2 D1-enforcement: why a fault the ACTIVE PROFILE excludes was refused.
 *
 * A profile's `faults.enabled` list is a promise the runtime must keep: a
 * spacecraft that does not admit a fault must not be injectable with it. Before
 * this diagnostic existed, `getActiveFaultSelection()` (`channelResolver.ts`) had
 * zero consumers, so an excluded fault resolved exactly as it did with no
 * profile at all — the profile format was parsed, validated, and inert.
 *
 * Stability contract: `code` is a stable machine token (what a caller branches
 * on); `message` is human text an operator can read. Both NAME the fault the
 * profile excluded — a refusal must never be confused with "unknown fault"
 * (`declaredFaultType`) or with the safe fallback substitution.
 */
export interface FaultNotSelectedProblem {
  readonly code: 'fault/not-selected';
  readonly message: string;
  /** The normalized fault the runtime was asked to inject. */
  readonly fault: SupportedFaultType;
  /** The profile's admitted fault set, in profile order. */
  readonly enabled: readonly SupportedFaultType[];
}

/**
 * True when the ACTIVE profile excludes `fault`. Null selection (no profile
 * loaded) is today's full fault set (`channelResolver.ts:75-85`), so it never
 * refuses — the gate is a no-op under bundled resolution, which is what makes it
 * a bug fix rather than a behaviour change for the default build.
 */
function isFaultExcludedByActiveProfile(fault: SupportedFaultType): boolean {
  const selection = getActiveFaultSelection();
  return selection !== null && !selection.enabled.includes(fault);
}

/** Build the named diagnostic for an excluded fault (stable shape, fresh copy). */
function notSelectedProblem(
  fault: SupportedFaultType,
  selection: NonNullable<ReturnType<typeof getActiveFaultSelection>>,
): FaultNotSelectedProblem {
  return {
    code: 'fault/not-selected',
    message: `Fault ${fault} is not enabled by the active spacecraft profile (enabled: ${selection.enabled.join(', ')}). Refusing to inject it.`,
    fault,
    enabled: [...selection.enabled],
  };
}

/**
 * G2 D1-enforcement: the shared refusal check for BOTH fault-entry points —
 * `resolveScenarioFault` below and the instructor inject path
 * (`MultiplayerRoomModal.injectRemote`). Returns null when the injection may
 * proceed (no profile, or the fault is admitted); returns the named problem when
 * the active profile excludes it. Callers REPORT the problem; they must never
 * silently drop the injection or swap in `DEFAULT_FALLBACK_FAULT`, because a
 * substitution is indistinguishable from a data bug on the operator's screen.
 */
export function faultSelectionProblem(
  faultType: unknown,
): FaultNotSelectedProblem | null {
  const fault = normalizeFaultType(faultType);
  if (!fault) return null; // unknown faults are not the profile gate's business
  const selection = getActiveFaultSelection();
  if (selection === null || selection.enabled.includes(fault)) return null;
  return notSelectedProblem(fault, selection);
}

/** Result of the scenario → fault decision consumed by useSatelliteState. */
export interface ScenarioFaultResolution {
  /** Fault to pass to twin.injectFault() when the injection is allowed, or the
   *  fault that WAS refused when `problem` is set. Never used to inject then. */
  fault: SupportedFaultType;
  /** Finite numeric and boolean parameters from the authored inject block (fresh copy). */
  injectParams: InjectParams;
  /** Intensity for the injection: scenario-explicit `injectParams.intensity`
   *  (sanitized) wins, else the active profile's `faults.defaults[fault]`,
   *  else the neutral 1.0. */
  intensity: number;
  /** True when the scenario's authored faultType was honored. */
  usedAuthoredFault: boolean;
  /** Present only when a declared fault_type existed but was NOT honored (drives the warning toast). */
  declaredFaultType?: string;
  /** Present only when the active profile EXCLUDES the resolved fault: the
   *  injection must not happen, and the caller reports this diagnostic. */
  problem?: FaultNotSelectedProblem;
}

/**
 * Pure decision for which fault a scenario should inject:
 *   1. authored scenario with a supported faultType → that fault;
 *   2. known library id → its hardcoded mapping (preserved fallback);
 *   3. anything else (unsupported declaration included) → safe default fallback.
 *
 * Intensity (G2): scenario-explicit `injectParams.intensity` wins; when the
 * scenario declares none, the active profile's `faults.defaults[resolvedFault]`
 * applies (on EVERY branch — the profile governs the spacecraft, like the
 * refusal gate below), else the neutral 1.0. See `resolveScenarioIntensity`.
 *
 * G2 D1-enforcement (`docs/g2-fault-contribution-spec.md` §2): when an active
 * profile's `faults.enabled` excludes the resolved fault, the resolution carries
 * `problem: fault/not-selected` and the caller MUST NOT inject. The resolution
 * still answers WHICH fault was refused (not the fallback) so the diagnostic can
 * name it; refusing is the whole point — a scenario whose fault the customer's
 * spacecraft does not admit is not a runnable exercise.
 */
export function resolveScenarioFault(
  sc: Pick<FDIRScenario, 'id' | 'faultType' | 'injectParams'>
): ScenarioFaultResolution {
  const authored = normalizeFaultType(sc.faultType);
  if (authored) {
    const problem = faultSelectionProblem(authored);
    if (problem) {
      return {
        fault: authored,
        injectParams: normalizeInjectParams(sc.injectParams, authored),
        intensity: resolveScenarioIntensity(authored, sc.injectParams),
        usedAuthoredFault: true,
        problem,
      };
    }
    return {
      fault: authored,
      injectParams: normalizeInjectParams(sc.injectParams, authored),
      intensity: resolveScenarioIntensity(authored, sc.injectParams),
      usedAuthoredFault: true,
    };
  }
  const declared =
    typeof sc.faultType === 'string' && sc.faultType.trim() !== '' ? sc.faultType : undefined;
  // K2-04: the library/fallback fault still gates the parameter copy. Declaring an
  // unsupported fault type is not a licence to pass arbitrary keys through.
  const fault = LIBRARY_SCENARIO_FAULTS[sc.id] ?? DEFAULT_FALLBACK_FAULT;
  // The gate applies to the fault that WOULD be injected, whichever branch chose
  // it. A library pack whose hardcoded fault the profile excludes is refused the
  // same way an authored declaration is — the profile governs the spacecraft,
  // not the shape of the scenario document.
  const problem = faultSelectionProblem(fault);
  return {
    fault,
    injectParams: normalizeInjectParams(sc.injectParams, fault),
    // G2: the library/fallback branch used to hardcode the neutral 1.0 and drop
    // any authored `injectParams.intensity` on the floor. An explicit intensity
    // the caller carried (e.g. a legacy caller that set injectParams without
    // faultType) still wins; absent that, the profile default for the RESOLVED
    // fault applies — the same precedence as the authored branch.
    intensity: resolveScenarioIntensity(fault, sc.injectParams),
    usedAuthoredFault: false,
    ...(declared ? { declaredFaultType: declared } : {}),
    ...(problem ? { problem } : {}),
  };
}
