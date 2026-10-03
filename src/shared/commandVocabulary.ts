/**
 * ENH-10 continuation / ADV-01: the flight-qualified telecommand vocabulary.
 *
 * Single-sourced here for the consumers that author/select commands — the
 * debrief's branch editor, the AI co-pilot's tool schema, and the room uplink
 * picker all import this list, so THEY cannot drift from one another.
 *
 * Honest scope note: the physics engine's executeCommand switch accepts a
 * SUPERSET of this list (it additionally handles EPS_ENABLE/DISABLE_
 * EMERGENCY_SHEDDING aliases, EPS_RESTORE_PAYLOAD_POWER and SET_ATTITUDE_MODE
 * — legacy/FOD-rulebook paths). Commands in that superset can appear in a
 * recorded mission journal; the debrief branch editor deliberately offers
 * only the flight-qualified vocabulary above.
 *
 * B06 (A07 MAJOR-1, 2026-09-19): ADCS_SWITCH_SECONDARY_STAR_TRACKER was
 * PROMOTED into this list. It is genuinely flight-qualified — the physics
 * engine handles it, FOD-ADCS-02 names it as the immediate action for star
 * tracker lock loss, scenario ADCS-ST-003 scripts it — and the server's
 * trainee RBAC whitelist (TRAINEE_ALLOWED_COMMANDS below) already permits it.
 * Leaving it out made the whitelist unrepresentable in the shared type and
 * hid a trainee-permitted command from every client surface. The vocabulary
 * is now 7+1 = 8 commands; the +1 carries a voice phrase so the keyboard,
 * voice and terminal surfaces stay in lockstep.
 */
export const FLIGHT_COMMANDS = [
  'ADCS_SWITCH_WHEEL_SPARE',
  'ADCS_ENTER_SAFE_HOLD',
  'EPS_ISOLATE_BATTERY_CELL',
  'EPS_SHED_NONESSENTIAL_LOADS',
  'PROPULSION_PURGE_VALVE',
  'ADCS_RESET_STAR_TRACKER',
  'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
  'ADCS_SWITCH_SECONDARY_STAR_TRACKER',
] as const;

export type FlightCommand = (typeof FLIGHT_COMMANDS)[number];

export const ENGINE_ONLY_COMMANDS = [
  'EPS_ENABLE_EMERGENCY_SHEDDING',
  'EPS_DISABLE_EMERGENCY_SHEDDING',
  'EPS_RESTORE_PAYLOAD_POWER',
  'SET_ATTITUDE_MODE',
] as const;

export const ACCEPTED_SCENARIO_COMMANDS = [
  ...FLIGHT_COMMANDS,
  ...ENGINE_ONLY_COMMANDS,
] as const;

/**
 * B06 (A07 MAJOR-1): the trainee telecommand whitelist — SINGLE SOURCE OF
 * TRUTH for both the server RBAC gate (src/server/src/server.ts imports
 * this exact list for telecommand_uplink) and the client surfaces (the TCC
 * console, quick-uplink buttons and completions filter to it on a trainee
 * seat). Every entry MUST be a member of FLIGHT_COMMANDS (asserted by the
 * shared-invariants test suite). ADCS_SWITCH_WHEEL_SPARE is critical —
 * instructor only, deliberately absent from this list.
 */
export const TRAINEE_ALLOWED_COMMANDS: readonly FlightCommand[] = [
  'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
  'ADCS_SWITCH_SECONDARY_STAR_TRACKER',
];

/**
 * ADV-03: spoken forms per flight command — the push-to-talk recognition
 * grammar. Single-sourced next to the commands so the voice surface cannot
 * drift from the keyboard surface. Each entry lists the phrases a speaker
 * may say (natural spoken forms; acoustic letter-spelling forms for the
 * subsystem prefixes). Recognition matches ONLY these phrases (plus fuzzy
 * variants within edit distance 2) — the raw ENUM names are not phrases.
 */
export const VOICE_COMMAND_PHRASES: Record<FlightCommand, readonly string[]> = {
  ADCS_SWITCH_WHEEL_SPARE: ['switch to spare wheel', 'switch wheel spare', 'activate spare wheel', 'A D C S switch wheel spare'],
  ADCS_ENTER_SAFE_HOLD: ['enter safe hold', 'safe hold', 'A D C S enter safe hold'],
  EPS_ISOLATE_BATTERY_CELL: ['isolate battery cell', 'bypass battery cell', 'E P S isolate battery cell'],
  EPS_SHED_NONESSENTIAL_LOADS: ['shed non essential loads', 'shed loads', 'E P S shed non essential loads'],
  PROPULSION_PURGE_VALVE: ['purge valve', 'purge the valve', 'propulsion purge valve'],
  ADCS_RESET_STAR_TRACKER: ['reset star tracker', 'A D C S reset star tracker'],
  TELEMETRY_QUERY_ADCS_SUBSYSTEM: ['telemetry query', 'query telemetry', 'telemetry query A D C S'],
  ADCS_SWITCH_SECONDARY_STAR_TRACKER: ['switch to secondary star tracker', 'switch star tracker two', 'designate secondary star tracker', 'A D C S switch secondary star tracker'],
};
