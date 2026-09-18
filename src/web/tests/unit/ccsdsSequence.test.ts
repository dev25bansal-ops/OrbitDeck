import { describe, it, expect } from 'vitest';
import { nextSequenceCount } from '../../src/components/ccsds/CCSDSPacketInspectorModal';

// FEAT-13: CCSDS 133.0-B-2 §4.2.2 — the packet sequence count is a per-APID
// monotonically incrementing 14-bit counter (wraps at 16384), never random.
describe('CCSDS sequence counter (FEAT-13)', () => {
  it('increments monotonically per APID', () => {
    const counters = new Map<number, number>();
    expect(nextSequenceCount(counters, 0x101)).toBe(0);
    expect(nextSequenceCount(counters, 0x101)).toBe(1);
    expect(nextSequenceCount(counters, 0x101)).toBe(2);
  });

  it('keeps independent counters per APID', () => {
    const counters = new Map<number, number>();
    expect(nextSequenceCount(counters, 0x101)).toBe(0);
    expect(nextSequenceCount(counters, 0x201)).toBe(0);
    expect(nextSequenceCount(counters, 0x201)).toBe(1);
    expect(nextSequenceCount(counters, 0x101)).toBe(1);
  });

  it('wraps at the 14-bit CCSDS limit (16384)', () => {
    const counters = new Map<number, number>();
    counters.set(0x401, 0x3FFE);
    expect(nextSequenceCount(counters, 0x401)).toBe(0x3FFE);
    expect(nextSequenceCount(counters, 0x401)).toBe(0x3FFF);
    expect(nextSequenceCount(counters, 0x401)).toBe(0);
  });
});
