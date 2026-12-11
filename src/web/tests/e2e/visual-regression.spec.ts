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
 *            which is not a blank-canvas check. (2026-12-10 audit: the
 *            filename is retained deliberately — production comments cite
 *            `visual-regression.spec.ts` by name, and renaming would churn
 *            those references without changing a single assertion. The name
 *            is historical shorthand for "pixel-envelope liveness"; do not
 *            read it as golden-file coverage. This spec also asserts the
 *            canvas is laid out inside the viewport — see the boundingBox
 *            block below.)
 *
 * Tier forcing: goto('/?perf=1&quality=full'). The quality override
 * (qualityTiers.ts readOverride) forces tier 2 "full" — clouds, night
 * lights, IBL, dpr [1,2] — on ANY runner, including CI's SwiftShader.
 * The spec polls `window.__orbitdeckPerfQuality` and asserts tier 2
 * BEFORE capturing, so the capture is provably a tier-2 render.
 *
 * Capture path: locator screenshot of the R3F viewport canvas (selected by
 * its aria-label wrapper — see below; at the default 1280x720 the plate
 * collapses to h=0 and captures DOM content, the 2026-12-10 episode).
 * NOT page.screenshot — telemetry panels/DOM text would dominate. The compositor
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
 *  shader failure) measures ≤ a few %. Corrected 2026-12-10 (probe-verified,
 *  chromium run passed at 25.71 % blue / 95.63 % non-black after settle): at
 *  1920×1080 the real canvas measures ~20–26 % blue (the spec pins this
 *  viewport before goto — see the viewport comment below: at 1280×720 the 3D
 *  plate collapses — known product bug, fix incoming under a separate agent:
 *  the `.od-imaging` flex chain lets toolbar+footer shrink the plate to h=0);
 *  at 2560×1440 it measures ~38.9 %. The collapse-era healthy band quoted
 *  here before this correction was stale data (captures of the h=0 plate /
 *  DOM footer), pre-dating the viewport pin. The 10 % floor is UNCHANGED:
 *  corrected healthy band and still fails an Earth-less render. */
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

test('tier-2 3D render liveness: Earth limb present + frame carries luminance spread (pixel-class envelope, NO golden diff)', async ({ page, browserName }) => {
  // Pixel floors (BLUE_FLOOR_PCT / NON_BLACK_FLOOR_PCT / SPREAD_FLOOR) are
  // calibrated to Chromium/SwiftShader capture on this runner — whole spec
  // is chromium-only off-engine captures would need recalibration.
  test.skip(browserName !== 'chromium', 'pixel-envelope floors calibrated to Chromium/SwiftShader capture — chromium-only');
  test.setTimeout(180_000); // cold start + tier-2 texture warmup + settle loop on software GL

  // Viewport size (2026-12-10 probe): at the default 1280x720 project the
  // 3D panel's flex chain collapses the plate to height 0 (toolbar+footer
  // exceed the panel → flex-shrink of the plate; measured plate h=0, canvas
  // attr unset nullxnull at default 300x150 and screenshots capture DOM
  // footer content stacked over the position:absolute canvas). This
  // viewport pin exists BECAUSE of that collapse — known product bug, fix
  // incoming under a separate agent; the culprit flex chain is the
  // `.od-imaging` panel (Satellite3DViewerR3F.tsx). The R3F canvas only gets
  // real pixels when the panel has room — at 1920x1080 the canvas is
  // 606x179 (pctBlue ≈ 20–26 %, probe run 25.71 %, pctNonBlack ≈ 95.6 %,
  // spread ≈ 31.8) and at 2560x1440 it is 819x719 (pctBlue ≈ 38.9 %,
  // spread ≈ 41.4). Resize BEFORE goto so the layout + R3F size
  // measurement happen at this size.
  await page.setViewportSize({ width: 1920, height: 1080 });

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

  // Canvas selection (DO NOT revert to canvas.first()): WorkspaceGrid renders
  // [checklist, telemetry, viewport] when a scenario is active
  // (WorkspaceGrid.tsx:288). NOTE the falsifier's "DOM-first canvas is a
  // telemetry chart" claim was WRONG in detail — enumeration (2026-12-10)
  // shows exactly ONE <canvas> in the DOM and it IS this R3F canvas
  // (bare, no aria-label, attrs nullxnull when collapsed). The real bug was
  // LAYOUT: at 1280x720 the plate collapses to h=0 (see viewport comment
  // above), so locator screenshots captured the DOM footer content stacked
  // over the zero-height canvas — hence the ~6.9 % pctBlue / 100 %
  // pctNonBlack plateau that masqueraded as a lighting regression
  // (restoring light intensities reproduced 6.91 % identically; a space
  // viewport with alpha:false + black clear can never be 100 % non-black).
  // The aria-label selector is still the robust choice: the R3F <Canvas>
  // spreads its role/aria-label onto its WRAPPER div (see CanvasImpl in
  // @react-three/fiber: `props` land on the outer div, the inner <canvas>
  // is bare), so select the labelled wrapper and take the canvas inside
  // it — Satellite3DViewerR3F.tsx:624. It also survives panel reordering.
  const canvas = page
    .locator('[aria-label="3D satellite digital twin viewport"]')
    .locator('canvas');
  await expect(canvas).toBeVisible({ timeout: 30000 });

  // Layout fact (2026-12-10): the 3D canvas must have a real, on-screen
  // extent — a collapsed (0-area) canvas can still be "visible" to
  // Playwright while rasterizing nothing useful. The y=684.5 / h=150 box
  // recorded during the wrong-canvas episode was THIS canvas at its
  // collapsed default size (300x150, attrs unset), not a chart canvas.
  // The endpoint asserted here stays deliberately weak (real extent +
  // intersecting the viewport, NOT full containment inside the window:
  // the page legitimately scrolls, and Playwright scrolls the element
  // into view for locator screenshots). The main viewport's containment
  // is covered by web-redesign.spec.ts (`toBeInViewport` + boundingBox
  // on the instructor panel), not here.
  const canvasBox = await canvas.boundingBox();
  expect(canvasBox, '3D canvas has no bounding box (detached or display:none)').not.toBeNull();
  expect(
    canvasBox!.width,
    `3D canvas collapsed horizontally (${canvasBox!.width}px) — the viewer layout shrank it to nothing`,
  ).toBeGreaterThan(100);
  expect(
    canvasBox!.height,
    `3D canvas collapsed vertically (${canvasBox!.height}px) — the viewer layout shrank it to nothing`,
  ).toBeGreaterThan(100);
  expect(
    canvasBox!.x + canvasBox!.width,
    `3D canvas starts beyond the right viewport edge (x=${canvasBox!.x}, width=${canvasBox!.width}) — off-screen, nothing to capture`,
  ).toBeGreaterThan(0);

  // AUDIT (K5-12) — settle on the CONDITION, not on a fixed sleep.
  //
  // This spec used to `waitForTimeout(5000)` and capture once. Tier 2 is the
  // slowest path (clouds, night lights, IBL, photo-Earth fetch, PMREM), so 5 s
  // is a GUESS at when the Earth texture lands — and on a loaded runner it is a
  // guess that loses. Collapse-era captures of this spec (before the 1920×1080
  // viewport pin) measured pctBlue in the low-to-mid teens, with one 5.10 %
  // sample that failed the BLUE_FLOOR_PCT=10 assertion — a ~1.0x margin at
  // best, so the spec was a coin flip on a busy machine, and `retries: 1` in CI
  // would have hidden it (the file's own note about a "~43 % healthy probe" also
  // never matched anything actually measured here). Those collapse-era numbers
  // were captures of the h=0 plate (see viewport comment above), not the real
  // canvas: corrected measurements are ~20–26 % blue at 1920×1080 (probe run
  // 25.71 %) and ~38.9 % at 2560×1440 — see BLUE_FLOOR_PCT above.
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
  //   2. pctBlue   ≥ 10 %  — the Earth limb must be present (corrected healthy
  //                          band at 1920×1080: ~20–26 %, 2026-12-10);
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
      `pixels, floor ${BLUE_FLOOR_PCT} %; measured healthy band at 1920×1080 ~20–26 % blue, ` +
      `2560×1440 ~38.9 %) — ` +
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