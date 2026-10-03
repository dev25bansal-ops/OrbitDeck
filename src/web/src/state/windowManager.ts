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
 *
 * W6 (2026-09-19): VIRTUAL DESKS — multiple named window-sets per console
 * position (GNU/Windows-workspace style). The store now tracks a current
 * desk (DESKS = MAIN / REDUNDANT / BACKUP) plus a stashed layout per desk;
 * switchDesk stashes the active layout and restores (or seeds) the target's.
 * All window ops act on the ACTIVE desk only. Persistence upgraded to a v2
 * envelope `{v:2, desk, byDesk}` (each desk still a serialize()d layout);
 * loadFromStorage also accepts legacy v1 (bare serialized layout → MAIN).
 *
 * W7 / mission C04 (2026-09-19): CROSS-DESK MOVE — `moveToDesk` (pure) plus
 * the store action `moveWindowToDesk(id, targetDesk)` transfer one window
 * from the active desk into another desk's stashed layout (seeded empty when
 * unseen). Arrival applies dedup-FOCUS semantics: an older same-panel window
 * on the target desk is dropped so the moved one survives; z is reassigned to
 * the target desk's nextZ. Undo = move back. The v2 envelope already covers
 * byDesk, so moves persist automatically.
 *
 * D-40 (2026-09-22): REAL FOCUS, not just z-order — `WindowLayout.focusedId`.
 * The store modelled "focused" as "frontmost" (`focusWindow` only raised), so
 * the keyboard WM had to read the DOM to learn which window the user is in.
 * Every focus/raise/open now records the id and a close clears it, so the
 * answer survives focus landing on the taskbar chrome or a panel body. It is
 * a POINTER, not an authority: an id is only trusted while it names a window
 * the layout still holds, so a legacy payload (no `focusedId`) and a
 * hand-edited one (dead id) both load cleanly and fall back to the DOM /
 * z-order path.
 * W54-M8 (2026-09-24): PER-POSITION PERSISTENCE — the persisted desktop is
 * keyed by the console POSITION identity key (the canonical position id from
 * components/mcc consolePositions.ts; this module receives it as the typed
 * `ConsolePositionId` from types/console.ts, so the state layer never imports
 * a component module). The layout therefore BELONGS to the seat, and an
 * operator-seat handover that re-seats operators finds the seat's layout
 * waiting under its own key. The storage key shape is unchanged
 * (`orbitdeck.wm.<key>`) so previously saved desktops keep loading; when NO
 * position key is provided the legacy path persists under the bare global
 * key `orbitdeck.wm` — same envelope, same validation, behaviour-neutral for
 * every existing caller.
 */

import type { ConsolePositionId } from '../types/console';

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
  /** D-40: the window the keyboard WM acts on — written by open/focus/raise and
   *  cleared when that window closes. ABSENT means "no focus recorded" (a cold
   *  or legacy-persisted layout), which is why the DOM / topmost-z fallbacks
   *  still have to exist behind it. */
  focusedId?: string;
}

/** Edge a dragged window is hovering over, or null when free-floating. */
export type SnapZone = 'left' | 'right' | 'top' | null;

/**
 * W5 (2026-09-19): Win11-style snap-layout zones for the SPLIT flyout and
 * the keyboard WM: the two halves + 'top' (maximize) mirror SnapZone, and
 * tl/tr/bl/br are the four quarters (half-width × half-height, 8 px gutter
 * per shared edge).
 */
export type SnapLayoutPanelZone = 'left' | 'right' | 'top' | 'tl' | 'tr' | 'bl' | 'br';

/** W5: tiling arrangement modes for `tileLayout`. */
export type TileMode = 'grid' | 'columns' | 'rows';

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
/** W54-M8: the bare position-less storage key — the global legacy path every
 *  position-scoped key derives from ('orbitdeck.wm'). */
export const WM_STORAGE_GLOBAL_KEY = WM_STORAGE_PREFIX.slice(0, -1);

/**
 * W54-M8: the localStorage key persisted window layouts live under.
 * `positionKey` is a console POSITION identity key — the canonical position
 * id consolePositions exposes via POSITION_IDENTITY_KEYS / positionIdentityKey
 * (this module consumes it as the typed ConsolePositionId; the state layer
 * never imports component modules). Omitted → the bare GLOBAL key: the
 * legacy path, same v2 envelope and validation either way.
 */
export function wmStorageKey(positionKey?: string): string {
  return positionKey ? WM_STORAGE_PREFIX + positionKey : WM_STORAGE_GLOBAL_KEY;
}

// ── W6: virtual desks ──────────────────────────────────────────────────────

/** W6: the named virtual desktops every console position owns. */
export const DESKS = ['MAIN', 'REDUNDANT', 'BACKUP'] as const;

/** W6: desk identifier ('MAIN' | 'REDUNDANT' | 'BACKUP'). */
export type DeskName = (typeof DESKS)[number];

// ── helpers ─────────────────────────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

const cloneRect = (r: WinRect): WinRect => ({ x: r.x, y: r.y, w: r.w, h: r.h });

const findWin = (l: WindowLayout, id: string): WindowState | undefined =>
  l.windows.find((w) => w.id === id);

/** W6: runtime desk-name guard (storage payloads are untrusted). */
const isDesk = (v: unknown): v is DeskName =>
  (DESKS as readonly unknown[]).includes(v);

/**
 * D-40: `focusedId` is a LIVE-WINDOW invariant — a layout must never carry a
 * focus pointing at a window it no longer holds (closed, moved to another
 * desk, or hand-edited into the payload). Returns the SAME reference while the
 * field is absent or still resolves, so the pure ops' no-op contract holds.
 */
function withoutStaleFocus(l: WindowLayout): WindowLayout {
  const id = l.focusedId;
  if (id === undefined || findWin(l, id)) return l;
  const { focusedId: _drop, ...rest } = l;
  return rest;
}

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
 *
 * A04 (M3/M4/m5 root-cause fix): `dedup: true` enforces one window per panel
 * id — when a window for the same panel already exists it is restored (if
 * minimized) and raised to the front INSTEAD of opening a duplicate (which
 * used to double-speak tones/transcripts and stopAll() each other).
 *
 * D-40: opening a window activates it, so the new (or dedup-raised) id also
 * becomes the stored `focusedId`.
 */
export function openWindow(
  l: WindowLayout,
  opts: { panel: string; title: string; rect: WinRect; dedup?: boolean },
): WindowLayout {
  if (opts.dedup) {
    const existing = l.windows.find((w) => w.panel === opts.panel);
    if (existing) {
      const restored = existing.minimized ? toggleMinimize(l, existing.id) : l;
      return focusWindow(restored, existing.id);
    }
  }
  const win: WindowState = {
    id: nextWindowId(l),
    panel: opts.panel,
    title: opts.title,
    rect: cloneRect(opts.rect),
    z: l.nextZ,
    minimized: false,
    maximized: false,
  };
  return { windows: [...l.windows, win], nextZ: l.nextZ + 1, focusedId: win.id };
}

/**
 * Close a window. Unknown id → SAME layout reference (no-op). D-40: closing the
 * focused window clears `focusedId`; closing any other leaves it untouched.
 */
export function closeWindow(l: WindowLayout, id: string): WindowLayout {
  if (!findWin(l, id)) return l;
  return withoutStaleFocus({ ...l, windows: l.windows.filter((w) => w.id !== id) });
}

/**
 * Raise a window to the top of the z-order (focus) AND record it as the
 * layout's `focusedId` (D-40). Others keep their z.
 */
export function focusWindow(l: WindowLayout, id: string): WindowLayout {
  const target = findWin(l, id);
  if (!target) return l;
  // m1 (A01 audit): "already frontmost" must compare against the HIGHEST z
  // actually present in the layout, not nextZ-1 — a deserialised/tiled
  // layout can carry a stale nextZ where the two disagree.
  let maxOtherZ = Number.NEGATIVE_INFINITY;
  for (const w of l.windows) if (w !== target && w.z > maxOtherZ) maxOtherZ = w.z;
  const frontmost = target.z > maxOtherZ;
  // D-40: focus is now a stored field, so "nothing to do" needs BOTH halves to
  // already hold — on top AND recorded. An UNRECORDED layout (legacy payload)
  // counts its front window as focused, which is what the wm-ui topmost
  // fallback answers with anyway, so the m1 reference-no-op still holds.
  if (frontmost && (l.focusedId === id || l.focusedId === undefined)) return l;
  if (frontmost) return { ...l, focusedId: id }; // already on top: only the record moves
  const z = Math.max(l.nextZ, maxOtherZ + 1); // defensive: always land on top
  return {
    windows: l.windows.map((w) => (w.id === id ? { ...w, z } : w)),
    nextZ: z + 1,
    focusedId: id,
  };
}

/**
 * Record which window holds keyboard focus WITHOUT restacking (D-40).
 * `focusWindow` is a POINTER action — raise and record; a keyboard operator
 * moving with Tab must update the record without disturbing the z-order they
 * arranged. Unknown ids are a deliberate no-op: `focusedId` may only ever name a
 * live window, so a stale or hostile id can never enter the layout here.
 */
export function noteFocusedWindow(l: WindowLayout, id: string): WindowLayout {
  if (!findWin(l, id) || l.focusedId === id) return l;
  return { ...l, focusedId: id };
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
  return mapWindow(l, id, (w) => {
    // M4 (WAVE-1 sibling): `Math.max(MIN_WIN_W, NaN)` is NaN, and `deserialize`
    // validates its rect via `isRect` while this path did not — so one bad
    // (non-finite) payload permanently poisoned the window's geometry. Guard per
    // component and fall back to the CURRENT rect when an incoming axis is
    // non-finite, matching the load-path discipline.
    const x = Number.isFinite(rect.x) ? rect.x : w.rect.x;
    const y = Number.isFinite(rect.y) ? rect.y : w.rect.y;
    const rw = Number.isFinite(rect.w) && rect.w > 0 ? rect.w : w.rect.w;
    const rh = Number.isFinite(rect.h) && rect.h > 0 ? rect.h : w.rect.h;
    return {
      ...w,
      rect: {
        x,
        y,
        w: Math.max(MIN_WIN_W, rw),
        h: Math.max(MIN_WIN_H, rh),
      },
    };
  });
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
    // MAJOR-1 (A01 audit): a SNAPPED window already holds its true floating
    // rect in restoreRect — re-capturing the snapped rect here would clobber
    // it, so un-maximize returned the half-screen instead of the original
    // float. Keep the FIRST captured (floating) rect.
    return {
      ...w,
      restoreRect: w.restoreRect ? cloneRect(w.restoreRect) : cloneRect(w.rect),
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
// n1 (A01 audit): the former Exclude<SnapZone, null> overload was redundant —
// the single SnapZone signature below already accepts every legal call.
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

// ── W5: snap layouts (Win11-style flyout) ──────────────────────────────────

/**
 * Geometry `snapToLayout(zone, viewport)` will commit — the pure rect math
 * behind the SPLIT flyout thumbnails:
 *  - 'left' / 'right': half viewport minus the 8 px gutter, full height
 *    (identical to applySnap's halves).
 *  - 'top': full viewport (maximize semantics).
 *  - 'tl' / 'tr' / 'bl' / 'br': quarters = half-width × half-height, each
 *    edge losing the same 8 px gutter, flush to its corner.
 * Widths/heights clamp to MIN_WIN_W / MIN_WIN_H on tiny viewports.
 */
export function snapLayoutRect(zone: SnapLayoutPanelZone, viewport: Viewport): WinRect {
  const halfW = Math.max(MIN_WIN_W, Math.floor(viewport.w / 2) - SNAP_GUTTER_PX);
  const halfH = Math.max(MIN_WIN_H, Math.floor(viewport.h / 2) - SNAP_GUTTER_PX);
  switch (zone) {
    case 'left':
      return { x: 0, y: 0, w: halfW, h: viewport.h };
    case 'right':
      return { x: viewport.w - halfW, y: 0, w: halfW, h: viewport.h };
    case 'top':
      return { x: 0, y: 0, w: viewport.w, h: viewport.h };
    case 'tl':
      return { x: 0, y: 0, w: halfW, h: halfH };
    case 'tr':
      return { x: viewport.w - halfW, y: 0, w: halfW, h: halfH };
    case 'bl':
      return { x: 0, y: viewport.h - halfH, w: halfW, h: halfH };
    case 'br':
      return { x: viewport.w - halfW, y: viewport.h - halfH, w: halfW, h: halfH };
  }
}

/**
 * Snap a window to a layout zone. Same restoreRect contract as applySnap:
 * the floating rect is captured ONCE (a re-snap keeps the ORIGINAL
 * restoreRect, so applySnap(null) still returns to true floating geometry),
 * and maximized=true only for 'top'. Unknown id → SAME reference (no-op).
 */
export function snapToLayout(
  l: WindowLayout,
  id: string,
  zone: SnapLayoutPanelZone,
  viewport: Viewport,
): WindowLayout {
  if (!findWin(l, id)) return l;
  const rect = snapLayoutRect(zone, viewport);
  return mapWindow(l, id, (w) => ({
    ...w,
    restoreRect: w.restoreRect ? cloneRect(w.restoreRect) : cloneRect(w.rect),
    rect,
    maximized: zone === 'top',
  }));
}

// ── W5: tiling (grid / columns / rows over all visible windows) ────────────

/**
 * Evenly divide `total` into `count` strips with SNAP_GUTTER_PX gutters:
 * strip 0 starts flush at 0, every later strip loses the gutter on its left
 * edge, adjacent strips keep a 2×gutter gap, and the LAST strip runs flush
 * to `total` (absorbing any floor() remainder). Tiling is a FORCED layout:
 * viewport containment always wins, so sizes are NOT clamped to MIN_WIN_*
 * (those minimums govern interactive resize, not tiling — a 5-column tile of
 * a narrow viewport legitimately yields sub-minimum strips).
 * Mirrors the existing left/right snap geometry for count = 2.
 */
// n2 (A01 audit): the old `min` parameter was dead — tiling is a FORCED
// layout that never clamps to the interactive resize minimums (see above).
function strips(total: number, count: number): Array<{ pos: number; size: number }> {
  const unit = Math.floor(total / count);
  const out: Array<{ pos: number; size: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const pos = i * unit + (i > 0 ? SNAP_GUTTER_PX : 0);
    const end = i === count - 1 ? total : (i + 1) * unit - SNAP_GUTTER_PX;
    out.push({ pos, size: Math.max(0, end - pos) });
  }
  return out;
}

/**
 * Arrange ALL NON-minimized windows into `mode` against the viewport:
 *  - 'grid':    2 columns × ceil(n/2) rows, windows filled row-major;
 *  - 'columns': n equal vertical strips (full height);
 *  - 'rows':    n equal horizontal strips (full width).
 * Gutters are the 8 px SNAP_GUTTER_PX (same language as the snap halves).
 * maximized is cleared on every arranged window; restoreRect is PRESERVED
 * untouched (a window snapped before tiling keeps its original floating
 * rect so applySnap(null) can still un-snap it; a never-snapped tiled window
 * simply has nothing to restore). Minimized windows keep their identity and
 * are NOT counted. n < 2 → SAME layout reference (no-op). nextZ untouched.
 */
export function tileLayout(
  l: WindowLayout,
  viewport: Viewport,
  mode: TileMode,
): WindowLayout {
  const visible = l.windows.filter((w) => !w.minimized);
  if (visible.length < 2) return l;
  const n = visible.length;
  const rects: WinRect[] = [];
  if (mode === 'columns') {
    for (const s of strips(viewport.w, n)) {
      rects.push({ x: s.pos, y: 0, w: s.size, h: viewport.h });
    }
  } else if (mode === 'rows') {
    for (const s of strips(viewport.h, n)) {
      rects.push({ x: 0, y: s.pos, w: viewport.w, h: s.size });
    }
  } else {
    const cols = strips(viewport.w, 2);
    const rows = strips(viewport.h, Math.ceil(n / 2));
    for (let i = 0; i < n; i += 1) {
      const c = cols[i % 2];
      const r = rows[Math.floor(i / 2)];
      rects.push({ x: c.pos, y: r.pos, w: c.size, h: r.size });
    }
  }
  let k = 0;
  return {
    ...l,
    windows: l.windows.map((w) => {
      if (w.minimized) return w; // untouched identity
      const rect = rects[k];
      k += 1;
      return { ...w, rect, maximized: false };
    }),
  };
}

// ── MAJOR-2: viewport re-fit for maximized/snapped windows ────────────────

const rectsEqual = (a: WinRect, b: WinRect): boolean =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** Zones whose committed geometry is viewport-relative and therefore worth
 *  re-fitting on a viewport change ('top' needs no entry — its geometry IS
 *  the maximized flag, handled by the maximized branch below). */
const REFIT_ZONES: readonly SnapLayoutPanelZone[] = [
  'left',
  'right',
  'tl',
  'tr',
  'bl',
  'br',
];

/**
 * MAJOR-2 (A01 audit): when the console viewport changes, windows pinned to
 * viewport-relative geometry must follow it or a resize strands them
 * off-screen. Re-fit policy (documented choice):
 *  - maximized === true → the FULL new viewport (that is its definition);
 *  - a window whose rect EXACTLY equals one of the OLD viewport's snap-zone
 *    rects AND that carries a restoreRect (proof it went through a snap —
 *    a free-floating window that merely happens to sit on a half-rect is
 *    left alone) → the SAME zone's rect computed against the NEW viewport;
 *  - everything else (free-floating, tiled) keeps its rect: tiling is an
 *    explicit one-shot arrangement, not a live snap state, and floating
 *    windows must never jump when the console resizes.
 * Returns the SAME layout reference when nothing changes (no-op contract).
 */
export function refitViewport(
  l: WindowLayout,
  oldVp: Viewport,
  newVp: Viewport,
): WindowLayout {
  if (oldVp.w === newVp.w && oldVp.h === newVp.h) return l;
  let changed = false;
  const windows = l.windows.map((w) => {
    if (w.maximized) {
      changed = true;
      return { ...w, rect: { x: 0, y: 0, w: newVp.w, h: newVp.h } };
    }
    if (!w.restoreRect) return w; // never snapped → free-floating, leave alone
    for (const zone of REFIT_ZONES) {
      if (rectsEqual(w.rect, snapLayoutRect(zone, oldVp))) {
        changed = true;
        return { ...w, rect: snapLayoutRect(zone, newVp) };
      }
    }
    return w;
  });
  return changed ? { ...l, windows } : l;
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

// ── W7 (C04): cross-desk move ──────────────────────────────────────────────

/** Result of {@link moveToDesk}: the NEW active-desk layout plus the NEW
 *  target-desk layout (the caller — the store — writes the target back into
 *  its byDesk stash). */
export interface MoveToDeskResult {
  active: WindowLayout;
  target: WindowLayout;
}

/**
 * W7: pure cross-desk move. Takes the ACTIVE desk layout and the target
 * desk's stashed layout (`undefined` = desk never visited → seeded empty)
 * and returns the two updated layouts, or null when `id` is unknown to the
 * active layout (no-op contract; inputs are never mutated).
 *
 * The moved window:
 *  - keeps its rect / minimized / maximized / restoreRect — both desks share
 *    the same console viewport, and geometry stays per-desk isolated;
 *  - is assigned z = the TARGET desk's nextZ (the target counter bumps; the
 *    source desk's nextZ is untouched);
 *  - dedup-FOCUS semantics apply on arrival: if the target desk already has
 *    a window for the SAME panel, the older duplicate is dropped so exactly
 *    the moved window survives (one window per panel per desk);
 *  - if the target desk already holds a window with the same id (ids are
 *    unique per desk, not across desks), the moved window is re-issued a
 *    fresh nextWindowId(target) — duplicate ids would break lookups and are
 *    rejected outright by deserialize().
 *
 * D-40: a desk keeps its OWN focus — the source layout drops a `focusedId`
 * that named the window that just left, and the target keeps its own (the
 * user is not working there), so an id never outlives the window it points at.
 */
export function moveToDesk(
  active: WindowLayout,
  target: WindowLayout | undefined,
  id: string,
): MoveToDeskResult | null {
  const moved = findWin(active, id);
  if (!moved) return null;
  const nextActive: WindowLayout = withoutStaleFocus({
    ...active,
    windows: active.windows.filter((w) => w.id !== id),
  });
  let tgt = target ?? emptyLayout();
  const dup = tgt.windows.find((w) => w.panel === moved.panel);
  if (dup) tgt = { ...tgt, windows: tgt.windows.filter((w) => w.id !== dup.id) };
  let carried: WindowState = { ...moved, z: tgt.nextZ };
  if (tgt.windows.some((w) => w.id === carried.id)) {
    carried = { ...carried, id: nextWindowId(tgt) };
  }
  const nextTarget: WindowLayout = withoutStaleFocus({
    ...tgt,
    windows: [...tgt.windows, carried],
    nextZ: tgt.nextZ + 1,
  });
  return { active: nextActive, target: nextTarget };
}

// ── serialisation (strict validation; garbage → null, never throws) ────────

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * WAVE-1 audit: `isRect` accepted any positive finite size, so a corrupt or
 * hostile localStorage payload (`{"x":-99999,"w":99999}`) passed validation and
 * was rendered verbatim by WindowFrame. `MIN_WIN_W` clamping only happened in
 * `resizeWindow`, never on load. These bounds are generous for any real desktop
 * and make a degenerate rect a rejected payload rather than a broken layout.
 */
const MAX_WIN_W = 8192;
const MAX_WIN_H = 8192;
const MAX_WIN_ORIGIN = 20000;

function isRect(v: unknown): v is WinRect {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    isNum(r.x) && isNum(r.y) && isNum(r.w) && isNum(r.h) &&
    r.w > 0 && r.h > 0 &&
    r.w <= MAX_WIN_W && r.h <= MAX_WIN_H &&
    Math.abs(r.x) <= MAX_WIN_ORIGIN && Math.abs(r.y) <= MAX_WIN_ORIGIN
  );
}

/** WAVE-1: enforce the minimum window size on every deserialized rect. */
function clampRectOnLoad(r: WinRect): WinRect {
  return {
    x: r.x,
    y: r.y,
    w: Math.max(MIN_WIN_W, r.w),
    h: Math.max(MIN_WIN_H, r.h),
  };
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
    // D-40: an OLD payload simply has no focusedId — that must keep loading.
    // A present one has to be a string (same rule as the optional restoreRect
    // below); whether it names a live window is checked once the ids are known.
    if (l.focusedId !== undefined && typeof l.focusedId !== 'string') return null;
    const ids = new Set<string>();
    for (const w of l.windows) {
      if (!isWindow(w)) return null;
      if (ids.has(w.id)) return null; // duplicate ids would break lookups
      ids.add(w.id);
    }
    const windows = (l.windows as WindowState[]).map((w) => ({
      ...w,
      // WAVE-1: clamp to the minimum size on LOAD, not only in resizeWindow.
      // A persisted rect of `{w: 1e-9}` passed `isRect` (positive + finite) and
      // was handed to WindowFrame verbatim, producing an invisible window the
      // operator could not click or recover. Clamping here means a hostile or
      // corrupt payload degrades to a usable minimum instead.
      rect: clampRectOnLoad(w.rect),
      restoreRect: w.restoreRect ? clampRectOnLoad(w.restoreRect) : undefined,
    }));
    // m3 (A01 audit): enforce the nextZ > max(z) invariant on untrusted
    // payloads — a stale/hand-edited nextZ would otherwise let new windows
    // open UNDER existing ones and break the focus no-op comparison.
    let maxZ = 0;
    for (const w of windows) maxZ = Math.max(maxZ, w.z);
    // D-40: a stored focus is never trusted to name a live window — a window
    // closed in another session (or an invented id) loads as "no focus", and
    // the keyboard WM falls back to the DOM / topmost path.
    const focusedId =
      typeof l.focusedId === 'string' && ids.has(l.focusedId) ? l.focusedId : undefined;
    return { windows, nextZ: Math.max(l.nextZ, maxZ + 1), focusedId };
  } catch {
    return null;
  }
}

/**
 * W6: validated v2 persistence envelope. `byDesk` maps every desk that had
 * windows to its (per-layout `serialize()`d) JSON string; the active desk is
 * guaranteed present after `deserializeV2` validation.
 */
export interface WmV2Payload {
  desk: DeskName;
  byDesk: Partial<Record<DeskName, WindowLayout>>;
}

/**
 * W6: JSON string → validated v2 desktop payload, or null for ANY malformed
 * input (bad JSON, wrong/missing version, unknown desk name, a byDesk value
 * that is not a valid serialized layout, missing active desk). Never throws.
 */
export function deserializeV2(raw: string): WmV2Payload | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const p = parsed as Record<string, unknown>;
    if (p.v !== 2) return null;
    if (!isDesk(p.desk)) return null;
    const bd = p.byDesk;
    if (typeof bd !== 'object' || bd === null || Array.isArray(bd)) return null;
    const rec = bd as Record<string, unknown>;
    const byDesk: Partial<Record<DeskName, WindowLayout>> = {};
    for (const key of Object.keys(rec)) {
      if (!isDesk(key)) return null; // unknown desk key → garbage
      const val = rec[key];
      if (typeof val !== 'string') return null; // each desk is a serialize()d string
      const layout = deserialize(val);
      if (layout === null) return null; // one bad desk rejects the whole payload
      byDesk[key] = layout;
    }
    if (byDesk[p.desk] === undefined) return null; // active desk must exist
    return { desk: p.desk, byDesk };
  } catch {
    return null;
  }
}

// ── store (module singleton; twinStore's listener/version pattern) ─────────

export interface WindowSnapshot extends WindowLayout {
  /** Monotonic counter bumped on every published transition. */
  version: number;
  /** W6: the desk whose layout is currently active (and mirrored below). */
  desk: DeskName;
  /** W6: stashed layout per desk; the ACTIVE desk mirrors the live layout. */
  byDesk: Record<DeskName, WindowLayout | undefined>;
}

type Listener = (snap: WindowSnapshot) => void;

/**
 * D-29: subscriptions are wrapped in unique token objects instead of being
 * stored raw in a Set (the missionClock.ts pattern). Two components that
 * subscribe the SAME function identity (a module-level callback) used to
 * collapse into one Set entry, so the first unsubscribe silently killed the
 * other subscriber's live feed. Each subscribe() owns its own token → every
 * unsubscription is independent and idempotent.
 */
interface Subscription {
  readonly fn: Listener;
}

/** n3 (A01 audit): exported so the shell's pre-measure fallback and the
 *  store's cold default are ONE source of truth (was a duplicated 1280×720). */
export const DEFAULT_VIEWPORT: Viewport = { w: 1280, h: 800 };

const emptyDeskMap = (): Record<DeskName, WindowLayout | undefined> => ({
  MAIN: undefined,
  REDUNDANT: undefined,
  BACKUP: undefined,
});

class WindowManagerStore {
  private state: WindowLayout = emptyLayout();
  /** W6: active desk + one stashed layout per (other) desk. */
  private desk: DeskName = 'MAIN';
  private byDesk: Record<DeskName, WindowLayout | undefined> = emptyDeskMap();
  private snap: WindowSnapshot = {
    version: 1,
    desk: this.desk,
    byDesk: { ...this.byDesk },
    ...this.state,
  };
  private listeners = new Set<Subscription>();
  private viewport: Viewport = { ...DEFAULT_VIEWPORT };

  // ── subscription core ─────────────────────────────────────────────────────
  /**
   * D-29: every call owns a fresh token, so the same listener function may be
   * subscribed by several components and each returned unsubscribe removes
   * exactly its own entry (idempotent). The `() => void` handle shape is
   * unchanged for `useSyncExternalStore`.
   */
  subscribe = (listener: Listener): (() => void) => {
    const sub: Subscription = { fn: listener };
    this.listeners.add(sub);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.listeners.delete(sub);
    };
  };

  getSnapshot = (): WindowSnapshot => this.snap;

  // ── viewport ──────────────────────────────────────────────────────────────
  /**
   * Update the console viewport used by move/maximize/snap/cascade.
   * MAJOR-2 (A01 audit): a viewport change re-applies viewport-relative
   * geometry — maximized windows refill, snap-zone windows re-fit — via the
   * pure refitViewport op (no-op reference → no notification).
   */
  setViewport = (v: Viewport): void => {
    if (!isNum(v.w) || !isNum(v.h) || v.w <= 0 || v.h <= 0) return;
    const prev = this.viewport;
    if (prev.w === v.w && prev.h === v.h) return;
    this.viewport = { w: v.w, h: v.h };
    this.apply(refitViewport(this.state, prev, this.viewport));
  };

  getViewport = (): Viewport => ({ ...this.viewport });

  // ── actions (delegate to the pure core; notify only on real changes) ─────
  /**
   * Open a window; rect defaults to the next cascade slot.
   * A04 (M3/M4/m5): `dedup: true` re-focuses/restores an existing window for
   * the same panel instead of opening a duplicate; the return value flags it
   * (`alreadyOpen`) so callers can toast "already open" + surface the id.
   */
  openWindow = (opts: {
    panel: string;
    title: string;
    rect?: WinRect;
    dedup?: boolean;
  }): { windowId: string; alreadyOpen: boolean } => {
    const existing =
      opts.dedup === true
        ? this.state.windows.find((w) => w.panel === opts.panel)
        : undefined;
    const rect = opts.rect ?? cascadeRect(this.state.windows, this.viewport);
    this.apply(
      openWindow(this.state, {
        panel: opts.panel,
        title: opts.title,
        rect,
        dedup: opts.dedup,
      }),
    );
    if (existing) return { windowId: existing.id, alreadyOpen: true };
    const opened = this.state.windows[this.state.windows.length - 1]!;
    return { windowId: opened.id, alreadyOpen: false };
  };

  /** D-40: closing the FOCUSED window also clears the stored focus. */
  closeWindow = (id: string): void => this.apply(closeWindow(this.state, id));

  /** Raise `id` to the top AND record it as this desk's `focusedId` (D-40). */
  focusWindow = (id: string): void => this.apply(focusWindow(this.state, id));

  /** Record keyboard focus on `id` without restacking (D-40). */
  noteFocusedWindow = (id: string): void =>
    this.apply(noteFocusedWindow(this.state, id));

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

  /** W5: snap a window to a flyout/keyboard layout zone (current viewport). */
  snapToLayout = (id: string, zone: SnapLayoutPanelZone): void =>
    this.apply(snapToLayout(this.state, id, zone, this.viewport));

  /** W5: tile all non-minimized windows against the CURRENT viewport. */
  tileLayout = (mode: TileMode): void =>
    this.apply(tileLayout(this.state, this.viewport, mode));

  /** Snap-zone hint for a dragged rect against the CURRENT viewport. */
  snapZoneFor = (rect: WinRect): SnapZone => snapZoneFor(rect, this.viewport);

  /** Next cascade geometry against the CURRENT viewport. */
  cascadeRect = (): WinRect => cascadeRect(this.state.windows, this.viewport);

  bringToFrontOrder = (): string[] => bringToFrontOrder(this.state);

  // ── W6: virtual desks ─────────────────────────────────────────────────────
  /** Current active desk name. */
  getDesk = (): DeskName => this.desk;

  /**
   * W6: switch the active desk: the current layout is stashed into byDesk,
   * the target desk's layout is restored (an unseen desk seeds an EMPTY
   * layout, which then stays stashed). Unknown/same desk → no-op (no
   * notification). Every window op above keeps acting on the ACTIVE desk.
   * D-40: focus travels with the layout, so each desk keeps its OWN
   * `focusedId` — switching back restores the window the operator left there.
   */
  switchDesk = (desk: DeskName): void => {
    if (!isDesk(desk) || desk === this.desk) return;
    this.byDesk[this.desk] = this.state;
    let target = this.byDesk[desk];
    if (target === undefined) {
      target = emptyLayout();
      this.byDesk[desk] = target;
    }
    this.desk = desk;
    this.apply(target);
  };

  /**
   * W7 (C04): move window `id` to `targetDesk` via the pure moveToDesk op
   * (see its docs for the arrival rules: dedup-FOCUS collapse of an older
   * same-panel window, z = target nextZ, rect kept). Returns true when a
   * transition happened.
   *
   * Source resolution: the window is looked for on the ACTIVE desk first
   * (the taskbar-chip path); when it is not there it is pulled from another
   * desk's stash — this is what makes "undo = moveWindowToDesk back" work
   * without switching desks first. No-op (false, NO notification) for an
   * unknown window id, an unknown desk name, or when the window already
   * lives on the target desk. Persistence is automatic: the v2 envelope
   * already serialises every desk stash.
   */
  moveWindowToDesk = (id: string, targetDesk: DeskName): boolean => {
    if (!isDesk(targetDesk)) return false;
    // Locate the source desk: active desk wins over any stash (window ids
    // are unique per desk, so the same id could exist on several desks).
    let source: DeskName | null = findWin(this.state, id) ? this.desk : null;
    if (source === null) {
      for (const d of DESKS) {
        const stash = this.byDesk[d];
        if (d !== this.desk && stash !== undefined && findWin(stash, id)) {
          source = d;
          break;
        }
      }
    }
    if (source === null || source === targetDesk) return false;
    const srcLayout = source === this.desk ? this.state : this.byDesk[source]!;
    const tgtLayout = targetDesk === this.desk ? this.state : this.byDesk[targetDesk];
    const res = moveToDesk(srcLayout, tgtLayout, id);
    if (res === null) return false;
    if (source === this.desk) {
      // active → stash: publish the trimmed active layout (apply() mirrors
      // it into the snapshot together with the freshly-stashed target).
      this.byDesk[targetDesk] = res.target;
      this.apply(res.active);
    } else if (targetDesk === this.desk) {
      // stash → active (undo path): stash the trimmed source, arrive on top.
      this.byDesk[source] = res.active;
      this.apply(res.target);
    } else {
      // stash → stash (not reachable from the taskbar UI, but a legal call):
      // both stashes update and a fresh snapshot publishes the change; the
      // active layout is spread-copied so apply() sees a real transition.
      this.byDesk[source] = res.active;
      this.byDesk[targetDesk] = res.target;
      this.apply({ ...this.state });
    }
    return true;
  };

  // ── persistence (per console position; jsdom-safe) ────────────────────────
  /**
   * W6: save the WHOLE desktop as a v2 envelope `{v:2, desk, byDesk}` where
   * each byDesk value is that desk's layout via `serialize()` (legacy v1
   * wrote a bare serialized layout; readers accept both).
   * W54-M8: `positionId` is the console POSITION identity key the layout
   * belongs to (see {@link wmStorageKey}); OMITTED → the bare global key —
   * the legacy path, behaviour-neutral.
   */
  saveToStorage = (positionId?: string): void => {
    try {
      const byDesk: Record<string, string> = {};
      for (const d of DESKS) {
        const l = d === this.desk ? this.state : this.byDesk[d];
        if (l) byDesk[d] = serialize(l);
      }
      localStorage.setItem(
        wmStorageKey(positionId),
        JSON.stringify({ v: 2, desk: this.desk, byDesk }),
      );
    } catch {
      // Storage disabled/quota — persistence is best-effort, never fatal.
    }
  };

  /**
   * W6: load a saved desktop; returns true when a VALID payload was applied.
   * Accepts the v2 envelope AND legacy v1 (bare serialized layout → MAIN
   * desk; the next save upgrades the key to v2). Garbage → false, state
   * untouched. W54-M8: `positionId` omitted → the bare global key.
   */
  loadFromStorage = (positionId?: string): boolean => {
    try {
      const raw = localStorage.getItem(wmStorageKey(positionId));
      if (raw === null) return false;
      let probe: unknown;
      try {
        probe = JSON.parse(raw);
      } catch {
        return false;
      }
      const isV2 =
        typeof probe === 'object' &&
        probe !== null &&
        (probe as Record<string, unknown>).v === 2;
      if (isV2) {
        const payload = deserializeV2(raw);
        if (payload === null) return false;
        this.desk = payload.desk;
        this.byDesk = emptyDeskMap();
        for (const [k, v] of Object.entries(payload.byDesk)) {
          if (isDesk(k) && v !== undefined) this.byDesk[k] = v;
        }
        this.apply(payload.byDesk[payload.desk]!);
        return true;
      }
      // Legacy v1: bare serialized layout → treat as the MAIN desk.
      const layout = deserialize(raw);
      if (layout === null) return false;
      this.desk = 'MAIN';
      this.byDesk = emptyDeskMap();
      this.byDesk.MAIN = layout;
      this.apply(layout);
      return true;
    } catch {
      return false;
    }
  };

  clearStorage = (positionId?: string): void => {
    try {
      localStorage.removeItem(wmStorageKey(positionId));
    } catch {
      // best-effort
    }
  };

  // ── W54-M8: position-scoped persistence (layout follows the seat) ────────
  /**
   * Save the active desk-set under ONE console position's identity key (the
   * canonical position id, same string consolePositions'
   * POSITION_IDENTITY_KEYS maps). During an operator-seat handover the layout
   * therefore stays with the SEAT: whoever ends up seated at the position
   * loads exactly this layout via {@link loadPositionLayout}. Identical
   * envelope to {@link saveToStorage} — only the key is position-typed.
   */
  savePositionLayout = (positionId: ConsolePositionId): void => {
    this.saveToStorage(positionId);
  };

  /**
   * Load the desk-set persisted under ONE console position's identity key.
   * Returns true when a valid payload was applied (same v1/v2 acceptance and
   * garbage handling as {@link loadFromStorage}); false leaves state
   * untouched.
   */
  loadPositionLayout = (positionId: ConsolePositionId): boolean =>
    this.loadFromStorage(positionId);

  /** Clear the persisted layout of ONE console position (handover audit /
   *  seat-reset path). */
  clearPositionLayout = (positionId: ConsolePositionId): void => {
    this.clearStorage(positionId);
  };

  // ── test/reset surface ────────────────────────────────────────────────────
  /** W6 cold console: MAIN desk, empty layout, ALL desk stashes cleared,
   *  viewport back to the default. */
  reset = (): void => {
    this.viewport = { ...DEFAULT_VIEWPORT };
    this.desk = 'MAIN';
    this.byDesk = emptyDeskMap();
    this.apply(emptyLayout());
  };

  private apply(next: WindowLayout): void {
    if (next === this.state) return; // no-op reducer → no transition
    this.state = next;
    this.snap = {
      version: this.snap.version + 1,
      desk: this.desk,
      // the active desk's live layout is mirrored into the published map
      byDesk: { ...this.byDesk, [this.desk]: this.state },
      ...next,
    };
    // D-50 (Wave 1 audit): one throwing subscriber must not abort the fan-out
    // and silently freeze every window behind it. twinStore already isolates;
    // this store did not.
    for (const sub of [...this.listeners]) {
      try {
        sub.fn(this.snap);
      } catch (err) {
        console.error('[windowManager] subscriber failed', err);
      }
    }
  }
}

export const windowManager = new WindowManagerStore();
export type { WindowManagerStore };
