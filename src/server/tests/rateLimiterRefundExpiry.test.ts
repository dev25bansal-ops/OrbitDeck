/**
 * Adversarial check of `refund()`'s expiry branch — reported as a defect, found
 * NOT REPRODUCIBLE, kept as a guard against the state that would make it real.
 *
 * THE REPORTED DEFECT. `refund()` branches on `recent.length < arr.length` while
 * its comment says "EVERY recorded hit had already expired". A literal reading
 * suggests a key holding some expired and some live timestamps gets wiped by a
 * single refund, handing the caller a fresh budget inside the same window.
 *
 * WHY IT CANNOT HAPPEN TODAY. `hit()` — the only public writer of the map —
 * re-filters expired timestamps on EVERY call (`rateLimiter.ts:118`:
 * `const recent = arr.filter((t) => t > cutoff)`) and stores only that filtered
 * array back (`:135`). So at the moment `refund()` runs, every element is
 * in-window by construction; `recent.length` always equals `arr.length`, the
 * branch is dead, and the refund pops exactly one timestamp.
 *
 * WHY THE TEST IS STILL WORTH KEEPING. The safety of `refund()` depends on an
 * invariant held by a DIFFERENT method. If `hit()` ever stops pruning — e.g. an
 * optimisation that appends without re-filtering — the reported defect becomes
 * real immediately and silently, because nothing else asserts the invariant.
 * These cases fail in exactly that case, naming the reason.
 *
 * NOT CHANGED: `refund()` still reads `recent.length < arr.length`. Rewriting it
 * to `=== 0` would be a no-op today; the branch is documented here as
 * unreachable instead, which is the honest form of the fix.
 *
 * ADDENDUM (superseded): the "cannot happen today" conclusion above only holds
 * when refund() is called at the SAME `now` as the last hit() — which is how
 * every current call site invokes it. With an explicit LATER `now` (the
 * documented API), the earliest stored timestamp can have aged out of the
 * window while later ones are still live, making `recent.length < arr.length`
 * true for a MIXED array and wiping the whole key. That IS reproducible and
 * WAS fixed: see tests/rateLimiterRefundWipeDefect.test.ts, which pins the
 * corrected `=== 0` guard.
 */
import { describe, it, expect } from 'vitest';
import { RateLimiter } from '../src/rateLimiter';

/** Read the private map without changing behaviour. */
const storedArray = (rl: RateLimiter, key: string): number[] =>
  (rl as unknown as { map: Map<string, number[]> }).map.get(key) ?? [];

describe('refund(): can a mixed expired+live array ever be observed?', () => {
  it('hit() prunes expired timestamps on every call (the premise of the reported bug is false)', () => {
    const WINDOW = 60_000;
    const base = 1_000_000;
    const rl = new RateLimiter({ cap: 5, windowMs: WINDOW });

    rl.hit('k', base - WINDOW - 5_000); // insert one EXPIRED timestamp
    expect(storedArray(rl, 'k')).toEqual([base - WINDOW - 5_000]);

    // The next hit at `base` re-filters: the expired entry is dropped here.
    rl.hit('k', base);
    const arr = storedArray(rl, 'k');

    expect(arr).not.toContain(base - WINDOW - 5_000);
    expect(arr.every((t) => t > base - WINDOW)).toBe(true);
  });

  it('consequently, refund() only ever sees an all-live array (so it pops exactly one)', () => {
    const WINDOW = 60_000;
    const CAP = 5;
    const base = 1_000_000;
    const rl = new RateLimiter({ cap: CAP, windowMs: WINDOW });

    // Fill to the cap with live hits, seeded behind an expired one.
    rl.hit('k', base - WINDOW - 1);
    for (let i = 0; i < CAP; i++) rl.hit('k', base);
    expect(rl.hit('k', base)).toBe(false); // at cap

    const before = storedArray(rl, 'k');
    expect(before.every((t) => t > base - WINDOW)).toBe(true); // all live

    rl.refund('k', base);

    const after = storedArray(rl, 'k');
    // Exactly ONE slot returned — the budget was not wiped.
    expect(after).toHaveLength(before.length - 1);
    expect(rl.hit('k', base)).toBe(true);  // the refunded slot
    expect(rl.hit('k', base)).toBe(false); // cap still enforced
  });
});