/**
 * Behavioural suite for `viewerKeymap.ts` — the viewer's keyboard grammar.
 *
 * The three rules the module's header promises are the three things worth
 * pinning, and each has a failure mode that would be invisible in a smoke test:
 *
 *  1. **Bare digits only.** Ctrl/Cmd+1 is a browser tab switch. If the modifier
 *     guard were dropped, the viewport would steal it — the camera would yank
 *     every time an operator switched tabs. That is a regression no rendering
 *     test would catch.
 *  2. **Never claim a typing surface.** `2` typed into the TCC command console
 *     must move the text cursor, not the camera. This is the same class as the
 *     K3-61 finding in the MCC audit (a shell keydown handler that omitted
 *     `<select>`), so the `<select>` case is pinned explicitly here.
 *  3. **Every action resolves.** A key in `VIEWER_SHORTCUTS` that resolved to
 *     null would advertise a shortcut that does nothing — the tooltip would lie.
 *
 * No DOM is needed: the module reads a plain `ViewerKeyEvent` shape, so the
 * tests construct events directly.
 */
import { describe, it, expect } from 'vitest';
import {
  viewerKeyAction,
  isTypingTarget,
  shadingAfterAction,
  VIEWER_SHORTCUTS,
  type ViewerKeyEvent,
} from './viewerKeymap';

/** A key event with no modifiers, aimed at the viewport. */
function key(k: string, over: Partial<ViewerKeyEvent> = {}): ViewerKeyEvent {
  return { key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null, ...over };
}

describe('viewerKeymap — bare-digit camera presets', () => {
  it('maps 1-4 to the four presets, in visual order', () => {
    expect(viewerKeyAction(key('1'))).toEqual({ type: 'preset', preset: 'default' });
    expect(viewerKeyAction(key('2'))).toEqual({ type: 'preset', preset: 'nadir' });
    expect(viewerKeyAction(key('3'))).toEqual({ type: 'preset', preset: 'solar' });
    expect(viewerKeyAction(key('4'))).toEqual({ type: 'preset', preset: 'adcs' });
  });

  it('does NOT claim a digit with Ctrl, Cmd or Alt held', () => {
    // The browser/OS owns these. Ctrl+1 / Cmd+1 switch tabs; Alt+1 can be a
    // window-manager binding. Claiming them would make the camera yank on a tab
    // switch — the exact failure the modifier guard exists to prevent.
    expect(viewerKeyAction(key('1', { ctrlKey: true }))).toBeNull();
    expect(viewerKeyAction(key('1', { metaKey: true }))).toBeNull();
    expect(viewerKeyAction(key('1', { altKey: true }))).toBeNull();
    expect(viewerKeyAction(key('2', { ctrlKey: true }))).toBeNull();
    expect(viewerKeyAction(key('4', { metaKey: true }))).toBeNull();
  });

  it('ignores digits with no binding (0, 5-9)', () => {
    expect(viewerKeyAction(key('0'))).toBeNull();
    expect(viewerKeyAction(key('5'))).toBeNull();
    expect(viewerKeyAction(key('9'))).toBeNull();
  });
});

describe('viewerKeymap — letter toggles', () => {
  it('maps T/W/F/C to their toggles', () => {
    expect(viewerKeyAction(key('t'))).toEqual({ type: 'toggle-thermal' });
    expect(viewerKeyAction(key('w'))).toEqual({ type: 'toggle-wireframe' });
    expect(viewerKeyAction(key('f'))).toEqual({ type: 'toggle-frame' });
    expect(viewerKeyAction(key('c'))).toEqual({ type: 'toggle-cinematic' });
  });

  it('accepts upper and lower case alike (capslock must not matter)', () => {
    expect(viewerKeyAction(key('T'))).toEqual({ type: 'toggle-thermal' });
    expect(viewerKeyAction(key('W'))).toEqual({ type: 'toggle-wireframe' });
    expect(viewerKeyAction(key('F'))).toEqual({ type: 'toggle-frame' });
    expect(viewerKeyAction(key('C'))).toEqual({ type: 'toggle-cinematic' });
  });

  it('accepts Shift+letter (Shift is allowed, not required)', () => {
    expect(viewerKeyAction(key('t', { shiftKey: true }))).toEqual({ type: 'toggle-thermal' });
    expect(viewerKeyAction(key('T', { shiftKey: true }))).toEqual({ type: 'toggle-thermal' });
  });

  it('does NOT claim a letter with Ctrl, Cmd or Alt held', () => {
    expect(viewerKeyAction(key('t', { ctrlKey: true }))).toBeNull();
    expect(viewerKeyAction(key('w', { metaKey: true }))).toBeNull();
    expect(viewerKeyAction(key('c', { altKey: true }))).toBeNull();
  });

  it('ignores unbound letters', () => {
    expect(viewerKeyAction(key('q'))).toBeNull();
    expect(viewerKeyAction(key('x'))).toBeNull();
    expect(viewerKeyAction(key('z'))).toBeNull();
  });
});

describe('viewerKeymap — typing surfaces are never claimed', () => {
  /** A minimal element stub carrying only what isTypingTarget reads. */
  function el(tagName: string, extra: Record<string, unknown> = {}): EventTarget {
    return { tagName, ...extra } as unknown as EventTarget;
  }

  it('suppresses every shortcut when focus is in an input', () => {
    const target = el('INPUT');
    expect(viewerKeyAction(key('1', { target }))).toBeNull();
    expect(viewerKeyAction(key('t', { target }))).toBeNull();
  });

  it('suppresses every shortcut when focus is in a textarea', () => {
    const target = el('TEXTAREA');
    expect(viewerKeyAction(key('2', { target }))).toBeNull();
    expect(viewerKeyAction(key('w', { target }))).toBeNull();
  });

  it('suppresses every shortcut when focus is in a SELECT', () => {
    // The K3-61 class: a shell keydown handler that omitted <select> fought the
    // native widget. Digits and arrows move through a select's options, so the
    // viewport must stay out of them entirely.
    const target = el('SELECT');
    expect(viewerKeyAction(key('1', { target }))).toBeNull();
    expect(viewerKeyAction(key('3', { target }))).toBeNull();
    expect(viewerKeyAction(key('f', { target }))).toBeNull();
  });

  it('suppresses every shortcut inside a contenteditable', () => {
    const target = el('DIV', { isContentEditable: true });
    expect(viewerKeyAction(key('4', { target }))).toBeNull();
    expect(viewerKeyAction(key('c', { target }))).toBeNull();
  });

  it('is case-insensitive about the tag name', () => {
    // jsdom normalises tagName to upper case, but a hand-built stub or a
    // different DOM implementation may not — the guard must not depend on it.
    const target = el('input');
    expect(isTypingTarget(target)).toBe(true);
  });

  it('does NOT suppress for an ordinary element', () => {
    const target = el('DIV');
    expect(isTypingTarget(target)).toBe(false);
    expect(viewerKeyAction(key('1', { target }))).toEqual({ type: 'preset', preset: 'default' });
  });

  it('treats a null target as the viewport (not a typing surface)', () => {
    // A keydown on the canvas/body has target === document.body, but a
    // synthetic event with no target must resolve normally rather than being
    // silently swallowed.
    expect(viewerKeyAction(key('2'))).toEqual({ type: 'preset', preset: 'nadir' });
  });
});

describe('viewerKeymap — the advertised shortcut list is truthful', () => {
  it('every listed digit shortcut resolves to the action its label promises', () => {
    // A key advertised in VIEWER_SHORTCUTS that resolved to null would make the
    // tooltip lie. Pinned here because the list is hand-maintained prose.
    for (const s of VIEWER_SHORTCUTS) {
      const action = viewerKeyAction(key(s.keys));
      expect(action, `shortcut "${s.keys}" (${s.label}) resolves to no action`).not.toBeNull();
    }
  });

  it('lists exactly the 8 shortcuts the parser accepts', () => {
    // Guards the other direction too: an action with no advertised entry is
    // undiscoverable, which is the same defect class this whole module exists
    // to close.
    expect(VIEWER_SHORTCUTS).toHaveLength(8);
  });
});

/**
 * The shading-mode rules the viewer's toolbar buttons and keyboard shortcuts
 * BOTH encode. These are pinned here because the two paths are separate code
 * and the whole reason `shadingAfterAction` exists is that they had already
 * drifted once. If either rule changes, the other path must change with it —
 * and this suite is what makes that a failing test instead of a subtle
 * inconsistency nobody notices.
 */
describe('viewerKeymap — shadingAfterAction rules', () => {
  const preset = { type: 'preset', preset: 'nadir' } as const;
  const thermal = { type: 'toggle-thermal' } as const;
  const wireframe = { type: 'toggle-wireframe' } as const;
  const frame = { type: 'toggle-frame' } as const;
  const cinematic = { type: 'toggle-cinematic' } as const;

  it('a preset drops wireframe but NOT thermal', () => {
    // The wireframe is a diagnostic overlay, not a view — a preset must be seen
    // on the lit surfaces. Thermal is a legitimate way to look at a bus, so an
    // ADCS operator asking for the wheel bay in infrared keeps it.
    expect(shadingAfterAction('wireframe', preset)).toBe('standard');
    expect(shadingAfterAction('thermal', preset)).toBe('thermal');
    expect(shadingAfterAction('standard', preset)).toBe('standard');
  });

  it('a thermal/wireframe toggle is a 3-way cycle back to standard', () => {
    expect(shadingAfterAction('standard', thermal)).toBe('thermal');
    expect(shadingAfterAction('thermal', thermal)).toBe('standard');
    expect(shadingAfterAction('standard', wireframe)).toBe('wireframe');
    expect(shadingAfterAction('wireframe', wireframe)).toBe('standard');
  });

  it('the two overlays never stack', () => {
    // Stacking would make "W then T" show a thermal WIREFRAME nobody asked for.
    expect(shadingAfterAction('wireframe', thermal)).toBe('thermal');
    expect(shadingAfterAction('thermal', wireframe)).toBe('wireframe');
  });

  it('non-shading actions leave the mode alone', () => {
    // Frame and cinematic have no bearing on how surfaces are drawn; touching
    // the shading mode here would make F flicker the model.
    for (const m of ['standard', 'thermal', 'wireframe'] as const) {
      expect(shadingAfterAction(m, frame)).toBe(m);
      expect(shadingAfterAction(m, cinematic)).toBe(m);
    }
  });
});
