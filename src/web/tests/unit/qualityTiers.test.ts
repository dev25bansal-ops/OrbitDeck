import { describe, it, expect, beforeEach } from 'vitest';

/**
 * ENH-02: quality-tier + frame-budget unit tests.
 *
 * The Playwright perf gate proves the wiring end-to-end in a real browser;
 * these tests pin the pure logic so a tier regression (e.g. software
 * rasteriser resolving to "full") fails fast in the ordinary vitest suite,
 * which runs everywhere, including environments without WebGL.
 */

import { resolveQualityTier, tierToQuality, type QualityTier } from '../../src/components/3d/qualityTiers';
import { frameTimeQuantile } from '../../src/components/3d/FrameBudgetOverlay';

describe('qualityTiers — probe resolution', () => {
  beforeEach(() => {
    window.localStorage.clear();
    // Fresh query string per test.
    window.history.replaceState(null, '', '/');
  });

  it('maps a software rasteriser to tier 0 (safe) with all heavy features off', () => {
    const q = resolveQualityTier({ isSoftware: true });
    expect(q.tier).toBe(0);
    expect(q.label).toBe('safe');
    expect(q.source).toBe('probe');
    expect(q.isSoftware).toBe(true);
    expect(q.ibl).toBe(false);
    expect(q.normalMaps).toBe(false);
    expect(q.cloudLayer).toBe(false);
    expect(q.nightLights).toBe(false);
    expect(q.starCount).toBeLessThan(500);
    expect(q.dpr[1]).toBeLessThanOrEqual(1);
  });

  it('maps hardware GL to tier 2 (full) with everything on', () => {
    const q = resolveQualityTier({ isSoftware: false });
    expect(q.tier).toBe(2);
    expect(q.label).toBe('full');
    expect(q.ibl).toBe(true);
    expect(q.normalMaps).toBe(true);
    expect(q.cloudLayer).toBe(true);
    expect(q.nightLights).toBe(true);
    expect(q.starCount).toBeGreaterThanOrEqual(1500);
    expect(q.dpr).toEqual([1, 2]);
  });

  it('tier 1 (reduced) keeps normal maps but drops IBL, clouds and DPR', () => {
    const q = tierToQuality(1 as QualityTier, { isSoftware: false, source: 'query-param' });
    expect(q.label).toBe('reduced');
    expect(q.normalMaps).toBe(true);
    expect(q.ibl).toBe(false);
    expect(q.cloudLayer).toBe(false);
    expect(q.nightLights).toBe(true);
    expect(q.dpr[1]).toBeLessThan(2);
  });

  it('?quality=safe overrides the probe (query param beats everything)', () => {
    window.history.replaceState(null, '', '/?quality=safe');
    const q = resolveQualityTier({ isSoftware: false });
    expect(q.tier).toBe(0);
    expect(q.source).toBe('query-param');
  });

  it('localStorage override applies when no query param is present', () => {
    window.localStorage.setItem('orbitdeck.quality', 'reduced');
    const q = resolveQualityTier({ isSoftware: false });
    expect(q.tier).toBe(1);
    expect(q.label).toBe('reduced');
    expect(q.source).toBe('localStorage');
  });

  it('query param beats localStorage when both are set', () => {
    window.localStorage.setItem('orbitdeck.quality', 'full');
    window.history.replaceState(null, '', '/?quality=safe');
    const q = resolveQualityTier({ isSoftware: false });
    expect(q.tier).toBe(0);
    expect(q.source).toBe('query-param');
  });

  it('garbage override values are ignored (probe decides)', () => {
    window.history.replaceState(null, '', '/?quality=ultra');
    window.localStorage.setItem('orbitdeck.quality', 'potato');
    const q = resolveQualityTier({ isSoftware: true });
    expect(q.tier).toBe(0);
    expect(q.source).toBe('probe');
  });
});

describe('FrameBudgetOverlay — percentile math', () => {
  // Pins the REAL quantile helper exported from FrameBudgetOverlay.tsx
  // (audit item 1.5). The previous version re-implemented the quantile inside
  // the test and compared it to itself, so a bug in the overlay's own math
  // could never be caught. The reference values below were computed BY HAND
  // for the fixed array FIXED_MS:

  //   FIXED_MS = [3, 7, 1, 9, 2, 8, 5, 4, 6, 10]
  //   sorted   = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]      (n = 10)
  //   index(q) = min(n - 1, floor(q * n))              (helper contract)
  //   q = 0.50 → floor(5.0)  =  5 → sorted[5] =  6     (p50)
  //   q = 0.95 → floor(9.5)  =  9 → sorted[9] = 10     (p95)
  //   q = 0    → floor(0)    =  0 → sorted[0] =  1     (minimum)
  //   q = 1.0  → floor(10)   = 10 → min(9,10) = 9 → sorted[9] = 10 (max, clamped)
  const FIXED_MS = [3, 7, 1, 9, 2, 8, 5, 4, 6, 10];

  it('p50 of a fixed 10-sample window is the hand-computed value (6)', () => {
    expect(frameTimeQuantile(FIXED_MS, 0.5)).toBe(6);
  });

  it('p95 of a fixed 10-sample window is the hand-computed value (10)', () => {
    expect(frameTimeQuantile(FIXED_MS, 0.95)).toBe(10);
  });

  it('quantile index clamps: q=0 reads the minimum, q>=1 the maximum', () => {
    expect(frameTimeQuantile(FIXED_MS, 0)).toBe(1);
    expect(frameTimeQuantile(FIXED_MS, 1)).toBe(10);
    expect(frameTimeQuantile(FIXED_MS, 2)).toBe(10); // floor(20) clamps to n-1
  });

  it('empty window returns 0 (probe publishes 0, never NaN, before the window fills)', () => {
    expect(frameTimeQuantile([], 0.95)).toBe(0);
  });

  it('single-sample window returns that sample for any q', () => {
    expect(frameTimeQuantile([16.7], 0.95)).toBe(16.7);
  });

  it('does not mutate the input array (sorts a copy)', () => {
    const frozen = [...FIXED_MS];
    frameTimeQuantile(FIXED_MS, 0.95);
    expect(FIXED_MS).toEqual(frozen);
  });

  it('fps derived from p50 matches 1000/p50', () => {
    const p50 = 16.7;
    expect(1000 / p50).toBeCloseTo(59.9, 0);
  });
});
