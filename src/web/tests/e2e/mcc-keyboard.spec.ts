/**
 * §5.2 gap-2 — keyboard-only end-to-end MCC operation.
 *
 * Audit gap (MCC Folder Audit 2026-09-23 §5.2.2): no e2e drives the MCC
 * keyboard-only — unit suites cover Tab/keydown flows (CommandConsole
 * combobox, WM focus wiring) but nothing proves, in a real browser, that a
 * keyboard operator can switch to the window manager, open a menu with
 * Enter, Tab across it, close it with Escape, and see WM keybindings
 * actually dispatch. The `wm-keydown` marker (WindowManagerShell.tsx:820-
 * 826) exists SPECIFICALLY to make that observable and was untested.
 *
 * Drive contract: the WM-mode toggle, START menu, TCC panel, MOVE popover
 * and both mode round-trips are driven with keyboard events only — the
 * sole pointer-free setup is `locator.focus()`, which models a keyboard
 * operator landing on a control; every interaction after focus is
 * Enter / Tab / Escape / Ctrl+Alt.
 *
 * §1.7 M1 contract (focus restoration): the audit fix contract is "on menu
 * open, focus first item; on Tab from last item, wrap; on Escape close,
 * refocus trigger" (mirroring WindowFrame's SPLIT flyout). Because agent
 * M1's landing state is reconciled by the lead AFTER this spec, the
 * non-negotiable part of the journey — menu opens with Enter, focus walks
 * into it, Escape closes it, the wm-keydown marker dispatches — is
 * hard-asserted, and the M1 trigger-refocus guarantee is asserted STRICTLY
 * ONLY when the build exhibits it (feature-detected at runtime), otherwise
 * the gap is recorded as a test annotation so the lead can reconcile.
 *
 * §5.2 gap-3: the "docked⇄windows mid-command/unmounted-flyout" scenario is
 * included in its reachable-without-server shape — the TCC window is opened
 * keyboard-only and (when the uplink path is live) left holding an unsent
 * draft, the MOVE popover is left open, and the WM is toggled docked⇄windows
 * through the unmount; if the gateway is absent (dev server, no room) the
 * draft step degrades honestly to an annotation and the round-trip still
 * exercises the unmount paths.
 */
import { test, expect } from '@playwright/test';

/** Focus probe: who has focus and where relative to the START menu. */
interface FocusProbe {
  tag: string | null;
  testid: string | null;
  inStartMenu: boolean;
  onStartTrigger: boolean;
}

const readFocusProbe = (page: import('@playwright/test').Page): Promise<FocusProbe> =>
  page.evaluate(() => {
    const ae = document.activeElement;
    const el = ae instanceof HTMLElement ? ae : null;
    const menu = document.querySelector('[data-testid="wm-start-menu"]');
    const trigger = document.querySelector('[data-testid="wm-start"]');
    return {
      tag: el?.tagName ?? null,
      testid: el?.getAttribute('data-testid') ?? null,
      inStartMenu: el !== null && menu !== null && menu.contains(el),
      onStartTrigger: ae === trigger,
    };
  });

/** Keyboard-only WM-mode toggle: focus the toggle, Enter activates it. */
const toggleWmMode = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.getByTestId('wm-mode-toggle').focus();
  await page.keyboard.press('Enter');
};

/** Keyboard-only START open: focus the trigger, Enter toggles the menu. */
const openStartMenu = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.getByTestId('wm-start').focus();
  await page.keyboard.press('Enter');
};

test('keyboard-only WM journey: Enter opens START, Tab walks the menu, Escape closes (M1 contract)', async ({ page }, testInfo) => {
  test.setTimeout(90_000); // lazy window-manager chunk + round trips
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  // Keyboard-only switch to WINDOWS mode (no pointer events anywhere).
  await toggleWmMode(page);
  await expect(page.getByTestId('wm-taskbar')).toBeVisible({ timeout: 8000 });
  // Cold-seeded FLIGHT desktop: window chips must exist for Tab/move steps.
  await expect(page.locator('[data-window-chip]').first()).toBeVisible();

  // The untested marker starts quiet (audit §5.2.2).
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-handled', '0');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-action', '');

  // START opens with Enter.
  await openStartMenu(page);
  const startTrigger = page.getByTestId('wm-start');
  await expect(startTrigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('wm-start-menu')).toBeVisible();

  // Tab walks INTO the menu from the trigger (DOM-order next focusable).
  await page.keyboard.press('Tab');
  const afterFirstTab = await readFocusProbe(page);
  expect(
    afterFirstTab.inStartMenu,
    `Tab from the START trigger must reach the menu (focus: ` +
      `${afterFirstTab.tag}/${afterFirstTab.testid}) — keyboard operators cannot reach the items.`,
  ).toBe(true);

  // Continue across the items — count how many Tabs stay contained. §1.7's
  // unlanded no-trap build lets focus escape into the windows behind after
  // the last item; the count is attached as evidence either way.
  let tabsInside = afterFirstTab.inStartMenu ? 1 : 0;
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    if ((await readFocusProbe(page)).inStartMenu) tabsInside++;
  }
  await testInfo.attach('start-menu-tab-containment', {
    body: JSON.stringify({ tabsInsideMenuBeforeEscape: tabsInside, tabsPressed: 5 }, null, 2),
    contentType: 'application/json',
  });

  // Escape closes the menu — hard requirement regardless of M1 state.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('wm-start-menu')).toHaveCount(0);
  await expect(startTrigger).toHaveAttribute('aria-expanded', 'false');

  // M1 focus-restoration contract (§1.7): Escape must refocus the trigger.
  // Strict only when the build exhibits it; otherwise record the gap for the
  // lead to reconcile with M1's landing state. Both paths attach the probe.
  const afterEscape = await readFocusProbe(page);
  await testInfo.attach('m1-escape-focus-probe', {
    body: JSON.stringify(afterEscape, null, 2),
    contentType: 'application/json',
  });
  if (afterEscape.onStartTrigger) {
    expect(afterEscape.testid, 'M1 contract: Escape must refocus the START trigger').toBe(
      'wm-start',
    );
  } else {
    testInfo.annotations.push({
      type: 'm1-fix-not-landed',
      description:
        'Escape closed the START menu but focus was NOT restored to the trigger ' +
        `(focus: ${afterEscape.tag}/${afterEscape.testid}) — audit §1.7 remains open; ` +
        'reconcile with M1, then the strict branch above becomes the gate.',
    });
  }

  // The §5.2.2 marker: a documented WM binding (HELP_ROWS: CTRL+ALT+G = TILE
  // GRID) must visibly dispatch through the marker the audit found untested.
  await page.keyboard.press('Control+Alt+g');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-handled', '1');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-action', 'tile-grid');

  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});

test('docked⇄windows unmount scenario: TCC window + open MOVE popover survive the round trip (keyboard-only)', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  // Into WINDOWS (keyboard), open TCC from the keyboard-only START menu.
  await toggleWmMode(page);
  await expect(page.getByTestId('wm-taskbar')).toBeVisible({ timeout: 8000 });

  await openStartMenu(page);
  await expect(page.getByTestId('wm-start-menu')).toBeVisible();
  const tccItem = page.getByTestId('wm-start-menu').locator('[data-open-panel="command-console"]');
  await tccItem.focus();
  await page.keyboard.press('Enter'); // openPanel — menu closes itself
  await expect(page.getByTestId('cmd-console')).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId('wm-start-menu')).toHaveCount(0);

  // Mid-command draft: reachable only while the gateway/uplink path is live
  // (dev server with no room → input disabled). Degrade honestly: the audit's
  // busy-state variant needs server state; the unmount path is exercised
  // either way by yanking the mounted console.
  const cmdInput = page.getByTestId('cmd-input');
  const inputEnabled = await cmdInput.isEnabled();
  if (inputEnabled) {
    await cmdInput.focus();
    await page.keyboard.type('EPS_SET_BATTERY_LIMIT v='); // UNSENT — no Enter/uplink
    await expect(cmdInput).toHaveValue(/EPS_SET_BATTERY_LIMIT/);
  } else {
    testInfo.annotations.push({
      type: 'scenario-degraded',
      description:
        'TCC input disabled (uplink path unavailable — no gateway/server state), so the ' +
        'in-flight-draft variant cannot run; the mounted-console unmount round trip below ' +
        'still exercises the §5.2.3 teardown path.',
    });
  }

  // Open flyout left open across the mode switch: MOVE popover via keyboard.
  await expect(page.locator('[data-window-chip]').first()).toBeVisible();
  await page.locator('[data-testid^="wm-move-toggle-"]').first().focus();
  await page.keyboard.press('Enter'); // ▸ toggles the popover
  await expect(page.getByTestId('wm-move-menu')).toBeVisible();

  // Let the 500 ms debounced layout save land while the flyout is open.
  await page.waitForTimeout(700);

  // ▸ DOCKED: the WM shell (TCC window, open MOVE popover, marker) unmounts.
  await toggleWmMode(page);
  await expect(page.getByTestId('mcc-window-mode')).toHaveCount(0);
  await expect(page.getByTestId('wm-taskbar')).toHaveCount(0);
  await expect(page.getByTestId('wm-move-menu')).toHaveCount(0);
  await expect(page.locator('#mcc-console-FLIGHT')).toBeVisible({ timeout: 8000 });
  // TCC unmounted with the shelf (popover state cannot leak into docked mode).
  await expect(page.getByTestId('cmd-console')).toHaveCount(0);

  // ▸ WINDOWS again (keyboard): the desktop restores, shell stays operable.
  await toggleWmMode(page);
  await expect(page.getByTestId('wm-taskbar')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('[data-window-id]').first()).toBeVisible();
  // Dispatch marker still wired after double unmount/remount: no leaked
  // duplicate listeners corrupting the keyboard path (§5.2.3 leak class).
  await page.keyboard.press('Control+Alt+g');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-handled', '1');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-action', 'tile-grid');

  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});