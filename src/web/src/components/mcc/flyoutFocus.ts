/**
 * Wave 54 (MCC audit, lead-executed after two agent strikes): flyout focus
 * chrome extracted from WindowManagerShell.tsx. Pure DOM helpers so the
 * START/HELP/MOVE flyouts trap Tab like the SPLIT flyout always did.
 */

export const FLYOUT_FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Every tab-reachable element inside the flyout, in DOM order. No
 *  visibility filter: jsdom has no layout (offsetParent is always null) and
 *  the selectors already exclude disabled controls — the flyout DOM only
 *  ever holds visible, enabled inputs. */
export function getFlyoutFocusables(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FLYOUT_FOCUSABLE));
}

/**
 * The element Tab should land on when the flyout is open. `forward` follows
 * the natural Tab direction; reversing wraps to the last focusable. Returns
 * null when the trap has nothing to offer (callers then let the browser
 * proceed).
 */
export function nextFlyoutFocus(
  container: HTMLElement | null,
  forward: boolean
): HTMLElement | null {
  const items = getFlyoutFocusables(container);
  if (items.length === 0) return null;
  const active = document.activeElement as HTMLElement | null;
  const idx = active === null ? -1 : items.indexOf(active);
  if (idx === -1) return forward ? (items[0] as HTMLElement) : (items[items.length - 1] as HTMLElement);
  if (forward) {
    // On the last item, forward-Tab wraps to the first (trap, never escape).
    return idx >= items.length - 1 ? (items[0] as HTMLElement) : (items[idx + 1] as HTMLElement);
  }
  return idx <= 0 ? (items[items.length - 1] as HTMLElement) : (items[idx - 1] as HTMLElement);
}