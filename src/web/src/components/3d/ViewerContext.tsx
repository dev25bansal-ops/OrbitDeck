import React, { createContext, useContext } from 'react';
import { useThree } from '@react-three/fiber';
import { useMemo, useLayoutEffect } from 'react';
import { getGpuCapabilities, GpuCapabilities } from './gpuCapabilities';
import { applyXrGating, type ResolvedQuality } from './qualityTiers';

/**
 * Re-exported GPU capability types so consumers can import them from a single
 * viewer-scoped module rather than reaching into the gpuCapabilities module
 * directly. This keeps the ViewerContext surface cohesive.
 */
export type GpuCaps = GpuCapabilities;

/**
 * Context so sibling subtrees (the spacecraft mesh and the space environment)
 * share one GPU capability probe without re-querying the WebGL driver.
 */
export const GpuContext = createContext<GpuCaps | null>(null);

export function useGpu(): GpuCaps {
  return useContext(GpuContext) ?? getGpuCapabilities();
}

/**
 * A16-M1: ENH-02 quality tier published to the canvas subtree. Consumers
 * gate realism features via `useQualityFeature` so a user-chosen tier 1
 * ("reduced" — IBL off on real hardware) actually reaches the mesh and
 * environment, not just the DPR/cloud/star knobs.
 */
export const QualityContext = createContext<ResolvedQuality | null>(null);

export function useQuality(): ResolvedQuality | null {
  return useContext(QualityContext);
}

/**
 * The tier-vs-probe resolution used by every realism consumer:
 * `quality?.ibl ?? gpu.supportsIbl` / `quality?.normalMaps ??
 * gpu.supportsNormalMaps`. Outside the provider (tests, SSR) it degrades to
 * the raw probe, preserving the pre-A16 behaviour.
 */
export function useQualityFeature(): { ibl: boolean; normalMaps: boolean } {
  const quality = useQuality();
  const gpu = useGpu();
  return {
    ibl: quality?.ibl ?? gpu.supportsIbl,
    normalMaps: quality?.normalMaps ?? gpu.supportsNormalMaps,
  };
}

/**
 * A52 / audit 2.2: consumes the viewer's `xrActive` signal so the whole
 * canvas subtree (Canvas `dpr` + `QualityContext` consumers) sees the
 * XR-gated tier while an immersive-VR session presents. When XR is off it
 * returns the input unchanged — reference-equal, so the memoized canvas
 * stage and every context consumer skip their re-render and the desktop
 * experience stays byte-identical.
 */
export function useXrGatedQuality(
  quality: ResolvedQuality | null,
  xrActive: boolean
): ResolvedQuality | null {
  return useMemo(
    () => (quality && xrActive ? applyXrGating(quality, true) : quality),
    [quality, xrActive]
  );
}

/** Publishes the probe result (measured inside the Canvas) to the whole subtree. */
export function GpuProbe({ onProbe }: { onProbe: (caps: GpuCaps) => void }) {
  const { gl } = useThree();
  const gpu = useMemo(() => getGpuCapabilities(gl), [gl]);
  useLayoutEffect(() => onProbe(gpu), [gpu, onProbe]);
  return null;
}