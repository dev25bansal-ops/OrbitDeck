// Regression test for 3D viewer core exports and procedural texture generators.
// Verifies the public surface that the rest of the app and downstream tests rely on.

import { describe, it, expect, beforeAll } from 'vitest';
import * as THREE from 'three';
import { Satellite3DViewerR3F } from '../../src/components/3d/Satellite3DViewerR3F';
import {
  getGpuCapabilities,
  __resetGpuCapabilities,
} from '../../src/components/3d/gpuCapabilities';
import {
  getGoldMLITexture,
  getEarthTexture,
  getMLINormalMap,
} from '../../src/components/3d/proceduralTextures';

/* ---------- Minimal Canvas2D stub for JSDOM ----------
 * JSDOM ships HTMLCanvasElement but its getContext('2d') is unimplemented,
 * and proceduralTextures.ts calls canvas.getContext('2d')! unconditionally.
 * We install the same minimal stub the proceduralTextures.test.ts file uses
 * so this regression test is self-sufficient when run in isolation.
 */
beforeAll(() => {
  const proto = HTMLCanvasElement.prototype as unknown as {
    getContext: (id: string) => unknown;
  };
  const original = proto.getContext;
  proto.getContext = function (id: string): unknown {
    if (id === '2d') {
      return {
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        fillRect: () => {},
        clearRect: () => {},
        strokeRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        ellipse: () => {},
        fill: () => {},
        stroke: () => {},
        closePath: () => {},
        createLinearGradient: () => ({ addColorStop: () => {} }),
        createRadialGradient: () => ({ addColorStop: () => {} }),
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
        putImageData: () => {},
      };
    }
    return original ? original.call(this, id) : null;
  };
});

describe('3D Scene Module Exports', () => {
  it('exposes Satellite3DViewerR3F as a function component', () => {
    expect(typeof Satellite3DViewerR3F).toBe('function');
  });
});

describe('GPU Capability Probe', () => {
  it('returns the documented GpuCapabilities shape', () => {
    // Reset the cache so we observe the actual current environment, not a
    // probe result that some other test file may have cached.
    __resetGpuCapabilities();
    const caps = getGpuCapabilities();

    expect(caps, 'caps should be an object').toBeTypeOf('object');
    expect(caps, 'caps should not be null').not.toBeNull();

    // 6 documented fields: renderer, vendor, isSoftware, supportsIbl,
    // supportsNormalMaps, maxTextureSize. Only 3 are booleans.
    expect(caps.renderer, 'renderer').toBeTypeOf('string');
    expect(caps.vendor, 'vendor').toBeTypeOf('string');
    expect(caps.isSoftware, 'isSoftware').toBeTypeOf('boolean');
    expect(caps.supportsIbl, 'supportsIbl').toBeTypeOf('boolean');
    expect(caps.supportsNormalMaps, 'supportsNormalMaps').toBeTypeOf('boolean');
    expect(caps.maxTextureSize, 'maxTextureSize').toBeTypeOf('number');
    expect(caps.maxTextureSize).toBeGreaterThan(0);

    // In JSDOM there is no WebGL context, so the probe reports software.
    // The two feature flags are derived as the inverse, so they must agree.
    expect(caps.supportsIbl).toBe(!caps.isSoftware);
    expect(caps.supportsNormalMaps).toBe(!caps.isSoftware);
  });

  it('memoises the probe result (second call returns the same reference)', () => {
    __resetGpuCapabilities();
    const a = getGpuCapabilities();
    const b = getGpuCapabilities();
    expect(a).toBe(b);
  });
});

describe('Procedural Texture Generators', () => {
  it('getGoldMLITexture returns a non-null CanvasTexture with positive width', () => {
    const tex = getGoldMLITexture();
    expect(tex).not.toBeNull();
    expect(tex).toBeInstanceOf(THREE.CanvasTexture);
    const img = tex.image as HTMLCanvasElement;
    expect(img.width).toBeGreaterThan(0);
  });

  it('getEarthTexture returns a non-null CanvasTexture with positive width', () => {
    const tex = getEarthTexture();
    expect(tex).not.toBeNull();
    expect(tex).toBeInstanceOf(THREE.CanvasTexture);
    const img = tex.image as HTMLCanvasElement;
    expect(img.width).toBeGreaterThan(0);
  });

  it('getMLINormalMap returns a non-null CanvasTexture', () => {
    const tex = getMLINormalMap();
    expect(tex).not.toBeNull();
    expect(tex).toBeInstanceOf(THREE.CanvasTexture);
    const img = tex.image as HTMLCanvasElement;
    expect(img.width).toBeGreaterThan(0);
  });
});