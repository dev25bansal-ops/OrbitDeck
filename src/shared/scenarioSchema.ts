/**
 * ENH-10: single source of truth for the scenario DSL schema vocabulary.
 *
 * Previously the required-field lists, subsystem/phase/difficulty enums, and
 * the SCN-id pattern were hand-copied in TWO validators:
 *   - web:    src/web/src/scenarios/loader.ts (validateScenarioAgainstSchema)
 *   - server: src/server/src/server.ts (validateScenarioPack — the ENH-04 mirror)
 *
 * Both now compose their validators from THESE constants, so a schema change is
 * a single edit (a drift becomes a compile error on the side that forgot).
 */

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
export const SCENARIO_ID_PATTERN = /^SCN-[A-Z0-9]+-[0-9]{2,}$/i;

export const SCENARIO_ID_PATTERN_HINT = '/scenario_id: must match SCN-<SUBSYSTEM>-<NN> (e.g. SCN-ADCS-01)';
