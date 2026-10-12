/**
 * W4B (2026-09-19): WindowFrame — one floating MCC console window.
 *
 * Chrome: title bar (pointer-capture drag, double-click maximize, live snap
 * preview while dragging), 8 resize handles with min-size clamp, minimize /
 * maximize / close buttons, and a Suspense-wrapped lazy panel body from
 * panelRegistry. All geometry mutations go through the W4A windowManager
 * singleton (moveWindow live during drag, applySnap on pointerup inside a
 * zone, resizeWindow for handles, toggleMaximize/Minimize, focusWindow on any
 * pointerdown). Drag delta math lives in windowUiMath (pure, tested).
 *
 * Visual language: dark MCC chrome — bg-mcc-panel body, elevated panel2 title
 * bar when active, 1px cyan (mcc-info) accent ring when focused, dimmed title
 * when not.
 */
import React, { Suspense, useEffect, useRef, useState } from 'react';
import {
  snapZoneFor,
  windowManager,
  type SnapLayoutPanelZone,
  type Viewport,
  type WindowState,
} from '../../state/windowManager';
import { getPanelComponent, PANEL_REGISTRY } from './panelRegistry';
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

const RESIZE_HANDLES: ReadonlyArray<{ edge: ResizeEdge; className: string }> = [
  { edge: 'n', className: 'absolute top-0 left-2 right-2 h-1 cursor-ns-resize' },
  { edge: 's', className: 'absolute bottom-0 left-2 right-2 h-1 cursor-ns-resize' },
  { edge: 'e', className: 'absolute right-0 top-2 bottom-2 w-1 cursor-ew-resize' },
  { edge: 'w', className: 'absolute left-0 top-2 bottom-2 w-1 cursor-ew-resize' },
  { edge: 'ne', className: 'absolute top-0 right-0 h-3 w-3 cursor-ne-resize' },
  { edge: 'nw', className: 'absolute top-0 left-0 h-3 w-3 cursor-nw-resize' },
  { edge: 'se', className: 'absolute bottom-0 right-0 h-3 w-3 cursor-se-resize' },
  { edge: 'sw', className: 'absolute bottom-0 left-0 h-3 w-3 cursor-sw-resize' },
];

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
    className="grid h-7 w-10 shrink-0 grid-cols-2 grid-rows-2 gap-px rounded-sm border border-mcc-line bg-mcc-void p-0.5 transition-colors hover:border-mcc-info/70"
  >
    {[0, 1, 2, 3].map((cell) => (
      <span
        key={cell}
        aria-hidden
        className={
          SPLIT_ZONE_CELLS[zone].includes(cell)
            ? 'rounded-[1px] bg-mcc-info/60'
            : 'rounded-[1px] bg-mcc-panel2/60'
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

/** m7 (A01 audit): keyboard-focus ring on the chrome buttons. */
const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-mcc-info';

const TITLE_BTN =
  'h-4 w-4 shrink-0 rounded-sm border font-mono text-[10px] leading-none transition-colors ' +
  'border-mcc-line text-mcc-dim hover:border-mcc-info/70 hover:text-mcc-text ' +
  FOCUS_RING;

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

  if (win.minimized) return null; // kept alive in the taskbar by the shell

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

  const endDrag = (e: React.PointerEvent): void => {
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
    const s = dragRef.current;
    if (s === null || s.pointerId !== e.pointerId) return;
    if (s.mode === 'move' && s.liveMoved) {
      windowManager.moveWindow(win.id, s.origin.x, s.origin.y);
    }
    dragRef.current = null;
    setSnapPreview(null);
  };

  return (
    <section
      data-window-id={win.id}
      data-panel={win.panel}
      data-active={active ? '1' : '0'}
      role="group"
      aria-label={win.title}
      className={`absolute flex flex-col rounded-md border bg-mcc-panel ${
        active
          ? 'border-mcc-info/70 shadow-[0_12px_40px_rgba(0,0,0,0.65)]'
          : 'border-mcc-line shadow-[0_4px_16px_rgba(0,0,0,0.45)]'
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
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={cancelDrag}
    >
      {snapPreview !== null && (
        <div
          aria-hidden
          data-testid="wm-snap-preview"
          className="pointer-events-none absolute z-50 rounded-md border-2 border-mcc-info/70 bg-mcc-info/10"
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
        className={`flex h-7 shrink-0 select-none items-center gap-2 border-b border-mcc-line px-2 ${
          active ? 'bg-mcc-panel2' : 'bg-mcc-panel'
        }`}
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
        <span
          className={`min-w-0 flex-1 truncate font-mono text-[10px] font-bold uppercase tracking-[0.18em] ${
            active ? 'text-mcc-text' : 'text-mcc-dim'
          }`}
        >
          {win.title}
        </span>
        <div
          className="relative flex shrink-0 items-center gap-1"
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
            ⧉
          </button>
          {splitOpen && (
            <div
              ref={splitFlyoutRef}
              id={flyoutId}
              data-testid="wm-split-flyout"
              className="mcc-panel absolute right-0 top-full z-50 mt-1 flex flex-col gap-1 p-1.5"
            >
              <span className="mcc-label px-0.5">SPLIT:</span>
              <div className="flex gap-1">
                {SPLIT_HALVES.map((zone) => (
                  <SplitThumb key={zone} zone={zone} onPick={pickSplit} />
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1">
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
            –
          </button>
          <button
            type="button"
            aria-label={`Maximize ${win.title}`}
            className={TITLE_BTN}
            onClick={() => windowManager.toggleMaximize(win.id)}
          >
            □
          </button>
          <button
            type="button"
            aria-label={`Close ${win.title}`}
            className={`${TITLE_BTN} hover:border-mcc-critical/70 hover:text-mcc-critical`}
            onClick={() => windowManager.closeWindow(win.id)}
          >
            ×
          </button>
        </div>
      </header>

      {/* ── panel body (lazy, Suspense) ─────────────────────────────────── */}
      <div className="min-h-0 flex-1 overflow-auto bg-mcc-void/60">
        {PanelComponent ? (
          <Suspense fallback={<div className="mcc-label p-2">LOADING PANEL…</div>}>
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
          <div className="mcc-label p-2 text-mcc-caution">UNKNOWN PANEL: {win.panel}</div>
        )}
      </div>

      {/* ── 8 resize handles (hidden while maximized) ───────────────────── */}
      {!win.maximized &&
        RESIZE_HANDLES.map(({ edge, className }) => (
          <div
            key={edge}
            aria-hidden
            data-resize-edge={edge}
            className={className}
            onPointerDown={beginDrag('resize', edge)}
          />
        ))}
    </section>
  );
};

export default WindowFrame;
