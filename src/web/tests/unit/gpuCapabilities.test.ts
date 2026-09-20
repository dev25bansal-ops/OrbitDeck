/**
 * D11: GPU capability probe test depth.
 * Covers getGpuCapabilities, software detection, IBL/normal-map gating,
 * contextless probe, caching, and __resetGpuCapabilities.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getGpuCapabilities, __resetGpuCapabilities, type GpuCapabilities } from '../../src/components/3d/gpuCapabilities';

function makeMockGL(opts: {
  vendor?: string;
  renderer?: string;
  maxTextureSize?: number;
  debugInfo?: boolean;
}): { gl: WebGLRenderingContext; renderer: unknown } {
  const ext = { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 };
  const gl = {
    // WebGL constants as properties (the code reads ctx.VENDOR, ctx.RENDERER, etc.)
    VENDOR: 0x1F00,
    RENDERER: 0x1F01,
    MAX_TEXTURE_SIZE: 0x0D33,
    getExtension: vi.fn((name: string) => (name === 'WEBGL_debug_renderer_info' && opts.debugInfo !== false) ? ext : null),
    getParameter: vi.fn((param: number) => {
      if (param === ext.UNMASKED_VENDOR_WEBGL) return opts.vendor ?? '';
      if (param === ext.UNMASKED_RENDERER_WEBGL) return opts.renderer ?? '';
      if (param === 0x1F00 /* VENDOR */) return opts.vendor ?? '';
      if (param === 0x1F01 /* RENDERER */) return opts.renderer ?? '';
      if (param === 0x0D33 /* MAX_TEXTURE_SIZE */) return opts.maxTextureSize ?? 4096;
      return null;
    }),
  } as unknown as WebGLRenderingContext;

  const renderer = { getContext: vi.fn(() => gl) };
  return { gl, renderer };
}

describe('D11: getGpuCapabilities', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    __resetGpuCapabilities();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('returns hardware-capable result for a real GPU', () => {
    const { renderer } = makeMockGL({ vendor: 'NVIDIA', renderer: 'NVIDIA GeForce RTX 4090' });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.vendor).toBe('NVIDIA');
    expect(caps.renderer).toBe('NVIDIA GeForce RTX 4090');
    expect(caps.isSoftware).toBe(false);
    expect(caps.supportsIbl).toBe(true);
    expect(caps.supportsNormalMaps).toBe(true);
    expect(caps.maxTextureSize).toBe(4096);
  });

  it('detects SwiftShader as software and disables IBL + normal maps', () => {
    const { renderer } = makeMockGL({ vendor: 'Google Inc.', renderer: 'SwiftShader' });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.isSoftware).toBe(true);
    expect(caps.supportsIbl).toBe(false);
    expect(caps.supportsNormalMaps).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Software WebGL'));
  });

  it('detects llvmpipe as software', () => {
    const { renderer } = makeMockGL({ vendor: 'VMware', renderer: 'llvmpipe (LLVM 15.0)' });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.isSoftware).toBe(true);
    expect(caps.supportsIbl).toBe(false);
  });

  it('detects Microsoft Basic Render Driver as software', () => {
    const { renderer } = makeMockGL({ vendor: 'Microsoft', renderer: 'Microsoft Basic Render Driver' });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.isSoftware).toBe(true);
    expect(caps.supportsNormalMaps).toBe(false);
  });

  it('detects Mesa softpipe as software', () => {
    const { renderer } = makeMockGL({ vendor: 'Mesa', renderer: 'softpipe' });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.isSoftware).toBe(true);
  });

  it('detects VirGL as software', () => {
    const { renderer } = makeMockGL({ vendor: 'Mesa', renderer: 'VirGL (AMD Radeon)' });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.isSoftware).toBe(true);
  });

  it('does not flag Intel integrated GPU as software', () => {
    const { renderer } = makeMockGL({ vendor: 'Intel', renderer: 'Intel(R) UHD Graphics 630' });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.isSoftware).toBe(false);
    expect(caps.supportsIbl).toBe(true);
  });

  it('reads maxTextureSize from GL', () => {
    const { renderer } = makeMockGL({ vendor: 'AMD', renderer: 'AMD Radeon RX 7900', maxTextureSize: 16384 });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.maxTextureSize).toBe(16384);
  });

  it('falls back to generic VENDOR/RENDERER when debug extension unavailable', () => {
    const { renderer } = makeMockGL({ vendor: 'Google Inc.', renderer: 'WebKit WebGL', debugInfo: false });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.vendor).toBe('Google Inc.');
    expect(caps.renderer).toBe('WebKit WebGL');
  });

  it('caches the result after first probe', () => {
    const { renderer } = makeMockGL({ vendor: 'NVIDIA', renderer: 'RTX 3080' });
    const caps1 = getGpuCapabilities(renderer as never);
    const caps2 = getGpuCapabilities();

    expect(caps1).toBe(caps2); // same object reference
  });

  it('__resetGpuCapabilities clears the cache', () => {
    const { renderer } = makeMockGL({ vendor: 'NVIDIA', renderer: 'RTX 3080' });
    getGpuCapabilities(renderer as never);
    __resetGpuCapabilities();

    const { renderer: renderer2 } = makeMockGL({ vendor: 'AMD', renderer: 'RX 7900' });
    const caps = getGpuCapabilities(renderer2 as never);
    expect(caps.vendor).toBe('AMD');
  });
});

describe('D11: contextless probe', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    __resetGpuCapabilities();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('returns a default hardware-capable result when no GL context provided', () => {
    const caps = getGpuCapabilities();

    expect(caps.isSoftware).toBe(false);
    expect(caps.supportsIbl).toBe(true);
    expect(caps.maxTextureSize).toBe(2048);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('without a WebGL context'));
  });

  it('does NOT cache the contextless result (A16-M2)', () => {
    getGpuCapabilities(); // contextless — warns, returns default

    // Now probe with a real software GL — should detect software, not get cached hardware default
    const { renderer } = makeMockGL({ vendor: 'Google Inc.', renderer: 'SwiftShader' });
    const caps = getGpuCapabilities(renderer as never);

    expect(caps.isSoftware).toBe(true);
    expect(caps.supportsIbl).toBe(false);
  });

  it('warns only once for repeated contextless calls', () => {
    getGpuCapabilities();
    getGpuCapabilities();
    getGpuCapabilities();

    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
