/**
 * A52 / 3D-folder audit 2.2 + item 5: XR gating contract.
 *
 * jsdom has no WebXR implementation (navigator.xr is undefined and cannot
 * drive a real immersive session headlessly), so the component-level
 * enter/exit flow is not testable here — this suite pins the PURE gating
 * helper the viewer consumes for the `xrActive` signal:
 *
 *   * inside XR: dpr is ignored ([1,1] — the session owns render scale),
 *     IBL + cloud layer forced off (tier-0/1 semantics on Quest-class GPUs);
 *   * outside XR: the input object is returned REFERENCE-EQUAL so the
 *     memoized canvas stage never re-renders;
 *   * the tier/label/starCount/nightLights math is untouched.
 *
 * It also regresses resolveQualityTier/tierToQuality so future edits to the
 * gating overlay cannot silently rewrite the tier derivation.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { applyXrGating, resolveQualityTier, tierToQuality, type ResolvedQuality } from '../../src/components/3d/qualityTiers';

function fullQuality(): ResolvedQuality {
  return tierToQuality(2, { isSoftware: false, source: 'probe' });
}

function safeQuality(): ResolvedQuality {
  return tierToQuality(0, { isSoftware: true, source: 'probe' });
}

function reducedQuality(): ResolvedQuality {
  return tierToQuality(1, { isSoftware: false, source: 'query-param' });
}

describe('A52: applyXrGating', () => {
  it('returns the SAME object when XR is inactive (memo identity contract)', () => {
    const q = fullQuality();
    expect(applyXrGating(q, false)).toBe(q);
  });

  it('produces a NEW object when XR is active and does not mutate the input', () => {
    const q = fullQuality();
    const gated = applyXrGating(q, true);
    expect(gated).not.toBe(q);
    expect(q.dpr).toEqual([1, 2]);
    expect(q.ibl).toBe(true);
    expect(q.cloudLayer).toBe(true);
  });

  it('pins dpr to [1, 1] inside XR — the session owns framebuffer scaling', () => {
    expect(applyXrGating(fullQuality(), true).dpr).toEqual([1, 1]);
  });

  it('forces IBL and the cloud layer off inside XR (tier-0/1 semantics)', () => {
    const gated = applyXrGating(fullQuality(), true);
    expect(gated.ibl).toBe(false);
    expect(gated.cloudLayer).toBe(false);
  });

  it('leaves tier, label, isSoftware, source, normalMaps, nightLights and starCount unchanged', () => {
    const q = fullQuality();
    const gated = applyXrGating(q, true);
    expect(gated.tier).toBe(q.tier);
    expect(gated.label).toBe(q.label);
    expect(gated.isSoftware).toBe(q.isSoftware);
    expect(gated.source).toBe(q.source);
    expect(gated.normalMaps).toBe(q.normalMaps);
    expect(gated.nightLights).toBe(q.nightLights);
    expect(gated.starCount).toBe(q.starCount);
  });

  it('applies the same overlay to every tier (tier math is an overlay, not a re-derivation)', () => {
    for (const q of [fullQuality(), reducedQuality(), safeQuality()]) {
      const gated = applyXrGating(q, true);
      expect(gated.tier).toBe(q.tier);
      expect(gated.dpr).toEqual([1, 1]);
      expect(gated.ibl).toBe(false);
      expect(gated.cloudLayer).toBe(false);
    }
  });
});

describe('A52: tier derivation regression guard (gating must not rewrite it)', () => {
  beforeEach(() => {
    try {
      window.localStorage.removeItem('orbitdeck.quality');
    } catch {
      /* private-mode jsdom */
    }
  });

  it('hardware probe resolves to tier 2 "full"', () => {
    expect(resolveQualityTier({ isSoftware: false })).toMatchObject({
      tier: 2,
      label: 'full',
      dpr: [1, 2],
      ibl: true,
    });
  });

  it('software probe resolves to tier 0 "safe"', () => {
    expect(resolveQualityTier({ isSoftware: true })).toMatchObject({
      tier: 0,
      label: 'safe',
      dpr: [1, 1],
      ibl: false,
      cloudLayer: false,
    });
  });
});