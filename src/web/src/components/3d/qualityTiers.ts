/**
 * ENH-02: 3D quality tiers — codified degradation keyed off the GPU probe.
 *
 * Before this module, "software rasteriser" handling was ad-hoc: the
 * gpuCapabilities probe flipped exactly two switches (IBL, normal maps) and
 * every other cost (device pixel ratio, cloud layer, night lights, star
 * field) rendered at full detail everywhere, including CI's SwiftShader
 * runner and the demo laptop. This module names the three tiers and derives
 * them ONCE from the existing probe (plus an explicit user override), so the
 * viewer, the space environment and the perf gate all agree on what is
 * rendering.
 *
 *   tier 2 "full"    — hardware GPU, no override: everything on.
 *   tier 1 "reduced" — hardware GPU, user asked (see overrides below):
 *                      lower DPR cap, no IBL, no drifting clouds.
 *   tier 0 "safe"    — software rasteriser OR explicit override: DPR 1,
 *                      no IBL/normal maps, no cloud layer, no night lights,
 *                      sparse starfield.
 *
 * Overrides (checked in order, first wins):
 *   1. `?quality=full|reduced|safe` query parameter  (demo-day escape hatch)
 *   2. `localStorage.orbitdeck.quality`              (sticky user setting)
 *
 * The viewer toolbar's render-quality selector is what WRITES (2) and
 * re-resolves the tier live via {@link tierToQuality}; without it the key
 * could only be set by hand and tier 1 in particular was unreachable from
 * the UI (the probe only ever resolves 0 or 2).
 *
 * Note on the satellite model itself: the GLB vs procedural choice is
 * availability-driven (SatelliteModelGLTF checks the asset with a HEAD
 * request and falls back). Tiers deliberately do not force a swap — the GLB
 * path is already the cheaper per-frame one and forcing it when the asset is
 * absent is impossible.
 */

import type { GpuCapabilities } from './gpuCapabilities';

export type QualityTier = 0 | 1 | 2;

export interface ResolvedQuality {
  tier: QualityTier;
  /** Human label for HUD/overlay display. */
  label: 'safe' | 'reduced' | 'full';
  isSoftware: boolean;
  /** What resolved the tier — useful to show in the dev overlay. */
  source: 'probe' | 'query-param' | 'localStorage';
  /** Canvas devicePixelRatio cap: [min, max] tuple for R3F `dpr`. */
  dpr: [number, number];
  /** PMREM image-based lighting (probe already gates this on software). */
  ibl: boolean;
  /** Tangent-space normal maps (probe already gates this on software). */
  normalMaps: boolean;
  /** Semi-transparent drifting cloud sphere. */
  cloudLayer: boolean;
  /** City-lights emissive map on the night side. */
  nightLights: boolean;
  /** Starfield point count (drei <Stars count>). */
  starCount: number;
}

const TIER_FULL: Omit<ResolvedQuality, 'tier' | 'label' | 'isSoftware' | 'source'> = {
  dpr: [1, 2],
  ibl: true,
  normalMaps: true,
  cloudLayer: true,
  nightLights: true,
  starCount: 1500,
};

export function tierToQuality(
  tier: QualityTier,
  meta: { isSoftware: boolean; source: ResolvedQuality['source'] }
): ResolvedQuality {
  if (tier === 2) return { ...TIER_FULL, tier: 2, label: 'full', ...meta };
  if (tier === 1)
    return {
      ...TIER_FULL,
      tier: 1,
      label: 'reduced',
      ...meta,
      dpr: [0.75, 1.25],
      ibl: false,
      cloudLayer: false,
      starCount: 800,
    };
  return {
    ...TIER_FULL,
    tier: 0,
    label: 'safe',
    ...meta,
    dpr: [1, 1],
    ibl: false,
    normalMaps: false,
    cloudLayer: false,
    nightLights: false,
    starCount: 400,
  };
}

/** Read the user override, if any. Query parameter beats localStorage. */
function readOverride(): { tier: QualityTier; source: ResolvedQuality['source'] } | null {
  try {
    if (typeof window !== 'undefined') {
      const q = new URLSearchParams(window.location.search).get('quality');
      if (q === 'full') return { tier: 2, source: 'query-param' };
      if (q === 'reduced') return { tier: 1, source: 'query-param' };
      if (q === 'safe') return { tier: 0, source: 'query-param' };
      const stored = window.localStorage.getItem(QUALITY_STORAGE_KEY);
      if (stored === 'full') return { tier: 2, source: 'localStorage' };
      if (stored === 'reduced') return { tier: 1, source: 'localStorage' };
      if (stored === 'safe') return { tier: 0, source: 'localStorage' };
    }
  } catch {
    /* SSR/jsdom/private-mode — no override */
  }
  return null;
}

/**
 * Resolve the tier from the GPU probe (or a raw caps-shaped object in
 * tests). Pure apart from the override read; cached by the caller.
 */
export function resolveQualityTier(caps: Pick<GpuCapabilities, 'isSoftware'>): ResolvedQuality {
  const override = readOverride();
  if (override) {
    return tierToQuality(override.tier, { isSoftware: caps.isSoftware, source: override.source });
  }
  return tierToQuality(caps.isSoftware ? 0 : 2, { isSoftware: caps.isSoftware, source: 'probe' });
}

/** localStorage key for the sticky user tier (`full` | `reduced` | `safe`). */
export const QUALITY_STORAGE_KEY = 'orbitdeck.quality';

/** The three user-selectable tiers, low → high, for the viewer selector. */
export const QUALITY_TIER_OPTIONS: { label: ResolvedQuality['label']; tier: QualityTier }[] = [
  { label: 'safe', tier: 0 },
  { label: 'reduced', tier: 1 },
  { label: 'full', tier: 2 },
];

/**
 * Persist the user's tier choice. Follows the app's settings pattern
 * (`orbitdeck.wmMode` in MccWorkspace): a bare string token, best-effort —
 * a storage failure (private mode, jsdom) leaves the in-session choice live
 * and never throws. The `?quality=` query parameter still wins at probe
 * time (see {@link resolveQualityTier}); once the user picks here, the
 * pick supersedes both the probe and any pre-existing stored value.
 */
export function persistQualityTier(label: ResolvedQuality['label']): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(QUALITY_STORAGE_KEY, label);
    }
  } catch {
    /* private mode — in-session only */
  }
}

/**
 * A52 / audit 2.2 XR gating: overlay applied to the resolved tier while an
 * immersive session presents. Returns the SAME object when xrActive is false
 * (reference-stable, so memoized canvas stages skip re-render); inside XR it
 * returns a new object with:
 *   * dpr -> [1, 1]   — the XR session owns framebuffer scaling via
 *     session.updateRenderScale(); the canvas dpr must not double-apply it.
 *   * ibl -> false    — Quest-class Adreno GPUs skip the PMREM/IBL cost
 *     (tier-0/1 semantics; the desktop probe result is still GPU-valid).
 *   * cloudLayer -> false — the 64x64 transparent overdraw sphere goes.
 * The tier/label/starCount/nightLights math is deliberately unchanged — this
 * is a pure signal overlay, not a tier re-derivation.
 */
export function applyXrGating(
  quality: ResolvedQuality,
  xrActive: boolean
): ResolvedQuality {
  if (!xrActive) return quality;
  return {
    ...quality,
    dpr: [1, 1],
    ibl: false,
    cloudLayer: false,
  };
}
