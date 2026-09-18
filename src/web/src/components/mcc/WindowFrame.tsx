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
import React, { Suspense, useRef, useState } from 'react';
import {
  snapZoneFor,
  windowManager,
  type Viewport,
  type WindowState,
} from '../../state/windowManager';
import { getPanelComponent, PANEL_REGISTRY } from './panelRegistry';
import {
  clampDragRect,
  dragRect,
  resizeRect,
  snapOverlayRect,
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

/** One in-flight drag: pointer id, mode, rect at drag start, anchor point. */
interface DragSession {
  pointerId: number;
  mode: 'move' | 'resize';
  edge: ResizeEdge | null;
  origin: UiRect;
  startX: number;
  startY: number;
}

const TITLE_BTN =
  'h-4 w-4 shrink-0 rounded-sm border font-mono text-[10px] leading-none transition-colors ' +
  'border-mcc-line text-mcc-dim hover:border-mcc-info/70 hover:text-mcc-text';

export const WindowFrame: React.FC<WindowFrameProps> = ({ win, viewport, active }) => {
  const dragRef = useRef<DragSession | null>(null);
  // Translucent rect (viewport coords) showing where applySnap would land.
  const [snapPreview, setSnapPreview] = useState<UiRect | null>(null);

  if (win.minimized) return null; // kept alive in the taskbar by the shell

  const def = PANEL_REGISTRY[win.panel];
  const minSize = def?.minSize ?? FALLBACK_MIN;
  const Panel = getPanelComponent(win.panel);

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
      };
    };

  const onPointerMove = (e: React.PointerEvent): void => {
    const s = dragRef.current;
    if (s === null || s.pointerId !== e.pointerId) return;
    const dx = e.clientX - s.startX;
    const dy = e.clientY - s.startY;
    if (s.mode === 'move') {
      // Clamp with the SAME title-bar-reachability rule W4A's moveWindow
      // applies, then commit + zone-check the committed rect (so the preview
      // and the pointerup snap agree, e.g. a title dragged past the top).
      const next = clampDragRect(dragRect(s.origin, dx, dy), viewport);
      windowManager.moveWindow(win.id, next.x, next.y);
      setSnapPreview(snapOverlayRect(snapZoneFor(next, viewport), viewport));
    } else if (s.edge !== null) {
      windowManager.resizeWindow(win.id, resizeRect(s.origin, s.edge, dx, dy, minSize));
    }
  };

  const endDrag = (e: React.PointerEvent): void => {
    const s = dragRef.current;
    if (s === null || s.pointerId !== e.pointerId) return;
    if (s.mode === 'move') {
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
      onPointerCancel={endDrag}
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
        onDoubleClick={() => windowManager.toggleMaximize(win.id)}
        title="DRAG MOVE · DBLCLICK MAXIMIZE"
      >
        <span
          className={`min-w-0 flex-1 truncate font-mono text-[10px] font-bold uppercase tracking-[0.18em] ${
            active ? 'text-mcc-text' : 'text-mcc-dim'
          }`}
        >
          {win.title}
        </span>
        <div
          className="flex shrink-0 items-center gap-1"
          onPointerDown={(e) => e.stopPropagation()}
        >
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
        {Panel ? (
          <Suspense fallback={<div className="mcc-label p-2">LOADING PANEL…</div>}>
            <Panel className="h-full w-full" />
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
