/**
 * typingTarget.test.ts — the shared "is the operator typing?" rule.
 *
 * WHY THIS EXISTS (K3-61). Five global keyboard handlers need the same answer,
 * and until now each one re-typed it. Two copies listed only INPUT/TEXTAREA and
 * left SELECT out, so while focus sat in a <select> `Ctrl+Alt+W` closed a window
 * and `Shift+V` opened a hot mic — the keystroke was taken away from a widget
 * that was using it. The fix is one definition plus a scan that fails when a
 * handler starts re-typing the list again.
 *
 * House rules (repo-wide, see mccReactHygiene.test.tsx for the reasoning):
 * every regex scan here is first PROVEN to match on a synthetic pre-fix string,
 * because a pattern that silently stopped matching turns a green run into a
 * tautology.
 */
import { describe, expect, it } from 'vitest';
import { isTypingTarget } from './typingTarget';
import { isTypingTarget as reExported } from '../components/3d/viewerKeymap';

/** A minimal element stub carrying only what the guard reads. */
const el = (tagName: string, extra: Record<string, unknown> = {}): EventTarget =>
  ({ tagName, ...extra }) as unknown as EventTarget;

describe('isTypingTarget — the surfaces that keep their keystrokes', () => {
  it('covers all three form tags and contenteditable', () => {
    expect(isTypingTarget(el('INPUT'))).toBe(true);
    expect(isTypingTarget(el('TEXTAREA'))).toBe(true);
    // The K3-61 tag. Arrow keys and digits move through a select's options, so
    // a shortcut claimed here fights the native widget.
    expect(isTypingTarget(el('SELECT'))).toBe(true);
    expect(isTypingTarget(el('DIV', { isContentEditable: true }))).toBe(true);
  });

  it('is case-insensitive on the tag', () => {
    // jsdom reports uppercase; hand-made events in these tests do not have to.
    expect(isTypingTarget(el('select'))).toBe(true);
    expect(isTypingTarget(el('Input'))).toBe(true);
  });

  it('leaves ordinary elements to the shortcut', () => {
    expect(isTypingTarget(el('DIV'))).toBe(false);
    expect(isTypingTarget(el('BUTTON'))).toBe(false);
    // contenteditable=false is the explicit non-typing case, not a missing field.
    expect(isTypingTarget(el('DIV', { isContentEditable: false }))).toBe(false);
  });

  it('treats a missing or exotic target as "not typing"', () => {
    // The safe direction: a window-level keydown with no real target still
    // reaches the operator's shortcut.
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(undefined as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget('window' as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget({} as EventTarget)).toBe(false);
  });

  it('is the ONE rule — viewerKeymap re-exports this same function', () => {
    // Import identity, not "both return true": two definitions that agree today
    // can drift tomorrow, and the drift is the bug this file exists to prevent.
    expect(reExported).toBe(isTypingTarget);
  });
});

// ── anti-drift scan ──────────────────────────────────────────────────────────

const rawFiles = import.meta.glob(
  ['../components/**/*.ts', '../components/**/*.tsx', '../hooks/**/*.{ts,tsx}', '../services/**/*.{ts,tsx}', '../state/**/*.{ts,tsx}'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;

const SOURCES = Object.entries(rawFiles).filter(
  // Tests legitimately hand-build stub targets; only shipped code is scanned.
  ([key]) => !/\.test\.(ts|tsx|js|jsx)$/.test(key),
);

/** Hand-rolled copies of the tag list: `x.tagName === 'INPUT'` and friends. */
const HAND_ROLLED_TAG_RE = /\.tagName\s*(?:===?|!==?)\s*['"](INPUT|TEXTAREA|SELECT)['"]/i;

describe('no global key handler re-types the typing-tag list', () => {
  it('the scan itself works (anti-vacuity)', () => {
    // Red-on-revert proof for the PATTERN: the pre-fix guard text must match.
    // Without this, a typo in the regex makes the next test unconditionally green.
    const preFixCopy =
      "if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;";
    expect(HAND_ROLLED_TAG_RE.test(preFixCopy)).toBe(true);
    expect(HAND_ROLLED_TAG_RE.test("if (el?.tagName === 'SELECT') {")).toBe(true);
    // A look-alike that is NOT a tag comparison must not match, or the scan
    // would fire on ordinary code and get relaxed into nothing.
    expect(HAND_ROLLED_TAG_RE.test("el.value === 'SELECT'")).toBe(false);
  });

  it('shipped sources carry zero hand-rolled tag comparisons', () => {
    const offenders: string[] = [];
    for (const [key, src] of SOURCES) {
      // Strip comment-only lines: the fix notes quote the old buggy text
      // verbatim, and matching an EXPLANATION would report a fixed defect.
      const code = src
        .replace(/\r\n/g, '\n')
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join('\n');
      const m = code.match(HAND_ROLLED_TAG_RE);
      if (m) offenders.push(`${key}: ${m[0]}`);
    }
    expect(offenders).toEqual([]);
    // The glob must have found the files this rule is about, or "zero
    // offenders" is measuring an empty room.
    const expected = ['WindowManagerShell.tsx', 'MasterAlarmPanel.tsx', 'VoiceIOButton.tsx', 'TelemetryReplayBar.tsx', 'viewerKeymap.ts'];
    for (const name of expected) {
      expect(SOURCES.some(([key]) => key.endsWith(name)), `scan lost ${name}`).toBe(true);
    }
  });

  it('every source that consumes keymapFor goes through the shared guard', () => {
    // keymapFor deliberately parses modifiers only — its contract says the
    // CALLER excludes typing surfaces. A caller that forgot is the K3-61 bug.
    // The definition itself is excluded: it exports the function, it does not
    // call it, and making it import the guard would be backwards.
    const callers = SOURCES.filter(
      ([, src]) => /\bkeymapFor\(/.test(src) && !/export function keymapFor\(/.test(src),
    );
    expect(callers.length, 'no caller of keymapFor found: the scan is inert').toBeGreaterThan(0);
    for (const [key, src] of callers) {
      // A boolean, not `toContain(src)`: a failure would otherwise print the
      // whole file as a diff and hide the one line that matters.
      expect(src.includes('isTypingTarget'), `${key} calls keymapFor without the shared guard`).toBe(true);
    }
  });
});
