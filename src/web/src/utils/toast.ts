/**
 * M-4 fix: lightweight non-blocking toast (replaces synchronous alert() which blocks main thread)
 * Before: alert('...') froze UI, inaccessible. After: showToast('...', 'info') auto-dismisses, no block.
 * No external dependency — uses plain DOM to avoid adding sonner/react-hot-toast weight.
 */
type ToastVariant = 'info' | 'success' | 'warning' | 'error';

export function showToast(message: string, variant: ToastVariant = 'info') {
  try {
    const existing = document.getElementById('orbitdeck-toast-root');
    const root = existing || (() => {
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
      document.body.appendChild(r);
      return r;
    })();

    const el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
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

    root.appendChild(el);
    // animate in
    requestAnimationFrame(() => {
      el.style.opacity = '1';
      el.style.transform = 'translateY(0)';
    });
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      setTimeout(() => el.remove(), 220);
    }, 3000);
  } catch {
    // Fallback if DOM not available (tests)
    console.log(`[Toast ${variant}] ${message}`);
  }
}
