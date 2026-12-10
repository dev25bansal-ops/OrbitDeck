/**
 * K4-31 (audit 2026-09-30) — determinism spec for the gold-MLI generator.
 *
 * Co-located deliberately: the vitest include list (src/web/vite.config.ts:107)
 * collects module-colocated specs under src/, so this file actually runs.
 *
 * What K4-31 was: `getGoldMLITexture()` added a `(Math.random() - 0.5)` term to
 * EVERY pixel of its micro-crease pass, so the albedo differed on every cold
 * load. The fix seeds a mulberry32 stream advanced once per pixel in a fixed
 * iteration order (same amplitude, same distribution, reproducible bytes).
 *
 * These two cases are the smallest pair that pins the fix:
 *  1. behavioural — two independent generations (cache cleared between them)
 *     must produce byte-identical RGBA buffers, and the buffers must actually
 *     carry the noise (a generator that no-oped would also be "deterministic").
 *  2. behavioural — the PIXEL LOOP must not consume `Math.random`, counted by a
 *     spy armed only for the getImageData→putImageData window. Case 1 alone could
 *     be satisfied by re-mocking Math.random with a seeded stub from outside;
 *     case 2 makes that the tested property instead of an escape hatch, and it is
 *     the assertion the audit item is really about. Draws OUTSIDE that window are
 *     deliberately not counted: three's generateUUID uses Math.random to build
 *     object ids and never touches a pixel.
 *
 * RED input, named explicitly and executed against the backed-up pre-fix bytes
 * (outputs/audit-2026-09-30/backup/L3/proceduralTextures.ts.1, whose gold-MLI
 * body still contains `(Math.random() - 0.5)`):
 *  - case 1 goes RED when the per-pixel draw comes from `Math.random` — the two
 *    buffers differ at essentially every pixel.
 *  - case 2 goes RED with a non-zero draw count. Measured on the pre-fix body
 *    replayed under the same spy: 262144 draws (512*512), versus 0 post-fix.
 */

import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { getGoldMLITexture, getSpaceEnvironmentMap, getEarthClouds } from './proceduralTextures';
import { textureCache } from './proceduralTextures.earth';

/** Cache key declared by getGoldMLITexture(); clearing it forces a rebuild. */
const GOLD_MLI_CACHE_KEY = 'gold_mli_diffuse_v4_aniso';

type StubContext = {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  fillRect: () => void;
  strokeRect: () => void;
  beginPath: () => void;
  moveTo: (_x: number, _y: number) => void;
  lineTo: (_x: number, _y: number) => void;
  arc: () => void;
  fill: () => void;
  stroke: () => void;
  closePath: () => void;
  createLinearGradient: () => { addColorStop: () => void };
  createRadialGradient: () => { addColorStop: () => void };
  getImageData: (_x: number, _y: number, _w: number, _h: number) => ImageDataLike;
  putImageData: (_data: ImageDataLike) => void;
};

type ImageDataLike = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
};

/** The last pixel buffer any stubbed canvas was asked to write back. */
let lastWrittenPixels: Uint8ClampedArray | null = null;

/**
 * True between getImageData() and putImageData() — i.e. exactly while the
 * micro-crease noise loop runs. Scoping the Math.random spy to that window is
 * what makes the assertion precise: constructing a THREE.CanvasTexture itself
 * consumes a handful of Math.random draws for `generateUUID`, so a whole-call
 * count would be a magic-number budget instead of a statement about the pixels.
 */
let insidePixelLoop = false;
let randomDrawsInPixelLoop = 0;

function makeStubContext(): StubContext {
  return {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    fillRect: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    fill: () => {},
    stroke: () => {},
    closePath: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      insidePixelLoop = true;
      return {
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      };
    },
    putImageData: (img: ImageDataLike) => {
      // Close the window BEFORE copying, and copy rather than retain: the
      // generator reuses the object it mutated.
      insidePixelLoop = false;
      lastWrittenPixels = Uint8ClampedArray.from(img.data);
    },
  };
}

let originalGetContext: unknown;

beforeAll(() => {
  // jsdom has no Canvas2D (no `canvas` dependency); stub the one surface
  // getGoldMLITexture touches so the pixel loop really runs and we can read
  // the bytes it writes back.
  const proto = HTMLCanvasElement.prototype as unknown as {
    getContext: (id: string) => unknown;
  };
  originalGetContext = proto.getContext;
  proto.getContext = function getContext(id: string): unknown {
    if (id === '2d') return makeStubContext() as unknown;
    return typeof originalGetContext === 'function'
      ? (originalGetContext as (i: string) => unknown).call(this, id)
      : null;
  };
});

afterAll(() => {
  (HTMLCanvasElement.prototype as unknown as { getContext: unknown }).getContext =
    originalGetContext;
});

/** Force a cold generation and return the pixels it wrote back. */
function generateGoldMliPixels(): Uint8ClampedArray {
  textureCache.delete(GOLD_MLI_CACHE_KEY);
  lastWrittenPixels = null;
  getGoldMLITexture();
  if (!lastWrittenPixels) {
    throw new Error(
      'gold-MLI generator wrote no pixel data — the stub stopped matching the ' +
        'generator. Fix the stub; do not relax this spec.',
    );
  }
  return lastWrittenPixels;
}

describe('proceduralTextures — gold MLI noise is deterministic (K4-31)', () => {
  it('two cold generations of getGoldMLITexture produce byte-identical RGBA', () => {
    const first = generateGoldMliPixels();
    const second = generateGoldMliPixels();

    expect(second.length, 'buffer length must match the 512x512 RGBA canvas').toBe(
      first.length,
    );

    let differing = 0;
    for (let i = 0; i < first.length; i++) {
      if (first[i] !== second[i]) differing++;
    }
    expect(
      differing,
      `seeded noise must be reproducible, but ${differing} of ${first.length} ` +
        'channels changed between two cold generations (Math.random regression?)',
    ).toBe(0);

    // Anti-vacuity: the noise must genuinely reach the pixels. A generator that
    // wrote an all-zero (or all-constant) buffer would satisfy the equality
    // above for the wrong reason.
    let nonZero = 0;
    const distinct = new Set<number>();
    for (let i = 0; i < first.length; i += 4) {
      if (first[i] !== 0) nonZero++;
      distinct.add(first[i]);
      if (distinct.size > 3) break;
    }
    expect(nonZero, 'gold albedo channel must not be all zero').toBeGreaterThan(0);
    expect(distinct.size, 'gold albedo must vary pixel to pixel').toBeGreaterThan(1);
  });

  it('the gold-MLI micro-crease loop never draws from Math.random', () => {
    // Spying inside the getImageData→putImageData window is the behavioural
    // form of the K4-31 invariant: the per-pixel noise must not consume the
    // global RNG. Measured on the backed-up pre-fix bytes: 262144 draws (one per
    // pixel of the 512x512 canvas). Draws outside that window are not counted —
    // three's generateUUID legitimately uses Math.random to build object ids,
    // and they never reach the pixels.
    const spy = vi.spyOn(Math, 'random');
    randomDrawsInPixelLoop = 0;
    spy.mockImplementation(() => {
      if (insidePixelLoop) randomDrawsInPixelLoop++;
      return 0.5;
    });
    try {
      generateGoldMliPixels();
    } finally {
      insidePixelLoop = false;
      spy.mockRestore();
    }
    expect(
      randomDrawsInPixelLoop,
      `K4-31 regression: the micro-crease loop consumed ${randomDrawsInPixelLoop} ` +
        'Math.random draws; it must read from the seeded mulberry32 stream instead',
    ).toBe(0);
  });
});

describe('proceduralTextures — the space starfield is seeded, not rolled (NEW-PTX-2)', () => {
  /**
   * The gold-MLI path (K4-31) is proven pixel-for-pixel above. The space
   * environment cannot be driven that far here: after the canvas work finishes
   * the function hands the canvas to `new THREE.PMREMGenerator(renderer)`, which
   * needs a real WebGL renderer. That is fine for what this invariant needs —
   * every star is drawn BEFORE that line, so a recording 2D context captures the
   * whole starfield and the PMREM call is expected to throw and be swallowed.
   *
   * The assertion is determinism itself: two cold generations must produce an
   * identical star sequence. If the loop went back to `Math.random()`, the two
   * sequences would differ at essentially every star and this test goes red.
   */
  type Star = { x: number; y: number; fill: string };

  const starsFromOneGeneration = (): Star[] => {
    const stars: Star[] = [];
    const proto = HTMLCanvasElement.prototype as unknown as {
      getContext: (id: string, ...rest: unknown[]) => unknown;
    };
    const originalGetContext = proto.getContext;
    const gradient = { addColorStop: () => undefined };
    const state: Record<string, unknown> = {};
    const recorder = new Proxy(state, {
      get: (target, prop) => {
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient;
        if (prop === 'fillRect') {
          return (x: number, y: number, w: number, h: number) => {
            // Stars are the only 1.1 x 1.1 fills in this function.
            if (w === 1.1 && h === 1.1) {
              stars.push({ x, y, fill: String(target.fillStyle) });
            }
          };
        }
        if (prop === 'fillStyle' || prop === 'strokeStyle' || prop === 'lineWidth') return target[prop];
        return () => undefined;
      },
      set: (target, prop, value) => {
        target[prop as string] = value;
        return true;
      },
    });

    proto.getContext = (id: string) =>
      id === '2d' ? recorder : originalGetContext.call(HTMLCanvasElement.prototype, id);
    try {
      // A test double for an external GPU object: the draws under test happen
      // before anything touches the renderer, and the PMREM call afterwards is
      // deliberately allowed to throw.
      const fakeRenderer = {} as unknown as Parameters<typeof getSpaceEnvironmentMap>[0];
      getSpaceEnvironmentMap(fakeRenderer);
    } catch {
      /* expected: PMREMGenerator needs a real renderer; the stars are already recorded */
    } finally {
      proto.getContext = originalGetContext;
    }
    return stars;
  };

  it('records a starfield at all, so the two comparisons below are not vacuous', () => {
    expect(starsFromOneGeneration().length).toBeGreaterThan(0);
  });

  it('two cold generations produce an identical star sequence', () => {
    const a = starsFromOneGeneration();
    const b = starsFromOneGeneration();
    expect(b.length).toBe(a.length);
    expect(b).toEqual(a);
  });

  it('draws 500 stars, matching STARFIELD_COUNT', () => {
    expect(starsFromOneGeneration().length).toBe(500);
  });
});

describe('proceduralTextures — Earth clouds are seeded, not rolled (A1 tick 1c, 2026-12-10)', () => {
  /**
   * K4-31 (gold MLI) and NEW-PTX-2 (starfield) made their generators seeded so
   * the texture is stable across loads. getEarthClouds() was the last
   * Math.random consumer in proceduralTextures.earth.ts: 600 draws per cold
   * generation (3 per polar wisp x 80, 6 per scattered cell x 60) meant the
   * cloud field re-rolled on every cache miss. The fix moves every draw onto
   * one mulberry32(EARTH_CLOUD_SEED) stream, preserving draw order and ranges.
   *
   * Harness mirrors the NEW-PTX-2 starfield block above: a Proxy recorder
   * tolerates the arbitrary property sets (ctx.filter = 'blur(6px)') and
   * method calls (ctx.scale(2,2), gradients) getEarthClouds issues, and
   * captures every ellipse() together with the fillStyle live at fill time.
   * The bands (fillRect + gradient) are not recorded — only ellipse geometry
   * is drawn from the RNG, so identical ellipse sequences pin the invariant.
   *
   * Math.random stub-invariance is the stronger no-draw property (brief §4,
   * preferred over a raw draw count): THREE.CanvasTexture construction
   * legitimately draws a few values for generateUUID, so a whole-call count
   * would be a magic budget. Running generation under Math.random := 0.5 and
   * again under := 0.999 must yield identical ellipse sequences — RED on the
   * pre-fix code, where every coordinate is a scaled Math.random draw.
   *
   * Cache handling: each generation deletes 'earth_clouds_v2' first (forces a
   * cold build); the suite saves the pre-existing cache entry and restores it
   * (or deletes it, if none) in afterAll so sibling suites are not poisoned.
   */
  type CloudEllipse = {
    x: number;
    y: number;
    rx: number;
    ry: number;
    rotation: number;
    fillStyle: string;
  };

  const CLOUD_CACHE_KEY = 'earth_clouds_v2';

  const cloudsFromOneGeneration = (
    randomStub?: () => number,
  ): CloudEllipse[] => {
    const ellipses: CloudEllipse[] = [];
    const proto = HTMLCanvasElement.prototype as unknown as {
      getContext: (id: string, ...rest: unknown[]) => unknown;
    };
    const originalGetContext = proto.getContext;
    const gradient = { addColorStop: () => undefined };
    const state: Record<string, unknown> = {};
    const recorder = new Proxy(state, {
      get: (target, prop) => {
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => gradient;
        }
        if (prop === 'ellipse') {
          return (x: number, y: number, rx: number, ry: number, rotation: number) => {
            ellipses.push({ x, y, rx, ry, rotation, fillStyle: String(target.fillStyle) });
          };
        }
        if (prop === 'fillStyle' || prop === 'strokeStyle' || prop === 'lineWidth') {
          return target[prop];
        }
        return () => undefined;
      },
      set: (target, prop, value) => {
        target[prop as string] = value;
        return true;
      },
    });

    const savedCacheEntry = textureCache.get(CLOUD_CACHE_KEY);
    const hadCacheEntry = textureCache.has(CLOUD_CACHE_KEY);
    const originalRandom = Math.random;

    proto.getContext = (id: string) =>
      id === '2d' ? recorder : originalGetContext.call(HTMLCanvasElement.prototype, id);
    try {
      textureCache.delete(CLOUD_CACHE_KEY);
      if (randomStub) Math.random = randomStub;
      getEarthClouds();
    } finally {
      Math.random = originalRandom;
      proto.getContext = originalGetContext;
      if (hadCacheEntry && savedCacheEntry) {
        textureCache.set(CLOUD_CACHE_KEY, savedCacheEntry);
      } else {
        textureCache.delete(CLOUD_CACHE_KEY);
      }
    }
    return ellipses;
  };

  it('records cloud ellipses at all, so the comparisons below are not vacuous', () => {
    expect(cloudsFromOneGeneration().length).toBeGreaterThan(0);
  });

  it('draws 140 ellipses: 40 polar wisps per pole (80) + 60 scattered cells', () => {
    expect(cloudsFromOneGeneration().length).toBe(140);
  });

  it('two cold generations produce an identical ellipse sequence', () => {
    const a = cloudsFromOneGeneration();
    const b = cloudsFromOneGeneration();
    expect(b.length).toBe(a.length);
    expect(b).toEqual(a);
  });

  it('is invariant under two different Math.random stubs (0.5 vs 0.999)', () => {
    const underHalf = cloudsFromOneGeneration(() => 0.5);
    const underHigh = cloudsFromOneGeneration(() => 0.999);
    expect(underHigh).toEqual(underHalf);
  });

  it('preserves the pre-fix ranges: polar rx in [30,80), scattered alpha in [0.18,0.33)', () => {
    const ellipses = cloudsFromOneGeneration();
    expect(ellipses.length).toBe(140);
    // First 80 entries are the two polar-wisp passes (40 per pole).
    for (const e of ellipses.slice(0, 80)) {
      expect(e.rx).toBeGreaterThanOrEqual(30);
      expect(e.rx).toBeLessThan(80);
      expect(e.ry).toBeGreaterThanOrEqual(8);
      expect(e.ry).toBeLessThan(20);
    }
    // Last 60 are the scattered tropical cells; alpha is embedded in fillStyle.
    for (const e of ellipses.slice(80)) {
      const match = /rgba\(255,255,255,([\d.]+)\)/.exec(e.fillStyle);
      expect(match, `fillStyle should carry an alpha: ${e.fillStyle}`).not.toBeNull();
      const alpha = Number(match![1]);
      expect(alpha).toBeGreaterThanOrEqual(0.18);
      expect(alpha).toBeLessThan(0.33);
    }
  });
});
