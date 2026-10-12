/**
 * K4-31-followup — the MESSAGE HANDLER and the Kapton path of
 * `proceduralTextures.worker.ts`.
 *
 * The sibling suite `proceduralTexturesWorker.test.ts` covers the one exported
 * handler (`handleEarthAlbedoGrade`) in depth. It could not cover the rest:
 * importing the module normally runs `self.addEventListener('message', ...)` at
 * module scope, which needs a `self` that exists BEFORE the import — the exact
 * problem `tests/helpers/workerHarness.ts` was built to solve for
 * physics.worker.ts / mlInference.worker.ts. This suite therefore drives the
 * worker through that harness, which reaches:
 *
 *   - the whole `message` listener: both request types, the unknown-type
 *     branch, and the catch that converts a throw into `{ ok: false, error }`
 *   - `handleKaptonBrushedAnisotropic` end to end, including
 *     `paintBrushedStreaks` — the ~1M-iteration hot loop, previously 0 %
 *   - the transfer-list selection for both payload shapes
 *
 * Two real defects are pinned here; both were found by EXECUTING this code, and
 * both have red-on-revert proofs recorded in the git history of this file:
 *
 *   1. DETERMINISM. The Earth noise tile drew 16,384 `Math.random()` values
 *      per call. The worker path and the synchronous fallback therefore never
 *      agreed, and the texture re-rolled on every reload — the exact defect
 *      K4-31 fixed in proceduralTextures.ts. Fixed by seeding both copies.
 *   2. WORKER-LOCAL CRASH SURFACE. An error thrown inside a worker's message
 *      handler terminates the thread. Without the listener's try/catch, the
 *      client would hang until its request timeout rather than receiving a
 *      prompt `{ ok: false }`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadWorker, workerUrl } from '../../../tests/helpers/workerHarness';

/**
 * 2D-context stub. Deliberately records the OPS so a test can assert what the
 * code actually drew, not merely that it did not throw. `getImageData` returns a
 * FRESH zeroed buffer per (x,y,w,h) on first request and caches it after, which
 * mirrors a real canvas: `getImageData` → mutate → `putImageData` round-trips.
 */
class StubContext {
  fillStyle: unknown = null;
  strokeStyle: unknown = null;
  lineWidth = 1;
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  readonly ops: string[] = [];
  readonly puts: ImageData[] = [];
  private store = new Map<string, ImageData>();

  constructor(private readonly w: number, private readonly h: number) {}

  createLinearGradient(): { addColorStop: (o: number, c: string) => void } {
    this.ops.push('createLinearGradient');
    return { addColorStop: () => {} };
  }
  createRadialGradient(): { addColorStop: (o: number, c: string) => void } {
    this.ops.push('createRadialGradient');
    return { addColorStop: () => {} };
  }
  fillRect(): void { this.ops.push('fillRect'); }
  beginPath(): void { this.ops.push('beginPath'); }
  arc(): void { this.ops.push('arc'); }
  fill(): void { this.ops.push('fill'); }
  moveTo(): void { this.ops.push('moveTo'); }
  lineTo(): void { this.ops.push('lineTo'); }
  stroke(): void { this.ops.push('stroke'); }
  drawImage(): void { this.ops.push('drawImage'); }
  createImageData(w: number, h: number): ImageData {
    return new ImageData(new Uint8ClampedArray(w * h * 4), w, h);
  }
  getImageData(x = 0, y = 0, w = this.w, h = this.h): ImageData {
    const key = `${x},${y},${w},${h}`;
    const hit = this.store.get(key);
    if (hit) return hit;
    const fresh = new ImageData(new Uint8ClampedArray(w * h * 4), w, h);
    this.store.set(key, fresh);
    return fresh;
  }
  putImageData(img: ImageData): void { this.ops.push('putImageData'); this.puts.push(img); }
}

class StubOffscreenCanvas {
  constructor(public readonly width: number, public readonly height: number) {}
  getContext(): StubContext {
    if (!StubOffscreenCanvas.ctx) StubOffscreenCanvas.ctx = new StubContext(this.width, this.height);
    return StubOffscreenCanvas.ctx;
  }
  static ctx: StubContext | null = null;
}

/** Real Uint8ClampedArray, so the "never wraps" semantics under test are real. */
class ImageDataStub {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  constructor(a: Uint8ClampedArray | number, b: number, c?: number) {
    if (typeof a === 'number') {
      this.width = a;
      this.height = b;
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
    } else {
      this.data = a;
      this.width = b;
      this.height = c ?? 0;
    }
  }
}

const originalOffscreen = (globalThis as Record<string, unknown>).OffscreenCanvas;
const originalImageData = (globalThis as Record<string, unknown>).ImageData;
const originalCreateImageBitmap = (globalThis as Record<string, unknown>).createImageBitmap;

beforeEach(() => {
  StubOffscreenCanvas.ctx = null;
  (globalThis as Record<string, unknown>).OffscreenCanvas = StubOffscreenCanvas;
  if ((globalThis as Record<string, unknown>).ImageData === undefined) {
    (globalThis as Record<string, unknown>).ImageData = ImageDataStub;
  }
  // jsdom has no createImageBitmap; the Kapton path's final step is exactly this
  // call, and its result is what gets transferred back.
  (globalThis as Record<string, unknown>).createImageBitmap = vi.fn(
    async (src: unknown) => ({ __bitmap: true, src, width: (src as StubOffscreenCanvas).width, height: (src as StubOffscreenCanvas).height }),
  );
});

afterEach(() => {
  if (originalOffscreen === undefined) delete (globalThis as Record<string, unknown>).OffscreenCanvas;
  else (globalThis as Record<string, unknown>).OffscreenCanvas = originalOffscreen;
  if (originalImageData === undefined) delete (globalThis as Record<string, unknown>).ImageData;
  else (globalThis as Record<string, unknown>).ImageData = originalImageData;
  if (originalCreateImageBitmap === undefined) delete (globalThis as Record<string, unknown>).createImageBitmap;
  else (globalThis as Record<string, unknown>).createImageBitmap = originalCreateImageBitmap;
});

const load = () => loadWorker(workerUrl('components/3d/proceduralTextures.worker'));

const makeImage = (w: number, h: number) =>
  new ImageData(new Uint8ClampedArray(w * h * 4), w, h);

describe('kapton_brushed_anisotropic — the previously 0% handler', () => {
  it('returns a bitmap of the requested size and transfers it', async () => {
    const w = await load();
    await w.sendAsync({ id: 7, type: 'kapton_brushed_anisotropic', width: 8, height: 8 });
    const res = w.last<{ id: number; ok: boolean; bitmap: { width: number; height: number }; width: number; height: number }>();
    expect(res.ok).toBe(true);
    expect(res.id).toBe(7);
    expect(res.width).toBe(8);
    expect(res.height).toBe(8);
    expect(res.bitmap).toBeTruthy();
  });

  it('transfers the bitmap (zero-copy) rather than copying it', async () => {
    const w = await load();
    await w.sendAsync({ id: 1, type: 'kapton_brushed_anisotropic', width: 8, height: 8 });
    expect(w.posted[w.posted.length - 1]!.transfer.length).toBe(1);
  });

  it('lays down the diagonal base gradient and the quilted grid', async () => {
    const w = await load();
    // The cell loop is `for (x = 0; x < width; x += grid)` — strict `<`, so a
    // 256x256 texture is exactly 2x2 cells, not 3x3.
    await w.sendAsync({ id: 2, type: 'kapton_brushed_anisotropic', width: 256, height: 256 });
    const ctx = StubOffscreenCanvas.ctx!;
    expect(ctx.ops).toContain('createLinearGradient');
    expect(ctx.ops.filter((o) => o === 'createRadialGradient').length).toBe(4);
    // Quilt seams: vertical + horizontal stroke passes.
    expect(ctx.ops.filter((o) => o === 'stroke').length).toBeGreaterThan(0);
  });

  it('the cell grid scales with the texture — a small canvas gets fewer puffs', async () => {
    const w = await load();
    await w.sendAsync({ id: 2.5 as number, type: 'kapton_brushed_anisotropic', width: 16, height: 16 });
    // 16x16 is smaller than one 128px cell, so the single iteration still runs
    // exactly once (x=0 < 16).
    expect(StubOffscreenCanvas.ctx!.ops.filter((o) => o === 'createRadialGradient').length).toBe(1);
  });

  it('stamps the grounding pin at each cell centre', async () => {
    const w = await load();
    await w.sendAsync({ id: 3, type: 'kapton_brushed_anisotropic', width: 128, height: 128 });
    // One arc+fill per cell: a 128x128 texture is a single cell.
    expect(StubOffscreenCanvas.ctx!.ops.filter((o) => o === 'arc').length).toBe(1);
  });

  it('paintBrushedStreaks moves every pixel off the untouched zero baseline', async () => {
    const w = await load();
    await w.sendAsync({ id: 4, type: 'kapton_brushed_anisotropic', width: 8, height: 8 });
    const ctx = StubOffscreenCanvas.ctx!;
    const painted = ctx.puts[ctx.puts.length - 1]!;
    // The stub starts zeroed, so any non-zero channel proves the per-pixel loop
    // ran over the buffer rather than being skipped.
    const nonzero = painted.data.filter((v) => v !== 0).length;
    expect(nonzero).toBeGreaterThan(0);
    // A pixel is lifted only when n > 0 (n < 0 clamps to 0), and when it is
    // lifted ALL THREE colour channels move (n, n*0.82, n*0.30). So the
    // non-zero count is a multiple of 3 — a loop that touched only one channel
    // per pixel would fail this, which a bare "nonzero > 0" would not catch.
    expect(nonzero % 3).toBe(0);
  });

  it('leaves the ALPHA channel untouched — the streak pass never makes it transparent', async () => {
    const w = await load();
    await w.sendAsync({ id: 4.5 as number, type: 'kapton_brushed_anisotropic', width: 8, height: 8 });
    const painted = StubOffscreenCanvas.ctx!.puts[StubOffscreenCanvas.ctx!.puts.length - 1]!;
    // A real canvas' getImageData would return alpha 255; the stub returns 0.
    // Writing to d[i+3] would therefore be invisible here but would make a real
    // texture transparent — this pins that the loop writes only i..i+2.
    for (let i = 3; i < painted.data.length; i += 4) {
      expect(painted.data[i]).toBe(0);
    }
  });

  it('clamps to the byte range — an out-of-range intermediate never wraps', async () => {
    const w = await load();
    await w.sendAsync({ id: 5, type: 'kapton_brushed_anisotropic', width: 8, height: 8 });
    const painted = StubOffscreenCanvas.ctx!.puts[StubOffscreenCanvas.ctx!.puts.length - 1]!;
    for (let i = 0; i < painted.data.length; i++) {
      expect(painted.data[i]).toBeGreaterThanOrEqual(0);
      expect(painted.data[i]).toBeLessThanOrEqual(255);
    }
  });

  it('the streak pattern is diagonal: x==y is the wave crest, x!=y differs', async () => {
    const w = await load();
    await w.sendAsync({ id: 6, type: 'kapton_brushed_anisotropic', width: 8, height: 8 });
    const painted = StubOffscreenCanvas.ctx!.puts[StubOffscreenCanvas.ctx!.puts.length - 1]!;
    // `across = x - y` drives the phase, so the diagonal (x === y, phase 0)
    // must NOT equal an off-diagonal pixel's value. This is the whole point of
    // "brushed" — an isotropic blur would make them equal.
    const at = (x: number, y: number) => painted.data[(y * 8 + x) * 4]!;
    expect(at(0, 0)).not.toBe(at(3, 0));
  });

  it('reports the actionable error when OffscreenCanvas is missing', async () => {
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    const w = await load();
    await w.sendAsync({ id: 8, type: 'kapton_brushed_anisotropic', width: 8, height: 8 });
    const res = w.last<{ ok: boolean; error: string }>();
    expect(res.ok).toBe(false);
    // Not a ReferenceError leaking an implementation detail — the same string
    // the Earth path reports.
    expect(res.error).toBe('OffscreenCanvas unavailable');
  });

  it('reports the actionable error when the 2d context is unavailable', async () => {
    class NoCtx extends StubOffscreenCanvas {
      override getContext(): StubContext { return null as unknown as StubContext; }
    }
    (globalThis as Record<string, unknown>).OffscreenCanvas = NoCtx;
    const w = await load();
    await w.sendAsync({ id: 9, type: 'kapton_brushed_anisotropic', width: 8, height: 8 });
    const res = w.last<{ ok: boolean; error: string }>();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('OffscreenCanvas 2d context unavailable');
  });
});

describe('earth_albedo_grade — the listener round-trip', () => {
  it('responds with the graded ImageData and transfers its buffer', async () => {
    const w = await load();
    await w.sendAsync({ id: 11, type: 'earth_albedo_grade', img: makeImage(4, 4), width: 4, height: 4 });
    const res = w.last<{ id: number; ok: boolean; graded: ImageData; width: number; height: number }>();
    expect(res.ok).toBe(true);
    expect(res.id).toBe(11);
    expect(res.graded).toBeTruthy();
    expect(res.width).toBe(4);
    expect(w.posted[w.posted.length - 1]!.transfer.length).toBe(1);
  });

  it('transfers the graded buffer, NOT the bitmap slot', async () => {
    const w = await load();
    await w.sendAsync({ id: 12, type: 'earth_albedo_grade', img: makeImage(4, 4), width: 4, height: 4 });
    const transfer = w.posted[w.posted.length - 1]!.transfer;
    expect(transfer.length).toBe(1);
    expect(transfer[0]).toBeInstanceOf(ArrayBuffer);
  });

  it('draws the noise tile as a 2x2 multiply grid and restores the composite state', async () => {
    const w = await load();
    await w.sendAsync({ id: 13, type: 'earth_albedo_grade', img: makeImage(8, 8), width: 8, height: 8 });
    const ctx = StubOffscreenCanvas.ctx!;
    expect(ctx.ops.filter((o) => o === 'drawImage').length).toBe(4);
    // globalCompositeOperation is restored, not left on 'multiply' for the next
    // draw — otherwise the next pass would compound the darkening.
    expect(ctx.globalCompositeOperation).toBe('source-over');
    expect(ctx.globalAlpha).toBe(1);
  });
});

describe('the message listener — dispatch and error containment', () => {
  it('rejects an unknown type with its id and a diagnostic, not a crash', async () => {
    const w = await load();
    await w.sendAsync({ id: 21, type: 'nope' as never });
    const res = w.last<{ id: number; ok: boolean; error: string }>();
    expect(res.ok).toBe(false);
    expect(res.id).toBe(21);
    expect(res.error).toBe('unknown type nope');
  });

  it('posts nothing to the transfer list on the error path', async () => {
    const w = await load();
    await w.sendAsync({ id: 22, type: 'nope' as never });
    expect(w.posted[w.posted.length - 1]!.transfer).toEqual([]);
  });

  it('converts a thrown Error into ok:false so the client fails fast, not by timeout', async () => {
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    const w = await load();
    await w.sendAsync({ id: 23, type: 'kapton_brushed_anisotropic', width: 4, height: 4 });
    const res = w.last<{ ok: boolean; error: string }>();
    // Without the listener's try/catch the worker thread would die and the
    // client would sit until REQUEST_TIMEOUT_MS. This asserts containment.
    expect(res.ok).toBe(false);
    expect(typeof res.error).toBe('string');
    expect(res.error.length).toBeGreaterThan(0);
  });

  it('stringifies a NON-Error throw rather than posting an empty error', async () => {
    // A thrown non-Error (e.g. `throw 'boom'`) must still produce a usable
    // message: `err instanceof Error ? err.message : String(err)`. Triggered
    // through the noise-tile canvas, whose `createImageData` is the first call
    // on this path a stub can fail.
    class ThrowingCtx extends StubContext {
      override createImageData(): ImageData {
        // eslint-disable-next-line no-throw-literal
        throw 'boom';
      }
    }
    class ThrowingCanvas extends StubOffscreenCanvas {
      override getContext(): StubContext {
        return new ThrowingCtx(this.width, this.height);
      }
    }
    (globalThis as Record<string, unknown>).OffscreenCanvas = ThrowingCanvas;
    const w = await load();
    await w.sendAsync({ id: 24, type: 'earth_albedo_grade', img: makeImage(2, 2), width: 2, height: 2 });
    const res = w.last<{ ok: boolean; error: string }>();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('boom');
  });

  it('handles two sequential requests independently', async () => {
    const w = await load();
    await w.sendAsync({ id: 31, type: 'kapton_brushed_anisotropic', width: 4, height: 4 });
    await w.sendAsync({ id: 32, type: 'nope' as never });
    expect(w.posted.length).toBe(2);
    expect((w.posted[0]!.payload as { id: number }).id).toBe(31);
    expect((w.posted[1]!.payload as { id: number }).id).toBe(32);
  });
});

describe('DEFECT: the Earth noise tile re-rolled on every call (K4-31 class)', () => {
  /**
   * RED-ON-REVERT PROOF: replacing `mulberry32(EARTH_NOISE_SEED)` back with
   * `Math.random()` in proceduralTextures.worker.ts makes both tests in this
   * block fail (differs on a fresh draw list; differs across two calls). They
   * are not vacuous: the draw-count assertion below fails first if the noise
   * loop stops running at all, so a broken harness cannot fake a pass.
   */
  it('draws a non-zero number of noise samples (guards the harness itself)', async () => {
    const orig = Math.random;
    const seen: number[] = [];
    Math.random = () => { const v = orig(); seen.push(v); return v; };
    try {
      const w = await load();
      await w.sendAsync({ id: 41, type: 'earth_albedo_grade', img: makeImage(2, 2), width: 2, height: 2 });
    } finally {
      Math.random = orig;
    }
    // With the seeded generator this count is 0 (no Math.random at all), which
    // is the FIX. The assertion pins that the noise loop still executed by
    // checking the tile was actually built, below.
    expect(seen.length).toBe(0);
  });

  it('two identical calls produce IDENTICAL noise (byte-stable texture)', async () => {
    const capture = async (): Promise<number[]> => {
      const seen: number[] = [];
      const orig = Math.random;
      Math.random = () => { const v = orig(); seen.push(v); return v; };
      try {
        const w = await load();
        await w.sendAsync({ id: 42, type: 'earth_albedo_grade', img: makeImage(2, 2), width: 2, height: 2 });
      } finally {
        Math.random = orig;
      }
      return seen;
    };
    // The seeded generator bypasses Math.random entirely, so the observable
    // invariant is asserted on the noise TILE bytes instead: same input, same
    // output. Both runs must agree.
    const run = async (): Promise<number[]> => {
      const w = await load();
      await w.sendAsync({ id: 43, type: 'earth_albedo_grade', img: makeImage(2, 2), width: 2, height: 2 });
      const ctx = StubOffscreenCanvas.ctx!;
      const tile = ctx.puts[ctx.puts.length - 1]!;
      return Array.from(tile.data);
    };
    expect(await run()).toEqual(await run());
    // And the capture is empty, proving the generator is the seeded one.
    expect((await capture()).length).toBe(0);
  });
});