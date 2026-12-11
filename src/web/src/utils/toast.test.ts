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
/** Visible toasts only — the persistent sr-only announcer (gap #6) is a child
 *  of the root but is not a visible toast and must never count as one. */
const toasts = (): HTMLElement[] =>
  root()
    ? (Array.from(root()!.children) as HTMLElement[]).filter(
        (el) => el.id !== 'orbitdeck-toast-announcer',
      )
    : [];
const announcer = (): HTMLElement | null =>
  document.getElementById('orbitdeck-toast-announcer');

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

  it('announces through a persistent live region mounted BEFORE the text lands (gap #6)', () => {
    showToast('accessible');
    // The VISIBLE toast is presentational now — it must not carry live
    // semantics of its own (a region created + populated before insertion
    // is unreliably announced).
    const el = toasts()[0]!;
    expect(el.getAttribute('role')).toBeNull();
    expect(el.getAttribute('aria-live')).toBeNull();
    // The persistent root announcer exists and carries the message AFTER
    // the toast was mounted.
    const live = announcer();
    expect(live).not.toBeNull();
    expect(live!.getAttribute('role')).toBe('status');
    expect(live!.getAttribute('aria-live')).toBe('polite');
    expect(live!.textContent).toContain('accessible');
    // The announcer is visually hidden, never a visible toast.
    expect(live!.style.position).toBe('absolute');
    expect(root()!.contains(live)).toBe(true);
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

  it('pauses the 3 s dismissal while hovered/focused and resumes on leave (gap #6)', () => {
    showToast('hold me');
    const el = toasts()[0]!;
    // Hover at 2.9 s — just before the deadline: dismissal must pause.
    vi.advanceTimersByTime(2900);
    el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    vi.advanceTimersByTime(10_000);
    expect(toasts(), 'a hovered toast must not auto-dismiss under the reader').toHaveLength(1);
    expect(el.style.opacity).toBe('1');
    // Leaving re-arms a fresh 3 s window.
    el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    vi.advanceTimersByTime(2999);
    expect(toasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(el.style.opacity).toBe('0');
    vi.advanceTimersByTime(220);
    expect(toasts()).toHaveLength(0);
    // The announcement is cleared on dismissal so the region returns to empty.
    expect(announcer()!.textContent).toBe('');

    // Same contract through focus (keyboard readers tab onto the toast).
    showToast('focus me');
    const el2 = toasts()[0]!;
    el2.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    vi.advanceTimersByTime(10_000);
    expect(toasts()).toHaveLength(1);
    el2.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    vi.advanceTimersByTime(3220);
    expect(toasts()).toHaveLength(0);
  });

  it('the announcer is a SINGLE persistent region across toasts (gap #6)', () => {
    showToast('first message');
    const live1 = announcer();
    showToast('second message');
    const live2 = announcer();
    expect(document.querySelectorAll('#orbitdeck-toast-announcer')).toHaveLength(1);
    expect(live2).toBe(live1);
    expect(live2!.textContent).toContain('second message');
    expect(live2!.textContent).not.toContain('first message');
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
