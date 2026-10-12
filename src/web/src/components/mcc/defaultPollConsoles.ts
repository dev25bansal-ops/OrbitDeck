/**
 * W59 — the default GO/NO-GO poll roster extracted out of GoNoGoPoll.tsx.
 *
 * WHY THIS FILE EXISTS: `DEFAULT_POLL_CONSOLES` is a module-level CONSTANT
 * derived from the single `CONSOLE_POSITIONS` roster (M11 NIT-3 — one source of
 * truth for the six flight consoles). Exported from the component `.tsx`, it
 * tripped `react/only-export-components`, which cost the poll panel its Fast
 * Refresh hot-patch: Vite cannot hot-swap a module that exports a non-component,
 * so every edit to the polling UI forced a full reload of that chunk.
 *
 * A constant export is the cheapest thing in the codebase to relocate, and it is
 * consumed from three suites (`GoNoGoPoll.test.tsx`, `LaunchSequencer.test.tsx`
 * for the production-roster overlap pin) — hence the re-export from the
 * component file, which keeps all of them on their existing import path.
 *
 * `CONSOLE_POSITIONS` already lives in its own `consolePositions.ts`, so this
 * module stays a leaf in the same directory: no import of the component, no
 * cycle, and nothing heavier than a type import crosses the boundary.
 */
import type { PollConsole } from '../../state/pollSequencer';
import { CONSOLE_POSITIONS } from './consolePositions';

/** Default MCC roster used when no `consoles` prop is supplied. Derived from
 *  CONSOLE_POSITIONS (id lower-cased for the poll store's key space, callsign
 *  and role = the position's full console title). Exported name kept stable. */
export const DEFAULT_POLL_CONSOLES: PollConsole[] = CONSOLE_POSITIONS.map((p) => ({
  id: p.id.toLowerCase(),
  callsign: p.callsign,
  role: p.title,
}));