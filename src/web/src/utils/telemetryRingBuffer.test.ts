/**
 * W59 (2026-10-05): unit suite for TelemetryRingBuffer — the zero-allocation
 * ring behind the 10 Hz twin telemetry feed (twinStore.ringBuffer), the CSV
 * export, and the federated-learning training window.
 *
 * Pure: Float64Array arithmetic only, no DOM, no timers.
 */
import { describe, expect, it } from 'vitest';
import { TelemetryRingBuffer } from './telemetryRingBuffer';

describe('TelemetryRingBuffer — push/count/capacity', () => {
  it('starts empty', () => {
    const r = new TelemetryRingBuffer(4, 2);
    expect(r.getCount()).toBe(0);
    expect(r.getCapacity()).toBe(4);
    expect(r.getFrame(0)).toBeNull();
  });

  it('counts up to capacity then saturates', () => {
    const r = new TelemetryRingBuffer(3, 2);
    for (let i = 0; i < 10; i++) r.push(i, [i, i]);
    expect(r.getCount()).toBe(3);
    expect(r.getCapacity()).toBe(3);
  });

  it('stores the supplied time and values verbatim', () => {
    const r = new TelemetryRingBuffer(2, 3);
    r.push(12.5, [1, 2, 3]);
    const f = r.getFrame(0)!;
    expect(f.timeSec).toBe(12.5);
    expect(Array.from(f.values)).toEqual([1, 2, 3]);
  });
});

describe('TelemetryRingBuffer — ordering (index 0 is always OLDEST)', () => {
  it('reads back in push order before the ring wraps', () => {
    const r = new TelemetryRingBuffer(4, 1);
    for (let i = 0; i < 3; i++) r.push(i, [i]);
    expect([0, 1, 2].map((i) => r.getFrame(i)!.timeSec)).toEqual([0, 1, 2]);
  });

  it('drops the OLDEST frame once full — newest stays at the last index', () => {
    const r = new TelemetryRingBuffer(3, 1);
    for (let i = 1; i <= 4; i++) r.push(i, [i]);
    // frames 2,3,4 survive; frame 1 is gone.
    expect([0, 1, 2].map((i) => r.getFrame(i)!.timeSec)).toEqual([2, 3, 4]);
  });

  it('stays correctly ordered across MANY wraps (offset maths, not a lucky one)', () => {
    const r = new TelemetryRingBuffer(7, 1);
    const pushed: number[] = [];
    for (let i = 0; i < 100; i++) {
      r.push(i, [i]);
      pushed.push(i);
    }
    const expected = pushed.slice(-7);
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => r.getFrame(i)!.timeSec)).toEqual(expected);
  });

  it('rejects out-of-range indices on both ends', () => {
    const r = new TelemetryRingBuffer(3, 1);
    r.push(1, [1]);
    expect(r.getFrame(-1)).toBeNull();
    expect(r.getFrame(1)).toBeNull(); // count is 1, so index 1 is out of range
    expect(r.getFrame(0)).not.toBeNull();
  });

  it('getFrame returns a subarray VIEW sized to the channel count', () => {
    const r = new TelemetryRingBuffer(2, 5);
    r.push(1, [1, 2, 3, 4, 5]);
    expect(r.getFrame(0)!.values.length).toBe(5);
  });
});

describe('TelemetryRingBuffer — clear', () => {
  it('resets count, head, and zeroes the payload', () => {
    const r = new TelemetryRingBuffer(2, 2);
    r.push(1, [1, 1]);
    r.push(2, [2, 2]);
    r.clear();
    expect(r.getCount()).toBe(0);
    expect(r.getFrame(0)).toBeNull();
    // Refill after clear must not surface pre-clear data.
    r.push(3, [3, 3]);
    expect(r.getFrame(0)!.values[0]).toBe(3);
    expect(r.getFrame(0)!.timeSec).toBe(3);
  });
});

describe('TelemetryRingBuffer — W59 short-push staleness', () => {
  it('a short push records no-data (NaN) in the unwritten channels, not the previous frame', () => {
    // W59 BUG: push() writes only min(len, channels) entries and never clears
    // the rest of the slot. The live twin (twinStore.ts) pushes 12 values into
    // a 32-channel ring, so channels 12..31 are permanently the residue of
    // whatever frame occupied the slot before — a plausible-looking number
    // that belongs to a DIFFERENT instant. Absent channels now record NaN,
    // the buffer's existing no-data encoding (CSV export emits an empty
    // cell; the ML guards skip non-finite values).
    const r = new TelemetryRingBuffer(3, 4);
    r.push(1, [1, 1, 1, 1]);
    r.push(2, [2, 2, 2, 2]);
    r.push(3, [3, 3, 3, 3]);
    // Full now; this push reuses the slot that held frame 1.
    r.push(4, [4, 4]);
    const newest = r.getFrame(2)!;
    expect(newest.timeSec).toBe(4);
    // Channels 0,1 are this frame; 2,3 were never written this frame → NaN.
    expect(Array.from(newest.values)).toEqual([4, 4, Number.NaN, Number.NaN]);
  });

  it('a short push on a fresh slot leaves no-data (NaN), not zeros, in the unwritten channels', () => {
    const r = new TelemetryRingBuffer(4, 3);
    r.push(1, [7, 7]);
    expect(Array.from(r.getFrame(0)!.values)).toEqual([7, 7, Number.NaN]);
  });

  it('PINNED: unwritten channels are NaN regardless of what the evicted frame held', () => {
    // This documents the fixed behaviour: the two cases above differ only in
    // what was written this frame — an unwritten channel is no-data either
    // way, never the previous frame's residue and never a plausible zero.
    const r = new TelemetryRingBuffer(2, 3);
    r.push(1, [5, 5, 5]);
    r.push(2, [6, 6, 6]);
    r.push(3, [7, 7]); // reuses the slot holding frame 1
    expect(Array.from(r.getFrame(1)!.values)).toEqual([7, 7, Number.NaN]);
  });
});

describe('TelemetryRingBuffer — degenerate and hostile input', () => {
  it('a zero-capacity ring accepts pushes without corrupting head', () => {
    const r = new TelemetryRingBuffer(0, 4);
    expect(() => r.push(1, [1, 2, 3, 4])).not.toThrow();
    expect(r.getCount()).toBe(0);
    expect(r.getFrame(0)).toBeNull();
  });

  it('a zero-channel ring still records the timestamp with an empty view', () => {
    const r = new TelemetryRingBuffer(3, 0);
    r.push(42, [1, 2, 3]);
    const f = r.getFrame(0)!;
    expect(f.timeSec).toBe(42);
    expect(f.values.length).toBe(0);
  });

  it('a missing (undefined) channel is stored as NaN (no-data), never 0', () => {
    const r = new TelemetryRingBuffer(2, 3);
    // `push` records absent channels as NaN — the buffer's no-data encoding.
    // An explicit `undefined` is observationally identical to a sparse hole
    // and does not trip the no-sparse-arrays lint. 0 would be a plausible
    // reading for data that was never supplied.
    r.push(1, [1, undefined as unknown as number, 3]);
    expect(Array.from(r.getFrame(0)!.values)).toEqual([1, Number.NaN, 3]);
  });

  it('stores non-finite values verbatim (no silent sanitisation)', () => {
    // Consumers filter their own NaN (federatedLearningService skips
    // non-finite channels; telemetryExport emits an empty CSV cell), so the
    // ring must NOT launder them into 0 — that would make a dead sensor
    // indistinguishable from a healthy one reading zero.
    const r = new TelemetryRingBuffer(2, 2);
    r.push(1, [Number.NaN, Number.POSITIVE_INFINITY]);
    expect(Array.from(r.getFrame(0)!.values)).toEqual([Number.NaN, Number.POSITIVE_INFINITY]);
  });

  it('a NaN timestamp is stored, not rejected', () => {
    const r = new TelemetryRingBuffer(2, 1);
    r.push(Number.NaN, [1]);
    expect(Number.isNaN(r.getFrame(0)!.timeSec)).toBe(true);
  });

  it('an over-long channel array is truncated to the channel width', () => {
    const r = new TelemetryRingBuffer(2, 2);
    r.push(1, [1, 2, 3, 4, 5]);
    expect(Array.from(r.getFrame(0)!.values)).toEqual([1, 2]);
  });
});
