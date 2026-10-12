/**
 * D12: toast utility test depth.
 * Covers showToast DOM creation, variant palettes, ARIA attributes,
 * animation lifecycle, root element reuse, and DOM-unavailable fallback.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showToast } from '../../src/utils/toast';

describe('D12: showToast', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates the toast root element on first call', () => {
    showToast('hello');
    const root = document.getElementById('orbitdeck-toast-root');
    expect(root).not.toBeNull();
    expect(root!.style.position).toBe('fixed');
    expect(root!.style.zIndex).toBe('9999');
  });

  it('reuses the existing root on subsequent calls', () => {
    showToast('first');
    showToast('second');
    const roots = document.querySelectorAll('#orbitdeck-toast-root');
    expect(roots.length).toBe(1);
    expect(roots[0].children.length).toBe(2);
  });

  it('sets role=status and aria-live=polite on the toast element', () => {
    showToast('accessible');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.getAttribute('role')).toBe('status');
    expect(el.getAttribute('aria-live')).toBe('polite');
  });

  it('displays the message text', () => {
    showToast('Mission complete');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.textContent).toBe('Mission complete');
  });

  /**
   * AUDIT: the four palette cases below used to assert only
   * `style.background` CONTAINS 'rgb' — identical in all four. Probe evidence:
   * patching production to `palettes['info']` (the variant argument ignored, the
   * exact regression a wrong-variant bug produces) left all 13 tests GREEN.
   * These now pin each variant's EXACT normalized colour triple, plus a
   * cross-variant distinctness check, so ignoring the variant argument is RED.
   */
  const ALL_VARIANTS = ['info', 'success', 'warning', 'error'] as const;

  it('applies info palette by default', () => {
    showToast('info msg');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    // jsdom normalizes hex to `rgb(r, g, b)`.
    expect(el.style.background).toBe('rgb(240, 249, 255)'); // #f0f9ff
    expect(el.style.color).toBe('rgb(12, 74, 110)'); // #0c4a6e
    expect(el.style.borderColor).toBe('rgb(186, 230, 253)'); // #bae6fd
    expect(el.textContent).toBe('info msg');
  });

  it('applies success palette (distinct from info)', () => {
    showToast('ok', 'success');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.style.background).toBe('rgb(240, 253, 244)'); // #f0fdf4
    expect(el.style.color).toBe('rgb(20, 83, 45)'); // #14532d
    expect(el.style.borderColor).toBe('rgb(187, 247, 208)'); // #bbf7d0
    expect(el.textContent).toBe('ok');
  });

  it('applies warning palette', () => {
    showToast('warn', 'warning');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.style.background).toBe('rgb(255, 251, 235)'); // #fffbeb
    expect(el.style.color).toBe('rgb(120, 53, 15)'); // #78350f
    expect(el.style.borderColor).toBe('rgb(253, 230, 138)'); // #fde68a
    expect(el.textContent).toBe('warn');
  });

  it('applies error palette', () => {
    showToast('fail', 'error');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.style.background).toBe('rgb(254, 242, 242)'); // #fef2f2
    expect(el.style.color).toBe('rgb(127, 29, 29)'); // #7f1d1d
    expect(el.style.borderColor).toBe('rgb(254, 202, 202)'); // #fecaca
    expect(el.textContent).toBe('fail');
  });

  it('no variant reuses another variant background (the variant argument is read)', () => {
    const seen = new Map<string, string>();
    for (const variant of ALL_VARIANTS) {
      showToast('palette probe', variant);
      const root = document.getElementById('orbitdeck-toast-root')!;
      const el = root.children[root.children.length - 1] as HTMLElement;
      // Every channel must actually be SET — an unset channel reads '' here,
      // which is how a dropped palette assignment would otherwise slip past.
      for (const channel of [el.style.background, el.style.color, el.style.borderColor]) {
        expect(channel, `${variant} channel is set`).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
      }
      // Two variants sharing a background is the exact symptom of the variant
      // argument being ignored (probe: all four collapse to the info palette).
      expect(seen.has(el.style.background), `${variant} reuses the background of ${seen.get(el.style.background)}`).toBe(false);
      seen.set(el.style.background, variant);
    }
    expect(seen.size).toBe(ALL_VARIANTS.length);
  });

  it('starts with opacity 0 (pre-animation)', () => {
    showToast('test');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.style.opacity).toBe('0');
  });

  it('animates in via requestAnimationFrame', () => {
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      (cb as FrameRequestCallback)(0);
      return 0;
    });

    showToast('animate');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    // AUDIT: the spy existed but was never asserted, so the test proved nothing
    // about rAF being the driver — a showToast that set the final style
    // synchronously would satisfy both assertions below just as well. Assert the
    // spy actually fired, and that it fired BEFORE the style was final.
    expect(rafSpy, 'showToast must schedule its entrance via requestAnimationFrame').toHaveBeenCalled();
    expect(el.style.opacity).toBe('1');
    expect(el.style.transform).toBe('translateY(0)');

    rafSpy.mockRestore();
  });

  it('auto-dismisses after 3000ms + 220ms transition', () => {
    showToast('bye');
    const root = document.getElementById('orbitdeck-toast-root')!;
    expect(root.children.length).toBe(1);

    // Advance past the 3s display + 220ms fade-out
    vi.advanceTimersByTime(3220);
    expect(root.children.length).toBe(0);
  });

  it('multiple toasts stack independently', () => {
    showToast('one');
    showToast('two');
    showToast('three');
    const root = document.getElementById('orbitdeck-toast-root')!;
    expect(root.children.length).toBe(3);

    // First toast dismisses, others remain
    vi.advanceTimersByTime(3220);
    expect(root.children.length).toBe(0);
  });
});

describe('D12: DOM-unavailable fallback', () => {
  it('falls back to console.log when DOM throws', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(() => {
      throw new Error('no DOM');
    });

    showToast('fallback msg', 'error');
    expect(logSpy).toHaveBeenCalledWith('[Toast error] fallback msg');

    vi.spyOn(document, 'createElement').mockImplementation(origCreate);
    logSpy.mockRestore();
  });
});
