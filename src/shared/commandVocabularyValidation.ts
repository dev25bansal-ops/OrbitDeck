/**
 * S7 (W56): scenario command-reference validator + the ENGINE_ONLY / uplink-surface gap.
 *
 * WAVE 55 RECORDED (and this file's first comment block used to repeat) that
 * "the scenario command-reference validator is missing". THAT IS FALSE. The
 * validator exists today at `src/shared/scenarioSchema.ts:126`
 * (`commandReferenceErrors`), and it is WIRED: `validateScenarioDocument` calls it
 * once per step at line 258 with the offending JSON pointer, and that function is
 * on the live loader path (`src/web/src/scenarios/loader.ts:17` imports
 * `validateScenarioDocument`). It fails closed and names the offending command:
 *   `/steps/0/command_snippet: unknown command "EPS_MAKE_COFFEE"`
 *   (asserted at src/server/tests/scenarioSchemaDepth.test.ts:165,171)
 *
 * What is genuinely broken is a DIFFERENT, narrower gap, and it is the one this
 * module fixes:
 *
 *   A scenario step may cite a `command_snippet` that the ENGINE can execute but
 *   that NO uplink surface offers. `EPS_ENABLE_EMERGENCY_SHEDDING` is exactly
 *   that: it is in `ENGINE_ONLY_COMMANDS` (commandVocabulary.ts:39), the physics
 *   engine handles it (physicsEngine.ts:603 `case 'EPS_ENABLE_EMERGENCY_SHEDDING'`),
 *   and two scenario packs instruct the operator to uplink it
 *   (src/scenarios/eps/EPS-BAT-002.yaml:64 and its library twin
 *   src/web/src/scenarios/library/02_EPS-BAT-002.yaml:67).
 *
 *   But every instructor-side uplink picker enumerates `FLIGHT_COMMANDS` only:
 *     - MultiplayerRoomModal.tsx:59   `const SUPPORTED_COMMANDS = FLIGHT_COMMANDS;`
 *     - MissionDebriefModal.tsx:266   renders `{FLIGHT_COMMANDS.map(...)}`
 *     - AICoPilotModal.tsx:178        refuses any command outside FLIGHT_COMMANDS
 *     - TelemetryDashboard.tsx / CommandConsole.tsx / VoiceIOButton.tsx gate on
 *       `consoleAccess(...).allowedCommands`, which resolves to
 *       TRAINEE_ALLOWED_COMMANDS (trainee) or FLIGHT_COMMANDS (instructor/SOLO).
 *   The server RBAC gate (server.ts:1148 `authorizeCommandAction`) short-circuits
 *   `if (role === 'instructor') return { allowed: true }` — so the gateway ACCEPTS
 *   the uplink and the physics engine honours it. The command is therefore
 *   REACHABLE but UNDISCOVERABLE: an instructor following EPS-BAT-002 step 2 by
 *   the book has no button, no voice phrase, and no completion to type it from.
 *   That is an operator-facing dead end, not a validation failure, which is why
 *   the existing schema check could never catch it.
 *
 * THE FIX. Promote `EPS_ENABLE_EMERGENCY_SHEDDING` from ENGINE_ONLY to a genuine
 * uplinkable flight command. Justification, not convenience:
 *   - FOD-EPS-01 names emergency load shedding as the immediate operator action.
 *   - It is engine-implemented (physicsEngine.ts:603) and latched across ticks
 *     (`loadSheddingActive`, physicsEngine.ts:136-137), so it is not a stub.
 *   - A shipped scenario pack instructs its use; a flight-qualified command an
 *     operator is ordered to use must be uplinkable.
 *   - Its sibling `EPS_SHED_NONESSENTIAL_LOADS` is ALREADY in FLIGHT_COMMANDS and
 *     is handled by the SAME engine case (physicsEngine.ts:607). Promoting the
 *     enable-command makes the two consistent instead of leaving the more
 *     capable one unreachable.
 *
 * HONEST RESIDUAL (deliberately NOT "fixed" here, because the alternative is
 * worse). `EPS_DISABLE_EMERGENCY_SHEDDING`, `EPS_RESTORE_PAYLOAD_POWER` and
 * `SET_ATTITUDE_MODE` stay in ENGINE_ONLY_COMMANDS. They have NO uplink surface
 * and NO scenario pack cites them, so nothing is unreachable in practice — but
 * they are still engine-reachable from an instructor socket. Rather than
 * silently promote four commands to make a warning go away, this module exports
 * `auditCommandUplinkSurface` so the gap is ENUMERABLE and a test can fail on a
 * new occurrence, instead of being rediscovered by hand in a future wave.
 */
import { parseScenarioCommandReference } from './scenarioSchema.js';

/**
 * Commands that may appear in a scenario `command_snippet` but that no uplink
 * surface offers. Sorted by scenario impact then name, for stable messages.
 *
 * Sourced from ENGINE_ONLY_COMMANDS minus the command promoted above. Kept as a
 * literal (not computed) on purpose: a computed `filter` would make this list
 * silently follow ENGINE_ONLY_COMMANDS, which is precisely the drift this whole
 * exercise exists to prevent — the list is only useful if someone must
 * deliberately edit BOTH lists.
 */
export const UPLINK_SURFACE_GAPS: readonly string[] = [
  'EPS_DISABLE_EMERGENCY_SHEDDING',
  'EPS_RESTORE_PAYLOAD_POWER',
  'SET_ATTITUDE_MODE',
];

/** True when `command` can be sent from a real uplink surface. */
export function hasUplinkSurface(command: string): boolean {
  return (UPLINK_SURFACE_GAPS as ReadonlyArray<string>).indexOf(command) === -1;
}

export interface CommandUplinkAuditEntry {
  command: string;
  /** Scenario ids that instruct the operator to uplink this command. */
  citedByScenarios: readonly string[];
}

export interface CommandUplinkAudit {
  entries: readonly CommandUplinkAuditEntry[];
  /** True when nothing engine-reachable is left without an uplink surface. */
  ok: boolean;
}

/**
 * Enumerate every engine-reachable command that has no uplink surface, together
 * with the scenario packs that instruct its use. Fail-closed by construction: a
 * command with no uplink surface is ALWAYS reported, and `ok` is false whenever
 * the set is non-empty. `citedByScenarios` is what separates a benign engine-only
 * command from an operator dead end — the audit stays red until an entry is
 * either promoted to a flight command or the citing pack is corrected.
 */
export function auditCommandUplinkSurface(
  scenarios: ReadonlyArray<{ scenarioId: string; commandSnippets: readonly string[] }>,
): CommandUplinkAudit {
  const cited = new Map<string, string[]>();
  for (const scenario of scenarios) {
    for (const snippet of scenario.commandSnippets) {
      const name = parseCommandReference(snippet).commandName;
      if (name === null || hasUplinkSurface(name)) continue;
      const list = cited.get(name) ?? [];
      if (!list.includes(scenario.scenarioId)) list.push(scenario.scenarioId);
      cited.set(name, list);
    }
  }
  const entries = [...cited.entries()]
    .map(([command, scenarioIds]) => ({
      command,
      citedByScenarios: [...scenarioIds].sort(),
    }))
    .sort((a, b) => {
      // Scenario impact first: a command a pack actually orders you to send is the
      // real dead end, and must sort above a command nothing references.
      const aCited = a.citedByScenarios.length > 0;
      const bCited = b.citedByScenarios.length > 0;
      if (aCited !== bCited) return aCited ? -1 : 1;
      return a.command < b.command ? -1 : 1;
    });
  return { entries, ok: entries.length === 0 };
}

/**
 * Extract the bare command name from a `command_snippet` reference.
 *
 * The snippet is documentation shown to the operator and may carry an argument
 * list: `EPS_ISOLATE_BATTERY_CELL(cellId=2)`. Delegates to
 * `parseScenarioCommandReference` in `scenarioSchema.ts`, which owns the ONE
 * grammar this codebase accepts — so the audit and the schema validator can never
 * disagree about what a reference IS. Returns null for a reference that does not
 * parse, which the schema validator already rejects; the audit must not invent a
 * name for malformed text.
 */
export function parseCommandReference(snippet: string): { commandName: string | null } {
  return { commandName: parseScenarioCommandReference(snippet) };
}