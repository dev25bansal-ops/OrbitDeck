/**
 * M-4 fix: lightweight non-blocking toast (replaces synchronous alert() which blocks main thread)
 * Before: alert('...') froze UI, inaccessible. After: showToast('...', 'info') auto-dismisses, no block.
 * No external dependency — uses plain DOM to avoid adding sonner/react-hot-toast weight.
 *
 * WCAG gap #6 (2026-12-10 audit):
 *  - The visible toasts are NOT live regions themselves. A live region
 *    created and populated BEFORE insertion into the DOM is unreliable —
 *    assistive tech registers a live region when it enters the document,
 *    so text written before insertion is frequently never announced. Each
 *    toast therefore routes its announcement through the root's PERSISTENT,
 *    initially-empty live region (`#orbitdeck-toast-announcer`): the region
 *    is in the DOM before any text lands in it, and the message is injected
 *    into it AFTER mount. The announcement text is cleared on dismissal so
 *    the next message is a fresh mutation (even an identical repeat after
 *    an intervening different toast must re-announce — see the seq suffix).
 *  - The 3 s auto-dismissal pauses while the toast is hovered or focused
 *    (mouseenter/focusin clears the timer; mouseleave/focusout resumes it),
 *    so a sighted keyboard/mouse user reading the message is never racing
 *    a disappearing toast (WCAG 2.2.1 Timing Adjustable). The visible
 *    3-second behaviour is otherwise unchanged.
 */
type ToastVariant = 'info' | 'success' | 'warning' | 'error';

const MAX_VISIBLE_TOASTS = 5;
const TOAST_DISMISS_MS = 3000;
const TOAST_FADE_MS = 220;

let announcerSeq = 0;

interface ToastRoot {
  root: HTMLElement;
  announcer: HTMLElement;
}

function getOrCreateToastRoot(): ToastRoot {
  const existing = document.getElementById('orbitdeck-toast-root');
  if (existing) {
    let announcer = document.getElementById('orbitdeck-toast-announcer');
    if (!announcer) {
      announcer = document.createElement('div');
      announcer.id = 'orbitdeck-toast-announcer';
      announcer.setAttribute('role', 'status');
      announcer.setAttribute('aria-live', 'polite');
      announcer.style.position = 'absolute';
      announcer.style.width = '1px';
      announcer.style.height = '1px';
      announcer.style.overflow = 'hidden';
      announcer.style.clip = 'rect(0 0 0 0)';
      announcer.style.whiteSpace = 'nowrap';
      existing.appendChild(announcer);
    }
    return { root: existing, announcer };
  }
  const r = document.createElement('div');
  r.id = 'orbitdeck-toast-root';
  r.style.position = 'fixed';
  r.style.bottom = '20px';
  r.style.left = '50%';
  r.style.transform = 'translateX(-50%)';
  r.style.zIndex = '9999';
  r.style.display = 'flex';
  r.style.flexDirection = 'column';
  r.style.gap = '8px';
  r.style.pointerEvents = 'none';
  // Persistent EMPTY live region: mounted before any announcement text is
  // written, so screen readers observe the mutation that matters.
  const announcer = document.createElement('div');
  announcer.id = 'orbitdeck-toast-announcer';
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');
  announcer.style.position = 'absolute';
  announcer.style.width = '1px';
  announcer.style.height = '1px';
  announcer.style.overflow = 'hidden';
  announcer.style.clip = 'rect(0 0 0 0)';
  announcer.style.whiteSpace = 'nowrap';
  r.appendChild(announcer);
  document.body.appendChild(r);
  return { root: r, announcer };
}

export function showToast(message: string, variant: ToastVariant = 'info') {
  try {
    const { root, announcer } = getOrCreateToastRoot();

    // Coalesce an identical consecutive message (same variant + text as the
    // newest visible toast): RBAC rejections and other repeat offenders can
    // otherwise stack indistinguishable copies. Skip adding a duplicate.
    const visible = Array.from(root.children).filter(
      (el) => el.id !== 'orbitdeck-toast-announcer',
    ) as HTMLElement[];
    const last = visible[visible.length - 1];
    if (last?.textContent === message && last.dataset.toastVariant === variant) {
      return;
    }

    const el = document.createElement('div');
    el.style.padding = '10px 16px';
    el.style.borderRadius = '10px';
    el.style.fontSize = '12px';
    el.style.fontWeight = '600';
    el.style.fontFamily = 'ui-monospace, monospace';
    el.style.boxShadow = '0 10px 15px -3px rgba(0,0,0,0.1), 0 4px 6px -4px rgba(0,0,0,0.1)';
    el.style.border = '1px solid';
    el.style.maxWidth = '480px';
    el.style.textAlign = 'center';
    el.style.pointerEvents = 'auto';
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = 'opacity 0.2s, transform 0.2s';

    const palettes: Record<ToastVariant, { bg: string; fg: string; border: string }> = {
      info: { bg: '#f0f9ff', fg: '#0c4a6e', border: '#bae6fd' },
      success: { bg: '#f0fdf4', fg: '#14532d', border: '#bbf7d0' },
      warning: { bg: '#fffbeb', fg: '#78350f', border: '#fde68a' },
      error: { bg: '#fef2f2', fg: '#7f1d1d', border: '#fecaca' },
    };
    const p = palettes[variant];
    el.style.background = p.bg;
    el.style.color = p.fg;
    el.style.borderColor = p.border;
    el.textContent = message;
    el.dataset.toastVariant = variant;

    root.appendChild(el);

    // Announce AFTER mount, through the persistent live region that was
    // already in the DOM (gap #6: a region populated before insertion is
    // silently missed by some screen readers). The seq suffix guarantees
    // the textContent always changes, so identical repeats re-announce.
    announcerSeq += 1;
    announcer.textContent = `${message} (${announcerSeq})`;

    // Cap the visible stack: drop the OLDEST beyond the cap so a burst (e.g.
    // repeated RBAC rejections) cannot bury the console under toasts. The
    // announcer is not a visible toast and never counts toward the cap.
    const visibleToasts = () =>
      Array.from(root.children).filter((node) => node.id !== 'orbitdeck-toast-announcer');
    while (visibleToasts().length > MAX_VISIBLE_TOASTS) {
      visibleToasts()[0]?.remove();
    }
    // animate in
    requestAnimationFrame(() => {
      el.style.opacity = '1';
      el.style.transform = 'translateY(0)';
    });

    // Auto-dismiss after 3 s — but PAUSED while hovered/focused (gap #6).
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;
    let fadeTimer: ReturnType<typeof setTimeout> | null = null;
    const dismiss = (): void => {
      dismissTimer = null;
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      fadeTimer = setTimeout(() => {
        fadeTimer = null;
        el.remove();
        // Clear the announcement so the region returns to empty; the next
        // toast's injection is then a fresh, observable mutation.
        if (announcer.isConnected) announcer.textContent = '';
      }, TOAST_FADE_MS);
    };
    const armDismissal = (): void => {
      if (dismissTimer !== null || fadeTimer !== null) return;
      dismissTimer = setTimeout(dismiss, TOAST_DISMISS_MS);
    };
    const pauseDismissal = (): void => {
      if (dismissTimer !== null) {
        clearTimeout(dismissTimer);
        dismissTimer = null;
      }
    };
    const onEnter = (): void => pauseDismissal();
    const onLeave = (): void => armDismissal();
    el.addEventListener('mouseenter', onEnter);
    el.addEventListener('mouseleave', onLeave);
    el.addEventListener('focusin', onEnter);
    el.addEventListener('focusout', onLeave);
    armDismissal();
  } catch {
    // Fallback if DOM not available (tests)
    console.log(`[Toast ${variant}] ${message}`);
  }
}
