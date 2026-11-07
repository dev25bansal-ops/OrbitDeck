/**
 * D-40 (Wave 41, lead): the wiring that keeps the store's `focusedId` truthful.
 *
 * `WindowManagerShell.test.ts` covers the pure resolver and deliberately does NOT
 * render the shell — that would boot every lazy panel to assert a lookup. This
 * file renders it with the frame and the panel registry reduced to markers,
 * because two claims from this wave are only observable through the mount:
 *  1. Tab (focus, no click) into a BACKGROUND window must change which window a
 *     Ctrl+Alt binding acts on — the store is consulted first, so if nothing
 *     kept it current the keyboard operator would be acting on the last window
 *     they CLICKED;
 *  2. that focus move must not restack the desk the operator arranged.
 *
 * House rules: plain DOM queries, zero jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';

vi.mock('../../state/twinStoreHooks', () => ({
  // D-48: the windowed view owns the twin ticker; count mounts so this file
  // cannot accidentally pass while that wiring is gone.
  useTwinTicker: vi.fn(),
}));

// The shell measures its own viewport with a ResizeObserver, which jsdom does
// not implement. Never firing is fine: these tests assert focus and z-order, not
// geometry.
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

// The frame is reduced to the contract this test is about: a `[data-window-id]`
// ancestor with one focusable control inside. Its real chrome (and its
// ResizeObserver use) is WindowFrame.test.tsx's job.
vi.mock('./WindowFrame', async () => {
  const { createElement } = await import('react');
  return {
    WindowFrame: ({ win, active }: { win: { id: string }; active: boolean }) =>
      createElement(
        'section',
        { 'data-window-id': win.id, 'data-active': active ? '1' : '0' },
        createElement('button', { type: 'button' }, 'ctl'),
      ),
  };
});

import { useTwinTicker } from '../../state/twinStoreHooks';
import { windowManager } from '../../state/windowManager';
import { WindowManagerShell } from './WindowManagerShell';

const zOf = (id: string): number | undefined =>
  windowManager.getSnapshot().windows.find((w) => w.id === id)?.z;

const openTwo = (): { back: string; front: string } => {
  const back = windowManager.openWindow({ panel: 'alpha', title: 'ALPHA' }).windowId;
  const front = windowManager.openWindow({ panel: 'beta', title: 'BETA' }).windowId;
  return { back, front };
};

/**
 * Mount first, THEN open the windows: the shell loads (or lays out) its own desk
 * on mount, so windows created before `render` are not necessarily still there
 * after it. Opening inside `act` keeps React's update accounting honest.
 */
const mountWithTwoWindows = (): { back: string; front: string } => {
  render(<WindowManagerShell positionId="pos-1" />);
  // React 19's `act` returns a thenable, not the callback's value, so the ids
  // are captured rather than returned through it.
  let opened!: { back: string; front: string };
  act(() => {
    opened = openTwo();
  });
  return opened;
};

beforeEach(() => {
  localStorage.clear();
  windowManager.reset();
  windowManager.setViewport({ w: 1600, h: 900 });
});

afterEach(() => {
  windowManager.reset();
  localStorage.clear();
});

describe('D-40 focusin wiring (windowed shell)', () => {
  it('mounts the twin ticker this view owns (D-48 regression guard)', () => {
    render(<WindowManagerShell positionId="pos-1" />);
    expect(useTwinTicker).toHaveBeenCalled();
  });

  it('tabbing into a background window retargets the shortcut with no click', () => {
    const { back, front } = mountWithTwoWindows();
    expect(windowManager.getSnapshot().focusedId).toBe(front);

    // Focus only — no pointerdown anywhere: the keyboard-only case.
    const ctl = document.querySelector(`[data-window-id="${back}"] button`) as HTMLElement;
    expect(ctl).not.toBeNull();
    act(() => {
      ctl.focus();
    });
    expect(windowManager.getSnapshot().focusedId).toBe(back);
  });

  it('highlights the keyboard-focused background window', () => {
    const { back, front } = mountWithTwoWindows();
    const ctl = document.querySelector(`[data-window-id="${back}"] button`) as HTMLElement;

    act(() => {
      ctl.focus();
    });

    expect(document.querySelector(`[data-window-id="${back}"]`)?.getAttribute('data-active')).toBe('1');
    expect(document.querySelector(`[data-window-id="${front}"]`)?.getAttribute('data-active')).toBe('0');
  });

  it('a focus move never restacks: z and nextZ are untouched', () => {
    const { back, front } = mountWithTwoWindows();
    const zBack = zOf(back);
    const zFront = zOf(front);
    const nextZ = windowManager.getSnapshot().nextZ;

    act(() => {
      (document.querySelector(`[data-window-id="${back}"] button`) as HTMLElement).focus();
    });

    expect(zOf(back)).toBe(zBack);
    expect(zOf(front)).toBe(zFront);
    expect(windowManager.getSnapshot().nextZ).toBe(nextZ);
  });

  it('the keyboard action then closes the window the operator tabbed INTO', () => {
    const { back, front } = mountWithTwoWindows();
    act(() => {
      (document.querySelector(`[data-window-id="${back}"] button`) as HTMLElement).focus();
    });

    fireEvent.keyDown(window, { key: 'w', ctrlKey: true, altKey: true });

    const ids = windowManager.getSnapshot().windows.map((w) => w.id);
    expect(ids).not.toContain(back); // the tabbed-into window took the action
    expect(ids).toContain(front); // the topmost one it was NOT
  });

  it('focus moving onto shell chrome leaves the recorded window alone', () => {
    const { front } = mountWithTwoWindows();
    const taskbar = document.querySelector('[data-testid="wm-taskbar"]') as HTMLElement;
    expect(taskbar).not.toBeNull();

    act(() => {
      fireEvent.focusIn(taskbar); // no [data-window-id] ancestor
    });

    expect(windowManager.getSnapshot().focusedId).toBe(front);
  });

  it('K3-61: a focused <select> keeps Ctrl+Alt+W, so choosing an option cannot close a window', () => {
    const { back } = mountWithTwoWindows();
    const holder = document.querySelector(`[data-window-id="${back}"]`) as HTMLElement;
    expect(holder).not.toBeNull();

    // A real dropdown in the window — the widget the operator is working in.
    const select = document.createElement('select');
    select.innerHTML = '<option>a</option><option>b</option>';
    holder.appendChild(select);
    act(() => {
      select.focus();
    });
    // Precondition: focus landed on the BACK window, so the unfixed guard would
    // have picked it as the action target and closed it.
    expect(windowManager.getSnapshot().focusedId).toBe(back);

    // Bubbles: a real keystroke starts at the select and reaches the window
    // listener with `event.target` still the select.
    fireEvent.keyDown(select, { key: 'w', ctrlKey: true, altKey: true, bubbles: true });
    expect(windowManager.getSnapshot().windows.map((w) => w.id)).toContain(back);

    // Same rule for the other bindings that stole the key: minimize and tile.
    fireEvent.keyDown(select, { key: 'm', ctrlKey: true, altKey: true, bubbles: true });
    expect(
      windowManager.getSnapshot().windows.find((w) => w.id === back)?.minimized,
      'Ctrl+Alt+M minimized a window while the operator was in a <select>',
    ).toBe(false);
    const rectsBefore = windowManager
      .getSnapshot()
      .windows.map((w) => `${w.id}:${w.rect.x},${w.rect.y},${w.rect.w},${w.rect.h}`);
    fireEvent.keyDown(select, { key: 'g', ctrlKey: true, altKey: true, bubbles: true });
    expect(
      windowManager
        .getSnapshot()
        .windows.map((w) => `${w.id}:${w.rect.x},${w.rect.y},${w.rect.w},${w.rect.h}`),
      'Ctrl+Alt+G re-tiled the desk while the operator was in a <select>',
    ).toEqual(rectsBefore);

    // Control case, and the proof this test can fail: the SAME event shape,
    // bubbling from a non-typing element in the same window, still closes it.
    // Without that, a broken propagation path would make the <select> assertions
    // above pass for the wrong reason.
    const btn = document.querySelector(`[data-window-id="${back}"] button`) as HTMLElement;
    act(() => {
      btn.focus();
    });
    fireEvent.keyDown(btn, { key: 'w', ctrlKey: true, altKey: true, bubbles: true });
    expect(windowManager.getSnapshot().windows.map((w) => w.id)).not.toContain(back);
  });
});

describe('Wave 54 flyout focus chrome (MCC audit)', () => {
  it('Tab is trapped inside the open START menu, wrapping at both ends', () => {
    render(<WindowManagerShell positionId="pos-1" />);
    const trigger = document.querySelector('[data-testid="wm-start"]') as HTMLButtonElement;
    fireEvent.click(trigger);
    const menu = document.querySelector('[data-testid="wm-start-menu"]') as HTMLElement;
    expect(menu).not.toBeNull();

    const buttons = Array.from(menu.querySelectorAll('button'));
    expect(buttons.length).toBeGreaterThan(1);
    const first = buttons[0];
    const last = buttons[buttons.length - 1];

    // Backwards from the first item wraps to the last (the trap, not escape).
    act(() => { first.focus(); });
    fireEvent.keyDown(document.activeElement ?? first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    // Forward from the last item wraps to the first.
    fireEvent.keyDown(document.activeElement ?? last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });

  it('Escape closes the START menu and returns focus to its trigger', () => {
    render(<WindowManagerShell positionId="pos-1" />);
    const trigger = document.querySelector('[data-testid="wm-start"]') as HTMLButtonElement;
    fireEvent.click(trigger);
    expect(document.querySelector('[data-testid="wm-start-menu"]')).not.toBeNull();

    const menu = document.querySelector('[data-testid="wm-start-menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    const firstMenuButton = menu.querySelector('button') as HTMLButtonElement;
    act(() => {
      firstMenuButton.focus();
    });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(document.querySelector('[data-testid="wm-start-menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
