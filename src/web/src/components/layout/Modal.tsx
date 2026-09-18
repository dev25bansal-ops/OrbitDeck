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

/** Focusable, actually-visible descendants (getClientRects filters
 *  display:none tab panels; hidden elements cannot take focus). */
function queryFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0,
  );
}

export interface ModalProps {
  /** Accessible name for the dialog — mirrors the modal's visible <h2> heading. */
  title: string;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({ title, children }) => {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();

  // FEAT-14: autofocus the dialog boundary on open; restore focus to whoever
  // held it before the dialog mounted (e.g. the header button that opened it).
  // Stacked dialogs (AAR + certificate) restore correctly because each captures
  // `previouslyFocused` at its own mount time.
  React.useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    containerRef.current?.focus({ preventScroll: true });
    return () => {
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const container = containerRef.current;
    if (!container) return;
    const focusables = queryFocusable(container);
    if (focusables.length === 0) return; // nothing focusable — do not trap

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    const inside = active instanceof Node && active !== container && container.contains(active);

    if (!inside) {
      // Focus sat on the dialog boundary itself or was knocked out (e.g. a click
      // on a non-focusable backdrop) — pull it back inside instead of losing it.
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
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
