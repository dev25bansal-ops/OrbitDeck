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
 * localStorage persistence keys per console position. W6 adds the virtual
 * desks (MAIN/REDUNDANT/BACKUP switch semantics, per-desk nextZ, reset
 * clearing every stash) and the upgraded v2 persistence envelope (legacy v1
 * bare-layout compat, strict deserializeV2 validation).
 *
 * D-40 (2026-09-22) adds the store's OWN focus: `focusedId` is written by
 * open/focus/raise, cleared when that window closes (or leaves the desk),
 * persisted inside the layout, and dropped by deserialize() whenever the stored
 * value names no live window — so a payload written before the field existed
 * still loads.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applySnap,
  bringToFrontOrder,
  cascadeRect,
  closeWindow,
  DESKS,
  deserialize,
  deserializeV2,
  emptyLayout,
  focusWindow,
  moveToDesk,
  moveWindow,
  noteFocusedWindow,
  openWindow,
  refitViewport,
  resizeWindow,
  serialize,
  snapLayoutRect,
  snapToLayout,
  snapZoneFor,
  tileLayout,
  toggleMaximize,
  toggleMinimize,
  windowManager,
  CASCADE_BASE_PX,
  CASCADE_STEP_PX,
  MIN_WIN_H,
  MIN_WIN_W,
  WM_STORAGE_GLOBAL_KEY,
  WM_STORAGE_PREFIX,
  wmStorageKey,
  type DeskName,
  type TileMode,
  type Viewport,
  type WinRect,
  type WindowLayout,
  type WindowSnapshot,
  type WindowState,
} from './windowManager';
import { POSITION_IDENTITY_KEYS, CONSOLE_POSITIONS } from '../components/mcc/consolePositions';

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

// ── W5: snapLayoutRect ──────────────────────────────────────────────────────

describe('snapLayoutRect', () => {
  // VP = 1200×800 → half 592 (floor/2 − 8 gutter), halfH 392.
  it('halves match the applySnap geometry (8 px gutter, full height)', () => {
    expect(snapLayoutRect('left', VP)).toEqual(R(0, 0, 592, 800));
    expect(snapLayoutRect('right', VP)).toEqual(R(608, 0, 592, 800));
  });

  it('top = full viewport (maximize)', () => {
    expect(snapLayoutRect('top', VP)).toEqual(R(0, 0, 1200, 800));
  });

  it('quarters = half × half with the same gutter, flush to their corners', () => {
    expect(snapLayoutRect('tl', VP)).toEqual(R(0, 0, 592, 392));
    expect(snapLayoutRect('tr', VP)).toEqual(R(608, 0, 592, 392));
    expect(snapLayoutRect('bl', VP)).toEqual(R(0, 408, 592, 392));
    expect(snapLayoutRect('br', VP)).toEqual(R(608, 408, 592, 392));
    // 16 px gutter between the tl/tr pair, none at the outer edges.
    const tl = snapLayoutRect('tl', VP);
    const tr = snapLayoutRect('tr', VP);
    expect(tr.x - (tl.x + tl.w)).toBe(2 * 8);
  });

  it('tiny viewports clamp to the 280×160 minimum', () => {
    expect(snapLayoutRect('tl', { w: 400, h: 200 })).toEqual(R(0, 0, 280, 160));
    expect(snapLayoutRect('left', { w: 400, h: 200 })).toEqual(R(0, 0, 280, 200));
  });
});

// ── W5: snapToLayout ────────────────────────────────────────────────────────

describe('snapToLayout', () => {
  const floated = () =>
    openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(100, 100, 400, 300) });

  it('tl commits the quarter rect and captures the floating restoreRect', () => {
    const w = snapToLayout(floated(), 'w1', 'tl', VP).windows[0];
    expect(w.rect).toEqual(R(0, 0, 592, 392));
    expect(w.restoreRect).toEqual(R(100, 100, 400, 300));
    expect(w.maximized).toBe(false);
  });

  it('top marks maximized and fills the viewport', () => {
    const w = snapToLayout(floated(), 'w1', 'top', VP).windows[0];
    expect(w.rect).toEqual(R(0, 0, 1200, 800));
    expect(w.maximized).toBe(true);
  });

  it('re-snap keeps the ORIGINAL restoreRect (applySnap contract)', () => {
    let l = snapToLayout(floated(), 'w1', 'left', VP);
    l = snapToLayout(l, 'w1', 'br', VP);
    expect(l.windows[0].restoreRect).toEqual(R(100, 100, 400, 300));
  });

  it('unknown id is a reference no-op', () => {
    const l = floated();
    expect(snapToLayout(l, 'ghost', 'tl', VP)).toBe(l);
  });
});

// ── W5: tileLayout ──────────────────────────────────────────────────────────

describe('tileLayout', () => {
  const overlaps = (a: WinRect, b: WinRect): boolean =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  const MODES: readonly TileMode[] = ['grid', 'columns', 'rows'];

  it('n < 2 returns the SAME layout reference for every mode', () => {
    const one = openN(1);
    const none = emptyLayout();
    for (const mode of MODES) {
      expect(tileLayout(one, VP, mode)).toBe(one);
      expect(tileLayout(none, VP, mode)).toBe(none);
    }
  });

  it('grid/columns/rows for n=1..5: inside the viewport, pairwise non-overlapping', () => {
    for (const mode of MODES) {
      for (let n = 1; n <= 5; n += 1) {
        const t = tileLayout(openN(n), VP, mode);
        const rects = t.windows.map((w) => w.rect);
        for (const r of rects) {
          expect(r.x).toBeGreaterThanOrEqual(0);
          expect(r.y).toBeGreaterThanOrEqual(0);
          expect(r.x + r.w).toBeLessThanOrEqual(VP.w);
          expect(r.y + r.h).toBeLessThanOrEqual(VP.h);
        }
        for (let i = 0; i < rects.length; i += 1) {
          for (let j = i + 1; j < rects.length; j += 1) {
            expect(overlaps(rects[i], rects[j])).toBe(false);
          }
        }
      }
    }
  });

  it('fills the viewport minus gutters (max extents touch both far edges)', () => {
    for (const mode of MODES) {
      for (let n = 2; n <= 5; n += 1) {
        const rects = tileLayout(openN(n), VP, mode).windows.map((w) => w.rect);
        expect(Math.max(...rects.map((r) => r.x + r.w))).toBe(VP.w);
        expect(Math.max(...rects.map((r) => r.y + r.h))).toBe(VP.h);
      }
    }
  });

  it('columns n=2 reproduces the snap halves exactly', () => {
    const t = tileLayout(openN(2), VP, 'columns');
    expect(t.windows[0].rect).toEqual(R(0, 0, 592, 800));
    expect(t.windows[1].rect).toEqual(R(608, 0, 592, 800));
  });

  it('rows: full-width horizontal strips, first at y=0, last flush to h', () => {
    const t = tileLayout(openN(3), VP, 'rows');
    for (const w of t.windows) expect(w.rect.w).toBe(VP.w);
    expect(t.windows[0].rect.y).toBe(0);
    const last = t.windows[2].rect;
    expect(last.y + last.h).toBe(VP.h);
  });

  it('grid: 2 cols × ceil(n/2) rows, row-major fill', () => {
    const t = tileLayout(openN(3), VP, 'grid');
    const [a, b, c] = t.windows.map((w) => w.rect);
    expect(a).toEqual(R(0, 0, 592, 392)); // row 0, col 0
    expect(b.x).toBe(608); // row 0, col 1
    expect(b.y).toBe(0);
    expect(c.x).toBe(0); // row 1, col 0
    expect(c.y).toBe(408);
  });

  it('excludes minimized windows (untouched identity) and tiles the rest', () => {
    let l = openN(3);
    l = toggleMinimize(l, 'w2');
    const minBefore = l.windows.find((w) => w.id === 'w2')!;
    const t = tileLayout(l, VP, 'grid');
    expect(t.windows.find((w) => w.id === 'w2')).toBe(minBefore); // same object
    // 2 visible windows → row 0 of the grid = the two half columns, full height
    const visible = t.windows.filter((w) => !w.minimized).map((w) => w.rect);
    expect(visible[0]).toEqual(R(0, 0, 592, 800));
    expect(visible[1]).toEqual(R(608, 0, 592, 800));
  });

  it('clears maximized, PRESERVES restoreRect, keeps nextZ and ids', () => {
    let l = openN(2);
    l = toggleMaximize(l, 'w1', VP);
    const restoreBefore = l.windows[0].restoreRect!;
    const t = tileLayout(l, VP, 'columns');
    const w1 = t.windows[0];
    expect(w1.maximized).toBe(false);
    expect(w1.restoreRect).toBe(restoreBefore); // preserved by reference
    expect(t.nextZ).toBe(l.nextZ);
    expect(t.windows.map((w) => w.id)).toEqual(l.windows.map((w) => w.id));
  });

  it('never mutates the input layout', () => {
    const base = openN(4);
    const snapshot = structuredClone(base);
    tileLayout(base, VP, 'grid');
    tileLayout(base, VP, 'columns');
    tileLayout(base, VP, 'rows');
    expect(base).toEqual(snapshot);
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

// ── W6: virtual desks (store switch semantics) ─────────────────────────────

describe('W6 virtual desks', () => {
  beforeEach(() => {
    windowManager.reset();
    windowManager.setViewport(VP);
  });

  afterEach(() => {
    localStorage.clear();
    windowManager.reset();
  });

  it('exports DESKS = MAIN / REDUNDANT / BACKUP', () => {
    expect(DESKS).toEqual(['MAIN', 'REDUNDANT', 'BACKUP']);
  });

  it('fresh store starts on MAIN; snapshot mirrors the active layout into byDesk', () => {
    const snap = windowManager.getSnapshot();
    expect(snap.desk).toBe('MAIN');
    expect(snap.byDesk.MAIN?.windows).toEqual([]); // active desk mirrored
    expect(snap.byDesk.REDUNDANT).toBeUndefined();
    expect(snap.byDesk.BACKUP).toBeUndefined();
    expect(windowManager.getDesk()).toBe('MAIN');
  });

  it('switchDesk saves/restores layouts independently (MAIN window invisible on REDUNDANT, back again)', () => {
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(10, 10, 400, 300) });
    windowManager.switchDesk('REDUNDANT');
    expect(windowManager.getSnapshot().windows).toHaveLength(0);
    windowManager.openWindow({ panel: 'b', title: 'B', rect: R(20, 20, 400, 300) });
    windowManager.switchDesk('MAIN');
    let snap = windowManager.getSnapshot();
    expect(snap.windows).toHaveLength(1);
    expect(snap.windows[0].panel).toBe('a');
    expect(snap.windows[0].rect).toEqual(R(10, 10, 400, 300));
    windowManager.switchDesk('REDUNDANT');
    snap = windowManager.getSnapshot();
    expect(snap.windows).toHaveLength(1);
    expect(snap.windows[0].panel).toBe('b');
  });

  it('switching to an unseen desk seeds an empty layout', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'a2', title: 'A2' });
    windowManager.switchDesk('BACKUP');
    const snap = windowManager.getSnapshot();
    expect(snap.desk).toBe('BACKUP');
    expect(snap.windows).toHaveLength(0);
    expect(snap.nextZ).toBe(1);
  });

  it('same-desk and unknown-desk switches are silent no-ops', () => {
    const seen: WindowSnapshot[] = [];
    const un = windowManager.subscribe((s) => seen.push(s));
    const v0 = windowManager.getSnapshot().version;
    windowManager.switchDesk('MAIN');
    windowManager.switchDesk('HOMEPAGE' as DeskName); // runtime guard
    un();
    expect(seen).toHaveLength(0);
    expect(windowManager.getSnapshot().version).toBe(v0);
    expect(windowManager.getDesk()).toBe('MAIN');
  });

  it('openWindow after a switch targets the new desk only', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.switchDesk('REDUNDANT');
    windowManager.openWindow({ panel: 'b', title: 'B' });
    const snap = windowManager.getSnapshot();
    expect(snap.windows.map((w) => w.panel)).toEqual(['b']);
    expect(snap.byDesk.MAIN?.windows.map((w) => w.panel)).toEqual(['a']);
  });

  it('desk switch preserves nextZ (and z-order) per desk', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'a2', title: 'A2' }); // MAIN nextZ = 3
    windowManager.switchDesk('REDUNDANT');
    expect(windowManager.getSnapshot().nextZ).toBe(1);
    windowManager.openWindow({ panel: 'b', title: 'B' });
    expect(windowManager.getSnapshot().nextZ).toBe(2);
    windowManager.switchDesk('MAIN');
    const snap = windowManager.getSnapshot();
    expect(snap.nextZ).toBe(3);
    expect(snap.windows).toHaveLength(2);
    windowManager.openWindow({ panel: 'a3', title: 'A3' });
    expect(windowManager.getSnapshot().windows[2].z).toBe(3); // continues MAIN's counter
  });

  it('reset clears desks (stashes gone, active desk back to MAIN)', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.switchDesk('BACKUP');
    windowManager.openWindow({ panel: 'b', title: 'B' });
    windowManager.reset();
    const snap = windowManager.getSnapshot();
    expect(snap.desk).toBe('MAIN');
    expect(snap.windows).toHaveLength(0);
    expect(snap.byDesk.BACKUP).toBeUndefined();
    windowManager.switchDesk('BACKUP');
    expect(windowManager.getSnapshot().windows).toHaveLength(0); // stash was cleared
  });

  it('switchDesk notifies subscribers with the new desk snapshot', () => {
    const seen: WindowSnapshot[] = [];
    const un = windowManager.subscribe((s) => seen.push(s));
    windowManager.switchDesk('REDUNDANT');
    un();
    expect(seen).toHaveLength(1);
    expect(seen[0].desk).toBe('REDUNDANT');
    expect(seen[0].byDesk.MAIN?.windows).toEqual([]); // MAIN stashed empty layout
  });
});

// ── W6: v2 persistence (with legacy v1 compat) ─────────────────────────────

describe('W6 persistence (v2 envelope + legacy v1)', () => {
  beforeEach(() => {
    windowManager.reset();
    windowManager.setViewport(VP);
  });

  afterEach(() => {
    localStorage.clear();
    windowManager.reset();
  });

  it('saveToStorage writes a v2 envelope with per-desk serialized layouts', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.switchDesk('REDUNDANT');
    windowManager.openWindow({ panel: 'b', title: 'B' });
    windowManager.saveToStorage('p');
    const raw = localStorage.getItem(WM_STORAGE_PREFIX + 'p');
    expect(raw).toBeTruthy();
    const env = JSON.parse(raw as string) as Record<string, unknown>;
    expect(env.v).toBe(2);
    expect(env.desk).toBe('REDUNDANT');
    const byDesk = env.byDesk as Record<string, unknown>;
    expect(typeof byDesk.MAIN).toBe('string');
    expect(typeof byDesk.REDUNDANT).toBe('string');
    expect(byDesk.BACKUP).toBeUndefined(); // never-used desks are omitted
    expect(deserialize(byDesk.MAIN as string)?.windows.map((w) => w.panel)).toEqual(['a']);
  });

  it('v2 round-trip restores every desk and the active desk', () => {
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(10, 10, 400, 300) });
    windowManager.switchDesk('REDUNDANT');
    windowManager.openWindow({ panel: 'b', title: 'B', rect: R(20, 20, 400, 300) });
    windowManager.saveToStorage('rt');
    windowManager.reset();
    expect(windowManager.loadFromStorage('rt')).toBe(true);
    const snap = windowManager.getSnapshot();
    expect(snap.desk).toBe('REDUNDANT');
    expect(snap.windows.map((w) => w.panel)).toEqual(['b']);
    expect(snap.byDesk.MAIN?.windows.map((w) => w.panel)).toEqual(['a']);
    windowManager.switchDesk('MAIN');
    expect(windowManager.getSnapshot().windows[0].rect).toEqual(R(10, 10, 400, 300));
  });

  it('legacy v1 (bare serialized layout) loads as the MAIN desk and upgrades on save', () => {
    let l = openN(2);
    l = toggleMaximize(l, 'w1', VP);
    localStorage.setItem(WM_STORAGE_PREFIX + 'legacy', serialize(l));
    expect(windowManager.loadFromStorage('legacy')).toBe(true);
    const snap = windowManager.getSnapshot();
    expect(snap.desk).toBe('MAIN');
    expect(snap.windows).toHaveLength(2);
    expect(snap.windows[0].maximized).toBe(true);
    expect(snap.byDesk.REDUNDANT).toBeUndefined();
    windowManager.saveToStorage('legacy'); // next save upgrades to v2
    const env = JSON.parse(
      localStorage.getItem(WM_STORAGE_PREFIX + 'legacy') as string,
    ) as Record<string, unknown>;
    expect(env.v).toBe(2);
    expect(env.desk).toBe('MAIN');
  });

  it('garbage v2 payloads → loadFromStorage false, state untouched', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    const cases: string[] = [
      JSON.stringify({ v: 2, desk: 'MAIN', byDesk: { MAIN: '{{{' } }), // bad desk layout
      JSON.stringify({ v: 2, desk: 'HOMEPAGE', byDesk: {} }), // unknown desk
      JSON.stringify({ v: 2, desk: 'BACKUP', byDesk: { MAIN: serialize(emptyLayout()) } }), // active desk missing
      JSON.stringify({ v: 2, desk: 'MAIN', byDesk: { MAIN: 42 } }), // non-string value
    ];
    for (const garbage of cases) {
      localStorage.setItem(WM_STORAGE_PREFIX + 'bad', garbage);
      expect(windowManager.loadFromStorage('bad')).toBe(false);
    }
    const snap = windowManager.getSnapshot();
    expect(snap.desk).toBe('MAIN');
    expect(snap.windows.map((w) => w.panel)).toEqual(['a']); // untouched
  });

  it('deserializeV2 validates strictly and never throws', () => {
    const good = JSON.stringify({ v: 2, desk: 'MAIN', byDesk: { MAIN: serialize(openN(1)) } });
    const payload = deserializeV2(good);
    expect(payload).not.toBeNull();
    expect(payload?.desk).toBe('MAIN');
    expect(payload?.byDesk.MAIN?.windows).toHaveLength(1);
    expect(deserializeV2('')).toBeNull();
    expect(deserializeV2('not json at all')).toBeNull();
    expect(deserializeV2('null')).toBeNull();
    expect(deserializeV2('[]')).toBeNull();
    expect(deserializeV2(serialize(openN(1)))).toBeNull(); // legacy layout is NOT v2
    expect(deserializeV2(JSON.stringify({ v: 1, desk: 'MAIN', byDesk: {} }))).toBeNull();
    expect(deserializeV2(JSON.stringify({ v: 2, desk: 'MAIN' }))).toBeNull(); // no byDesk
    expect(
      deserializeV2(JSON.stringify({ v: 2, desk: 'MAIN', byDesk: { SIDE: serialize(emptyLayout()) } })),
    ).toBeNull(); // unknown desk key
  });

  it('per-position v2 keys stay isolated across consoles', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.saveToStorage('left');
    windowManager.reset();
    windowManager.openWindow({ panel: 'b', title: 'B' });
    windowManager.saveToStorage('right');
    expect(windowManager.loadFromStorage('left')).toBe(true);
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['a']);
    expect(windowManager.loadFromStorage('right')).toBe(true);
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['b']);
  });
});

// ══ A01 audit fixes (b08, 2026-09-19) ═════════════════════════════════════

const floated = () =>
  openWindow(emptyLayout(), { panel: 'p', title: 'P', rect: R(100, 100, 400, 300) });

// ── MAJOR-1: toggleMaximize preserves the snap-captured restoreRect ───────

describe('A01 MAJOR-1: maximize keeps the snap restoreRect', () => {
  it('snap → maximize → un-maximize returns the FLOATING rect', () => {
    let l = applySnap(floated(), 'w1', 'left', VP);
    l = toggleMaximize(l, 'w1', VP);
    expect(l.windows[0].maximized).toBe(true);
    expect(l.windows[0].restoreRect).toEqual(R(100, 100, 400, 300)); // NOT the half
    l = toggleMaximize(l, 'w1', VP);
    expect(l.windows[0].rect).toEqual(R(100, 100, 400, 300));
    expect(l.windows[0].maximized).toBe(false);
    expect(l.windows[0].restoreRect).toBeUndefined();
  });

  it('layout-snap (quarter) → maximize → un-maximize likewise returns the float', () => {
    let l = snapToLayout(floated(), 'w1', 'tl', VP);
    l = toggleMaximize(l, 'w1', VP);
    expect(l.windows[0].restoreRect).toEqual(R(100, 100, 400, 300));
    l = toggleMaximize(l, 'w1', VP);
    expect(l.windows[0].rect).toEqual(R(100, 100, 400, 300));
  });
});

// ── MAJOR-2: viewport change re-fits maximized/snapped windows ────────────

describe('A01 MAJOR-2: refitViewport', () => {
  const VP2: Viewport = { w: 800, h: 600 };

  it('maximized window refills the NEW viewport', () => {
    const l = toggleMaximize(floated(), 'w1', VP);
    expect(refitViewport(l, VP, VP2).windows[0].rect).toEqual(R(0, 0, 800, 600));
  });

  it('left-snapped window re-fits to the new left half; restoreRect survives', () => {
    const l = applySnap(floated(), 'w1', 'left', VP);
    const w = refitViewport(l, VP, VP2).windows[0];
    expect(w.rect).toEqual(R(0, 0, 392, 600)); // floor(800/2) − 8
    expect(w.restoreRect).toEqual(R(100, 100, 400, 300));
  });

  it('quarter-snapped window re-fits to the new bottom-right quarter', () => {
    const l = snapToLayout(floated(), 'w1', 'br', VP);
    expect(refitViewport(l, VP, VP2).windows[0].rect).toEqual(R(408, 308, 392, 292));
  });

  it('free-floating window keeps its rect; identical viewport → SAME reference', () => {
    const l = floated();
    expect(refitViewport(l, VP, VP2)).toBe(l); // float never jumps
    const snapped = applySnap(floated(), 'w1', 'left', VP);
    expect(refitViewport(snapped, VP, VP)).toBe(snapped);
  });

  it('documented choice: a merely RESIZED window on a half-rect (no restoreRect) is left alone', () => {
    const l = resizeWindow(floated(), 'w1', R(0, 0, 592, 800)); // = old left half
    expect(refitViewport(l, VP, VP2)).toBe(l); // snap provenance required
  });

  it('tiled windows are NOT re-fit (tiling is a one-shot arrangement)', () => {
    const l = tileLayout(openN(2), VP, 'columns');
    expect(refitViewport(l, VP, VP2)).toBe(l);
  });

  it('store: setViewport re-fits maximized + snapped windows and notifies once', () => {
    windowManager.reset();
    windowManager.setViewport(VP);
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(100, 100, 400, 300) });
    windowManager.openWindow({ panel: 'b', title: 'B', rect: R(200, 200, 500, 300) });
    windowManager.applySnap('w1', 'left');
    windowManager.toggleMaximize('w2');
    const seen: WindowSnapshot[] = [];
    const un = windowManager.subscribe((s) => seen.push(s));
    windowManager.setViewport(VP2);
    un();
    const wins = windowManager.getSnapshot().windows;
    expect(wins[0].rect).toEqual(R(0, 0, 392, 600)); // snapped half re-fit
    expect(wins[1].rect).toEqual(R(0, 0, 800, 600)); // maximized refilled
    expect(wins[1].maximized).toBe(true);
    expect(seen).toHaveLength(1); // refit notified exactly once
    windowManager.reset();
  });
});

// ── m1: focusWindow frontmost check against the layout's max z ────────────

describe('A01 m1: focusWindow frontmost check', () => {
  const stale: WindowLayout = {
    windows: [
      { id: 'w1', panel: 'p', title: 'P', rect: R(0, 0, 300, 200), z: 5, minimized: false, maximized: false },
      { id: 'w2', panel: 'q', title: 'Q', rect: R(10, 10, 300, 200), z: 2, minimized: false, maximized: false },
    ],
    nextZ: 3, // STALE: nextZ − 1 = 2 disagrees with the real front (w1, z 5)
  };

  it('the true frontmost window is a reference no-op despite a stale nextZ', () => {
    expect(focusWindow(stale, 'w1')).toBe(stale);
  });

  it('raising a lower window lands ABOVE the max z and lifts nextZ with it', () => {
    const raised = focusWindow(stale, 'w2');
    expect(raised.windows.find((w) => w.id === 'w2')!.z).toBe(6); // max(nextZ, 5+1)
    expect(raised.nextZ).toBe(7);
    expect(bringToFrontOrder(raised)[0]).toBe('w2');
  });
});

// ── m3: deserialize enforces nextZ > max(z) ───────────────────────────────

describe('A01 m3: deserialize lifts a stale nextZ', () => {
  it('payload with nextZ ≤ max(z) comes back with nextZ = max(z) + 1', () => {
    const raw = JSON.stringify({
      windows: [
        { id: 'w1', panel: 'p', title: 't', rect: R(0, 0, 300, 200), z: 5, minimized: false, maximized: false },
      ],
      nextZ: 3,
    });
    const back = deserialize(raw);
    expect(back).not.toBeNull();
    expect(back!.nextZ).toBe(6);
  });

  it('a healthy payload round-trips untouched', () => {
    const l = openN(2); // nextZ 3 > max z 2
    expect(deserialize(serialize(l))!.nextZ).toBe(3);
  });
});

// ── n5 pure part: un-snap a layout-snapped window via applySnap(null) ─────

describe('A01 n5: double-click un-snap path', () => {
  it('applySnap(null) restores the float of a quarter-snapped window', () => {
    let l = snapToLayout(floated(), 'w1', 'tl', VP);
    l = applySnap(l, 'w1', null, VP);
    expect(l.windows[0].rect).toEqual(R(100, 100, 400, 300));
    expect(l.windows[0].restoreRect).toBeUndefined();
    expect(l.windows[0].maximized).toBe(false);
  });
});

// ── A04 (M3/M4/m5): per-panel openWindow dedup ────────────────────────────

describe('A04 dedup: one window per panel', () => {
  it('pure: dedup restores + re-focuses the existing window instead of duplicating', () => {
    let l = openN(2); // w1=p0, w2=p1
    l = toggleMinimize(l, 'w1');
    const next = openWindow(l, { panel: 'p0', title: 'P0', rect: R(0, 0, 300, 200), dedup: true });
    expect(next.windows).toHaveLength(2); // NO third window
    const w1 = next.windows.find((w) => w.id === 'w1')!;
    expect(w1.minimized).toBe(false); // restored
    expect(w1.z).toBe(next.nextZ - 1); // raised to front
    // a panel with no window yet still opens normally
    const opened = openWindow(next, { panel: 'zz', title: 'Z', rect: R(0, 0, 300, 200), dedup: true });
    expect(opened.windows).toHaveLength(3);
  });

  it('store: openWindow returns { windowId, alreadyOpen } and never duplicates', () => {
    windowManager.reset();
    windowManager.setViewport(VP);
    const first = windowManager.openWindow({ panel: 'a', title: 'A', dedup: true });
    expect(first.alreadyOpen).toBe(false);
    const again = windowManager.openWindow({ panel: 'a', title: 'A', dedup: true });
    expect(again.alreadyOpen).toBe(true);
    expect(again.windowId).toBe(first.windowId);
    expect(windowManager.getSnapshot().windows).toHaveLength(1);
    // non-dedup calls keep the old multi-window behavior
    windowManager.openWindow({ panel: 'a', title: 'A' });
    expect(windowManager.getSnapshot().windows).toHaveLength(2);
    windowManager.reset();
  });
});

// ── W7 (C04, 2026-09-19): cross-desk move ──────────────────────────────────

describe('W7 moveToDesk (pure)', () => {
  const win = (
    id: string,
    panel: string,
    z: number,
    rect = R(100, 100, 400, 300),
    extra: Partial<{ minimized: boolean; maximized: boolean; restoreRect: WinRect }> = {},
  ) => ({ id, panel, title: panel.toUpperCase(), rect, z, minimized: false, maximized: false, ...extra });

  it('moving to an unseen desk (undefined target) seeds an empty layout and lands with z = target nextZ', () => {
    const active: WindowLayout = {
      windows: [win('w1', 'a', 1), win('w2', 'b', 2)],
      nextZ: 3,
    };
    const res = moveToDesk(active, undefined, 'w2');
    expect(res).not.toBeNull();
    expect(res!.active.windows.map((w) => w.id)).toEqual(['w1']);
    expect(res!.active.nextZ).toBe(3); // source counter untouched
    expect(res!.target.windows).toHaveLength(1);
    expect(res!.target.windows[0].id).toBe('w2');
    expect(res!.target.windows[0].z).toBe(1); // empty desk nextZ = 1
    expect(res!.target.nextZ).toBe(2);
  });

  it('never mutates its inputs (frozen layouts survive the op)', () => {
    const active: WindowLayout = Object.freeze({
      windows: Object.freeze([win('w1', 'a', 1), win('w2', 'b', 2)]),
      nextZ: 3,
    }) as WindowLayout;
    const target: WindowLayout = Object.freeze({
      windows: Object.freeze([win('w9', 'z', 1)]),
      nextZ: 2,
    }) as WindowLayout;
    const res = moveToDesk(active, target, 'w2')!;
    expect(active.windows).toHaveLength(2);
    expect(target.windows).toHaveLength(1);
    expect(res.active).not.toBe(active);
    expect(res.target).not.toBe(target);
  });

  it('dedup-FOCUS collapse: an older same-panel window on the target is dropped, the MOVED one survives', () => {
    const active: WindowLayout = { windows: [win('w1', 'dup', 5, R(40, 40, 300, 200))], nextZ: 6 };
    const target: WindowLayout = { windows: [win('w7', 'dup', 1, R(600, 600, 300, 200))], nextZ: 2 };
    const res = moveToDesk(active, target, 'w1')!;
    expect(res.target.windows).toHaveLength(1);
    expect(res.target.windows[0].id).toBe('w1'); // moved window kept
    expect(res.target.windows[0].rect).toEqual(R(40, 40, 300, 200)); // its geometry, not the old one's
    expect(res.target.windows[0].z).toBe(2); // target nextZ
    expect(res.target.nextZ).toBe(3);
  });

  it('id collision across desks: the moved window is re-issued a fresh unique id', () => {
    const active: WindowLayout = { windows: [win('w2', 'b', 2)], nextZ: 3 };
    const target: WindowLayout = { windows: [win('w1', 'x', 1), win('w2', 'y', 2)], nextZ: 3 };
    const res = moveToDesk(active, target, 'w2')!;
    const ids = res.target.windows.map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length); // no duplicate ids
    const moved = res.target.windows.find((w) => w.panel === 'b')!;
    expect(moved.id).toBe('w3'); // nextWindowId(target)
    expect(moved.z).toBe(3);
  });

  it('keeps rect / minimized / maximized / restoreRect exactly as they were', () => {
    const active: WindowLayout = {
      windows: [win('w1', 'a', 1, R(10, 20, 30, 40), { minimized: true, maximized: true, restoreRect: R(1, 2, 3, 4) })],
      nextZ: 2,
    };
    const res = moveToDesk(active, undefined, 'w1')!;
    const moved = res.target.windows[0];
    expect(moved.rect).toEqual(R(10, 20, 30, 40));
    expect(moved.restoreRect).toEqual(R(1, 2, 3, 4));
    expect(moved.minimized).toBe(true);
    expect(moved.maximized).toBe(true);
  });

  it('unknown id → null (no-op contract)', () => {
    const active: WindowLayout = { windows: [win('w1', 'a', 1)], nextZ: 2 };
    expect(moveToDesk(active, undefined, 'nope')).toBeNull();
  });
});

describe('W7 store moveWindowToDesk', () => {
  beforeEach(() => {
    windowManager.reset();
    windowManager.setViewport(VP);
  });

  afterEach(() => {
    localStorage.clear();
    windowManager.reset();
  });

  it('move to an unseen desk: window leaves MAIN, appears in the REDUNDANT stash, notifies once', () => {
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(10, 10, 400, 300) });
    windowManager.openWindow({ panel: 'b', title: 'B', rect: R(20, 20, 400, 300) });
    const v0 = windowManager.getSnapshot().version;
    const seen: WindowSnapshot[] = [];
    const un = windowManager.subscribe((s) => seen.push(s));
    expect(windowManager.moveWindowToDesk('w2', 'REDUNDANT')).toBe(true);
    un();
    const snap = windowManager.getSnapshot();
    expect(snap.windows.map((w) => w.panel)).toEqual(['a']); // active desk lost it
    expect(snap.byDesk.REDUNDANT?.windows.map((w) => w.panel)).toEqual(['b']); // seeded + landed
    expect(snap.byDesk.REDUNDANT?.windows[0].z).toBe(1); // target's own nextZ
    expect(snap.desk).toBe('MAIN'); // move does NOT switch desks
    expect(seen).toHaveLength(1);
    expect(snap.version).toBe(v0 + 1);
  });

  it('duplicate-panel collapse keeps the moved window (older target copy dropped)', () => {
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(10, 10, 400, 300) });
    windowManager.switchDesk('REDUNDANT');
    windowManager.openWindow({ panel: 'a', title: 'A(old)', rect: R(900, 900, 400, 300) });
    windowManager.switchDesk('MAIN');
    expect(windowManager.moveWindowToDesk('w1', 'REDUNDANT')).toBe(true);
    const stash = windowManager.getSnapshot().byDesk.REDUNDANT!;
    expect(stash.windows).toHaveLength(1);
    expect(stash.windows[0].id).toBe('w1'); // the MOVED one survived
    expect(stash.windows[0].rect).toEqual(R(10, 10, 400, 300)); // with its own geometry
  });

  it('move back restores the window on the original desk (undo path)', () => {
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(10, 10, 400, 300) });
    windowManager.moveWindowToDesk('w1', 'BACKUP');
    expect(windowManager.getSnapshot().windows).toHaveLength(0);
    expect(windowManager.moveWindowToDesk('w1', 'MAIN')).toBe(true);
    const snap = windowManager.getSnapshot();
    expect(snap.windows.map((w) => w.id)).toEqual(['w1']);
    expect(snap.windows[0].rect).toEqual(R(10, 10, 400, 300)); // geometry round-trips intact
  });

  it('a minimized window can move and stays minimized on arrival', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.toggleMinimize('w1');
    expect(windowManager.moveWindowToDesk('w1', 'REDUNDANT')).toBe(true);
    const stash = windowManager.getSnapshot().byDesk.REDUNDANT!;
    expect(stash.windows[0].minimized).toBe(true);
    // restoring on the target desk works after switching there
    windowManager.switchDesk('REDUNDANT');
    windowManager.toggleMinimize('w1');
    expect(windowManager.getSnapshot().windows[0].minimized).toBe(false);
  });

  it('desk switch after a move shows the window on the target desk', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'b', title: 'B' });
    windowManager.moveWindowToDesk('w1', 'REDUNDANT');
    windowManager.switchDesk('REDUNDANT');
    const snap = windowManager.getSnapshot();
    // REDUNDANT was unseen → seeded empty → only the moved window is there.
    expect(snap.windows.map((w) => w.panel)).toEqual(['a']);
    expect(snap.windows[0].id).toBe('w1');
    windowManager.switchDesk('MAIN');
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['b']);
  });

  it('unknown id, unknown desk and the active desk are all silent no-ops', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    const v0 = windowManager.getSnapshot().version;
    const seen: WindowSnapshot[] = [];
    const un = windowManager.subscribe((s) => seen.push(s));
    expect(windowManager.moveWindowToDesk('nope', 'REDUNDANT')).toBe(false);
    expect(windowManager.moveWindowToDesk('w1', 'HOMEPAGE' as DeskName)).toBe(false);
    expect(windowManager.moveWindowToDesk('w1', 'MAIN')).toBe(false); // already here
    un();
    expect(seen).toHaveLength(0);
    expect(windowManager.getSnapshot().version).toBe(v0);
    expect(windowManager.getSnapshot().windows).toHaveLength(1);
  });

  it('per-desk isolation: other windows are untouched and the move never re-flows the source desk', () => {
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(0, 0, 300, 200) });
    windowManager.openWindow({ panel: 'b', title: 'B', rect: R(10, 10, 300, 200) });
    windowManager.openWindow({ panel: 'c', title: 'C', rect: R(20, 20, 300, 200) });
    windowManager.switchDesk('REDUNDANT');
    windowManager.openWindow({ panel: 'x', title: 'X', rect: R(500, 500, 300, 200) });
    windowManager.switchDesk('MAIN');
    expect(windowManager.moveWindowToDesk('w2', 'REDUNDANT')).toBe(true);
    const snap = windowManager.getSnapshot();
    // MAIN: only w2 removed, w1/w3 keep ids, z and rects
    expect(snap.windows.map((w) => [w.id, w.z, w.rect.x])).toEqual([
      ['w1', 1, 0],
      ['w3', 3, 20],
    ]);
    // REDUNDANT: x untouched (its own z/rect), moved b appended with target nextZ
    const red = snap.byDesk.REDUNDANT!;
    expect(red.windows[0].id).toBe('w1');
    expect(red.windows[0].panel).toBe('x');
    expect(red.windows[0].rect).toEqual(R(500, 500, 300, 200));
    expect(red.windows[1].id).toBe('w2'); // MAIN's id survives (no collision on REDUNDANT)
    expect(red.windows[1].z).toBe(2); // REDUNDANT nextZ was 2
    expect(red.nextZ).toBe(3);
  });

  it('serialize round-trip: save after a move restores every desk with the moved window', () => {
    windowManager.openWindow({ panel: 'a', title: 'A', rect: R(10, 10, 400, 300) });
    windowManager.openWindow({ panel: 'b', title: 'B', rect: R(20, 20, 400, 300) });
    windowManager.moveWindowToDesk('w1', 'BACKUP');
    windowManager.saveToStorage('c04');
    windowManager.reset();
    expect(windowManager.loadFromStorage('c04')).toBe(true);
    const snap = windowManager.getSnapshot();
    expect(snap.desk).toBe('MAIN');
    expect(snap.windows.map((w) => w.panel)).toEqual(['b']);
    const backup = snap.byDesk.BACKUP!;
    expect(backup.windows.map((w) => [w.id, w.panel, w.z])).toEqual([['w1', 'a', 1]]);
    expect(backup.windows[0].rect).toEqual(R(10, 10, 400, 300));
    windowManager.switchDesk('BACKUP');
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['a']);
  });
});

// ── D-29: token-based subscription handles ─────────────────────────────────

describe('D-29 windowManager subscriptions', () => {
  beforeEach(() => {
    windowManager.reset();
    windowManager.setViewport(VP);
  });

  afterEach(() => {
    windowManager.reset();
  });

  it('keeps one entry per subscription for a repeated module-level callback', () => {
    let hits = 0;
    const onWindowChange = (): void => {
      hits += 1;
    };
    const unA = windowManager.subscribe(onWindowChange);
    const unB = windowManager.subscribe(onWindowChange);
    windowManager.openWindow({ panel: 'a', title: 'A' });
    expect(hits).toBe(2); // two live components, two notifications
    unA();
    unB();
  });

  it('the first unsubscribe leaves the second subscriber feed live', () => {
    const seen: WindowSnapshot[] = [];
    const onWindowChange = (s: WindowSnapshot): void => {
      seen.push(s);
    };
    const unA = windowManager.subscribe(onWindowChange);
    const unB = windowManager.subscribe(onWindowChange);
    unA();
    windowManager.openWindow({ panel: 'a', title: 'A' });
    expect(seen).toHaveLength(1);
    expect(seen[0].windows.map((w) => w.panel)).toEqual(['a']);
    windowManager.closeWindow('w1');
    expect(seen).toHaveLength(2); // still streaming for the remaining subscriber
    unB();
    windowManager.openWindow({ panel: 'b', title: 'B' });
    expect(seen).toHaveLength(2);
  });

  it('unsubscribing twice is idempotent and never drops another subscriber', () => {
    let hits = 0;
    const onWindowChange = (): void => {
      hits += 1;
    };
    const unA = windowManager.subscribe(onWindowChange);
    const unB = windowManager.subscribe(onWindowChange);
    unA();
    unA(); // StrictMode-style double teardown must not unsubscribe B
    windowManager.openWindow({ panel: 'a', title: 'A' });
    expect(hits).toBe(1);
    unB();
    windowManager.openWindow({ panel: 'b', title: 'B' });
    expect(hits).toBe(1);
  });

  it('subscribe still returns a plain unsubscribe handle (useSyncExternalStore)', () => {
    const un = windowManager.subscribe(() => undefined);
    expect(typeof un).toBe('function');
    expect(un()).toBeUndefined();
    un(); // safe to call again after the store already dropped the token
  });
});

// ── D-40: a real focusedId (set on focus/raise/open, cleared on close) ─────

/** A window literal for the layouts openWindow cannot build (stale nextZ,
 *  cross-desk id collisions, payloads with a hand-written focus). */
const winOf = (id: string, z: number, over: Partial<WindowState> = {}): WindowState => ({
  id,
  panel: id,
  title: id.toUpperCase(),
  rect: R(0, 0, 300, 200),
  z,
  minimized: false,
  maximized: false,
  ...over,
});

const twoStacked = (): WindowLayout => ({
  windows: [winOf('w1', 5), winOf('w2', 2)],
  nextZ: 3, // STALE on purpose (m1 shape): the real front is w1
});

describe('D-40 focusedId (pure ops)', () => {
  it('openWindow records the window it opened as focused (newest wins)', () => {
    expect(openN(1).focusedId).toBe('w1');
    expect(openN(2).focusedId).toBe('w2');
  });

  it('a dedup open records the PRE-EXISTING window it re-focused, not a new id', () => {
    let l = openN(2); // w1=p0, w2=p1 (focused)
    l = focusWindow(l, 'w1');
    const again = openWindow(l, {
      panel: 'p1',
      title: 'P1',
      rect: R(0, 0, 300, 200),
      dedup: true,
    });
    expect(again.windows).toHaveLength(2); // no duplicate
    expect(again.focusedId).toBe('w2'); // the surviving p1 window took the focus
  });

  it('focusWindow records the raised id alongside the raise', () => {
    const raised = focusWindow(openN(3), 'w1');
    expect(raised.focusedId).toBe('w1');
    expect(bringToFrontOrder(raised)[0]).toBe('w1');
  });

  it('a focus that only moves the record leaves the windows array and nextZ alone', () => {
    const l: WindowLayout = { ...twoStacked(), focusedId: 'w2' };
    const r = focusWindow(l, 'w1'); // w1 is already on top
    expect(r).not.toBe(l);
    expect(r.focusedId).toBe('w1');
    expect(r.windows).toBe(l.windows); // no z churn for a window already frontmost
    expect(r.nextZ).toBe(3);
  });

  it('re-focusing the front window of an UNRECORDED (legacy) layout is still a reference no-op', () => {
    const legacy = twoStacked(); // no focusedId at all → the m1 contract survives D-40
    expect(legacy.focusedId).toBeUndefined();
    expect(focusWindow(legacy, 'w1')).toBe(legacy);
    expect(focusWindow(legacy, 'w2').focusedId).toBe('w2'); // a real raise does record
  });

  it('closing a NON-focused window keeps the focus; closing the focused one drops the key', () => {
    const l = openN(2); // focusedId 'w2'
    expect(closeWindow(l, 'w1').focusedId).toBe('w2');
    const closed = closeWindow(l, 'w2');
    expect(closed.windows.map((w) => w.id)).toEqual(['w1']);
    expect(closed.focusedId).toBeUndefined();
    // The KEY must go (not become null) so the persisted payload stays old-shaped.
    expect('focusedId' in closed).toBe(false);
  });

  it('moveToDesk drops the source focus and never borrows the arrival as the target desk focus', () => {
    const active: WindowLayout = { ...twoStacked(), focusedId: 'w2' };
    const res = moveToDesk(active, undefined, 'w2');
    expect(res).not.toBeNull();
    expect(res!.active.focusedId).toBeUndefined(); // w2 is gone from this desk
    expect(res!.target.focusedId).toBeUndefined(); // seeded desk has no focus
  });

  it('moveToDesk drops a target-desk focus whose window the dedup collapsed', () => {
    const active: WindowLayout = {
      windows: [winOf('w5', 5, { panel: 'dup' })],
      nextZ: 6,
      focusedId: 'w5',
    };
    const target: WindowLayout = {
      windows: [winOf('w9', 1, { panel: 'dup' })],
      nextZ: 2,
      focusedId: 'w9',
    };
    const res = moveToDesk(active, target, 'w5')!;
    expect(res.active.focusedId).toBeUndefined();
    expect(res.target.windows.map((w) => w.id)).toEqual(['w5']); // w9 collapsed away
    expect(res.target.focusedId).toBeUndefined(); // its focus named the dropped w9
  });

  it('no pure op mutates the focus it was handed (purity of the new field)', () => {
    const base = openN(3);
    const frozen = structuredClone(base);
    closeWindow(base, 'w3');
    focusWindow(base, 'w1');
    moveToDesk(base, undefined, 'w1');
    tileLayout(base, VP, 'grid');
    expect(base).toEqual(frozen);
  });
});

describe('D-40 noteFocusedWindow (record keyboard focus without restacking)', () => {
  it('moves the focus record while every z and nextZ stay exactly as they were', () => {
    const l = openN(2); // w1 z1, w2 z2, focused w2
    const after = noteFocusedWindow(l, 'w1');
    expect(after.focusedId).toBe('w1');
    expect(after.windows.map((w) => w.z)).toEqual(l.windows.map((w) => w.z));
    expect(after.nextZ).toBe(l.nextZ);
  });

  it('an id already recorded, and an unknown id, are the SAME reference', () => {
    const l = openN(2);
    expect(noteFocusedWindow(l, 'w2')).toBe(l); // already the record
    expect(noteFocusedWindow(l, 'nope')).toBe(l); // never names a dead window
  });

  it('does not mutate the layout it was handed', () => {
    const base = openN(3);
    const frozen = structuredClone(base);
    noteFocusedWindow(base, 'w1');
    expect(base).toEqual(frozen);
  });
});

describe('D-40 focusedId (persistence)', () => {
  it("a legacy payload with NO focusedId loads cleanly, fields intact", () => {
    const back = deserialize(JSON.stringify({ windows: [winOf('w1', 1)], nextZ: 2 }));
    expect(back).not.toBeNull();
    expect(back!.focusedId).toBeUndefined();
    expect(back!.windows.map((w) => w.id)).toEqual(['w1']);
    expect(back!.nextZ).toBe(2);
  });

  it('a stored focusedId naming a live window round-trips', () => {
    let l = openN(2);
    l = focusWindow(l, 'w1');
    expect(deserialize(serialize(l))!.focusedId).toBe('w1');
  });

  it('a stored focusedId naming NO window is dropped, not rejected', () => {
    const raw = serialize({ windows: [winOf('w1', 1)], nextZ: 2, focusedId: 'ghost' });
    const back = deserialize(raw);
    expect(back).not.toBeNull();
    expect(back!.windows).toHaveLength(1);
    expect(back!.focusedId).toBeUndefined();
  });

  it('an empty-string focusedId is dropped the same way (no window has that id)', () => {
    const raw = serialize({ windows: [winOf('w1', 1)], nextZ: 2, focusedId: '' });
    expect(deserialize(raw)!.focusedId).toBeUndefined();
  });

  it('a non-string focusedId is malformed input → null (never a silent guess)', () => {
    expect(deserialize(JSON.stringify({ windows: [], nextZ: 1, focusedId: 42 }))).toBeNull();
    expect(deserialize(JSON.stringify({ windows: [], nextZ: 1, focusedId: null }))).toBeNull();
  });

  it('serialize writes no focus key at all when nothing is focused', () => {
    const empty = closeWindow(openN(1), 'w1');
    expect(JSON.parse(serialize(empty))).toEqual({ windows: [], nextZ: 2 });
  });
});

describe('D-40 focusedId (store singleton)', () => {
  beforeEach(() => {
    windowManager.reset();
    windowManager.setViewport(VP);
  });

  afterEach(() => {
    localStorage.clear();
    windowManager.reset();
  });

  it('the published snapshot tracks the focus through open / raise / close', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'b', title: 'B' });
    expect(windowManager.getSnapshot().focusedId).toBe('w2');
    windowManager.focusWindow('w1');
    expect(windowManager.getSnapshot().focusedId).toBe('w1');
    windowManager.closeWindow('w1');
    expect(windowManager.getSnapshot().focusedId).toBeUndefined();
  });

  it('noteFocusedWindow records the move in one publish and never restacks', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'b', title: 'B' });
    const zBefore = windowManager.getSnapshot().windows.map((w) => w.z);
    const seen: WindowSnapshot[] = [];
    const un = windowManager.subscribe((s) => seen.push(s));

    windowManager.noteFocusedWindow('w1'); // Tab into the background window
    windowManager.noteFocusedWindow('w1'); // …then tab within it: no re-publish
    windowManager.noteFocusedWindow('ghost'); // an id the desk does not have
    un();

    expect(seen).toHaveLength(1);
    expect(seen[0].focusedId).toBe('w1');
    expect(windowManager.getSnapshot().windows.map((w) => w.z)).toEqual(zBefore);
  });

  it('raising the front window of a restored layout is still one notified transition', () => {
    localStorage.setItem(
      WM_STORAGE_PREFIX + 'restored',
      // v1-style bare layout: two windows, focus recorded on the BACK one.
      serialize({ ...twoStacked(), focusedId: 'w2' }),
    );
    expect(windowManager.loadFromStorage('restored')).toBe(true);
    const seen: WindowSnapshot[] = [];
    const un = windowManager.subscribe((s) => seen.push(s));
    windowManager.focusWindow('w1'); // already frontmost → only the record moves
    un();
    expect(seen).toHaveLength(1);
    expect(seen[0].focusedId).toBe('w1');
    expect(seen[0].windows.map((w) => w.z)).toEqual([5, 2]); // z untouched
  });

  it('each desk keeps its own focus; switchDesk restores the one the operator left', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'b', title: 'B' }); // MAIN focus = w2
    windowManager.switchDesk('REDUNDANT');
    expect(windowManager.getSnapshot().focusedId).toBeUndefined();
    windowManager.openWindow({ panel: 'c', title: 'C' });
    expect(windowManager.getSnapshot().focusedId).toBe('w1'); // REDUNDANT's own
    windowManager.switchDesk('MAIN');
    expect(windowManager.getSnapshot().focusedId).toBe('w2');
  });

  it('a cross-desk move clears the focus only on the desk the window left', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'b', title: 'B' }); // MAIN focus = w2
    expect(windowManager.moveWindowToDesk('w2', 'REDUNDANT')).toBe(true);
    expect(windowManager.getSnapshot().focusedId).toBeUndefined();
    expect(windowManager.getSnapshot().byDesk.REDUNDANT?.focusedId).toBeUndefined();
  });

  it('reset drops the focus along with every window', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.reset();
    expect(windowManager.getSnapshot().focusedId).toBeUndefined();
  });

  it('save/load round-trips the focus, and a dead stored focus does not survive the load', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'b', title: 'B' });
    windowManager.focusWindow('w1');
    windowManager.saveToStorage('d40');
    windowManager.reset();
    expect(windowManager.loadFromStorage('d40')).toBe(true);
    expect(windowManager.getSnapshot().focusedId).toBe('w1');

    localStorage.setItem(
      WM_STORAGE_PREFIX + 'deadfocus',
      JSON.stringify({ windows: [winOf('w1', 1)], nextZ: 2, focusedId: 'w9' }),
    );
    expect(windowManager.loadFromStorage('deadfocus')).toBe(true);
    expect(windowManager.getSnapshot().windows).toHaveLength(1);
    expect(windowManager.getSnapshot().focusedId).toBeUndefined();
  });
});

// ══ W54-M8 (2026-09-24): per-position persistence (layout follows the seat) ═
// Additive suite: the persisted desktop is keyed by the console POSITION
// identity key from consolePositions, with the legacy GLOBAL key as the
// no-position fallback. All pre-existing assertions above are untouched.

describe('W54-M8 wmStorageKey (pure keying)', () => {
  it('position keys derive from the prefix; no position → the bare global key', () => {
    expect(WM_STORAGE_GLOBAL_KEY).toBe('orbitdeck.wm');
    expect(wmStorageKey()).toBe(WM_STORAGE_GLOBAL_KEY);
    expect(wmStorageKey('FLIGHT')).toBe(WM_STORAGE_PREFIX + 'FLIGHT');
  });

  it('every consolePositions identity key maps to exactly ONE store key', () => {
    expect(CONSOLE_POSITIONS).toHaveLength(6);
    for (const p of CONSOLE_POSITIONS) {
      // the seat ↔ window-position mapping is the canonical position id
      expect(POSITION_IDENTITY_KEYS[p.id]).toBe(p.id);
      expect(wmStorageKey(POSITION_IDENTITY_KEYS[p.id])).toBe(WM_STORAGE_PREFIX + p.id);
    }
    // and no two positions can ever collide
    const keys = CONSOLE_POSITIONS.map((p) => wmStorageKey(POSITION_IDENTITY_KEYS[p.id]));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('W54-M8 per-position persistence (store singleton)', () => {
  beforeEach(() => {
    windowManager.reset();
    windowManager.setViewport(VP);
  });

  afterEach(() => {
    localStorage.clear();
    windowManager.reset();
  });

  it('the layout follows the SEAT: two positions persist independently and each reloads its own desktop', () => {
    windowManager.openWindow({ panel: 'flight-panel', title: 'FLIGHT PANEL' });
    windowManager.savePositionLayout('FLIGHT');
    expect(localStorage.getItem(WM_STORAGE_PREFIX + 'FLIGHT')).toBeTruthy();

    windowManager.reset();
    windowManager.openWindow({ panel: 'gnc-panel', title: 'GNC PANEL' });
    windowManager.openWindow({ panel: 'gnc-panel-2', title: 'GNC PANEL 2' });
    windowManager.savePositionLayout('GNC');
    expect(localStorage.getItem(WM_STORAGE_PREFIX + 'GNC')).toBeTruthy();

    windowManager.reset(); // operator walks to the next seat
    expect(windowManager.loadPositionLayout('FLIGHT')).toBe(true);
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['flight-panel']);
    expect(windowManager.loadPositionLayout('GNC')).toBe(true);
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual([
      'gnc-panel',
      'gnc-panel-2',
    ]);
    // the two desktops never bled into each other
    expect(localStorage.getItem(WM_STORAGE_PREFIX + 'FLIGHT')).not.toBe(
      localStorage.getItem(WM_STORAGE_PREFIX + 'GNC'),
    );
  });

  it('the position-typed API accepts the consolePositions identity keys verbatim', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.savePositionLayout('SCIENCE');
    windowManager.reset();
    windowManager.openWindow({ panel: 'x', title: 'X' });
    expect(windowManager.loadPositionLayout('SCIENCE')).toBe(true);
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['a']);
    // and each roster id routes through the SAME key the raw API uses
    for (const p of CONSOLE_POSITIONS) {
      expect(wmStorageKey(POSITION_IDENTITY_KEYS[p.id])).toBe(WM_STORAGE_PREFIX + p.id);
    }
  });

  it('no position provided → the legacy GLOBAL key (behaviour-neutral fallback)', () => {
    windowManager.openWindow({ panel: 'g', title: 'G' });
    windowManager.saveToStorage(); // no position id at all
    expect(localStorage.getItem(WM_STORAGE_GLOBAL_KEY)).toBeTruthy();
    expect(localStorage.getItem(WM_STORAGE_PREFIX + 'GNC')).toBeNull(); // untouched

    windowManager.reset();
    expect(windowManager.getSnapshot().windows).toHaveLength(0);
    expect(windowManager.loadFromStorage()).toBe(true);
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['g']);

    windowManager.clearStorage();
    expect(localStorage.getItem(WM_STORAGE_GLOBAL_KEY)).toBeNull();
    expect(windowManager.loadFromStorage()).toBe(false); // gone for good
  });

  it('the global key never shadows or leaks a position key', () => {
    windowManager.openWindow({ panel: 'flight-a', title: 'FLIGHT A' });
    windowManager.savePositionLayout('FLIGHT');
    windowManager.reset();
    windowManager.openWindow({ panel: 'global-b', title: 'GLOBAL B' });
    windowManager.saveToStorage();
    windowManager.reset();
    expect(windowManager.loadPositionLayout('FLIGHT')).toBe(true);
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['flight-a']);
    expect(windowManager.loadFromStorage()).toBe(true);
    expect(windowManager.getSnapshot().windows.map((w) => w.panel)).toEqual(['global-b']);
  });

  it('clearPositionLayout removes exactly the position key', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.savePositionLayout('COMMS');
    expect(localStorage.getItem(WM_STORAGE_PREFIX + 'COMMS')).toBeTruthy();
    windowManager.clearPositionLayout('COMMS');
    expect(localStorage.getItem(WM_STORAGE_PREFIX + 'COMMS')).toBeNull();
    expect(windowManager.loadPositionLayout('COMMS')).toBe(false);
  });

  it('garbage under a position key → loadPositionLayout false, state untouched', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    localStorage.setItem(WM_STORAGE_PREFIX + 'SCIENCE', '{{{');
    // K1-16: this assertion used to compare a snapshot against a SECOND
    // getSnapshot() taken after the same read, and getSnapshot() returns the
    // live object by reference (windowManager.ts:932), so both sides were the
    // same number by construction and the check could never fail. The version
    // has to be captured BEFORE the rejected load and compared AFTER it — that
    // is the only form that notices a rejected load mutating state anyway.
    const versionBefore = windowManager.getSnapshot().version;
    expect(windowManager.loadPositionLayout('SCIENCE')).toBe(false);
    const snap = windowManager.getSnapshot();
    expect(snap.windows.map((w) => w.panel)).toEqual(['a']); // unchanged
    expect(snap.version).toBe(versionBefore);
  });

  it('WAVE-1: an out-of-bounds or degenerate persisted rect is REJECTED, not rendered', () => {
    // Before the fix `isRect` accepted any positive finite size, so a corrupt or
    // hostile localStorage payload passed validation and WindowFrame rendered it
    // verbatim as left/top/width/height. Clamping only happened in resizeWindow,
    // never on load.
    const payload = (rect: unknown) =>
      JSON.stringify({
        windows: [
          { id: 'w1', panel: 'p', title: 'T', rect, z: 1, minimized: false, maximized: false },
        ],
        nextZ: 2,
      });

    localStorage.setItem(WM_STORAGE_PREFIX + 'SCIENCE', payload({ x: 0, y: 0, w: 1e9, h: 100 }));
    expect(windowManager.loadPositionLayout('SCIENCE')).toBe(false);

    localStorage.setItem(WM_STORAGE_PREFIX + 'SCIENCE', payload({ x: -1e9, y: 0, w: 400, h: 300 }));
    expect(windowManager.loadPositionLayout('SCIENCE')).toBe(false);

    localStorage.setItem(WM_STORAGE_PREFIX + 'SCIENCE', payload({ x: 0, y: 0, w: Infinity, h: 100 }));
    expect(windowManager.loadPositionLayout('SCIENCE')).toBe(false);

    localStorage.setItem(WM_STORAGE_PREFIX + 'SCIENCE', payload({ x: 0, y: 0, w: Number.NaN, h: 100 }));
    expect(windowManager.loadPositionLayout('SCIENCE')).toBe(false);

    // A tiny-but-positive rect is ACCEPTED and clamped up to MIN_WIN_W/H by
    // loadPositionLayout — that clamp predates this change and is the desired
    // recovery, so it must keep working.
    localStorage.setItem(WM_STORAGE_PREFIX + 'SCIENCE', payload({ x: 10, y: 10, w: 1e-9, h: 1e-9 }));
    expect(windowManager.loadPositionLayout('SCIENCE')).toBe(true);
    const tiny = windowManager.getSnapshot().windows[0].rect;
    expect(tiny.w).toBeGreaterThanOrEqual(280);
    expect(tiny.h).toBeGreaterThanOrEqual(160);

    // A legitimate cascade rect still loads.
    windowManager.openWindow({ panel: 'legit', title: 'Legit' });
    const legit = windowManager.getSnapshot().windows[0];
    localStorage.setItem(
      WM_STORAGE_PREFIX + 'SCIENCE',
      payload({ x: legit.rect.x, y: legit.rect.y, w: legit.rect.w, h: legit.rect.h }),
    );
    expect(windowManager.loadPositionLayout('SCIENCE')).toBe(true);
  });
});

