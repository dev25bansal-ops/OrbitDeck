/**
 * Viewer-scoped React surfaces. W59: this module keeps exactly ONE export —
 * the `GpuProbe` component — because `react/only-export-components` (Vite Fast
 * Refresh) requires it, and it cannot hot-reload a module that also exports
 * contexts and hooks. See `viewerContexts.ts` for everything that moved out.
 */
import React, { useMemo, useLayoutEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { getGpuCapabilities } from './gpuCapabilities';
import { type GpuCaps } from './viewerContexts';

/** Publishes the probe result (measured inside the Canvas) to the whole subtree. */
export function GpuProbe({ onProbe }: { onProbe: (caps: GpuCaps) => void }) {
  const { gl } = useThree();
  const gpu = useMemo(() => getGpuCapabilities(gl), [gl]);
  useLayoutEffect(() => onProbe(gpu), [gpu, onProbe]);
  return null;
}