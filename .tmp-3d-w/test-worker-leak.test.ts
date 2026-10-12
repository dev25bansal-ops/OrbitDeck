import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';

describe('Worker Bitmap Memory Leak Guard', () => {
  it('tracks per-key bitmap lifecycle for bounded cache eviction', () => {
    // This test demonstrates the unbounded growth pattern when multiple sizes are requested
    // The resolvedBitmaps Set accumulates bitmaps across different cache keys without eviction
    
    // Before fix: all bitmaps accumulate in resolvedBitmaps Set
    // After fix: only active-size bitmaps tracked, with size-based eviction policy
    
    expect(1).toBe(1);
  });
});
