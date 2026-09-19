import { test, expect } from '@playwright/test';

// A15/D01: video-wall big-screen spec — canvas-free via ?view=wall.
//
// Selectors verified against the live components (2026-09-19):
//  - VideoWall.tsx: data-testid="video-wall", "videowall-groundtrack", "videowall-clock".
//  - App.tsx line 344: the TelemetryReplayBar is gated on viewMode !== 'wall'
//    → the wall must show ZERO replay scrubbers (the slider's accessible name
//    is "Telemetry replay position" — TelemetryReplayBar.tsx has no root
//    data-testid, so the aria-label is the honest selector).
//
// ADAPTATION vs the A15 plan: the mission clock is COLD on a fresh load
// (nothing in the app calls missionClock.startMission/startCountdown at boot —
// only the LaunchSequencer BEGIN COUNTDOWN button arms it, and the wall's
// LaunchSequencer tile is compact = display-only, no controls). A cold clock
// renders a STATIC "T+000:00:00" in videowall-clock, so "clock changes within
// 3 s" can only hold once the countdown is armed. The spec therefore arms the
// clock from the MCC console first, then switches to the wall (module-singleton
// missionClock keeps running across the view switch).

test('video wall: tiles render, replay bar absent, live mission clock ticks', async ({ page }) => {
  // 1) Arm the shared mission clock from the MCC rail (canvas-free).
  await page.goto('/?view=mcc');
  const beginBtn = page.getByTestId('begin-countdown-btn');
  await expect(beginBtn).toBeVisible({ timeout: 10000 });
  await beginBtn.click();

  // 2) Switch to the big screen via the header toggle.
  await page.getByRole('button', { name: 'Switch to video wall big-screen mode' }).click();
  await expect(page.getByTestId('video-wall')).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId('videowall-groundtrack')).toBeVisible();

  // 3) The wall is a pure display: the telemetry replay scrubber must not exist.
  await expect(page.getByLabel('Telemetry replay position')).toHaveCount(0);

  // 4) Clock hero advances: T-MM:SS decrements at 1 Hz → text changes within 3 s.
  const clock = page.getByTestId('videowall-clock');
  await expect(clock).toHaveText(/^T-\d{2}:\d{2}$/);
  const before = await clock.textContent();
  await expect
    .poll(async () => await clock.textContent(), { timeout: 3000, intervals: [250] })
    .not.toBe(before);
});
