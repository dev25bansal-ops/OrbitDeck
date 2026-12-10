import { describe, it, expect } from 'vitest';
import { TelemetryRingBuffer } from '../../src/utils/telemetryRingBuffer';

describe('TelemetryRingBuffer (I1 fix)', () => {
  it('wraps without allocation', () => {
    const r = new TelemetryRingBuffer(4, 2);
    for (let i = 0; i < 6; i++) r.push(i, [i, i * 2]);
    expect(r.getCount()).toBe(4);
    // Oldest retained should be time 2 (capacity 4, head moved 6 times)
    expect(r.getFrame(0)!.timeSec).toBe(2);
    expect(r.getFrame(0)!.values[0]).toBe(2);
  });

  it('maintains 32 channels; unwritten channels read as no-data (NaN)', () => {
    const r = new TelemetryRingBuffer(600, 32);
    r.push(0, [1, 2, 3]);
    const f = r.getFrame(0)!;
    expect(f.values.length).toBe(32);
    expect(f.values[0]).toBe(1);
    // Channels the push never supplied are absent data — NaN, not a plausible 0.
    expect(Number.isNaN(f.values[31])).toBe(true);
  });

  it('clear resets head', () => {
    const r = new TelemetryRingBuffer(10, 4);
    r.push(1, [1, 2, 3, 4]);
    r.clear();
    expect(r.getCount()).toBe(0);
    expect(r.getFrame(0)).toBeNull();
  });
});

// W31: wraparound / indexing semantics edge cases.
describe('TelemetryRingBuffer — wraparound and indexing (W31)', () => {
  it('keeps timestamp ordering across two full wraparounds (frame 0 = oldest)', () => {
    const r = new TelemetryRingBuffer(4, 2);
    // 12 pushes = 3 full wraps over capacity 4 (integer seconds — no float compare).
    for (let i = 0; i < 12; i++) r.push(i, [i, i]);
    expect(r.getCount()).toBe(4);
    // Oldest retained is the 9th push (i = 8): frames must read 8, 9, 10, 11 in order.
    const times = [0, 1, 2, 3].map((i) => r.getFrame(i)!.timeSec);
    expect(times).toEqual([8, 9, 10, 11]);
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeGreaterThan(times[i - 1]); // strictly increasing after 2 wraps
    }
    // Newest frame (index count-1) is the last push.
    expect(r.getFrame(3)!.values[0]).toBe(11);
  });

  it('getFrame(i) is 0-based from the oldest frame during the fill phase', () => {
    const r = new TelemetryRingBuffer(8, 2);
    for (let i = 0; i < 3; i++) r.push(i, [i]);
    expect(r.getCount()).toBe(3);
    // count < capacity: index maps directly onto push order (no wrap offset).
    expect(r.getFrame(0)!.timeSec).toBe(0);
    expect(r.getFrame(1)!.timeSec).toBe(1);
    expect(r.getFrame(2)!.timeSec).toBe(2);
  });

  it('getFrame returns null for out-of-range indices', () => {
    const r = new TelemetryRingBuffer(4, 2);
    expect(r.getFrame(0)).toBeNull();  // empty
    r.push(1, [1]);
    expect(r.getFrame(-1)).toBeNull(); // negative
    expect(r.getFrame(1)).toBeNull();  // >= count
    expect(r.getFrame(1e9)).toBeNull();
    expect(r.getFrame(0)).not.toBeNull();
  });

  it('subarray views expose exactly `channels` correct values after wrap', () => {
    const cap = 4;
    const r = new TelemetryRingBuffer(cap, 3);
    for (let i = 0; i < cap * 3; i++) r.push(i, [i, i * 10, i * 100]); // 3 wraps
    for (let k = 0; k < cap; k++) {
      const f = r.getFrame(k)!;
      const oldest = 2 * cap + k; // first push of the last generation
      expect(f.values.length).toBe(3);
      expect(f.values[0]).toBe(oldest);
      expect(f.values[1]).toBe(oldest * 10);
      expect(f.values[2]).toBe(oldest * 100);
      expect(f.timeSec).toBe(oldest);
    }
  });

  it('push with a longer array truncates to the channel count', () => {
    const r = new TelemetryRingBuffer(2, 4);
    r.push(0, [1, 2, 3, 4, 5, 6, 7]);
    const f = r.getFrame(0)!;
    expect(f.values.length).toBe(4);
    expect(Array.from(f.values)).toEqual([1, 2, 3, 4]); // channels 5-7 silently dropped
  });

  it('push with a shorter array leaves unwritten channels as no-data (NaN), never stale residue or zero', () => {
    // push writes min(len, channels) values this frame; every channel it did
    // not write is absent data and must record NaN — a reused slot must not
    // surface the previous frame's values, and a fresh slot must not surface
    // a plausible zero.
    const r = new TelemetryRingBuffer(1, 4);
    r.push(0, [10, 20, 30, 40]);
    r.push(1, [11]); // shorter array onto the SAME (only) slot after wrap
    const f = r.getFrame(0)!;
    expect(f.values[0]).toBe(11);          // newest value written
    expect(Number.isNaN(f.values[1])).toBe(true); // unwritten this frame → no-data
    expect(Number.isNaN(f.values[2])).toBe(true);
    expect(Number.isNaN(f.values[3])).toBe(true);

    // A fresh (never-written) slot likewise: supplied value present, rest no-data.
    const fresh = new TelemetryRingBuffer(2, 4);
    fresh.push(0, [7]);
    const fv = fresh.getFrame(0)!.values;
    expect(fv[0]).toBe(7);
    expect(Number.isNaN(fv[1]) && Number.isNaN(fv[2]) && Number.isNaN(fv[3])).toBe(true);
  });

  it('clear + refill re-enters the fill-phase indexing mode', () => {
    const r = new TelemetryRingBuffer(3, 2);
    for (let i = 0; i < 7; i++) r.push(i, [i]); // wrapped
    r.clear();
    for (let i = 0; i < 2; i++) r.push(100 + i, [i]);
    expect(r.getCount()).toBe(2);
    expect(r.getFrame(0)!.timeSec).toBe(100); // direct indexing again, no stale wrap offset
    expect(r.getFrame(1)!.timeSec).toBe(101);
  });
});
