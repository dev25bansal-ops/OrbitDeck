/**
 * D34 (2026-09-19): WindowFrame render suite — the W4B/W5 window-manager
 * CHROME (title bar, SPLIT flyout, minimize/maximize/close, 8 resize handles,
 * snap preview, viewport clamping).
 *
 * Division of labour with windowUiMath.test.ts: that file already pins the
 * PURE math (dragRect / resizeRect / clampDragRect / snapOverlayRect /
 * dragMoved / titleBarDblClickAction). This one only covers what the component
 * adds on top of it — WHICH callback fires, with WHICH window id, in WHICH
 * state, plus the DOM/accessibility contract of the chrome.
 *
 * House rules followed (see LaunchSequencer.test.tsx):
 *  - @testing-library/react + PLAIN DOM assertions; ZERO jest-dom matchers.
 *  - windowManager is a module singleton → reset() + setViewport() in
 *    beforeEach, cleanup() before reset() in afterEach (no store edits).
 *  - panel bodies are stubbed via vi.mock('./panelRegistry') so no lazy chunk
 *    (recharts / three / stores) is mounted by a chrome test.
 *  - jsdom has no Element.setPointerCapture → stubbed here, test-side only
 *    (same pattern as the scrollIntoView stub in LaunchSequencer.test.tsx).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { FC } from 'react';
import { windowManager, type Viewport, type WindowState } from '../../state/windowManager';
import { WindowFrame } from './WindowFrame';

// ── stubbed panel registry (no real panel ever mounts) ──────────────────────

vi.mock('./panelRegistry', async () => {
  const React = await import('react');
  interface StubDef {
    title: string;
    size: { w: number; h: number };
    minSize?: { w: number; h: number };
  }
  const REGISTRY: Record<string, StubDef> = {
    'master-alarm': { title: 'MASTER ALARM', size: { w: 430, h: 360 }, minSize: { w: 300, h: 220 } },
    // no minSize → WindowFrame must fall back to its own 280×160 floor
    'no-min': { title: 'NO MIN', size: { w: 400, h: 300 } },
  };
  const cache = new Map<string, FC<{ className?: string }>>();
  const getPanelComponent = (panel: string): FC<{ className?: string }> | null => {
    if (!Object.prototype.hasOwnProperty.call(REGISTRY, panel)) return null;
    let body = cache.get(panel);
    if (!body) {
      body = ({ className }: { className?: string }) =>
        React.createElement(
          'div',
          { 'data-testid': 'stub-panel-body', 'data-stub-panel': panel, className },
          'STUB BODY',
        );
      cache.set(panel, body);
    }
    return body;
  };
  return {
    PANEL_REGISTRY: REGISTRY,
    getPanelComponent,
    setActiveConsolePosition: (): void => undefined,
    getActiveConsolePosition: (): string => 'FLIGHT',
  };
});

// jsdom implements PointerEvent but not the pointer-capture API the drag
// affordances call on pointerdown.
beforeAll(() => {
  interface CaptureHost {
    setPointerCapture?: (pointerId: number) => void;
    releasePointerCapture?: (pointerId: number) => void;
  }
  const proto = Element.prototype as unknown as CaptureHost;
  proto.setPointerCapture = vi.fn();
  proto.releasePointerCapture = vi.fn();
});

// ── fixtures ────────────────────────────────────────────────────────────────

const VP: Viewport = { w: 1200, h: 800 };
const TITLE = 'MASTER ALARM';
/** Pointer-init shared by every synthetic drag (primary left button). */
const P = { pointerId: 7, isPrimary: true, button: 0, buttons: 1 };

const mkWin = (over: Partial<WindowState> = {}): WindowState => ({
  id: 'w1',
  panel: 'master-alarm',
  title: TITLE,
  rect: { x: 400, y: 200, w: 400, h: 300 },
  z: 5,
  minimized: false,
  maximized: false,
  ...over,
});

type Spies = {
  closeWindow: MockInstance<WindowManagerCall>;
  toggleMinimize: MockInstance<WindowManagerCall>;
  toggleMaximize: MockInstance<WindowManagerCall>;
  focusWindow: MockInstance<WindowManagerCall>;
  moveWindow: MockInstance<MoveCall>;
  resizeWindow: MockInstance<ResizeCall>;
  applySnap: MockInstance<SnapCall>;
  snapToLayout: MockInstance<LayoutCall>;
};
type WindowManagerCall = (id: string) => void;
type MoveCall = (id: string, x: number, y: number) => void;
type ResizeCall = (id: string, rect: WindowState['rect']) => void;
type SnapCall = (id: string, zone: 'left' | 'right' | 'top' | null) => void;
type LayoutCall = (id: string, zone: 'left' | 'right' | 'top' | 'tl' | 'tr' | 'bl' | 'br') => void;

const armSpies = (): Spies => ({
  closeWindow: vi.spyOn(windowManager, 'closeWindow'),
  toggleMinimize: vi.spyOn(windowManager, 'toggleMinimize'),
  toggleMaximize: vi.spyOn(windowManager, 'toggleMaximize'),
  focusWindow: vi.spyOn(windowManager, 'focusWindow'),
  moveWindow: vi.spyOn(windowManager, 'moveWindow'),
  resizeWindow: vi.spyOn(windowManager, 'resizeWindow'),
  applySnap: vi.spyOn(windowManager, 'applySnap'),
  snapToLayout: vi.spyOn(windowManager, 'snapToLayout'),
});

let spies: Spies;

beforeEach(() => {
  windowManager.reset();
  windowManager.setViewport(VP);
  spies = armSpies();
});

afterEach(() => {
  cleanup(); // unmount first: no listener survives into the resets below
  vi.restoreAllMocks();
  windowManager.reset();
  localStorage.clear();
});

// ── DOM accessors (plain queries only) ──────────────────────────────────────

/** Mount one frame; returns the <section> root + the header title bar. */
const mount = (win: WindowState = mkWin(), active = true) => {
  const { container } = render(<WindowFrame win={win} viewport={VP} active={active} />);
  const frame = container.querySelector('section') as HTMLElement | null;
  const bar = frame?.querySelector('header') as HTMLElement | null;
  return { container, frame, bar };
};

const frameRoot = (): HTMLElement => screen.getByRole('group', { name: TITLE });
const header = (): HTMLElement => frameRoot().querySelector('header') as HTMLElement;
const handle = (edge: string): HTMLElement =>
  frameRoot().querySelector(`[data-resize-edge="${edge}"]`) as HTMLElement;
const preview = (): HTMLElement | null => screen.queryByTestId('wm-snap-preview');
const splitBtn = (): HTMLElement => screen.getByTestId('wm-split');
const flyout = (): HTMLElement | null => screen.queryByTestId('wm-split-flyout');
const zoneThumb = (zone: string): HTMLElement =>
  frameRoot().querySelector(`[data-split-zone="${zone}"]`) as HTMLElement;

/** Title-bar drag: press at (x0,y0), travel through every waypoint, release. */
const dragTitle = (x0: number, y0: number, path: number[][]): void => {
  const bar = header();
  fireEvent.pointerDown(bar, { ...P, clientX: x0, clientY: y0 });
  for (const [x, y] of path) {
    fireEvent.pointerMove(bar, { ...P, buttons: 1, clientX: x, clientY: y });
  }
  const last = path[path.length - 1] ?? [x0, y0];
  fireEvent.pointerUp(bar, { ...P, buttons: 0, clientX: last[0], clientY: last[1] });
};

const dragHandle = (edge: string, x0: number, y0: number, x1: number, y1: number): void => {
  const el = handle(edge);
  fireEvent.pointerDown(el, { ...P, clientX: x0, clientY: y0 });
  fireEvent.pointerMove(el, { ...P, buttons: 1, clientX: x1, clientY: y1 });
  fireEvent.pointerUp(el, { ...P, buttons: 0, clientX: x1, clientY: y1 });
};

// ── geometry / state contract ───────────────────────────────────────────────

describe('frame renders the store record as chrome', () => {
  it('root is a labelled group carrying id, panel and z/rect geometry', () => {
    const { frame } = mount();
    expect(frame).not.toBeNull();
    expect(frameRoot().getAttribute('role')).toBe('group');
    expect(frameRoot().getAttribute('data-window-id')).toBe('w1');
    expect(frameRoot().getAttribute('data-panel')).toBe('master-alarm');
    expect(frameRoot().style.left).toBe('400px');
    expect(frameRoot().style.top).toBe('200px');
    expect(frameRoot().style.width).toBe('400px');
    expect(frameRoot().style.height).toBe('300px');
    expect(frameRoot().style.zIndex).toBe('5');
  });

  it('active vs inactive is exposed as data-active and an accent-ring class', () => {
    mount(mkWin(), true);
    expect(frameRoot().getAttribute('data-active')).toBe('1');
    expect(frameRoot().classList.contains('border-mcc-info/70')).toBe(true);
    cleanup();
    mount(mkWin(), false);
    expect(frameRoot().getAttribute('data-active')).toBe('0');
    expect(frameRoot().classList.contains('border-mcc-line')).toBe(true);
  });

  it('the title bar shows the window title and a drag/shortcut hint', () => {
    mount();
    expect(header().getAttribute('title')).toContain('DRAG MOVE');
    expect(screen.getByText(TITLE).textContent).toBe(TITLE);
  });

  it('a minimized window renders nothing (the taskbar keeps it alive)', () => {
    const { container } = mount(mkWin({ minimized: true }));
    expect(container.querySelector('section')).toBeNull();
    expect(container.innerHTML).toBe('');
  });

  it('minimize then restore on the SAME mounted instance does not change the hook count', () => {
    // Rules of Hooks. The frame declares pointer-drag refs, a flush callback and
    // two effects BELOW the minimized check, so that check may not return early
    // above them. When it did, the first restore threw
    // "Rendered fewer hooks than expected. This may be caused by an accidental
    // early return statement." — and a fresh mount with `minimized: true`, the
    // only shape the suite had before, could never see it, because a mount
    // picks its own hook count. A rerender on one instance is the whole test.
    const view = render(<WindowFrame win={mkWin()} viewport={VP} active />);
    expect(() => {
      view.rerender(<WindowFrame win={mkWin({ minimized: true })} viewport={VP} active={false} />);
      view.rerender(<WindowFrame win={mkWin()} viewport={VP} active />);
    }).not.toThrow();
    expect(view.container.querySelector('section')).not.toBeNull();
  });

  it('a known panel body mounts inside the frame body', () => {
    mount();
    expect(screen.getByTestId('stub-panel-body').getAttribute('data-stub-panel')).toBe(
      'master-alarm',
    );
  });

  it('an unregistered panel id degrades to the UNKNOWN PANEL face', () => {
    mount(mkWin({ panel: 'not-in-registry' }));
    expect(screen.queryByTestId('stub-panel-body')).toBeNull();
    expect(screen.getByText(/UNKNOWN PANEL/).textContent).toContain('not-in-registry');
  });
});

// ── window action controls ──────────────────────────────────────────────────

describe('window action controls call through to the store', () => {
  const closeBtn = (): HTMLElement => screen.getByLabelText(`Close ${TITLE}`);
  const minBtn = (): HTMLElement => screen.getByLabelText(`Minimize ${TITLE}`);
  const maxBtn = (): HTMLElement => screen.getByLabelText(`Maximize ${TITLE}`);

  it('close / minimize / maximize each fire exactly one store call with this id', () => {
    mount();
    fireEvent.click(closeBtn());
    fireEvent.click(minBtn());
    fireEvent.click(maxBtn());
    expect(spies.closeWindow).toHaveBeenCalledTimes(1);
    expect(spies.closeWindow).toHaveBeenCalledWith('w1');
    expect(spies.toggleMinimize).toHaveBeenCalledTimes(1);
    expect(spies.toggleMinimize).toHaveBeenCalledWith('w1');
    expect(spies.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(spies.toggleMaximize).toHaveBeenCalledWith('w1');
  });

  it('the same controls really mutate the windowManager singleton', () => {
    windowManager.openWindow({ panel: 'master-alarm', title: TITLE, rect: mkWin().rect });
    mount();
    fireEvent.click(maxBtn());
    let w = windowManager.getSnapshot().windows[0]!;
    expect(w.maximized).toBe(true);
    expect(w.rect).toEqual({ x: 0, y: 0, w: 1200, h: 800 });
    fireEvent.click(minBtn());
    w = windowManager.getSnapshot().windows[0]!;
    expect(w.minimized).toBe(true);
    fireEvent.click(closeBtn());
    expect(windowManager.getSnapshot().windows.length).toBe(0);
  });

  it('every control is a native type=button with an accessible name and glyph', () => {
    mount();
    for (const btn of [closeBtn(), minBtn(), maxBtn(), splitBtn()]) {
      expect(btn.tagName).toBe('BUTTON');
      expect(btn.getAttribute('type')).toBe('button');
      expect((btn.getAttribute('aria-label') ?? '').length).toBeGreaterThan(0);
    }
    expect(closeBtn().textContent).toBe('\u00d7');
    expect(maxBtn().textContent).toBe('\u25a1');
  });

  it('Enter/Space reach the handler through the click the browser synthesises', () => {
    // jsdom has no button activation behaviour, so the test drives the click
    // the browser synthesises on Enter keydown / Space keyup.
    mount();
    const btn = closeBtn() as HTMLButtonElement;
    expect(btn.tabIndex).toBe(0); // in the tab order, not just focusable
    btn.focus();
    expect(document.activeElement).toBe(btn);
    fireEvent.keyDown(btn, { key: 'Enter' });
    expect(spies.closeWindow).toHaveBeenCalledTimes(0); // jsdom: no auto-activation
    fireEvent.click(btn);
    expect(spies.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('pointerdown on an idle frame raises it before the control acts', () => {
    mount(mkWin(), false);
    fireEvent.pointerDown(closeBtn(), { ...P });
    fireEvent.click(closeBtn());
    expect(spies.focusWindow).toHaveBeenCalledTimes(1);
    expect(spies.focusWindow).toHaveBeenCalledWith('w1');
    expect(spies.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('pointerdown on the already-active frame does not re-focus it', () => {
    mount(mkWin(), true);
    fireEvent.pointerDown(header(), { ...P });
    expect(spies.focusWindow).toHaveBeenCalledTimes(0);
  });

  it('the chrome button strip swallows pointerdown so no drag starts', () => {
    mount();
    const strip = splitBtn().parentElement as HTMLElement;
    fireEvent.pointerDown(strip, { ...P, clientX: 500, clientY: 210 });
    fireEvent.pointerMove(strip, { ...P, buttons: 1, clientX: 700, clientY: 400 });
    fireEvent.pointerUp(strip, { ...P, buttons: 0, clientX: 700, clientY: 400 });
    expect(spies.moveWindow).toHaveBeenCalledTimes(0);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
  });
});

// ── title-bar drag + snap ───────────────────────────────────────────────────

describe('title-bar drag drives moveWindow and the snap assist', () => {
  it('a free drag commits the translated position and shows no preview', () => {
    mount();
    dragTitle(500, 210, [[560, 240]]);
    expect(spies.moveWindow).toHaveBeenCalledWith('w1', 460, 230);
    expect(preview()).toBeNull();
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
  });

  it('dragging to the top arms the zone: live preview, then applySnap on release', () => {
    mount();
    const bar = header();
    fireEvent.pointerDown(bar, { ...P, clientX: 500, clientY: 210 });
    fireEvent.pointerMove(bar, { ...P, buttons: 1, clientX: 500, clientY: 10 });
    expect(spies.moveWindow).toHaveBeenCalledWith('w1', 400, 0);
    const overlay = preview();
    expect(overlay).not.toBeNull();
    expect(overlay!.getAttribute('aria-hidden')).toBe('true');
    // overlay is authored in viewport space, rendered in frame-local coords
    expect(overlay!.style.width).toBe('1200px');
    expect(overlay!.style.left).toBe('-400px');
    expect(overlay!.style.top).toBe('-200px');
    fireEvent.pointerUp(bar, { ...P, buttons: 0, clientX: 500, clientY: 10 });
    expect(spies.applySnap).toHaveBeenCalledTimes(1);
    expect(spies.applySnap).toHaveBeenCalledWith('w1', 'top');
    expect(preview()).toBeNull();
  });

  it('a release outside any zone leaves the window free-floating', () => {
    mount();
    dragTitle(500, 210, [[600, 400]]);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
    expect(preview()).toBeNull();
  });

  it('B1 regression: a zero-movement click on an edge-parked window never snaps', () => {
    mount(mkWin({ rect: { x: 4, y: 200, w: 400, h: 300 } }));
    dragTitle(100, 210, []);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
    expect(spies.moveWindow).toHaveBeenCalledTimes(0);
  });

  it('sub-threshold jitter (<=2px) is still a click, not a drag', () => {
    mount(mkWin({ rect: { x: 4, y: 200, w: 400, h: 300 } }));
    dragTitle(100, 210, [[101, 211]]);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
  });

  it('the drag is clamped so 60px of the title stays inside the viewport', () => {
    mount();
    dragTitle(500, 210, [[2500, 210]]);
    expect(spies.moveWindow).toHaveBeenLastCalledWith('w1', 1140, 200);
  });

  it('y is clamped to the title-bar floor at the bottom edge', () => {
    mount();
    dragTitle(500, 210, [[500, 2000]]);
    expect(spies.moveWindow).toHaveBeenLastCalledWith('w1', 400, 764);
  });

  it('a maximized window cannot be dragged at all', () => {
    mount(mkWin({ maximized: true, rect: { x: 0, y: 0, w: 1200, h: 800 } }));
    dragTitle(600, 20, [[900, 400]]);
    expect(spies.moveWindow).toHaveBeenCalledTimes(0);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
  });

  it('a non-primary button press never opens a drag session', () => {
    mount();
    const bar = header();
    fireEvent.pointerDown(bar, { ...P, button: 2, clientX: 500, clientY: 210 });
    fireEvent.pointerMove(bar, { ...P, buttons: 2, clientX: 900, clientY: 500 });
    fireEvent.pointerUp(bar, { ...P, buttons: 0, clientX: 900, clientY: 500 });
    expect(spies.moveWindow).toHaveBeenCalledTimes(0);
  });

  it('BUG-D34-1: pointercancel aborts the drag — no snap commit, geometry restored', () => {
    // `onPointerCancel` must NOT share the release path: a gesture the
    // platform steals (system touch gesture, window blur, context menu) means
    // the user never released the button, so the armed 'top' zone is
    // discarded and the live move is put back where it started.
    mount();
    const bar = header();
    fireEvent.pointerDown(bar, { ...P, clientX: 500, clientY: 210 });
    fireEvent.pointerMove(bar, { ...P, buttons: 1, clientX: 500, clientY: 10 });
    expect(spies.moveWindow).toHaveBeenLastCalledWith('w1', 400, 0);
    expect(preview()).not.toBeNull();
    spies.moveWindow.mockClear();
    fireEvent.pointerCancel(bar, { ...P, clientX: 500, clientY: 10 });
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
    expect(spies.moveWindow).toHaveBeenCalledTimes(1);
    expect(spies.moveWindow).toHaveBeenCalledWith('w1', 400, 200); // pre-drag rect
    expect(preview()).toBeNull();
    fireEvent.pointerMove(bar, { ...P, buttons: 1, clientX: 900, clientY: 600 });
    expect(spies.moveWindow).toHaveBeenCalledTimes(1); // session terminated
  });

  it('restores a live-moved drag when the frame unmounts before pointerup', () => {
    const { unmount } = render(<WindowFrame win={mkWin()} viewport={VP} active />);
    const bar = header();
    fireEvent.pointerDown(bar, { ...P, clientX: 500, clientY: 210 });
    fireEvent.pointerMove(bar, { ...P, buttons: 1, clientX: 560, clientY: 240 });
    expect(spies.moveWindow).toHaveBeenCalledWith('w1', 460, 230);

    unmount();

    expect(spies.moveWindow).toHaveBeenLastCalledWith('w1', 400, 200);
  });

  it('a cancel with no live movement is completely inert (no store write)', () => {
    mount(mkWin({ rect: { x: 4, y: 200, w: 400, h: 300 } }));
    const bar = header();
    fireEvent.pointerDown(bar, { ...P, clientX: 100, clientY: 210 });
    fireEvent.pointerCancel(bar, { ...P, clientX: 100, clientY: 210 });
    expect(spies.moveWindow).toHaveBeenCalledTimes(0);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
    expect(preview()).toBeNull();
  });

  it('cancel really puts the window back on the singleton and keeps restoreRect free', () => {
    windowManager.openWindow({ panel: 'master-alarm', title: TITLE, rect: mkWin().rect });
    mount();
    const bar = header();
    fireEvent.pointerDown(bar, { ...P, clientX: 500, clientY: 210 });
    fireEvent.pointerMove(bar, { ...P, buttons: 1, clientX: 500, clientY: 10 });
    expect(windowManager.getSnapshot().windows[0]!.rect.y).toBe(0);
    fireEvent.pointerCancel(bar, { ...P, clientX: 500, clientY: 10 });
    const w = windowManager.getSnapshot().windows[0]!;
    expect(w.rect).toEqual({ x: 400, y: 200, w: 400, h: 300 });
    expect(w.restoreRect).toBeUndefined(); // never consumed by an aborted snap
    expect(w.maximized).toBe(false);
  });
});

// ── resize handles ──────────────────────────────────────────────────────────

describe('resize handles', () => {
  it('renders all eight resize edges as keyboard-operable separators', () => {
    mount();
    const edges = Array.from(
      frameRoot().querySelectorAll<HTMLElement>('[data-resize-edge]'),
    ).map((el) => el.getAttribute('data-resize-edge'));
    expect(edges.sort().join(',')).toBe('e,n,ne,nw,s,se,sw,w');
    // Keyboard parity (audit): handles are focusable separators that resize
    // on arrows, not aria-hidden pointer-only surfaces.
    const se = handle('se');
    expect(se.getAttribute('role')).toBe('separator');
    expect(se.getAttribute('aria-label')).toContain('Resize south-east');
    expect(se.getAttribute('aria-valuetext')).toContain('width 400');
    expect(se.tabIndex).toBe(0);
    expect(se.getAttribute('aria-hidden')).toBeNull();
  });

  it('arrow keys on a handle resize through resizeWindow, with Shift for coarse steps', () => {
    mount();
    const east = handle('e');
    fireEvent.keyDown(east, { key: 'ArrowRight' });
    // 4 px default step: w 400 → 404, x/y/h untouched.
    expect(spies.resizeWindow).toHaveBeenLastCalledWith('w1', { x: 400, y: 200, w: 404, h: 300 });
    fireEvent.keyDown(east, { key: 'ArrowRight', shiftKey: true });
    // 16 px coarse step from the current geometry (404 + 16 = 420, but the
    // handler reads win.rect from props — a static mount never re-renders, so
    // both steps start from the last committed rect only via the store, and
    // the component re-derives from the SAME win.rect prop: 400 + 16 = 416).
    expect(spies.resizeWindow).toHaveBeenLastCalledWith('w1', { x: 400, y: 200, w: 416, h: 300 });
    // A vertical arrow on an east handle is inert (no height change).
    spies.resizeWindow.mockClear();
    fireEvent.keyDown(east, { key: 'ArrowUp' });
    expect(spies.resizeWindow).toHaveBeenCalledTimes(0);
  });

  it('a west handle keeps the opposite corner pinned through the same pure math', () => {
    mount();
    const west = handle('w');
    fireEvent.keyDown(west, { key: 'ArrowLeft' });
    // resizeRect on 'w' grows westward: w 400 → 404, x 400 → 396.
    expect(spies.resizeWindow).toHaveBeenLastCalledWith('w1', { x: 396, y: 200, w: 404, h: 300 });
  });

  it('an east drag grows the width and leaves x/y/h alone', () => {
    mount();
    dragHandle('e', 800, 350, 860, 350);
    expect(spies.resizeWindow).toHaveBeenCalledWith('w1', { x: 400, y: 200, w: 460, h: 300 });
  });

  it('a north drag moves the origin with the edge (south edge stays pinned)', () => {
    mount();
    dragHandle('n', 600, 200, 600, 250);
    expect(spies.resizeWindow).toHaveBeenCalledWith('w1', { x: 400, y: 250, w: 400, h: 250 });
  });

  it('the shrink clamp uses the panel registry minSize', () => {
    mount();
    dragHandle('e', 800, 350, 300, 350);
    expect(spies.resizeWindow).toHaveBeenCalledWith('w1', { x: 400, y: 200, w: 300, h: 300 });
  });

  it('a panel without minSize falls back to the 280x160 floor', () => {
    mount(mkWin({ panel: 'no-min' }));
    dragHandle('s', 600, 500, 600, -600);
    expect(spies.resizeWindow).toHaveBeenCalledWith('w1', { x: 400, y: 200, w: 400, h: 160 });
  });

  it('a resize never arms the snap assist', () => {
    mount();
    dragHandle('w', 400, 350, 8, 350);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
    expect(preview()).toBeNull();
  });

  it('maximized windows expose no resize handles', () => {
    mount(mkWin({ maximized: true }));
    expect(frameRoot().querySelectorAll('[data-resize-edge]').length).toBe(0);
  });
});

// ── double-click ────────────────────────────────────────────────────────────

describe('title-bar double-click', () => {
  it('a plain float maximizes', () => {
    mount();
    fireEvent.doubleClick(header(), { clientX: 500, clientY: 210 });
    expect(spies.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(spies.toggleMaximize).toHaveBeenCalledWith('w1');
  });

  it('a snapped (non-maximized) window un-snaps instead', () => {
    mount(mkWin({ restoreRect: { x: 400, y: 200, w: 400, h: 300 } }));
    fireEvent.doubleClick(header(), { clientX: 500, clientY: 210 });
    expect(spies.applySnap).toHaveBeenCalledTimes(1);
    expect(spies.applySnap).toHaveBeenCalledWith('w1', null);
    expect(spies.toggleMaximize).toHaveBeenCalledTimes(0);
  });

  it('m6: a double-click landing on a chrome button is not the header gesture', () => {
    mount(mkWin({ restoreRect: { x: 400, y: 200, w: 400, h: 300 } }));
    fireEvent.doubleClick(screen.getByLabelText(`Close ${TITLE}`), { clientX: 780, clientY: 210 });
    expect(spies.toggleMaximize).toHaveBeenCalledTimes(0);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
    expect(spies.closeWindow).toHaveBeenCalledTimes(0);
  });
});

// ── SPLIT flyout ────────────────────────────────────────────────────────────

describe('SPLIT snap-layout flyout', () => {
  it('closed by default with the trigger exposing expanded/controls state', () => {
    mount();
    expect(flyout()).toBeNull();
    expect(splitBtn().getAttribute('aria-expanded')).toBe('false');
    expect(splitBtn().getAttribute('aria-controls')).toBe('wm-split-flyout-w1');
    expect(splitBtn().getAttribute('aria-label')).toBe(`Split ${TITLE}`);
  });

  it('opens with three halves and four quarters, each named for its zone', () => {
    mount();
    fireEvent.click(splitBtn());
    expect(flyout()).not.toBeNull();
    expect(splitBtn().getAttribute('aria-expanded')).toBe('true');
    expect(flyout()!.getAttribute('id')).toBe('wm-split-flyout-w1');
    expect(document.querySelectorAll('[data-split-zone]').length).toBe(7);
    for (const label of ['Snap LEFT', 'Snap RIGHT', 'Snap maximize', 'Snap TL', 'Snap BR']) {
      const thumb = screen.getByRole('button', { name: label }) as HTMLButtonElement;
      expect(thumb.tagName).toBe('BUTTON');
      expect(thumb.tabIndex).toBe(0);
    }
    expect(flyout()!.textContent).toContain('SPLIT:');
  });

  it('picking a quarter snaps the window, closes the flyout and refocuses the trigger', () => {
    mount();
    fireEvent.click(splitBtn());
    const btn = splitBtn();
    btn.focus();
    fireEvent.click(zoneThumb('br'));
    expect(spies.snapToLayout).toHaveBeenCalledTimes(1);
    expect(spies.snapToLayout).toHaveBeenCalledWith('w1', 'br');
    expect(flyout()).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('the flyout really re-geometries the window on the singleton store', () => {
    windowManager.openWindow({ panel: 'master-alarm', title: TITLE, rect: mkWin().rect });
    mount();
    fireEvent.click(splitBtn());
    fireEvent.click(zoneThumb('left'));
    const w = windowManager.getSnapshot().windows[0]!;
    expect(w.rect).toEqual({ x: 0, y: 0, w: 592, h: 800 });
    expect(w.restoreRect).toEqual({ x: 400, y: 200, w: 400, h: 300 });
  });

  it('a second click on the trigger toggles it shut', () => {
    mount();
    fireEvent.click(splitBtn());
    expect(flyout()).not.toBeNull();
    fireEvent.click(splitBtn());
    expect(flyout()).toBeNull();
    expect(spies.snapToLayout).toHaveBeenCalledTimes(0);
  });

  it('traps Tab inside the open SPLIT flyout and wraps at both ends', () => {
    mount();
    fireEvent.click(splitBtn());
    const buttons = Array.from(flyout()!.querySelectorAll<HTMLButtonElement>('button'));
    expect(buttons.length).toBeGreaterThan(1);
    const first = buttons[0];
    const last = buttons[buttons.length - 1];

    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(document.activeElement ?? last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });

  it('consumes a trapped Tab before another document-level handler sees it', () => {
    const competingHandler = vi.fn();
    document.addEventListener('keydown', competingHandler);
    mount();
    fireEvent.click(splitBtn());
    const first = flyout()!.querySelector<HTMLButtonElement>('button')!;
    first.focus();

    try {
      fireEvent.keyDown(first, { key: 'Tab' });
      expect(competingHandler).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', competingHandler);
    }
  });

  it('Escape dismisses the flyout and hands focus back to the trigger', () => {
    mount();
    fireEvent.click(splitBtn());
    const btn = splitBtn();
    btn.focus();
    expect(document.activeElement).toBe(btn);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(flyout()).toBeNull();
    expect(document.activeElement).toBe(btn);
    expect(spies.snapToLayout).toHaveBeenCalledTimes(0);
  });

  it('pointerdown outside dismisses, pointerdown inside does not', () => {
    mount();
    fireEvent.click(splitBtn());
    fireEvent.pointerDown(flyout()!, { ...P });
    expect(flyout()).not.toBeNull();
    fireEvent.pointerDown(document.body, { ...P });
    expect(flyout()).toBeNull();
  });

  it('Escape while closed is inert, and the flyout still opens afterwards', () => {
    mount();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(flyout()).toBeNull();
    expect(spies.snapToLayout).toHaveBeenCalledTimes(0);
    expect(spies.applySnap).toHaveBeenCalledTimes(0);
    fireEvent.click(splitBtn());
    expect(flyout()).not.toBeNull();
  });

  it('the flyout is per-window: two frames do not share the open state', () => {
    render(
      <>
        <WindowFrame win={mkWin()} viewport={VP} active />
        <WindowFrame win={mkWin({ id: 'w2', title: 'TELEMETRY STRIPS' })} viewport={VP} active={false} />
      </>,
    );
    const first = document.querySelector('[data-split-window="w1"]') as HTMLElement;
    const second = document.querySelector('[data-split-window="w2"]') as HTMLElement;
    fireEvent.click(first);
    expect(document.querySelector('#wm-split-flyout-w1')).not.toBeNull();
    expect(document.querySelector('#wm-split-flyout-w2')).toBeNull();
    expect(second.getAttribute('aria-expanded')).toBe('false');
    expect(first.getAttribute('data-split-window')).toBe('w1');
  });
});
