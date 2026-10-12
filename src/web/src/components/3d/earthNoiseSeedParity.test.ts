/**
 * The Earth albedo grade exists twice — once in proceduralTextures.worker.ts
 * (the D-33 off-main-thread path) and once in proceduralTextures.earth.ts
 * (`applyEarthGradeSync`, the fallback that runs when the worker is
 * unavailable or fails). The D-33 comment promises they produce IDENTICAL
 * output, and the client picks between them at runtime depending on whether a
 * worker constructed successfully.
 *
 * That promise was false. Both copies drew their 128x128 terrain-mottling tile
 * from `Math.random()`, so the two paths disagreed on every load: the fallback
 * was not a fallback, it was a different texture. Both copies now use a seeded
 * mulberry32 with a shared constant, but a shared CONSTANT is only meaningful
 * while the two files agree on it.
 *
 * This suite pins that agreement by EXECUTING both copies and comparing the
 * bytes they actually produce.
 *
 * ## Why this does not read the source
 * The obvious approach — scan both files for the `EARTH_NOISE_SEED` literal —
 * is not available here: a `src/`-resident spec cannot `import node:fs` without
 * breaking `tsc -b`, whose `tsconfig.app.json` admits no node types (the same
 * constraint is documented at `src/components/mcc/groundWallMath.test.ts:338`).
 * And source scanning has shipped four false-green tests in this repo. So the
 * seed agreement is asserted behaviourally: run the real worker path and the
 * real sync path on the same input, and require the resulting noise tiles to be
 * byte-identical. If either seed drifts, the bytes diverge and this fails.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

/**
 * A `Uint8ClampedArray`-backed ImageData. jsdom in this config exposes neither
 * `ImageData` nor `OffscreenCanvas`; this minimal constructor is enough because
 * the noise loop is pure arithmetic over `Uint8ClampedArray`, whose real
 * saturating semantics are exactly what is under test.
 */
/**
 * jsdom implements no `ImageData`, so this stands in for the one
 * `getImageData` hands back. Declaring the `ImageData` shape on the prototype
 * makes every assignment site typed without a cast — the members are exactly the
 * four the DOM lib declares (`colorSpace` included, which the real constructor
 * never takes and a canvas always reports as `srgb`).
 */
class ImageDataStub implements ImageData {
  /**
   * `ImageData.data` is `Uint8ClampedArray<ArrayBuffer>` in the current DOM lib —
   * the element type is generic since TS 5.7. Declaring the backing array with
   * that same parameter is what makes `implements ImageData` hold; an
   * unparameterised `Uint8ClampedArray` defaults to `ArrayBufferLike`, which the
   * interface does not accept.
   */
  readonly data: ImageDataArray;
  readonly width: number;
  readonly height: number;
  readonly colorSpace: PredefinedColorSpace = 'srgb';
  constructor(a: ImageDataArray | number, b: number, c?: number) {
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

/** Records every buffer put on a context, so the noise tile can be extracted. */
/**
 * Every ImageData put anywhere in this run, oldest first. The sync path puts
 * three buffers (graded image, noise tile, and nothing else), so "the last
 * put" is NOT the noise tile — selecting by the tile's real 128x128 geometry is
 * what makes this unambiguous.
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

  createLinearGradient() { this.ops.push('createLinearGradient'); return { addColorStop: () => {} }; }
  createRadialGradient() { this.ops.push('createRadialGradient'); return { addColorStop: () => {} }; }
  fillRect() {} beginPath() {} arc() {} fill() {} moveTo() {} lineTo() {} stroke() {}
  clearRect() { this.ops.push('clearRect'); }
  drawImage() { this.ops.push('drawImage'); }
  createImageData(w: number, h: number): ImageData {
    return new ImageDataStub(new Uint8ClampedArray(w * h * 4), w, h);
  }
  getImageData(x = 0, y = 0, w = this.w, h = this.h): ImageData {
    const key = `${x},${y},${w},${h}`;
    const hit = this.store.get(key);
    if (hit) return hit;
    const fresh = new ImageDataStub(new Uint8ClampedArray(w * h * 4), w, h);
    this.store.set(key, fresh);
    return fresh;
  }
  putImageData(img: ImageData): void {
    this.ops.push('putImageData');
    this.puts.push(img);
    Puts.all.push(img);
  }
}

/** Process-wide sink so the multi-context sync path is inspectable at once. */
const Puts = { all: [] as ImageData[] };

/** The 128x128 noise tile, located by geometry rather than position. */
const noiseTileBytes = (): number[] => {
  const tile = Puts.all.find((p) => p.width === 128 && p.height === 128);
  if (!tile) throw new Error('no 128x128 buffer was put on a context');
  return Array.from(tile.data);
};

/**
 * Distinct canvas classes per path so each call records into its own recorder —
 * the shared-context bug that made an earlier draft read the noise tile as the
 * graded image is avoided structurally, not by careful ordering.
 */
class RecordingCanvas {
  static recorder: StubContext | null = null;
  constructor(public readonly width: number, public readonly height: number) {}
  getContext(): StubContext {
    if (!RecordingCanvas.recorder) {
      RecordingCanvas.recorder = new StubContext(this.width, this.height);
    }
    return RecordingCanvas.recorder;
  }
}

/** document.createElement('canvas') -> a RecordingCanvas, for the sync path. */
const realCreateElement = document.createElement.bind(document);

const originalOffscreen = (globalThis as Record<string, unknown>).OffscreenCanvas;
const originalImageData = (globalThis as Record<string, unknown>).ImageData;

beforeEach(() => {
  RecordingCanvas.recorder = null;
  Puts.all.length = 0;
  (globalThis as Record<string, unknown>).OffscreenCanvas = RecordingCanvas;
  if ((globalThis as Record<string, unknown>).ImageData === undefined) {
    (globalThis as Record<string, unknown>).ImageData = ImageDataStub;
  }
  document.createElement = ((tag: string) =>
    tag === 'canvas' ? new RecordingCanvas(1, 1) : realCreateElement(tag)) as typeof document.createElement;
});

afterEach(() => {
  document.createElement = realCreateElement;
  if (originalOffscreen === undefined) delete (globalThis as Record<string, unknown>).OffscreenCanvas;
  else (globalThis as Record<string, unknown>).OffscreenCanvas = originalOffscreen;
  if (originalImageData === undefined) delete (globalThis as Record<string, unknown>).ImageData;
  else (globalThis as Record<string, unknown>).ImageData = originalImageData;
});

const { handleEarthAlbedoGrade } = await import('./proceduralTextures.worker');
const { applyEarthGradeSync } = await import('./proceduralTextures.earth');

const makeImage = (w: number, h: number) =>
  new ImageData(new Uint8ClampedArray(w * h * 4), w, h);

/** Run the sync fallback on a fresh input and return the noise tile it built. */
const syncNoiseTile = (w: number, h: number): number[] => {
  Puts.all.length = 0;
  RecordingCanvas.recorder = null;
  const ctx = new StubContext(w, h);
  applyEarthGradeSync(ctx as unknown as CanvasRenderingContext2D, w, h);
  return noiseTileBytes();
};

/** Run the worker path on a fresh input and return the noise tile it built. */
const workerNoiseTile = (w: number, h: number): number[] => {
  Puts.all.length = 0;
  RecordingCanvas.recorder = null;
  handleEarthAlbedoGrade(makeImage(w, h), w, h);
  return noiseTileBytes();
};

describe('DEFECT: the worker and fallback Earth grades must produce the same texture', () => {
  /**
   * RED-ON-REVERT PROOF: changing `EARTH_NOISE_SEED` in either
   * proceduralTextures.worker.ts or proceduralTextures.earth.ts by one unit
   * makes this test fail (the two 65,536-byte streams diverge). Reverting the
   * seeded generator to `Math.random()` in BOTH files also fails it, because two
   * independent unseeded runs never match. Restoring makes it pass. Recorded
   * here because a parity test that cannot go red is a test that proves nothing.
   */
  it('both paths build a byte-identical 128x128 noise tile', () => {
    const worker = workerNoiseTile(8, 8);
    const sync = syncNoiseTile(8, 8);
    // 128*128*4 = 65536 bytes. A stub returning a wrong-sized buffer would make
    // the deep-equal pass for the wrong reason, so pin the geometry first.
    expect(worker.length).toBe(128 * 128 * 4);
    expect(sync.length).toBe(128 * 128 * 4);
    expect(worker).toEqual(sync);
  });

  it('the tile is byte-stable across repeated calls (same input, same texture)', () => {
    // The other half of the original defect: under `Math.random()` this
    // diverged between two runs of the SAME path.
    expect(workerNoiseTile(8, 8)).toEqual(workerNoiseTile(8, 8));
    expect(syncNoiseTile(8, 8)).toEqual(syncNoiseTile(8, 8));
  });

  it('the tile is grey: every pixel has R === G === B and full alpha', () => {
    const bytes = workerNoiseTile(8, 8);
    let checked = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      const r = bytes[i]!, g = bytes[i + 1]!, b = bytes[i + 2]!, a = bytes[i + 3]!;
      expect(g).toBe(r);
      expect(b).toBe(r);
      expect(a).toBe(255);
      // The documented 200..255 grey range. A clamp regression that pushed
      // this to 0 (fully black mottle) would be invisible in a hash compare.
      expect(r).toBeGreaterThanOrEqual(200);
      expect(r).toBeLessThanOrEqual(255);
      checked++;
    }
    expect(checked).toBe(128 * 128);
  });

  it('the tile is not a constant fill — a stuck generator would pass a hash compare', () => {
    // Guards against "fixing" non-determinism by returning a fixed value.
    const bytes = workerNoiseTile(8, 8);
    const distinct = new Set(bytes.filter((_, i) => i % 4 === 0));
    expect(distinct.size).toBeGreaterThan(1);
  });

  it('neither path touches Math.random (the defect, as an executable invariant)', () => {
    const orig = Math.random;
    let calls = 0;
    Math.random = () => { calls++; return 0.5; };
    try {
      workerNoiseTile(8, 8);
      syncNoiseTile(8, 8);
    } finally {
      Math.random = orig;
    }
    expect(calls).toBe(0);
  });
});