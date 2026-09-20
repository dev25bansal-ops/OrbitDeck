/**
 * Console identity (leaf module).
 *
 * The canonical roster tuple + id union + runtime guard. App.tsx (the shell)
 * needs the type and the ?console= deep-link guard but must not import from
 * components/mcc — the architecture audit flagged exactly that inversion.
 * The full roster DATA (panels, blurbs) stays in components/mcc/
 * consolePositions.ts, which re-exports everything from here so the MCC
 * feature keeps one import site.
 */

/**
 * Canonical roster order (compile-time tuple). Single source of truth for
 * console identity: the ConsolePositionId union, seatOccupancy's SEAT_ORDER
 * and MccWorkspace's tab order all derive from it, so adding a console here
 * is the whole change — the type widens and every consumer follows at
 * compile time instead of via hand-maintained parallel lists.
 */
export const CONSOLE_POSITION_IDS = [
  'FLIGHT',
  'GNC',
  'EPS',
  'TTC',
  'COMMS',
  'SCIENCE',
] as const;

export type ConsolePositionId = (typeof CONSOLE_POSITION_IDS)[number];

/**
 * Runtime guard for the deep-link parser (?console=eps): true only when the
 * string is exactly a roster id (canonical upper-case, case-sensitive —
 * unknown and lower-cased input must fall back to FLIGHT, not be accepted).
 */
export function isConsolePositionId(value: string): value is ConsolePositionId {
  return (CONSOLE_POSITION_IDS as readonly string[]).includes(value);
}
