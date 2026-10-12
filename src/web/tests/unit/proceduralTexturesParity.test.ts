/**
 * §5.3 parity pin — "bit-identical" sync-fallback vs worker grade output.
 *
 * Audit item (3D Folder Audit 2026-09-23, §5.3 / Gaps-3): the codebase
 * claims at proceduralTextures.ts:711 and proceduralTextures.worker.ts:120-124
 * that the workerless/worker-failure fallback (`applyEarthGradeSync`, main
 * thread, DOM canvas) produces output bit-identical to the off-thread grade
 * (`handleEarthAlbedoGrade`, OffscreenCanvas). Nothing ever tested that
 * claim. This suite pins it: both implementations run over the SAME seeded
 * 64×64 RGBA input, and their outputs must be byte-identical.
 *
 * Two execution mediums, chosen by capability probe:
 *
 * 1. REAL rasterizer (browser CI / future canvas-capable environment):
 *    runs both functions against real CanvasRenderingContext2D and real
 *    OffscreenCanvas — the gold-standard byte comparison. Skipped in this
 *    repo's jsdom CI (no rasterizer), so the fallback below is the medium
 *    that actually executes today.
 *
 * 2. SHARED FAKE rasterizer (this repo's jsdom): jsdom 30 implements no 2D
 *    rasterizer (HTMLCanvasElement.getContext throws without the native
 *    `canvas` package, and Node has no OffscreenCanvas), so both functions
 *    run against ONE in-test FakeCtx implementing the exact canvas surface
 *    they use (putImageData / createImageData / drawImage with 'multiply' +
 *    globalAlpha compositing / getImageData / clearRect).
 *
 *    Honesty notes on medium 2:
 *    - The per-pixel grade math (luminance/desaturate/deepen) is the
 *      PRODUCTION code in both cases — it executes for real on the seeded
 *      arrays and is compared byte-wise.
 *    - The shared medium pins CALL-SITE parity: same constants, same alpha,
 *      same composite op, same 2×2 tile grid, same width/height plumbing.
 *      Any divergence between the two implementations yields different
 *      bytes and fails the test — exactly the audit's "bit-identical" claim.
 *    - What a shared fake CANNOT see is a browser-level difference between
 *      Canvas 2D and OffscreenCanvas multiply compositing on an identical
 *      call sequence. The real-rasterizer case (skipped in jsdom) covers
 *      that whenever a rasterizer exists.
 *    - The noise tile is random; Math.random is seeded (mulberry32, fixed
 *      seed re-applied before each call) so both paths draw the same noise.
 *
 * 64×64 is the audit-mandated size. That case downscales the 128×128 noise
 * tile 4×, which makes the fake medium's drawImage interpolation
 * observable; a second 256×256 case (tile drawn 1:1, zero interpolation
 * ambiguity) pins the pipeline where the medium itself is exact.
 *
 * Import contract (Wave 52 fleet): `applyEarthGradeSync` is exported from
 * proceduralTextures.ts by agent A3; `handleEarthAlbedoGrade` is exported
 * from proceduralTextures.worker.ts by agent A1. If either export is still
 * missing, this file deliberately does NOT compile — the lead reconciles.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEarthGradeSync } from '../../src/components/3d/proceduralTextures';
import { handleEarthAlbedoGrade } from '../../src/components/3d/proceduralTextures.worker';

/* ------------------------------------------------------------------ *
 * Deterministic seeding
 * ------------------------------------------------------------------ */

const SEED = 0xc0ffee;
const SIZE_64 = 64;
const SIZE_256 = 256;

/** mulberry32 — tiny seeded PRNG used to pin Math.random for the noise tile. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Re-arm the Math.random stub with a FRESH generator state for one call. */
function seedRandom(): void {
  vi.spyOn(Math, 'random').mockImplementation(mulberry32(SEED));
}

/**
 * Fixed RGBA seed — Math.random-free by design (the spy above only exists
 * while a grade runs), varied per channel, alpha 255 (photo-like opaque
 * source, matching the real Earth canvas).
 */
function seededImageData(size: number): ImageData {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const p = i * 4;
    data[p] = (i * 73 + 41) % 256;
    data[p + 1] = (i * 151 + 97) % 256;
    data[p + 2] = (i * 211 + 163) % 256;
    data[p + 3] = 255;
  }
  return { data, width: size, height: size } as unknown as ImageData;
}

/* ------------------------------------------------------------------ *
 * Shared fake rasterizer (jsdom medium)
 * ------------------------------------------------------------------ */

interface FakeImageDataShape {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * 2D-context fake implementing exactly the surface applyEarthGradeSync and
 * handleEarthAlbedoGrade use. drawImage supports:
 *   - 3-arg   drawImage(src, dx, dy)                  — 1:1 full blit
 *   - 5-arg   drawImage(src, dx, dy, dw, dh)          — scaled blit (bilinear)
 * both honouring globalAlpha + globalCompositeOperation ('multiply' only;
 * anything else falls back to a plain copy).
 *
 * Compositing model (W3C compositing, αb = 1, matching both call sites —
 * opaque backdrop + opaque source, source alpha multiplied by globalAlpha):
 *   Cs' = B(Cb, Cs) = Cb·Cs/255           (multiply blend)
 *   co  = αs·Cs' + (1 − αs)·Cb
 * The alpha channel is copied through like-source (both implementations
 * only ever feed alpha-255 sources).
 */
class FakeCtx {
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  private buf: Uint8ClampedArray;
  private w: number;
  private h: number;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.buf = new Uint8ClampedArray(w * h * 4);
  }

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.buf = new Uint8ClampedArray(w * h * 4);
  }

  /** Read access for FakeCanvas sources (the fake medium is its own input). */
  accessBuf(): Uint8ClampedArray {
    return this.buf;
  }

  getImageData(_sx: number, _sy: number, sw: number, sh: number): FakeImageDataShape {
    const data = new Uint8ClampedArray(sw * sh * 4);
    data.set(this.buf.subarray(0, sw * sh * 4));
    return { data, width: sw, height: sh };
  }

  createImageData(w: number, h: number): FakeImageDataShape {
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  }

  putImageData(img: FakeImageDataShape, _dx: number, _dy: number): void {
    const src = img.data;
    const n = Math.min(src.length, this.buf.length);
    for (let i = 0; i < n; i++) this.buf[i] = src[i];
  }

  clearRect(_x: number, _y: number, _w: number, _h: number): void {
    this.buf.fill(0);
  }

  drawImage(src: unknown, ...rest: number[]): void {
    const canvas = src as FakeCanvas;
    const sx = canvas.ctxBuf();
    const sw = canvas.widthPx();
    const sh = canvas.heightPx();
    if (rest.length === 2) this.blit(sx, sw, sh, rest[0], rest[1], sw, sh);
    else if (rest.length === 4) this.blit(sx, sw, sh, rest[0], rest[1], rest[2], rest[3]);
  }

  private blit(
    src: Uint8ClampedArray,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ): void {
    const multiply = this.globalCompositeOperation === 'multiply';
    const alpha = this.globalAlpha;
    for (let y = 0; y < dh; y++) {
      const sy = Math.min((y + 0.5) * (sh / dh) - 0.5, sh - 1.001);
      const y0 = Math.max(0, Math.floor(sy));
      const fy = Math.min(1, Math.max(0, sy - y0));
      for (let x = 0; x < dw; x++) {
        const sxP = Math.min((x + 0.5) * (sw / dw) - 0.5, sw - 1.001);
        const x0 = Math.max(0, Math.floor(sxP));
        const fx = Math.min(1, Math.max(0, sxP - x0));
        const d = (dy + y) * this.w + (dx + x);
        if (d < 0 || d * 4 + 3 >= this.buf.length) continue;
        for (let c = 0; c < 4; c++) {
          const i00 = (y0 * sw + x0) * 4 + c;
          const i10 = (y0 * sw + Math.min(x0 + 1, sw - 1)) * 4 + c;
          const i01 = (Math.min(y0 + 1, sh - 1) * sw + x0) * 4 + c;
          const i11 =
            (Math.min(y0 + 1, sh - 1) * sw + Math.min(x0 + 1, sw - 1)) * 4 + c;
          const top = src[i00] + fx * (src[i10] - src[i00]);
          const bot = src[i01] + fx * (src[i11] - src[i01]);
          const cs = top + fy * (bot - top);
          const cb = this.buf[d * 4 + c];
          const out = multiply ? alpha * ((cb * cs) / 255) + (1 - alpha) * cb : cs;
          this.buf[d * 4 + c] = Math.max(0, Math.min(255, Math.round(out)));
        }
      }
    }
  }
}

/** Canvas-shaped object shared by the document.createElement stub and the
 *  OffscreenCanvas stub. Both implementations only ever call
 *  getContext('2d') plus read/write width/height on it. */
class FakeCanvas {
  ctx: FakeCtx;
  private w = 0;
  private h = 0;

  constructor(w = 0, h = 0) {
    this.w = w;
    this.h = h;
    this.ctx = new FakeCtx(w, h);
  }

  get width(): number { return this.w; }
  set width(v: number) { this.w = v; this.ctx.resize(v, this.h); }
  get height(): number { return this.h; }
  set height(v: number) { this.h = v; this.ctx.resize(this.w, v); }
  getContext(_id: string): unknown { return this.ctx; }

  /** Internals consumed by FakeCtx.drawImage (the fake is its own source). */
  widthPx(): number { return this.w; }
  heightPx(): number { return this.h; }
  ctxBuf(): Uint8ClampedArray {
    return this.ctx.accessBuf();
  }
}

/* ------------------------------------------------------------------ *
 * Execution drivers
 * ------------------------------------------------------------------ */

/** Run the main-thread fallback over a seeded raster and return the output. */
function runSync(size: number): { data: Uint8ClampedArray; width: number; height: number } {
  seedRandom();
  const canvas = new FakeCanvas(size, size);
  const ctx = canvas.getContext('2d') as unknown as {
    putImageData(img: FakeImageDataShape, x: number, y: number): void;
    getImageData(x: number, y: number, w: number, h: number): FakeImageDataShape;
  };
  ctx.putImageData(seededImageData(size) as unknown as FakeImageDataShape, 0, 0);
  applyEarthGradeSync(ctx as unknown as CanvasRenderingContext2D, size, size);
  return ctx.getImageData(0, 0, size, size);
}

/** Run the worker implementation over a seeded raster and return the output. */
function runWorker(size: number): ImageData {
  seedRandom();
  return handleEarthAlbedoGrade(seededImageData(size), size, size);
}

/**
 * Byte-diff with a first-mismatch message — deep-equal output on a 64×64
 * failure is unreadable, so locate the first divergence ourselves.
 */
function expectByteIdentical(
  a: { width: number; height: number; data: Uint8ClampedArray },
  b: { width: number; height: number; data: Uint8ClampedArray },
  label: string
): void {
  expect(a.width, `${label}: width`).toBe(b.width);
  expect(a.height, `${label}: height`).toBe(b.height);
  expect(a.data.length, `${label}: byte length`).toBe(b.data.length);
  let first = -1;
  for (let i = 0; i < a.data.length; i++) {
    if (a.data[i] !== b.data[i]) {
      first = i;
      break;
    }
  }
  if (first !== -1) {
    const px = Math.floor(first / 4);
    const ch = first % 4;
    throw new Error(
      `${label}: first byte mismatch at pixel ${px} channel ${ch} ` +
        `(fallback ${a.data[first]} vs worker ${b.data[first]})`
    );
  }
  // Pin the interesting invariant separately so a blank-vs-blank accident
  // (both paths zeroed out) cannot masquerade as parity.
  let nonUniform = 0;
  for (let i = 4; i < a.data.length; i += 4) {
    if (a.data[i] !== a.data[0] || a.data[i + 1] !== a.data[1]) nonUniform++;
  }
  expect(nonUniform, `${label}: output has real graded content`).toBeGreaterThan(0);
}

/* ------------------------------------------------------------------ *
 * Setup / teardown
 * ------------------------------------------------------------------ */

const realCreateElement = document.createElement.bind(document);

/* ------------------------------------------------------------------ *
 * Tests — shared fake medium (runs everywhere)
 * ------------------------------------------------------------------ */

describe('applyEarthGradeSync vs handleEarthAlbedoGrade — bit-identical parity (§5.3)', () => {
  beforeEach(() => {
    // Route every 'canvas' element (sync path) and every OffscreenCanvas
    // (worker path) to the shared fake medium. Scoped to THIS describe so
    // the real-rasterizer describe below keeps the genuine DOM APIs.
    vi.spyOn(document, 'createElement').mockImplementation(
      ((tagName: string) => {
        if (tagName === 'canvas') return new FakeCanvas() as unknown as HTMLElement;
        return realCreateElement(tagName);
      }) as unknown as typeof document.createElement
    );
    vi.stubGlobal('OffscreenCanvas', FakeCanvas as unknown as typeof OffscreenCanvas);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it('64×64 seeded input: fallback output is byte-identical to worker output', () => {
    const sync = runSync(SIZE_64);
    const worker = runWorker(SIZE_64);
    expectByteIdentical(sync, worker, '64×64 parity');
  });

  it('64×64: the noise tile actually reaches the pixels (parity is not vacuously true)', () => {
    // AUDIT 2026-10-05 — this case USED to seed `Math.random` with two different
    // mulberry32 generators and assert the two graded outputs differed. That knob
    // no longer exists: the noise tile is built from a module-private
    // `mulberry32(EARTH_NOISE_SEED)` (proceduralTextures.worker.ts:58,:207,
    // byte-identical to the copy at proceduralTextures.earth.ts:51,:249)
    // precisely so both paths agree WITHOUT any ambient randomness. The test
    // re-seeded a generator nothing read, saw `diff === 0`, and failed — it had
    // been pinned to an implementation detail that had been deleted.
    //
    // The property it was reaching for is still real and still worth pinning: if
    // the step-3 multiply pass ever stopped running (or the tile went uniform),
    // BOTH paths would degrade identically and every byte-parity assertion in this
    // file would go green while grading nothing. So drive the noise at its ACTUAL
    // seam — the noise TILE the two implementations build — and assert the tile's
    // per-pixel variance changes the composite.
    //
    // The tile is captured off the fake medium's drawImage source buffer, which
    // is the exact array the real code filled via mulberry32. A uniform tile is
    // then pushed through the identical composite to show the variance is what
    // moved the bytes (an alpha-0 or skipped pass would leave diff at 0).
    const realDrawImage = FakeCtx.prototype.drawImage;
    const capturedTiles: Uint8ClampedArray[] = [];
    vi.spyOn(FakeCtx.prototype, 'drawImage').mockImplementation(function (
      this: FakeCtx,
      src: unknown,
      ...rest: number[]
    ) {
      const canvas = src as FakeCanvas;
      // The noise tile is the only 128×128 source; the final 1:1 blit of the
      // graded canvas must still run for real or there is nothing to compare.
      if (canvas.widthPx() === 128 && canvas.heightPx() === 128) {
        capturedTiles.push(canvas.ctxBuf().slice());
      }
      return realDrawImage.call(this, src, ...rest);
    });

    const real = handleEarthAlbedoGrade(seededImageData(SIZE_64), SIZE_64, SIZE_64);
    expect(capturedTiles.length, 'the 2×2 noise tile must actually be drawn').toBe(4);

    // The tile must not be a constant field — that is the whole reason it exists.
    const tile = capturedTiles[0]!;
    let min = 255;
    let max = 0;
    for (let i = 0; i < tile.length; i += 4) {
      if (tile[i] < min) min = tile[i];
      if (tile[i] > max) max = tile[i];
    }
    expect(min, 'noise tile must not be clamped to a single value').toBeGreaterThanOrEqual(200);
    expect(max, 'noise tile must not be clamped to a single value').toBeLessThanOrEqual(255);
    expect(max - min, 'noise tile must carry real per-pixel variance').toBeGreaterThan(0);

    // Now push a UNIFORM tile through the identical composite and prove the
    // variance is what changed the bytes.
    vi.spyOn(FakeCtx.prototype, 'drawImage').mockImplementation(function (
      this: FakeCtx,
      src: unknown,
      ...rest: number[]
    ) {
      const canvas = src as unknown as FakeCanvas;
      if (canvas.widthPx() === 128 && canvas.heightPx() === 128) {
        const n = canvas.ctxBuf();
        for (let i = 0; i < n.length; i += 4) {
          n[i] = 220; n[i + 1] = 220; n[i + 2] = 220; n[i + 3] = 255;
        }
      }
      return realDrawImage.call(this, src, ...rest);
    });
    const uniform = handleEarthAlbedoGrade(seededImageData(SIZE_64), SIZE_64, SIZE_64);

    let diff = 0;
    for (let i = 0; i < real.data.length; i++) {
      if (real.data[i] !== uniform.data[i]) diff++;
    }
    expect(
      diff,
      'the real (per-pixel-random) noise tile must change output bytes vs a uniform tile'
    ).toBeGreaterThan(0);
  });

  it('256×256 seeded input: parity where the shared medium has zero interpolation ambiguity', () => {
    // 128×128 noise tiles drawn 1:1 in the 2×2 grid — no downscale, so the
    // fake medium's bilinear path is never exercised; parity here pins the
    // pipeline end-to-end with an exact medium.
    const sync = runSync(SIZE_256);
    const worker = runWorker(SIZE_256);
    expectByteIdentical(sync, worker, '256×256 parity');
  });
});

/* ------------------------------------------------------------------ *
 * Test — REAL rasterizer (skipped in jsdom, runs wherever a real 2D
 * rasterizer + OffscreenCanvas exist)
 * ------------------------------------------------------------------ */

function realRasterizerAvailable(): boolean {
  try {
    const probe = document.createElement('canvas');
    const pctx = probe.getContext('2d');
    return (
      typeof OffscreenCanvas !== 'undefined' &&
      !!pctx &&
      typeof pctx.getImageData === 'function' &&
      typeof pctx.putImageData === 'function' &&
      typeof pctx.drawImage === 'function'
    );
  } catch {
    return false;
  }
}

describe('real-rasterizer parity (browser-grade medium)', () => {
  it.skipIf(!realRasterizerAvailable())(
    '64×64 seeded input on REAL Canvas2D vs REAL OffscreenCanvas: byte-identical',
    () => {
      // Full-fidelity medium: no fake anywhere. Reaches for the true
      // cross-implementation equality the audit's "bit-identical" wording
      // refers to — CanvasRenderingContext2D vs OffscreenCanvasRenderingContext2D.
      const size = SIZE_64;

      // Sync path on a real DOM canvas.
      seedRandom();
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d')!;
      ctx.putImageData(seededImageData(size), 0, 0);
      applyEarthGradeSync(ctx, size, size);
      const syncOut = ctx.getImageData(0, 0, size, size);

      // Worker path on a real OffscreenCanvas.
      seedRandom();
      const workerOut = handleEarthAlbedoGrade(seededImageData(size), size, size);

      expectByteIdentical(
        { width: syncOut.width, height: syncOut.height, data: new Uint8ClampedArray(syncOut.data) },
        { width: workerOut.width, height: workerOut.height, data: new Uint8ClampedArray(workerOut.data) },
        'real-rasterizer 64×64 parity'
      );
    }
  );
});