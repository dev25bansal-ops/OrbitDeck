/**
 * W59 (2026-10-05): unit suite for toast.showToast — the non-blocking
 * annunciator that replaced alert().
 *
 * jsdom provides document + rAF + timers, so the real DOM path is exercised
 * (this is deliberately NOT a source-scanning test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showToast } from './toast';

const ROOT_ID = 'orbitdeck-toast-root';

const root = (): HTMLElement | null => document.getElementById(ROOT_ID);
const toasts = (): HTMLElement[] =>
  root() ? Array.from(root()!.children) as HTMLElement[] : [];

describe('showToast — DOM behaviour', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('creates the singleton root once and reuses it', () => {
    showToast('first');
    const r1 = root();
    expect(r1).not.toBeNull();
    showToast('second');
    expect(root()).toBe(r1);
    expect(document.querySelectorAll(`#${ROOT_ID}`).length).toBe(1);
    expect(toasts()).toHaveLength(2);
  });

  it('appends the message as TEXT (never markup)', () => {
    // D-47-class hardening: a hostile message must render as inert text.
    showToast('<img src=x onerror="alert(1)">');
    const el = toasts()[0]!;
    expect(el.textContent).toBe('<img src=x onerror="alert(1)">');
    expect(el.querySelector('img')).toBeNull();
  });

  it('sets an accessible role and a polite live region', () => {
    showToast('accessible');
    const el = toasts()[0]!;
    expect(el.getAttribute('role')).toBe('status');
    expect(el.getAttribute('aria-live')).toBe('polite');
  });

  it('is stacked vertically, centred, and non-blocking at the root', () => {
    showToast('styled');
    const r = root()!;
    expect(r.style.position).toBe('fixed');
    expect(r.style.display).toBe('flex');
    expect(r.style.flexDirection).toBe('column');
    expect(r.style.transform).toBe('translateX(-50%)');
    // The root must not eat clicks meant for the UI underneath it.
    expect(r.style.pointerEvents).toBe('none');
    // ...but the individual toast is re-enabled so it can be selected.
    expect(toasts()[0]!.style.pointerEvents).toBe('auto');
  });

  it('fades in on the next animation frame', () => {
    showToast('fade');
    const el = toasts()[0]!;
    expect(el.style.opacity).toBe('0');
    vi.advanceTimersToNextFrame();
    expect(el.style.opacity).toBe('1');
    expect(el.style.transform).toBe('translateY(0)');
  });

  it('auto-dismisses after 3 s (fade, then removal at +220 ms)', () => {
    showToast('ephemeral');
    expect(toasts()).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(toasts()).toHaveLength(1); // still in the DOM, now transparent
    expect(toasts()[0]!.style.opacity).toBe('0');
    vi.advanceTimersByTime(220);
    expect(toasts()).toHaveLength(0);
    // The ROOT is kept — it is a singleton, not per-toast.
    expect(root()).not.toBeNull();
  });

  it('keeps the root alive while later toasts re-arm the timer', () => {
    showToast('one');
    vi.advanceTimersByTime(2500);
    showToast('two');
    vi.advanceTimersByTime(1000); // the FIRST toast's 3 s is up
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]!.textContent).toBe('two');
    vi.advanceTimersByTime(2500);
    expect(toasts()).toHaveLength(0);
  });
});

describe('showToast — variants', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('applies a distinct palette per variant', () => {
    const seen = new Map<string, string>();
    for (const v of ['info', 'success', 'warning', 'error'] as const) {
      document.body.innerHTML = '';
      showToast(v, v);
      seen.set(v, toasts()[0]!.style.background);
    }
    // All four palettes differ — a copy-paste slip would collapse two of them.
    expect(new Set(seen.values()).size).toBe(4);
  });

  it('defaults to the info palette', () => {
    showToast('default');
    showToast('explicit', 'info');
    expect(toasts()[0]!.style.background).toBe(toasts()[1]!.style.background);
  });

  it('sets both foreground and border colour from the palette', () => {
    showToast('colours', 'error');
    const el = toasts()[0]!;
    expect(el.style.color).toBe('rgb(127, 29, 29)');
    expect(el.style.borderColor).toBe('rgb(254, 202, 202)');
  });

  it('an unknown variant at runtime does not throw (TS cannot stop JS callers)', () => {
    // The palettes lookup is total for the union type, but the DOM is reachable
    // from plain JS/any. A bad key would throw on `p.bg` if unguarded.
    expect(() => showToast('bad', 'nope' as never)).not.toThrow();
  });
});

describe('showToast — no-DOM fallback', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('falls back to console.log when document.body is unavailable', () => {
    // The catch-all that keeps SSR / non-browser callers total. Simulate by
    // making appendChild throw for the duration.
    const original = document.body.appendChild;
    // W59: assigning a throwing function where the DOM type demands
    // `(node) => void` IS type-legal (fewer/looser params are assignable), so
    // no ts-expect-error is needed — an unused directive is itself a tsc error.
    document.body.appendChild = (): never => {
      throw new Error('no DOM');
    };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(() => showToast('fallback path', 'warning')).not.toThrow();
    expect(spy).toHaveBeenCalledWith('[Toast warning] fallback path');
    document.body.appendChild = original;
    spy.mockRestore();
  });
});
