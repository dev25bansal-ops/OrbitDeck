/**
 * §5.1 — 3D VIEW RENDER-LIVENESS SPEC (NOT a golden / pixel-diff regression).
 *
 * K5-07: this file used to be headed "visual regression" and its header
 * promised "diffs it against a golden with a DELIBERATELY LOOSE perceptual
 * envelope — see the options on `toHaveScreenshot` below" and "the envelope
 * below tolerates that (25 % ratio, 100k pixels)". NONE of that was true.
 * There is no golden file, `toHaveScreenshot` appears nowhere in the repo
 * (its only two occurrences in this file were inside comments), and there is no
 * snapshot directory. A golden was tried and removed: `toHaveScreenshot` runs a
 * two-pass stability capture, which can never settle on a 10 Hz animated WebGL
 * canvas — it retried until its 5 s timeout and produced a clean-run failure
 * (the reason `toHaveScreenshot` was deleted in Wave 52).
 *
 * What this spec ACTUALLY asserts, and what it cannot assert:
 *   CAN    — the view renders something (non-blank), the Earth limb is present
 *            (blue-class pixel fraction), and the frame carries real
 *            luminance spread rather than a flat wash. These catch the bug
 *            class the audit targets: silently-black / degraded / flat-fill
 *            shader and texture regressions.
 *   CANNOT — hue or contrast drift that keeps all three statistics in range.
 *            Retinting the Earth from blue to teal keeps `pctBlue` (the
 *            classifier is `b > 60 && b > r*1.3 && b >= g*0.9`, which teal
 *            still satisfies) and keeps the spread, so this spec stays green.
 *            Catching that needs a committed golden, and the animated-canvas
 *            problem above is why no golden exists. Treat this as a LIVENESS
 *            gate, not as pixel-diff coverage — the K5-07 option of renaming
 *            the spec to blankCanvas.spec.ts was rejected because this file
 *            also asserts the Earth limb and the frame's luminance spread,
 *            which is not a blank-canvas check.
 *
 * Tier forcing: goto('/?perf=1&quality=full'). The quality override
 * (qualityTiers.ts readOverride) forces tier 2 "full" — clouds, night
 * lights, IBL, dpr [1,2] — on ANY runner, including CI's SwiftShader.
 * The spec polls `window.__orbitdeckPerfQuality` and asserts tier 2
 * BEFORE capturing, so the capture is provably a tier-2 render.
 *
 * Capture path: locator screenshot of the canvas element (NOT
 * page.screenshot — telemetry panels/DOM text would dominate). The compositor
 * capture carries real WebGL content (99.9 % non-black on SwiftShader) even
 * though `preserveDrawingBuffer` is false — in-page buffer reads
 * (canvas.toDataURL) return black, so the analysis runs on the PNG the runner
 * actually saves.
 */
import { test, expect } from './_fixtures';
import type { FrameBudgetStats } from '../../src/components/3d/frameStatsStore';

export type QualityPublished = { tier: number; label: string; source: string };

/** % of captured pixels whose luminance exceeds `lumFloor` (0..255). */
const LUM_FLOOR = 8;
/** A healthy SwiftShader capture measured ~99.9 % non-black (probe); a
 *  blank/black canvas is ~0 %. 5 % leaves huge headroom either side. */
const NON_BLACK_FLOOR_PCT = 5;
/** Earth blue-class floor: a render missing the Earth limb (dropped photo layer,
 *  shader failure) measures ≤ a few %. AUDIT (K5-12): the "~43 % healthy probe"
 *  this comment used to claim does not reproduce on this runner — seven captures
 *  of this very spec measured 11.1, 11.4, 11.6, 11.6, 12.1, 16.2 and 5.1 %. The
 *  5.1 % sample is BELOW this 10 % floor and failed the assertion, which is how
 *  the near-zero margin was found. 10 % still sits under the whole measured
 *  healthy band (11.1–16.2 %) and still fails an Earth-less render. */
const BLUE_FLOOR_PCT = 10;
/** Luminance standard deviation floor. A real 3D frame (Earth limb, terminator
 *  gradient, satellite, starfield) spreads widely; a flat fill — dead material,
 *  a failed shader, a single-colour wash — collapses toward 0. Floor 12 is the
 *  value this file's own comment claimed before K5-07 while the computed
 *  `lumSpread` was returned and then never asserted. It is now live: this is
 *  the assertion that makes the spec more than a blank-canvas check. */
const SPREAD_FLOOR = 12;

interface PixelStats {
  width: number;
  height: number;
  pctNonBlack: number;
  pctBlue: number;
  lumSpread: number;
}

/**
 * Measure the same per-pixel statistics the assertions below check, from a
 * captured PNG. Lives here (not inline in the test body) because the settle
 * loop now REPEATS the measurement: the old fixed 5 s sleep raced the Earth
 * texture load, which is why this spec flaked.
 */
async function statsForCanvasPng(
  page: import('@playwright/test').Page,
  b64: string,
  lumFloor: number
): Promise<PixelStats> {
  return page.evaluate(
    async ({ b64, lumFloor }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const t = document.createElement('canvas');
      t.width = img.width;
      t.height = img.height;
      const ctx = t.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, t.width, t.height).data;
      let nonBlack = 0;
      let blue = 0;
      let sum = 0;
      const lums: number[] = [];
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        const v = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sum += v;
        if (v > lumFloor) nonBlack++;
        // Earth ocean/atmosphere class: strong blue dominance over red.
        if (b > 60 && b > r * 1.3 && b >= g * 0.9) blue++;
        lums.push(v);
      }
      const total = d.length / 4;
      const mean = sum / total;
      let varAcc = 0;
      for (const v of lums) varAcc += (v - mean) * (v - mean);
      return {
        width: t.width,
        height: t.height,
        pctNonBlack: (100 * nonBlack) / total,
        pctBlue: (100 * blue) / total,
        lumSpread: Math.sqrt(varAcc / lums.length),
      };
    },
    { b64, lumFloor }
  );
}

test('tier-2 3D render liveness: Earth limb present + frame carries luminance spread (pixel-class envelope, NO golden diff)', async ({ page }) => {
  test.setTimeout(180_000); // cold start + tier-2 texture warmup + settle loop on software GL

  // Tier-2 forced by ?quality=full — same override the perf gate uses.
  await page.goto('/?perf=1&quality=full');

  // App-mounted marker on the default 3D view (same as perf.spec.ts).
  await expect(page.getByText('BUS INTEGRITY:')).toBeVisible({ timeout: 20000 });

  // Tier wiring first: the published quality must be tier 2 ("full"),
  // source 'query-param' — proof the capture below is a tier-2 render.
  // (expect.poll is a VOID assertion — capture via closure, like perf.spec.)
  let q: QualityPublished | null = null;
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
  expect(q!.tier).toBe(2);
  expect(q!.label).toBe('full');
  expect(q!.source).toBe('query-param');

  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible({ timeout: 30000 });

  // AUDIT (K5-12) — settle on the CONDITION, not on a fixed sleep.
  //
  // This spec used to `waitForTimeout(5000)` and capture once. Tier 2 is the
  // slowest path (clouds, night lights, IBL, photo-Earth fetch, PMREM), so 5 s
  // is a GUESS at when the Earth texture lands — and on a loaded runner it is a
  // guess that loses. Measured on this machine across 7 captures of the SAME
  // spec: pctBlue 12.07, 11.42, 11.59, 11.14, 11.56, 16.22 — and 5.10, which
  // failed the BLUE_FLOOR_PCT=10 assertion. That is a 1.0x margin at best, so
  // the spec was a coin flip on a busy machine, and `retries: 1` in CI would
  // have hidden it (the file's own note about a "~43 % healthy probe" also never
  // matched anything actually measured here).
  //
  // The fix polls the real condition — capture, measure, accept only once the
  // Earth is actually present — and keeps the SAME 10 % floor. Nothing is
  // relaxed: the floor still fails an Earth-less render; the capture just no
  // longer fires before the pixels exist. The final numbers are still asserted
  // below on the accepted capture.
  const SETTLE_TIMEOUT_MS = 60_000;
  const settleDeadline = Date.now() + SETTLE_TIMEOUT_MS;
  let pixelStats: PixelStats | null = null;
  const attempts: Array<{ atMs: number; pctBlue: number; pctNonBlack: number }> = [];
  for (;;) {
    const shot = await canvas.screenshot();
    const stats = await statsForCanvasPng(page, shot.toString('base64'), LUM_FLOOR);
    attempts.push({
      atMs: Date.now() - (settleDeadline - SETTLE_TIMEOUT_MS),
      pctBlue: Number(stats.pctBlue.toFixed(2)),
      pctNonBlack: Number(stats.pctNonBlack.toFixed(2)),
    });
    if (stats.pctBlue >= BLUE_FLOOR_PCT && stats.pctNonBlack >= NON_BLACK_FLOOR_PCT) {
      pixelStats = stats;
      break;
    }
    if (Date.now() > settleDeadline) {
      pixelStats = stats; // fall through so the assertions below report WHY
      break;
    }
    await page.waitForTimeout(1000);
  }
  console.log(
    `[render settle] accepted after ${attempts.length} capture(s): ` +
      JSON.stringify(attempts),
  );

  // Pixel-stat assertions INSTEAD of a golden diff (Wave 52 closeout, restated
  // honestly by K5-07): toHaveScreenshot's two-pass stability capture can never
  // settle on a 10 Hz animated WebGL canvas — it retries until the 5 s timeout
  // (the clean-run failure this replaced). The in-page statistics below are
  // deterministic, immune to animation, and catch the bug class the audit
  // actually targets (silently black / degraded / flat-fill renders):
  //   1. nonBlack  ≥ 5 %   — a blank canvas fails here immediately;
  //   2. pctBlue   ≥ 10 %  — the Earth limb must be present (measured healthy
  //                          band on this runner: 11.1–16.2 %);
  //   3. lumSpread ≥ 12    — standard deviation of per-pixel luminance: a real
  //                          scene (terminator, satellite, starfield) spreads
  //                          widely; a flat fill (dead material, shader
  //                          failure, whole-canvas retint to one colour)
  //                          collapses. K5-07: this value was computed and
  //                          then never asserted — see the header for what
  //                          still remains uncovered (hue-only retint).
  await test.info().attach('canvas-pixel-stats', {
    body: JSON.stringify({ ...pixelStats, settleAttempts: attempts }, null, 2),
    contentType: 'application/json',
  });
  expect(
    pixelStats.pctNonBlack,
    `captured canvas is blank/black (${pixelStats.pctNonBlack.toFixed(1)} % non-black) — ` +
      `either the app renders nothing or the runner cannot capture WebGL.`
  ).toBeGreaterThanOrEqual(NON_BLACK_FLOOR_PCT);
  expect(
    pixelStats.pctBlue,
    `Earth limb missing from the render (${pixelStats.pctBlue.toFixed(1)} % blue-class ` +
      `pixels, floor ${BLUE_FLOOR_PCT} %; measured healthy band 11.1–16.2 %) — ` +
      `photo-Earth layer dropped or shader failed. Settle attempts: ${JSON.stringify(attempts)}`
  ).toBeGreaterThanOrEqual(BLUE_FLOOR_PCT);
  // K5-07: `lumSpread` was computed in the page and returned, but NOTHING
  // asserted it — the value went into the JSON attachment and nowhere else, so
  // a whole-canvas flat wash (dead material, failed shader, uniform retint)
  // passed. This is the assertion that makes the spec more than a
  // blank-canvas check, and it is the one the file's own comment already
  // promised at floor 12 before the comment drifted.
  expect(
    pixelStats.lumSpread,
    `captured canvas luminance spread ${pixelStats.lumSpread.toFixed(1)} below floor ` +
      `${SPREAD_FLOOR} — a flat single-colour wash (dead material / failed shader / ` +
      `uniform retint); a real frame spreads across the Earth limb, terminator and starfield.`
  ).toBeGreaterThanOrEqual(SPREAD_FLOOR);

  // Cross-check attachment: frame-budget numbers at capture time, so a
  // future threshold-tuning session has the regime context.
  const stats: FrameBudgetStats | null = await page.evaluate(
    () => window.__orbitdeckPerf ?? null
  );
  await test.info().attach('frame-budget-at-capture', {
    body: stats ? JSON.stringify(stats, null, 2) : 'perf stats unpublished',
    contentType: 'application/json',
  });
});