import { test, expect } from '@playwright/test';

// A15/D01: window-manager mode toggle spec — canvas-free via ?view=mcc.
//
// Selectors verified against the live components (2026-09-19):
//  - MccWorkspace.tsx: data-testid="wm-mode-toggle" (aria-pressed), and the
//    floating branch renders <div data-testid="mcc-window-mode"> around the
//    lazy WindowManagerShell; the docked branch renders ConsoleLayout with
//    id="mcc-console-<POS>" / data-testid="console-<POS>" (default FLIGHT).
//  - WindowManagerShell.tsx: <footer data-testid="wm-taskbar">.
//  - Mode persistence: localStorage key "orbitdeck.wmMode" = '1' | '0',
//    read at MccWorkspace mount → survives page.reload() in one context.
//
// ORDER ADAPTATION vs the A15 plan: the plan reads toggle→floating, toggle→
// docked, reload→floating-persists. Since the reload assertion only proves
// persistence while the stored mode is '1', the spec reloads BEFORE toggling
// back — same three facts, one fewer contradiction.

test('WM toggle: docked ⇄ floating, taskbar appears, floating mode survives reload', async ({ page }) => {
  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  // Default is DOCKED: the console grid is mounted, no window mode, no taskbar.
  const toggle = page.getByTestId('wm-mode-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#mcc-console-FLIGHT')).toBeVisible();
  await expect(page.getByTestId('mcc-window-mode')).toHaveCount(0);

  // → FLOATING (WindowManagerShell is lazy: allow the chunk to load).
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('mcc-window-mode')).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId('wm-taskbar')).toBeVisible();
  // The docked console grid is replaced by the window canvas.
  await expect(page.locator('#mcc-console-FLIGHT')).toHaveCount(0);

  // Persistence: orbitdeck.wmMode='1' → a reload comes straight back floating.
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('orbitdeck.wmMode')))
    .toBe('1');
  await page.reload();
  await expect(page.getByTestId('mcc-window-mode')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('wm-taskbar')).toBeVisible();

  // → back to DOCKED: the console-FLIGHT grid returns, window chrome is gone.
  await page.getByTestId('wm-mode-toggle').click();
  await expect(page.getByTestId('mcc-window-mode')).toHaveCount(0);
  await expect(page.getByTestId('wm-taskbar')).toHaveCount(0);
  await expect(page.locator('#mcc-console-FLIGHT')).toBeVisible({ timeout: 8000 });
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('orbitdeck.wmMode')))
    .toBe('0');
});
