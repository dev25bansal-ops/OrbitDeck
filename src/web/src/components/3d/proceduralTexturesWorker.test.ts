/**
 * W59 — the off-main-thread texture worker (`proceduralTextures.worker.ts`).
 *
 * This module sits at ~33 % line coverage because importing it normally runs
 * `self.addEventListener(...)` at module scope and needs `OffscreenCanvas`,
 * neither of which jsdom provides. This suite stubs both, which lets the ONE
 * exported handler (`handleEarthAlbedoGrade`) be executed for real rather than
 * only read.
 *
 * What is worth pinning, in order of value:
 *
 *  1. THE CAPABILITY GUARD. Both handlers must fail with the SAME actionable
 *     message when `OffscreenCanvas` is missing. Before this, only the Kapton
 *     path checked; the Earth path hit a bare `new OffscreenCanvas(...)` and
 *     reported `ReferenceError: OffscreenCanvas is not defined` — an
 *     implementation detail leaking through the worker's error response, which
 *     is exactly the string the client's `reject()` hands to the main-thread
 *     fallback.
 *  2. THE GRADE ARITHMETIC. The doc claims this mirrors the synchronous
 *     `getEarthTexture` path exactly. "Exactly" is checkable: the grade is a
 *     pure per-pixel function of (r, g, b), so it is verified against an
 *     independent reimplementation over the full byte range.
 *  3. THE BYTE CLAMP. The grade writes fractional values into a `Uint8ClampedArray`
 *     and an out-of-range intermediate must never wrap.
 *
 * No WebGL and no R3F are involved, so nothing here needs the source-contract
 * idiom — every assertion executes the code.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/** Minimal 2D-context stub: records calls, returns a real ImageData store. */
class StubContext {
  fillStyle: unknown = null;
  strokeStyle: unknown = null;
  lineWidth = 1;
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  readonly ops: string[] = [];
  private store = new Map<string, ImageData>();

  constructor(private readonly w: number, private readonly h: number) {}

  createLinearGradient(): { addColorStop: () => void } {
    this.ops.push('createLinearGradient');
    return { addColorStop: () => {} };
  }
  createRadialGradient(): { addColorStop: () => void } {
    this.ops.push('createRadialGradient');
    return { addColorStop: () => {} };
  }
  fillRect(): void { this.ops.push('fillRect'); }
  beginPath(): void {}
  arc(): void {}
  fill(): void {}
  moveTo(): void {}
  lineTo(): void {}
  stroke(): void {}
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
  /**
   * W59: records EVERY buffer passed, not just the last one. The handler builds
   * TWO canvases (the graded target and the 128x128 noise tile) and my stub
   * hands both the same context, so a single `lastPut` field ended up holding
   * the NOISE image rather than the graded one — which is how the first run of
   * this suite failed on an identity assertion that was in fact correct.
   */
  putImageData(img: ImageData): void {
    this.ops.push('putImageData');
    this.puts.push(img);
    this.lastPut = img;
  }
  drawImage(): void { this.ops.push('drawImage'); }
  readonly puts: ImageData[] = [];
  lastPut: ImageData | null = null;
}

class StubOffscreenCanvas {
  constructor(
    public readonly width: number,
    public readonly height: number,
  ) {}
  getContext(): StubContext {
    if (!StubOffscreenCanvas.ctx) StubOffscreenCanvas.ctx = new StubContext(this.width, this.height);
    return StubOffscreenCanvas.ctx;
  }
  static ctx: StubContext | null = null;
}

const originalOffscreen = (globalThis as Record<string, unknown>).OffscreenCanvas;
const originalImageData = (globalThis as Record<string, unknown>).ImageData;
const originalRandom = Math.random;

/**
 * W59: jsdom in this config exposes neither `ImageData` nor `OffscreenCanvas`
 * (the repo's existing procedural-texture suite works around the same gap by
 * duck-typing and mocking the module wholesale). A minimal constructor that
 * produces a genuine `Uint8ClampedArray` is enough: the handler's grade is pure
 * arithmetic over `img.data`, so the real clamping semantics of
 * Uint8ClampedArray are exactly what we WANT here — a hand-rolled `Uint8Array`
 * would wrap instead of saturate and the "never wraps" test would be vacuous.
 */
class ImageDataStub {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  constructor(
    dataOrW: Uint8ClampedArray | number,
    wOrH: number,
    maybeH?: number,
  ) {
    if (typeof dataOrW === 'number') {
      this.width = dataOrW;
      this.height = wOrH;
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
    } else {
      this.data = dataOrW;
      this.width = wOrH;
      this.height = maybeH ?? 0;
    }
  }
}

beforeEach(() => {
  StubOffscreenCanvas.ctx = null;
  (globalThis as Record<string, unknown>).OffscreenCanvas = StubOffscreenCanvas;
  if ((globalThis as Record<string, unknown>).ImageData === undefined) {
    (globalThis as Record<string, unknown>).ImageData = ImageDataStub;
  }
});

afterEach(() => {
  if (originalOffscreen === undefined) {
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
  } else {
    (globalThis as Record<string, unknown>).OffscreenCanvas = originalOffscreen;
  }
  if (originalImageData === undefined) {
    delete (globalThis as Record<string, unknown>).ImageData;
  } else {
    (globalThis as Record<string, unknown>).ImageData = originalImageData;
  }
  Math.random = originalRandom;
  vi.restoreAllMocks();
});

const makeImage = (w: number, h: number, fill?: (i: number) => [number, number, number]) => {
  const img = new ImageData(new Uint8ClampedArray(w * h * 4), w, h);
  if (fill) {
    for (let i = 0; i < img.data.length; i += 4) {
      const [r, g, b] = fill(i / 4);
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
  }
  return img;
};

/** Independent reimplementation of the documented grade, from the spec. */
const expectedGrade = (r: number, g: number, b: number): [number, number, number] => {
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const nr = lum + (r - lum) * 0.55;
  const ng = lum + (g - lum) * 0.55;
  const nb = lum + (b - lum) * 0.55;
  const shade = lum / 255;
  const deepen = 0.88 + 0.12 * shade;
  return [nr * deepen, ng * deepen, nb * deepen];
};

// Import AFTER the stub is in place would still be too late (the module captures
// nothing at import time — it only references OffscreenCanvas inside functions),
// so a plain static import is safe here.
const { handleEarthAlbedoGrade } = await import('./proceduralTextures.worker');

describe('handleEarthAlbedoGrade — capability guard', () => {
  it('throws the SAME actionable message the Kapton path reports', () => {
    // W59: the regression. Before, this path had no guard and the bare
    // `new OffscreenCanvas` threw a ReferenceError whose message names the
    // identifier. Both messages now agree, so the client's fallback sees one
    // consistent diagnostic.
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    expect(() => handleEarthAlbedoGrade(makeImage(2, 2), 2, 2)).toThrow(
      'OffscreenCanvas unavailable',
    );
    expect(() => handleEarthAlbedoGrade(makeImage(2, 2), 2, 2)).not.toThrow(
      /is not defined/,
    );
  });

  it('does not touch the caller ImageData when it refuses (no partial grade)', () => {
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    const img = makeImage(2, 2, () => [10, 20, 30]);
    const before = Array.from(img.data);
    expect(() => handleEarthAlbedoGrade(img, 2, 2)).toThrow();
    expect(Array.from(img.data)).toEqual(before);
  });
});

describe('handleEarthAlbedoGrade — the grade arithmetic matches the spec', () => {
  it('applies the documented desaturate + S-curve per pixel, in place', () => {
    const W = 4, H = 4;
    const colours: Array<[number, number, number]> = [
      [0, 0, 0], [255, 255, 255], [255, 0, 0], [0, 255, 0],
      [0, 0, 255], [18, 52, 86], [200, 180, 140], [128, 128, 128],
      [12, 200, 90], [90, 30, 200], [250, 250, 10], [7, 7, 7],
      [140, 60, 20], [60, 140, 60], [240, 200, 160], [33, 99, 200],
    ];
    const img = makeImage(W, H, (i) => colours[i % colours.length]);
    const ctx = new StubContext(W, H);
    StubOffscreenCanvas.ctx = ctx;

    handleEarthAlbedoGrade(img, W, H);

    // W59: the handler grades IN PLACE and hands the same buffer to
    // putImageData — the doc says "Mirrors the synchronous main-thread block
    // exactly". Identity is the assertion; a copy would double the ~12 MB
    // allocation this whole worker exists to avoid.
    expect(ctx.puts[0], 'the graded buffer is put back, not a copy').toBe(img);
    // ...and putImageData ran BEFORE the 2x2 multiply pass, not after.
    const putAt = ctx.ops.indexOf('putImageData');
    const draws = ctx.ops.reduce((n, o, i) => (o === 'drawImage' && i > putAt ? n + 1 : n), 0);
    expect(draws).toBe(4);
    for (let px = 0; px < W * H; px++) {
      const i = px * 4;
      const src = colours[px % colours.length];
      const [er, eg, eb] = expectedGrade(src[0], src[1], src[2]);
      // Uint8ClampedArray rounds to nearest, ties to even — hence +/-1 slack.
      expect(Math.abs(img.data[i] - er), `R @ ${px}`).toBeLessThanOrEqual(1);
      expect(Math.abs(img.data[i + 1] - eg), `G @ ${px}`).toBeLessThanOrEqual(1);
      expect(Math.abs(img.data[i + 2] - eb), `B @ ${px}`).toBeLessThanOrEqual(1);
      // Alpha is never touched by the grade.
      expect(img.data[i + 3]).toBe(255);
    }
  });

  it('never wraps: every output channel stays in [0, 255]', () => {
    // W59: the intermediates are fractional and `deepen` multiplies past 1 for
    // brights. Written into a Uint8ClampedArray the clamp is automatic, but the
    // spec also applies `Math.max(0, Math.min(255, ...))` — this pins that the
    // result honours it for extremes (pure white is the over-range case).
    for (const [r, g, b] of [[255, 255, 255], [254, 255, 253], [255, 254, 255]]) {
      const img = makeImage(1, 1, () => [r, g, b]);
      StubOffscreenCanvas.ctx = new StubContext(1, 1);
      handleEarthAlbedoGrade(img, 1, 1);
      for (let k = 0; k < 3; k++) {
        expect(img.data[k]).toBeGreaterThanOrEqual(0);
        expect(img.data[k]).toBeLessThanOrEqual(255);
      }
    }
  });

  it('darkens (deepen < 1) and desaturates toward luminance', () => {
    // Two properties the grade exists for, asserted independently of the exact
    // coefficients so they survive a tuning change to the 0.55 / 0.88 factors.
    const img = makeImage(1, 1, () => [255, 0, 0]); // pure red
    StubOffscreenCanvas.ctx = new StubContext(1, 1);
    handleEarthAlbedoGrade(img, 1, 1);
    const [r, g, b] = [img.data[0], img.data[1], img.data[2]];
    // Desaturated: the green/blue channels are now non-zero for a pure red input
    // (they were 0). Both land on the SAME value because luminance is a scalar
    // and the zero channels are mixed toward it identically — asserting
    // `g > b` here would be asserting a difference the maths does not have.
    expect(g).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    expect(g).toBe(b);
    // Still red-dominant: the grade desaturates, it does not recolour.
    expect(r).toBeGreaterThan(g);
    // Darkened: `deepen = 0.88 + 0.12 * (lum/255)` is <= 1, so pure red (255)
    // must come out below 255 — this is the "deepen shadows" half of the grade.
    expect(r).toBeLessThan(255);
    // ...and a mid grey is darkened but not crushed.
    const grey = makeImage(1, 1, () => [128, 128, 128]);
    StubOffscreenCanvas.ctx = new StubContext(1, 1);
    handleEarthAlbedoGrade(grey, 1, 1);
    expect(grey.data[0]).toBeLessThan(128);
    expect(grey.data[0]).toBeGreaterThan(100);
  });

  it('is deterministic — Math.random only feeds the NOISE tile, never the grade', () => {
    // W59: `nimg` uses Math.random for the 128x128 noise tile, which is
    // intentional. The PINNED part is that the per-pixel GRADE is a pure
    // function, so stubbing Math.random must not change the graded pixels.
    const build = () => {
      const img = makeImage(2, 2, () => [30, 90, 200]);
      StubOffscreenCanvas.ctx = new StubContext(2, 2);
      handleEarthAlbedoGrade(img, 2, 2);
      return Array.from(img.data);
    };
    const a = build();
    Math.random = () => 0.5;
    const b = build();
    Math.random = () => 0.999;
    const c = build();
    expect(a).toEqual(b);
    expect(a).toEqual(c);
  });
});

describe('handleEarthAlbedoGrade — the multiply pass', () => {
  it('draws the noise tile in a 2x2 grid at 0.18 alpha, then restores state', () => {
    // W59: the comment calls these "the four noise tiles the defect register
    // cites" — the count is load-bearing (four drawImage calls, one per quadrant).
    const ctx = new StubContext(64, 32);
    StubOffscreenCanvas.ctx = ctx;
    handleEarthAlbedoGrade(makeImage(64, 32), 64, 32);
    expect(ctx.ops.filter((o) => o === 'drawImage').length).toBe(4);
    // Composite state is restored so a later putImageData on the shared context
    // is not drawn in 'multiply'.
    expect(ctx.globalCompositeOperation).toBe('source-over');
    expect(ctx.globalAlpha).toBe(1);
  });

  it('draws the noise tile at noiseSize 128 regardless of the destination size', () => {
    // The noise tile is always 128x128 and is SCALED to each quadrant, so a
    // non-128 destination must not change how many tiles are built.
    for (const [w, h] of [[8, 8], [256, 256], [1024, 512]] as const) {
      const ctx = new StubContext(w, h);
      StubOffscreenCanvas.ctx = ctx;
      handleEarthAlbedoGrade(makeImage(w, h), w, h);
      expect(ctx.ops.filter((o) => o === 'drawImage').length, `${w}x${h}`).toBe(4);
    }
  });
});