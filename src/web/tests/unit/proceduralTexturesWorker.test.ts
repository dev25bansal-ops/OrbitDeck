/**
 * A16-H1 regression suite for proceduralTexturesWorker.ts.
 *
 * The Kapton brushed-anisotropic worker path used to be dead code: the
 * main-thread wrapper's `wrapBitmap()` assigned `tex.image.width/height`,
 * but ImageBitmap exposes those as READ-ONLY getters, so the assignment
 * threw a strict-mode TypeError, the worker promise ALWAYS rejected, and
 * proceduralTextures.ts fell back to the ~1M-iteration synchronous loop on
 * the main thread — exactly what B-09 was supposed to eliminate.
 *
 * These tests simulate the worker's postMessage reply with a fake
 * Worker class + a getter-only ImageBitmap (deterministic, no real worker
 * thread, no OffscreenCanvas needed) and pin:
 *   1. the message handler resolves a usable THREE.CanvasTexture without
 *      throwing on the (former) mutation path;
 *   2. the bitmap's own dimensions survive untouched on tex.image;
 *   3. the shared-promise cache issues at most one worker request;
 *   4. a replaced/cleared cached bitmap is .close()d (GPU memory release);
 *   5. a worker 'error' event rejects the request and the cache resets so a
 *      later caller can retry (the sync fallback contract).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  getKaptonBrushedAnisotropicInWorker,
  __resetKaptonWorkerCache,
} from '../../src/components/3d/proceduralTexturesWorker';

/* ---------- fakes ---------- */

/** ImageBitmap stand-in with getter-only width/height (like the real thing).
 *  Any `bitmap.width = x` assignment from module code (ESM strict mode)
 *  throws TypeError — this is the exact shape that killed the old worker path. */
function makeReadOnlyBitmap(width: number, height: number) {
  const close = vi.fn();
  const bitmap: { close: ReturnType<typeof vi.fn> } = { close };
  Object.defineProperty(bitmap, 'width', { get: () => width, enumerable: true });
  Object.defineProperty(bitmap, 'height', { get: () => height, enumerable: true });
  return { bitmap: bitmap as unknown as ImageBitmap, close };
}

type MessageHandler = (event: { data: unknown }) => void;
type ErrorHandler = (event: { message?: string }) => void;

class FakeWorker {
  static instances: FakeWorker[] = [];
  static lastBitmap: ImageBitmap | null = null;
  /** Flip to true to make every request die via the worker 'error' event. */
  static failMode = false;
  /** Flip to true to make every request hang forever (no reply at all). */
  static hangMode = false;

  messageHandler: MessageHandler | null = null;
  errorHandler: ErrorHandler | null = null;
  posted: Array<{ id: number; type: string; width: number; height: number }> = [];
  terminate = vi.fn();

  constructor() {
    FakeWorker.instances.push(this);
  }

  addEventListener(type: string, fn: MessageHandler | ErrorHandler): void {
    if (type === 'message') this.messageHandler = fn as MessageHandler;
    else if (type === 'error') this.errorHandler = fn as ErrorHandler;
  }

  postMessage(msg: { id: number; type: string; width: number; height: number }): void {
    this.posted.push(msg);
    if (FakeWorker.hangMode) return; // simulated dead worker: no reply, ever
    if (FakeWorker.failMode) {
      queueMicrotask(() => this.errorHandler?.({ message: 'fake worker error' }));
      return;
    }
    const { bitmap } = makeReadOnlyBitmap(msg.width, msg.height);
    FakeWorker.lastBitmap = bitmap;
    queueMicrotask(() =>
      this.messageHandler?.({
        data: { id: msg.id, ok: true, bitmap, width: msg.width, height: msg.height },
      })
    );
  }
}

beforeEach(() => {
  FakeWorker.instances = [];
  FakeWorker.lastBitmap = null;
  FakeWorker.failMode = false;
  FakeWorker.hangMode = false;
  vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker);
  __resetKaptonWorkerCache();
});

afterEach(() => {
  __resetKaptonWorkerCache();
  vi.unstubAllGlobals();
});

/* ---------- tests ---------- */

describe('proceduralTexturesWorker — A16-H1 worker message path', () => {
  it('resolves a usable CanvasTexture from a getter-only ImageBitmap without throwing', async () => {
    const tex = await getKaptonBrushedAnisotropicInWorker(1024, 1024);

    expect(tex).toBeInstanceOf(THREE.CanvasTexture);
    // The old code mutated tex.image.width/height here → strict-mode TypeError.
    // The resolved texture must carry the worker's bitmap verbatim.
    expect(tex.image).toBe(FakeWorker.lastBitmap);
    expect(tex.image.width).toBe(1024);
    expect(tex.image.height).toBe(1024);
    expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(tex.wrapS).toBe(THREE.RepeatWrapping);
    expect(tex.wrapT).toBe(THREE.RepeatWrapping);
    expect(tex.anisotropy).toBe(8);
    // Stashed dimensions survive for consumers.
    const stashed = tex as unknown as { __bitmapWidth: number; __bitmapHeight: number };
    expect(stashed.__bitmapWidth).toBe(1024);
    expect(stashed.__bitmapHeight).toBe(1024);
  });

  it('spawns one worker and shares the in-flight/resolved bitmap across calls', async () => {
    const [a, b] = await Promise.all([
      getKaptonBrushedAnisotropicInWorker(1024, 1024),
      getKaptonBrushedAnisotropicInWorker(1024, 1024),
    ]);
    const c = await getKaptonBrushedAnisotropicInWorker(1024, 1024);

    expect(FakeWorker.instances.length).toBe(1);
    expect(FakeWorker.instances[0].posted.length).toBe(1);
    expect(a.image).toBe(FakeWorker.lastBitmap);
    expect(b.image).toBe(a.image);
    expect(c.image).toBe(a.image);
  });

  it('closes the cached bitmap when the cache is reset/replaced (GPU memory)', async () => {
    await getKaptonBrushedAnisotropicInWorker(1024, 1024);
    const first = FakeWorker.lastBitmap as unknown as { close: ReturnType<typeof vi.fn> };
    expect(first.close).not.toHaveBeenCalled();

    __resetKaptonWorkerCache();
    expect(first.close).toHaveBeenCalledTimes(1);

    // A fresh request after reset tears down + respawns the worker and
    // tracks the new bitmap.
    await getKaptonBrushedAnisotropicInWorker(1024, 1024);
    expect(FakeWorker.instances.length).toBe(2);
    expect(FakeWorker.instances[1].posted.length).toBe(1);
    expect(FakeWorker.lastBitmap).not.toBe(first as unknown as ImageBitmap);
  });

  it('worker error rejects, resets the cache and lets a later caller retry', async () => {
    FakeWorker.failMode = true;
    await expect(getKaptonBrushedAnisotropicInWorker(1024, 1024)).rejects.toThrow(/worker error/);

    FakeWorker.failMode = false;
    const tex = await getKaptonBrushedAnisotropicInWorker(1024, 1024);
    expect(tex).toBeInstanceOf(THREE.CanvasTexture);
    expect(tex.image).toBe(FakeWorker.lastBitmap);
  });

  // ---- Wave 52 (audit 1.1/1.2): dead-worker + hung-worker resilience ----

  it('drops the dead worker on error: a retry spawns a FRESH worker, never reuses the dead one', async () => {
    FakeWorker.failMode = true;
    await expect(getKaptonBrushedAnisotropicInWorker(1024, 1024)).rejects.toThrow(/worker error/);
    expect(FakeWorker.instances.length).toBe(1);
    const dead = FakeWorker.instances[0];
    expect(dead.terminate).toHaveBeenCalledTimes(1);
    expect(dead.posted.length).toBe(1);

    // Before the fix, workerInstance stayed set and the retry postMessage'd
    // into the dead instance — silently, forever. The retry must construct
    // a brand-new Worker instead.
    FakeWorker.failMode = false;
    const tex = await getKaptonBrushedAnisotropicInWorker(1024, 1024);
    expect(FakeWorker.instances.length).toBe(2);
    expect(FakeWorker.instances[1]).not.toBe(dead);
    expect(FakeWorker.instances[1].posted.length).toBe(1);
    expect(tex).toBeInstanceOf(THREE.CanvasTexture);
  });

  it('rejects a hung worker via the reply timeout (promise never hangs)', async () => {
    vi.useFakeTimers();
    try {
      FakeWorker.hangMode = true;
      const p = getKaptonBrushedAnisotropicInWorker(1024, 1024);
      // Attach the rejection handler BEFORE the watchdog fires: under fake
      // timers a rejection raised inside advanceTimersByTimeAsync() with no
      // handler yet is flagged as unhandled (vitest treats that as an error).
      const assertion = expect(p).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(5001);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces the hung worker after timeout: the next request succeeds on a fresh worker', async () => {
    vi.useFakeTimers();
    try {
      FakeWorker.hangMode = true;
      const p = getKaptonBrushedAnisotropicInWorker(1024, 1024);
      const assertion = expect(p).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(5001);
      await assertion;
    } finally {
      vi.useRealTimers();
    }

    FakeWorker.hangMode = false;
    const tex = await getKaptonBrushedAnisotropicInWorker(1024, 1024);
    expect(FakeWorker.instances.length).toBe(2);
    expect(tex).toBeInstanceOf(THREE.CanvasTexture);
    expect(tex.image).toBe(FakeWorker.lastBitmap);
  });

  // ---- K4-07: the worker-side cache must be keyed by size ----
  //
  // The caller in proceduralTextures.ts keys its own texture cache by
  // `kapton-brushed-anisotropic-${width}x${height}`, but the worker wrapper held ONE
  // shared promise slot for every size. A second size therefore replayed the FIRST
  // bitmap, and the only symptom was a console.warn: a silent resolution mismatch,
  // plus a redundant worker round-trip. These tests pin the dimension keying.

  it('caches per size: a second size gets its own request and its own bitmap', async () => {
    const big = await getKaptonBrushedAnisotropicInWorker(1024, 1024);
    expect(FakeWorker.instances.length).toBe(1);
    expect(FakeWorker.instances[0].posted.length).toBe(1);

    const small = await getKaptonBrushedAnisotropicInWorker(256, 128);

    // A dimension-agnostic cache hands the 1024x1024 bitmap to the 256x128 caller.
    expect(small.image).not.toBe(big.image);
    expect(small.image.width).toBe(256);
    expect(small.image.height).toBe(128);

    // ...and the work is actually done once per distinct size, not skipped.
    expect(FakeWorker.instances[0].posted.length).toBe(2);
    expect(FakeWorker.instances[0].posted[1]).toMatchObject({
      type: 'kapton_brushed_anisotropic',
      width: 256,
      height: 128,
    });

    // Each size stays independently cached: the repeat call adds no traffic.
    const smallAgain = await getKaptonBrushedAnisotropicInWorker(256, 128);
    expect(smallAgain.image).toBe(small.image);
    expect(FakeWorker.instances[0].posted.length).toBe(2);

    // And the first size is untouched by the second size resolving.
    expect(big.image.width).toBe(1024);
    expect(big.image.height).toBe(1024);
  });

  it('a failure at one size leaves the cached entry of another size intact', async () => {
    const big = await getKaptonBrushedAnisotropicInWorker(1024, 1024);
    const bigBitmap = big.image;

    // Fail a DIFFERENT size. A single shared slot was nulled by the .catch reset,
    // which evicted the already-resolved 1024x1024 entry as collateral damage.
    FakeWorker.failMode = true;
    await expect(getKaptonBrushedAnisotropicInWorker(256, 128)).rejects.toThrow(/worker error/);

    FakeWorker.failMode = false;
    const bigAgain = await getKaptonBrushedAnisotropicInWorker(1024, 1024);

    // Still served from cache: same bitmap, no respawn of the dead worker.
    expect(bigAgain.image).toBe(bigBitmap);
    expect(FakeWorker.instances.length).toBe(1);
  });
});
