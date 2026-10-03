/**
 * W4B (2026-09-19): windowUiMath tests — drag deltas, all eight resize edges
 * (including min-size clamp anchoring), snap overlay rects, z-order helpers.
 */
import { describe, it, expect } from 'vitest';
import {
  cycleTileIndex,
  dragMoved,
  dragRect,
  resizeRect,
  snapOverlayRect,
  clampDragRect,
  orderWindowsByZ,
  titleBarDblClickAction,
  topmostWindowId,
  type UiRect,
  type UiSize,
} from './windowUiMath';

const R: UiRect = { x: 100, y: 50, w: 400, h: 300 };
const MIN: UiSize = { w: 100, h: 80 };

describe('dragRect', () => {
  it('translates by the pointer delta, size untouched', () => {
    expect(dragRect(R, 25, -15)).toEqual({ x: 125, y: 35, w: 400, h: 300 });
  });
  it('handles zero and negative deltas', () => {
    expect(dragRect(R, 0, 0)).toEqual(R);
    expect(dragRect(R, -100, -50)).toEqual({ x: 0, y: 0, w: 400, h: 300 });
  });
});

describe('resizeRect — free edges', () => {
  it('e: grows width, x/y/h fixed', () => {
    expect(resizeRect(R, 'e', 30, 999, MIN)).toEqual({ x: 100, y: 50, w: 430, h: 300 });
  });
  it('s: grows height, x/y/w fixed', () => {
    expect(resizeRect(R, 's', 999, -20, MIN)).toEqual({ x: 100, y: 50, w: 400, h: 280 });
  });
  it('w: east edge stays anchored; x moves with the drag', () => {
    // Drag the west edge 40 px LEFT → window grows westward (east fixed at 500).
    expect(resizeRect(R, 'w', -40, 0, MIN)).toEqual({ x: 60, y: 50, w: 440, h: 300 });
    // Drag it 60 px RIGHT → window shrinks, east edge still pinned at 500.
    expect(resizeRect(R, 'w', 60, 0, MIN)).toEqual({ x: 160, y: 50, w: 340, h: 300 });
  });
  it('n: south edge stays anchored; y moves with the drag', () => {
    expect(resizeRect(R, 'n', 0, 30, MIN)).toEqual({ x: 100, y: 80, w: 400, h: 270 });
    expect(resizeRect(R, 'n', 0, -30, MIN)).toEqual({ x: 100, y: 20, w: 400, h: 330 });
  });
  it('se: corner drags both free edges', () => {
    expect(resizeRect(R, 'se', 10, -10, MIN)).toEqual({ x: 100, y: 50, w: 410, h: 290 });
  });
  it('nw: corner moves origin and shrinks both dims', () => {
    expect(resizeRect(R, 'nw', 50, 50, MIN)).toEqual({ x: 150, y: 100, w: 350, h: 250 });
  });
  it('ne: x fixed, y moves, w and h both change', () => {
    expect(resizeRect(R, 'ne', -20, 40, MIN)).toEqual({ x: 100, y: 90, w: 380, h: 260 });
  });
  it('sw: y fixed, x moves, w and h both change', () => {
    // West edge +40 → x 140 / w 360 (east pinned at 500); south −60 → h 240.
    expect(resizeRect(R, 'sw', 40, -60, MIN)).toEqual({ x: 140, y: 50, w: 360, h: 240 });
  });
});

describe('resizeRect — min-size clamp', () => {
  it('e clamps at min width, anchor stays put', () => {
    expect(resizeRect(R, 'e', -395, 0, MIN)).toEqual({ x: 100, y: 50, w: 100, h: 300 });
  });
  it('s clamps at min height', () => {
    expect(resizeRect(R, 's', 0, -295, MIN)).toEqual({ x: 100, y: 50, w: 400, h: 80 });
  });
  it('w clamps: the EAST edge stops following; x never crosses it', () => {
    // dragging w far past the fixed east edge (100+400=500): x = 500 - 100.
    expect(resizeRect(R, 'w', 500, 0, MIN)).toEqual({ x: 400, y: 50, w: 100, h: 300 });
  });
  it('n clamps: the SOUTH edge stops following; y never crosses it', () => {
    expect(resizeRect(R, 'n', 0, 500, MIN)).toEqual({ x: 100, y: 270, w: 400, h: 80 });
  });
  it('nw corner clamps both dims at once', () => {
    expect(resizeRect(R, 'nw', 900, 900, MIN)).toEqual({ x: 400, y: 270, w: 100, h: 80 });
  });
  it('growth is never clamped (only the min bound applies)', () => {
    expect(resizeRect(R, 'se', 1000, 1000, MIN)).toEqual({ x: 100, y: 50, w: 1400, h: 1300 });
  });
});

describe('snapOverlayRect', () => {
  const VP = { w: 1000, h: 600 };
  it('left zone = left half minus the 8 px gutter (exact applySnap rect)', () => {
    expect(snapOverlayRect('left', VP)).toEqual({ x: 0, y: 0, w: 492, h: 600 });
  });
  it('right zone = right half minus the gutter, flush with the right edge', () => {
    expect(snapOverlayRect('right', VP)).toEqual({ x: 508, y: 0, w: 492, h: 600 });
  });
  it('top zone = full viewport (maximize)', () => {
    expect(snapOverlayRect('top', VP)).toEqual({ x: 0, y: 0, w: 1000, h: 600 });
  });
  it('null zone = no overlay', () => {
    expect(snapOverlayRect(null, VP)).toBeNull();
  });
  it('narrow viewports clamp the half to the 280 px minimum', () => {
    expect(snapOverlayRect('left', { w: 400, h: 300 })).toEqual({ x: 0, y: 0, w: 280, h: 300 });
  });
});

describe('clampDragRect (mirrors W4A moveWindow title-bar clamp)', () => {
  const VP = { w: 1000, h: 600 };
  it('in-bounds rects pass through untouched', () => {
    expect(clampDragRect(R, VP)).toEqual(R);
  });
  it('y above the top clamps to 0 (arming the top snap zone)', () => {
    expect(clampDragRect({ x: 200, y: -50, w: 400, h: 300 }, VP).y).toBe(0);
  });
  it('y below the title-bar floor clamps to h − 36', () => {
    expect(clampDragRect({ x: 200, y: 9999, w: 400, h: 300 }, VP).y).toBe(564);
  });
  it('x keeps ≥60 px of the window inside each side', () => {
    expect(clampDragRect({ x: -9999, y: 10, w: 400, h: 300 }, VP).x).toBe(-340);
    expect(clampDragRect({ x: 9999, y: 10, w: 400, h: 300 }, VP).x).toBe(940);
  });
  it('a window wider than the viewport still respects both bounds', () => {
    // loX = 60 − 1200 = −1140, hiX = 1000 − 60 = 940: in-bounds x untouched,
    // out-of-bounds x pinned to the nearer bound.
    expect(clampDragRect({ x: 500, y: 10, w: 1200, h: 300 }, VP).x).toBe(500);
    expect(clampDragRect({ x: -2000, y: 10, w: 1200, h: 300 }, VP).x).toBe(-1140);
    expect(clampDragRect({ x: 3000, y: 10, w: 1200, h: 300 }, VP).x).toBe(940);
  });
});

describe('z-order helpers', () => {
  const wins = [
    { id: 'a', z: 2, minimized: false },
    { id: 'b', z: 7, minimized: false },
    { id: 'c', z: 9, minimized: true },
  ];
  it('orderWindowsByZ sorts front-to-back without mutating input', () => {
    const ordered = orderWindowsByZ(wins);
    expect(ordered.map((w) => w.id)).toEqual(['c', 'b', 'a']);
    expect(wins.map((w) => w.id)).toEqual(['a', 'b', 'c']);
  });
  it('topmostWindowId skips minimized windows', () => {
    expect(topmostWindowId(wins)).toBe('b');
  });
  it('topmostWindowId is null for empty / all-minimized desktops', () => {
    expect(topmostWindowId([])).toBeNull();
    expect(topmostWindowId(wins.map((w) => ({ ...w, minimized: true })))).toBeNull();
  });
});

// ══ A01 audit pure helpers (b08, 2026-09-19) ══════════════════════════════

describe('dragMoved (B1: zero-movement click must not snap)', () => {
  it('zero travel and sub-threshold jitter are NOT a move', () => {
    expect(dragMoved(0, 0)).toBe(false); // the exact BLOCKER case
    expect(dragMoved(1, 1)).toBe(false); // |1|+|1| = 2, boundary not exceeded
    expect(dragMoved(-2, 0)).toBe(false);
  });
  it('Manhattan travel past 2 px IS a move', () => {
    expect(dragMoved(3, 0)).toBe(true);
    expect(dragMoved(0, -3)).toBe(true);
    expect(dragMoved(2, 1)).toBe(true);
  });
});

describe('titleBarDblClickAction (n5)', () => {
  it('plain float → toggle-maximize', () => {
    expect(titleBarDblClickAction({ maximized: false })).toBe('toggle-maximize');
  });
  it('snapped-not-maximized (restoreRect present) → un-snap', () => {
    expect(
      titleBarDblClickAction({ maximized: false, restoreRect: { x: 1, y: 2, w: 3, h: 4 } }),
    ).toBe('un-snap');
  });
  it('maximized wins (un-maximize), even with a restoreRect', () => {
    expect(
      titleBarDblClickAction({ maximized: true, restoreRect: { x: 1, y: 2, w: 3, h: 4 } }),
    ).toBe('toggle-maximize');
  });
});

describe('cycleTileIndex (n6: first press lands on grid)', () => {
  it('press 0 → 0 (grid), then 1, 2, wrapping back to 0', () => {
    expect(cycleTileIndex(0, 3)).toBe(0);
    expect(cycleTileIndex(1, 3)).toBe(1);
    expect(cycleTileIndex(2, 3)).toBe(2);
    expect(cycleTileIndex(3, 3)).toBe(0);
    expect(cycleTileIndex(7, 3)).toBe(1);
  });
  it('degenerate inputs are safe', () => {
    expect(cycleTileIndex(5, 0)).toBe(0);
    expect(cycleTileIndex(5, -3)).toBe(0);
    expect(cycleTileIndex(5, 0.5)).toBe(0);
  });

  // K3-60: the pre-fix body returned a FRACTIONAL index for a fractional
  // press count, which indexes `undefined` in the caller's TILE_CYCLE array.
  it('fractional presses are truncated to an integer index', () => {
    expect(cycleTileIndex(1.5, 3)).toBe(1);
    expect(cycleTileIndex(7.9, 3)).toBe(1);
    expect(cycleTileIndex(-1.5, 3)).toBe(2);
  });

  it('fractional counts never yield a fractional or out-of-range index', () => {
    for (const [presses, count] of [
      [1.5, 3],
      [7.9, 3],
      [-1.5, 3],
      [0.5, 2.9],
      [4.2, 1.7],
      [2.5, 3.0],
    ] as [number, number][]) {
      const i = cycleTileIndex(presses, count);
      expect(Number.isInteger(i)).toBe(true);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(Math.max(1, Math.floor(count)));
    }
  });
});
