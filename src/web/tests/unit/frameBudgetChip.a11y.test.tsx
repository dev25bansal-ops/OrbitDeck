/**
 * C3D-04 — FrameBudgetChip accessibility (component-level).
 *
 * The pure store/opt-in contract lives in frameBudgetOverlay.test.ts (`.ts`,
 * no React). This file mounts the CHIP, which needs JSX, so it is a `.tsx`.
 *
 * The chip was a visual-only overlay: `role="status"` and an `aria-label`
 * carrying the live values were both absent, so a screen-reader user had no
 * access to the only frame-timing surface in the app.
 *
 * `FrameBudgetChip` renders null unless `isPerfOverlayEnabled()` (D-34), so the
 * chip is mounted under the `?perf=1` opt-in and the store is pre-seeded.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import {
  publishFrameStats,
  type FrameBudgetStats,
} from '../../src/components/3d/frameStatsStore';
import { FrameBudgetChip } from '../../src/components/3d/FrameBudgetOverlay';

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

/**
 * C3D-04: the FrameBudgetChip was a visual-only overlay — `role="status"` and an
 * `aria-label` carrying the live values were both absent, so a screen-reader
 * user had no access to the only frame-timing surface in the app.
 *
 * `FrameBudgetChip` renders null unless `isPerfOverlayEnabled()` (D-34), so the
 * chip is mounted under the `?perf=1` opt-in and the store is pre-seeded.
 */
describe('C3D-04 — FrameBudgetChip accessibility live region', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/?perf=1');
  });

  afterEach(() => {
    window.history.replaceState(null, '', '/');
    publishFrameStats(null);
  });

  it('publishes frame metrics as a polite live region with a value-carrying label', () => {
    publishFrameStats(sampleStats());
    render(<FrameBudgetChip qualityLabel="full" tier={2} />);

    const chip = screen.getByTestId('frame-budget-overlay');
    // Fails if the live-region role is dropped.
    expect(chip.getAttribute('role')).toBe('status');
    expect(chip.getAttribute('aria-live')).toBe('polite');

    // Fails if the label stops carrying the values it exists to announce. A
    // label that only says "frame budget" would satisfy the role assertion
    // while hiding every number from AT — the exact half-fix this pins.
    const label = chip.getAttribute('aria-label') ?? '';
    expect(label).toContain('60 frames per second');
    expect(label).toContain('p50 16.6 milliseconds');
    expect(label).toContain('p95 20.0 milliseconds');
    expect(label).toContain('64 draw calls');
    expect(label).toContain('12,000 triangles');
    expect(label).toContain('heap 42 megabytes');
    expect(label).toContain('tier 2');

    cleanup();
  });

  it('omits the heap clause when the browser exposes no performance.memory', () => {
    publishFrameStats(sampleStats({ heapUsedMb: null }));
    render(<FrameBudgetChip qualityLabel="safe" tier={0} />);

    const label = screen.getByTestId('frame-budget-overlay').getAttribute('aria-label') ?? '';
    expect(label).not.toContain('heap');
    // The rest of the label must survive the absent heap figure.
    expect(label).toContain('60 frames per second');

    cleanup();
  });
});