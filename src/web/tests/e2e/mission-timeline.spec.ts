import { test, expect } from './_fixtures';

// A15/D01: docked MissionTimeline spec — canvas-free via ?view=mcc (the strip
// docks along the bottom of the DOCKED grid; WindowManagerShell opens it via
// the START menu in floating mode, so stay docked — fresh context guarantees
// orbitdeck.wmMode is unset).
//
// Selectors verified against the live components (2026-09-19):
//  - MissionTimeline.tsx: data-testid "mission-timeline", "timeline-svg",
//    "timeline-window" (shows "… (AUTO)" while win === null), "timeline-revs-badge"
//    ("REVS n" — renders whenever the caller wires trackSamples, which
//    MccWorkspace does from the live twin ground track), plus the window
//    controls "timeline-auto-btn" / "timeline-fit-btn" / "timeline-shift-fwd-btn".
//  - The REV lane math (buildRevSegments) only needs samples, so the badge is
//    present from first render; the 20 s poll cap below absorbs a slow boot and
//    the ~1 Hz track-slice cadence, per the plan.

test('mission timeline: strip + svg render, REVS badge appears, window controls change the span', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.goto('/?view=mcc');
  const strip = page.getByTestId('mission-timeline');
  await expect(strip).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('timeline-svg')).toBeVisible();

  // REVS badge once the twin ground track is wired (poll cap 20 s).
  const revs = page.getByTestId('timeline-revs-badge');
  await expect
    .poll(async () => await revs.isVisible(), { timeout: 20000, intervals: [500] })
    .toBe(true);
  await expect(revs).toHaveText(/^\d+ orbital revolutions$/);

  // Window controls drive the visible span: AUTO → FIT → +1H → AUTO.
  const winLabel = page.getByTestId('timeline-window');
  await expect(winLabel).toContainText(/\bAuto$/);
  const autoSpan = await winLabel.textContent();

  await page.getByTestId('timeline-fit-btn').click();
  await expect(winLabel).not.toContainText(/\bAuto$/);
  const fitSpan = await winLabel.textContent();
  expect(fitSpan).not.toBe(autoSpan);

  await page.getByTestId('timeline-shift-fwd-btn').click();
  const shiftedSpan = await winLabel.textContent();
  expect(shiftedSpan).not.toBe(fitSpan);

  await page.getByTestId('timeline-auto-btn').click();
  await expect(winLabel).toContainText(/\bAuto$/);

  // The whole strip walk must not throw a single uncaught page error.
  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});
