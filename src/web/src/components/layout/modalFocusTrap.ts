/**
 * W59 — focus-trap math extracted out of Modal.tsx.
 *
 * WHY THIS FILE EXISTS: Modal.tsx is a `.tsx` component module, and
 * `react/only-export-components` (Fast Refresh) requires a component module to
 * export ONLY components. The two trap helpers below are plain pure functions
 * over DOM nodes — no React, no JSX, no component state — so keeping them in
 * the component file bought nothing and cost a Fast Refresh warning on every
 * edit of the dialog markup (Vite then falls back to a full reload for that
 * module instead of a hot patch).
 *
 * Splitting them here makes the trap arithmetic importable — and unit-testable —
 * without dragging the dialog component in. Nothing about the behaviour
 * changed: the code below is the byte-for-byte body that used to live between
 * the `FOCUSABLE_SELECTOR` constant and the `dialogStack` declaration in
 * Modal.tsx, comments included.
 *
 * These helpers ARE DOM-touching, but only in the sense that they READ the DOM
 * (`querySelectorAll`, `contains`, `instanceof Node`). They never touch a
 * global: the container/active element are always passed in by the caller, so
 * the module stays a pure `.ts` leaf with no React dependency and no import
 * cycle back to Modal.tsx. That is exactly why they can leave the `.tsx`.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]:not([tabindex="-1"])',
].join(', ');

/** W59 (moved with queryFocusable): the production visibility predicate —
 *  exported so Modal.tsx can keep using it as the default for its mount-once
 *  listener without re-declaring it here. */
export const DEFAULT_VISIBLE = (el: HTMLElement): boolean => el.getClientRects().length > 0;

/** Focusable, actually-visible descendants (getClientRects filters
 *  display:none tab panels; hidden elements cannot take focus). The predicate is
 *  injectable because jsdom never lays out — its getClientRects is always empty,
 *  so a suite that mounts this component injects `() => true` instead of
 *  polyfilling layout. */
export function queryFocusable(
  container: HTMLElement,
  isVisible: (el: HTMLElement) => boolean = DEFAULT_VISIBLE,
): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getAttribute('tabindex') !== '-1' && isVisible(el),
  );
}

/** Pure wrap decision, exported so the trap logic is testable without layout:
 *  given the container, its focusables and the active element, return the element
 *  that should receive focus for a Tab keypress — or null when no intervention
 *  is needed (focus lies mid-list, or there is nothing focusable to trap). */
export function tabWrapTarget(
  container: HTMLElement,
  focusables: HTMLElement[],
  active: Node | null,
  shiftKey: boolean,
): HTMLElement | null {
  if (focusables.length === 0) return null; // nothing focusable — do not trap
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const inside = active instanceof Node && active !== container && container.contains(active);
  if (!inside) return shiftKey ? last : first;
  if (!shiftKey && active === last) return first;
  if (shiftKey && active === first) return last;
  return null;
}