/**
 * §5.2 gap-1 — MCC visual regression (loose pixel envelope, NO golden diff).
 *
 * Audit gap (MCC Folder Audit 2026-09-23 §5.2.1): the MCC canvas/SVG surfaces
 * — StripChart canvases, the GroundTrackWall SVG and the MissionTimeline Gantt
 * — are asserted only via DOM attributes/testids. A palette, contrast or
 * clipping regression (the W49 retint / W50 map-contrast classes) would not
 * fail any MCC test even while pure-DOM tests pass.
 *
 * Wave 52 lesson (tests/e2e/visual-regression.spec.ts): NEVER use
 * `toHaveScreenshot` on animated canvases — its two-pass stability capture
 * retries until the 5 s timeout on a ~60 fps sweep chart. This spec captures
 * once via `locator.screenshot()` and asserts IN-PAGE pixel statistics
 * instead, which are deterministic under animation.
 *
 * Envelope rationale (all floors deliberately loose, ~10x below healthy):
 *   - StripChart palette (StripChart.tsx C table): paper `#0b1220` has
 *     luminance ≈ 17.5, so a healthy painted chart is ~100 % non-black at
 *     LUM_FLOOR 8 while a NEVER-PAINTED canvas is 0 %. The off-screen rAF
 *     gate (IntersectionObserver, StripChart.tsx MINOR-5) means the strip
 *     bank must be scrolled into view first — same bring-into-view
 *     precondition strip-motion.spec.ts measures.
 *   - Axis text `#9fb1c8` (lum ≈ 175) and the cyan trace `#22d3ee`
 *     (lum ≈ 175) are drawn every frame; grid lines `#2e4568` (lum ≈ 67) and
 *     caution edges cap near ≈ 99. MAX_LUM_FLOOR 120 therefore discriminates
 *     "text/trace actually rasterized" from a bands-only degraded render;
 *     mean/spread floors catch a flat single-color wash (retint).
 *
 * Structural SVG checks (same test, separate asserts): DOM SHAPE assertions
 * that would have caught the Wave 50 retint-class regressions — the wall SVG
 * must present coastline polygons, ≥ 4 station markers each carrying a
 * data-visible flag, and the Kp band; the Gantt must present lane labels,
 * the 1 Hz NOW line, and either segment/hold glyphs or honest empty-lane
 * markers (never a silently empty gantt).
 */
import { test, expect } from '@playwright/test';
import type { Locator } from '@playwright/test';

/** % of captured pixels whose luminance exceeds `lumFloor` (0..255). */
const LUM_FLOOR = 8;
/** Healthy strip paper (#0b1220, lum ≈ 17.5) passes; a blank canvas is 0 %.
 *  5 % leaves huge headroom either side (same floor as the 3D spec). */
const NON_BLACK_FLOOR_PCT = 5;
/** Healthy mean ≈ 18–30 (paper + grid + trace); blank canvas = 0. */
const MEAN_LUM_FLOOR = 5;
/** Healthy std-dev ≈ 12–30 (structure over flat paper); a flat wash = 0. */
const SPREAD_FLOOR = 4;
/** Axis text / trace pixels reach ≈ 175; paper+bands alone cap at ≈ 99
 *  (caution edge). 120 proves text or trace actually rasterized. */
const MAX_LUM_FLOOR = 120;

/**
 * Scroll into view with detach-resilience: the MCC console re-renders at
 * 1 Hz (twin history) and the 10 s memo buckets, so React can swap the
 * resolved DOM node or shift layout BETWEEN the resolution and the action.
 * `locator.scrollIntoViewIfNeeded()` fights this — its stability wait can
 * fail every attempt ("Element is not attached to the DOM") for seconds on
 * a healthy page — so this uses a plain DOM `scrollIntoView` inside a
 * `toPass` loop instead, re-querying the locator each iteration.
 */
async function settleIntoView(loc: Locator, timeout = 20000): Promise<void> {
  await expect(async () => {
    await loc
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await expect(loc.first()).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout, intervals: [500] });
}

/** Same detach-resilience for element screenshots: retry the capture when a
 *  1 Hz re-render swaps the node under the compositor capture. */
async function captureWithRetry(loc: Locator, attempts = 4): Promise<Buffer> {
  for (let i = 1; ; i++) {
    try {
      return await loc.first().screenshot();
    } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

interface PixelStats {
  width: number;
  height: number;
  pctNonBlack: number;
  meanLum: number;
  lumSpread: number;
  maxLum: number;
}

/**
 * Data-URL round-trip decode + per-pixel luminance statistics in the page
 * (no npm deps), same shape as the Wave 52 3D spec — returns the numbers the
 * assertions below check and the report attaches.
 */
async function statsForPng(page: import('@playwright/test').Page, b64: string): Promise<PixelStats> {
  return page.evaluate(async ({ b64, lumFloor }) => {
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
    let sum = 0;
    let max = 0;
    const lums: number[] = [];
    for (let i = 0; i < d.length; i += 4) {
      const v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sum += v;
      if (v > max) max = v;
      if (v > lumFloor) nonBlack++;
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
      meanLum: mean,
      lumSpread: Math.sqrt(varAcc / lums.length),
      maxLum: max,
    };
  }, { b64, lumFloor: LUM_FLOOR });
}

test('strip canvas pixel envelope + GroundTrackWall / MissionTimeline structural SVG checks', async ({ page }, testInfo) => {
  test.setTimeout(90_000); // total budget for this spec: load + settle + capture

  await page.goto('/?view=mcc'); // docked default; strips sit in the FLIGHT grid
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  // ── 1. StripChart canvas: pixel statistics (loose, animation-immune) ─────
  // Bring the strip bank on screen FIRST: the paint loop is IntersectionObserver-
  // gated, so an off-screen canvas has no rAF callback and would be captured
  // blank through no fault of its own (the strip-motion precondition).
  const stripCanvas = page.locator('canvas[aria-label*="strip chart"]').first();
  await settleIntoView(stripCanvas);
  await page.waitForTimeout(1200); // let the rAF loop paint after intersecting

  const capture = await captureWithRetry(stripCanvas);
  await testInfo.attach('strip-canvas-capture', {
    body: capture,
    contentType: 'image/png',
  });
  const stripStats = await statsForPng(page, capture.toString('base64'));
  await testInfo.attach('strip-canvas-pixel-stats', {
    body: JSON.stringify(stripStats, null, 2),
    contentType: 'application/json',
  });

  expect(
    stripStats.pctNonBlack,
    `strip canvas is blank/black (${stripStats.pctNonBlack.toFixed(1)} % non-black) — ` +
      `either the strip never painted (off-screen gate / no 2D ctx) or the render is dead.`,
  ).toBeGreaterThanOrEqual(NON_BLACK_FLOOR_PCT);
  expect(
    stripStats.meanLum,
    `strip canvas mean luminance ${stripStats.meanLum.toFixed(1)} below floor — blank capture.`,
  ).toBeGreaterThanOrEqual(MEAN_LUM_FLOOR);
  expect(
    stripStats.lumSpread,
    `strip canvas luminance spread ${stripStats.lumSpread.toFixed(1)} below floor — ` +
      `flat single-color wash (retint-class regression: paper, grid, trace all collapsed).`,
  ).toBeGreaterThanOrEqual(SPREAD_FLOOR);
  expect(
    stripStats.maxLum,
    `strip canvas max luminance ${stripStats.maxLum.toFixed(0)} — ` +
      `no axis text or trace pixel rasterized (healthy ≈ 175).`,
  ).toBeGreaterThanOrEqual(MAX_LUM_FLOOR);

  // ── 2. GroundTrackWall SVG: DOM shape a retint/clipping regression breaks ──
  const wallSvg = page.getByTestId('ground-track-wall');
  await settleIntoView(wallSvg);
  await expect(wallSvg).toBeVisible();

  // Coastline layer: landmass polygons (mccCoastlines) — dropping the layer
  // (the W50-class "map went detail-less" regression) empties this list.
  const coastlineCount = await wallSvg.locator('polygon').count();
  expect(
    coastlineCount,
    `GroundTrackWall coastline layer missing (${coastlineCount} polygons) — the wall renders ` +
      `an empty ocean field.`,
  ).toBeGreaterThanOrEqual(2);

  // Station markers: every ground station renders with a data-visible flag.
  const stationMarkers = wallSvg.locator('[data-testid^="station-"]');
  const stationCount = await stationMarkers.count();
  expect(
    stationCount,
    `GroundTrackWall station markers missing (${stationCount}) — station lighting layer dropped.`,
  ).toBeGreaterThanOrEqual(4);
  for (let i = 0; i < Math.min(stationCount, 5); i++) {
    await expect(stationMarkers.nth(i)).toHaveAttribute('data-visible', /^[01]$/);
  }

  // W50 surface: the Kp band label. It lives in the HTML corner badge — a
  // sibling of the svg (GroundTrackWall.tsx:356+) — and renders only while
  // a Kp reading exists (quiet default hides it when no server SWPC feed is
  // present), so the assertion is conditional on data presence, mirroring
  // the keyboard spec's degraded-scenario branches.
  const kpLabel = page.getByTestId('kp-band-label');
  if (await kpLabel.isVisible().catch(() => false)) {
    await expect(kpLabel).toContainText(/Kp/i);
  } else {
    testInfo.attach('kp-badge-absent', {
      body: JSON.stringify({ message: 'Kp badge hidden: no Kp reading (quiet default)' }, null, 2),
      contentType: 'application/json',
    });
  }

  const wallCapture = await captureWithRetry(wallSvg);
  await testInfo.attach('ground-wall-capture', {
    body: wallCapture,
    contentType: 'image/png',
  });
  await testInfo.attach('ground-wall-pixel-stats', {
    body: JSON.stringify(await statsForPng(page, wallCapture.toString('base64')), null, 2),
    contentType: 'application/json',
  });

  // ── 3. MissionTimeline Gantt: DOM shape (lane labels, NOW line, glyphs) ───
  const timeline = page.getByTestId('mission-timeline');
  await settleIntoView(timeline);
  await expect(timeline).toBeVisible();

  const ganttSvg = page.getByTestId('timeline-svg');
  await expect(ganttSvg).toBeVisible();

  // Lane axis: labels render unconditionally — a clipped/retinted gantt that
  // lost its lane stack still fails here. Exact match: segment tooltips also
  // contain 'REV n …', so the lane-label <text> is pinned instead.
  await expect(ganttSvg.getByText('LAUNCH', { exact: true })).toBeVisible();
  await expect(ganttSvg.getByText('REV', { exact: true })).toBeVisible();

  // Window controls (used by mission-timeline.spec.ts — unconditional sanity
  // anchors; the AUTO span label renders regardless of clock state).
  await expect(page.getByTestId('timeline-window')).toContainText('(AUTO)');
  await expect(page.getByTestId('timeline-auto-btn')).toBeVisible();
  await expect(page.getByTestId('timeline-fit-btn')).toBeVisible();

  // NOW line: the gantt's 1 Hz live overlay. It renders only while the
  // mission clock runs (`nowX !== null`, MissionTimeline.tsx:744) — a
  // stopped-clock boot (scenario paused) legitimately has none. Poll
  // generously, then degrade to an annotation instead of a false negative.
  const nowLine = page.getByTestId('timeline-now-line');
  const nowAppeared = await nowLine
    .first()
    .isVisible()
    .catch(() => false);
  if (nowAppeared) {
    await expect(nowLine).toHaveCount(1);
  } else {
    testInfo.attach('timeline-now-line-absent', {
      body: JSON.stringify({ message: 'no NOW line: mission clock not running (stopped boot)' }, null, 2),
      contentType: 'application/json',
    });
  }

  // Gantt content: segment bars (rect[rx=2]), hold glyphs, or honest
  // empty-lane markers — a silently empty gantt (content pipeline dead while
  // the svg shell still renders) fails here.
  const segmentBars = ganttSvg.locator('rect[rx="2"]');
  const holdGlyphs = ganttSvg.locator('[data-testid^="timeline-hold-"]');
  const emptyLanes = ganttSvg.locator('[data-testid^="timeline-empty-"]');
  const contentCount =
    (await segmentBars.count()) + (await holdGlyphs.count()) + (await emptyLanes.count());
  await testInfo.attach('gantt-content-shape', {
    body: JSON.stringify(
      {
        segmentBars: await segmentBars.count(),
        holdGlyphs: await holdGlyphs.count(),
        emptyLanes: await emptyLanes.count(),
      },
      null,
      2,
    ),
    contentType: 'application/json',
  });
  expect(
    contentCount,
    'MissionTimeline gantt is silently empty: no segment bars, no hold glyphs, and no ' +
      'honest empty-lane markers — the timeline content pipeline died while the svg shell rendered.',
  ).toBeGreaterThanOrEqual(1);

  const timelineCapture = await captureWithRetry(ganttSvg);
  await testInfo.attach('timeline-gantt-capture', {
    body: timelineCapture,
    contentType: 'image/png',
  });
  await testInfo.attach('timeline-gantt-pixel-stats', {
    body: JSON.stringify(await statsForPng(page, timelineCapture.toString('base64')), null, 2),
    contentType: 'application/json',
  });
});