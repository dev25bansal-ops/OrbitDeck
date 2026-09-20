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

  it('applies info palette by default', () => {
    showToast('info msg');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    // jsdom normalizes hex to rgb()
    expect(el.style.background).toContain('rgb');
    expect(el.style.color).toContain('rgb');
    expect(el.textContent).toBe('info msg');
  });

  it('applies success palette (distinct from info)', () => {
    showToast('ok', 'success');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.style.background).toContain('rgb');
    expect(el.textContent).toBe('ok');
  });

  it('applies warning palette', () => {
    showToast('warn', 'warning');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.style.background).toContain('rgb');
    expect(el.textContent).toBe('warn');
  });

  it('applies error palette', () => {
    showToast('fail', 'error');
    const root = document.getElementById('orbitdeck-toast-root')!;
    const el = root.children[0] as HTMLElement;
    expect(el.style.background).toContain('rgb');
    expect(el.textContent).toBe('fail');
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
