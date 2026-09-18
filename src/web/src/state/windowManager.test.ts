/**
 * W4A (2026-09-19): windowManager test suite.
 *
 * The pure core is exercised directly (open/close/focus/move/resize/maximize/
 * snap/cascade/order), including the reference-equality no-op contract and a
 * structuredClone freeze-test proving no pure op mutates its input layout.
 * Serialisation coverage round-trips a live layout and rejects garbage
 * ('', 'null', missing fields, NaN rects, duplicate ids) with null instead of
 * throwing. Store coverage drives the module singleton (viewport-aware
 * actions, versioned snapshots, notify-only-on-change) and the jsdom-safe
 * localStorage persistence keys per console position.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applySnap,
  bringToFrontOrder,
  cascadeRect,
  closeWindow,
  deserialize,
  emptyLayout,
  focusWindow,
  moveWindow,
  openWindow,
  resizeWindow,
  serialize,
  snapZoneFor,
  toggleMaximize,
  toggleMinimize,
  windowManager,
  CASCADE_BASE_PX,
  CASCADE_STEP_PX,
  MIN_WIN_H,
  MIN_WIN_W,
  WM_STORAGE_PREFIX,
  type Viewport,
  type WinRect,
  type WindowLayout,
  type WindowSnapshot,
} from './windowManager';

const VP: Viewport = { w: 1200, h: 800 };

const R = (x: number, y: number, w: number, h: number): WinRect => ({ x, y, w, h });

/** Layout with n opened windows (rects default-cascaded by the caller). */
function openN(n: number): WindowLayout {
  let l = emptyLayout();
  for (let i = 0; i < n; i += 1) {
    l = openWindow(l, { panel: `p${i}`, title: `Panel ${i}`, rect: cascadeRect(l.windows, VP) });
  }
  return l;
}

// ── openWindow ──────────────────────────────────────────────────────────────

describe('openWindow', () => {
  it('assigns unique w${n} ids and ascending z from nextZ', () => {
    const l = openN(3);
    expect(l.windows.map((w) => w.id)).toEqual(['w1', 'w2', 'w3']);
    expect(l.windows.map((w) => w.z)).toEqual([1, 2, 3]);
    expect(l.nextZ).toBe(4);
  });

  it('reuses the freed id only after the max suffix (unique within layout)', () => {
    let l = openN(3);
    l = closeWindow(l, 'w2');
    l = openWindow(l, { panel: 'x', title: 'X', rect: R(0, 0, 300, 200) });
    const ids = l.windows.map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length); // all unique
    expect(ids).toContain('w4'); // max suffix + 1
  });

  it('new window starts floating (not minimized/maximized, no restoreRect)', () => {
    const l = openN(1);
    const w = l.windows[0];
    expect(w.minimized).toBe(false);
    expect(w.maximized).toBe(false);
    expect(w.restoreRect).toBeUndefined();
  });
});

// ── closeWindow ─────────────────────────────────────────────────────────────

describe('closeWindow', () => {
  it('removes exactly the targeted window', () => {
    let l = openN(3);
    l = closeWindow(l, 'w2');
    expect(l.windows.map((w) => w.id)).toEqual(['w1', 'w3']);
  });

  it('unknown id returns the SAME layout reference (no-op)', () => {
    const l = openN(2);
    expect(closeWindow(l, 'nope')).toBe(l);
  });
});

// ── focusWindow ─────────────────────────────────────────────────────────────

describe('focusWindow', () => {
  it('raises the focused window to the top z and bumps nextZ', () => {
    const l0 = openN(3); // z = 1,2,3; nextZ = 4
    const l1 = focusWindow(l0, 'w1');
    const w1 = l1.windows.find((w) => w.id === 'w1')!;
    expect(w1.z).toBe(4); // old nextZ
    expect(l1.nextZ).toBe(5);
    expect(bringToFrontOrder(l1)[0]).toBe('w1');
  });

  it('leaves every other window z untouched', () => {
    const l0 = openN(3);
    const l1 = focusWindow(l0, 'w1');
    const others = l1.windows.filter((w) => w.id !== 'w1').map((w) => w.z).sort((a, b) => a - b);
    expect(others).toEqual([2, 3]);
  });

  it('focusing the already-frontmost window is a reference no-op', () => {
    const l = openN(2); // w2 is frontmost (z = 2 = nextZ-1)
    expect(focusWindow(l, 'w2')).toBe(l);
  });

  it('unknown id is a reference no-op', () => {
    const l = openN(1);
    expect(focusWindow(l, 'ghost')).toBe(l);
  });
});

// ── moveWindow ──────────────────────────────────────────────────────────────

describe('moveWindow', () => {
  it('moves freely within bounds', () => {
    let l = openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(100, 100, 400, 300) });
    l = moveWindow(l, 'w1', 250, 180, VP);
    expect(l.windows[0].rect).toEqual(R(250, 180, 400, 300));
  });

  it('clamps y ≥ 0 when dragged above the top edge', () => {
    let l = openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(100, 100, 400, 300) });
    l = moveWindow(l, 'w1', 100, -500, VP);
    expect(l.windows[0].rect.y).toBe(0);
  });

  it('keeps ≥ 60 px of the title bar inside the left edge (x + w ≥ 60)', () => {
    let l = openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(100, 100, 400, 300) });
    l = moveWindow(l, 'w1', -398, 40, VP);
    const r = l.windows[0].rect;
    expect(r.x + r.w).toBeGreaterThanOrEqual(60);
    expect(r.x + r.w).toBe(60); // clamped exactly to the grab margin
  });

  it('keeps ≥ 60 px of the title bar inside the right edge', () => {
    let l = openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(100, 100, 400, 300) });
    l = moveWindow(l, 'w1', VP.w + 500, 40, VP);
    expect(l.windows[0].rect.x).toBe(VP.w - 60);
  });

  it('unknown id is a reference no-op', () => {
    const l = openN(1);
    expect(moveWindow(l, 'ghost', 0, 0, VP)).toBe(l);
  });
});

// ── resizeWindow ────────────────────────────────────────────────────────────

describe('resizeWindow', () => {
  it('clamps to the 280×160 minimum', () => {
    let l = openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(10, 10, 400, 300) });
    l = resizeWindow(l, 'w1', R(10, 10, 50, 20));
    expect(l.windows[0].rect.w).toBe(MIN_WIN_W);
    expect(l.windows[0].rect.h).toBe(MIN_WIN_H);
  });

  it('accepts sizes above the minimum unchanged', () => {
    let l = openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(10, 10, 400, 300) });
    l = resizeWindow(l, 'w1', R(5, 6, 500, 250));
    expect(l.windows[0].rect).toEqual(R(5, 6, 500, 250));
  });
});

// ── toggleMaximize ──────────────────────────────────────────────────────────

describe('toggleMaximize', () => {
  it('maximizing stores restoreRect and fills the viewport', () => {
    const l0 = openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(70, 80, 400, 300) });
    const l1 = toggleMaximize(l0, 'w1', VP);
    const w = l1.windows[0];
    expect(w.maximized).toBe(true);
    expect(w.rect).toEqual(R(0, 0, VP.w, VP.h));
    expect(w.restoreRect).toEqual(R(70, 80, 400, 300));
  });

  it('un-maximizing restores the EXACT previous rect and drops restoreRect', () => {
    const l0 = openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(70, 80, 400, 300) });
    const l2 = toggleMaximize(toggleMaximize(l0, 'w1', VP), 'w1', VP);
    const w = l2.windows[0];
    expect(w.maximized).toBe(false);
    expect(w.rect).toEqual(R(70, 80, 400, 300));
    expect(w.restoreRect).toBeUndefined();
  });

  it('unknown id is a reference no-op', () => {
    const l = openN(1);
    expect(toggleMaximize(l, 'ghost', VP)).toBe(l);
  });
});

// ── toggleMinimize ──────────────────────────────────────────────────────────

describe('toggleMinimize', () => {
  it('flips minimized both ways without touching rect or z', () => {
    let l = openN(1);
    const before = l.windows[0];
    l = toggleMinimize(l, 'w1');
    expect(l.windows[0].minimized).toBe(true);
    l = toggleMinimize(l, 'w1');
    expect(l.windows[0].minimized).toBe(false);
    expect(l.windows[0].rect).toEqual(before.rect);
    expect(l.windows[0].z).toBe(before.z);
  });
});

// ── snapZoneFor ─────────────────────────────────────────────────────────────

describe('snapZoneFor', () => {
  it('title bar near the top edge → "top"', () => {
    expect(snapZoneFor(R(400, 4, 400, 300), VP)).toBe('top');
    expect(snapZoneFor(R(400, 12, 400, 300), VP)).toBe('top'); // boundary inclusive
  });

  it('left edge near x=0 → "left"', () => {
    expect(snapZoneFor(R(2, 300, 400, 300), VP)).toBe('left');
    expect(snapZoneFor(R(-12, 300, 400, 300), VP)).toBe('left');
  });

  it('right edge near viewport.w → "right"', () => {
    expect(snapZoneFor(R(VP.w - 400 - 5, 300, 400, 300), VP)).toBe('right');
  });

  it('dead center → null', () => {
    expect(snapZoneFor(R(400, 300, 400, 300), VP)).toBeNull();
  });

  it('top wins over left at the corner', () => {
    expect(snapZoneFor(R(0, 0, 400, 300), VP)).toBe('top');
  });
});

// ── applySnap ───────────────────────────────────────────────────────────────

describe('applySnap', () => {
  const floated = () =>
    openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(100, 100, 400, 300) });

  it('left: half viewport minus gutter at x=0, full height', () => {
    const l = applySnap(floated(), 'w1', 'left', VP);
    const w = l.windows[0];
    expect(w.rect).toEqual(R(0, 0, VP.w / 2 - 8, VP.h));
    expect(w.maximized).toBe(false);
    expect(w.restoreRect).toEqual(R(100, 100, 400, 300));
  });

  it('right: half viewport minus gutter flush to the right edge', () => {
    const l = applySnap(floated(), 'w1', 'right', VP);
    const r = l.windows[0].rect;
    expect(r.w).toBe(VP.w / 2 - 8);
    expect(r.x + r.w).toBe(VP.w);
    expect(r.x).toBe(VP.w / 2 + 8);
  });

  it('top: full viewport and maximized=true', () => {
    const l = applySnap(floated(), 'w1', 'top', VP);
    const w = l.windows[0];
    expect(w.rect).toEqual(R(0, 0, VP.w, VP.h));
    expect(w.maximized).toBe(true);
  });

  it('null restores the floating rect captured by the first snap', () => {
    let l = applySnap(floated(), 'w1', 'left', VP);
    l = applySnap(l, 'w1', 'right', VP); // re-snap keeps the ORIGINAL restoreRect
    expect(l.windows[0].restoreRect).toEqual(R(100, 100, 400, 300));
    l = applySnap(l, 'w1', null, VP);
    const w = l.windows[0];
    expect(w.rect).toEqual(R(100, 100, 400, 300));
    expect(w.maximized).toBe(false);
    expect(w.restoreRect).toBeUndefined();
  });

  it('null with nothing to restore is a reference no-op', () => {
    const l = floated();
    expect(applySnap(l, 'w1', null, VP)).toBe(l);
  });

  it('unknown id is a reference no-op', () => {
    const l = floated();
    expect(applySnap(l, 'ghost', 'left', VP)).toBe(l);
  });
});

// ── cascadeRect ─────────────────────────────────────────────────────────────

describe('cascadeRect', () => {
  it('offsets by 60 px per existing window', () => {
    const a = cascadeRect([], VP);
    const b = cascadeRect(openN(1).windows, VP);
    expect(b.x - a.x).toBe(CASCADE_STEP_PX);
    expect(b.y - a.y).toBe(CASCADE_STEP_PX);
  });

  it('wraps back to the base origin after 8 slots', () => {
    const eight = cascadeRect(openN(8).windows, VP);
    expect(eight.x).toBe(CASCADE_BASE_PX);
    expect(eight.y).toBe(CASCADE_BASE_PX);
  });

  it('clamps the window fully inside a small viewport', () => {
    const r = cascadeRect(openN(7).windows, { w: 500, h: 400 });
    expect(r.x + r.w).toBeLessThanOrEqual(500);
    expect(r.y + r.h).toBeLessThanOrEqual(400);
  });
});

// ── bringToFrontOrder ───────────────────────────────────────────────────────

describe('bringToFrontOrder', () => {
  it('lists ids strictly by descending z', () => {
    let l = openN(3);
    l = focusWindow(l, 'w1'); // w1 jumps to top
    expect(bringToFrontOrder(l)).toEqual(['w1', 'w3', 'w2']);
  });
});

// ── purity (no op mutates its input) ────────────────────────────────────────

describe('purity', () => {
  it('every pure op leaves the input layout deep-equal to a clone', () => {
    const base = openN(3);
    const snapshot = structuredClone(base);
    openWindow(base, { panel: 'q', title: 'Q', rect: R(1, 2, 300, 200) });
    closeWindow(base, 'w2');
    focusWindow(base, 'w1');
    moveWindow(base, 'w1', -999, -999, VP);
    resizeWindow(base, 'w1', R(0, 0, 1, 1));
    toggleMaximize(base, 'w1', VP);
    toggleMinimize(base, 'w1');
    applySnap(base, 'w1', 'left', VP);
    bringToFrontOrder(base);
    expect(base).toEqual(snapshot);
  });

  it('returned windows are new objects, untouched siblings keep identity', () => {
    const base = openN(3);
    const moved = moveWindow(base, 'w2', 300, 300, VP);
    expect(moved).not.toBe(base);
    expect(moved.windows[1]).not.toBe(base.windows[1]);
    expect(moved.windows[0]).toBe(base.windows[0]); // sibling identity preserved
  });
});

// ── serialize / deserialize ─────────────────────────────────────────────────

describe('serialize/deserialize', () => {
  it('round-trips a mutated layout exactly', () => {
    let l = openN(2);
    l = toggleMaximize(l, 'w1', VP);
    l = focusWindow(l, 'w2');
    const back = deserialize(serialize(l));
    expect(back).toEqual(l);
  });

  it("rejects '' and 'null' with null (never throws)", () => {
    expect(deserialize('')).toBeNull();
    expect(deserialize('null')).toBeNull();
  });

  it('rejects missing/malformed fields', () => {
    expect(deserialize('{}')).toBeNull();
    expect(deserialize('{"windows":[],"nextZ":"x"}')).toBeNull();
    expect(deserialize('{"windows":[{}],"nextZ":1}')).toBeNull();
    expect(deserialize('{"windows":[{"id":"w1","panel":"p","title":"t","rect":{"x":0,"y":0,"w":300,"h":200},"z":1}],"nextZ":2}')).toBeNull(); // missing minimized/maximized
  });

  it('rejects NaN rects (JSON null trick) and non-positive sizes', () => {
    // JSON.stringify(NaN) → "null", so a NaN rect arrives as a null field.
    const nanish = JSON.stringify({
      windows: [
        { id: 'w1', panel: 'p', title: 't', rect: { x: NaN, y: 0, w: 300, h: 200 }, z: 1, minimized: false, maximized: false },
      ],
      nextZ: 2,
    });
    expect(deserialize(nanish)).toBeNull();
    expect(deserialize('{"windows":[{"id":"w1","panel":"p","title":"t","rect":{"x":0,"y":0,"w":0,"h":200},"z":1,"minimized":false,"maximized":false}],"nextZ":2}')).toBeNull();
  });

  it('rejects duplicate ids and total garbage', () => {
    expect(deserialize('not json at all')).toBeNull();
    const dup = serialize({
      windows: [
        { id: 'w1', panel: 'p', title: 't', rect: R(0, 0, 300, 200), z: 1, minimized: false, maximized: false },
        { id: 'w1', panel: 'p', title: 't', rect: R(0, 0, 300, 200), z: 2, minimized: false, maximized: false },
      ],
      nextZ: 3,
    });
    expect(deserialize(dup)).toBeNull();
  });
});

// ── store singleton ─────────────────────────────────────────────────────────

describe('windowManager store', () => {
  beforeEach(() => {
    windowManager.reset();
    windowManager.setViewport(VP);
  });

  afterEach(() => {
    localStorage.clear();
    windowManager.reset();
  });

  it('openWindow without a rect cascades against the current viewport', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'b', title: 'B' });
    const snap = windowManager.getSnapshot();
    expect(snap.windows).toHaveLength(2);
    expect(snap.windows[1].rect.x - snap.windows[0].rect.x).toBe(CASCADE_STEP_PX);
  });

  it('actions bump version and notify subscribers only on real changes', () => {
    const seen: WindowSnapshot[] = [];
    const un = windowManager.subscribe((s) => seen.push(s));
    const v0 = windowManager.getSnapshot().version;
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.closeWindow('ghost'); // no-op → no notification
    windowManager.focusWindow('w1'); // already frontmost → no-op
    un();
    expect(seen).toHaveLength(1);
    expect(windowManager.getSnapshot().version).toBe(v0 + 1);
  });

  it('viewport-aware move uses the CURRENT viewport', () => {
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(100, 100, 400, 300) });
    windowManager.setViewport({ w: 600, h: 400 });
    windowManager.moveWindow('w1', 9999, 9999);
    const r = windowManager.getSnapshot().windows[0].rect;
    expect(r.x).toBe(600 - 60);
    expect(r.y).toBe(400 - 36);
  });

  it('setViewport ignores malformed sizes', () => {
    windowManager.setViewport({ w: NaN, h: 10 });
    expect(windowManager.getViewport()).toEqual(VP);
  });

  it('save/load round-trips through localStorage under the position key', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.toggleMaximize('w1');
    windowManager.saveToStorage('pos42');
    expect(localStorage.getItem(WM_STORAGE_PREFIX + 'pos42')).toBeTruthy();

    windowManager.reset();
    expect(windowManager.getSnapshot().windows).toHaveLength(0);
    expect(windowManager.loadFromStorage('pos42')).toBe(true);
    const snap = windowManager.getSnapshot();
    expect(snap.windows).toHaveLength(1);
    expect(snap.windows[0].maximized).toBe(true);
    expect(snap.windows[0].restoreRect).toBeTruthy();
  });

  it('loadFromStorage: missing key → false; garbage → false, state untouched', () => {
    expect(windowManager.loadFromStorage('nobody')).toBe(false);
    localStorage.setItem(WM_STORAGE_PREFIX + 'bad', '{{{');
    windowManager.openWindow({ panel: 'a', title: 'A' });
    expect(windowManager.loadFromStorage('bad')).toBe(false);
    expect(windowManager.getSnapshot().windows).toHaveLength(1); // unchanged
  });

  it('clearStorage removes the key', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.saveToStorage('posX');
    windowManager.clearStorage('posX');
    expect(localStorage.getItem(WM_STORAGE_PREFIX + 'posX')).toBeNull();
    expect(windowManager.loadFromStorage('posX')).toBe(false);
  });

  it('per-position keys do not leak between consoles', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.saveToStorage('left');
    windowManager.reset();
    windowManager.openWindow({ panel: 'b', title: 'B' });
    windowManager.openWindow({ panel: 'b2', title: 'B2' });
    windowManager.saveToStorage('right');
    expect(windowManager.loadFromStorage('left')).toBe(true);
    expect(windowManager.getSnapshot().windows).toHaveLength(1);
    expect(windowManager.loadFromStorage('right')).toBe(true);
    expect(windowManager.getSnapshot().windows).toHaveLength(2);
  });
});
