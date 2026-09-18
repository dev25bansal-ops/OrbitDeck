/**
 * OrbitDeck GPU Capability Probe
 *
 * On real GPUs we enable the full physically-based realism stack:
 *   - PMREM image-based lighting (IBL) generated from a procedural space environment
 *   - Tangent-space normal maps for Kapton MLI relief
 *
 * On software rasterisers (SwiftShader, llvmpipe, Microsoft Basic Render,
 * Mesa softpipe) those shader programs fail to validate and take the whole
 * WebGL context down with them (CONTEXT_LOST_WEBGL). We therefore probe the
 * renderer string once and degrade gracefully: plain PBR lighting instead of
 * IBL, no normal maps. Visual fidelity is preserved on real hardware, and the
 * viewer stays alive everywhere.
 */

import * as THREE from 'three';

export interface GpuCapabilities {
  renderer: string;
  vendor: string;
  isSoftware: boolean;
  supportsIbl: boolean;
  supportsNormalMaps: boolean;
  maxTextureSize: number;
}

let cached: GpuCapabilities | null = null;

const SOFTWARE_MARKERS = [
  'swiftshader',
  'llvmpipe',
  'softpipe',
  'software',
  'microsoft basic render',
  'mesa offscreen',
  'virgl',
];

function readDebugInfo(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  let vendor = '';
  let renderer = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      vendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) ?? '');
      renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
    }
  } catch {
    /* extension unavailable — fall through to generic params */
  }
  if (!renderer) {
    try {
      vendor = String(gl.getParameter(gl.VENDOR) ?? '');
      renderer = String(gl.getParameter(gl.RENDERER) ?? '');
    } catch {
      /* ignore */
    }
  }
  return { vendor, renderer };
}

/**
 * Probe the active WebGL renderer once and cache the result.
 * Safe to call from React render/effects.
 */
export function getGpuCapabilities(gl?: THREE.WebGLRenderer): GpuCapabilities {
  if (cached) return cached;

  let vendor = '';
  let renderer = '';
  let maxTextureSize = 2048;

  const ctx: WebGLRenderingContext | WebGL2RenderingContext | undefined =
    gl?.getContext?.() ?? undefined;

  if (ctx) {
    const info = readDebugInfo(ctx);
    vendor = info.vendor;
    renderer = info.renderer;
    try {
      maxTextureSize = Number(ctx.getParameter(ctx.MAX_TEXTURE_SIZE)) || 2048;
    } catch {
      /* keep default */
    }
  }

  const haystack = `${vendor} ${renderer}`.toLowerCase();
  const isSoftware = SOFTWARE_MARKERS.some((m) => haystack.includes(m));

  cached = {
    vendor,
    renderer,
    isSoftware,
    supportsIbl: !isSoftware,
    supportsNormalMaps: !isSoftware,
    maxTextureSize,
  };

  if (isSoftware) {
    console.warn(
      `[OrbitDeck] Software WebGL detected ("${renderer || 'unknown'}"). ` +
        'Degrading to standard PBR lighting (IBL + normal maps disabled) to keep the 3D twin stable.'
    );
  }

  return cached;
}

/** Test-only helper: forget the cached probe. */
export function __resetGpuCapabilities() {
  cached = null;
}
