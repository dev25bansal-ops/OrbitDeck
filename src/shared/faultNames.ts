/**
 * ENH-10: single source of truth for the digital-twin fault vocabulary.
 *
 * Previously allowlisted in three places that could (and did) drift:
 *   - web:  src/web/src/scenarios/faultRouting.ts (SUPPORTED_FAULT_TYPES)
 *   - web:  src/web/src/sim/physicsEngine.ts (injectFault/healthPenaltyForFault switch)
 *   - server: src/server/src/server.ts (LIBRARY_SCENARIO_FAULTS)
 *
 * K6R-11 - what ACTUALLY imports HERE, established by grepping the tree. The
 * old header claimed the server sources an `InjectAnomalySchema` zod enum from
 * this file. It does not:
 *  - faultRouting.ts re-exports and compiles against every constant below.
 *  - server.ts:45 imports LIBRARY_SCENARIO_FAULTS ONLY. `InjectAnomalySchema`
 *    (server.ts:1089) is a RELAY schema that deliberately validates STRUCTURE,
 *    not vocabulary - `faultType` is z.string().min(1).max(64)
 *    .regex(/^[A-Z0-9_]+$/) - because an instructor may inject faults the twin
 *    does not model yet and the twin no-ops them (SRV-L9, server.ts:1095-1098).
 *    That server comment contradicts the old header and is the authority.
 *  - physicsEngine.ts imports nothing from here either: its injectFault /
 *    healthPenaltyForFault switch matches raw fault strings.
 * So "both sides import from HERE, drift is a compile error" holds for the WEB
 * compile paths only. Do not read this header as a two-sided guarantee.
 */

/** The exact fault strings SatelliteDigitalTwin has physics effects for. */
export const SUPPORTED_FAULT_TYPES = [
  'RW2_BEARING_DEGRADATION',
  'BATTERY_CELL2_THERMAL_RUNAWAY',
  'STAR_TRACKER_LOCK_LOSS',
  'PROPULSION_OVERPRESSURE',
  'COMMS_LINK_LOSS',
  'POWER_RAIL_FAILURE',
  'SENSOR_RAIL_DROPOUT',
] as const;

export type SupportedFaultType = (typeof SUPPORTED_FAULT_TYPES)[number];

/** Safe fallback when a scenario declares nothing usable. */
export const DEFAULT_FALLBACK_FAULT: SupportedFaultType = 'RW2_BEARING_DEGRADATION';

/**
 * Library scenario id → fault mapping (library YAMLs keep this as fallback).
 *
 * One entry per RUNTIME pack under src/web/src/scenarios/library/. This map is
 * load-bearing beyond the fault fallback: the server derives its room
 * `ALLOWED_SCENARIOS` allowlist from these keys (src/server/src/server.ts), so a
 * shipped pack with no entry here cannot be selected when a room is created.
 * Pinned against the compiled library by
 * tests/unit/scenarioLoader.test.ts > "library scenarios carry their authored
 * fault through the supported set".
 */
export const LIBRARY_SCENARIO_FAULTS: Record<string, SupportedFaultType> = {
  'SCN-ADCS-01': 'RW2_BEARING_DEGRADATION',
  'SCN-EPS-02': 'BATTERY_CELL2_THERMAL_RUNAWAY',
  'SCN-ADCS-03': 'STAR_TRACKER_LOCK_LOSS',
  'SCN-PROP-04': 'PROPULSION_OVERPRESSURE',
  'SCN-EPS-05': 'BATTERY_CELL2_THERMAL_RUNAWAY',
  'SCN-ADCS-06': 'RW2_BEARING_DEGRADATION',
  'SCN-PROP-07': 'PROPULSION_OVERPRESSURE',
  'SCN-ADCS-08': 'STAR_TRACKER_LOCK_LOSS',
  'SCN-EPS-09': 'BATTERY_CELL2_THERMAL_RUNAWAY',
  'SCN-ADCS-10': 'RW2_BEARING_DEGRADATION',
};

/**
 * Authored YAML may use either the exact twin fault strings or the friendlier
 * FDIR design names; normalize (trim + case-insensitive) through this alias
 * table. Unknown values return null → caller warns and falls back safely.
 */
const FAULT_TYPE_ALIASES: Record<string, SupportedFaultType> = {
  RW2_BEARING_DEGRADATION: 'RW2_BEARING_DEGRADATION',
  BAT_CELL2_THERMAL_RUNAWAY: 'BATTERY_CELL2_THERMAL_RUNAWAY',
  BATTERY_CELL2_THERMAL_RUNAWAY: 'BATTERY_CELL2_THERMAL_RUNAWAY',
  STAR_TRACKER_BLIND: 'STAR_TRACKER_LOCK_LOSS',
  STAR_TRACKER_LOCK_LOSS: 'STAR_TRACKER_LOCK_LOSS',
  PROP_TANK_LEAK: 'PROPULSION_OVERPRESSURE',
  PROPULSION_OVERPRESSURE: 'PROPULSION_OVERPRESSURE',
  // The physical fault names used by the canonical library YAMLs.
  FRICTION_RAMP: 'RW2_BEARING_DEGRADATION',
  EXOTHERMIC_THERMAL_RUNAWAY: 'BATTERY_CELL2_THERMAL_RUNAWAY',
  SEU_RADIATION_BIT_FLIP: 'STAR_TRACKER_LOCK_LOSS',
  THERMAL_OVERPRESSURE_RAMP: 'PROPULSION_OVERPRESSURE',
  // G2: contributed fault. Carrier/transponder loss aliases map onto the one
  // engine arm; the alias table is keyed by the exact string normalizeFaultType
  // upper-cases, so a missing entry here would reject a profile the fault type
  // list itself accepts (the divergence the G2 gate suite caught).
  COMMS_LINK_LOSS: 'COMMS_LINK_LOSS',
  CARRIER_LOCK_LOSS: 'COMMS_LINK_LOSS',
  TRANSPONDER_FAILURE: 'COMMS_LINK_LOSS',
  // G2 second contributed fault: bus/rail electrical failures.
  POWER_RAIL_FAILURE: 'POWER_RAIL_FAILURE',
  RAIL_FAILURE: 'POWER_RAIL_FAILURE',
  BUS_UNDERVOLTAGE: 'POWER_RAIL_FAILURE',
  // G2 third contributed fault: a SENSOR's supply rail, not the main bus — the
  // sensor goes dark while the rest of the bus stays healthy. Kept distinct from
  // POWER_RAIL_FAILURE above precisely because the two read differently to the
  // operator (one bus channel moves vs one sensor channel dies). Aliases are the
  // names a customer FMECA row actually uses for this mode.
  SENSOR_RAIL_DROPOUT: 'SENSOR_RAIL_DROPOUT',
  SENSOR_POWER_LOSS: 'SENSOR_RAIL_DROPOUT',
  THERMISTOR_RAIL_LOSS: 'SENSOR_RAIL_DROPOUT',
};

export function normalizeFaultType(raw: unknown): SupportedFaultType | null {
  if (typeof raw !== 'string') return null;
  return FAULT_TYPE_ALIASES[raw.trim().toUpperCase()] ?? null;
}
