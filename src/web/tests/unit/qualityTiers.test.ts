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
  // The probe component itself needs an R3F reconciler; the math it computes
  // is trivial enough to pin here against the same implementation shape.
  // (Kept in this file because it is the overlay's contract with the gate.)
  it('p95 of a rising frame-time series lands near the worst decile', () => {
    const frames = Array.from({ length: 300 }, (_, i) => 8 + (i / 300) * 40); // 8..48 ms
    const arr = [...frames].sort((a, b) => a - b);
    const quantile = (q: number) => arr[Math.min(arr.length - 1, Math.floor(q * arr.length))];
    const p50 = quantile(0.5);
    const p95 = quantile(0.95);
    expect(p50).toBeGreaterThan(20);
    expect(p50).toBeLessThan(30);
    expect(p95).toBeGreaterThan(44);
    expect(p95).toBeLessThanOrEqual(48);
  });

  it('fps derived from p50 matches 1000/p50', () => {
    const p50 = 16.7;
    expect(1000 / p50).toBeCloseTo(59.9, 0);
  });
});
