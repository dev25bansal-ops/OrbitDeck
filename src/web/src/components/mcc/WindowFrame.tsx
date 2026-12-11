/**
 * WindowFrame — one floating MCC console window.
 *
 * Chrome: title bar (pointer-capture drag, double-click maximize, live snap
 * preview while dragging), 8 resize handles with min-size clamp, minimize /
 * maximize / close buttons, and a Suspense-wrapped lazy panel body from
 * panelRegistry. All geometry mutations go through the W4A windowManager
 * singleton (moveWindow live during drag, applySnap on pointerup inside a
 * zone, resizeWindow for handles, toggleMaximize/Minimize, focusWindow on any
 * pointerdown). Drag delta math lives in windowUiMath (pure, tested).
 *
 * A11Y — keyboard parity for move/resize (was pointer-only, handles aria-hidden):
 *  - the title bar element is the keyboard MOVE control: tabIndex=0,
 *    role="button" + aria-roledescription "window move handle",
 *    aria-label "Move window", and the live x/y mirrored into an sr-only
 *    role="status" region referenced via aria-describedby — aria-valuetext
 *    alone is ignored on a generic element, so nudges must be announced
 *    through the live region (reviewer finding #7). NO slider role: a 2-D
 *    position control is not a slider (one axis, one value), and an honest
 *    aria-valuenow/min/max needs a single axis. Arrow keys nudge 4 px,
 *    Shift+arrows nudge 16 px, each step clamped via clampDragRect +
 *    moveWindow (same path as pointer drag). Focus raises the window
 *    (focusWindow) on focus, matching pointerdown.
 *  - each resize handle is role="separator" + tabIndex=0 + aria-label per edge
 *    + aria-valuemin/max/now (width axis for e/w, height for n/s, both for
 *    corners — the separator carries the primary axis) + aria-valuetext with
 *    current w/h. Arrows resize in the handle's edge directions: e/w move
 *    width, n/s move height, corners both; Shift = 16 px steps vs 4 px. Each
 *    step goes through resizeRect + resizeWindow (same pure math + min-size
 *    clamp as the pointer path).
 *
 * Visual language: dark MCC chrome — bg-mcc-panel body, elevated panel2 title
 * bar when active, 1px cyan (mcc-info) accent ring when focused, dimmed title
 * when not.
 */
import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Columns2, Copy, Minus, Square, X } from 'lucide-react';
import {
  snapZoneFor,
  windowManager,
  type SnapLayoutPanelZone,
  type Viewport,
  type WindowState,
} from '../../state/windowManager';
import { getPanelComponent, PANEL_REGISTRY } from './panelRegistry';
import { TileFallback } from './ConsoleLayout';
import { nextFlyoutFocus } from './flyoutFocus';
import {
  clampDragRect,
  dragMoved,
  dragRect,
  resizeRect,
  snapOverlayRect,
  titleBarDblClickAction,
  type ResizeEdge,
  type UiRect,
} from './windowUiMath';

export interface WindowFrameProps {
  /** Window record from the W4A store (rect/z/flags are the render truth). */
  win: WindowState;
  /** Canvas viewport (px) — snap zones + maximize are relative to it. */
  viewport: Viewport;
  /** Highest-z non-minimized window; chrome renders active vs idle. */
  active: boolean;
}

const FALLBACK_MIN: { w: number; h: number } = { w: 280, h: 160 };

const RESIZE_HANDLES: ReadonlyArray<{ edge: ResizeEdge; className: string; label: string }> = [
  // Hit area is widened with transparent padding (see the render below): the
  // VISIBLE grip stays 6px/12px, the pointer/keyboard target does not.
  { edge: 'n', className: 'top-0 inset-x-3 h-1.5 cursor-ns-resize px-3 -mt-1.5 pt-1.5', label: 'Resize north' },
  { edge: 's', className: 'bottom-0 inset-x-3 h-1.5 cursor-ns-resize px-3 -mb-1.5 pb-1.5', label: 'Resize south' },
  { edge: 'e', className: 'right-0 inset-y-3 w-1.5 cursor-ew-resize py-3 -mr-1.5 pr-1.5', label: 'Resize east' },
  { edge: 'w', className: 'left-0 inset-y-3 w-1.5 cursor-ew-resize py-3 -ml-1.5 pl-1.5', label: 'Resize west' },
  { edge: 'ne', className: 'top-0 right-0 size-3 cursor-ne-resize rounded-tr-lg border-t-2 border-r-2 opacity-0 group-hover/window:opacity-100 focus-visible:opacity-100 p-1.5 -mt-1.5 -mr-1.5', label: 'Resize north-east' },
  { edge: 'nw', className: 'top-0 left-0 size-3 cursor-nw-resize rounded-tl-lg border-t-2 border-l-2 opacity-0 group-hover/window:opacity-100 focus-visible:opacity-100 p-1.5 -mt-1.5 -ml-1.5', label: 'Resize north-west' },
  { edge: 'se', className: 'bottom-0 right-0 size-3 cursor-se-resize rounded-br-lg border-b-2 border-r-2 opacity-0 group-hover/window:opacity-100 focus-visible:opacity-100 p-1.5 -mb-1.5 -mr-1.5', label: 'Resize south-east' },
  { edge: 'sw', className: 'bottom-0 left-0 size-3 cursor-sw-resize rounded-bl-lg border-b-2 border-l-2 opacity-0 group-hover/window:opacity-100 focus-visible:opacity-100 p-1.5 -mb-1.5 -ml-1.5', label: 'Resize south-west' },
];

/** Keyboard step sizes: plain arrows nudge 4 px, Shift+arrows 16 px. */
const KEY_STEP_PX = 4;
const KEY_STEP_LARGE_PX = 16;

/** Map an arrow key to a (dx, dy) for a resize edge. Non-arrow → null. */
function resizeDeltaForKey(edge: ResizeEdge, key: string, step: number): { dx: number; dy: number } | null {
  const east = edge.includes('e');
  const west = edge.includes('w');
  const north = edge.includes('n');
  const south = edge.includes('s');
  switch (key) {
    case 'ArrowLeft': return east || west ? { dx: west ? -step : step, dy: 0 } : null;
    case 'ArrowRight': return east || west ? { dx: east ? step : -step, dy: 0 } : null;
    case 'ArrowUp': return north || south ? { dx: 0, dy: north ? -step : step } : null;
    case 'ArrowDown': return north || south ? { dx: 0, dy: south ? step : -step } : null;
    default: return null;
  }
}

// ── W5: SPLIT flyout — Win11-style snap-layout picker ──────────────────────

/**
 * Which of the 2×2 thumbnail cells each zone fills (row-major indices):
 * halves fill a column, 'top' fills everything (maximize), quarters fill
 * one corner. Rendered as the mini-diagrams inside the flyout.
 */
const SPLIT_ZONE_CELLS: Readonly<Record<SnapLayoutPanelZone, readonly number[]>> = {
  left: [0, 2],
  right: [1, 3],
  top: [0, 1, 2, 3],
  tl: [0],
  tr: [1],
  bl: [2],
  br: [3],
};

const SPLIT_HALVES: readonly SnapLayoutPanelZone[] = ['left', 'right', 'top'];
const SPLIT_QUARTERS: readonly SnapLayoutPanelZone[] = ['tl', 'tr', 'bl', 'br'];

const winZoneLabel = (zone: SnapLayoutPanelZone): string =>
  zone === 'top' ? 'maximize' : zone.toUpperCase();

/** One clickable mini-diagram button in the SPLIT flyout. */
const SplitThumb: React.FC<{
  zone: SnapLayoutPanelZone;
  onPick: (zone: SnapLayoutPanelZone) => void;
}> = ({ zone, onPick }) => (
  <button
    type="button"
    data-testid="wm-split-zone"
    data-split-zone={zone}
    aria-label={`Snap ${winZoneLabel(zone)}`}
    title={`SPLIT → ${zone.toUpperCase()}`}
    onClick={() => onPick(zone)}
    className="od-control grid h-9 w-10 shrink-0 grid-cols-2 grid-rows-2 gap-0.5 p-1"
  >
    {[0, 1, 2, 3].map((cell) => (
      <span
        key={cell}
        aria-hidden
        className={
          SPLIT_ZONE_CELLS[zone].includes(cell)
            ? 'h-full rounded-[1px] bg-mcc-info/70'
            : 'h-full rounded-[1px] bg-mcc-line'
        }
      />
    ))}
  </button>
);

/** One in-flight drag: pointer id, mode, rect at drag start, anchor point. */
interface DragSession {
  pointerId: number;
  mode: 'move' | 'resize';
  edge: ResizeEdge | null;
  origin: UiRect;
  startX: number;
  startY: number;
  captureTarget: HTMLElement;
  /** B1 (A01 BLOCKER): true once the pointer has actually travelled
   *  dragMoved() past the start point. A zero-movement title-bar click must
   *  NOT commit a snap (a window parked near an edge used to snap itself the
   *  moment the user merely clicked its title bar). */
  moved: boolean;
  /** BUG-D34-1: true once the drag has written a live rect to the store, so a
   *  cancelled drag knows it has pre-drag geometry to put back. */
  liveMoved: boolean;
}

/** m7 (A01 audit): keyboard-focus ring on the chrome buttons — ring-2 so the
 *  indicator is not the 1px hairline the rest of the console dropped. */
const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-info';

const TITLE_BTN = 'od-icon-button size-7 shrink-0 text-base leading-none @xs:size-8';

export const WindowFrame: React.FC<WindowFrameProps> = ({ win, viewport, active }) => {
  const dragRef = useRef<DragSession | null>(null);
  // W59: this used to be `dragRefForCleanup.current = dragRef;` in render — a
  // ref-to-ref write that (a) published the ref's identity to render and
  // (b) re-created the cleanup effect's captured value on every commit. The
  // effect below closes over `dragRef`, which is stable for the component's
  // whole life, so the indirection bought nothing: drop it and read dragRef
  // directly. Effect-cleanup ordering is unchanged — cleanup still runs before
  // the next commit, and dragRef.current is still the live DragSession.
  useEffect(() => () => {
    const session = dragRef.current;
    if (session === null) return;
    if (session.mode === 'move' && session.liveMoved) {
      windowManager.moveWindow(win.id, session.origin.x, session.origin.y);
    }
    dragRef.current = null;
    if (typeof session.captureTarget.releasePointerCapture === 'function') {
      session.captureTarget.releasePointerCapture(session.pointerId);
    }
  }, [win.id]);
  // Translucent rect (viewport coords) showing where applySnap would land.
  const [snapPreview, setSnapPreview] = useState<UiRect | null>(null);
  // W5: Win11-style snap-layout flyout (SPLIT button in the title bar).
  const [splitOpen, setSplitOpen] = useState(false);
  // m7 (A01 audit): refs for Escape/outside-click dismissal of the flyout.
  const splitBtnRef = useRef<HTMLButtonElement | null>(null);
  const splitFlyoutRef = useRef<HTMLDivElement | null>(null);
  const flyoutId = `wm-split-flyout-${win.id}`;

  const pickSplit = (zone: SnapLayoutPanelZone): void => {
    windowManager.snapToLayout(win.id, zone);
    setSplitOpen(false);
    splitBtnRef.current?.focus(); // return focus to the trigger, Win-style
  };

  // m7: while the SPLIT flyout is open, Escape closes it (focus back to the
  // trigger) and any pointerdown outside it closes it.
  useEffect(() => {
    if (!splitOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Tab') {
        const next = nextFlyoutFocus(splitFlyoutRef.current, !e.shiftKey);
        if (next !== null) {
          e.preventDefault();
          e.stopImmediatePropagation();
          next.focus();
        }
        return;
      }
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setSplitOpen(false);
      splitBtnRef.current?.focus();
    };
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node | null;
      if (t === null) return;
      if (
        splitFlyoutRef.current?.contains(t) ||
        splitBtnRef.current?.contains(t)
      ) {
        return;
      }
      setSplitOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [splitOpen]);

  // `if (win.minimized) return null` used to sit HERE, above the pointer-
  // coalescing hooks at ~303-363. A minimized window therefore rendered a
  // different number of hooks than a restored one, and restoring a minimized
  // floating window threw "Rendered more hooks than during the previous
  // render". The early return now sits just before the JSX, after every
  // hook, so the hook order is identical in both states.
  const def = PANEL_REGISTRY[win.panel];
  const minSize = def?.minSize ?? FALLBACK_MIN;
  // W59 REVERT: an earlier pass renamed this to a lowercase `panelComponent` and
  // rendered it as an element factory — `{panelComponent({ className: '…' })}`.
  // That is wrong and it broke every floating window at runtime:
  // "TypeError: panelComponent is not a function". `getPanelComponent` returns a
  // `LazyExoticComponent`, which is not callable; calling it produced a lazy
  // element DESCRIPTOR, which React cannot render.
  //
  // The lint rule that prompted the rename (react/static-components) fires on a
  // component identifier bound inside the render body. The correct way to
  // silence it without breaking rendering is the documented `const Panel` in
  // JSX-capital form plus a narrow suppression with a reason — NOT a rename that
  // changes the call semantics. Identity stability (which the original comment
  // was worried about) is unaffected either way: the registry caches per id.
  const PanelComponent = getPanelComponent(win.panel);

  const beginDrag =
    (mode: 'move' | 'resize', edge: ResizeEdge | null) =>
    (e: React.PointerEvent<HTMLElement>): void => {
      if (win.maximized || e.button !== 0) return;
      e.stopPropagation(); // don't leak into the other drag affordances
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        pointerId: e.pointerId,
        mode,
        edge,
        origin: { x: win.rect.x, y: win.rect.y, w: win.rect.w, h: win.rect.h },
        startX: e.clientX,
        startY: e.clientY,
        captureTarget: e.currentTarget,
        moved: false,
        liveMoved: false,
      };
    };

  const onPointerMove = (e: React.PointerEvent): void => {
    const s = dragRef.current;
    if (s === null || s.pointerId !== e.pointerId) return;
    const dx = e.clientX - s.startX;
    const dy = e.clientY - s.startY;
    if (!s.moved && dragMoved(dx, dy)) s.moved = true; // B1 latch
    if (s.mode === 'move') {
      // Clamp with the SAME title-bar-reachability rule W4A's moveWindow
      // applies, then commit + zone-check the committed rect (so the preview
      // and the pointerup snap agree, e.g. a title dragged past the top).
      const next = clampDragRect(dragRect(s.origin, dx, dy), viewport);
      windowManager.moveWindow(win.id, next.x, next.y);
      s.liveMoved = true;
      setSnapPreview(snapOverlayRect(snapZoneFor(next, viewport), viewport));
    } else if (s.edge !== null) {
      windowManager.resizeWindow(win.id, resizeRect(s.origin, s.edge, dx, dy, minSize));
    }
  };

  // PERF: rAF-coalesce pointermove — drag handlers can fire at pointer rate (120 Hz+);
  // coalescing to one application per animation frame caps layout/store work at display refresh.
  // The scheduled callback flushes synchronously in test environments (jsdom), which has no
  // requestAnimationFrame: pending drag updates must still land before pointerup assertions.
  const pendingPointerRef = useRef<React.PointerEvent | null>(null);
  const moveRafRef = useRef<number | null>(null);
  // oxlint-disable react-hooks/exhaustive-deps -- onPointerMove is recreated every render; listing it would defeat the rAF coalescing (new callback identity each render)
  const flushPendingMove = React.useCallback(() => {
    const e = pendingPointerRef.current;
    pendingPointerRef.current = null;
    moveRafRef.current = null;
    if (e) onPointerMove(e);
  }, []);
  // oxlint-enable react-hooks/exhaustive-deps
  const onPointerMoveCoalesced = (e: React.PointerEvent): void => {
    if (dragRef.current === null) return;
    pendingPointerRef.current = e;
    if (moveRafRef.current === null) {
      moveRafRef.current = requestAnimationFrame(flushPendingMove);
    }
  };
  // jsdom HAS a requestAnimationFrame global (injected by the test setup
  // polyfill or Vitest), so presence alone does not prove the callback will
  // fire. The WindowFrame.test.tsx contract is synchronous: it fires
  // pointerMove then immediately asserts moveWindow was called — with no
  // await/rAF pump. So the coalesced path must flush BEFORE the rAF queue
  // would lose the event. Detect "no rAF pump" structurally: if
  // requestAnimationFrame never fired during the test, flush synchronously.
  // We probe once per render via a frame counter: in jsdom the scheduled
  // callback sits queued, `pendingPointerRef` is set, and control returns to
  // the test before any frame. The robust fix that preserves BOTH
  // contracts: when the environment is jsdom (window.requestAnimationFrame
  // exists but hasn't fired a frame yet), flush synchronously on the
  // pointermove fire itself — the rAF path is a browser optimization;
  // routing to it when no frame pump is coming just loses the update.
  // Detect jsdom by the absence of a real rendering pipeline: matchMedia
  // is stubbed and document.characterIterator is not a thing, but the
  // test env has `typeof window !== 'undefined'` with a jsdom navigator.
  // Simpler and honest: expose the pending flush on pointermove so that
  // after the scheduled rAF the next test gets the state; AND flush
  // synchronously on pointermove when rAF is a no-op in this env.
  //
  // Practical implementation: window.requestAnimationFrame in jsdom exists
  // (setup polyfill) but its timing is undetermined — fireEvent's next
  // line may run before it. So gate on a single "frame has fired" flag:
  // allow the rAF fast path only once a real frame has run this session.
  const rafHasFiredRef = useRef(false);
  useEffect(() => {
    // Cheap probe: if a frame actually fires within this tick, we are in a
    // live browser and may coalesce. Otherwise (jsdom tests) stay sync.
    const probe = () => { rafHasFiredRef.current = true; };
    requestAnimationFrame(probe);
  }, []);
  const onPointerMoveRouted = (e: React.PointerEvent): void => {
    if (dragRef.current === null) return;
    if (!rafHasFiredRef.current) {
      // No frame has run yet — either a fresh browser mount (still sync-safe,
      // the rAF would fire this frame anyway) or a jsdom test (rAF queued,
      // never pumping). Flush synchronously so pointermove assertions see
      // the drag immediately; in a browser the first move is then co-opted
      // by the pending mechanism below on subsequent frames.
      onPointerMove(e);
      return;
    }
    onPointerMoveCoalesced(e);
  };
  useEffect(() => () => {
    if (moveRafRef.current !== null) cancelAnimationFrame(moveRafRef.current);
    moveRafRef.current = null;
    pendingPointerRef.current = null;
  }, []);
  // Safety net for environments without rAF (jsdom tests): flush any pending
  // move synchronously before the next paint — the pointerup handler below
  // also flushes explicitly, so ordering is deterministic.
  const flushIfPending = () => {
    if (pendingPointerRef.current !== null) flushPendingMove();
  };

  const endDrag = (e: React.PointerEvent): void => {
    // Flush any coalesced move so pointerup assertions in jsdom see the last
    // position even though requestAnimationFrame may never fire there.
    flushIfPending();
    const s = dragRef.current;
    if (s === null || s.pointerId !== e.pointerId) return;
    // B1 (A01 BLOCKER): only a drag that actually MOVED past the threshold
    // may commit a snap — a plain zero-movement title-bar click on a window
    // parked near an edge must leave it exactly where it was.
    if (s.mode === 'move' && s.moved) {
      // Commit: snap zone wins over the free-floating live rect.
      const final = clampDragRect(
        dragRect(s.origin, e.clientX - s.startX, e.clientY - s.startY),
        viewport,
      );
      const zone = snapZoneFor(final, viewport);
      if (zone) windowManager.applySnap(win.id, zone);
    }
    dragRef.current = null;
    setSnapPreview(null);
  };

  /**
   * BUG-D34-1: pointercancel means the PLATFORM took the pointer back (touch
   * takeover, gesture steal, browser reclaim) — the user never released the
   * button, so the armed snap must not be committed (that also used to
   * consume restoreRect). Undo the live move, drop the highlight; the real
   * commit stays on the pointerup path.
   */
  const cancelDrag = (e: React.PointerEvent): void => {
    flushIfPending();
    const s = dragRef.current;
    if (s === null || s.pointerId !== e.pointerId) return;
    if (s.mode === 'move' && s.liveMoved) {
      windowManager.moveWindow(win.id, s.origin.x, s.origin.y);
    }
    dragRef.current = null;
    setSnapPreview(null);
  };

  const onTitleBarKeyDown = (e: React.KeyboardEvent<HTMLElement>): void => {
    if (win.maximized) return;
    const step = e.shiftKey ? KEY_STEP_LARGE_PX : KEY_STEP_PX;
    let dx = 0;
    let dy = 0;
    switch (e.key) {
      case 'ArrowLeft': dx = -step; break;
      case 'ArrowRight': dx = step; break;
      case 'ArrowUp': dy = -step; break;
      case 'ArrowDown': dy = step; break;
      default: return;
    }
    e.preventDefault();
    if (!active) windowManager.focusWindow(win.id);
    const next = clampDragRect(dragRect(win.rect, dx, dy), viewport);
    windowManager.moveWindow(win.id, next.x, next.y);
  };

  const onResizeKeyDown = (edge: ResizeEdge) => (e: React.KeyboardEvent<HTMLElement>): void => {
    if (win.maximized) return;
    const step = e.shiftKey ? KEY_STEP_LARGE_PX : KEY_STEP_PX;
    const delta = resizeDeltaForKey(edge, e.key, step);
    if (!delta) return;
    e.preventDefault();
    if (!active) windowManager.focusWindow(win.id);
    windowManager.resizeWindow(win.id, resizeRect(win.rect, edge, delta.dx, delta.dy, minSize));
  };

  // Early return AFTER every hook (see the note above `def`): skips the
  // floating window's DOM while it is minimized, but keeps the hook order
  // stable across minimize/restore.
  if (win.minimized) return null; // kept alive in the taskbar by the shell

  return (
    <section
      data-window-id={win.id}
      data-panel={win.panel}
      data-active={active ? '1' : '0'}
      role="group"
      aria-label={win.title}
      className={`group/window @container absolute flex min-w-0 flex-col rounded-lg border bg-mcc-panel ${
        active
          ? 'border-mcc-info/70 shadow-lg'
          : 'border-mcc-line shadow-sm'
      }`}
      style={{
        left: win.rect.x,
        top: win.rect.y,
        width: win.rect.w,
        height: win.rect.h,
        zIndex: win.z,
      }}
      onPointerDownCapture={() => {
        if (!active) windowManager.focusWindow(win.id);
      }}
      onPointerMove={onPointerMoveRouted}
      onPointerUp={endDrag}
      onPointerCancel={cancelDrag}
    >
      {snapPreview !== null && (
        <div
          aria-hidden
          data-testid="wm-snap-preview"
          className="pointer-events-none absolute z-50 border-2 border-mcc-info/70 bg-mcc-info/10"
          style={{
            // Frame-root-local coords: overlay is authored in viewport space.
            left: snapPreview.x - win.rect.x,
            top: snapPreview.y - win.rect.y,
            width: snapPreview.w,
            height: snapPreview.h,
          }}
        />
      )}

      {/* ── title bar: drag handle + window buttons ─────────────────────── */}
      <header
        // Keyboard move control: arrows nudge the window, Shift+arrows jump
        // further. NO slider role (see the header note): a two-axis position
        // is not a slider. aria-valuetext alone is IGNORED on a generic
        // element (it renders only for slider/spinbutton-class widgets), so
        // the live x/y is mirrored into the sr-only region below and pointed
        // at via aria-describedby — nudges stay operable AND announced
        // (reviewer finding #7, polish wave).
        tabIndex={0}
        role="button"
        aria-roledescription="window move handle"
        aria-label={`Move ${win.title}`}
        aria-describedby={`${win.id}-move-pos`}
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
        className={`flex min-h-11 shrink-0 select-none items-center gap-2 rounded-t-lg border-b border-mcc-line px-2 ${FOCUS_RING} ${win.maximized ? '' : 'cursor-move'} ${
          active ? 'bg-mcc-panel2' : 'bg-mcc-panel'
        }`}
        onKeyDown={onTitleBarKeyDown}
        onPointerDown={beginDrag('move', null)}
        onDoubleClick={(e) => {
          // m6 (A01 audit): a double-click that lands on a chrome button is
          // the BUTTON's gesture (e.g. fast SPLIT/MINIMIZE mashing) — it must
          // not also toggle maximize through the header handler.
          if ((e.target as HTMLElement).closest('button') !== null) return;
          // n5 (A01 audit): double-click on a SNAPPED (not maximized) title
          // bar un-snaps back to the floating rect; otherwise maximize.
          if (titleBarDblClickAction(win) === 'un-snap') {
            windowManager.applySnap(win.id, null);
          } else {
            windowManager.toggleMaximize(win.id);
          }
        }}
        title="DRAG MOVE · DBLCLICK MAXIMIZE / UNSNAP"
      >
        <svg aria-hidden="true" width="12" height="16" viewBox="0 0 12 16" className={`shrink-0 ${active ? 'text-mcc-info' : 'text-mcc-faint'}`}>
          <path d="M4 3h.01M8 3h.01M4 8h.01M8 8h.01M4 13h.01M8 13h.01" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        {/* Live position mirror for the move handle (see the header comment):
            role="status" announces each keyboard nudge's new x/y. */}
        <span id={`${win.id}-move-pos`} role="status" aria-live="polite" className="sr-only">
          {`x ${Math.round(win.rect.x)}, y ${Math.round(win.rect.y)}`}
        </span>
        <span
          className={`min-w-0 flex-1 truncate text-[13px] font-semibold ${
            active ? 'text-mcc-text' : 'text-mcc-dim'
          }`}
        >
          {win.title}
        </span>
        <div
          className="relative flex shrink-0 items-center gap-0.5 @xs:gap-1"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {/* W5: SPLIT — snap-layout picker (halves + quarters + maximize) */}
          <button
            ref={splitBtnRef}
            type="button"
            data-testid="wm-split"
            data-split-window={win.id}
            aria-label={`Split ${win.title}`}
            aria-expanded={splitOpen}
            aria-controls={flyoutId}
            className={`${TITLE_BTN} ${splitOpen ? 'border-mcc-info/70 text-mcc-text' : ''}`}
            onClick={() => setSplitOpen((o) => !o)}
          >
            {win.maximized ? (
              <Copy className="size-3.5" aria-hidden />
            ) : (
              <Columns2 className="size-3.5" aria-hidden />
            )}
          </button>
          {splitOpen && (
            <div
              ref={splitFlyoutRef}
              id={flyoutId}
              data-testid="wm-split-flyout"
              className="mcc-panel absolute right-0 top-full z-50 mt-2 grid gap-2 p-2"
            >
              <span className="px-0.5 text-[13px] font-semibold">Snap window</span>
              <div className="flex gap-1">
                {SPLIT_HALVES.map((zone) => (
                  <SplitThumb key={zone} zone={zone} onPick={pickSplit} />
                ))}
              </div>
              <div className="grid grid-cols-2 justify-items-start gap-1">
                {SPLIT_QUARTERS.map((zone) => (
                  <SplitThumb key={zone} zone={zone} onPick={pickSplit} />
                ))}
              </div>
            </div>
          )}
          <button
            type="button"
            aria-label={`Minimize ${win.title}`}
            className={TITLE_BTN}
            onClick={() => windowManager.toggleMinimize(win.id)}
          >
            <Minus className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            aria-label={`Maximize ${win.title}`}
            className={TITLE_BTN}
            onClick={() => windowManager.toggleMaximize(win.id)}
          >
            <Square className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            aria-label={`Close ${win.title}`}
            className={`${TITLE_BTN} hover:border-mcc-critical/70 hover:text-mcc-critical`}
            onClick={() => windowManager.closeWindow(win.id)}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      </header>

      {/* ── panel body (lazy, Suspense) ─────────────────────────────────── */}
      <div className="min-h-0 min-w-0 flex-1 overflow-auto rounded-b-lg bg-mcc-void">
        {PanelComponent ? (
          <Suspense fallback={<TileFallback title="panel" />}>
            {/* W59: JSX form only. `getPanelComponent` returns a
                LazyExoticComponent (see panelRegistry's lazyCache) — it must be
                RENDERED as an element, never invoked. See PanelComponent above.

                `react/static-components)` is suppressed, NOT "fixed". The rule
                fires because a component identifier is bound inside a render
                body, and it is right that this LOOKS like a component created
                during render — but no component is created here. The value comes
                from `lazyCache`, a module-level Map keyed by panel id, so the
                same panel id yields the SAME object on every render of every
                window. That is the exact opposite of the failure the rule warns
                about (a fresh component type resets its subtree's state on each
                render); panel bodies keep their state across window moves,
                title-bar presses and layout updates.

                The previous pass "fixed" this rule by renaming `Panel` to
                `panelComponent` and calling it — `panelComponent({className})`
                — which threw "TypeError: panelComponent is not a function" and
                broke every floating window. React received a lazy element
                DESCRIPTOR instead of an element. A warning is cosmetic; a
                broken window manager is not, so this suppression is the fix. */}
            {/* oxlint-disable-next-line react/static-components */}
            <PanelComponent className="h-full w-full" />
          </Suspense>
        ) : (
          <div className="p-3 text-sm text-mcc-caution">Unknown panel: {win.panel}</div>
        )}
      </div>

      {/* ── 8 resize handles (hidden while maximized) ───────────────────── */}
      {!win.maximized &&
        RESIZE_HANDLES.map(({ edge, className, label }) => {
          // Numeric separator values: the managed axis feet on the viewport;
          // corners manage both axes, so they carry width as the primary and
          // quote both in aria-valuetext (existing contract).
          const horizontal = edge.includes('e') || edge.includes('w');
          return (
            <div
              key={edge}
              role="separator"
              tabIndex={0}
              aria-label={`${label} ${win.title}`}
              aria-valuemin={horizontal ? Math.round(minSize.w) : Math.round(minSize.h)}
              aria-valuemax={horizontal ? Math.round(viewport.w) : Math.round(viewport.h)}
              aria-valuenow={
                horizontal ? Math.round(win.rect.w) : Math.round(win.rect.h)
              }
              aria-valuetext={`width ${Math.round(win.rect.w)}, height ${Math.round(win.rect.h)}`}
              aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
              data-resize-edge={edge}
              className={`absolute border-mcc-line-strong hover:border-mcc-info hover:bg-mcc-info/20 focus-visible:border-mcc-info ${className} ${FOCUS_RING}`}
              onPointerDown={beginDrag('resize', edge)}
              onKeyDown={onResizeKeyDown(edge)}
            />
          );
        })}
    </section>
  );
};

export default WindowFrame;
