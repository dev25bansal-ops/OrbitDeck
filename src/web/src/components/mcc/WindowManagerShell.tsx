/**
 * W4B (2026-09-19): WindowManagerShell — the OS-like desktop for one console
 * position: a measured canvas of floating WindowFrames + a bottom taskbar.
 *
 * Responsibilities:
 *  - ResizeObserver → viewport px → windowManager.setViewport (snap zones and
 *    maximize are viewport-relative); client→canvas-local math via the
 *    canvas getBoundingClientRect is implicit: frames read win.rect (already
 *    canvas-local) and deltas only, so no absolute conversion is needed.
 *  - Store snapshot → windows (minimized ones render in the taskbar only).
 *  - Per-position DEFAULT window layouts (hardcoded below), restored from
 *    localStorage on mount, else seeded into the MAIN desk; RESET LAYOUT
 *    clears ALL desks for the position + re-seeds MAIN (W6).
 *  - Debounced (500 ms) saveToStorage on every layout change.
 *  - Taskbar: W6 desk switcher (MAIN / REDUNDANT / BACKUP chips left of
 *    START — click = switchDesk + immediate persist), START-style pop-out
 *    panel menu (OPEN: ALARM/…/STRIPS via cascadeRect + openWindow), one
 *    chip per window (z-ordered, click = focus / restore-if-minimized,
 *    × = close).
 *
 * W7 (mission C04, 2026-09-19): each taskbar chip grows a ▸ MOVE button
 * opening a keyboard-accessible popover (role=menu, Escape/outside-click
 * close, active desk disabled) that moves the window to another virtual
 * desk via windowManager.moveWindowToDesk + a showToast confirmation.
 *
 * All state mutations go through the W4A windowManager singleton contract.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  cascadeRect,
  windowManager,
  DEFAULT_VIEWPORT,
  DESKS,
  type DeskName,
  type SnapLayoutPanelZone,
  type TileMode,
  type Viewport,
  type WindowState,
} from '../../state/windowManager';
import { showToast } from '../../utils/toast';
import { PANEL_REGISTRY, setActiveConsolePosition } from './panelRegistry';
import { nextFlyoutFocus } from './flyoutFocus';
// D-48: the windowed view must OWN the twin ticker (the docked console's
// useSatelliteState was the only startTicker caller — see twinStoreHooks).
import { useTwinTicker } from '../../state/twinStoreHooks';
import { WindowFrame } from './WindowFrame';
import {
  cycleTileIndex,
  isEditableTarget,
  keymapFor,
  orderWindowsByZ,
  topmostWindowId,
  type WmKeyAction,
} from './windowUiMath';

export interface WindowManagerShellProps {
  /** Console position ('FLIGHT' | 'GNC' | …, case-insensitive): picks the
   *  default layout and the localStorage key. */
  positionId: string;
  className?: string;
}

// ── default layouts ──────────────────────────────────────────────────────────

interface DefaultWindowSpec {
  panel: string;
  x: number;
  y: number;
  /** Override the registry default size (both or neither). */
  w?: number;
  h?: number;
}

const DEFAULTS: Record<string, readonly DefaultWindowSpec[]> = {
  FLIGHT: [
    { panel: 'ground-wall', x: 16, y: 16, w: 640, h: 400 },
    { panel: 'master-alarm', x: 672, y: 16, w: 400, h: 320 },
    { panel: 'telemetry-strips', x: 672, y: 352, w: 400, h: 372 },
    { panel: 'poll', x: 16, y: 432, w: 470, h: 320 },
  ],
  GNC: [
    { panel: 'master-alarm', x: 16, y: 16, w: 420, h: 320 },
    { panel: 'sequencer', x: 452, y: 16, w: 360, h: 420 },
    { panel: 'telemetry-strips', x: 16, y: 352, w: 420, h: 400 },
  ],
  EPS: [
    { panel: 'telemetry-strips', x: 16, y: 16, w: 420, h: 470 },
    { panel: 'master-alarm', x: 452, y: 16, w: 420, h: 320 },
    { panel: 'voice-loop', x: 452, y: 352, w: 420, h: 300 },
  ],
  TTC: [
    { panel: 'ground-wall', x: 16, y: 16, w: 620, h: 400 },
    { panel: 'master-alarm', x: 652, y: 16, w: 420, h: 320 },
    { panel: 'poll', x: 652, y: 352, w: 420, h: 340 },
  ],
  COMMS: [
    { panel: 'voice-loop', x: 16, y: 16, w: 440, h: 320 },
    { panel: 'master-alarm', x: 472, y: 16, w: 420, h: 320 },
    { panel: 'sequencer', x: 16, y: 352, w: 360, h: 400 },
    { panel: 'poll', x: 392, y: 352, w: 470, h: 340 },
  ],
  SCIENCE: [
    { panel: 'ground-wall', x: 16, y: 16, w: 640, h: 400 },
    { panel: 'telemetry-strips', x: 672, y: 16, w: 420, h: 470 },
    { panel: 'master-alarm', x: 16, y: 432, w: 420, h: 300 },
  ],
};

/** Taskbar panel-menu entries: label → registry panel id. */
const OPEN_BUTTONS: ReadonlyArray<{ label: string; panel: string }> = [
  { label: 'ALARM', panel: 'master-alarm' },
  { label: 'SEQUENCER', panel: 'sequencer' },
  { label: 'POLL', panel: 'poll' },
  { label: 'VOICE', panel: 'voice-loop' },
  { label: 'GROUND', panel: 'ground-wall' },
  { label: 'TCC', panel: 'command-console' },
  { label: 'STRIPS', panel: 'telemetry-strips' },
  // W5E: the two new Wave-5 panels join the START menu.
  { label: 'TIMELINE', panel: 'mission-timeline' },
  { label: 'TREND REC', panel: 'trend-recorder' },
  // W6E: teletype hardcopy (registry entry shipped by typer in W6D).
  { label: 'TTY LOG', panel: 'teletype' },
];

const SAVE_DEBOUNCE_MS = 500;
// n3 (A01 audit): the pre-measure fallback is the store's own
// DEFAULT_VIEWPORT — one source of truth (was a divergent 1280×720 copy).

/** m7 (A01 audit): keyboard-focus ring on the taskbar chrome buttons. */
const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-mcc-info';

// ── W5: tiling + keyboard WM tables ────────────────────────────────────────

/** START-menu TILING entries: label → tileLayout mode. */
const TILE_BUTTONS: ReadonlyArray<{ label: string; mode: TileMode; testid: string }> = [
  { label: 'TILE GRID', mode: 'grid', testid: 'wm-tile-grid' },
  { label: 'TILE COLUMNS', mode: 'columns', testid: 'wm-tile-columns' },
  { label: 'TILE ROWS', mode: 'rows', testid: 'wm-tile-rows' },
];

/** CYCLE button rotation order. */
const TILE_CYCLE: readonly TileMode[] = ['grid', 'columns', 'rows'];

/** snap-* key actions → snapToLayout zone (undefined for non-snap actions). */
const SNAP_ACTION_ZONE: Partial<Record<WmKeyAction, SnapLayoutPanelZone>> = {
  'snap-left': 'left',
  'snap-right': 'right',
  'snap-max': 'top',
  'snap-tl': 'tl',
  'snap-tr': 'tr',
  'snap-bl': 'bl',
  'snap-br': 'br',
};

/** Keyboard shortcut cheat-sheet shown by the taskbar "?" flyout. */
const HELP_ROWS: ReadonlyArray<{ keys: string; what: string }> = [
  { keys: 'CTRL+ALT+← / →', what: 'SNAP LEFT / RIGHT HALF' },
  { keys: 'CTRL+ALT+↑', what: 'MAXIMIZE (TOP ZONE)' },
  { keys: 'CTRL+ALT+1 / 2 / 3 / 4', what: 'SNAP QUARTER TL / TR / BL / BR' },
  { keys: 'CTRL+ALT+G / C / R', what: 'TILE GRID / COLUMNS / ROWS' },
  { keys: 'CTRL+ALT+W', what: 'CLOSE FOCUSED WINDOW' },
  { keys: 'CTRL+ALT+M', what: 'MINIMIZE FOCUSED WINDOW' },
];

/**
 * W59: the D-40 keyboard-focus rule (`liveWindowId`, `windowIdFromNode`,
 * `keyboardTargetId`) moved to the sibling `keyboardFocusTarget.ts`. All three
 * are pure functions of (windows, node, id) — with them exported from this
 * `.tsx`, `react/only-export-components` fired and Fast Refresh stopped
 * hot-patching the console shell entirely. Re-exported (and imported) here
 * because `WindowManagerShell.test.ts` imports the two exported symbols from
 * './WindowManagerShell', and the shell itself still calls `liveWindowId`.
 */
import { keyboardTargetId, liveWindowId, windowIdFromNode } from './keyboardFocusTarget';

// ── shell ────────────────────────────────────────────────────────────────────

export const WindowManagerShell: React.FC<WindowManagerShellProps> = ({
  positionId,
  className = '',
}) => {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  // m10 (A01 audit): seed the local viewport from the store (it already
  // carries the last measured console size or DEFAULT_VIEWPORT) instead of
  // 0×0, so first-paint frames snap against sane geometry.
  const [viewport, setViewport] = useState<Viewport>(() =>
    windowManager.getViewport(),
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // W7 (C04): which chip's MOVE popover is open + where to anchor it. The
  // popover renders at FOOTER level (absolute bottom-full) because the chip
  // strip is horizontally scrollable (overflow-x-auto) and would clip an
  // in-chip flyout; `left` is chip-relative px, measured at open time and
  // RE-MEASURED on strip scroll (K3-68).
  const [moveMenu, setMoveMenu] = useState<{
    winId: string;
    title: string;
    left: number;
    // K3-68 used to carry `anchor: HTMLButtonElement | null` here "so the anchor
    // offset can be re-measured when the chip strip scrolls", but nothing ever
    // READ it — the re-measure reads `moveMenuAnchorRef.current` (:526), and the
    // only writer of `anchor` was the open call below. It retained a DOM node in
    // React state for nothing and read as an affordance that did not exist, so
    // it is gone; `moveMenuAnchorRef` is the single owner of the live anchor.
  } | null>(null);
  const [lastKeyAction, setLastKeyAction] = useState<WmKeyAction | null>(null);
  // n6 (A01 audit): press counter — press 0 lands on TILE_CYCLE[0] = grid.
  const tilePresses = useRef(0);
  // m7 (A01 audit): START-menu / HELP flyout containers for outside-click.
  const startRef = useRef<HTMLDivElement | null>(null);
  const helpRef = useRef<HTMLDivElement | null>(null);
  // W7 (C04): footer anchor rect for move-popover placement + the open
  // popover container for outside-click detection.
  const footerRef = useRef<HTMLElement | null>(null);
  const moveRef = useRef<HTMLDivElement | null>(null);
  // m5 (A01 audit): positionId as seen by the LATEST render, so the save
  // effect's cleanup can tell "snap changed" from "console switched".
  //
  // W59: written in `useLayoutEffect`, never during render (the BUG-01
  // discipline already used by CampaignRunner and CCSDSPacketInspectorModal):
  // a render that is thrown away — StrictMode double-render, a concurrent
  // render that gets preempted — used to leave its positionId here, so the
  // next commit's cleanup compared against a position no render ever
  // shipped and could either drop a pending flush or save under the wrong
  // key.
  //
  // `useLayoutEffect` rather than `useEffect` is load-bearing for m5, not
  // incidental. Within one commit React runs ALL layout effects (setup)
  // before ANY passive cleanup; the save effect below is a passive `useEffect`
  // whose cleanup is where `renderPosRef.current` is read. A passive setup
  // would land AFTER that cleanup, so the ref would still be holding the
  // PREVIOUS commit's positionId and the m5 flush would misfire on every
  // console switch. Verified against react-dom-client.development.js:
  // flushPendingEffects() = mutation -> layout -> spawned -> passive, and
  // within the passive phase commitPassiveUnmountOnFiber precedes
  // commitPassiveMountOnFiber.
  const renderPosRef = useRef(positionId);
  useLayoutEffect(() => {
    renderPosRef.current = positionId;
  });

  // D-48: this view reads `twinStore.history` through the slice hooks, so it
  // declares the ticker lifecycle it depends on (start on mount, stop on
  // unmount; the store's ref count keeps docked + windows at one interval).
  // D-54: this is NOT what un-froze the strips. The comment here used to say the
  // docked console's `useSatelliteState` was the only `startTicker()` caller, so
  // windows mode ingested nothing — but `App.tsx:67` has called that hook at the
  // top level, in every view mode, since the first commit, and removing this line
  // leaves the windowed strips' heads travelling (measured by
  // tests/e2e/strip-motion.spec.ts).
  useTwinTicker();

  const snap = useSyncExternalStore(
    windowManager.subscribe,
    windowManager.getSnapshot,
    windowManager.getSnapshot,
  );
  const windows = snap.windows;
  const desk = snap.desk; // W6: active virtual desk
  const activeId = liveWindowId(windows, snap.focusedId) ?? topmostWindowId(windows);

  // Latest snapshot for the once-bound global keydown listener (no stale
  // closure over windows when resolving the focused window id).
  const snapRef = useRef(snap);
  useEffect(() => {
    snapRef.current = snap;
  }, [snap]);

  // Canvas measurement → local state (frame render truth) + store (kernel's
  // snap/maximize ops read the viewport from here).
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = (): void => {
      const vp: Viewport = { w: el.clientWidth, h: el.clientHeight };
      // Ignore degenerate measurements (jsdom / collapsed canvas): the
      // m10-seeded store viewport stays authoritative until a real size
      // arrives, instead of being clobbered with 0×0.
      if (vp.w <= 0 || vp.h <= 0) return;
      setViewport((prev) => (prev.w === vp.w && prev.h === vp.h ? prev : vp));
      windowManager.setViewport(vp);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const seedDefaults = useCallback((): void => {
    const specs = DEFAULTS[positionId.toUpperCase()] ?? DEFAULTS['FLIGHT'];
    // m4 (A01 audit): the hardcoded DEFAULTS rects assume a ≥1100×750
    // canvas; on a measured (smaller) viewport they used to seed windows
    // hanging off-screen. Clamp every rect into vp − 40 px of breathing
    // room (never below a usable floor) before opening.
    const vp = windowManager.getViewport();
    const clampSize = (v: number, avail: number): number =>
      Math.max(120, Math.min(v, avail));
    for (const spec of specs) {
      const def = PANEL_REGISTRY[spec.panel];
      if (!def) continue;
      const w = clampSize(spec.w ?? def.size.w, vp.w - 40);
      const h = clampSize(spec.h ?? def.size.h, vp.h - 40);
      const x = Math.max(0, Math.min(spec.x, vp.w - w));
      const y = Math.max(0, Math.min(spec.y, vp.h - h));
      windowManager.openWindow({
        panel: spec.panel,
        title: def.title,
        rect: { x, y, w, h },
      });
    }
  }, [positionId]);

  // Mount / position switch: restore the persisted desktop (v2 or legacy v1)
  // when one exists; otherwise cold-seed this position's defaults into the
  // MAIN desk — resetting first clears any stale windows AND desk stashes
  // left open by a previous console position (the store is a singleton).
  useEffect(() => {
    // m9 (A01 audit): tell the panel registry which console is live so the
    // telemetry-strips window resolves THIS position's roster. (MccWorkspace
    // should call setActiveConsolePosition too on docked-mode switches —
    // owned by another builder, wired by the orchestrator.)
    setActiveConsolePosition(positionId);
    const restored = windowManager.loadFromStorage(positionId);
    if (!restored) {
      const vp = windowManager.getViewport();
      windowManager.reset(); // W6: also clears every desk's stash
      windowManager.setViewport(vp);
      seedDefaults();
    }
    setMenuOpen(false);
    setHelpOpen(false);
  }, [positionId, seedDefaults]);

  // Debounced persistence of every layout mutation.
  useEffect(() => {
    const captured = positionId;
    const t = window.setTimeout(
      () => windowManager.saveToStorage(captured),
      SAVE_DEBOUNCE_MS,
    );
    return () => {
      window.clearTimeout(t);
      // m5 (A01 audit): if the CONSOLE POSITION changed before the debounce
      // fired, the pending save would be silently dropped — flush it under
      // the captured (old) key while the store still holds that console's
      // layout (React runs every cleanup before the next commit's setups).
      if (renderPosRef.current !== captured) {
        windowManager.saveToStorage(captured);
      }
    };
  }, [snap, positionId]);

  // m7 (A01 audit): START menu + HELP flyout — Escape closes them (focus
  // stays where the browser put it), pointerdown outside closes them.
  // W7 (C04): the MOVE popover joins this contract — Escape closes all
  // flyouts; a pointerdown outside the open chip's anchor AND outside the
  // popover itself closes the move menu (the ▸ toggle button lives inside
  // its chip anchor, so its own click still reaches the toggle handler).
  // Wave 54 (MCC audit): Escape now also RETURNS focus to whichever trigger
  // opened the flyout.
  //
  // K3-30 — the Tab trap is PER-FLYOUT, and the three do not all have the
  // same shape:
  //  - START menu and MOVE popover hold focusable controls, so
  //    nextFlyoutFocus() walks them and wraps (getFlyoutFocusables /
  //    nextFlyoutFocus in flyoutFocus.ts — the same contract the SPLIT
  //    flyout in WindowFrame.tsx always had);
  //  - HELP is a STATIC cheat sheet (spans only), so it has zero
  //    focusables and nextFlyoutFocus() returns null. Without the
  //    zero-focusable branch below, Tab would fall through to the browser
  //    and silently walk focus OUT of a panel that is still open. The
  //    trigger keeps focus instead; the content is still in the DOM
  //    immediately after the trigger, so it is read normally.
  const flyoutTriggerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!menuOpen && !helpOpen && moveMenu === null) return;
    const openContainer = menuOpen
      ? (startRef.current?.querySelector<HTMLElement>('[data-testid="wm-start-menu"]') ?? null)
      : helpOpen
        ? (helpRef.current?.querySelector<HTMLElement>('[data-testid="wm-help-flyout"]') ?? null)
        : moveRef.current;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Tab' && openContainer) {
        const next = nextFlyoutFocus(openContainer, !e.shiftKey);
        if (next !== null) {
          e.preventDefault();
          next.focus();
        } else {
          // K3-30: a flyout with nothing focusable (HELP) would otherwise
          // let the browser tab away from an open panel. Hold focus on the
          // trigger so the open state and the focus position agree.
          e.preventDefault();
          flyoutTriggerRef.current?.focus();
        }
        return;
      }
      if (e.key !== 'Escape') return;
      setMenuOpen(false);
      setHelpOpen(false);
      setMoveMenu(null);
      flyoutTriggerRef.current?.focus();
    };
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node | null;
      if (t === null) return;
      if (!startRef.current?.contains(t) && !helpRef.current?.contains(t)) {
        setMenuOpen(false);
        setHelpOpen(false);
      }
      if (moveMenu !== null) {
        const inAnchor =
          t instanceof Element &&
          t.closest(`[data-move-chip="${moveMenu.winId}"]`) !== null;
        if (!inAnchor && !moveRef.current?.contains(t)) setMoveMenu(null);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [menuOpen, helpOpen, moveMenu]);

  // W7 (C04): if the chip backing the open MOVE popover disappears (window
  // closed from the frame header, desk switched away, …), close the popover.
  useEffect(() => {
    if (moveMenu !== null && !windows.some((w) => w.id === moveMenu.winId)) {
      setMoveMenu(null);
    }
  }, [windows, moveMenu]);

  // ── W5: tiling actions (START menu) ──────────────────────────────────────
  const runTile = useCallback((mode: TileMode): void => {
    windowManager.tileLayout(mode);
    setMenuOpen(false);
  }, []);

  // n6 (A01 audit): the FIRST press now lands on TILE_CYCLE[0] = grid (the
  // old pre-increment started on columns); index math is the tested pure
  // cycleTileIndex helper.
  const cycleTile = useCallback((): void => {
    runTile(TILE_CYCLE[cycleTileIndex(tilePresses.current, TILE_CYCLE.length)]);
    tilePresses.current += 1;
  }, [runTile]);

  // D-40: keep the store's focus record truthful for keyboard-only operators.
  // Frames raise on POINTERDOWN, so without this the record would name the last
  // clicked window while Tab moved the real focus elsewhere — and a field that
  // can go stale is worse than the z-order fallback it replaced. Recording only
  // (no restack): tabbing must never rearrange the desk the operator set up, and
  // `apply` skips the publish when the layout reference is unchanged, so focus
  // moving inside one window costs nothing.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent): void => {
      const holder = windowIdFromNode(e.target as Element | null);
      if (holder !== null) windowManager.noteFocusedWindow(holder);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  // ── W5: global keyboard window-management ────────────────────────────────
  // keymapFor (pure) resolves Ctrl+Alt bindings; typing inside inputs,
  // selects, contentEditable and any activatable control is excluded HERE
  // (shell-side) via the shared isEditableOrActivatable predicate (F6/K3-61:
  // the hand-rolled guard omitted SELECT, so Ctrl+Alt+W/M/G fired from inside
  // a focused <select>). The action target is resolved by keyboardTargetId:
  // stored focus first, then the DOM ancestor, then z-order — never by z.
  useEffect(() => {
    const onKeydown = (e: KeyboardEvent): void => {
      // R-HK-4: chords (Ctrl+Alt+…) are not natively consumed by buttons —
      // exempt only EDITABLE targets or every shortcut dies on a focused icon.
      if (isEditableTarget(e.target as Element | null)) {
        return;
      }
      const binding = keymapFor(e);
      if (binding === null) return; // plain keys / app shortcuts untouched
      const target = keyboardTargetId(
        snapRef.current.windows,
        document.activeElement,
        snapRef.current.focusedId,
      );
      if (binding.needsFocused && target === null) return; // empty desktop
      e.preventDefault();
      const zone = SNAP_ACTION_ZONE[binding.action];
      if (zone !== undefined) {
        if (target !== null) windowManager.snapToLayout(target, zone);
      } else {
        switch (binding.action) {
          case 'tile-grid':
            windowManager.tileLayout('grid');
            break;
          case 'tile-columns':
            windowManager.tileLayout('columns');
            break;
          case 'tile-rows':
            windowManager.tileLayout('rows');
            break;
          case 'close':
            if (target !== null) windowManager.closeWindow(target);
            break;
          case 'minimize':
            if (target !== null) windowManager.toggleMinimize(target);
            break;
          default:
            break;
        }
      }
      setLastKeyAction(binding.action);
    };
    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  }, []);

  // W6: desk switch — flip the active virtual desktop and persist right away
  // (the debounced save also covers it; the immediate write keeps storage in
  // sync even if the shell unmounts inside the debounce window).
  const switchToDesk = useCallback(
    (d: DeskName): void => {
      windowManager.switchDesk(d);
      windowManager.saveToStorage(positionId);
    },
    [positionId],
  );

  /** K3-68: the anchored chip element for the open popover, so the
   *  scroll handler below can re-measure without re-deriving it. */
  const moveMenuAnchorRef = useRef<HTMLButtonElement | null>(null);

  // K3-68: the chip strip is horizontally scrollable, so an open MOVE
  // popover has to FOLLOW its anchor. Element scroll does not bubble, so
  // this listens in the CAPTURE phase at the document and re-measures from
  // the anchor's live rect. No-op whenever no popover is open.
  useEffect(() => {
    if (moveMenu === null) return;
    const remeasure = (): void => {
      const btn = moveMenuAnchorRef.current;
      const footer = footerRef.current;
      if (btn === null || footer === null) return;
      const left = Math.max(
        0,
        btn.getBoundingClientRect().left - footer.getBoundingClientRect().left,
      );
      setMoveMenu((prev) => (prev === null || prev.left === left ? prev : { ...prev, left }));
    };
    document.addEventListener('scroll', remeasure, true);
    window.addEventListener('resize', remeasure);
    return () => {
      document.removeEventListener('scroll', remeasure, true);
      window.removeEventListener('resize', remeasure);
    };
  }, [moveMenu]);

  // ── W7 (C04): move a window to another virtual desk ──────────────────────
  /** Open (or toggle-close) the MOVE popover anchored above `w`'s chip. */
  const toggleMoveMenu = useCallback(
    (w: WindowState, btn: HTMLButtonElement): void => {
      flyoutTriggerRef.current = btn;
      setMoveMenu((prev) => {
        if (prev !== null && prev.winId === w.id) return null;
        const footer = footerRef.current;
        const left = footer
          ? Math.max(0, btn.getBoundingClientRect().left - footer.getBoundingClientRect().left)
          : 0;
        moveMenuAnchorRef.current = btn;
        return { winId: w.id, title: w.title, left };
      });
      setMenuOpen(false);
      setHelpOpen(false);
    },
    [],
  );

  /** Commit the move: store action + toast + immediate persist (mirrors the
   *  desk-switcher's write-through; the debounced save also covers it). */
  const moveWinToDesk = useCallback(
    (winId: string, d: DeskName): void => {
      const title =
        windowManager.getSnapshot().windows.find((w) => w.id === winId)?.title ?? winId;
      if (windowManager.moveWindowToDesk(winId, d)) {
        showToast(`Moved ${title} to ${d}`, 'info');
        windowManager.saveToStorage(positionId);
      }
      setMoveMenu(null);
    },
    [positionId],
  );

  const openPanel = (panel: string): void => {
    const def = PANEL_REGISTRY[panel];
    if (!def) return;
    const vp = viewport.w > 0 && viewport.h > 0 ? viewport : DEFAULT_VIEWPORT;
    // A04 (M3/M4/m5): dedup — an already-open panel is focused/restored
    // instead of duplicated (no double-speak tones / competing transcripts).
    // `alreadyOpen` is the toast hook-up point for a future "already open"
    // notice; the focus/raise is the immediate feedback.
    const { alreadyOpen } = windowManager.openWindow({
      panel,
      title: def.title,
      rect: cascadeRect(windows, vp),
      dedup: true,
    });
    void alreadyOpen; // reserved: "already open" toast when the shell grows one
    setMenuOpen(false);
  };

  const resetLayout = (): void => {
    windowManager.clearStorage(positionId);
    // W6: RESET LAYOUT clears ALL desks for this position (reset() drops the
    // stashed layouts too), then re-seeds the defaults into MAIN only.
    const vp = windowManager.getViewport();
    windowManager.reset();
    windowManager.setViewport(vp);
    seedDefaults();
    setMenuOpen(false);
  };

  const chips = orderWindowsByZ(windows);

  return (
    <div
      data-testid="wm-shell"
      data-position={positionId}
      className={`relative flex min-h-0 flex-col bg-mcc-void ${className}`}
    >
      {/* ── canvas: floating windows ─────────────────────────────────────── */}
      <div ref={canvasRef} className="relative min-h-0 flex-1 overflow-hidden">
        {windows
          .filter((w) => !w.minimized) // minimized lives in the taskbar only
          .map((w) => (
            <WindowFrame key={w.id} win={w} viewport={viewport} active={w.id === activeId} />
          ))}
        {windows.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="mcc-label tracking-[0.3em]">
              NO WINDOWS — OPEN PANELS FROM THE TASKBAR
            </span>
          </div>
        )}
      </div>

      {/* ── taskbar ──────────────────────────────────────────────────────── */}
      <footer
        ref={footerRef}
        data-testid="wm-taskbar"
        className="relative z-[9999] flex h-10 shrink-0 items-stretch gap-2 border-t border-mcc-line bg-mcc-panel px-2 py-1"
      >
        {/* W6: virtual desktop switcher — MAIN / REDUNDANT / BACKUP */}
        <div className="flex shrink-0 items-center gap-1" data-testid="wm-desks">
          {DESKS.map((d) => (
            <button
              key={d}
              type="button"
              data-testid={`wm-desk-${d}`}
              aria-pressed={d === desk}
              title={`Switch to the ${d} desk`}
              onClick={() => switchToDesk(d)}
              className={`h-full rounded border px-2 font-mono text-[10px] font-bold uppercase tracking-[0.15em] transition-colors ${FOCUS_RING} ${
                d === desk
                  ? 'border-mcc-info bg-mcc-info text-mcc-void'
                  : 'border-mcc-line bg-mcc-panel2 text-mcc-dim hover:border-mcc-info/60 hover:text-mcc-text'
              }`}
            >
              {d}
            </button>
          ))}
        </div>

        <div className="w-px shrink-0 self-stretch bg-mcc-line" aria-hidden />

        {/* START-style panel menu */}
        <div ref={startRef} className="relative flex items-center">
          <button
            type="button"
            data-testid="wm-start"
            aria-expanded={menuOpen}
            aria-controls="wm-start-menu"
            onClick={(e) => {
              flyoutTriggerRef.current = e.currentTarget;
              setMenuOpen((o) => !o);
            }}
            className={`h-full rounded border px-2 font-mono text-[10px] font-bold uppercase tracking-[0.2em] transition-colors ${FOCUS_RING} ${
              menuOpen
                ? 'border-mcc-info/70 bg-mcc-panel2 text-mcc-text'
                : 'border-mcc-line bg-mcc-panel2 text-mcc-dim hover:border-mcc-info/60 hover:text-mcc-text'
            }`}
          >
            START
          </button>
          {menuOpen && (
            <div
              id="wm-start-menu"
              data-testid="wm-start-menu"
              className="mcc-panel absolute bottom-full left-0 mb-1 flex w-56 flex-col gap-1 p-2"
            >
              <span className="mcc-label px-1">OPEN:</span>
              {OPEN_BUTTONS.map(({ label, panel }) => (
                <button
                  key={panel}
                  type="button"
                  data-open-panel={panel}
                  onClick={() => openPanel(panel)}
                  className="rounded border border-mcc-line bg-mcc-panel2 px-2 py-1 text-left font-mono text-[10px] uppercase tracking-[0.15em] text-mcc-dim transition-colors hover:border-mcc-info/60 hover:text-mcc-text"
                >
                  {label}
                </button>
              ))}
              <span className="mcc-label mt-1 px-1">TILING:</span>
              {TILE_BUTTONS.map(({ label, mode, testid }) => (
                <button
                  key={mode}
                  type="button"
                  data-testid={testid}
                  onClick={() => runTile(mode)}
                  className="rounded border border-mcc-info/40 bg-mcc-panel2 px-2 py-1 text-left font-mono text-[10px] uppercase tracking-[0.15em] text-mcc-dim transition-colors hover:border-mcc-info/70 hover:text-mcc-text"
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                data-testid="wm-tile-cycle"
                onClick={cycleTile}
                className="rounded border border-mcc-line bg-mcc-panel2 px-2 py-1 text-left font-mono text-[10px] uppercase tracking-[0.15em] text-mcc-dim transition-colors hover:border-mcc-info/60 hover:text-mcc-text"
              >
                CYCLE MODE
              </button>
              <button
                type="button"
                data-testid="wm-reset-layout"
                onClick={resetLayout}
                className="mt-1 rounded border border-mcc-caution/50 bg-mcc-panel2 px-2 py-1 text-left font-mono text-[10px] uppercase tracking-[0.15em] text-mcc-caution transition-colors hover:border-mcc-caution hover:text-mcc-text"
              >
                RESET LAYOUT
              </button>
            </div>
          )}
        </div>

        <div className="w-px shrink-0 self-stretch bg-mcc-line" aria-hidden />

        {/* window chips, z-ordered front-to-back */}
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {chips.map((w) => {
            const focused = w.id === activeId && !w.minimized;
            const moveOpen = moveMenu !== null && moveMenu.winId === w.id;
            return (
              <div
                key={w.id}
                data-window-chip={w.id}
                data-move-chip={w.id}
                className={`flex h-full max-w-52 shrink-0 items-center gap-1 rounded border px-2 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors ${
                  focused
                    ? 'border-mcc-info/70 bg-mcc-panel2 text-mcc-text'
                    : 'border-mcc-line bg-mcc-panel text-mcc-dim hover:text-mcc-text'
                }`}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left"
                  title={w.title}
                  onClick={() => {
                    if (w.minimized) windowManager.toggleMinimize(w.id);
                    windowManager.focusWindow(w.id);
                  }}
                >
                  {w.minimized ? `[${w.title}]` : w.title}
                </button>
                {/* W7 (C04): ▸ opens the move-to-desk popover (keyboard +
                    screen-reader accessible — no right-click/long-press). */}
                <button
                  type="button"
                  data-testid={`wm-move-toggle-${w.id}`}
                  aria-haspopup="menu"
                  aria-expanded={moveOpen}
                  aria-label={`Move ${w.title} to another desk`}
                  title={`Move ${w.title} to another desk`}
                  onClick={(e) => toggleMoveMenu(w, e.currentTarget)}
                  className={`shrink-0 px-1 font-bold transition-colors ${FOCUS_RING} ${
                    moveOpen
                      ? 'text-mcc-info'
                      : 'text-mcc-dim hover:border-mcc-info/60 hover:text-mcc-text'
                  }`}
                >
                  ▸
                </button>
                <button
                  type="button"
                  aria-label={`Close ${w.title}`}
                  className="shrink-0 text-mcc-dim transition-colors hover:text-mcc-critical"
                  onClick={() => windowManager.closeWindow(w.id)}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>

        {/* W7 (C04): move-to-desk popover — rendered at footer level so the
            scrollable chip strip cannot clip it. Escape / outside-click
            close it (shared flyout effect above). */}
        {moveMenu !== null && (
          <div
            ref={moveRef}
            role="menu"
            aria-label={`Move ${moveMenu.title} to a desk`}
            data-testid="wm-move-menu"
            className="mcc-panel absolute bottom-full left-0 mb-1 flex w-48 flex-col gap-1 p-2"
            style={{ left: moveMenu.left }}
          >
            <span className="mcc-label px-1">MOVE TO DESK:</span>
            {DESKS.map((d) => (
              <button
                key={d}
                type="button"
                role="menuitem"
                data-testid={`wm-move-${d}`}
                disabled={d === desk}
                aria-disabled={d === desk}
                onClick={() => moveWinToDesk(moveMenu.winId, d)}
                className={`rounded border px-2 py-1 text-left font-mono text-[10px] uppercase tracking-[0.15em] transition-colors ${
                  d === desk
                    ? 'cursor-not-allowed border-mcc-line bg-mcc-panel text-mcc-dim opacity-40'
                    : 'border-mcc-info/40 bg-mcc-panel2 text-mcc-dim hover:border-mcc-info/70 hover:text-mcc-text'
                }`}
              >
                {d === desk ? `${d} (current)` : d}
              </button>
            ))}
          </div>
        )}

        <div className="w-px shrink-0 self-stretch bg-mcc-line" aria-hidden />

        <button
          type="button"
          data-testid="wm-reset-inline"
          onClick={resetLayout}
          className={`h-full shrink-0 rounded border border-mcc-line bg-mcc-panel2 px-2 font-mono text-[10px] uppercase tracking-[0.15em] text-mcc-dim transition-colors hover:border-mcc-caution hover:text-mcc-text ${FOCUS_RING}`}
        >
          RESET
        </button>

        {/* W5: keyboard-shortcut cheat sheet */}
        <div ref={helpRef} className="relative flex shrink-0 items-center">
          <button
            type="button"
            data-testid="wm-help"
            aria-expanded={helpOpen}
            aria-controls="wm-help-flyout"
            aria-label="Window manager keyboard shortcuts"
            onClick={(e) => {
              flyoutTriggerRef.current = e.currentTarget;
              setHelpOpen((o) => !o);
            }}
            className={`h-full rounded border px-2 font-mono text-[10px] font-bold uppercase tracking-[0.2em] transition-colors ${FOCUS_RING} ${
              helpOpen
                ? 'border-mcc-info/70 bg-mcc-panel2 text-mcc-text'
                : 'border-mcc-line bg-mcc-panel2 text-mcc-dim hover:border-mcc-info/60 hover:text-mcc-text'
            }`}
          >
            ?
          </button>
          {helpOpen && (
            <div
              id="wm-help-flyout"
              data-testid="wm-help-flyout"
              className="mcc-panel absolute bottom-full right-0 mb-1 flex w-72 flex-col gap-0.5 p-2"
            >
              <span className="mcc-label px-1">KEYBOARD WM — CTRL+ALT +</span>
              {HELP_ROWS.map((row) => (
                <div key={row.keys} className="flex items-baseline gap-2 px-1">
                  <span className="w-36 shrink-0 font-mono text-[9px] uppercase tracking-[0.1em] text-mcc-info">
                    {row.keys}
                  </span>
                  <span className="mcc-label text-left">{row.what}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* W5: keydown dispatch marker — data-handled flips when a WM
            binding fires (target exclusion + no-focus cases stay 0).
            K3-40: DEV-ONLY. It is consumed solely by
            tests/e2e/mcc-keyboard.spec.ts, which drives the app through
            `npm run dev` (playwright.config webServer), so gating on
            import.meta.env.DEV keeps that suite honest while keeping a
            test probe out of the shipped markup. Precedent:
            FrameBudgetOverlay.tsx / missionClock.ts. */}
        {import.meta.env.DEV && (
          <span
            data-testid="wm-keydown"
            data-handled={lastKeyAction !== null ? '1' : '0'}
            data-action={lastKeyAction ?? ''}
            className="hidden"
            aria-hidden
          />
        )}
      </footer>
    </div>
  );
};

export default WindowManagerShell;
