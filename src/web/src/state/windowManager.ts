/**
 * W4A (2026-09-19): windowManager — the OS-like window model for MCC panels
 * (Wave 4): floating windows that drag, resize, snap (left/right/top),
 * z-order on focus, minimize/restore, cascade, and persist per console.
 *
 * Design mirrors pollSequencer.ts / twinStore.ts (module singleton + listener
 * Set + versioned snapshot) but never imports them:
 *  - the core is a set of PURE functions, each taking a WindowLayout and
 *    returning either a NEW layout or the SAME object when the action is a
 *    no-op (unknown id etc.) — inputs are never mutated, so every rule is
 *    unit-testable in isolation and the wm-ui builder can diff snapshots by
 *    reference;
 *  - the singleton store wraps the pure ops with the CURRENT viewport
 *    (setViewport), exposes getSnapshot/subscribe for useSyncExternalStore,
 *    and owns persistence: serialize/deserialize with strict validation
 *    (garbage → null, never throws) plus localStorage save/load/clear keyed
 *    per console position (`orbitdeck.wm.${positionId}`, jsdom-safe).
 */

// ── types ───────────────────────────────────────────────────────────────────

/** Window geometry in console (viewport) pixel space. */
export interface WinRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One managed panel window. */
export interface WindowState {
  id: string;
  /** Panel key rendered inside the window (registry id, free-form string). */
  panel: string;
  title: string;
  rect: WinRect;
  /** Paint order: higher z renders above lower z. */
  z: number;
  minimized: boolean;
  maximized: boolean;
  /** Floating rect captured when the window was maximized/snapped, so
   *  un-maximize (or applySnap(null)) can restore the exact previous rect. */
  restoreRect?: WinRect;
}

/** Full window-manager state — serialisable; the pure ops' input and output. */
export interface WindowLayout {
  windows: WindowState[];
  /** Monotonic z counter: the next window/focus gets `nextZ`, then it bumps. */
  nextZ: number;
}

/** Edge a dragged window is hovering over, or null when free-floating. */
export type SnapZone = 'left' | 'right' | 'top' | null;

/** Console viewport the window manager lays out against. */
export interface Viewport {
  w: number;
  h: number;
}

// ── constants ───────────────────────────────────────────────────────────────

/** Minimum window size (resize clamp). */
export const MIN_WIN_W = 280;
export const MIN_WIN_H = 160;
/** Drag distance (px) from an edge that arms a snap zone. */
export const SNAP_EDGE_PX = 12;
/** Gutter (px) removed from each half when snapping left/right. */
export const SNAP_GUTTER_PX = 8;
/** Cascade step (px) between successive default window origins. */
export const CASCADE_STEP_PX = 60;
/** Number of cascade slots before the offset wraps. */
export const CASCADE_SLOTS = 8;
/** Base cascade origin (px from the viewport's top-left). */
export const CASCADE_BASE_PX = 24;
/** Default size for a cascaded (no explicit rect) window. */
export const CASCADE_W = 480;
export const CASCADE_H = 320;
/** Minimum title-bar width (px) that must stay inside the viewport when
 *  dragging, so the window can always be grabbed back. */
export const MIN_TITLE_VISIBLE_PX = 60;
/** Title-bar height kept inside the viewport's bottom edge when dragging. */
export const TITLE_BAR_H = 36;
/** localStorage key prefix for per-console window persistence. */
export const WM_STORAGE_PREFIX = 'orbitdeck.wm.';

// ── helpers ─────────────────────────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

const cloneRect = (r: WinRect): WinRect => ({ x: r.x, y: r.y, w: r.w, h: r.h });

const findWin = (l: WindowLayout, id: string): WindowState | undefined =>
  l.windows.find((w) => w.id === id);

/** Replace one window in the layout (pure); identity-preserving elsewhere. */
function mapWindow(
  l: WindowLayout,
  id: string,
  fn: (w: WindowState) => WindowState,
): WindowLayout {
  const target = findWin(l, id);
  if (!target) return l; // unknown id → same reference, no-op
  return {
    ...l,
    windows: l.windows.map((w) => (w === target ? fn(w) : w)),
  };
}

export function emptyLayout(): WindowLayout {
  return { windows: [], nextZ: 1 };
}

/** Next unique `w${n}` id derived from the max numeric suffix in use. */
function nextWindowId(l: WindowLayout): string {
  let max = 0;
  for (const w of l.windows) {
    const m = /^w(\d+)$/.exec(w.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `w${max + 1}`;
}

// ── pure window operations (never mutate the input layout) ─────────────────

/**
 * Open a window: unique `w${n}` id, z = nextZ (nextZ bumps). The caller
 * supplies the rect (wm-ui passes cascadeRect(...) or a restored one).
 */
export function openWindow(
  l: WindowLayout,
  opts: { panel: string; title: string; rect: WinRect },
): WindowLayout {
  const win: WindowState = {
    id: nextWindowId(l),
    panel: opts.panel,
    title: opts.title,
    rect: cloneRect(opts.rect),
    z: l.nextZ,
    minimized: false,
    maximized: false,
  };
  return { windows: [...l.windows, win], nextZ: l.nextZ + 1 };
}

/** Close a window. Unknown id → SAME layout reference (no-op). */
export function closeWindow(l: WindowLayout, id: string): WindowLayout {
  if (!findWin(l, id)) return l;
  return { ...l, windows: l.windows.filter((w) => w.id !== id) };
}

/** Raise a window to the top of the z-order (focus). Others keep their z. */
export function focusWindow(l: WindowLayout, id: string): WindowLayout {
  const target = findWin(l, id);
  if (!target) return l;
  if (target.z === l.nextZ - 1) return l; // already frontmost → no-op
  return {
    windows: l.windows.map((w) => (w.id === id ? { ...w, z: l.nextZ } : w)),
    nextZ: l.nextZ + 1,
  };
}

/**
 * Move a window, clamped so the title bar stays reachable inside the
 * viewport: y ≥ 0 (and the title row stays above the bottom edge), at least
 * MIN_TITLE_VISIBLE_PX of the window horizontally inside each side.
 */
export function moveWindow(
  l: WindowLayout,
  id: string,
  x: number,
  y: number,
  viewport: Viewport,
): WindowLayout {
  return mapWindow(l, id, (w) => {
    const rect = w.rect;
    const loX = MIN_TITLE_VISIBLE_PX - rect.w; // right edge still ≥ 60 px in
    const hiX = viewport.w - MIN_TITLE_VISIBLE_PX; // left edge still ≥ 60 px in
    const cx = loX <= hiX ? clamp(x, loX, hiX) : clamp(x, loX, loX);
    const hiY = Math.max(0, viewport.h - TITLE_BAR_H);
    const cy = clamp(y, 0, hiY);
    return { ...w, rect: { ...rect, x: cx, y: cy } };
  });
}

/** Resize with the minimum-size clamp (280×160). */
export function resizeWindow(
  l: WindowLayout,
  id: string,
  rect: WinRect,
): WindowLayout {
  return mapWindow(l, id, (w) => ({
    ...w,
    rect: {
      x: rect.x,
      y: rect.y,
      w: Math.max(MIN_WIN_W, rect.w),
      h: Math.max(MIN_WIN_H, rect.h),
    },
  }));
}

/**
 * Maximize ↔ restore. Maximizing stores the current rect in restoreRect and
 * fills the viewport; un-maximizing restores the stored rect EXACTLY.
 */
export function toggleMaximize(
  l: WindowLayout,
  id: string,
  viewport: Viewport,
): WindowLayout {
  return mapWindow(l, id, (w) => {
    if (w.maximized) {
      const restore = w.restoreRect
        ? cloneRect(w.restoreRect)
        : {
            x: CASCADE_BASE_PX,
            y: CASCADE_BASE_PX,
            w: Math.min(CASCADE_W, viewport.w),
            h: Math.min(CASCADE_H, viewport.h),
          };
      const { restoreRect: _drop, ...rest } = w;
      return { ...rest, rect: restore, maximized: false };
    }
    return {
      ...w,
      restoreRect: cloneRect(w.rect),
      rect: { x: 0, y: 0, w: viewport.w, h: viewport.h },
      maximized: true,
    };
  });
}

/** Minimize ↔ restore (z and rect untouched; wm-ui hides minimized windows). */
export function toggleMinimize(l: WindowLayout, id: string): WindowLayout {
  return mapWindow(l, id, (w) => ({ ...w, minimized: !w.minimized }));
}

/**
 * Which snap zone a dragged rect is hovering over (checked in title-bar
 * order): the title bar within SNAP_EDGE_PX of the viewport top → 'top';
 * left edge within SNAP_EDGE_PX of x=0 → 'left'; right edge within
 * SNAP_EDGE_PX of the viewport's right edge → 'right'; otherwise null.
 */
export function snapZoneFor(rect: WinRect, viewport: Viewport): SnapZone {
  if (Math.abs(rect.y) <= SNAP_EDGE_PX) return 'top';
  if (Math.abs(rect.x) <= SNAP_EDGE_PX) return 'left';
  if (Math.abs(rect.x + rect.w - viewport.w) <= SNAP_EDGE_PX) return 'right';
  return null;
}

/**
 * Snap a window to a zone:
 *  - 'left' / 'right': half the viewport minus the 8 px gutter per side,
 *    full height; maximized=false.
 *  - 'top': full viewport, maximized=true.
 *  - null: restore the pre-snap floating rect (restoreRect) if present.
 * The floating rect is captured once (a re-snap while already snapped keeps
 * the ORIGINAL restoreRect so un-snap returns to the true floating geometry).
 */
export function applySnap(
  l: WindowLayout,
  id: string,
  zone: Exclude<SnapZone, null>,
  viewport: Viewport,
): WindowLayout;
export function applySnap(
  l: WindowLayout,
  id: string,
  zone: SnapZone,
  viewport: Viewport,
): WindowLayout;
export function applySnap(
  l: WindowLayout,
  id: string,
  zone: SnapZone,
  viewport: Viewport,
): WindowLayout {
  const target = findWin(l, id);
  if (!target) return l;
  if (zone === null) {
    if (!target.restoreRect) return l; // nothing to restore → no-op
    return mapWindow(l, id, (w) => {
      const { restoreRect, ...rest } = w;
      return { ...rest, rect: cloneRect(restoreRect!), maximized: false };
    });
  }
  const halfW = Math.max(MIN_WIN_W, Math.floor(viewport.w / 2) - SNAP_GUTTER_PX);
  const rect: WinRect =
    zone === 'left'
      ? { x: 0, y: 0, w: halfW, h: viewport.h }
      : zone === 'right'
        ? { x: viewport.w - halfW, y: 0, w: halfW, h: viewport.h }
        : { x: 0, y: 0, w: viewport.w, h: viewport.h };
  return mapWindow(l, id, (w) => ({
    ...w,
    // Capture the floating rect only when leaving a free-floating state.
    restoreRect: w.restoreRect ? cloneRect(w.restoreRect) : cloneRect(w.rect),
    rect,
    maximized: zone === 'top',
  }));
}

/**
 * Default geometry for a newly opened window: 60 px cascade steps from the
 * base origin, wrapping after CASCADE_SLOTS windows, clamped into the
 * viewport so the window is always fully visible.
 */
export function cascadeRect(
  existing: WindowState[],
  viewport: Viewport,
): WinRect {
  const w = Math.min(CASCADE_W, viewport.w);
  const h = Math.min(CASCADE_H, viewport.h);
  const step = existing.length % CASCADE_SLOTS;
  const x = clamp(
    CASCADE_BASE_PX + step * CASCADE_STEP_PX,
    0,
    Math.max(0, viewport.w - w),
  );
  const y = clamp(
    CASCADE_BASE_PX + step * CASCADE_STEP_PX,
    0,
    Math.max(0, viewport.h - h),
  );
  return { x, y, w, h };
}

/** Window ids sorted by z descending (front → back). */
export function bringToFrontOrder(l: WindowLayout): string[] {
  return [...l.windows].sort((a, b) => b.z - a.z).map((w) => w.id);
}

// ── serialisation (strict validation; garbage → null, never throws) ────────

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isRect(v: unknown): v is WinRect {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return isNum(r.x) && isNum(r.y) && isNum(r.w) && isNum(r.h) && r.w > 0 && r.h > 0;
}

function isWindow(v: unknown): v is WindowState {
  if (typeof v !== 'object' || v === null) return false;
  const w = v as Record<string, unknown>;
  if (typeof w.id !== 'string' || !w.id) return false;
  if (typeof w.panel !== 'string') return false;
  if (typeof w.title !== 'string') return false;
  if (!isRect(w.rect)) return false;
  if (!isNum(w.z)) return false;
  if (typeof w.minimized !== 'boolean' || typeof w.maximized !== 'boolean') return false;
  if (w.restoreRect !== undefined && !isRect(w.restoreRect)) return false;
  return true;
}

/** Layout → JSON string (localStorage payload). */
export function serialize(l: WindowLayout): string {
  return JSON.stringify(l);
}

/** JSON string → validated layout, or null for ANY malformed input. */
export function deserialize(raw: string): WindowLayout | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const l = parsed as Record<string, unknown>;
    if (!Array.isArray(l.windows)) return null;
    if (!isNum(l.nextZ)) return null;
    const ids = new Set<string>();
    for (const w of l.windows) {
      if (!isWindow(w)) return null;
      if (ids.has(w.id)) return null; // duplicate ids would break lookups
      ids.add(w.id);
    }
    return {
      windows: (l.windows as WindowState[]).map((w) => ({
        ...w,
        rect: cloneRect(w.rect),
        restoreRect: w.restoreRect ? cloneRect(w.restoreRect) : undefined,
      })),
      nextZ: l.nextZ,
    };
  } catch {
    return null;
  }
}

// ── store (module singleton; twinStore's listener/version pattern) ─────────

export interface WindowSnapshot extends WindowLayout {
  /** Monotonic counter bumped on every published transition. */
  version: number;
}

type Listener = (snap: WindowSnapshot) => void;

const DEFAULT_VIEWPORT: Viewport = { w: 1280, h: 800 };

class WindowManagerStore {
  private state: WindowLayout = emptyLayout();
  private snap: WindowSnapshot = { version: 1, ...this.state };
  private listeners = new Set<Listener>();
  private viewport: Viewport = { ...DEFAULT_VIEWPORT };

  // ── subscription core ─────────────────────────────────────────────────────
  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): WindowSnapshot => this.snap;

  // ── viewport ──────────────────────────────────────────────────────────────
  /** Update the console viewport used by move/maximize/snap/cascade. */
  setViewport = (v: Viewport): void => {
    if (!isNum(v.w) || !isNum(v.h) || v.w <= 0 || v.h <= 0) return;
    this.viewport = { w: v.w, h: v.h };
  };

  getViewport = (): Viewport => ({ ...this.viewport });

  // ── actions (delegate to the pure core; notify only on real changes) ─────
  /** Open a window; rect defaults to the next cascade slot. */
  openWindow = (opts: {
    panel: string;
    title: string;
    rect?: WinRect;
  }): void => {
    const rect = opts.rect ?? cascadeRect(this.state.windows, this.viewport);
    this.apply(openWindow(this.state, { panel: opts.panel, title: opts.title, rect }));
  };

  closeWindow = (id: string): void => this.apply(closeWindow(this.state, id));

  focusWindow = (id: string): void => this.apply(focusWindow(this.state, id));

  moveWindow = (id: string, x: number, y: number): void =>
    this.apply(moveWindow(this.state, id, x, y, this.viewport));

  resizeWindow = (id: string, rect: WinRect): void =>
    this.apply(resizeWindow(this.state, id, rect));

  toggleMaximize = (id: string): void =>
    this.apply(toggleMaximize(this.state, id, this.viewport));

  toggleMinimize = (id: string): void =>
    this.apply(toggleMinimize(this.state, id));

  applySnap = (id: string, zone: SnapZone): void =>
    this.apply(applySnap(this.state, id, zone, this.viewport));

  /** Snap-zone hint for a dragged rect against the CURRENT viewport. */
  snapZoneFor = (rect: WinRect): SnapZone => snapZoneFor(rect, this.viewport);

  /** Next cascade geometry against the CURRENT viewport. */
  cascadeRect = (): WinRect => cascadeRect(this.state.windows, this.viewport);

  bringToFrontOrder = (): string[] => bringToFrontOrder(this.state);

  // ── persistence (per console position; jsdom-safe) ────────────────────────
  saveToStorage = (positionId: string): void => {
    try {
      localStorage.setItem(WM_STORAGE_PREFIX + positionId, serialize(this.state));
    } catch {
      // Storage disabled/quota — persistence is best-effort, never fatal.
    }
  };

  /** Load a saved layout; returns true when a VALID layout was applied. */
  loadFromStorage = (positionId: string): boolean => {
    try {
      const raw = localStorage.getItem(WM_STORAGE_PREFIX + positionId);
      if (raw === null) return false;
      const layout = deserialize(raw);
      if (!layout) return false;
      this.apply(layout);
      return true;
    } catch {
      return false;
    }
  };

  clearStorage = (positionId: string): void => {
    try {
      localStorage.removeItem(WM_STORAGE_PREFIX + positionId);
    } catch {
      // best-effort
    }
  };

  // ── test/reset surface ────────────────────────────────────────────────────
  /** Cold console: empty layout, viewport back to the default. */
  reset = (): void => {
    this.viewport = { ...DEFAULT_VIEWPORT };
    this.apply(emptyLayout());
  };

  private apply(next: WindowLayout): void {
    if (next === this.state) return; // no-op reducer → no transition
    this.state = next;
    this.snap = { version: this.snap.version + 1, ...next };
    for (const l of this.listeners) l(this.snap);
  }
}

export const windowManager = new WindowManagerStore();
export type { WindowManagerStore };
