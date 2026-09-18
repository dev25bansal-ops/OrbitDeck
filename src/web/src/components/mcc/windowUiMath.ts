/**
 * W4B (2026-09-19): windowUiMath — pure pointer→geometry math for the MCC
 * window-manager UI (drag deltas, 8-edge resize with min-size clamp, snap
 * overlay rects, z-order helpers).
 *
 * Deliberately imports NOTHING from state/windowManager: `UiRect` is
 * structurally identical to the W4A `WinRect` contract (and `UiViewport` to
 * `Viewport`), so values flow straight into kernel's ops under TS structural
 * typing — and this module + its tests build green independently of the
 * concurrent W4A core.
 */

// ── types ────────────────────────────────────────────────────────────────────

/** Window rect in canvas-local px. Structurally = W4A WinRect. */
export interface UiRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface UiSize {
  w: number;
  h: number;
}

/** Canvas viewport size in px. Structurally = W4A Viewport. */
export interface UiViewport {
  w: number;
  h: number;
}

/** The eight resize-handle directions. */
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** Snap zones (structurally = W4A SnapZone). */
export type SnapZoneName = 'left' | 'right' | 'top' | null;

// ── drag / resize ────────────────────────────────────────────────────────────

/** Translate a rect by a pointer delta (window drag). */
export function dragRect(rect: UiRect, dx: number, dy: number): UiRect {
  return { x: rect.x + dx, y: rect.y + dy, w: rect.w, h: rect.h };
}

/**
 * Apply a pointer delta to `rect` from the given resize edge, clamping to
 * `min`. East/South grow in place; West/North keep the OPPOSITE corner fixed
 * (x/y move with the edge unless clamped, in which case the anchor edge
 * stops moving instead of the size going negative). Corners compose both.
 */
export function resizeRect(
  rect: UiRect,
  edge: ResizeEdge,
  dx: number,
  dy: number,
  min: UiSize,
): UiRect {
  let { x, y, w, h } = rect;
  if (edge.includes('e')) {
    w = Math.max(min.w, w + dx);
  }
  if (edge.includes('s')) {
    h = Math.max(min.h, h + dy);
  }
  if (edge.includes('w')) {
    const nw = Math.max(min.w, w - dx);
    x = x + (w - nw);
    w = nw;
  }
  if (edge.includes('n')) {
    const nh = Math.max(min.h, h - dy);
    y = y + (h - nh);
    h = nh;
  }
  return { x, y, w, h };
}

// ── snap assist ──────────────────────────────────────────────────────────────

/** Mirrors W4A's SNAP_GUTTER_PX / MIN_WIN_W so the preview shows the EXACT
 *  rect `applySnap` will commit (half viewport minus 8 px gutter per side). */
const SNAP_GUTTER_PX = 8;
const MIN_SNAP_W = 280;

/**
 * Where `applySnap(zone, viewport)` would place the window — the translucent
 * preview rect shown while dragging. Mirrors the W4A zone semantics:
 * left/right halves (8 px gutter), top = full-viewport (maximize).
 * `null` → no overlay.
 */
export function snapOverlayRect(zone: SnapZoneName, viewport: UiViewport): UiRect | null {
  switch (zone) {
    case 'left': {
      const w = Math.max(MIN_SNAP_W, Math.floor(viewport.w / 2) - SNAP_GUTTER_PX);
      return { x: 0, y: 0, w, h: viewport.h };
    }
    case 'right': {
      const w = Math.max(MIN_SNAP_W, Math.floor(viewport.w / 2) - SNAP_GUTTER_PX);
      return { x: viewport.w - w, y: 0, w, h: viewport.h };
    }
    case 'top':
      return { x: 0, y: 0, w: viewport.w, h: viewport.h };
    default:
      return null;
  }
}

// ── drag clamping ────────────────────────────────────────────────────────────

/** Mirror of W4A's title-bar reachability clamp (moveWindow): at least
 *  MIN_TITLE_VISIBLE_PX of the window stays inside each side, y ∈
 *  [0, viewport.h − TITLE_BAR_H]. Constants from state/windowManager. */
const MIN_TITLE_VISIBLE_PX = 60;
const TITLE_BAR_H = 36;

/**
 * The rect W4A `moveWindow` will actually commit for a desired position.
 * Frames clamp the drag rect with this BEFORE feeding it to `snapZoneFor`,
 * so the snap preview reflects the committed geometry (e.g. a title dragged
 * above y=0 clamps to y=0 and correctly arms the 'top' zone).
 */
export function clampDragRect(rect: UiRect, viewport: UiViewport): UiRect {
  const loX = MIN_TITLE_VISIBLE_PX - rect.w;
  const hiX = viewport.w - MIN_TITLE_VISIBLE_PX;
  const x = loX <= hiX ? clamp(rect.x, loX, hiX) : loX;
  const hiY = Math.max(0, viewport.h - TITLE_BAR_H);
  const y = clamp(rect.y, 0, hiY);
  return { ...rect, x, y };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ── z-order helpers ──────────────────────────────────────────────────────────

/** Windows sorted front-to-back (z descending). Non-mutating. */
export function orderWindowsByZ<T extends { z: number }>(windows: readonly T[]): T[] {
  return [...windows].sort((a, b) => b.z - a.z);
}

/**
 * Id of the visually active window: highest z among NON-minimized windows,
 * or null when the desktop is empty / everything is minimized.
 */
export function topmostWindowId<T extends { id: string; z: number; minimized: boolean }>(
  windows: readonly T[],
): string | null {
  let best: T | null = null;
  for (const w of windows) {
    if (w.minimized) continue;
    if (best === null || w.z > best.z) best = w;
  }
  return best === null ? null : best.id;
}
