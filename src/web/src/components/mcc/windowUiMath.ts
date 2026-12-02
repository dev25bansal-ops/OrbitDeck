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

// ── A01 audit: pure decision helpers (B1 / n5 / n6) ───────────────────────

/**
 * B1 (BLOCKER): a title-bar press whose pointer never (meaningfully) moved
 * is a CLICK, not a drag — it must not commit a snap. The frame tracks the
 * flag once this predicate flips true.
 */
export const DRAG_MOVED_THRESHOLD_PX = 2;

export function dragMoved(dx: number, dy: number): boolean {
  return Math.abs(dx) + Math.abs(dy) > DRAG_MOVED_THRESHOLD_PX;
}

/** n5: what a title-bar double-click should do, as a pure decision:
 *  - snapped-not-maximized (restoreRect present, maximized false) → 'un-snap'
 *    (applySnap(null) back to the floating rect);
 *  - maximized or plain float → 'toggle-maximize'. */
export type TitleBarDblClickAction = 'toggle-maximize' | 'un-snap';

export function titleBarDblClickAction(win: {
  maximized: boolean;
  restoreRect?: unknown;
}): TitleBarDblClickAction {
  if (!win.maximized && win.restoreRect !== undefined && win.restoreRect !== null) {
    return 'un-snap';
  }
  return 'toggle-maximize';
}

/** n6: CYCLE MODE rotation — the FIRST press (presses = 0) must land on
 *  modes[0] (grid), then wrap.
 *
 *  K3-60: both arguments are reduced to integers BEFORE the modulo, so the
 *  result is always a valid array index in [0, count). The pre-fix
 *  `((presses % count) + count) % count` handed back a FRACTIONAL value for
 *  a fractional press count — cycleTileIndex(1.5, 3) → 1.5 — which indexes
 *  `undefined` in the caller's TILE_CYCLE array and dispatches no tile at all.
 *  `count` is floored rather than rejected so a fractional mode count degrades
 *  to the whole modes it contains rather than to NaN.
 *  Non-finite inputs are out of scope for this fix and still yield NaN.
 */
export function cycleTileIndex(presses: number, count: number): number {
  const c = Math.max(1, Math.floor(count));
  return ((Math.trunc(presses) % c) + c) % c;
}

// ── W5: keyboard window-manager keymap ─────────────────────────────────────

/**
 * F2/F6 (MCC review, HEAD 27407bf0): the ONE shortcut-exclusion rule.
 *
 * An element that natively CONSUMES a keystroke must exempt every app-level
 * keydown handler — the WM chords (Ctrl+Alt+W/M/G…), the replay bar
 * (Space/←/→/R) and the alarm board's Ctrl+Alt+A alike. The rule has two
 * families:
 *
 *  1. EDITABLE — form fields and editable regions, the documented 4-tag rule
 *     (`input, textarea, select, [contenteditable]`, K3-61). Every copy of the
 *     guard that listed only some of these shipped a defect: the WM shell
 *     omitted SELECT, the alarm panel omitted SELECT, and the replay bar was
 *     correct for the four tags.
 *  2. ACTIVATABLE — real buttons, links, summaries and anything the ARIA
 *     roles make activatable or arrow-key-owned (`[role=button]`, tabs and
 *     tablists, radios, checkboxes, switches, menu items, options, sliders).
 *     F2: the replay bar's Space handler ran `preventDefault()` for a focused
 *     ACK button, which suppresses native button activation app-wide — the
 *     operator pressed Space on ACK and the replay transport toggled instead.
 *
 * `closest()` covers descendants (a <span> inside a button), and a null /
 * detached node is never exempt, so shortcuts keep working from body/plain
 * containers. `[contenteditable="false"]` is deliberately NOT matched — it is
 * not editable.
 */
/**
 * R-HK-4: the split. KEYS A CONTROL NATIVELY CONSUMES (Space, Enter, arrows on
 * tabs/radios — the F2 fix) get the FULL exemption below, including activatable
 * widgets. CHORDS and PLAIN LETTERS (Ctrl+Alt+W/M/G, R, Shift+V) are not
 * natively consumed by a button or link, so exempting those targets silenced
 * every MCC shortcut after any click (the regression this fixes). Chord/letter
 * paths therefore use isEditableTarget — the original 4-tag rule only.
 */
const EDITABLE_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
].join(', ');

const KEYSTROKE_OWNER_SELECTOR = [
  EDITABLE_SELECTOR,
  // natively activatable
  'button',
  'a[href]',
  'summary',
  // ARIA-activatable / arrow-key-owned
  '[role="button"]',
  '[role="tab"]',
  '[role="tablist"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="slider"]',
].join(', ');

/**
 * True when `node` (or an ancestor) natively owns the keystroke — an editable
 * field or an activatable control. Every global hotkey handler must return
 * early on true (F2/F6; see KEYSTROKE_OWNER_SELECTOR).
 *
 * The argument is the event's `target`/`activeElement`, which is typed
 * `EventTarget | null` at the call site and is only an Element when the key
 * landed INSIDE the document (a window-level `fireEvent.keyDown(window, …)`
 * targets the Window). Non-Element targets are never exempt.
 */
/**
 * R-HK-4: true only for EDITABLE targets — the guard every chord/letter hotkey
 * uses. A focused button must not swallow Ctrl+Alt+G; a focused input must
 * still own every key. Space/Enter consumers keep isEditableOrActivatable.
 */
export function isEditableTarget(node: EventTarget | null | undefined): boolean {
  if (node === null || node === undefined) return false;
  if (typeof (node as Element).closest !== 'function') return false;
  const el = node as Element;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return el.closest(EDITABLE_SELECTOR) !== null;
}

export function isEditableOrActivatable(node: EventTarget | null | undefined): boolean {
  if (node === null || node === undefined) return false;
  if (typeof (node as Element).closest !== 'function') return false; // Window, Document, …: not an element
  const el = node as Element;
  // Browser-native check first: covers contenteditable set programmatically or
  // inherited from designMode, which the attribute selector cannot see.
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return el.closest(KEYSTROKE_OWNER_SELECTOR) !== null;
}

/** Every WM action the global keydown handler can dispatch. */
export type WmKeyAction =
  | 'snap-left'
  | 'snap-right'
  | 'snap-max'
  | 'snap-tl'
  | 'snap-tr'
  | 'snap-bl'
  | 'snap-br'
  | 'tile-grid'
  | 'tile-columns'
  | 'tile-rows'
  | 'close'
  | 'minimize';

/** Minimal KeyboardEvent surface keymapFor reads (test-friendly). */
export interface WmKeyInput {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  key: string;
}

export interface WmKeyBinding {
  action: WmKeyAction;
  /** true → the action targets the focused window and is ignored when the
   *  desktop has none; false → desktop-wide (tiling). */
  needsFocused: boolean;
}

/**
 * Pure WM keybinding resolver. EVERY shortcut requires BOTH Ctrl and Alt, so
 * plain keys, Shift+V (push-to-talk), Space and every other app shortcut
 * fall through with null. Shift is deliberately tolerated on top (e.g.
 * Ctrl+Alt+Shift+Left binds like Ctrl+Alt+Left); letters match case-
 * insensitively so caps-lock / shift variants still resolve.
 *
 * Bindings:
 *  Ctrl+Alt+← / →      snap-left / snap-right (halves)
 *  Ctrl+Alt+↑          snap-max (top zone = maximize)
 *  Ctrl+Alt+1 / 2 / 3 / 4   snap-tl / tr / bl / br (quarters)
 *  Ctrl+Alt+G / C / R  tile-grid / tile-columns / tile-rows
 *  Ctrl+Alt+W          close focused window
 *  Ctrl+Alt+M          minimize focused window
 *
 * TARGET exclusion is shell-side, NOT here: this fn only parses the
 * modifier/key combination, so every caller must skip WM shortcuts while
 * focus is inside an element that owns the keystroke — use the shared
 * `isEditableOrActivatable` predicate above (the 4-tag editable rule PLUS
 * activatable controls; F2/F6 moved every hand-rolled guard onto it).
 * K3-61: the list shipped in WindowManagerShell.tsx named only
 * INPUT/TEXTAREA/contentEditable, so a focused <select> still swallowed
 * Ctrl+Alt+W/M/G/C/R (F6 kept the shell honest by reusing the predicate).
 */
export function keymapFor(e: WmKeyInput): WmKeyBinding | null {
  if (!e.ctrlKey || !e.altKey) return null;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const bind = (action: WmKeyAction, needsFocused: boolean): WmKeyBinding => ({
    action,
    needsFocused,
  });
  switch (k) {
    case 'ArrowLeft':
      return bind('snap-left', true);
    case 'ArrowRight':
      return bind('snap-right', true);
    case 'ArrowUp':
      return bind('snap-max', true);
    case '1':
      return bind('snap-tl', true);
    case '2':
      return bind('snap-tr', true);
    case '3':
      return bind('snap-bl', true);
    case '4':
      return bind('snap-br', true);
    case 'g':
      return bind('tile-grid', false);
    case 'c':
      return bind('tile-columns', false);
    case 'r':
      return bind('tile-rows', false);
    case 'w':
      return bind('close', true);
    case 'm':
      return bind('minimize', true);
    default:
      return null;
  }
}
