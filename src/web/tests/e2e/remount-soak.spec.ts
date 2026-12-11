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
 * 2. Heap measurement: CDP `Runtime.getHeapUsage` usedSize, with a forced
 *    `HeapProfiler.collectGarbage` before every read. AUDIT (K5-10, 2026-10-05):
 *    this was `performance.memory.usedJSHeapSize`, which is FROZEN in Playwright's
 *    Chromium (no `--enable-precise-memory-info`), so the soak measured a constant
 *    minus itself. Baseline log evidence: 87.5 MB at cycles 4, 8, 12, 16 and 20 —
 *    byte-identical across 20 mount/unmount cycles, growth always exactly 0.0 MB.
 *    See `sampleHeap` for the full probe transcript and the live CDP replacement.
 *    `window.__orbitdeckPerf.heapUsedMb` (FrameBudgetOverlay, ?perf=1) is attached
 *    as a cross-check channel only; it reads the same dead legacy API.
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
import { test, expect } from './_fixtures';
import type { CDPSession, Page } from '@playwright/test';
import type { FrameBudgetStats } from '../../src/components/3d/frameStatsStore';

const CYCLES = 20;
const HEAP_GROWTH_BUDGET_BYTES = 20 * 1024 * 1024;
const SAMPLE_INTERVAL_MS = 700;
/** Samples per median read. AUDIT (K5-10): raised 3 → 5. With the metric now
 *  live (CDP getHeapUsage) the run-to-run spread on this runner measured
 *  14.2 / 14.8 / 17.4 / 18.1 MB across four identical runs, so the 20 MB budget
 *  sits at ~80 % utilization and a 3-sample median was itself a flake source.
 *  Five spaced post-GC samples cut the estimator variance without moving the
 *  budget — the budget stays exactly what the audit specified. */
const MEDIAN_SAMPLES = 5;

interface HeapSample {
  /** CDP Runtime.getHeapUsage usedSize (bytes) after a forced GC. See sampleHeap. */
  usedJSHeapSize: number | null;
  /** performance.memory.usedJSHeapSize (Chromium-only), for cross-check only. */
  legacyUsedJSHeapSize: number | null;
  /** FrameBudgetOverlay-published heap (same legacy API, rounded). */
  heapUsedMb: number | null;
}

/**
 * AUDIT (K5-10): `performance.memory.usedJSHeapSize` is DEAD in Playwright's
 * Chromium — it returns a single frozen value because the browser is launched
 * without `--enable-precise-memory-info`, and nothing the test does can move it.
 * MEASURED on this runner (audit probe, 2026-10-05):
 *   performance.memory       73.05 MB → 73.05 MB  (growth 0.0 MB)
 *   + forced 200 MB live allocation on window, 4 s settle  → STILL 0.0 MB
 *   + CDP HeapProfiler.collectGarbage before each read      → STILL 0.0 MB (45.20 → 45.20)
 *   CDP Runtime.getHeapUsage  27.76 MB → 793.32 MB         (growth 765.6 MB)
 *   after releasing the allocation                         → 26.95 MB (recovery 766.4 MB)
 * So the previous `after - baseline < 20 MB` assertion compared two identical
 * constants and could never fail: every run measured growth = 0.0 MB, which is why
 * the baseline log shows 87.5 MB at cycle 4, 8, 12, 16 AND 20 — byte-identical
 * across 20 mount/unmount cycles. The soak was decorative.
 *
 * The heap channel is now CDP `Runtime.getHeapUsage`, which is live in the same
 * browser and needs no launch-flag change (out of scope: playwright.config.ts).
 * A forced GC precedes every read so the number is post-collection used heap, not
 * garbage that merely has not been swept yet.
 */
async function sampleHeap(page: Page, cdp: CDPSession): Promise<HeapSample> {
  const legacy = await page.evaluate(() => {
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return {
      usedJSHeapSize: typeof mem?.usedJSHeapSize === 'number' ? mem.usedJSHeapSize : null,
      heapUsedMb: window.__orbitdeckPerf?.heapUsedMb ?? null,
    };
  });
  // Force collection BEFORE the read: an unwindowed used-size reading mixes real
  // growth with uncollected garbage, which is noise this soak must not measure.
  await cdp.send('HeapProfiler.collectGarbage');
  const usage = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number; totalSize: number };
  return { usedJSHeapSize: usage.usedSize, legacyUsedJSHeapSize: legacy.usedJSHeapSize, heapUsedMb: legacy.heapUsedMb };
}

/** Median of the used-heap readings across `n` spaced samples. */
async function medianHeap(page: Page, cdp: CDPSession, n: number): Promise<number | null> {
  const vals: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = await sampleHeap(page, cdp);
    if (s.usedJSHeapSize !== null) vals.push(s.usedJSHeapSize);
    if (i < n - 1) await page.waitForTimeout(SAMPLE_INTERVAL_MS);
  }
  if (vals.length === 0) return null;
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)];
}

const MB = 1024 * 1024;

test('remount soak: 20 mount/unmount cycles keep JS heap growth under 20 MB', async ({ page, browserName }) => {
  // CDP (newCDPSession) is Chromium-only — skip here BEFORE any CDP call
  // (the newCDPSession call below is outside its try/catch and throws on
  // Firefox/WebKit), rather than falling through to the 'none' channel path.
  test.skip(browserName !== 'chromium', 'CDP Runtime.getHeapUsage is Chromium-only (newCDPSession unsupported off-Chromium)');
  // Safety timeout absorbs cold starts; the NOMINAL path is ~95 s (measured
  // cycle ≈ 2.7 s → ~60 s loop + ~15 s load/settle + two 5-sample post-GC
  // median reads). AUDIT raised it from 150 s because the live CDP metric adds
  // a forced GC plus a 700 ms settle per sample; on a loaded machine the
  // 150 s cap expired mid-loop and timed out instead of reaching the assertion.
  test.setTimeout(240_000);

  await page.goto('/?perf=1');

  // App-mounted marker on the default 3D view (same as perf.spec.ts).
  await expect(page.getByText('BUS INTEGRITY:')).toBeVisible({ timeout: 20000 });
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible({ timeout: 30000 });

  // Heap source availability gate — skip honestly if the runner lacks it.
  // AUDIT (K5-10): this gate used to read performance.memory, which is frozen
  // in Playwright's Chromium, so it always reported "available" and never
  // skipped; the soak then compared two identical constants. The channel is now
  // CDP Runtime.getHeapUsage, so this gate is a real capability check.
  const cdp: CDPSession = await page.context().newCDPSession(page);
  let heapChannel: 'cdp' | 'none' = 'none';
  try {
    await cdp.send('HeapProfiler.enable');
    const probe = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
    heapChannel = typeof probe.usedSize === 'number' && probe.usedSize > 0 ? 'cdp' : 'none';
  } catch {
    heapChannel = 'none';
  }
  if (heapChannel === 'none') {
    test.skip(
      true,
      'CDP Runtime.getHeapUsage unavailable in this runner — and the app exposes no ' +
        'renderer debug handle for renderer.info geometry/texture counts, so the ' +
        'heap-gated soak cannot run here. See spec header (limitation documented).'
    );
    return;
  }

  // Warmup: let the lazy three-vendor chunk, textures and PMREM settle so
  // the baseline does not include first-paint allocations.
  await page.waitForTimeout(4000);

  const baseline = await medianHeap(page, cdp, MEDIAN_SAMPLES);
  expect(baseline).not.toBeNull();
  console.log(`[remount soak] baseline usedHeap=${(baseline! / MB).toFixed(1)} MB`);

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
      const s = await sampleHeap(page, cdp);
      snapshots.push({ cycle, usedMB: (s.usedJSHeapSize as number) / MB });
      console.log(
        `[remount soak] cycle ${cycle}: usedHeap=${snapshots[snapshots.length - 1].usedMB.toFixed(1)} MB`
      );
    }
  }

  // Settle, then the post-cycle read.
  await page.waitForTimeout(2000);
  const after = await medianHeap(page, cdp, MEDIAN_SAMPLES);
  expect(after).not.toBeNull();
  const growthBytes = after! - baseline!;
  const growthMB = growthBytes / MB;

  // AUDIT (K5-11): the endpoint delta alone conflates two different things — a
  // REAL per-cycle leak and the one-off lazy-chunk/module warmup that lands in
  // the first few cycles regardless of whether anything leaks. Measured shape on
  // this runner across five runs (post-GC MB by cycle):
  //   baseline ~53-57 → cycle 4 ~62-70 (the step) → cycles 8-20 oscillating ~60-71
  // The step is ~9-13 MB of the total; the remaining oscillation is ±4 MB of
  // GC timing noise. A per-cycle leak is LINEAR, so it is measured as a slope
  // over the tail (cycle 4 → cycle 20), where the warmup step has already
  // happened and only the steady-state trend remains. Both numbers are asserted
  // below: the endpoint budget still holds the audit's stated 20 MB ceiling, and
  // the slope budget catches a per-cycle leak that the endpoint could mask.
  const tail = snapshots.filter((sn) => sn.cycle >= 4);
  const first = tail[0];
  const last = tail[tail.length - 1];
  const tailSpan = last.cycle - first.cycle;
  const perCycleMB = tailSpan > 0 ? (last.usedMB - first.usedMB) / tailSpan : 0;
  // A leak of even one 1 MB texture per cycle would clear this easily; the
  // budget is calibrated from the measured healthy slope (negative in 4 of 5
  // runs — the tail oscillates rather than climbs).
  const PER_CYCLE_BUDGET_MB = 1.0;

  const probeCross: FrameBudgetStats | null = await page.evaluate(
    () => window.__orbitdeckPerf ?? null
  );
  console.log(
    `[remount soak] after=${(after! / MB).toFixed(1)} MB growth=${growthMB.toFixed(1)} MB ` +
      `(budget 20 MB) tailSlope=${perCycleMB.toFixed(3)} MB/cycle ` +
      `(budget ${PER_CYCLE_BUDGET_MB}) probe.heapUsedMb=${probeCross?.heapUsedMb ?? '-'} ` +
      `drawCalls=${probeCross?.drawCalls ?? '-'}`
  );
  await test.info().attach('remount-soak-heap', {
    body: JSON.stringify(
      {
        cycles: CYCLES,
        heapChannel,
        baselineMB: baseline! / MB,
        afterMB: after! / MB,
        growthMB,
        budgetMB: HEAP_GROWTH_BUDGET_BYTES / MB,
        tailSlopeMBPerCycle: perCycleMB,
        perCycleBudgetMB: PER_CYCLE_BUDGET_MB,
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

  // 1. The audit's stated ceiling: total growth across all 20 remounts.
  expect(
    growthBytes,
    `JS heap grew ${growthMB.toFixed(1)} MB across ${CYCLES} remounts (budget 20 MB)`
  ).toBeLessThan(HEAP_GROWTH_BUDGET_BYTES);
  // 2. The leak signal proper: no linear per-cycle growth once warmup has passed.
  expect(
    perCycleMB,
    `JS heap climbed ${perCycleMB.toFixed(3)} MB per remount across cycles ` +
      `${first.cycle}-${last.cycle} (budget ${PER_CYCLE_BUDGET_MB} MB/cycle) — a ` +
      `per-cycle leak. Endpoint growth was ${growthMB.toFixed(1)} MB; snapshots ` +
      `${JSON.stringify(snapshots.map((s) => `${s.cycle}:${s.usedMB.toFixed(1)}`))}`,
  ).toBeLessThan(PER_CYCLE_BUDGET_MB);
});