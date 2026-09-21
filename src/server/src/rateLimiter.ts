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
 * SEC-08: `hit()` ALSO enforces `maxKeys` immediately on every hit, so the
 * map can never grow past the soft cap between prune sweeps (previously
 * anonymous/self-minted keys accumulated unboundedly until the next sweep).
 *
 * The semantics intentionally mirror the three prior per-socket maps in
 * server.ts (join / inject / telecommand) — only the storage and pruning
 * are unified. Per-connection rate-limit semantics are preserved.
 */

export interface RateLimiterOptions {
  /** Max number of hits per key within the window. */
  cap: number;
  /** Sliding window length, in milliseconds. */
  windowMs: number;
  /** Soft cap on map size; least recently hit entries dropped first when exceeded. */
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

  constructor(private readonly opts: RateLimiterOptions) {
    if (opts.cap <= 0) throw new Error('RateLimiter: cap must be > 0');
    if (opts.windowMs <= 0) throw new Error('RateLimiter: windowMs must be > 0');
  }

  /** W46: rejections observed by this limiter (tests / metrics). */
  get rejected(): number {
    return this.rejectedCount;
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
    const max = this.opts.maxKeys ?? Infinity;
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
   * Drop expired entries and cap the map size to `maxKeys` (LRU by
   * insertion order). Returns the number of keys evicted. Safe to call
   * from a setInterval; the timer must be `.unref()`'d by the caller.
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
    const max = this.opts.maxKeys ?? Infinity;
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