/**
 * W59 — `gpuCapabilities.ts`: the software-rasteriser degrade path.
 *
 * WHY THIS MATTERS (the operator-visible half of the file's own header)
 * On a software rasteriser (SwiftShader, llvmpipe, Microsoft Basic Render) the
 * IBL and normal-map shader programs fail to validate and take the whole WebGL
 * context down. `getGpuCapabilities` is the single place that decides whether
 * that happens, and it had ZERO coverage — including its cache, which is the
 * part that silently and permanently changes the answer for the rest of the
 * session.
 *
 * The A16-M2 comment records a real shipped defect: caching a context-less
 * probe fabricated a "hardware-capable" result on the first stray call and
 * PERMANENTLY masked SwiftShader for every later in-canvas probe. That is a
 * cache-poisoning bug, so the cache behaviour is the load-bearing part of this
 * suite: `__resetGpuCapabilities` must be called between cases or the whole
 * file passes for the wrong reason (this is the anti-vacuity rule from
 * GuidanceVectorsSun.test.ts applied to a module-scoped singleton).
 *
 * No WebGL context exists in jsdom, so the GL surface is a hand-rolled stub —
 * the module only ever calls `getExtension` / `getParameter` / `MAX_TEXTURE_SIZE`,
 * which is a small enough surface to model exactly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getGpuCapabilities, __resetGpuCapabilities } from './gpuCapabilities';

/** A GL context stub exposing exactly the surface the module reads. */
function makeGl(opts: {
  vendor?: string;
  renderer?: string;
  maxTextureSize?: unknown;
  hasDebugExt?: boolean;
  throwOnDebug?: boolean;
  throwOnMax?: boolean;
}): { gl: unknown; debugInfoCalls: () => number } {
  let debugInfoCalls = 0;
  const ext = { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 };
  const gl = {
    getExtension: (name: string) => {
      if (name !== 'WEBGL_debug_renderer_info') return null;
      debugInfoCalls += 1;
      if (opts.throwOnDebug) throw new Error('extension unavailable');
      return opts.hasDebugExt === false ? null : ext;
    },
    // W59: all FOUR pnames must be modelled. The debug extension's unmasked
    // enums (0x9245/0x9246) and the plain VENDOR/RENDERER enums (0x1F00/0x1F01)
    // are DISTINCT keys — the fallback path reads the latter, and a stub that
    // only served the former returned `undefined` for it, which made two
    // fallback cases fail for a reason that had nothing to do with the module.
    getParameter: (p: number) => {
      if (p === ext.UNMASKED_VENDOR_WEBGL) return opts.vendor;
      if (p === ext.UNMASKED_RENDERER_WEBGL) return opts.renderer;
      if (p === 0x1f00) return opts.vendor; // gl.VENDOR
      if (p === 0x1f01) return opts.renderer; // gl.RENDERER
      if (opts.throwOnMax) throw new Error('no MAX_TEXTURE_SIZE');
      // MAX_TEXTURE_SIZE = 0x0D33
      return p === 0x0d33 ? opts.maxTextureSize : undefined;
    },
    VENDOR: 0x1f00,
    RENDERER: 0x1f01,
    MAX_TEXTURE_SIZE: 0x0d33,
  };
  return { gl, debugInfoCalls: () => debugInfoCalls };
}

/** Minimal WebGLRenderer stand-in — the module only calls `getContext()`. */
function makeRenderer(gl: unknown): { getContext: () => unknown } {
  return { getContext: () => gl };
}

beforeEach(() => {
  __resetGpuCapabilities();
});

afterEach(() => {
  __resetGpuCapabilities();
  vi.restoreAllMocks();
});

describe('getGpuCapabilities — software rasteriser detection', () => {
  it('flags every documented software marker and DEGRADES both features', () => {
    // The whole point of the file: on these renderers the shader programs take
    // the context down, so BOTH flags must be false. If either stayed true the
    // viewer dies on exactly the machines this was written to keep alive.
    const markers = [
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))',
      'llvmpipe (LLVM 15.0.7, 256 bits)',
      'softpipe',
      'Microsoft Basic Render Driver',
      'Mesa Offscreen',
      'virgl',
    ];
    for (const renderer of markers) {
      __resetGpuCapabilities();
      const { gl } = makeGl({ vendor: 'Google Inc.', renderer });
      const caps = getGpuCapabilities(makeRenderer(gl) as never);
      expect(caps.isSoftware, `renderer "${renderer}" must be detected`).toBe(true);
      expect(caps.supportsIbl, `IBL must be disabled for "${renderer}"`).toBe(false);
      expect(caps.supportsNormalMaps, `normal maps must be disabled for "${renderer}"`).toBe(false);
    }
  });

  it('detection is CASE-INSENSITIVE — a differently-cased marker still degrades', () => {
    // The haystack is lowercased; a renderer string that capitalises
    // differently (very common across ANGLE builds) must not slip through and
    // take the context down.
    for (const renderer of ['SWIFTSHADER', 'Swiftshader', 'LLVMpipe', 'VIRGL']) {
      __resetGpuCapabilities();
      const { gl } = makeGl({ vendor: 'x', renderer });
      expect(getGpuCapabilities(makeRenderer(gl) as never).isSoftware, renderer).toBe(true);
    }
  });

  it('a real GPU keeps BOTH features enabled and reads maxTextureSize', () => {
    const { gl } = makeGl({
      vendor: 'NVIDIA Corporation',
      renderer: 'NVIDIA GeForce RTX 4070',
      maxTextureSize: 16384,
    });
    const caps = getGpuCapabilities(makeRenderer(gl) as never);
    expect(caps.isSoftware).toBe(false);
    expect(caps.supportsIbl).toBe(true);
    expect(caps.supportsNormalMaps).toBe(true);
    expect(caps.maxTextureSize).toBe(16384);
    expect(caps.vendor).toBe('NVIDIA Corporation');
  });

  it('WARNS once when degrading — a silent degrade is indistinguishable from a bug', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { gl } = makeGl({ vendor: 'Google', renderer: 'SwiftShader' });
    getGpuCapabilities(makeRenderer(gl) as never);
    const degrade = warn.mock.calls.filter((c) => String(c[0]).includes('Software WebGL'));
    expect(degrade.length, 'the operator is told why fidelity dropped').toBe(1);
  });

  it('does NOT warn for a hardware GPU (the degrade message must not fire)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { gl } = makeGl({ vendor: 'NVIDIA', renderer: 'RTX 4070' });
    getGpuCapabilities(makeRenderer(gl) as never);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('Software WebGL'))).toHaveLength(0);
  });
});

describe('getGpuCapabilities — debug-info extension fallbacks', () => {
  it('falls back to VENDOR/RENDERER when the debug extension is absent', () => {
    // The fallback branch exists because Safari and some embedded contexts do
    // not expose WEBGL_debug_renderer_info at all. Without the fallback the
    // probe would read empty strings and — critically — could not detect
    // SwiftShader on exactly the platforms most likely to need the degrade.
    const { gl } = makeGl({
      vendor: 'Google Inc. (Software)',
      renderer: 'SwiftShader',
      hasDebugExt: false,
    });
    const caps = getGpuCapabilities(makeRenderer(gl) as never);
    expect(caps.renderer).toBe('SwiftShader');
    expect(caps.isSoftware, 'the degrade still triggers via the fallback path').toBe(true);
  });

  it('survives a THROWING getExtension and still detects via the fallback', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { gl } = makeGl({ vendor: 'Google', renderer: 'llvmpipe', throwOnDebug: true });
    const caps = getGpuCapabilities(makeRenderer(gl) as never);
    expect(caps.renderer).toBe('llvmpipe');
    expect(caps.isSoftware).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('maxTextureSize falls back to 2048 when the query throws or is non-numeric', () => {
    // `Number(...) || 2048` covers both. A 0 (which some drivers report for a
    // not-yet-ready context) must also fall back rather than propagate a 0 that
    // would size every texture to nothing.
    for (const maxTextureSize of [undefined, null, 0, Number.NaN, 'not-a-number']) {
      __resetGpuCapabilities();
      const { gl } = makeGl({ vendor: 'v', renderer: 'r', maxTextureSize });
      expect(
        getGpuCapabilities(makeRenderer(gl) as never).maxTextureSize,
        `maxTextureSize=${String(maxTextureSize)}`,
      ).toBe(2048);
    }
    __resetGpuCapabilities();
    const { gl } = makeGl({ vendor: 'v', renderer: 'r', throwOnMax: true });
    expect(getGpuCapabilities(makeRenderer(gl) as never).maxTextureSize).toBe(2048);
  });
});

describe('getGpuCapabilities — the A16-M2 cache contract', () => {
  it('a context-less probe is NEVER cached (it must not poison the real probe)', () => {
    // THE shipped bug (A16-M2): a stray `useGpu()` outside the Canvas provider
    // cached a fabricated hardware-capable result, permanently masking
    // SwiftShader for the real in-canvas probe. Red-on-revert: restore the old
    // `cached = result` on the context-less path and this goes red.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const contextless = getGpuCapabilities();
    // A context-less probe is deliberately optimistic (it has no evidence of
    // software rendering) …
    expect(contextless.isSoftware).toBe(false);
    expect(contextless.maxTextureSize).toBe(2048);
    // … and it says so, exactly once.
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('without a WebGL context'))).toHaveLength(1);

    // THE CLAIM: the real, context-backed probe still measures SwiftShader.
    const { gl } = makeGl({ vendor: 'Google', renderer: 'SwiftShader' });
    const real = getGpuCapabilities(makeRenderer(gl) as never);
    expect(real.isSoftware, 'the context-less default must not have poisoned the cache').toBe(true);
    expect(real.supportsIbl).toBe(false);
  });

  it('a context-less probe does not cache, and does not freeze `live` (repeated calls stay uncached)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const first = getGpuCapabilities();
    const second = getGpuCapabilities();
    // Never the cached object — each call builds a fresh default.
    expect(first).not.toBe(second);
  });

  it('a REAL probe IS cached — the expensive path runs once', () => {
    const { gl, debugInfoCalls } = makeGl({ vendor: 'v', renderer: 'RTX 4070' });
    const renderer = makeRenderer(gl);
    const a = getGpuCapabilities(renderer as never);
    const callsAfterFirst = debugInfoCalls();
    const b = getGpuCapabilities(renderer as never);
    // Same object back, and NO further extension queries — that is the cache.
    expect(b).toBe(a);
    expect(debugInfoCalls(), 'the renderer string is read exactly once').toBe(callsAfterFirst);
  });

  it('__resetGpuCapabilities clears BOTH the cache and the one-shot warn flag', () => {
    // If the warn flag leaked, a second context-less call after a reset would
    // stay silent and the operator would lose the diagnostic entirely.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getGpuCapabilities();
    warn.mockClear();
    __resetGpuCapabilities();
    getGpuCapabilities();
    expect(
      warn.mock.calls.filter((c) => String(c[0]).includes('without a WebGL context')),
      'the diagnostic re-arms after a reset',
    ).toHaveLength(1);
  });

  it('a null-ish renderer is treated as context-less, not as a crash', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // `gl?.getContext?.()` — a renderer without the method must not throw.
    expect(() => getGpuCapabilities({} as never)).not.toThrow();
    expect(getGpuCapabilities({} as never).maxTextureSize).toBe(2048);
    expect(warn).toHaveBeenCalled();
  });
});