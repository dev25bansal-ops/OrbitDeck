/**
 * D-mcc audit (2026-09-30): WindowManagerShell CHROME contract — K3-29 / K3-30 /
 * K3-40 / K3-68.
 *
 * House rules (WindowManagerShell.focus.test.tsx): REAL render through
 * @testing-library/react, plain DOM assertions, ZERO jest-dom matchers. The
 * frame and the panel registry are reduced to markers so mounting the shell
 * does not boot three / recharts — the shell chrome under test is real.
 *
 * The four claims, and what makes each test RED on the pre-fix bytes:
 *  - K3-68 the open MOVE popover re-measures its anchor on chip-strip scroll.
 *    RED: popover style.left stays pinned to the open-time measurement.
 *  - K3-30 the HELP flyout holds zero focusables, so the shared Tab branch
 *    takes the "nothing to focus" path. RED: the event is left un-prevented,
 *    so the browser ALSO moves focus out of the open panel.
 *  - K3-40 the wm-keydown dispatch marker is DEV-only. RED: it renders with
 *    import.meta.env.DEV stubbed false.
 *  - K3-29 a cold-seed on position B must not touch position A's persisted
 *    desk set. RED when it does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

vi.mock('../../state/twinStoreHooks', () => ({
  useTwinTicker: vi.fn(),
}));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

vi.mock('./panelRegistry', () => ({
  setActiveConsolePosition: vi.fn(),
  getActiveConsolePosition: () => 'pos-1',
  getPanelComponent: () => null,
  PANEL_REGISTRY: {
    alpha: { title: 'ALPHA', size: { w: 300, h: 200 }, minSize: { w: 200, h: 120 }, load: async () => ({ default: () => null }) },
    beta: { title: 'BETA', size: { w: 300, h: 200 }, minSize: { w: 200, h: 120 }, load: async () => ({ default: () => null }) },
  },
}));

vi.mock('./WindowFrame', async () => {
  const { createElement } = await import('react');
  return {
    WindowFrame: ({ win }: { win: { id: string } }) =>
      createElement('section', { 'data-window-id': win.id }, createElement('button', { type: 'button' }, 'ctl')),
  };
});

import { windowManager } from '../../state/windowManager';
import { WindowManagerShell } from './WindowManagerShell';

const q = <T extends Element>(sel: string): T => document.querySelector(sel) as T;

/** Mount the shell and open two windows inside act(). */
const mount = (positionId = 'pos-1'): void => {
  render(<WindowManagerShell positionId={positionId} />);
  act(() => {
    windowManager.openWindow({ panel: 'alpha', title: 'ALPHA' });
    windowManager.openWindow({ panel: 'beta', title: 'BETA' });
  });
};

/** Pin a fake layout rect on one element (jsdom has no layout). */
const stubRect = (el: Element, left: number): void => {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({ left, right: left + 10, top: 0, bottom: 10, width: 10, height: 10, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
};

beforeEach(() => {
  localStorage.clear();
  windowManager.reset();
  windowManager.setViewport({ w: 1600, h: 900 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  windowManager.reset();
  localStorage.clear();
});

describe('K3-68 the MOVE popover follows its chip when the strip scrolls', () => {
  it('re-measures the anchor offset on scroll instead of freezing it at open time', () => {
    mount();
    const footer = q<HTMLElement>('[data-testid="wm-taskbar"]');
    const toggle = q<HTMLButtonElement>('[data-testid^="wm-move-toggle-"]');
    stubRect(footer, 0);
    stubRect(toggle, 100);

    fireEvent.click(toggle);
    const pop = q<HTMLElement>('[data-testid="wm-move-menu"]');
    expect(pop.style.getPropertyValue('--wm-menu-left')).toBe('100px');

    // The strip scrolls left by 40 px: the anchor now sits at 60.
    stubRect(toggle, 60);
    act(() => {
      fireEvent.scroll(toggle);
    });

    // Pre-fix this stayed at the open-time 100px and the popover pointed at
    // the wrong pixel.
    expect(pop.style.getPropertyValue('--wm-menu-left')).toBe('60px');
  });

  it('the popover follows ITS OWN anchor when a different chip moves', () => {
    mount();
    const footer = q<HTMLElement>('[data-testid="wm-taskbar"]');
    const toggles = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-testid^="wm-move-toggle-"]'),
    );
    stubRect(footer, 0);
    stubRect(toggles[0], 30);
    stubRect(toggles[1], 130);

    // Open on the SECOND chip. Chip order is z-derived, so the title is
    // read back rather than assumed.
    fireEvent.click(toggles[1]);
    const pop = q<HTMLElement>('[data-testid="wm-move-menu"]');
    expect(pop.getAttribute('aria-label')).toBe('Move ALPHA to a desk');
    expect(pop.style.getPropertyValue('--wm-menu-left')).toBe('130px');

    act(() => {
      fireEvent.scroll(toggles[0]);
    });
    // The OTHER chip moved; this popover's own anchor did not.
    expect(pop.style.getPropertyValue('--wm-menu-left')).toBe('130px');
  });
});

describe('K3-30 a zero-focusable flyout still claims its Tab', () => {
  it('Tab over the open HELP flyout is prevented, so focus cannot walk out', () => {
    render(<WindowManagerShell positionId="pos-1" />);
    const trigger = q<HTMLButtonElement>('[data-testid="wm-help"]');
    fireEvent.click(trigger);
    const flyout = q<HTMLElement>('[data-testid="wm-help-flyout"]');
    expect(flyout).not.toBeNull();

    // The premise, measured rather than assumed: HELP renders spans only.
    expect(flyout.querySelectorAll('button, a, input, select, textarea, [tabindex]').length).toBe(0);

    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => {
      trigger.dispatchEvent(ev);
    });

    // Pre-fix nextFlyoutFocus returned null, the branch returned WITHOUT
    // preventDefault, and the browser tabbed out of an open panel.
    expect(ev.defaultPrevented).toBe(true);
  });

  it('a flyout that DOES hold focusables still traps Tab between them', () => {
    render(<WindowManagerShell positionId="pos-1" />);
    const trigger = q<HTMLButtonElement>('[data-testid="wm-start"]');
    fireEvent.click(trigger);
    const menu = q<HTMLElement>('[data-testid="wm-start-menu"]');
    const buttons = Array.from(menu.querySelectorAll('button'));
    expect(buttons.length).toBeGreaterThan(1);

    act(() => {
      buttons[0].focus();
    });
    fireEvent.keyDown(document.activeElement ?? buttons[0], { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
  });
});

describe('K3-40 the keydown dispatch marker is DEV-only', () => {
  it('is absent when the build is not a dev build', () => {
    vi.stubEnv('DEV', false);
    render(<WindowManagerShell positionId="pos-1" />);
    // Pre-fix this shipped a test probe inside the production taskbar.
    expect(document.querySelector('[data-testid="wm-keydown"]')).toBeNull();
  });

  it('is still present for the dev build the Playwright e2e drives', () => {
    vi.stubEnv('DEV', true);
    render(<WindowManagerShell positionId="pos-1" />);
    expect(document.querySelector('[data-testid="wm-keydown"]')).not.toBeNull();
  });
});

describe('K3-29 a cold-seed on one position spares every other position', () => {
  it("leaves the other position's persisted desk set untouched and restorable", () => {
    // FLIGHT: MAIN gets a window, REDUNDANT gets another (a stash).
    mount('FLIGHT');
    act(() => {
      windowManager.openWindow({ panel: 'alpha', title: 'ALPHA' });
    });
    act(() => {
      windowManager.switchDesk('REDUNDANT');
    });
    act(() => {
      windowManager.openWindow({ panel: 'beta', title: 'BETA' });
    });
    act(() => {
      windowManager.switchDesk('MAIN');
    });
    windowManager.saveToStorage('FLIGHT');
    const persisted = localStorage.getItem('orbitdeck.wm.FLIGHT');
    expect(persisted).not.toBeNull();
    expect(windowManager.getDesk()).toBe('MAIN');

    cleanup();

    // A DIFFERENT console position with no persisted layout: the cold-seed
    // branch runs, calling the global windowManager.reset().
    render(<WindowManagerShell positionId="SCIENCE" />);

    // ALREADY CORRECT as written (this is a PIN, not a red proof): reset()
    // only touches the singleton's IN-MEMORY desk set and never writes
    // localStorage, and the m5 flush (the save effect's cleanup, line ~358)
    // has already persisted FLIGHT's full desk envelope under its own key
    // BEFORE this commit's setups run. So the cold seed on SCIENCE cannot
    // reach FLIGHT's saved desks.
    expect(localStorage.getItem('orbitdeck.wm.FLIGHT')).toBe(persisted);

    // And switching back restores BOTH of FLIGHT's desks.
    cleanup();
    render(<WindowManagerShell positionId="FLIGHT" />);
    expect(windowManager.getDesk()).toBe('MAIN');
    act(() => {
      windowManager.switchDesk('REDUNDANT');
    });
    expect(windowManager.getSnapshot().windows.map((w) => w.title)).toEqual(['BETA']);
  });
});
// ── W59: the shell's two untested lifecycle paths ────────────────────────────
//
// The chrome suite above covers the flyouts, the marker and desk isolation.
// Two of the shell's own responsibilities had no test at all:
//
//  1. the canvas MEASUREMENT effect — it seeds the store viewport the frames'
//     snap/maximize math is relative to, and it deliberately IGNORES degenerate
//     0×0 measurements so a collapsed canvas cannot clobber good geometry;
//  2. the DEBOUNCED SAVE — every layout mutation is persisted 500 ms later, and
//     the m5 flush in its cleanup is the only thing standing between a console
//     switch and silently losing the previous console's layout.
//
// Both are cheap to pin and both fail LOUDLY if they regress: a 0×0 viewport
// puts every window's geometry off-screen, and a dropped flush loses a whole
// console's desk layout on handover.

describe('W59 the canvas measurement effect owns the snap viewport', () => {
  it('a degenerate 0×0 measurement does NOT clobber the store viewport', () => {
    // jsdom gives every element clientWidth/clientHeight === 0, so this is the
    // default state of every test that renders the shell — and precisely the
    // guard that keeps first paint from snapping against 0×0 geometry.
    windowManager.setViewport({ w: 1600, h: 900 });
    render(<WindowManagerShell positionId="pos-1" />);
    expect(windowManager.getViewport()).toEqual({ w: 1600, h: 900 });
  });

  it('a real measurement IS written through to the store', () => {
    // Override the element's measured size the way jsdom cannot, then let the
    // shell's initial measure() call observe it.
    const canvasProto = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientWidth',
    );
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: function (this: HTMLElement) {
        return this.getAttribute('data-testid') === 'wm-shell' ? 0 : 1280;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return 720;
      },
    });
    try {
      windowManager.setViewport({ w: 1, h: 1 });
      render(<WindowManagerShell positionId="pos-1" />);
      // The canvas is measured 1280×720 → the store takes it.
      expect(windowManager.getViewport()).toEqual({ w: 1280, h: 720 });
    } finally {
      if (canvasProto) Object.defineProperty(HTMLElement.prototype, 'clientWidth', canvasProto);
      else
        delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
    }
  });
});

describe('W59 the debounced save persists every layout mutation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not write before the 500 ms debounce elapses', () => {
    render(<WindowManagerShell positionId="pos-1" />);
    act(() => {
      windowManager.openWindow({ panel: 'alpha', title: 'ALPHA' });
    });
    // Still inside the debounce window: nothing on disk yet.
    expect(localStorage.getItem('orbitdeck.wm.pos-1')).toBeNull();
  });

  it('writes the layout once the debounce elapses', () => {
    render(<WindowManagerShell positionId="pos-1" />);
    act(() => {
      windowManager.openWindow({ panel: 'alpha', title: 'ALPHA' });
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    const saved = localStorage.getItem('orbitdeck.wm.pos-1');
    expect(saved).not.toBeNull();
    // v2 envelope: the desk + per-desk layouts.
    expect(JSON.parse(saved!)).toMatchObject({ v: 2 });
  });

  it('m5: a console switch FLUSHES the pending save under the PREVIOUS key', () => {
    // Without the flush, a desk the operator built on pos-1 would be lost the
    // instant they moved to another console — the positionId change tears down
    // the save effect and clears its pending timer. This must be the SAME
    // MOUNTED component changing positionId (the real console-switch path),
    // not an unmount, or the effect's cleanup would never run at all.
    const { rerender } = render(<WindowManagerShell positionId="pos-1" />);
    act(() => {
      windowManager.openWindow({ panel: 'alpha', title: 'ALPHA' });
      windowManager.openWindow({ panel: 'beta', title: 'BETA' });
    });
    expect(localStorage.getItem('orbitdeck.wm.pos-1')).toBeNull(); // pending
    // Switch consoles BEFORE the debounce fires, on the same mount.
    act(() => {
      rerender(<WindowManagerShell positionId="pos-2" />);
    });
    // pos-1's layout must already be on disk, under pos-1's OWN key.
    expect(localStorage.getItem('orbitdeck.wm.pos-1')).not.toBeNull();
    expect(localStorage.getItem('orbitdeck.wm.pos-2')).toBeNull(); // not yet
  });

  it('a rapid burst of mutations writes ONE layout, not one per mutation', () => {
    render(<WindowManagerShell positionId="pos-1" />);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    act(() => {
      for (let i = 0; i < 5; i += 1) {
        windowManager.openWindow({ panel: 'alpha', title: `ALPHA ${i}` });
      }
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    const wmWrites = setItem.mock.calls.filter(([k]) => String(k).startsWith('orbitdeck.wm.'));
    expect(wmWrites).toHaveLength(1);
    setItem.mockRestore();
  });
});
