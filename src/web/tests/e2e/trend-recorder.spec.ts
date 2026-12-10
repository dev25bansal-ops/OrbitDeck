import { test, expect } from './_fixtures';

// Wave-9/D03: MCC trend-recorder window spec — canvas-free via ?view=mcc.
//
// Selectors verified against the live components (2026-09-19):
//  - MccWorkspace.tsx / wm-toggle.spec.ts: data-testid="wm-mode-toggle" flips
//    docked ⇄ floating (localStorage "orbitdeck.wmMode"); the floating branch
//    mounts WindowManagerShell with data-testid="mcc-window-mode" and the
//    footer taskbar data-testid="wm-taskbar".
//  - WindowManagerShell.tsx:535 — START button data-testid="wm-start" toggles
//    the menu (data-testid="wm-start-menu"); the OPEN list renders one button
//    per panel with data-open-panel="<id>" → "TREND REC" opens 'trend-recorder'
//    (panelRegistry.ts:228, lazy chunk).
//  - TrendRecorder.tsx — header REC/STBY indicator (data-testid="trend-rec",
//    text REC when recording / STBY when the twin is paused), channel chips
//    data-testid="trend-channel-<id>" (aria-pressed mirrors selection), the
//    StripChart canvas carries aria-label "<TITLE> strip chart, …", and an
//    honest "NO HISTORY — RECORDER ARMED, WAITING FOR TELEMETRY" empty state.
//
// Channel catalogue (consolePositions.ts): eps-bus-v → "BUS VOLTAGE",
// gnc-rate-x → "BODY RATE X". Selection is MULTI-TRACE since C10: ordered
// array, PRIMARY = last clicked (owns the y-axis + chart title), earlier
// selections stay pressed as normalized overlay traces (cap 4). This spec
// pins the C10 contract: primary follows the LAST click, deselection
// releases only the clicked chip, and the chart title tracks the primary.

const KNOWN_CHANNELS = [
  'eps-bus-v',
  'eps-soc',
  'eps-batt-t',
  'gnc-rate-x',
  'gnc-rw2-current',
  'ttc-rx',
] as const;

test('trend recorder: chips render, channel switch retitles the chart, REC reflects the twin state', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  // → floating WM (WindowManagerShell is lazy: allow the chunk to load).
  await page.getByTestId('wm-mode-toggle').click();
  await expect(page.getByTestId('mcc-window-mode')).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId('wm-taskbar')).toBeVisible();

  // START → OPEN list → TREND REC window (lazy panel chunk).
  await page.getByTestId('wm-start').click();
  await expect(page.getByTestId('wm-start-menu')).toBeVisible();
  await page.locator('[data-open-panel="trend-recorder"]').click();

  const panel = page.locator('section[aria-label="Trend recorder"]');
  await expect(panel).toBeVisible({ timeout: 10000 });

  // Every recorded channel renders a chip.
  for (const id of KNOWN_CHANNELS) {
    await expect(panel.getByTestId(`trend-channel-${id}`)).toBeVisible();
  }

  // Default selection = first channel only (C10 preserves the pre-C10
  // single-channel default: eps-bus-v as PRIMARY).
  const firstChip = panel.getByTestId('trend-channel-eps-bus-v');
  await expect(firstChip).toHaveAttribute('aria-pressed', 'true');

  // Recorder state FIRST: the twin runs live in dev → the 1 Hz recorder
  // shows Recording with a steady state marker; on a paused twin it shows
  // Standby and the ring never fills — the chart canvas is not mounted at all
  // (honest empty state), so the chart-title assertions below are gated on
  // REC and the STBY branch asserts only what is really rendered.
  const rec = panel.getByTestId('trend-rec');
  await expect(rec).toBeVisible();
  await expect
    .poll(async () => (await rec.textContent())?.trim(), { timeout: 10000, intervals: [500] })
    .toMatch(/^(Recording|Standby)$/);
  const recState = (await rec.textContent())?.trim();
  if (recState === 'Standby') {
    // Honest standby: no fabricated REC, and the empty state stays honest.
    await expect(panel.getByTestId('trend-rec-dot')).not.toHaveClass(/animate-pulse/);
    await expect(panel.getByTestId('trend-no-history')).toBeVisible();
    await expect(panel.getByText('Recorder armed, waiting for telemetry.')).toBeVisible();
  } else {
    await expect(rec).toHaveAttribute('title', 'Twin live — recording at 1 Hz');
    await expect(panel.getByTestId('trend-rec-dot')).not.toHaveClass(/animate-pulse/);
    // Wait for the 1 Hz ring to hold its first primary samples (fresh boot
    // legitimately starts in the no-history state — racing it was the old
    // flake). Then the strip canvas exists and its title tracks the primary.
    await expect(panel.getByTestId('trend-no-history')).toBeHidden({ timeout: 20000 });
    await expect(panel.getByRole('img', { name: /^BUS VOLTAGE strip chart/ })).toBeVisible();
  }

  // Click a second channel → multi-select: BOTH stay pressed, the LAST click
  // becomes the primary (chart title follows it), the first becomes a
  // normalized overlay trace.
  const secondChip = panel.getByTestId('trend-channel-gnc-rate-x');
  await secondChip.click();
  await expect(secondChip).toHaveAttribute('aria-pressed', 'true');
  await expect(firstChip).toHaveAttribute('aria-pressed', 'true'); // overlay, not released
  await expect(firstChip).toHaveAttribute('aria-label', /overlay trace/);
  if (recState === 'Recording') {
    await expect(panel.getByRole('img', { name: /^BODY RATE X strip chart/ })).toBeVisible();
  }

  // Click the overlay chip again → it deselects (primary unchanged).
  await firstChip.click();
  await expect(firstChip).toHaveAttribute('aria-pressed', 'false');
  await expect(secondChip).toHaveAttribute('aria-pressed', 'true');
  if (recState === 'Recording') {
    await expect(panel.getByRole('img', { name: /^BODY RATE X strip chart/ })).toBeVisible();
  }

  // And re-select it → primary flips back (chip ↔ chart coupling via the
  // last-click primary rule, not a stale first render).
  await firstChip.click();
  await expect(firstChip).toHaveAttribute('aria-pressed', 'true');
  await expect(secondChip).toHaveAttribute('aria-pressed', 'true');
  if (recState === 'Recording') {
    await expect(panel.getByRole('img', { name: /^BUS VOLTAGE strip chart/ })).toBeVisible();
  }

  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});
