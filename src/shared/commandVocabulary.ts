/**
 * ENH-10 continuation / ADV-01: the flight-qualified telecommand vocabulary.
 *
 * Single-sourced here for the consumers that author/select commands — the
 * debrief's branch editor, the AI co-pilot's tool schema, and the room uplink
 * picker all import this list, so THEY cannot drift from one another.
 *
 * Honest scope note: the physics engine's executeCommand switch accepts a
 * SUPERSET of this list (it additionally handles EPS_DISABLE_EMERGENCY_SHEDDING,
 * EPS_RESTORE_PAYLOAD_POWER and SET_ATTITUDE_MODE — legacy/FOD-rulebook paths).
 * Commands in that superset can appear in a recorded mission journal; the debrief
 * branch editor deliberately offers only the flight-qualified vocabulary above.
 *
 * S7 (W56): "engine accepts it" is NOT the same as "an operator can send it", and
 * treating them as the same produced a real dead end. A command in
 * ENGINE_ONLY_COMMANDS has NO uplink surface at all (every picker enumerates
 * FLIGHT_COMMANDS), so a scenario pack that cites one instructs an operator to do
 * something no button, voice phrase or completion can perform. The engine handles
 * it and the server RBAC gate lets an instructor through, which made the command
 * reachable ONLY by hand-crafting a socket event — reachable, but undiscoverable,
 * and therefore invisible to the schema validator (the reference was always valid).
 * `commandVocabularyValidation.ts` now audits exactly this gap and fails on a new
 * occurrence; EPS_ENABLE_EMERGENCY_SHEDDING was promoted out of it below because
 * two shipped packs order its use.
 *
 * B06 (A07 MAJOR-1, 2026-09-19): ADCS_SWITCH_SECONDARY_STAR_TRACKER was
 * PROMOTED into this list. It is genuinely flight-qualified — the physics
 * engine handles it, FOD-ADCS-02 names it as the immediate action for star
 * tracker lock loss, scenario ADCS-ST-003 scripts it — and the server's
 * trainee RBAC whitelist (TRAINEE_ALLOWED_COMMANDS below) already permits it.
 * Leaving it out made the whitelist unrepresentable in the shared type and
 * hid a trainee-permitted command from every client surface. The vocabulary
 * is the flight-qualified set below — this B06 entry plus the S7 (W56)
 * promotion of EPS_ENABLE_EMERGENCY_SHEDDING; every promoted entry carries
 * a voice phrase so the keyboard, voice and terminal surfaces stay in
 * lockstep. (commandVocabularyDepth.test.ts pins the count.)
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
  // S7 (W56): PROMOTED from ENGINE_ONLY_COMMANDS. It was cited as a step's
  // `command_snippet` by src/scenarios/eps/EPS-BAT-002.yaml:64 (and the library
  // twin 02_EPS-BAT-002.yaml:67), the engine implements it
  // (physicsEngine.ts:603, latched via `loadSheddingActive`), and FOD-EPS-01 names
  // it as the immediate operator action — yet NO uplink surface offered it: the
  // room picker, debrief branch editor, AI co-pilot and the console/voice/dashboard
  // gates all enumerate FLIGHT_COMMANDS only. An instructor following the pack
  // had no button, no voice phrase and no completion: a dead end the schema
  // validator could never catch, because the command was always VALID — it was
  // merely unreachable. Its sibling EPS_SHED_NONESSENTIAL_LOADS is already in this
  // list and is handled by the SAME engine case (physicsEngine.ts:607), so leaving
  // the more capable enable-command engine-only was inconsistent.
  // NOT added to TRAINEE_ALLOWED_COMMANDS: shedding is a major EPS action, and the
  // server RBAC gate (server.ts:1148) keeps it instructor-only.
  'EPS_ENABLE_EMERGENCY_SHEDDING',
  // G2: the first CONTRIBUTED fault's recovery command. COMMS_LINK_LOSS (a
  // TT&C carrier-lock loss) is recovered by commanding the transmitter to
  // re-acquire. A separate command — not EPS_* or ADCS_* — so the operator's
  // procedure names the subsystem they are actually working, and the G2
  // registry's recoveryCommands entry is honest about which arm it reaches.
  'COMMS_REACQUIRE_SIGNAL',
  // G2 second contributed fault's recovery command. Instructor-only (absent from
  // TRAINEE_ALLOWED_COMMANDS) by the EPS_ENABLE_EMERGENCY_SHEDDING precedent:
  // restoring a failed bus segment is a significant EPS action.
  'EPS_RESTORE_BUS_SEGMENT',
  // G2 third contributed fault's recovery command. Instructor-only (absent from
  // TRAINEE_ALLOWED_COMMANDS) — same EPS precedent as EPS_RESTORE_BUS_SEGMENT:
  // re-energising a sensor rail is a significant electrical action. Named for
  // the SENSOR rail, not the bus, so the procedure distinguishes the two faults.
  'EPS_CYCLE_SENSOR_RAIL',
] as const;

export type FlightCommand = (typeof FLIGHT_COMMANDS)[number];

export const ENGINE_ONLY_COMMANDS = [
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
  // G2: re-acquire is the trainee's own recovery action for a TT&C carrier
  // loss — the procedure being rehearsed IS the operator bringing the link
  // back, so gating it instructor-only would make the fault unrehearsable.
  'COMMS_REACQUIRE_SIGNAL',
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
  COMMS_REACQUIRE_SIGNAL: ['reacquire signal', 're acquire signal', 'reacquire carrier', 'comms reacquire signal'],
  EPS_RESTORE_BUS_SEGMENT: ['restore bus segment', 'restore the bus', 'E P S restore bus segment'],
  EPS_CYCLE_SENSOR_RAIL: ['cycle sensor rail', 'cycle the sensor rail', 'E P S cycle sensor rail'],
  // S7 (W56): the voice phrase for the command promoted above. Without this the
  // push-to-talk grammar would have had NO way to reach a command the room picker
  // and console now offer — the exact half-wired state this promotion exists to
  // close. Present on every FlightCommand by the Record type, which is what
  // guarantees the voice surface cannot silently fall behind the keyboard one.
  EPS_ENABLE_EMERGENCY_SHEDDING: ['enable emergency shedding', 'emergency load shedding', 'shed power', 'E P S enable emergency shedding'],
};
