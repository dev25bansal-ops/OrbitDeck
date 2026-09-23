/**
 * §5.2 remount soak — 20 mount/unmount cycles of the 3D viewer.
 *
 * Audit gap (3D Folder Audit 2026-09-23 §5.2 / Gaps-2): every leak fix
 * (A16-H1/H2/H4, BUG-05, D-33) was justified by MANUAL audit; there is no
 * automated soak. This spec toggles the in-app view switch (3D twin ⇄
 * ground-track map — the same header controls the operator uses, no page
 * reload) 20 times and asserts the JS heap does not grow by ≥ 20 MB across
 * the cycle.
 *
 * Design decisions (empirically verified at HEAD 52824ac before writing):
 *
 * 1. Route toggle, not reload: the header buttons
 *    ("Switch to ground-track map view" / "Switch to 3D digital twin view")
 *    unmount/remount the lazy R3F <Canvas> in-place (App.tsx viewMode).
 *    Probe-measured: unmount ≈ 2.2 s (ground-track marker visible, canvas
 *    count → 0), remount ≈ 0.5 s. 20 cycles ≈ 60 s + cold load/warmup —
 *    inside the ~90 s runtime budget. A full page.goto would reload the
 *    app shell each cycle and measure the loader, not the viewer.
 *
 * 2. Heap measurement: `performance.memory.usedJSHeapSize` (Chromium-only;
 *    probe-verified present in this Playwright runner — ~91 MB used at
 *    baseline). Noise policy: median of 3 samples 700 ms apart for BOTH
 *    baseline and after-cycle reads. `window.__orbitdeckPerf.heapUsedMb`
 *    (FrameBudgetOverlay, ?perf=1) is attached as the cross-check channel,
 *    never asserted on its own (it is the same underlying API, rounded).
 *
 * 3. HONEST LIMITATION (per task instruction): the audit's alternative —
 *    `renderer.info.memory` geometry/texture counts returning to baseline
 *    after unmount — requires a debug handle into the renderer. The app
 *    does NOT expose one (grep-verified: the only published handles are
 *    `window.__orbitdeckPerf` with drawCalls/triangles/heapUsedMb and
 *    `window.__orbitdeckPerfQuality`). The GPU-side leak channel is
 *    therefore not directly observed here; to compensate, every cycle also
 *    asserts the canvas element count returns to 0 (full DOM unmount) and
 *    the perf stats confirm the frame loop stays published after the last
 *    remount (a wedged/leaked remount sequence would starve it).
 *
 * 4. Budget: growth < 20 MB (20 × 1024 × 1024 bytes) as the audit states.
 *    A real leak of even a few textures per cycle would blow past both
 *    this budget and the probe's 120 MB limit long before cycle 20.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { FrameBudgetStats } from '../../src/components/3d/FrameBudgetOverlay';

const CYCLES = 20;
const HEAP_GROWTH_BUDGET_BYTES = 20 * 1024 * 1024;
const SAMPLE_INTERVAL_MS = 700;

interface HeapSample {
  /** performance.memory.usedJSHeapSize (Chromium-only), null if missing. */
  usedJSHeapSize: number | null;
  /** FrameBudgetOverlay-published heap (same underlying API, rounded). */
  heapUsedMb: number | null;
}

async function sampleHeap(page: Page): Promise<HeapSample> {
  return await page.evaluate(() => {
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return {
      usedJSHeapSize: typeof mem?.usedJSHeapSize === 'number' ? mem.usedJSHeapSize : null,
      heapUsedMb: window.__orbitdeckPerf?.heapUsedMb ?? null,
    };
  });
}

/** Median of the usedJSHeapSize readings across `n` spaced samples. */
async function medianHeap(page: Page, n: number): Promise<number | null> {
  const vals: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = await sampleHeap(page);
    if (s.usedJSHeapSize !== null) vals.push(s.usedJSHeapSize);
    if (i < n - 1) await page.waitForTimeout(SAMPLE_INTERVAL_MS);
  }
  if (vals.length === 0) return null;
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)];
}

const MB = 1024 * 1024;

test('remount soak: 20 mount/unmount cycles keep JS heap growth under 20 MB', async ({ page }) => {
  // Safety timeout 150 s absorbs cold starts; the NOMINAL path stays under
  // ~90 s (probe-measured cycle ≈ 2.7 s → ~60 s loop + ~15 s load/settle).
  test.setTimeout(150_000);

  await page.goto('/?perf=1');

  // App-mounted marker on the default 3D view (same as perf.spec.ts).
  await expect(page.getByText('BUS INTEGRITY:')).toBeVisible({ timeout: 20000 });
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible({ timeout: 30000 });

  // Heap source availability gate — skip honestly if the runner lacks it.
  const first = await sampleHeap(page);
  if (first.usedJSHeapSize === null) {
    test.skip(
      true,
      'performance.memory unavailable in this runner — and the app exposes no ' +
        'renderer debug handle for renderer.info geometry/texture counts, so the ' +
        'heap-gated soak cannot run here. See spec header (limitation documented).'
    );
    return;
  }

  // Warmup: let the lazy three-vendor chunk, textures and PMREM settle so
  // the baseline does not include first-paint allocations.
  await page.waitForTimeout(4000);

  const baseline = await medianHeap(page, 3);
  expect(baseline).not.toBeNull();
  console.log(`[remount soak] baseline usedJSHeapSize=${(baseline! / MB).toFixed(1)} MB`);

  const groundTrackBtn = page.getByLabel('Switch to ground-track map view');
  const twinBtn = page.getByLabel('Switch to 3D digital twin view');
  const snapshots: Array<{ cycle: number; usedMB: number }> = [];

  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    // UNMOUNT: switch to the canvas-free ground-track view.
    await groundTrackBtn.click();
    await expect(
      page.getByText('COMMAND UPLINK TERMINAL'),
      `cycle ${cycle}: ground-track view must mount after the viewer unmounts`
    ).toBeVisible({ timeout: 15000 });
    expect(
      await page.locator('canvas').count(),
      `cycle ${cycle}: the 3D canvas must be fully removed from the DOM`
    ).toBe(0);

    // REMOUNT: switch back to the 3D twin.
    await twinBtn.click();
    await expect(canvas, `cycle ${cycle}: the 3D canvas must remount`).toBeVisible({
      timeout: 30000,
    });

    if (cycle % 4 === 0 || cycle === CYCLES) {
      const s = await sampleHeap(page);
      snapshots.push({ cycle, usedMB: (s.usedJSHeapSize as number) / MB });
      console.log(
        `[remount soak] cycle ${cycle}: usedJSHeapSize=${snapshots[snapshots.length - 1].usedMB.toFixed(1)} MB`
      );
    }
  }

  // Settle, then the post-cycle read.
  await page.waitForTimeout(2000);
  const after = await medianHeap(page, 3);
  expect(after).not.toBeNull();
  const growthBytes = after! - baseline!;
  const growthMB = growthBytes / MB;

  const probeCross: FrameBudgetStats | null = await page.evaluate(
    () => window.__orbitdeckPerf ?? null
  );
  console.log(
    `[remount soak] after=${(after! / MB).toFixed(1)} MB growth=${growthMB.toFixed(1)} MB ` +
      `(budget 20 MB) probe.heapUsedMb=${probeCross?.heapUsedMb ?? '-'} ` +
      `drawCalls=${probeCross?.drawCalls ?? '-'}`
  );
  await test.info().attach('remount-soak-heap', {
    body: JSON.stringify(
      {
        cycles: CYCLES,
        baselineMB: baseline! / MB,
        afterMB: after! / MB,
        growthMB,
        budgetMB: HEAP_GROWTH_BUDGET_BYTES / MB,
        snapshots,
        probeHeapUsedMb: probeCross?.heapUsedMb ?? null,
      },
      null,
      2
    ),
    contentType: 'application/json',
  });

  // Structural checks that do not depend on heap sampling: exactly one
  // canvas survives the cycle, and the frame loop is still published after
  // the last remount.
  expect(await page.locator('canvas').count(), 'exactly one canvas after the soak').toBe(1);
  expect(probeCross, 'perf probe must still publish after the last remount').not.toBeNull();

  expect(
    growthBytes,
    `JS heap grew ${growthMB.toFixed(1)} MB across ${CYCLES} remounts (budget 20 MB)`
  ).toBeLessThan(HEAP_GROWTH_BUDGET_BYTES);
});