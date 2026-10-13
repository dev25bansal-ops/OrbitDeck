/**
 * W68 — `lib/cn.ts`: the class-name joiner has ZERO test coverage in the web
 * suite, yet every design-system primitive (ConsoleButton, SeverityChip, and
 * the console chrome adopting them) routes its classes through it. A wrong
 * merge policy would break the `active`/`disabled` token overrides in every
 * one of those surfaces at once, silently, by CSS source order.
 *
 * cn is `twMerge(clsx(...))`: clsx owns the falsy-filtering and space-joining
 * contract; twMerge owns the last-wins conflict resolution. These assertions
 * pin BOTH halves on the exact implementation this file ships, so a swap of
 * either dependency (or a hand-rolled `join(' ')` regression — which is how
 * the conflicting `bg-*` utilities the file's doc comment describes used to
 * resolve) fails loudly.
 */
import { describe, expect, it } from 'vitest';
import { cn } from './cn';

describe('lib/cn — clsx half: joining and falsy handling', () => {
  it('joins class strings with single spaces', () => {
    expect(cn('a', 'b')).toBe('a b');
  });

  it('drops falsy arguments (false, null, undefined, empty string) and never prints them', () => {
    expect(cn(false, 'a')).toBe('a');
    expect(cn(null, undefined, 'a', '')).toBe('a');
    // The classic conditional-arg shape the primitives use: `active ? 'x' : false`.
    // A `false` produced by a dead conditional is the falsy arg that cn must drop.
    const active = false;
    expect(cn('base', active && 'never', 'tail')).toBe('base tail');
  });

  it('handles array arguments (nested conditionals) the same way', () => {
    expect(cn(['a', false, 'b'], 'c')).toBe('a b c');
  });
});

describe('lib/cn — twMerge half: last-wins conflict resolution', () => {
  it('a later conflicting utility wins (this is what hand-concatenated template literals got wrong)', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
    expect(cn('bg-mcc-panel2', 'bg-mcc-critical/20')).toBe('bg-mcc-critical/20');
  });

  it('non-conflicting utilities from both sides are kept', () => {
    expect(cn('rounded', 'p-2', 'text-[9px]')).toBe('rounded p-2 text-[9px]');
  });

  it('the primitive-override pattern: a caller className wins over the primitive default', () => {
    // ConsoleButton passes its internal size class before the caller's className;
    // the caller's sizing must win, not lose to CSS source order.
    expect(cn('px-2 py-1 text-[10px]', 'text-[9px]')).toBe('px-2 py-1 text-[9px]');
  });

  it('empty input yields an empty string, not a stray space', () => {
    expect(cn()).toBe('');
    expect(cn(false, null, '')).toBe('');
  });
});
