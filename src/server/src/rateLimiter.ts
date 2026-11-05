/**
 * RateLimiter — sliding-window per-key rate limiter.
 *
 * Tracks timestamps for each key (typically a socket id) inside a single
 * sliding window. A call to `hit(key, now)` returns false (rate-limited)
 * once the count of recent timestamps within `windowMs` exceeds `cap`.
 *
 * `prune(now)` removes expired entries and trims the map down to `maxKeys`
 * entries via LRU eviction (least recently hit first; SRV-M13 — `hit()`
 * refreshes recency so a still-active key is never evicted before a stale
 * one). The caller is expected to drive `prune` on a periodic interval (see
 * server.ts).
 *
 * SEC-08: `hit()` ALSO enforces `maxKeys` immediately on every ACCEPTED hit,
 * so the map cannot grow past the soft cap between prune sweeps (previously
 * anonymous/self-minted keys accumulated unboundedly until the next sweep).
 * A REJECTED hit returns before that trim, but it cannot grow the map either:
 * rejection is only reachable when `recent.length >= cap`, which for a
 * validated `cap > 0` means the key is ALREADY in the map, so the trim would
 * have been a no-op for it. The cap is therefore enforced on every hit.
 *
 * The semantics intentionally mirror the three prior per-socket maps in
 * server.ts (join / inject / telecommand) — only the storage and pruning
 * are unified. Per-connection rate-limit semantics are preserved.

 * ── Complementary files (ISS-07 audit note, 2026-11-04) ─────────────────────
 * This file is the ENGINE (the sliding-window primitive + metrics counters).
 * rateLimiting.ts is the REGISTRY + MIDDLEWARE layer (express-rate-limit
 * global/auth buckets, per-route/per-socket limiter instances, and the prune
 * sweep list). That split is intentional, not duplication: the engine is
 * dependency-free and testable in isolation, the registry owns the policy
 * (caps, windows, prune membership). Both must stay; the SEC-08 test pins the
 * sweep count so a new limiter cannot silently miss pruning.
 */

/**
 * K6-09: documented fallback `maxKeys` for a limiter constructed without one.
 * Chosen deliberately ABOVE every production `maxKeys` in server.ts (5000 for
 * most limiters, 2000 for hostState) so this fallback can never silently lower
 * a cap an author intended, while still putting a ceiling on a limiter whose
 * author never thought about key cardinality. Pass an explicit `maxKeys:
 * Infinity` if unbounded really is the intent - it is now a conscious choice.
 */
export const DEFAULT_MAX_KEYS = 10_000;

export interface RateLimiterOptions {
  /** Max number of hits per key within the window. */
  cap: number;
  /** Sliding window length, in milliseconds. */
  windowMs: number;
  /**
   * Soft cap on map size; least recently hit entries dropped first when
   * exceeded. Defaults to DEFAULT_MAX_KEYS rather than Infinity (K6-09) so an
   * omission is a bounded, documented choice instead of a silent unbounded map.
   */
  maxKeys?: number;
}

export class RateLimiter {
  private readonly map: Map<string, number[]> = new Map();

  // W46: rejection counters. `rejectedCount` is per-instance; `rejectedTotal`
  // is the static module registry summed by GET /metrics as
  // orbitdeck_rate_limited_total. A hit that returns false (over cap) counts
  // as one rejection; accepted hits do not.
  private rejectedCount = 0;
  static rejectedTotal = 0;

  /** Effective `maxKeys` (resolved in the constructor; never Infinity by default). */
  private readonly maxKeys: number;

  constructor(private readonly opts: RateLimiterOptions) {
    if (opts.cap <= 0) throw new Error('RateLimiter: cap must be > 0');
    if (opts.windowMs <= 0) throw new Error('RateLimiter: windowMs must be > 0');
    // K6-09: an omitted maxKeys falls back to DEFAULT_MAX_KEYS, not Infinity.
    const max = opts.maxKeys ?? DEFAULT_MAX_KEYS;
    if (!(max > 0)) throw new Error('RateLimiter: maxKeys must be > 0 when provided');
    this.maxKeys = max;
  }

  /** W46: rejections observed by this limiter (tests / metrics). */
  get rejected(): number {
    return this.rejectedCount;
  }

  /**
   * WAVE-4: give back the slot consumed by a hit that turned out not to be a
   * legitimate request (e.g. a body that failed schema validation, so the
   * identity budget it charged cannot legitimately be spent).
   *
   * Contract: refund an ACCEPTED hit. `hit()` records a timestamp ONLY on the
   * accepted path — when the key is already at its cap it returns false and
   * leaves the window untouched — so a rejected hit spends no budget and must
   * NOT be refunded. Refunding one would pop a legitimate earlier charge and
   * hand the caller more than `cap` requests per window, repeatably. The only
   * call site (POST /api/auth/token in src/server.ts) honours this: it returns
   * 429 as soon as `hit()` is false and reaches `refund()` only after an
   * accepted hit.
   *
   * Refunding pops the most recent in-window timestamp for `key` (the one its
   * own accepted `hit` appended). It is a no-op when the key has no recorded
   * hits, drops the key when every recorded hit has already expired, and never
   * drives a count negative or above `cap`.
   */
  refund(key: string, now: number = Date.now()): void {
    const arr = this.map.get(key);
    if (!arr || arr.length === 0) return;
    const cutoff = now - this.opts.windowMs;
    const recent = arr.filter((t) => t > cutoff);
    if (recent.length === 0) {
      // Every recorded hit had already expired — drop the key entirely.
      // NOTE: the guard is `=== 0`, NOT `< arr.length`. The latter was also true
      // for a MIXED array (some timestamps aged out of the window while later
      // ones are still live), and refund() would then delete the whole key —
      // throwing away the caller's still-live in-window charges and handing it
      // back a fresh, full `cap` budget. Only drop when nothing is live.
      this.map.delete(key);
      return;
    }
    recent.pop();
    if (recent.length === 0) this.map.delete(key);
    else this.map.set(key, recent);
  }

  /**
   * Register a hit for `key` at `now`. Returns false when the key is
   * over its cap within the window (i.e., caller should reject the request).
   */
  hit(key: string, now: number = Date.now()): boolean {
    const arr = this.map.get(key) ?? [];
    const cutoff = now - this.opts.windowMs;
    const recent = arr.filter((t) => t > cutoff);
    // SRV-M13 fix: true LRU — delete+re-set moves the key to the end of the
    // Map's insertion order on every hit (Map.set on an existing key does NOT
    // refresh order). Previously prune() evicted in plain insertion order
    // (FIFO), so an old attacker key that had stopped hitting survived
    // eviction while newer benign keys were dropped — effectively resetting
    // the attacker's budget every time the map filled.
    this.map.delete(key);
    if (recent.length >= this.opts.cap) {
      // Persist the trimmed recent list so future hits see accurate count
      this.map.set(key, recent);
      // W46: count the rejection (per-instance + static registry for /metrics).
      this.rejectedCount += 1;
      RateLimiter.rejectedTotal += 1;
      return false;
    }
    recent.push(now);
    this.map.set(key, recent);
    // SEC-08: enforce maxKeys on insertion too, so between the 60s sweeps the
    // map stays bounded even under a connection flood. Recency was refreshed
    // by the delete+set above, so this evicts the least-recently-hit keys.
    const max = this.maxKeys;
    if (this.map.size > max) {
      const toDrop = this.map.size - max;
      let i = 0;
      for (const k of this.map.keys()) {
        if (i++ >= toDrop) break;
        // Eviction is storage maintenance, not a rejected request.
        this.map.delete(k);
      }
    }
    return true;
  }

  /** Forget all hits for a key — call on disconnect to release memory. */
  reset(key: string): void {
    this.map.delete(key);
  }

  /** Forget every tracked key — test seam for per-case budget isolation
   *  (D-04: suites share the loopback IP, so a single `reset` key would miss
   *  the real req.ip form). Production code never calls this. */
  clear(): void {
    this.map.clear();
  }

  /** Number of tracked keys. Useful for tests / metrics. */
  size(): number {
    return this.map.size;
  }

  /**
  /**
   * Drop expired entries and cap the map size to `maxKeys`, evicting the
   * LEAST RECENTLY HIT keys first. Returns the number of keys evicted. Safe to
   * call from a setInterval; the timer must be `.unref()`'d by the caller.
   *
   * LRU INVARIANT (K6-07): this method evicts in raw `Map` iteration order,
   * which is only correct as LRU because every other mutator of `this.map`
   * preserves the invariant "insertion order == least-recently-hit first".
   * `hit()` upholds it with an explicit `delete(key)` + `set(key, ...)` on
   * every call, on BOTH the accepted and the rejected path. `refund()`
   * re-`set`s the key it shortens, so a refunded key does not jump the queue.
   * `reset()` deletes the key outright, and a key whose window empties is
   * deleted above. A caller that ever inserted a key without that
   * delete+re-set would silently degrade this to FIFO, which is why the
   * invariant is stated here rather than left implicit.
   */
  prune(now: number = Date.now()): number {
    const cutoff = now - this.opts.windowMs;
    let expired = 0;
    for (const [k, arr] of this.map.entries()) {
      const recent = arr.filter((t) => t > cutoff);
      if (recent.length === 0) {
        this.map.delete(k);
        expired++;
      } else if (recent.length !== arr.length) {
        this.map.set(k, recent);
      }
    }
    const max = this.maxKeys;
    if (this.map.size > max) {
      const toDrop = this.map.size - max;
      let i = 0;
      for (const k of this.map.keys()) {
        if (i++ >= toDrop) break;
        this.map.delete(k);
        expired++;
      }
    }
    return expired;
  }
}