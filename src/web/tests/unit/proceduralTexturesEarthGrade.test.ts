/**
 * D-33 regression suite for the Earth-albedo-grade worker path in
 * proceduralTexturesWorker.ts.
 *
 * `requestEarthAlbedoGrade` sends the base canvas pixels to the
 * proceduralTextures.worker as a TRANSFERABLE ImageData (zero-copy) and
 * resolves with the graded ImageData the worker posts back. These tests
 * simulate that reply with a fake Worker (no real thread, no
 * OffscreenCanvas) and pin:
 *   1. the request posts the earth_albedo_grade message and transfers the
 *      ImageData's backing buffer (zero-copy contract);
 *   2. the request resolves with the worker's graded ImageData (id-mapped,
 *      concurrent requests stay independent);
 *   3. a worker 'error' event rejects the request, so
 *      getEarthTexture's catch falls back to the synchronous grade.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  requestEarthAlbedoGrade,
  __resetKaptonWorkerCache,
} from '../../src/components/3d/proceduralTexturesWorker';

/* ---------- fakes ---------- */

type AnyHandler = (event: { data?: unknown; message?: string }) => void;

class FakeWorker {
  static instances: FakeWorker[] = [];
  posted: Array<{ msg: Record<string, unknown>; transfer: unknown[] }> = [];
  private handlers: Record<string, AnyHandler[]> = {};

  constructor() {
    FakeWorker.instances.push(this);
  }

  addEventListener(type: string, fn: AnyHandler): void {
    (this.handlers[type] ??= []).push(fn);
  }

  postMessage(msg: Record<string, unknown>, transfer: unknown[]): void {
    this.posted.push({ msg, transfer });
  }

  terminate(): void {
    /* no-op — the fake owns no real thread */
  }

  reply(data: unknown): void {
    for (const fn of this.handlers['message'] ?? []) fn({ data });
  }

  fail(message: string): void {
    for (const fn of this.handlers['error'] ?? []) fn({ message });
  }
}

function makeImageData(w: number, h: number): ImageData {
  return {
    data: new Uint8ClampedArray(w * h * 4),
    width: w,
    height: h,
  } as unknown as ImageData;
}

let latestWorker: FakeWorker;

/** The wrapper constructs its worker lazily on first request — read the
 *  freshest instance AFTER the request under test has been made. */
function currentWorker(): FakeWorker {
  return FakeWorker.instances[FakeWorker.instances.length - 1];
}

beforeEach(() => {
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker);
  __resetKaptonWorkerCache();
  latestWorker = currentWorker();
});

afterEach(() => {
  __resetKaptonWorkerCache();
  vi.unstubAllGlobals();
});

/* ---------- tests ---------- */

describe('requestEarthAlbedoGrade — D-33 worker message path', () => {
  it('posts the grade request and transfers the ImageData buffer (zero-copy)', async () => {
    const img = makeImageData(1024, 512);
    const buffer = img.data.buffer;
    const graded = makeImageData(1024, 512);

    const pending = requestEarthAlbedoGrade(img, 1024, 512);
    latestWorker = currentWorker();
    expect(latestWorker.posted.length).toBe(1);
    expect(latestWorker.posted[0].msg.type).toBe('earth_albedo_grade');
    expect(latestWorker.posted[0].msg.width).toBe(1024);
    expect(latestWorker.posted[0].msg.height).toBe(512);
    // The caller's backing buffer is listed as transferable.
    expect(latestWorker.posted[0].transfer).toContain(buffer);

    latestWorker.reply({ id: latestWorker.posted[0].msg.id, ok: true, graded, width: 1024, height: 512 });
    await expect(pending).resolves.toBe(graded);
  });

  it('maps replies by id so concurrent requests stay independent', async () => {
    const a = makeImageData(8, 8);
    const b = makeImageData(8, 8);
    const gradedA = makeImageData(8, 8);
    const gradedB = makeImageData(8, 8);

    const pa = requestEarthAlbedoGrade(a, 8, 8);
    const pb = requestEarthAlbedoGrade(b, 8, 8);
    latestWorker = currentWorker();
    expect(latestWorker.posted.length).toBe(2);
    expect(latestWorker.posted[0].msg.id).not.toBe(latestWorker.posted[1].msg.id);

    // Reply out of order — each promise must get its own payload.
    latestWorker.reply({ id: latestWorker.posted[1].msg.id, ok: true, graded: gradedB, width: 8, height: 8 });
    latestWorker.reply({ id: latestWorker.posted[0].msg.id, ok: true, graded: gradedA, width: 8, height: 8 });

    await expect(pa).resolves.toBe(gradedA);
    await expect(pb).resolves.toBe(gradedB);
  });

  it('rejects on worker error so the caller falls back to the sync grade', async () => {
    const img = makeImageData(16, 16);
    const pending = requestEarthAlbedoGrade(img, 16, 16);
    latestWorker = currentWorker();
    latestWorker.fail('fake worker error');
    await expect(pending).rejects.toThrow(/worker error/);
  });
});