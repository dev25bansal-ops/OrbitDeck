import React from 'react';

/**
 * FEAT-14 — accessible dialog primitive.
 *
 * Context: the 13 lazily-loaded modals each render their own
 * `fixed inset-0 z-50 …` overlay root (see ModalLayer.tsx) and none of them
 * exposed role="dialog" / aria-modal / an accessible name / focus management.
 * Escape + explicit close buttons already existed centrally in ModalLayer; this
 * primitive adds the missing semantics in ONE place so no modal file has to
 * change structurally.
 *
 * Design constraint — visuals must not change: the wrapper below is an unstyled,
 * zero-size flow div. Every wrapped modal keeps its own fixed-position overlay
 * (fixed children take no space in the flow), so the only thing this element
 * contributes to the accessibility tree and focus order is:
 *   - role="dialog" + aria-modal="true" + aria-labelledby (sr-only title span)
 *   - autofocus of the container (tabIndex={-1}) on open
 *   - a Tab / Shift+Tab focus trap cycling within the dialog
 *   - restore of the previously-focused element on unmount
 *
 * Escape handling intentionally stays in ModalLayer (M-5) — one priority-ordered
 * Escape handler for the whole overlay stack.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(', ');

const DEFAULT_VISIBLE = (el: HTMLElement): boolean => el.getClientRects().length > 0;

/** Focusable, actually-visible descendants (getClientRects filters
 *  display:none tab panels; hidden elements cannot take focus). The predicate is
 *  injectable because jsdom never lays out — its getClientRects is always empty,
 *  so a suite that mounts this component injects `() => true` instead of
 *  polyfilling layout. */
export function queryFocusable(
  container: HTMLElement,
  isVisible: (el: HTMLElement) => boolean = DEFAULT_VISIBLE,
): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible);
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

/** Mounted dialog containers, in mount order; the TOPMOST owns the
 *  document-level Tab listener, so stacked dialogs (AAR + certificate) keep
 *  working: the lower dialog stands down while it is covered. */
const dialogStack: HTMLDivElement[] = [];

export interface ModalProps {
  /** Accessible name for the dialog — mirrors the modal's visible <h2> heading. */
  title: string;
  children: React.ReactNode;
  /** Visibility predicate for the focusable query; defaults to getClientRects.
   *  Exists for test hosts without real layout (jsdom). Constant in production. */
  visibilityFilter?: (el: HTMLElement) => boolean;
}

export const Modal: React.FC<ModalProps> = ({ title, children, visibilityFilter }) => {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();
  // Kept in a ref so the mount-once listeners always read the current predicate
  // without re-running the effect (which would re-steal focus on every change).
  const visibilityRef = React.useRef(visibilityFilter ?? DEFAULT_VISIBLE);
  visibilityRef.current = visibilityFilter ?? DEFAULT_VISIBLE;

  // FEAT-14: autofocus the dialog boundary on open; restore focus to whoever
  // held it before the dialog mounted (e.g. the header button that opened it).
  // Stacked dialogs (AAR + certificate) restore correctly because each captures
  // `previouslyFocused` at its own mount time.
  React.useEffect(() => {
    const container = containerRef.current;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    container?.focus({ preventScroll: true });

    // K4-12: the container's own onKeyDown can only fire while focus is inside
    // the dialog, so an escaped focus (click on the page background, focus reset
    // to <body>) was never trapped. A document-level capture listener catches
    // the Tab BEFORE the browser moves focus and pulls it back into the
    // topmost dialog; in-dialog Tab handling stays with onKeyDown unchanged.
    const onDocumentTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      if (!containerRef.current) return;
      if (dialogStack[dialogStack.length - 1] !== containerRef.current) return;
      const active = document.activeElement;
      const inside = active instanceof Node && containerRef.current.contains(active);
      if (inside) return; // onKeyDown owns the loop; first Tab from the boundary is its case too
      const focusables = queryFocusable(containerRef.current, visibilityRef.current);
      const target = tabWrapTarget(containerRef.current, focusables, active, event.shiftKey);
      if (target) {
        event.preventDefault();
        target.focus();
      }
    };
    document.addEventListener('keydown', onDocumentTab, true);
    // PREPEND, not push: React runs child effects before parent effects, so for
    // a stacked pair (certificate inside AAR) the inner dialog's effect fires
    // FIRST. unshift makes the visually-topmost dialog the stack TOP: [outer,
    // inner] → last element = inner. A plain push would crown the covered
    // dialog and the lifted lower trap would fight the open one.
    if (container) dialogStack.unshift(container);

    return () => {
      document.removeEventListener('keydown', onDocumentTab, true);
      const i = dialogStack.indexOf(container!);
      if (i !== -1) dialogStack.splice(i, 1);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const container = containerRef.current;
    if (!container) return;
    const focusables = queryFocusable(container, visibilityRef.current);
    const target = tabWrapTarget(container, focusables, document.activeElement, event.shiftKey);
    if (target) {
      event.preventDefault();
      target.focus();
    }
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      {/* FEAT-14: visually hidden accessible name — the visible headings live inside
          each lazy modal chunk, which this primitive must not restructure. */}
      <span id={titleId} className="sr-only">
        {title}
      </span>
      {children}
    </div>
  );
};
