/**
 * C10 (2026-09-19): trend recorder multi-trace overlay — additive tests.
 *
 * Covers the pure `toggleChannel` multi-select logic extracted for the
 * TrendRecorder channel chips (the ring/ingest/stats core is pinned by
 * src/components/mcc/trendRecorder.test.ts — this file adds ONLY the
 * selection-layer contract: toggle on/off, cap rejection, default
 * preservation, primary ordering and empty-input edge cases).
 */
import { describe, expect, it } from 'vitest';
import { toggleChannel, TREND_TRACE_CAP } from '../../src/state/trendRecorder';

const A = 'eps-bus-v';
const B = 'eps-soc';
const Cc = 'flt-alt';
const D = 'ttc-snr';

describe('toggleChannel (C10 multi-select)', () => {
  it('default preservation: empty selection + toggle = single channel (pre-C10 behavior)', () => {
    const r = toggleChannel([], A);
    expect(r.selected).toEqual([A]);
    expect(r.rejected).toBe(false);
  });

  it('toggle on: appends the clicked channel and makes it the PRIMARY (last)', () => {
    const r = toggleChannel([A], B);
    expect(r.selected).toEqual([A, B]);
    expect(r.rejected).toBe(false);
    // primary = last element
    expect(r.selected[r.selected.length - 1]).toBe(B);
  });

  it('toggle off: clicking a selected secondary removes it', () => {
    const r = toggleChannel([A, B], A);
    expect(r.selected).toEqual([B]);
    expect(r.rejected).toBe(false);
  });

  it('toggle off the primary: primary falls to the last remaining trace', () => {
    const r = toggleChannel([A, B], B); // B was primary
    expect(r.selected).toEqual([A]);
    expect(r.selected[r.selected.length - 1]).toBe(A);
    expect(r.rejected).toBe(false);
  });

  it('the ONLY remaining trace cannot be toggled off (recorder always shows one)', () => {
    const r = toggleChannel([A], A);
    expect(r.selected).toEqual([A]);
    expect(r.rejected).toBe(false);
  });

  it('cap rejection: the 5th distinct channel is rejected with unchanged selection', () => {
    const four = [A, B, Cc, D];
    const r = toggleChannel(four, 'gnc-rate-x');
    expect(r.rejected).toBe(true);
    expect(r.selected).toEqual(four); // unchanged
    expect(r.selected).not.toContain('gnc-rate-x');
  });

  it('cap boundary: exactly cap channels still toggles on (4 allowed by default)', () => {
    expect(TREND_TRACE_CAP).toBe(4);
    const three = [A, B, Cc];
    const r = toggleChannel(three, D);
    expect(r.rejected).toBe(false);
    expect(r.selected).toEqual([...three, D]);
  });

  it('explicit smaller cap: cap=2 rejects the 3rd channel', () => {
    const r = toggleChannel([A, B], Cc, 2);
    expect(r.rejected).toBe(true);
    expect(r.selected).toEqual([A, B]);
  });

  it('explicit smaller cap: cap=1 acts as exclusive single-select replacement', () => {
    const r = toggleChannel([A], B, 1);
    expect(r.rejected).toBe(true);
    expect(r.selected).toEqual([A]); // cannot add a 2nd
    // but toggling the current one off/on still works within cap=1
    const r2 = toggleChannel([A], A, 1);
    expect(r2.selected).toEqual([A]);
    expect(r2.rejected).toBe(false);
  });

  it('cap <= 0 is clamped to 1 (never zero traces)', () => {
    const r = toggleChannel([], A, 0);
    expect(r.rejected).toBe(false);
    expect(r.selected).toEqual([A]);
    const r2 = toggleChannel([A], B, 0);
    expect(r2.rejected).toBe(true);
  });

  it('purity: input array is never mutated', () => {
    const input = [A, B];
    const snapshot = [...input];
    toggleChannel(input, Cc);
    toggleChannel(input, B);
    expect(input).toEqual(snapshot);
  });
});
