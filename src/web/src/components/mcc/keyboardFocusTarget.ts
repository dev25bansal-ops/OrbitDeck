/**
 * W59 — the D-40 keyboard-focus resolution rule extracted out of
 * WindowManagerShell.tsx.
 *
 * WHY THIS FILE EXISTS: `windowIdFromNode` and `keyboardTargetId` are the two
 * halves of one rule — "which window does this keyboard action act on" — and
 * both are PURE functions of (WindowState[], Element | null, string | undefined).
 * Neither renders, neither holds state. Exported from the shell's `.tsx` they
 * tripped `react/only-export-components`, and that rule has a real runtime cost
 * here: with a non-component export present, Vite's Fast Refresh gives up on the
 * module entirely, so every tweak to the desktop shell or the taskbar popover
 * full-reloaded the whole console chunk instead of hot-swapping it.
 *
 * `liveWindowId` — the third step of the same rule, the "is this id actionable
 * at all" gate — moves with them. It is NOT exported (it never was), but
 * splitting a three-function rule across two files would leave the reader
 * assembling the D-40 contract from two modules, so the module boundary follows
 * the RULE rather than the export list.
 *
 * The DOM is READ here (`closest('[data-window-id]')`, `getAttribute`) but never
 * mutated, and every node is passed in by the caller — no globals, no document
 * lookup — which is why this is a plain `.ts` leaf with no React import and no
 * cycle back to the shell.
 *
 * Both exported symbols are re-exported from WindowManagerShell.tsx because
 * `WindowManagerShell.test.ts` imports them from './WindowManagerShell'.
 */
import type { WindowState } from '../../state/windowManager';
import { topmostWindowId } from './windowUiMath';

/** D-40: an id is actionable for the keyboard WM only while it names a window
 *  that is open AND visible on this desk (a minimized one lives in the taskbar
 *  strip; a stale `focusedId` from a legacy payload names nothing at all). */
export function liveWindowId(
  windows: readonly WindowState[],
  id: string | null | undefined,
): string | null {
  if (id === null || id === undefined) return null;
  return windows.some((w) => w.id === id && !w.minimized) ? id : null;
}

/** The window a DOM node sits inside, per the frame's own `data-window-id`, or
 *  null when it is outside every frame (shell chrome, desktop, body). */
export function windowIdFromNode(node: Element | null | undefined): string | null {
  const holder = node?.closest('[data-window-id]')?.getAttribute('data-window-id');
  return typeof holder === 'string' && holder !== '' ? holder : null;
}

/**
 * Which window a keyboard WM action acts on (D-40). Resolution order:
 *  1. the store's `focusedId` — the window that was opened / raised / clicked
 *     into last, and the only answer that survives keyboard focus landing on
 *     the taskbar chrome or somewhere outside any frame. Focus arriving by Tab
 *     is fed into it by the shell's `focusin` listener, which is what makes it
 *     safe for this path to come FIRST: a keyboard operator who has tabbed into
 *     a background panel has already updated the record;
 *  2. the `[data-window-id]` ancestor of `document.activeElement` — kept as the
 *     next step for focus the store has not been told about yet (a portal
 *     rendering outside the frame, or a listener wired after the event);
 *  3. `topmostWindowId` — what the store used to be limited to answering.
 * An id is actionable only while it names an open, non-minimized window.
 */
export function keyboardTargetId(
  windows: readonly WindowState[],
  focusedElement: Element | null,
  focusedId: string | undefined,
): string | null {
  const focused = liveWindowId(windows, focusedId);
  if (focused !== null) return focused;
  const holder = liveWindowId(windows, windowIdFromNode(focusedElement));
  if (holder !== null) return holder;
  return topmostWindowId(windows);
}