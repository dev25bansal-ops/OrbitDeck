/**
 * RateLimiter unit tests — T-08 verifies that the unified class preserves the
 * per-connection semantics of the three prior server.ts maps.
 * Also covers refund() (WAVE-4), whose contract is pinned by the HIGH audit
 * finding that its docstring contradicted hit().
 */

import { describe, it, expect } from 'vitest';
import { RateLimiter } from '../src/rateLimiter';

describe('RateLimiter', () => {
  it('allows hits under the cap', () => {
    const rl = new RateLimiter({ cap: 3, windowMs: 1000 });
    const t = 1_000;
    expect(rl.hit('a', t)).toBe(true);
    expect(rl.hit('a', t + 10)).toBe(true);
    expect(rl.hit('a', t + 20)).toBe(true);
    expect(rl.size()).toBe(1);
  });

  it('rejects hits over the cap within the window', () => {
    const rl = new RateLimiter({ cap: 2, windowMs: 1000 });
    const t = 1_000;
    expect(rl.hit('a', t)).toBe(true);
    expect(rl.hit('a', t + 100)).toBe(true);
    expect(rl.hit('a', t + 200)).toBe(false);
    expect(rl.hit('a', t + 300)).toBe(false);
  });

  it('allows hits again after the window slides forward', () => {
    const rl = new RateLimiter({ cap: 2, windowMs: 1000 });
    const t = 1_000;
    expect(rl.hit('a', t)).toBe(true);
    expect(rl.hit('a', t + 100)).toBe(true);
    expect(rl.hit('a', t + 200)).toBe(false);
    // After the window has slid past both prior hits, the cap is fresh.
    expect(rl.hit('a', t + 1500)).toBe(true);
    expect(rl.hit('a', t + 1600)).toBe(true);
    expect(rl.hit('a', t + 1700)).toBe(false);
  });

  it('tracks each key independently', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 1000 });
    const t = 1_000;
    expect(rl.hit('a', t)).toBe(true);
    expect(rl.hit('a', t + 100)).toBe(false);
    // A different key still has its full cap available.
    expect(rl.hit('b', t + 100)).toBe(true);
    expect(rl.hit('b', t + 200)).toBe(false);
    expect(rl.size()).toBe(2);
  });

  it('reset() removes a key entirely', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 1000 });
    rl.hit('a', 1_000);
    rl.reset('a');
    expect(rl.size()).toBe(0);
    // After reset, full cap is restored.
    expect(rl.hit('a', 1_500)).toBe(true);
  });

  it('reset() of an unknown key is a no-op', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 1000 });
    rl.reset('unknown');
    expect(rl.size()).toBe(0);
  });

  it('prune() evicts fully-expired keys', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 1000 });
    rl.hit('a', 1_000); // expires at t > 2000
    rl.hit('b', 5_000); // fresh
    const evicted = rl.prune(3_000);
    expect(evicted).toBe(1);
    expect(rl.size()).toBe(1);
  });

  it('prune() trims to maxKeys when over capacity', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 60_000, maxKeys: 2 });
    rl.hit('a', 1_000);
    rl.hit('b', 1_001);
    // SEC-08: maxKeys is now enforced immediately on hit(), so 'c' lands and
    // 'a' (least recently hit) is evicted in the same call.
    rl.hit('c', 1_002);
    expect(rl.size()).toBe(2);
    // Nothing further to evict: the map is already at capacity and no key
    // has expired (60s window).
    expect(rl.prune(2_000)).toBe(0);
    expect(rl.size()).toBe(2);
  });

  /** SEC-08 regression: the map must never exceed maxKeys between sweeps. */
  it('SEC-08: hit() enforces maxKeys immediately without waiting for prune()', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 60_000, maxKeys: 3 });
    const t = 1_000;
    for (let i = 0; i < 50; i++) {
      rl.hit(`flood-${i}`, t + i);
      // The soft cap holds after every single insertion — no sweep needed.
      expect(rl.size()).toBeLessThanOrEqual(3);
    }
    expect(rl.size()).toBe(3);
    // The most recent keys (47, 48, 49) survive with budget intact.
    expect(rl.hit('flood-49', t + 100)).toBe(true);
    expect(rl.hit('flood-49', t + 101)).toBe(true);
    // The earliest flood keys were evicted → their budgets were reset.
    expect(rl.hit('flood-0', t + 102)).toBe(true);
  });

  it('SEC-08: active keys refreshed by hit() survive immediate eviction (LRU preserved)', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 60_000, maxKeys: 2 });
    const t = 1_000;
    rl.hit('a', t);
    rl.hit('b', t + 1);
    // Keep 'a' alive with a re-hit; 'b' becomes the least-recently-hit key.
    rl.hit('a', t + 2);
    rl.hit('c', t + 3); // size would be 3 → evicts 'b' (LRU), keeps 'a'
    expect(rl.size()).toBe(2);
    // 'a' survived with budget intact; 'b' was evicted so its budget resets.
    expect(rl.hit('a', t + 4)).toBe(true);
    expect(rl.hit('b', t + 5)).toBe(true);
  });

  it('capacity eviction does not count accepted requests as rejected', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 1000, maxKeys: 2 });
    const totalBefore = RateLimiter.rejectedTotal;
    expect(rl.hit('a', 1000)).toBe(true);
    expect(rl.hit('b', 1001)).toBe(true);
    expect(rl.hit('c', 1002)).toBe(true);
    expect(rl.size()).toBe(2);
    expect(rl.rejected).toBe(0);
    expect(RateLimiter.rejectedTotal).toBe(totalBefore);
    expect(rl.hit('c', 1003)).toBe(false);
    expect(rl.rejected).toBe(1);
    expect(RateLimiter.rejectedTotal).toBe(totalBefore + 1);
  });

  it('prune() returns zero when nothing is stale', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 1000 });
    rl.hit('a', 1_000);
    expect(rl.prune(1_500)).toBe(0);
    expect(rl.size()).toBe(1);
  });

  it('rejects invalid construction parameters', () => {
    expect(() => new RateLimiter({ cap: 0, windowMs: 1000 })).toThrow(/cap/);
    expect(() => new RateLimiter({ cap: 1, windowMs: 0 })).toThrow(/windowMs/);
    expect(() => new RateLimiter({ cap: -1, windowMs: 1000 })).toThrow();
  });

  it('matches the server.ts inject/telecommand config: 5 per 10s', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 10_000 });
    const t = 1_000;
    for (let i = 0; i < 5; i++) {
      expect(rl.hit('sock1', t + i * 100)).toBe(true);
    }
    expect(rl.hit('sock1', t + 600)).toBe(false);
    // At t+10_500 the first hit is past the window.
    expect(rl.hit('sock1', t + 10_500)).toBe(true);
  });

  it('matches the server.ts join config: 10 per 60s', () => {
    const rl = new RateLimiter({ cap: 10, windowMs: 60_000 });
    const t = 1_000;
    for (let i = 0; i < 10; i++) {
      expect(rl.hit('sock1', t + i * 100)).toBe(true);
    }
    expect(rl.hit('sock1', t + 1500)).toBe(false);
  });

  /**
   * SRV-M13 regression: prune() evicted in plain Map insertion order (FIFO)
   * and hit() never refreshed recency, so an old attacker key that had
   * stopped hitting survived eviction while newer benign keys were dropped —
   * resetting the attacker's budget. With true LRU, a re-hit key must
   * survive eviction while a never-re-hit middle key is evicted.
   * SEC-08 update: eviction now also fires at hit() time (not only during
   * prune sweeps), so the trim happens when 'new' is inserted.
   */
  it('SRV-M13: hit() refreshes recency so an active old key survives maxKeys eviction', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 60_000, maxKeys: 2 });
    const t = 1_000;
    expect(rl.hit('old', t)).toBe(true);
    // Exhaust 'old' (cap 1): rejected hits still refresh its LRU position.
    expect(rl.hit('old', t + 1)).toBe(false);
    expect(rl.hit('mid', t + 2)).toBe(true);
    // Re-hit 'old' — rejected again, but recency now puts it after 'mid'.
    expect(rl.hit('old', t + 3)).toBe(false);
    expect(rl.hit('new', t + 4)).toBe(true); // size 3 > maxKeys 2 → immediate trim
    // Nothing is expired (60s window); the trim already happened at hit()
    // time (SEC-08) and evicted 'mid' (least recently hit), not 'old'.
    expect(rl.prune(t + 5)).toBe(0);
    expect(rl.size()).toBe(2);
    // 'old' survived → still at its cap → rejected. Under FIFO eviction 'old'
    // would have been dropped and this hit would return true (fresh budget).
    expect(rl.hit('old', t + 6)).toBe(false);
    // 'mid' was evicted → its budget was reset → the hit succeeds again.
    expect(rl.hit('mid', t + 6)).toBe(true);
  });

  /**
   * WAVE-4 refund contract. The old docstring claimed "a rejected hit ALSO
   * pushes its timestamp". hit() does the opposite — it returns false at the
   * cap WITHOUT recording anything — so refunding a rejected hit popped a
   * LEGITIMATE earlier charge and handed the caller more than `cap` requests
   * per window, repeatably. The real call site (POST /api/auth/token) refunds
   * only an ACCEPTED hit, so these tests pin the true contract: a rejected hit
   * records no timestamp, and a refund gives back exactly one accepted slot.
   */
  it('WAVE-4: refund() restores exactly one slot to an accepted hit', () => {
    const rl = new RateLimiter({ cap: 2, windowMs: 10_000 });
    const t = 1_000;
    expect(rl.hit('a', t)).toBe(true);
    expect(rl.hit('a', t + 1)).toBe(true);
    expect(rl.hit('a', t + 2)).toBe(false);
    rl.refund('a', t + 2);
    // One slot is back…
    expect(rl.hit('a', t + 3)).toBe(true);
    // …and only one: the cap still holds at 2, so the budget was not inflated.
    expect(rl.hit('a', t + 4)).toBe(false);
  });

  it('WAVE-4: a rejected hit records no timestamp, so it must never be refunded', () => {
    // cap 1: t=0 is charged, t=999 is REJECTED. If the rejected hit also pushed
    // (as the old docstring claimed), t=999 would still be inside the window at
    // t=1001 (cutoff 1) and this hit would be rejected.
    const rl = new RateLimiter({ cap: 1, windowMs: 1000 });
    expect(rl.hit('a', 0)).toBe(true);
    expect(rl.hit('a', 999)).toBe(false);
    expect(rl.hit('a', 1001)).toBe(true);
    expect(rl.size()).toBe(1);
  });

  it('WAVE-4: refund() is a no-op for unknown keys and cannot go negative', () => {
    const rl = new RateLimiter({ cap: 2, windowMs: 1000 });
    rl.refund('never-hit', 500);
    expect(rl.size()).toBe(0);
    expect(rl.hit('a', 500)).toBe(true);
    rl.refund('a', 500);
    expect(rl.size()).toBe(0); // last charge refunded → key dropped
    // Repeated refunds on an empty key stay no-ops rather than under-counting.
    rl.refund('a', 500);
    rl.refund('a', 500);
    expect(rl.size()).toBe(0);
    expect(rl.hit('a', 600)).toBe(true);
    expect(rl.hit('a', 601)).toBe(true);
    expect(rl.hit('a', 602)).toBe(false);
  });

  it('WAVE-4: refund() drops a key whose charges have all expired', () => {
    const rl = new RateLimiter({ cap: 2, windowMs: 1000 });
    rl.hit('a', 0);
    expect(rl.size()).toBe(1);
    rl.refund('a', 5_000); // cutoff 4000 → nothing left in window
    expect(rl.size()).toBe(0);
  });

  it('WAVE-4: refunded (malformed) requests cannot inflate the cap — mirrors POST /api/auth/token', () => {
    const cap = 3;
    const rl = new RateLimiter({ cap, windowMs: 60_000 });
    const ip = '203.0.113.7';
    const base = 1_000;
    // 20 requests whose body fails validation: hit() charges the slot, the
    // handler refunds it. Each hit is accepted because the budget is free.
    for (let i = 0; i < 20; i++) {
      const now = base + i;
      expect(rl.hit(ip, now)).toBe(true);
      rl.refund(ip, now);
    }
    expect(rl.rejected).toBe(0);
    // The cap was never inflated: exactly `cap` charges remain available.
    expect(rl.hit(ip, base + 100)).toBe(true);
    expect(rl.hit(ip, base + 101)).toBe(true);
    expect(rl.hit(ip, base + 102)).toBe(true);
    expect(rl.hit(ip, base + 103)).toBe(false);
    expect(rl.rejected).toBe(1);
  });
});