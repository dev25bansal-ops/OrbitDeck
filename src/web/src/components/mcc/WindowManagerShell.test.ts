/**
 * D-40 (2026-09-22): keyboardTargetId — which window a Ctrl+Alt WM binding
 * acts on, now that the store carries a real `focusedId`.
 *
 * Division of labour: windowManager.test.ts owns the STORE side (the field's
 * set/raise/close/move transitions and its persistence contract). This file
 * owns the resolution ORDER the shell applies to it — store focus first, the
 * `[data-window-id]` DOM ancestor second, topmost-z last — because those three
 * sources disagree in exactly the cases that matter to an operator:
 *  - focus is on the taskbar chrome, so the DOM has nothing to say;
 *  - a background window holds the store's focus while another one is on top;
 *  - a payload written before the field existed records no focus at all.
 *
 * House rules followed (see WindowFrame.test.tsx): plain DOM assertions, ZERO
 * jest-dom matchers, and no shell RENDER here — mounting WindowManagerShell
 * would boot every lazy panel (three / recharts) to test a pure lookup.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  deserialize,
  emptyLayout,
  focusWindow,
  openWindow,
  toggleMinimize,
  type WinRect,
  type WindowState,
} from '../../state/windowManager';
import { keyboardTargetId, windowIdFromNode } from './keyboardFocusTarget';

const R = (x = 0, y = 0, w = 400, h = 300): WinRect => ({ x, y, w, h });

const win = (id: string, z: number, minimized = false): WindowState => ({
  id,
  panel: `panel-${id}`,
  title: id.toUpperCase(),
  rect: R(z * 10, z * 10),
  z,
  minimized,
  maximized: false,
});

/** w1 sits BEHIND w2 — the pair the old z-only answer could not tell apart. */
const BACK = win('w1', 1);
const FRONT = win('w2', 5);

/** A control inside window `id`'s frame, attached to the document. */
const controlIn = (id: string): HTMLElement => {
  const frame = document.createElement('section');
  frame.setAttribute('data-window-id', id);
  const btn = document.createElement('button');
  frame.appendChild(btn);
  document.body.appendChild(frame);
  return btn;
};

/** A control that is NOT inside any frame — the taskbar chrome's stand-in. */
const controlLoose = (): HTMLElement => {
  const btn = document.createElement('button');
  document.body.appendChild(btn);
  return btn;
};

afterEach(() => {
  document.body.replaceChildren(); // no stale [data-window-id] ancestors
});

describe('keyboardTargetId (D-40): the store focus is consulted first', () => {
  it('a focused BACKGROUND window beats the topmost window when the two disagree', () => {
    // THE case: z says w2, the operator is in w1 (raised it, then clicked the
    // taskbar). Pre-D-40 the store could only answer with topmost.
    expect(keyboardTargetId([FRONT, BACK], null, 'w1')).toBe('w1');
  });

  it('the stored focus wins even while DOM focus sits inside another window', () => {
    // Documents the deliberate ordering the defect register asks for.
    const insideFront = controlIn('w2');
    expect(keyboardTargetId([FRONT, BACK], insideFront, 'w1')).toBe('w1');
  });

  it('the answer tracks a real store transition, not a hand-built id', () => {
    let l = openWindow(emptyLayout(), { panel: 'a', title: 'A', rect: R() });
    l = openWindow(l, { panel: 'b', title: 'B', rect: R(80, 80) });
    expect(keyboardTargetId(l.windows, null, l.focusedId)).toBe('w2'); // newest opened
    l = focusWindow(l, 'w1');
    expect(keyboardTargetId(l.windows, null, l.focusedId)).toBe('w1'); // raised
    l = toggleMinimize(focusWindow(l, 'w2'), 'w2'); // focused window then minimized
    expect(keyboardTargetId(l.windows, null, l.focusedId)).toBe('w1'); // stale → fall through
  });

  it('a RESTORED layout that left focus on a background window keeps it there', () => {
    // The persisted-state case the register caveat was about: w1 is on top, the
    // operator was last in w2, and the DOM has nothing to say (body focus).
    const l = deserialize(
      JSON.stringify({ windows: [win('w1', 5), win('w2', 2)], nextZ: 3, focusedId: 'w2' }),
    );
    expect(l).not.toBeNull();
    expect(keyboardTargetId(l!.windows, document.body, l!.focusedId)).toBe('w2');
  });

  it('a stored focus naming a MINIMIZED window is ignored and the topmost answers', () => {
    const minimizedFront = win('w1', 9, true);
    expect(keyboardTargetId([minimizedFront, FRONT], null, 'w1')).toBe('w2');
  });

  it('a stored focus naming NO window (dead id) is ignored and the topmost answers', () => {
    expect(keyboardTargetId([FRONT, BACK], null, 'w9')).toBe('w2');
  });

  it('an all-minimized desktop has no target even when the store names one', () => {
    expect(keyboardTargetId([win('w1', 1, true)], null, 'w1')).toBeNull();
  });
});

describe('keyboardTargetId (D-40): the DOM and topmost paths stay behind the store', () => {
  it('with no stored focus (legacy payload) the DOM ancestor still decides', () => {
    const insideBack = controlIn('w1');
    expect(keyboardTargetId([FRONT, BACK], insideBack, undefined)).toBe('w1');
  });

  it('with no stored focus the frame ancestor of document.activeElement is used', () => {
    const insideBack = controlIn('w1');
    insideBack.focus();
    expect(document.activeElement).toBe(insideBack);
    expect(keyboardTargetId([FRONT, BACK], document.activeElement, undefined)).toBe('w1');
  });

  it('a DOM ancestor naming a minimized window is skipped: topmost answers', () => {
    const insideMinimized = controlIn('w1');
    expect(
      keyboardTargetId([win('w1', 9, true), FRONT], insideMinimized, undefined),
    ).toBe('w2');
  });

  it('DOM focus outside every frame (taskbar chrome) falls back to topmost', () => {
    expect(keyboardTargetId([FRONT, BACK], controlLoose(), undefined)).toBe('w2');
    expect(keyboardTargetId([FRONT, BACK], document.body, undefined)).toBe('w2');
  });

  it('a DOM ancestor naming a window the layout no longer holds falls back to topmost', () => {
    expect(keyboardTargetId([FRONT], controlIn('w1'), undefined)).toBe('w2');
  });

  it('an empty desktop resolves to null whatever the DOM says', () => {
    const stray = controlIn('w1');
    expect(keyboardTargetId([], stray, undefined)).toBeNull();
    expect(keyboardTargetId([], null, undefined)).toBeNull();
  });
});

/**
 * D-40: `windowIdFromNode` is the lookup the shell's `focusin` listener uses to
 * keep `focusedId` truthful while the operator tabs. The listener itself is NOT
 * covered here — mounting the shell would boot every lazy panel to assert three
 * lines of wiring — so this proves the lookup, and windowManager.test.ts proves
 * what the store does with the id it is handed (records, never restacks).
 */
describe('windowIdFromNode (D-40 focus tracking)', () => {
  it('resolves a control to the frame that contains it', () => {
    expect(windowIdFromNode(controlIn('w1'))).toBe('w1');
  });

  it('resolves the frame element itself when focus lands on the frame', () => {
    const frame = document.createElement('section');
    frame.setAttribute('data-window-id', 'w7');
    document.body.appendChild(frame);
    expect(windowIdFromNode(frame)).toBe('w7');
  });

  it('returns null for shell chrome, for no node, and for an empty id', () => {
    expect(windowIdFromNode(controlLoose())).toBeNull();
    expect(windowIdFromNode(null)).toBeNull();
    expect(windowIdFromNode(undefined)).toBeNull();
    const blank = document.createElement('button');
    blank.setAttribute('data-window-id', '');
    document.body.appendChild(blank);
    expect(windowIdFromNode(blank)).toBeNull();
  });
});
