/**
 * ENH-10 continuation / ADV-01: the flight-qualified telecommand vocabulary.
 *
 * Single-sourced here for the consumers that author/select commands — the
 * debrief's branch editor, the AI co-pilot's tool schema, and the room uplink
 * picker all import this list, so THEY cannot drift from one another.
 *
 * Honest scope note: the physics engine's executeCommand switch accepts a
 * SUPERSET of this list (it additionally handles EPS_ENABLE/DISABLE_
 * EMERGENCY_SHEDDING aliases, EPS_RESTORE_PAYLOAD_POWER, ADCS_SWITCH_
 * SECONDARY_STAR_TRACKER and SET_ATTITUDE_MODE — legacy/FOD-rulebook paths).
 * Commands in that superset can appear in a recorded mission journal; the
 * debrief branch editor deliberately offers only the flight-qualified
 * vocabulary above.
 */
export const FLIGHT_COMMANDS = [
  'ADCS_SWITCH_WHEEL_SPARE',
  'ADCS_ENTER_SAFE_HOLD',
  'EPS_ISOLATE_BATTERY_CELL',
  'EPS_SHED_NONESSENTIAL_LOADS',
  'PROPULSION_PURGE_VALVE',
  'ADCS_RESET_STAR_TRACKER',
  'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
] as const;

export type FlightCommand = (typeof FLIGHT_COMMANDS)[number];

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
};
