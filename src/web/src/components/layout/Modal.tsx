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

/**
 * W59 — the focus-trap math (FOCUSABLE_SELECTOR, DEFAULT_VISIBLE,
 * queryFocusable, tabWrapTarget) now lives in the sibling `modalFocusTrap.ts`.
 *
 * WHY: `react/only-export-components` only permits component exports from a
 * `.tsx` module; two exported pure functions in this file meant every edit to
 * the dialog markup triggered a Fast Refresh full reload of the chunk. The
 * helpers carry no React dependency, so extracting them removes the warning
 * and makes the trap arithmetic unit-testable on its own.
 *
 * W59 CORRECTION: an earlier pass re-exported the two helpers here so
 * `Modal.test.tsx` could keep importing `tabWrapTarget` from './Modal',
 * on the belief that a re-export does not re-trigger the rule. It does — the
 * rule reports the export statement, not the definition — so the re-export
 * silenced nothing. The suite now imports `tabWrapTarget` from
 * `./modalFocusTrap` directly.
 */
import { DEFAULT_VISIBLE, queryFocusable, tabWrapTarget } from './modalFocusTrap';

/** Mounted dialog containers (mount order — used only as a SET of live dialogs).
 *  Which one is visually topmost is computed from DOM order, NOT array position —
 *  see {@link topmostDialog}. */
const dialogStack: HTMLDivElement[] = [];

/**
 * Scroll-lock reference count. Every mounted dialog locks the page scroll; the
 * lock (and the saved inline overflow value) is released only when the LAST
 * dialog closes, so closing the AAR while the certificate is still open does
 * not re-enable background scrolling under the remaining overlay.
 */
let scrollLockCount = 0;
let savedBodyOverflow = '';

function lockBodyScroll(): void {
  if (scrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLockCount += 1;
}

function unlockBodyScroll(): void {
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
  }
}

/**
 * The visually-topmost mounted dialog: the one LAST in document (DOM) order.
 *
 * Every dialog renders its own `fixed inset-0 z-50` overlay, so at equal z-index
 * the browser paints the LATER sibling on top — DOM order, not mount order,
 * decides what is visible. The registry mounts its higher-priority dialog last
 * in DOM order. Lazy chunks can still resolve in a different order, so a
 * late background dialog must not receive the keyboard trap.
 *
 * `compareDocumentPosition` (verified in jsdom) returns PRECEDING when its
 * argument precedes `this`, so `c.compareDocumentPosition(top) & PRECEDING` is
 * true exactly when `top` comes before `c` — i.e. `c` is the later, topmost one.
 */
function topmostDialog(): HTMLDivElement | null {
  let top: HTMLDivElement | null = null;
  for (const c of dialogStack) {
    if (top === null || (c.compareDocumentPosition(top) & Node.DOCUMENT_POSITION_PRECEDING)) {
      top = c;
    }
  }
  return top;
}

export interface ModalProps {
  /** Accessible name for the dialog — mirrors the modal's visible <h2> heading. */
  title: string;
  children: React.ReactNode;
  /** Visibility predicate for the focusable query; defaults to getClientRects.
   *  Exists for test hosts without real layout (jsdom). Constant in production. */
  visibilityFilter?: (el: HTMLElement) => boolean;
  /** Close callback for backdrop (self-click) dismissal. When omitted, backdrop
   *  clicks do not dismiss — the shared shell has no close of its own to call. */
  onClose?: () => void;
}

export const Modal: React.FC<ModalProps> = ({ title, children, visibilityFilter, onClose }) => {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();
  // Kept in a ref so the mount-once listeners always read the current predicate
  // without re-running the effect (which would re-steal focus on every change).
  const visibilityRef = React.useRef(visibilityFilter ?? DEFAULT_VISIBLE);
  // W59 (react/refs): was `visibilityRef.current = visibilityFilter ?? DEFAULT_VISIBLE;`
  // inline during render.
  //
  // WHY THIS WAS A REAL BUG, not a nit. The value written during render is only
  // guaranteed to be visible to the mount-once effect if the render COMMITS. React
  // may render a component and throw the result away — a render that is
  // interrupted by a higher-priority update, or run twice under StrictMode — and a
  // ref mutation is a side effect on the live instance that is NOT rolled back with
  // the discarded render. This write is safe only if it is idempotent with what
  // render left behind, and it is not: `visibilityFilter` is a test-host prop whose
  // identity changes between renders in Modal.test.tsx. A discarded pass could
  // commit a predicate the committed render never chose, so the focus trap would
  // evaluate visibility against the wrong function.
  //
  // WHY THIS IS SAFE NOW. `visibilityFilter` is documented above as "Constant in
  // production" and is only ever supplied by jsdom test hosts, and the effect that
  // consumes it is mount-once — it is never re-run, and no render passes it down to
  // any child. Its value can therefore only differ between renders in tests, never
  // in the shipped console, where the predicate is DEFAULT_VISIBLE throughout.
  // Writing from a layout effect therefore converges on the same value the render
  // write produced, and the committed render's value always wins — which is
  // exactly the invariant the render write was violating.
  React.useLayoutEffect(() => {
    visibilityRef.current = visibilityFilter ?? DEFAULT_VISIBLE;
  });

  // Latest onClose in a ref (written at commit, never during render — BUG-01
  // discipline) so the backdrop listener below binds once and never closes with
  // a stale callback.
  const onCloseRef = React.useRef(onClose);
  React.useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  // Backdrop dismissal. This primitive is a zero-size wrapper; the painted overlay
  // is each body's own `.od-dialog-backdrop` root. Dismissal requires the press
  // AND the release to land on the same backdrop root (mousedown target recorded,
  // mouseup must match) — a mousedown-only close would discard in-progress work
  // (typed YAML in ScenarioAuthoringModal) the instant a press near the surface
  // edge never completes as a click (reviewer finding #4, polish wave). Only the
  // topmost dialog responds, so a covered dialog's backdrop cannot be hit anyway.
  // Escape handling is unchanged (ModalLayer owns it).
  React.useEffect(() => {
    let pressTarget: Element | null = null;
    const isBackdropRoot = (target: EventTarget | null, container: HTMLElement): boolean => {
      if (!(target instanceof Element)) return false;
      return (target === container || target.classList.contains('od-dialog-backdrop')) && container.contains(target);
    };
    const onDocumentMouseDown = (event: MouseEvent) => {
      const container = containerRef.current;
      if (!container || !onCloseRef.current) return;
      if (topmostDialog() !== container) return;
      pressTarget = isBackdropRoot(event.target, container) ? event.target as Element : null;
    };
    const onDocumentMouseUp = (event: MouseEvent) => {
      const close = onCloseRef.current;
      const pressed = pressTarget;
      pressTarget = null;
      if (!close || !pressed) return;
      const container = containerRef.current;
      if (!container) return;
      if (topmostDialog() !== container) return;
      if (event.target === pressed && isBackdropRoot(event.target, container)) close();
    };
    document.addEventListener('mousedown', onDocumentMouseDown);
    document.addEventListener('mouseup', onDocumentMouseUp);
    return () => {
      document.removeEventListener('mousedown', onDocumentMouseDown);
      document.removeEventListener('mouseup', onDocumentMouseUp);
    };
  }, []);

  // FEAT-14: autofocus the dialog boundary on open; restore focus to whoever
  // held it before the dialog mounted (e.g. the header button that opened it).
  // Stacked dialogs (AAR + certificate) restore correctly because each captures
  // `previouslyFocused` at its own mount time.
  React.useEffect(() => {
    const container = containerRef.current;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    container?.focus({ preventScroll: true });
    // Scroll-lock: the fixed overlay hides page scrolling the user's eye sees;
    // without the lock the console beneath still scrolls under wheel/touch.
    // Refcounted so stacked dialogs release only on the last close.
    lockBodyScroll();

    // K4-12: the container's own onKeyDown can only fire while focus is inside
    // the dialog, so an escaped focus (click on the page background, focus reset
    // to <body>) was never trapped. A document-level capture listener catches
    // the Tab BEFORE the browser moves focus and pulls it back into the
    // topmost dialog; in-dialog Tab handling stays with onKeyDown unchanged.
    const onDocumentTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      if (!containerRef.current) return;
      if (topmostDialog() !== containerRef.current) return;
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
    // APPEND (push), in mount order — the array is just the SET of live dialogs.
    //
    // Which dialog is "topmost" is decided by {@link topmostDialog} from DOM
    // order, not by where this element sits in the array. The modal trap must
    // follow the frontmost overlay even when its chunk resolved before a
    // lower-priority dialog. The Modal and registry tests pin both contracts.
    if (container) dialogStack.push(container);

    return () => {
      document.removeEventListener('keydown', onDocumentTab, true);
      unlockBodyScroll();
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
