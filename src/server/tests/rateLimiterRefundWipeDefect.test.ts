/**
 * Adversarial check of refund()'s expiry branch — the one the prior report
 * (rateLimiterRefundExpiry.test.ts) concluded was "dead" and therefore safe.
 *
 * THE DEFECT. refund() decides "drop the whole key" with:
 *
 *     const recent = arr.filter((t) => t > cutoff);
 *     if (recent.length < arr.length) { this.map.delete(key); return; }
 *
 * Its own docstring (rateLimiter.ts) says that branch means "every recorded
 * hit had already expired" — i.e. it is meant to fire only when recent is
 * EMPTY. But `recent.length < arr.length` is also true for a MIXED array: one
 * or more timestamps that have slipped out of the window alongside one or
 * more that are still live. When that happens refund() deletes the entire
 * key, throwing away the caller's still-live in-window charges and handing
 * it back a fresh, full `cap` budget.
 *
 * WHY THE PRIOR REPORT MISSED IT. rateLimiterRefundExpiry.test.ts drives
 * refund() at the SAME `now` as the last hit() (e.g. hit at `base`, refund at
 * `base`). At that instant every stored timestamp is in-window by
 * construction, so `recent.length === arr.length` always and the branch is
 * indeed dead — for that timing only. The class takes an explicit `now`, and
 * nothing in its contract says refund() must be called within the window of
 * the last hit. Call refund() after a gap in which the EARLIEST stored
 * timestamp has aged out but LATER ones have not, and the branch is live.
 *
 * The window filter is strict (`t > cutoff`), so the earliest timestamp
 * expires the moment `now` passes `t + windowMs`, while a timestamp only a
 * few hundred ms younger is still live — a mixed array, no prune() involved.
 *
 * Red-on-revert: every assertion below fails on the current code (the key is
 * deleted wholesale) and passes once the guard is corrected to fire only when
 * `recent.length === 0`.
 */
import { describe, it, expect } from 'vitest';
import { RateLimiter } from '../src/rateLimiter';

/** Read the private map without changing behaviour. */
const storedArray = (rl: RateLimiter, key: string): number[] =>
  (rl as unknown as { map: Map<string, number[]> }).map.get(key) ?? [];

describe('refund(): a mixed expired+live array must not wipe live hits', () => {
  it('pops exactly one in-window hit, it does not delete a key that still has live charges', () => {
    const WINDOW = 1_000;
    const CAP = 3;
    const rl = new RateLimiter({ cap: CAP, windowMs: WINDOW });

    // Three in-window hits, spaced so the oldest ages out first.
    expect(rl.hit('k', 0)).toBe(true);   // stored [0]
    expect(rl.hit('k', 500)).toBe(true); // stored [0, 500]
    expect(rl.hit('k', 600)).toBe(true); // stored [0, 500, 600] — at cap

    // Advance past the oldest timestamp's expiry but not the others:
    // cutoff at 1200 is 200, so t=0 is expired while t=500 and t=600 are live.
    rl.refund('k', 1200);

    // Correct behaviour: the most recent IN-WINDOW hit (600) is refunded and
    // the still-live t=500 charge is preserved. The key must still be tracked.
    // The buggy code deletes the key entirely, so size() is 0 here.
    expect(rl.size()).toBe(1);
    expect(storedArray(rl, 'k')).toEqual([500]);
  });

  it('a wiped budget lets the caller exceed `cap` requests within one window', () => {
    const WINDOW = 1_000;
    const CAP = 3;
    const rl = new RateLimiter({ cap: CAP, windowMs: WINDOW });

    // The caller legitimately spent two in-window requests (500, 600).
    rl.hit('k', 0);
    rl.hit('k', 500);
    rl.hit('k', 600);

    // A refund after the oldest has aged out. Buggy code drops the key,
    // forgetting both 500 and 600.
    rl.refund('k', 1200);

    // With the live t=500 charge intact, at most (cap - 1) = 2 MORE requests
    // fit in the window. The 500 + two new = 3 reaches the cap, so the third
    // NEW request must be rejected. The buggy full-drop only knows about the
    // two new hits when the third arrives, so it wrongly ACCEPTS it — the
    // caller ends up with 500, 600, 1250, 1260, 1270 all inside one window.
    expect(rl.hit('k', 1250)).toBe(true); // [500, 1250]
    expect(rl.hit('k', 1260)).toBe(true); // [500, 1250, 1260] — at cap
    expect(rl.hit('k', 1270)).toBe(false); // cap must hold
  });
});
