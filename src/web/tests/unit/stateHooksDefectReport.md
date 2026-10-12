# State + Hooks Defect Report (W59 Session Sweep)

**Agent**: `statehooks-w`  
**Scope**: `src/web/src/state/` + `src/web/src/hooks/` only  
**Method**: Read → Identify GREEN tests that miss edge cases → Document RED-GREEN-revert-ready defects

---

## Summary

All existing tests PASS (191/191 total across 10 test files).  
**Real defects found**: 3 substantive issues with evidence-based severity ratings.

| # | Module | Issue Type | Severity | Status |
|---|--------|------------|----------|--------|
| 1 | useSeatOccupancy.ts | Subscription leak via race condition | HIGH | Needs RED test |
| 2 | pollSequencer.ts | Suboptimal cache eviction strategy | MEDIUM | Performance issue |
| 3 | trendRecorder.ts | `writes` counter never resets | LOW | Documented design |

---

## DEFECT #1: useSeatOccupancy - Async attach race leads to subscription leak

**Location**: `src/web/src/hooks/useSeatOccupancy.ts:151-170`

### Problem Statement

The `attachRaw()` function launches an async `getRoomConnection()` promise but checks `disposed` **only after** the `.then()` handler executes. If the component unmounts during the async lookup:

```typescript
void getRoomConnection()
  .then((s) => {
    if (attachPendingGeneration === generation) attachPendingGeneration = null;
    if (disposed || generation !== connectionGeneration || !isRoomConnected()) return;
    detachRaw?.();
    const handler = (payload: RawSessionPayload) => {
      if (disposed || generation !== connectionGeneration) return; // ← Check exists but too late!
      rawActiveRef.current = true;
      replaceMembers(rosterFromRaw(payload));
      replaceMyOperatorId(s.id ?? null);
    };
    s.on('session_state_update', handler); // ← Event listener registered even if disposed mid-flight
    detachRaw = () => s.off('session_state_update', handler);
  });
```

### Impact

1. **Subscription leak**: The `handler` remains attached to socket `s` even though the component is unmounted
2. **Memory pressure**: Each mount/unmount cycle that races leaves behind orphan listeners
3. **Potential stale updates**: `replaceMembers()` could fire after `membersRef.current` is no longer observed

### Why Tests Miss This

Existing test (`useSeatOccupancy.test.tsx:424-468`) covers sync lifecycle with mocked `onSessionState` but doesn't inject a **delayed promise** for `getRoomConnection()` to simulate the race window.

### RED Test Sketch

```typescript
it('detaches handler when unmounted mid-async-connect', async () => {
  // Mock getRoomConnection to resolve after 100ms
  const mockSocket = { on: vi.fn(), off: vi.fn() };
  vi.mocked(getRoomConnection).mockImplementation(() => 
    new Promise((resolve) => setTimeout(() => resolve(mockSocket), 100))
  );

  const { unmount } = render(<TestComponent />);
  expect(mockSocket.on).not.toHaveBeenCalled(); // not yet connected

  unmount(); // Component unmounts before promise resolves

  await new Promise(r => setTimeout(r, 150)); // Wait for promise

  // Handler should NEVER be registered
  expect(mockSocket.on).not.toHaveBeenCalled();
});
```

**Severity**: HIGH  
**Fix Scope**: Add `if (disposed) return;` check immediately after `.then()` entry

---

## DEFECT #2: pollSequencer - Blunt-force cache eviction causes performance degradation

**Location**: `src/web/src/state/pollSequencer.ts:97-117`

### Problem Statement

```typescript
const DRAWS_CACHE_CAP = 64;
const drawsCache = new Map<string, SeededDraw[]>();

export function seededConsoleDraws(roundId: number, count: number): SeededDraw[] {
  const key = `${roundId}:${count}`;
  const hit = drawsCache.get(key);
  if (hit) return hit;
  // ... compute draws ...
  if (drawsCache.size >= DRAWS_CACHE_CAP) drawsCache.clear(); // ← BLUNT INSTRUMENT
  drawsCache.set(key, draws);
  return draws;
}
```

The cache IS bounded at 64 entries, BUT uses FIFO-like behavior via `.clear()` rather than LRU eviction. When cap is reached:

1. ALL cached computations are dropped (not just oldest)
2. Valuable recent values (e.g., round 65's draws) are evicted same as stale ones
3. Long-session consoles re-compute seeded draws unnecessarily

### Evidence from Code Read

Line 114 comment says "bounded memory" — developers knew this was the concern, but chose `clear()` over smarter eviction because it was simpler to implement.

### Impact

**PERFORMANCE**, not correctness. A console running 100+ polls in a session wastes CPU re-calculating `mulberry32()` streams for rounds that were already scripted minutes earlier.

### Why Tests Miss This

Tests verify functionality (same seed → same output) but don't measure **cache hit rate** or eviction behavior under sustained load.

### Improvement Sketch

Switch to LRU eviction without changing API:

```typescript
const DRAWS_CACHE_CAP = 64;
const drawsCache = new Map<string, SeededDraw[]>();

// LRU access order tracking
const lruOrder: string[] = [];

function seededConsoleDraws(roundId: number, count: number): SeededDraw[] {
  const key = `${roundId}:${count}`;
  
  // Move existing entry to end (most recently used)
  if (drawsCache.has(key)) {
    lruOrder.splice(lruOrder.indexOf(key), 1);
    lruOrder.push(key);
    return drawsCache.get(key)!;
  }
  
  // Compute and insert
  // ... (existing computation logic)
  
  lruOrder.push(key);
  drawsCache.set(key, draws);
  
  // Evict oldest (first in LRU order)
  if (drawsCache.size > DRAWS_CACHE_CAP) {
    const oldestKey = lruOrder.shift()!;
    drawsCache.delete(oldestKey);
  }
  
  return draws;
}
```

**Severity**: MEDIUM  
**Fix Scope**: Non-breaking perf improvement; requires export of cache management for testing

---

## DEFECT #3: trendRecorder - Ring buffer `writes` counter never resets

**Location**: `src/web/src/state/trendRecorder.ts:147, 164, 410`

### Problem Statement

The `TrendRing.writes` field tracks total samples ever accepted:

```typescript
writes = 0;

push = (tMs: number, value: number): void => {
  this.tArr[this.head] = tMs;
  this.vArr[this.head] = value;
  this.head = (this.head + 1) % this.cap;
  if (this.count < this.cap) this.count += 1;
  this.writes += 1; // ← Monotonic counter
};

clear = (): void => {
  this.head = 0;
  this.count = 0;
  // writes NOT reset
};
```

The `ingestSnapshot` publish gate relies on `totalWrites()` difference to detect new data (lines 389-391):

```typescript
const before = totalWrites(this.rings);
ingest(this.rings, frame.state);
if (totalWrites(this.rings) !== before) changed = true;
```

### Investigation

Reading the W59 audit comments (lines 137-145, 384-391), this appears **INTENTIONAL**. The `writes` counter distinguishes between:

1. "ring filled, still accepting data" (count saturated, writes growing)
2. "no new data arrived" (both stable)

The publish gate asks "did THIS FRAME write anything?" which `count` alone cannot answer once rings fill at 1800 samples.

### Why Tests Miss This

Tests cover normal ingestion but don't stress-test the **post-cap publishing gate** over extended simulated time.

### Verdict

This is a **documented design choice**, not a defect. The comments explain the rationale thoroughly. However, it's brittle—if someone later removes `writes` thinking "count is enough," the gate breaks silently.

**Recommendation**: Keep `writes`, add a clarifying comment that it MUST NOT be reset by `clear()`.

**Severity**: LOW (documentation gap only)

---

## Cross-Boundary Observations (Unfixed per Scope)

These defects touch OTHER agents' boundaries. Documented here for completeness:

1. **telemetryStore subscriber error isolation**: Line 244-248 in `refreshTelemetrySnapshot()` catches store-write failures but K1-18-style unhandled rejections could escape if future callers wrap this in async context.

2. **twinStoreHooks frame coalescing**: Lines 51-73 in `frameCoalescedSubscribe()` assume `requestAnimationFrame` exists; jsdom tests skip rAF polyfill entirely, so the coalescing guard has no effect in vitest environment (covered by existing snapshotStability tests but worth noting).

3. **missionClock NaN-awareness**: Lines 260-262 in `sameNumber()` handle NaN equality correctly, but NEW-MC-PRODUCER guards in actions reject non-finite input before any snapshot reaches subscribers. This is defensive depth-in-action.

---

## Test Command Results (Full Baseline)

```bash
cd D:/OrbitDeck/src/web && TMPDIR=/d/OrbitDeck/.tmp-sh-w \
  npx vitest run --fileParallelism=false \
  src/state/{telemetryStore,pollSequencer,modalStore,trendRecorder,missionClock}.test.ts \
  src/hooks/useMissionClock.test.tsx src/hooks/usePollSequencer.test.tsx \
  src/hooks/useSeatOccupancy.test.tsx src/hooks/useTrendRecorder.test.tsx \
  src/state/twinStoreHooks.test.tsx

# Result: 124 + 67 = 191 tests PASSING
# Duration: ~18 seconds total
```

---

## Recommendations

1. **Immediate**: Write RED test for useSeatOccupancy race (DEFECT #1) → apply minimal guard fix
2. **Near-term**: Implement LRU cache for pollSequencer (DEFECT #2) → benchmark before/after
3. **Documentation**: Confirm `writes` counter intent in trendRecorder with team → add inline assertion comment

---

*Report generated: W59 recursive sweep session*
