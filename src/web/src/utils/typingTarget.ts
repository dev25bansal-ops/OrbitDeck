/**
 * ONE definition of "the keystroke belongs to a form field, not to a shortcut".
 *
 * WHY THIS EXISTS. Every global keyboard handler in this app has to answer the
 * same question before it claims a key, and the answer used to be re-typed at
 * each call site. Two of those copies listed only `INPUT`/`TEXTAREA` and left
 * `SELECT` out, so while focus sat in a dropdown the shortcut still fired:
 * `Ctrl+Alt+W` closed a window instead of letting the operator keep choosing an
 * option (K3-61, MCC audit), and `Shift+V` opened a hot mic. A `<select>`
 * consumes arrows and letters to move through its options, so it is a typing
 * surface in exactly the sense an `<input>` is — the tag was missing from the
 * list, not from the rule.
 *
 * A set-based tag test rather than `closest()`: the pure keymaps
 * (`viewerKeyAction`, `keymapFor`) are unit-tested with stub objects that carry
 * only `tagName` and `isContentEditable`, and a `closest()` lookup would make
 * those stubs throw. `event.target` for a `keydown` is the focused element
 * itself, so the direct read is also what actually distinguishes the cases.
 */

/** Element tags whose keystrokes must never trigger a global shortcut. */
const TYPING_TAGS: ReadonlySet<string> = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * True when the event came from a surface where the operator is typing or
 * choosing — an `input`, `textarea`, `select`, or anything `contentEditable`.
 *
 * Reads only the two fields a real element exposes, so a hand-made event
 * target is a legitimate argument (see the note above). `null` and non-objects
 * are "not typing", which is the safe direction: a handler with no target still
 * gets its shortcut.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (typeof el.tagName === 'string' && TYPING_TAGS.has(el.tagName.toUpperCase())) {
    return true;
  }
  return el.isContentEditable === true;
}
