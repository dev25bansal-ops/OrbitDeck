/**
 * Viewer keyboard shortcuts — the PURE keymap behind Satellite3DViewerR3F's
 * number-key camera presets and view toggles.
 *
 * WHY THIS EXISTS. The viewport's camera presets, thermal shading, wireframe,
 * frame mode and cinematic dolly were mouse-only. On a mission-control console
 * that is an ergonomic gap: an operator working an ADCS procedure switches
 * between Free/Nadir/Solar/ADCS views constantly and should not have to break
 * the keyboard to do it. The MCC window mode already ships a keymap
 * (`windowUiMath.ts` `keymapFor`), so this mirrors that precedent rather than
 * inventing a second convention.
 *
 * PURE by construction: no DOM, no React, no side effects. The caller maps a
 * `KeyboardEvent`'s `key` + modifiers onto an action and dispatches it. That
 * keeps the whole grammar unit-testable without a real keyboard, and keeps the
 * React component a thin dispatcher (the pattern the repo uses for
 * `voiceLoopLogic.ts`, `commandConsoleLogic.ts`, `launchSequence.ts`).
 *
 * DESIGN RULES (deliberate, and pinned by tests):
 *  1. **Bare digits only.** `1`-`4` are the presets. No modifier may be held —
 *    Ctrl/Cmd/1 is a browser tab switch and Alt+1 can be a window manager
 *    binding, so a modified digit must NEVER be claimed. `event.ctrlKey ||
 *    event.metaKey || event.altKey` disqualifies the event entirely.
 *  2. **Never claim a typing surface.** If focus is in an input, textarea,
 *    select or contenteditable, EVERY shortcut is suppressed — otherwise `2`
 *    typed into the TCC command console would yank the camera. This is the same
 *    guard `WindowManagerShell` uses (and the K3-61 finding recorded in the MCC
 *    audit about `<select>` being omitted).
 *  3. **Distinct, memorable letters.** T thermal, W wireframe, F frame,
 *    C cinematic. Shift is allowed for these (it avoids browser conflicts) but
 *    not required, so both `t` and `T` work — an operator should not have to
 *    think about capslock.
 */

/** Everything the viewer can do from the keyboard. */
export type ViewerKeyAction =
  | { type: 'preset'; preset: 'default' | 'nadir' | 'solar' | 'adcs' }
  | { type: 'toggle-thermal' }
  | { type: 'toggle-wireframe' }
  | { type: 'toggle-frame' }
  | { type: 'toggle-cinematic' };

/** Element tags whose keystrokes must never trigger a viewer shortcut. */
const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * True when the event came from a surface where the user is typing.
 *
 * Checks `event.target` for the three typing tags plus `isContentEditable`.
 * A `select` is included because arrow keys and digits move through its
 * options — claiming `2` there would fight the native widget.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (typeof el.tagName === 'string' && TYPING_TAGS.has(el.tagName.toUpperCase())) {
    return true;
  }
  return el.isContentEditable === true;
}

/** The shape of the fields this module reads off a KeyboardEvent. */
export interface ViewerKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
}

/**
 * Bare-digit preset keys. `1` is Free (the "reset" view) so the numbering runs
 * left-to-right across the segmented control, matching the visual order.
 */
const PRESET_KEYS: Record<string, ViewerKeyAction> = {
  '1': { type: 'preset', preset: 'default' },
  '2': { type: 'preset', preset: 'nadir' },
  '3': { type: 'preset', preset: 'solar' },
  '4': { type: 'preset', preset: 'adcs' },
};

/** Letter toggles, matched case-insensitively. */
const TOGGLE_KEYS: Record<string, ViewerKeyAction> = {
  t: { type: 'toggle-thermal' },
  w: { type: 'toggle-wireframe' },
  f: { type: 'toggle-frame' },
  c: { type: 'toggle-cinematic' },
};

/**
 * Resolve one keyboard event to a viewer action, or null when it is not ours.
 *
 * `null` is the common case (any other key) and is deliberately cheap: the
 * typing-target check runs first because it is the one that must never be
 * bypassed, then the modifier guard, then the two small lookups.
 */
export function viewerKeyAction(event: ViewerKeyEvent): ViewerKeyAction | null {
  // 1. Never claim a typing surface.
  if (isTypingTarget(event.target)) return null;

  // 2. Bare digits only. A held Ctrl/Cmd/Alt means the keystroke belongs to
  //    the browser or OS, not to the viewport.
  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    const preset = PRESET_KEYS[event.key];
    if (preset) return preset;
  }

  // 3. Letter toggles. Shift is allowed (not required) so `t` and `T` both work.
  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    const toggle = TOGGLE_KEYS[event.key.toLowerCase()];
    if (toggle) return toggle;
  }

  return null;
}

/** Human-readable shortcut list, for the toolbar tooltip / help overlay. */
export const VIEWER_SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: '1', label: 'Free orbit view' },
  { keys: '2', label: 'Nadir Earth-facing view' },
  { keys: '3', label: 'Solar array view' },
  { keys: '4', label: 'ADCS wheel view' },
  { keys: 'T', label: 'Toggle thermal infrared shading' },
  { keys: 'W', label: 'Toggle wireframe' },
  { keys: 'F', label: 'Toggle LVLH / ECI frame' },
  { keys: 'C', label: 'Play cinematic dolly' },
];

/**
 * The viewer's three shading modes. Declared here (rather than imported from
 * the component) so this module stays free of React/three imports and remains
 * a pure, dependency-free unit — the same reason `ViewShading` is re-declared
 * in the component rather than imported from here.
 */
export type ViewerShading = 'standard' | 'thermal' | 'wireframe';

/**
 * Resolve the shading mode an action should produce.
 *
 * WHY THIS IS NOT INLINE. Four toolbar buttons and three keyboard toggles all
 * encode the same two rules, and both were previously spelled out by hand at
 * every call site — which is exactly how the two drift apart:
 *
 *  1. **A preset implies the lit surfaces.** The wireframe is a diagnostic
 *     overlay, not a view. Selecting Nadir while a wire mesh is up would show
 *     the operator the preset *through* the mesh, so a preset drops wireframe
 *     back to standard. It does NOT drop thermal — thermal is a legitimate way
 *     to look at a bus, and an ADCS operator may well want the wheel bay in
 *     infrared.
 *  2. **A toggle is a 3-way cycle to standard.** `thermal` and `wireframe` are
 *     mutually exclusive overlays on `standard`; asking for one while the other
 *     is up replaces it rather than stacking (stacking would make `W` then `T`
 *     show a thermal wireframe nobody asked for). Re-pressing the active mode
 *     returns to `standard`.
 *
 * Returns `current` unchanged for a non-shading action.
 */
export function shadingAfterAction(
  current: ViewerShading,
  action: ViewerKeyAction,
): ViewerShading {
  switch (action.type) {
    case 'preset':
      return current === 'wireframe' ? 'standard' : current;
    case 'toggle-thermal':
      return current === 'thermal' ? 'standard' : 'thermal';
    case 'toggle-wireframe':
      return current === 'wireframe' ? 'standard' : 'wireframe';
    default:
      return current;
  }
}

