import { test, expect } from './_fixtures';
import type { FrameBudgetStats } from '../../src/components/3d/frameStatsStore';

type StatsWithQuality = FrameBudgetStats & { quality: { tier: number; label: string; source: string } };

/**
 * ENH-02: 3D frame-budget gate — the objective regression detector the 3D
 * layer never had (the same invisibility that let satellite.glb regress
 * 2.2× unnoticed).
 *
 * What it does: loads the console, lets the 3D twin render for ~8 s, then
 * reads the FrameBudgetProbe's published stats (window.__orbitdeckPerf —
 * see FrameBudgetOverlay.tsx) and asserts:
 *   1. the GPU probe resolved a quality tier (tier wiring intact),
 *   2. the probe is publishing fresh stats (frame loop alive),
 *   3. p95 frame time is under budget.
 *
 * Threshold honesty (from the ENH-02 doc): CI's software GL is ~10x slower
 * than demo hardware. The point of this gate is REGRESSION DETECTION, not
 * absolute fidelity: the budget is calibrated against the software rasteriser
 * so a silent doubling of per-frame cost fails CI, while ordinary runner
 * noise does not. Local runs print the measured numbers to stdout so trends
 * are visible across commits.
 */

// CI software-GL budget. Calibrate after the first few CI runs (see spec
// tail); generous by design — catches 2x regressions, ignores runner noise.
// NOTE (audit 1.4): the 200 ms default is intentional and is NOT loosened.
const P95_BUDGET_MS = Number(process.env.PERF_P95_BUDGET_MS ?? 200);

// Absolute ceiling (audit 1.4b): when a degraded software-GL runner is
// honestly allowed to skip the strict p95 budget, the gate must degrade to a
// hard ceiling instead of vanishing — the skip branch still asserts
// `p95 < P95_ABS_CEILING_MS` so a catastrophic regression cannot ride through
// a skip. Default 1000 ms; overridable like the main budget.
const P95_ABS_CEILING_MS = Number(process.env.PERF_ABS_CEILING_MS ?? 1000);

// Audit 1.4a: pinning the budget explicitly is an operator instruction that
// the gate MUST run — a pinned-budget environment may never skip.
const P95_BUDGET_EXPLICITLY_SET = process.env.PERF_P95_BUDGET_MS !== undefined;

// K5-02: a degraded runner must ACKNOWLEDGE that the strict budget was not
// evaluated. Degrading to the hard ceiling keeps a catastrophic regression out
// (a 20x regression to ~950 ms p95 is still caught), but it is 5x looser than
// the 200 ms budget, so an unreported skip is a silent hole in the gate. The
// acknowledgement is an operator decision: set PERF_ALLOW_DEGRADED_SKIP=1
// LOCALLY to let this suite pass on a runner that cannot hold the strict
// budget. Unset (the default), a degraded run fails loudly with the measured
// numbers and the machine-readable status line attached to the test result.
//
// CI tightening: the waiver is NEVER effective when CI is set (GitHub Actions
// sets CI=true). A workflow env that sets PERF_ALLOW_DEGRADED_SKIP=1 in CI
// used to degrade the gate to the 1000 ms ceiling with no signal stronger
// than a JSON attachment. Now a CI waiver request is refused loudly: the
// spec logs ORBITDECK_PERF_WAIVER_REFUSED_IN_CI at collection time and the
// degraded branch fails (failUnevaluatedBudget) unless the waiver is
// effective — which in CI it never is. CI therefore either evaluates the
// strict budget or goes red; it can no longer pass on the ceiling alone.
// Local runs (CI unset) keep the PERF_ALLOW_DEGRADED_SKIP=1 escape hatch.
const IN_CI = !!process.env.CI;
const PERF_ALLOW_DEGRADED_SKIP_REQUESTED = process.env.PERF_ALLOW_DEGRADED_SKIP === '1';
const PERF_ALLOW_DEGRADED_SKIP = PERF_ALLOW_DEGRADED_SKIP_REQUESTED && !IN_CI;
if (PERF_ALLOW_DEGRADED_SKIP_REQUESTED && IN_CI) {
  console.log(
    'ORBITDECK_PERF_WAIVER_REFUSED_IN_CI PERF_ALLOW_DEGRADED_SKIP=1 is not effective ' +
      'when CI is set: the strict p95 budget must be evaluated (or this run must fail).'
  );
}

// K5-02: one stable-prefix line so a CI job can parse the outcome instead of
// scraping prose. `budgetEvaluated: false` means the strict p95 budget was
// NOT evaluated on this run.
const GATE_STATUS_PREFIX = 'ORBITDECK_PERF_GATE_STATUS';

type GateStatus = {
  spec: string;
  test: string;
  budgetEvaluated: boolean;
  skipReason: string;
  budgetMs: number;
  assertedCeilingMs: number;
  acknowledged: boolean;
  p50Ms: number | null;
  p95Ms: number | null;
  fps: number | null;
};

async function emitGateStatus(
  status: Omit<GateStatus, 'spec' | 'test'>,
  testName: string
): Promise<void> {
  const full: GateStatus = { spec: 'tests/e2e/perf.spec.ts', test: testName, ...status };
  const line = `${GATE_STATUS_PREFIX} ${JSON.stringify(full)}`;
  console.log(line);
  await test.info().attach('frame-budget-gate-status', {
    body: JSON.stringify(full, null, 2),
    contentType: 'application/json',
  });
}

function failUnevaluatedBudget(msg: string): never {
  throw new Error(
    msg +
    '\n' +
    `The strict p95 budget of ${P95_BUDGET_MS} ms was NOT evaluated on this run. ` +
    `Either fix the runner, or set PERF_ALLOW_DEGRADED_SKIP=1 to acknowledge that this ` +
    `environment is allowed to run without the strict budget (the ${P95_ABS_CEILING_MS} ms ` +
    `hard ceiling was asserted instead). ` +
    (IN_CI
      ? 'ORBITDECK_PERF_WAIVER_REFUSED_IN_CI: PERF_ALLOW_DEGRADED_SKIP has no effect in CI. '
      : '') +
    'See the ' +
    GATE_STATUS_PREFIX +
    ' line above.'
  );
}

// Single source of truth for the machine-readable gate status (K5-02) so the
// emitted test field can never drift from the test name below.
const TEST_NAME = '3D frame budget: probe publishes, tier resolves, p95 under budget';

test('3D frame budget: probe publishes, tier resolves, p95 under budget', async ({ page }) => {
  test.setTimeout(120_000); // cold start + warmup gate + fresh window on software GL
  await page.goto('/?perf=1');

  // Wait for the app to mount and the 3D canvas to come up.
  await expect(page.getByText('BUS INTEGRITY:')).toBeVisible({ timeout: 20000 });

  // The probe recomputes its 300-frame window every 500 ms; poll until we
  // have at least two windows of samples (implies sustained rendering).
  // NOTE: expect.poll is a VOID assertion — it never returns the polled
  // value. Capture the last polled value via the closure so the assertions
  // below can actually read it (the old `.not.toBeNull()` assignment pattern
  // always produced `undefined` and crashed on the first property access).
  let stats: StatsWithQuality | null = null;
  async function readStats(): Promise<StatsWithQuality | null> {
    const v = await page.evaluate(() => {
      const s = window.__orbitdeckPerf;
      const q = window.__orbitdeckPerfQuality;
      return s && q ? { ...s, quality: q } : null;
    });
    stats = v ?? null; // normalize undefined (context teardown) to null
    return stats;
  }
  await expect
    .poll(readStats, { timeout: 30000, intervals: [1000] })
    .not.toBeNull();

  // 1. Tier wiring: the GPU probe resolved and published a quality tier.
  expect(stats!.quality.tier).toBeGreaterThanOrEqual(0);
  expect(['safe', 'reduced', 'full']).toContain(stats!.quality.label);
  // CI runs on SwiftShader → tier 0 ("safe"). Local hardware → tier 2.
  // CI runs on SwiftShader -> tier 0 ("safe"). Local hardware -> tier 2.
  // Only probe-sourced tiers could assert the strict mapping; overrides
  // (?quality=) may legitimately differ, and the renderer string is
  // environment-dependent. The mapping itself is unit-tested in
  // qualityTiers.test.ts.

  // Audit 1.4: make the skip decision itself auditable. The warmup skip
  // below and the degraded-regime skip further down are ONLY legal when BOTH
  // hold:
  //   - PERF_P95_BUDGET_MS was NOT explicitly pinned (an operator who pins
  //     the budget is asking for the gate, not for a skip), and
  //   - the GPU probe ITSELF proved software GL: source === 'probe' and
  //     label === 'safe' (a query-param/localStorage override or any
  //     'reduced'/'full' tier is NOT proof and can never hide behind a skip —
  //     a previously-asserting environment may not start skipping).
  // Any other environment that degrades now falls through to the strict p95
  // assertion below (i.e. FAILS) instead of silently converting a fail into
  // a skip. And even the honest skip still asserts the hard ceiling
  // (P95_ABS_CEILING_MS), so the gate degrades instead of vanishing.
  const skipPermitted =
    stats!.quality.source === 'probe' &&
    stats!.quality.label === 'safe' &&
    !P95_BUDGET_EXPLICITLY_SET;

  // 2. The frame loop is alive and publishing (stats updated within 5 s).
  const first = stats!.updatedAt;
  await page.waitForTimeout(2500);
  const stats2 = await page.evaluate(() => window.__orbitdeckPerf);
  expect(stats2).not.toBeNull();
  expect(stats2!.updatedAt).toBeGreaterThan(first);

  // 2b. Warm-up wait (best effort, bounded): give the renderer up to 45 s to
  // reach steady state (> 5 fps). On a runner that settles into the degraded
  // regime this simply times out and the regime gate below makes the honest
  // skip-vs-assert decision — the wait never hard-fails the test.
  const warmupDeadline = Date.now() + 45_000;
  let warmedUp = false;
  while (Date.now() < warmupDeadline) {
    await page.waitForTimeout(2000);
    const fps = await page.evaluate(() => window.__orbitdeckPerf?.fps ?? 0).catch(() => 0);
    if (fps > 5) {
      warmedUp = true;
      break;
    }
  }

  // D-55 perf half (Wave 46): the degraded-regime skip used to run only AFTER
  // the perf-reset dispatch, but on a degraded runner the dispatch itself
  // starves — the test timed out at 120 s with the skip decision never
  // reached. When the renderer cannot hold even 5 fps across the whole warmup
  // window, that IS the degraded regime: skip here, before the dispatch, with
  // the numbers attached for trend tracking.
  if (!warmedUp) {
    const snap = await page.evaluate(() => window.__orbitdeckPerf).catch(() => null);
    if (!skipPermitted) {
      // Audit 1.4a: an environment that previously asserted the budget may
      // not start skipping. A renderer that cannot hold >5 fps on a
      // hardware tier (or under an explicitly pinned budget) is a REAL
      // regression — fail with the evidence attached.
      const msg =
        `[frame budget] FAILED: renderer never held >5 fps within the warmup window ` +
        `(fps=${snap?.fps?.toFixed(1) ?? 'unpublished'} tier=${stats!.quality.label}(${stats!.quality.source}) ` +
        `budget-pinned=${P95_BUDGET_EXPLICITLY_SET}) — the skip is not permitted here, so the ` +
        `warmup starvation is a hard failure, not a skip`;
      console.log(msg);
      await test.info().attach('frame-budget-skip-rejected', {
        body: msg + '\n' + JSON.stringify(snap ?? {}, null, 2),
        contentType: 'text/plain',
      });
      throw new Error(msg);
    }
    const msg =
      `[frame budget] SKIPPED: renderer never held >5 fps within the warmup window ` +
      `(fps=${snap?.fps?.toFixed(1) ?? 'unpublished'} p50=${snap?.p50Ms?.toFixed(1) ?? '-'}ms) — ` +
      `in this regime a p95 read measures the environment, not the app. ` +
      `Skip is honest here (probe proved software GL, no pinned budget); the hard ceiling ` +
      `${P95_ABS_CEILING_MS} ms is still asserted below`;
    console.log(msg);
    await test.info().attach('frame-budget-skipped', {
      body: msg + '\n' + JSON.stringify(snap ?? {}, null, 2),
      contentType: 'text/plain',
    });
    // Audit 1.4b: the honest degraded-runner skip still asserts the absolute
    // ceiling, so the gate degrades to a coarse tripwire instead of
    // vanishing. Stats were published moments ago (the liveness check above),
    // so a null snapshot here is a page crash, not a warmup regime: fail.
    expect(snap).not.toBeNull();
    expect(snap!.p95Ms).toBeLessThan(P95_ABS_CEILING_MS);
    // K5-02: the ceiling held, but the strict budget was never evaluated. Emit
    // the machine-readable status, then fail unless this run acknowledged up
    // front that a degraded runner is acceptable (PERF_ALLOW_DEGRADED_SKIP=1).
    await emitGateStatus(
      {
        budgetEvaluated: false,
        skipReason: 'warmup starvation: renderer never held >5 fps',
        budgetMs: P95_BUDGET_MS,
        assertedCeilingMs: P95_ABS_CEILING_MS,
        acknowledged: PERF_ALLOW_DEGRADED_SKIP,
        p50Ms: snap!.p50Ms,
        p95Ms: snap!.p95Ms,
        fps: snap!.fps,
      },
      TEST_NAME
    );
    if (!PERF_ALLOW_DEGRADED_SKIP) failUnevaluatedBudget(msg);
    return;
  }

  // 2c. Drop the cold-start frames from the window entirely, then let one
  // fresh warm window accumulate before reading the budget.
  await page.evaluate(() => window.dispatchEvent(new Event('orbitdeck:perf-reset')));
  await page.waitForTimeout(6000);

  // 3. The budget itself — read the FRESH post-warmup window.
  const warm = await page.evaluate(() => window.__orbitdeckPerf);
  expect(warm).not.toBeNull();
  console.log(
    `[frame budget] fps=${warm!.fps.toFixed(1)} p50=${warm!.p50Ms.toFixed(1)}ms p95=${warm!.p95Ms.toFixed(1)}ms max=${warm!.maxMs.toFixed(0)}ms calls=${warm!.drawCalls} tris=${warm!.triangles} tier=${stats!.quality.label}(${stats!.quality.source})`
  );
  await test.info().attach('frame-budget', {
    body: JSON.stringify(warm, null, 2),
    contentType: 'application/json',
  });

  // Budget assertion, environment-gated (audit 1.4 — the skip itself is now
  // auditable). The skip branch is only reachable when the skip is honest:
  // p50 > 150 ms AND the GPU probe proved software GL AND no explicit budget
  // was pinned. Every other environment — hardware tier ('reduced'/'full'),
  // override-sourced tier, or a pinned PERF_P95_BUDGET_MS — falls through to
  // the strict p95 assertion below, so a previously-asserting environment can
  // never convert a fail into a skip. The honest skip still asserts the hard
  // ceiling (P95_ABS_CEILING_MS): the gate degrades, it never vanishes.
  if ((warm!.p50Ms ?? 0) > 150 && skipPermitted) {
    const msg =
      `[frame budget] SKIPPED: software-GL runner degraded (p50=${warm!.p50Ms.toFixed(1)}ms fps=${warm!.fps.toFixed(1)}) — ` +
      `numbers attached for trend tracking; strict p95 budget not asserted, hard ceiling of ` +
      `${P95_ABS_CEILING_MS} ms asserted instead`;
    console.log(msg);
    await test.info().attach('frame-budget-skipped', { body: msg, contentType: 'text/plain' });
    // Audit 1.4b: the degraded-regime skip degrades to a hard ceiling.
    expect(warm!.p95Ms).toBeLessThan(P95_ABS_CEILING_MS);
    // K5-02: the ceiling held but the strict budget was NOT evaluated. Emit the
    // machine-readable status, then fail unless this run acknowledged up front
    // that a degraded runner is acceptable (PERF_ALLOW_DEGRADED_SKIP=1).
    await emitGateStatus(
      {
        budgetEvaluated: false,
        skipReason: `degraded software-GL runner (p50=${warm!.p50Ms.toFixed(1)}ms)`,
        budgetMs: P95_BUDGET_MS,
        assertedCeilingMs: P95_ABS_CEILING_MS,
        acknowledged: PERF_ALLOW_DEGRADED_SKIP,
        p50Ms: warm!.p50Ms,
        p95Ms: warm!.p95Ms,
        fps: warm!.fps,
      },
      TEST_NAME
    );
    if (!PERF_ALLOW_DEGRADED_SKIP) failUnevaluatedBudget(msg);
  } else {
    if ((warm!.p50Ms ?? 0) > 150) {
      // Degraded, but the skip is NOT legal here — the gate asserts strictly,
      // exactly as it would have before this environment ever degraded.
      const msg =
        `[frame budget] skip rejected: p50=${warm!.p50Ms.toFixed(1)}ms is degraded but the skip is not ` +
        `permitted (tier=${stats!.quality.label}/${stats!.quality.source}, budget-pinned=${P95_BUDGET_EXPLICITLY_SET}) — ` +
        `asserting the strict p95 budget as before`;
      console.log(msg);
      await test.info().attach('frame-budget-skip-rejected', { body: msg, contentType: 'text/plain' });
    }
    expect(warm!.p95Ms).toBeLessThan(P95_BUDGET_MS);
    // K5-02: record that the strict budget WAS evaluated, so a CI job can tell
    // a real green run from a degraded one without scraping the log.
    await emitGateStatus(
      {
        budgetEvaluated: true,
        skipReason: 'none: strict p95 budget asserted',
        budgetMs: P95_BUDGET_MS,
        assertedCeilingMs: P95_BUDGET_MS,
        acknowledged: PERF_ALLOW_DEGRADED_SKIP,
        p50Ms: warm!.p50Ms,
        p95Ms: warm!.p95Ms,
        fps: warm!.fps,
      },
      TEST_NAME
    );
  }
});

test('quality override: ?quality=safe forces tier 0 regardless of hardware', async ({ page }) => {
  // Canvas-free (ENH-02 robustness): on software-GL runners the WebGL canvas
  // can stall the shared main thread for seconds at a time, so this override
  // assertion runs on the ground-track view. App publishes override-sourced
  // quality for the perf gate; the viewer publishes probe-sourced quality.
  await page.goto('/?perf=1&quality=safe&view=groundtrack');
  // Canvas-free app-mounted marker (the dashboard command terminal).
  await expect(page.getByText('COMMAND UPLINK TERMINAL')).toBeVisible({ timeout: 20000 });

  let q: { tier: number; label: string; source: string } | null = null;
  await expect
    .poll(
      async () => {
        const v = await page.evaluate(() => window.__orbitdeckPerfQuality ?? null);
        q = v ?? null; // normalize undefined (context teardown) to null
        return q;
      },
      { timeout: 15000, intervals: [500] }
    )
    .not.toBeNull();

  expect(q!.tier).toBe(0);
  expect(q!.label).toBe('safe');
  expect(q!.source).toBe('query-param');
});
