/**
 * W59 (2026-10-05): flyoutFocus suite — the Tab trap shared by the SPLIT,
 * START-menu, HELP and MOVE-to-desk flyouts.
 *
 * These are pure DOM helpers over a container element (no React), so this
 * suite renders markup directly into document.body and drives
 * document.activeElement by hand. What it pins is the contract callers depend
 * on:
 *  - Tab WRAPS inside the flyout and never escapes it (the trap);
 *  - the reverse direction wraps the other way (Shift+Tab);
 *  - focus entering from OUTSIDE (idx === -1) lands on the correct end;
 *  - a flyout with no focusables reports null so the caller can decide
 *    (K3-30: the HELP cheat sheet holds focus on its trigger rather than
 *    letting the browser tab away from an open panel).
 *
 * House gate policy: plain DOM assertions, zero jest-dom matchers.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  FLYOUT_FOCUSABLE,
  getFlyoutFocusables,
  nextFlyoutFocus,
} from './flyoutFocus';

let container: HTMLDivElement | null = null;

/** Mount a flyout-shaped container holding `inner` and return it. */
const mountFlyout = (inner: string): HTMLDivElement => {
  const el = document.createElement('div');
  el.innerHTML = inner;
  document.body.appendChild(el);
  container = el;
  return el;
};

afterEach(() => {
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

const FIVE = `
  <button id="b0">zero</button>
  <button id="b1">one</button>
  <button id="b2">two</button>
  <button id="b3">three</button>
  <button id="b4">four</button>
`;

describe('getFlyoutFocusables — DOM order and selector contract', () => {
  it('returns every tab-reachable control in DOM order', () => {
    const el = mountFlyout(FIVE);
    expect(getFlyoutFocusables(el).map((n) => n.id)).toEqual([
      'b0',
      'b1',
      'b2',
      'b3',
      'b4',
    ]);
  });

  it('null container yields [] (caller passes a ref that is not mounted yet)', () => {
    expect(getFlyoutFocusables(null)).toEqual([]);
  });

  it('an empty container yields []', () => {
    expect(getFlyoutFocusables(mountFlyout('<span>static cheat sheet</span>'))).toEqual([]);
  });

  it('excludes DISABLED controls — a disabled button is not tab-reachable', () => {
    const el = mountFlyout(`
      <button id="on">on</button>
      <button id="off" disabled>off</button>
      <input id="in" disabled />
      <input id="live" />
      <button id="tail">tail</button>
    `);
    expect(getFlyoutFocusables(el).map((n) => n.id)).toEqual(['on', 'live', 'tail']);
  });

  it('the [tabindex]:not([tabindex="-1"]) clause is INERT for native controls', () => {
    // CHARACTERIZATION, not endorsement. The selector is a UNION, and
    // `button:not([disabled])` matches a tabindex="-1" button regardless of the
    // later clause — so a programmatically-focusable control inside a flyout IS
    // treated as tab-reachable. `[tabindex]:not([tabindex="-1"])` only does work
    // for non-native elements (a <div tabindex="0"> wrapper).
    //
    // This is not a live bug: no flyout container renders one today. It is the
    // exact hazard CommandConsole.tsx:637 documents for its own combobox (a
    // natively-focusable <button role="option" tabIndex={-1}>), where Tab
    // walking into the list broke the aria-activedescendant contract. Pinned
    // here so that if a flyout ever grows such a control, this test is the
    // signal that the trap's scope changed — and whoever changes the selector
    // must update this expectation deliberately.
    const el = mountFlyout(`
      <button id="minus1" tabindex="-1">programmatic only</button>
      <button id="zero" tabindex="0">natural</button>
    `);
    expect(getFlyoutFocusables(el).map((n) => n.id)).toEqual(['minus1', 'zero']);
  });

  it('a non-native focusable element IS filtered by the [tabindex] clause', () => {
    const el = mountFlyout(`
      <div id="wrapperMinus" tabindex="-1">wrapper</div>
      <div id="wrapperZero" tabindex="0">wrapper</div>
      <div id="wrapperPlus" tabindex="1">wrapper</div>
    `);
    expect(getFlyoutFocusables(el).map((n) => n.id)).toEqual([
      'wrapperZero',
      'wrapperPlus',
    ]);
  });

  it('matches links, selects and textareas as well as buttons', () => {
    const el = mountFlyout(`
      <a id="a" href="#x">link</a>
      <select id="s"><option>o</option></select>
      <textarea id="t"></textarea>
    `);
    expect(getFlyoutFocusables(el).map((n) => n.id)).toEqual(['a', 's', 't']);
  });

  it('does NOT descend into a nested container boundary — it takes the whole subtree', () => {
    // nextFlyoutFocus is handed ONE container; nesting must not truncate the
    // walk, or a flyout that wrapped its buttons in a <div> would trap Tab.
    const el = mountFlyout(`
      <div class="row">
        <button id="n0">a</button>
        <div class="inner"><button id="n1">b</button></div>
        <button id="n2">c</button>
      </div>
    `);
    expect(getFlyoutFocusables(el).map((n) => n.id)).toEqual(['n0', 'n1', 'n2']);
  });

  it('the exported selector is the single source of truth for what counts', () => {
    expect(FLYOUT_FOCUSABLE).toContain('button:not([disabled])');
    expect(FLYOUT_FOCUSABLE).toContain('[tabindex]:not([tabindex="-1"])');
  });
});

describe('nextFlyoutFocus — forward Tab wraps and never escapes', () => {
  it('advances one item at a time', () => {
    const el = mountFlyout(FIVE);
    (document.getElementById('b0') as HTMLElement).focus();
    expect(nextFlyoutFocus(el, true)?.id).toBe('b1');
    (document.getElementById('b1') as HTMLElement).focus();
    expect(nextFlyoutFocus(el, true)?.id).toBe('b2');
  });

  it('wraps from the LAST item to the FIRST (the trap)', () => {
    const el = mountFlyout(FIVE);
    (document.getElementById('b4') as HTMLElement).focus();
    expect(nextFlyoutFocus(el, true)?.id).toBe('b0');
  });

  it('entering from outside focus lands on the FIRST item', () => {
    const el = mountFlyout(FIVE);
    (document.body as HTMLElement).focus();
    expect(nextFlyoutFocus(el, true)?.id).toBe('b0');
  });

  it('never returns an element outside the container, over a full lap', () => {
    const el = mountFlyout(FIVE);
    (document.getElementById('b0') as HTMLElement).focus();
    const seen: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const next = nextFlyoutFocus(el, true);
      expect(next).not.toBeNull();
      expect(el.contains(next!)).toBe(true);
      next!.focus();
      seen.push(next!.id);
    }
    // Five items, two full laps, no escape.
    expect(seen).toEqual(['b1', 'b2', 'b3', 'b4', 'b0', 'b1', 'b2', 'b3', 'b4', 'b0']);
  });
});

describe('nextFlyoutFocus — reverse Tab wraps the other way', () => {
  it('steps backward one item at a time', () => {
    const el = mountFlyout(FIVE);
    (document.getElementById('b2') as HTMLElement).focus();
    expect(nextFlyoutFocus(el, false)?.id).toBe('b1');
  });

  it('wraps from the FIRST item to the LAST', () => {
    const el = mountFlyout(FIVE);
    (document.getElementById('b0') as HTMLElement).focus();
    expect(nextFlyoutFocus(el, false)?.id).toBe('b4');
  });

  it('entering from outside focus lands on the LAST item', () => {
    const el = mountFlyout(FIVE);
    (document.body as HTMLElement).focus();
    expect(nextFlyoutFocus(el, false)?.id).toBe('b4');
  });
});

describe('nextFlyoutFocus — the zero-focusable flyout (K3-30)', () => {
  it('returns null for the HELP-style static flyout so the caller can hold focus', () => {
    const el = mountFlyout(`
      <span>CTRL+ALT+← / →</span><span>SNAP LEFT / RIGHT HALF</span>
    `);
    expect(nextFlyoutFocus(el, true)).toBeNull();
    expect(nextFlyoutFocus(el, false)).toBeNull();
  });

  it('returns null for a null container (no trap to offer)', () => {
    expect(nextFlyoutFocus(null, true)).toBeNull();
    expect(nextFlyoutFocus(null, false)).toBeNull();
  });

  it('a single-item flyout traps Tab on that one item in BOTH directions', () => {
    const el = mountFlyout('<button id="only">only</button>');
    const only = document.getElementById('only') as HTMLElement;
    only.focus();
    expect(nextFlyoutFocus(el, true)).toBe(only);
    expect(nextFlyoutFocus(el, false)).toBe(only);
  });
});

describe('nextFlyoutFocus — focus on a node that is not in the list', () => {
  it('treats a disabled node holding focus as "outside" and re-enters at the end', () => {
    // A control can be disabled WHILE it holds focus (the MOVE popover disables
    // the current desk's button). It is then absent from the focusable list, so
    // indexOf is -1 — Tab must still land INSIDE the flyout, not hand the
    // keystroke back to the browser.
    const el = mountFlyout(`
      <button id="cur" disabled>MAIN (current)</button>
      <button id="alt">REDUNDANT</button>
    `);
    (document.getElementById('cur') as HTMLElement).focus();
    expect(nextFlyoutFocus(el, true)?.id).toBe('alt');
    expect(nextFlyoutFocus(el, false)?.id).toBe('alt');
  });

  it('ignores a focusable node that lives OUTSIDE the container', () => {
    const el = mountFlyout('<button id="inside">inside</button>');
    const outside = document.createElement('button');
    outside.id = 'outside';
    document.body.appendChild(outside);
    outside.focus();
    expect(nextFlyoutFocus(el, true)?.id).toBe('inside');
    outside.remove();
  });
});