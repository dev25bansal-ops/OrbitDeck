/**
 * W4B (2026-09-19): windowUiMath tests — drag deltas, all eight resize edges
 * (including min-size clamp anchoring), snap overlay rects, z-order helpers.
 */
import { describe, it, expect } from 'vitest';
import {
  cycleTileIndex,
  dragMoved,
  dragRect,
  isEditableOrActivatable,
  keymapFor,
  resizeRect,
  snapOverlayRect,
  clampDragRect,
  orderWindowsByZ,
  titleBarDblClickAction,
  topmostWindowId,
  type UiRect,
  type UiSize,
  type WmKeyAction,
  type WmKeyBinding,
  type WmKeyInput, isEditableTarget } from './windowUiMath';
// W59: the snap-preview/commit parity test compares the PURE preview against
// the store's REAL action, so it imports the kernel rather than a copy of it.
import { applySnap, emptyLayout, windowManager } from '../../state/windowManager';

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

// ── W59: the WM keymap (previously untested — the whole Ctrl+Alt layer) ─────

describe('keymapFor — every bound combination resolves', () => {
  const bind = (key: string, extra: Partial<WmKeyInput> = {}): WmKeyBinding | null =>
    keymapFor({ ctrlKey: true, altKey: true, shiftKey: false, key, ...extra });

  it('arrow keys bind the three snap zones, all targeting the focused window', () => {
    expect(bind('ArrowLeft')).toEqual({ action: 'snap-left', needsFocused: true });
    expect(bind('ArrowRight')).toEqual({ action: 'snap-right', needsFocused: true });
    // Ctrl+Alt+↑ is MAXIMIZE (the 'top' zone), not a vertical half — the same
    // mapping WindowManagerShell's SNAP_ACTION_ZONE table commits.
    expect(bind('ArrowUp')).toEqual({ action: 'snap-max', needsFocused: true });
  });

  it('digits 1-4 bind the four quarters in reading order (TL/TR/BL/BR)', () => {
    expect(bind('1')?.action).toBe('snap-tl');
    expect(bind('2')?.action).toBe('snap-tr');
    expect(bind('3')?.action).toBe('snap-bl');
    expect(bind('4')?.action).toBe('snap-br');
  });

  it('G/C/R bind the three tiling modes as DESKTOP-WIDE actions', () => {
    expect(bind('g')).toEqual({ action: 'tile-grid', needsFocused: false });
    expect(bind('c')).toEqual({ action: 'tile-columns', needsFocused: false });
    expect(bind('r')).toEqual({ action: 'tile-rows', needsFocused: false });
  });

  it('W closes and M minimizes the FOCUSED window', () => {
    expect(bind('w')).toEqual({ action: 'close', needsFocused: true });
    expect(bind('m')).toEqual({ action: 'minimize', needsFocused: true });
  });

  it('letters resolve case-insensitively (caps-lock, Shift+letter)', () => {
    // `e.key` for Shift+g is 'G', so a shifted letter must still bind — and
    // must not fall through to the browser as an unbound key.
    expect(keymapFor({ ctrlKey: true, altKey: true, shiftKey: true, key: 'G' })?.action).toBe(
      'tile-grid',
    );
    expect(bind('W')?.action).toBe('close');
    expect(bind('M')?.action).toBe('minimize');
  });

  it('Shift is TOLERATED on top of Ctrl+Alt (documented, not ignored)', () => {
    expect(bind('ArrowLeft', { shiftKey: true })).toEqual({
      action: 'snap-left',
      needsFocused: true,
    });
  });
});

describe('keymapFor — unbound combinations return null (the app keeps its keys)', () => {
  const unbound = (e: WmKeyInput): boolean => keymapFor(e) === null;

  it('every binding REQUIRES both Ctrl and Alt', () => {
    expect(unbound({ ctrlKey: false, altKey: true, shiftKey: false, key: 'w' })).toBe(true);
    expect(unbound({ ctrlKey: true, altKey: false, shiftKey: false, key: 'w' })).toBe(true);
    expect(unbound({ ctrlKey: false, altKey: false, shiftKey: false, key: 'ArrowLeft' })).toBe(
      true,
    );
  });

  it('a plain letter with no modifiers never binds', () => {
    // This is the property that lets the command console own its own keys:
    // 'w', 'c', 'r', 'm' are ordinary typing keys.
    for (const key of ['w', 'c', 'r', 'm', 'g']) {
      expect(unbound({ ctrlKey: false, altKey: false, shiftKey: false, key }), key).toBe(true);
    }
  });

  it('Ctrl+Alt with an UNBOUND key returns null', () => {
    for (const key of ['q', 'e', 'z', '5', '0', ' ', 'Enter', 'Escape', 'Tab', 'ArrowDown']) {
      expect(unbound({ ctrlKey: true, altKey: true, shiftKey: false, key }), key).toBe(true);
    }
  });

  it('ArrowDown is NOT a WM action — it is reserved for tablist navigation', () => {
    // MccWorkspace's tablist owns ArrowDown/Up; binding it here would let the
    // shell swallow the console-position roster's vertical navigation.
    expect(unbound({ ctrlKey: true, altKey: true, shiftKey: false, key: 'ArrowDown' })).toBe(true);
  });

  it('a multi-character key is never case-folded into a single-letter binding', () => {
    // The fold is `key.length === 1 ? lower : key` — 'F1' and 'ArrowLeft' must
    // survive intact or the switch's single-char cases would catch them.
    expect(unbound({ ctrlKey: true, altKey: true, shiftKey: false, key: 'F1' })).toBe(true);
    expect(unbound({ ctrlKey: true, altKey: true, shiftKey: false, key: 'Enter' })).toBe(true);
  });
});

describe('keymapFor — the shipped bindings agree with the HELP cheat-sheet and SNAP table', () => {
  it('every zone the SNAP_ACTION_ZONE table maps is reachable from the keyboard', () => {
    // WindowManagerShell dispatches keymapFor's action through
    // SNAP_ACTION_ZONE → snapToLayout. A binding with no zone entry would fall
    // through the switch's `default` and dispatch NOTHING while still eating
    // the keystroke (preventDefault already ran) — a silent no-op shortcut.
    const zones: Partial<Record<WmKeyAction, string>> = {
      'snap-left': 'left',
      'snap-right': 'right',
      'snap-max': 'top',
      'snap-tl': 'tl',
      'snap-tr': 'tr',
      'snap-bl': 'bl',
      'snap-br': 'br',
    };
    const reachable = new Set(
      ['ArrowLeft', 'ArrowRight', 'ArrowUp', '1', '2', '3', '4']
        .map((key) => keymapFor({ ctrlKey: true, altKey: true, shiftKey: false, key })?.action)
        .filter((a): a is WmKeyAction => a !== undefined),
    );
    for (const action of Object.keys(zones)) {
      expect(reachable, `${action} must be keyboard-reachable`).toContain(action);
    }
  });

  it('the binding set is exactly the 12 advertised shortcuts — no hidden actions', () => {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', '1', '2', '3', '4', 'g', 'c', 'r', 'w', 'm'];
    const actions = keys.map(
      (key) => keymapFor({ ctrlKey: true, altKey: true, shiftKey: false, key })?.action,
    );
    // 12 bindings, all distinct: a duplicated action would mean one advertised
    // shortcut silently does nothing.
    expect(new Set(actions).size).toBe(12);
    expect(actions.every((a) => a !== undefined)).toBe(true);
  });
});

// ── W59: preview/commit parity between windowUiMath and the store ───────────

describe('snapOverlayRect — mirrors the rect the store will actually commit', () => {
  /** Open one throwaway window and return its id, so applySnap has a target. */
  const seedOne = (): string =>
    windowManager.openWindow({
      panel: 'master-alarm',
      title: 'MASTER ALARM',
      rect: { x: 10, y: 10, w: 300, h: 200 },
    }).windowId;

  it('left/right/top previews equal applySnap committed rects, at several viewports', () => {
    // The frame shows snapOverlayRect WHILE dragging and then commits
    // applySnap(zone) on pointerup. If the two ever disagree, the operator is
    // shown one geometry and gets another — the preview stops being a promise.
    // This pins the PURE preview against the store's REAL kernel action rather
    // than against a transcription of it.
    const viewports = [
      { w: 1280, h: 800 },
      { w: 1920, h: 1080 },
      { w: 900, h: 700 },
      { w: 640, h: 480 }, // below 2×MIN_SNAP_W: the Math.max must win
    ];
    try {
      for (const vp of viewports) {
        // A fresh desk per viewport: applySnap carries forward `maximized` and
        // `restoreRect`, so re-running it on an already-snapped window would
        // compare the preview against a second-generation state.
        windowManager.reset();
        const id = seedOne();
        for (const zone of ['left', 'right', 'top'] as const) {
          const next = windowManager.getSnapshot();
          const laid = applySnap(
            { ...emptyLayout(), windows: next.windows, focusedId: next.focusedId },
            id,
            zone,
            vp,
          );
          expect(snapOverlayRect(zone, vp), `${zone} @ ${vp.w}x${vp.h}`).toEqual(
            laid.windows[0]!.rect,
          );
        }
      }
    } finally {
      windowManager.reset();
    }
  });

  it('a null zone shows no overlay (no snap armed)', () => {
    expect(snapOverlayRect(null, { w: 1280, h: 800 })).toBeNull();
  });

  it('the right half starts exactly where the viewport ends minus the snapped width', () => {
    const vp = { w: 1440, h: 900 };
    const r = snapOverlayRect('right', vp)!;
    expect(r.x + r.w).toBe(vp.w);
    const l = snapOverlayRect('left', vp)!;
    expect(l.x).toBe(0);
    expect(r.w).toBe(l.w);
  });

  it('a viewport narrower than 2×MIN_SNAP_W still yields a usable MIN_SNAP_W preview', () => {
    // Math.max(MIN_SNAP_W, half - gutter): the preview must never promise a
    // window narrower than the store's own minimum resize size.
    const narrow = snapOverlayRect('left', { w: 300, h: 500 })!;
    expect(narrow.w).toBe(280);
  });
});

// ── F2/F6 (MCC review, HEAD 27407bf0): the shared "keystroke is the FOCUSED
// element's to consume" predicate ──────────────────────────────────────────
//
// The replay bar guarded only INPUT/TEXTAREA/SELECT/contentEditable, so a
// focused button could not be activated with Space (the bar preventDefault'd
// it and toggled the transport instead) and a tablist's ←/→ double-acted as a
// replay seek. WindowManagerShell guarded only INPUT/TEXTAREA/contentEditable
// (K3-61), so Ctrl+Alt+W/M/G fired from inside a <select>.
//
// The rule is one predicate: an element that NATIVELY consumes the keystroke
// — form fields, editable regions, and anything activatable (real buttons,
// [role=button], tabs, links, summaries) — exempts the app-level handler.
describe('isEditableOrActivatable — the shared shortcut-exclusion predicate', () => {
  const el = (html: string): HTMLElement => {
    const host = document.createElement('div');
    host.innerHTML = html;
    const first = host.firstElementChild;
    if (!(first instanceof HTMLElement)) throw new Error(`fixture broken: ${html}`);
    return first;
  };

  it('form fields and contentEditable are excluded (the 4-tag rule, K3-61)', () => {
    expect(isEditableOrActivatable(el('<input />'))).toBe(true);
    expect(isEditableOrActivatable(el('<textarea></textarea>'))).toBe(true);
    expect(isEditableOrActivatable(el('<select><option>1</option></select>'))).toBe(true);
    expect(isEditableOrActivatable(el('<div contenteditable="true"></div>'))).toBe(true);
  });

  it('natively activatable elements are excluded (F2: Space must stay theirs)', () => {
    expect(isEditableOrActivatable(el('<button type="button">ACK</button>'))).toBe(true);
    expect(isEditableOrActivatable(el('<a href="#x">link</a>'))).toBe(true);
    expect(isEditableOrActivatable(el('<summary>more</summary>'))).toBe(true);
  });

  it('ARIA-activatable elements are excluded: [role=button] and tabs', () => {
    expect(isEditableOrActivatable(el('<div role="button" tabindex="0"></div>'))).toBe(true);
    expect(isEditableOrActivatable(el('<div role="tab" tabindex="0"></div>'))).toBe(true);
    // A dispatch count inside a role=tablist is focusable and OWNs the arrows.
    expect(isEditableOrActivatable(el('<div role="tablist" tabindex="0"></div>'))).toBe(true);
  });

  it('a node nested inside an activatable ancestor is excluded via closest()', () => {
    const host = document.createElement('div');
    host.innerHTML = '<button type="button"><span id="inner">ACK</span></button>';
    const inner = host.querySelector('#inner');
    expect(inner instanceof HTMLElement).toBe(true);
    expect(isEditableOrActivatable(inner as HTMLElement)).toBe(true);
  });

  it('plain containers, body, and null stay unexcluded (shortcuts must still fire)', () => {
    expect(isEditableOrActivatable(el('<div>plain</div>'))).toBe(false);
    expect(isEditableOrActivatable(document.body)).toBe(false);
    expect(isEditableOrActivatable(null)).toBe(false);
    expect(isEditableOrActivatable(undefined)).toBe(false);
    // A disabled input is still a form field: it does not consume the key, but
    // the shortcut conservatism is deliberate — do not "improve" this to false.
    expect(isEditableOrActivatable(el('<input disabled />'))).toBe(true);
  });
});

/**
 * R-HK-4 (regression re-review): the split. Space/Enter keep the full
 * activatable exemption (F2); chords and plain letters are editable-only —
 * otherwise every MCC shortcut goes dead on the focused button a click leaves
 * behind ('click SPLIT, press Ctrl+Alt+G -> nothing').
 */
describe('isEditableTarget — the chord/letter guard (R-HK-4)', () => {
  const el = (html: string): HTMLElement => {
    const host = document.createElement('div');
    host.innerHTML = html;
    return host.firstElementChild as HTMLElement;
  };

  it('a focused button does NOT own chords (was: whole activatable set exempt)', () => {
    expect(isEditableTarget(el('<button>ACK</button>'))).toBe(false);
    expect(isEditableTarget(el('<a href="#">link</a>'))).toBe(false);
    expect(isEditableTarget(el('<div role="tab">tab</div>'))).toBe(false);
  });

  it('editable targets still own EVERY key', () => {
    expect(isEditableTarget(el('<input />'))).toBe(true);
    expect(isEditableTarget(el('<textarea></textarea>'))).toBe(true);
    expect(isEditableTarget(el('<select></select>'))).toBe(true);
    expect(isEditableTarget(el('<div contenteditable="true">x</div>'))).toBe(true);
  });

  it('nested nodes resolve through closest(), and non-elements are never exempt', () => {
    const btn = el('<button><span class="inner">x</span></button>');
    const inner = btn.querySelector('.inner')!;
    expect(isEditableTarget(inner)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(window)).toBe(false);
  });

  it('the full predicate still exempts buttons for the Space/Enter path (F2 control)', () => {
    expect(isEditableOrActivatable(el('<button>ACK</button>'))).toBe(true);
    expect(isEditableOrActivatable(el('<input />'))).toBe(true);
  });
});
