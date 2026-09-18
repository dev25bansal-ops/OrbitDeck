import React, { createContext, useContext } from 'react';
import { useThree } from '@react-three/fiber';
import { useMemo, useLayoutEffect } from 'react';
import { getGpuCapabilities, GpuCapabilities } from './gpuCapabilities';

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

/** Publishes the probe result (measured inside the Canvas) to the whole subtree. */
export function GpuProbe({ onProbe }: { onProbe: (caps: GpuCaps) => void }) {
  const { gl } = useThree();
  const gpu = useMemo(() => getGpuCapabilities(gl), [gl]);
  useLayoutEffect(() => onProbe(gpu), [gpu, onProbe]);
  return null;
}