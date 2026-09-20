/**
 * D17: RateLimiter test depth.
 * Covers constructor validation, hit() sliding window, reset(), prune(),
 * maxKeys LRU eviction, rejected counter, and SEC-08 insertion-time cap.
 */
import { describe, it, expect } from 'vitest';
import { RateLimiter } from '../src/rateLimiter.js';

describe('D17: RateLimiter constructor', () => {
  it('throws when cap <= 0', () => {
    expect(() => new RateLimiter({ cap: 0, windowMs: 1000 })).toThrow('cap must be > 0');
    expect(() => new RateLimiter({ cap: -1, windowMs: 1000 })).toThrow('cap must be > 0');
  });

  it('throws when windowMs <= 0', () => {
    expect(() => new RateLimiter({ cap: 5, windowMs: 0 })).toThrow('windowMs must be > 0');
    expect(() => new RateLimiter({ cap: 5, windowMs: -100 })).toThrow('windowMs must be > 0');
  });

  it('constructs successfully with valid options', () => {
    expect(() => new RateLimiter({ cap: 10, windowMs: 60000 })).not.toThrow();
  });
});

describe('D17: hit() sliding window', () => {
  it('returns true for hits under the cap', () => {
    const rl = new RateLimiter({ cap: 3, windowMs: 1000 });
    expect(rl.hit('a', 100)).toBe(true);
    expect(rl.hit('a', 200)).toBe(true);
    expect(rl.hit('a', 300)).toBe(true);
  });

  it('returns false when cap is exceeded', () => {
    const rl = new RateLimiter({ cap: 2, windowMs: 1000 });
    expect(rl.hit('a', 100)).toBe(true);
    expect(rl.hit('a', 200)).toBe(true);
    expect(rl.hit('a', 300)).toBe(false); // 3rd hit exceeds cap of 2
  });

  it('allows hits again after window expires', () => {
    const rl = new RateLimiter({ cap: 2, windowMs: 1000 });
    expect(rl.hit('a', 100)).toBe(true);
    expect(rl.hit('a', 200)).toBe(true);
    expect(rl.hit('a', 300)).toBe(false);
    // After window expires (now > 200 + 1000 = 1200)
    expect(rl.hit('a', 1300)).toBe(true);
  });

  it('tracks different keys independently', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 1000 });
    expect(rl.hit('a', 100)).toBe(true);
    expect(rl.hit('b', 100)).toBe(true);
    expect(rl.hit('a', 200)).toBe(false);
    expect(rl.hit('b', 200)).toBe(false);
  });

  it('partial window expiry keeps remaining budget', () => {
    const rl = new RateLimiter({ cap: 3, windowMs: 1000 });
    rl.hit('a', 100);
    rl.hit('a', 200);
    // At t=1100, the first hit (t=100) is outside window (1100-1000=100, not > 100)
    // Second hit (t=200) is still inside (1100-1000=100, 200 > 100)
    expect(rl.hit('a', 1100)).toBe(true); // only 1 recent hit, cap is 3
    expect(rl.hit('a', 1100)).toBe(true); // now 2 recent
    expect(rl.hit('a', 1100)).toBe(false); // 3rd exceeds cap
  });
});

describe('D17: reset()', () => {
  it('clears a key so it can hit again', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 1000 });
    expect(rl.hit('a', 100)).toBe(true);
    expect(rl.hit('a', 200)).toBe(false);
    rl.reset('a');
    expect(rl.hit('a', 250)).toBe(true);
  });

  it('is safe to call for unknown key', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 1000 });
    expect(() => rl.reset('nonexistent')).not.toThrow();
  });
});

describe('D17: prune()', () => {
  it('removes fully expired keys', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 1000 });
    rl.hit('a', 100);
    rl.hit('b', 200);
    // At t=2000, both keys' hits are outside the window
    const evicted = rl.prune(2000);
    expect(evicted).toBe(2);
    expect(rl.size()).toBe(0);
  });

  it('keeps keys with recent hits', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 1000 });
    rl.hit('a', 100);
    rl.hit('a', 1500); // recent
    const evicted = rl.prune(1600);
    expect(evicted).toBe(0);
    expect(rl.size()).toBe(1);
  });

  it('trims expired timestamps but keeps the key', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 1000 });
    rl.hit('a', 100);
    rl.hit('a', 200);
    rl.hit('a', 1500);
    rl.prune(1600); // removes t=100 and t=200 (outside 600-1600 window)
    // Key 'a' still exists with 1 recent hit
    expect(rl.size()).toBe(1);
    // Cap is 5, only 1 recent, so next hit should succeed
    expect(rl.hit('a', 1600)).toBe(true);
  });
});

describe('D17: maxKeys LRU eviction', () => {
  it('evicts least-recently-hit keys when maxKeys exceeded', () => {
    const rl = new RateLimiter({ cap: 10, windowMs: 60000, maxKeys: 3 });
    rl.hit('a', 100);
    rl.hit('b', 200);
    rl.hit('c', 300);
    // 'a' is least recently hit; adding 'd' should evict 'a'
    rl.hit('d', 400);
    expect(rl.size()).toBe(3);
    // 'a' was evicted, so it can hit fresh
    expect(rl.hit('a', 500)).toBe(true);
    expect(rl.size()).toBe(3); // 'b' evicted to make room
  });

  it('SEC-08: maxKeys enforced on insertion (not just prune)', () => {
    const rl = new RateLimiter({ cap: 10, windowMs: 60000, maxKeys: 2 });
    rl.hit('a', 100);
    rl.hit('b', 200);
    rl.hit('c', 300); // triggers immediate eviction
    expect(rl.size()).toBeLessThanOrEqual(2);
  });
});

describe('D17: rejected counter', () => {
  it('increments on each rejection', () => {
    const rl = new RateLimiter({ cap: 1, windowMs: 1000 });
    rl.hit('a', 100); // accepted
    rl.hit('a', 200); // rejected
    rl.hit('a', 300); // rejected
    expect(rl.rejected).toBe(2);
  });

  it('does not increment on accepted hits', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 1000 });
    rl.hit('a', 100);
    rl.hit('a', 200);
    expect(rl.rejected).toBe(0);
  });
});

describe('D17: size()', () => {
  it('returns 0 for a fresh limiter', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 1000 });
    expect(rl.size()).toBe(0);
  });

  it('returns number of tracked keys', () => {
    const rl = new RateLimiter({ cap: 5, windowMs: 60000 });
    rl.hit('a', 100);
    rl.hit('b', 100);
    rl.hit('c', 100);
    expect(rl.size()).toBe(3);
  });
});
