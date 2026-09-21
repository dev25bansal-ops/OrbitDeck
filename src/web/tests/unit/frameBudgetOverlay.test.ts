import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  isPerfOverlayEnabled,
  publishFrameStats,
  subscribeFrameStats,
  getFrameStatsSnapshot,
  type FrameBudgetStats,
} from '../../src/components/3d/FrameBudgetOverlay';

/**
 * D-34 regression contract: the frame-budget overlay is an EXPLICIT opt-in.
 *
 * Pins the two halves of the fix:
 *   1. `isPerfOverlayEnabled()` must be OFF by default in EVERY build — dev
 *      included. The probe used to mount unconditionally in dev and stream
 *      stats into the top-level viewer's React state at 2 Hz; now nothing
 *      mounts or re-renders unless `?perf=1` is present (the flag the e2e
 *      perf gate and the `?quality=` overrides already use).
 *   2. The stats stream travels through the tiny external store the chip
 *      self-subscribes to — publish/notify/snapshot semantics, with no
 *      viewer-level React state in the loop at all.
 */

const sampleStats = (over: Partial<FrameBudgetStats> = {}): FrameBudgetStats => ({
  fps: 60,
  p50Ms: 16.6,
  p95Ms: 20,
  maxMs: 33,
  drawCalls: 64,
  triangles: 12_000,
  heapUsedMb: 42,
  updatedAt: 1,
  ...over,
});

describe('isPerfOverlayEnabled — explicit opt-in (D-34)', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('is OFF by default with no query params', () => {
    expect(isPerfOverlayEnabled()).toBe(false);
  });

  it('is OFF in the presence of unrelated params (no accidental enable)', () => {
    window.history.replaceState(null, '', '/?view=groundtrack&quality=safe&console=ops');
    expect(isPerfOverlayEnabled()).toBe(false);
  });

  it('is ON with the explicit ?perf=1 opt-in', () => {
    window.history.replaceState(null, '', '/?perf=1');
    expect(isPerfOverlayEnabled()).toBe(true);
  });
});

describe('frame-stats external store — probe → chip stream (D-34)', () => {
  beforeEach(() => {
    // Module-level store persists across tests in this file; reset it.
    publishFrameStats(null);
  });

  it('publishes a snapshot and notifies subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeFrameStats(listener);
    const stats = sampleStats();

    publishFrameStats(stats);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getFrameStatsSnapshot()).toBe(stats);

    unsubscribe();
  });

  it('publish(null) clears the snapshot (probe unmount)', () => {
    publishFrameStats(sampleStats());
    publishFrameStats(null);
    expect(getFrameStatsSnapshot()).toBeNull();
  });

  it('unsubscribe stops notifications', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeFrameStats(listener);
    unsubscribe();

    publishFrameStats(sampleStats());
    expect(listener).not.toHaveBeenCalled();
  });
});