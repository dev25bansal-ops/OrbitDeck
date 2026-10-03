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
 * split across TWO tests so neither can quietly stop testing what it says:
 *   1. "docked⇄windows unmount scenario" — the TCC window and an open MOVE
 *      popover are torn down and rebuilt by the mode toggle. No draft step,
 *      therefore nothing environment-dependent to degrade.
 *   2. "mid-command draft" — the same round trip with an UNSENT draft typed
 *      into the TCC first. K5-12: this used to be an `if (isEnabled())`
 *      branch inside test 1 whose else-branch pushed a `scenario-degraded`
 *      annotation, so a console that could not accept a draft produced a
 *      green run that had never exercised the draft. It is its own test now
 *      and a disabled command input is a hard failure (see the test comment).
 */
import { test, expect } from './_fixtures';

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

/** Keyboard-only into WINDOWS mode + open the TCC window from the START menu.
 *  Shared by the unmount test and the mid-command-draft test (K5-12 split) so
 *  the two journeys differ ONLY in what they do with the console, not in how
 *  they reached it. Every interaction is focus + Enter — no pointer events. */
const openTccFromStartMenu = async (page: import('@playwright/test').Page): Promise<void> => {
  await openStartMenu(page);
  await expect(page.getByTestId('wm-start-menu')).toBeVisible();
  await page
    .getByTestId('wm-start-menu')
    .locator('[data-open-panel="command-console"]')
    .focus();
  await page.keyboard.press('Enter'); // openPanel — the menu closes itself
  await expect(page.getByTestId('cmd-console')).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId('wm-start-menu')).toHaveCount(0);
};

const openTccKeyboardOnly = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });
  await toggleWmMode(page);
  await expect(page.getByTestId('wm-taskbar')).toBeVisible({ timeout: 8000 });
  await openTccFromStartMenu(page);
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
  // K5-11: the loop computed tabsInside and threw it away — the §1.7 wrap contract
  // was measured and discarded, so this test could not fail. The START menu has
  // more than one item, so a build that TRAPS focus keeps at least two Tabs
  // inside; a build that lets focus escape after the first item records 1.
  expect(
    tabsInside,
    `Tab containment: only ${tabsInside} of 5 Tabs stayed inside the START menu — ` +
      'a single reachable item means focus escaped the menu after the first item.',
  ).toBeGreaterThanOrEqual(2);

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
  // K5-10: the old branch only asserted INSIDE `if (afterEscape.onStartTrigger)`, so
  // the test failed only when the build ALREADY satisfied the §1.7 contract — a
  // build with no focus restoration at all passed. Assert unconditionally.
  expect(
    afterEscape.testid,
    'M1 contract (§1.7): Escape must restore focus to the START trigger, but focus ' +
      `landed on ${afterEscape.tag}/${afterEscape.testid}.`,
  ).toBe('wm-start');

  // The §5.2.2 marker: a documented WM binding (HELP_ROWS: CTRL+ALT+G = TILE
  // GRID) must visibly dispatch through the marker the audit found untested.
  await page.keyboard.press('Control+Alt+g');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-handled', '1');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-action', 'tile-grid');

  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});

test('docked⇄windows unmount scenario: TCC window + open MOVE popover survive the round trip (keyboard-only)', async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  // Into WINDOWS (keyboard), open TCC from the keyboard-only START menu.
  await openTccKeyboardOnly(page);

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

/**
 * K5-12: the mid-command-draft variant of §5.2.3 used to be a conditional
 * branch INSIDE the unmount test — `if (await cmdInput.isEnabled()) { type }
 * else { annotation }`. When the input was disabled the draft step was simply
 * skipped, the headline test ran a different journey than its own header
 * documents, and nothing in the report said "this coverage did not run"
 * (only an annotation, which reads like a note, not a missing test).
 *
 * It is now its own test with a HARD precondition: a disabled command input
 * fails the test instead of degrading it. The precondition is deterministic
 * under `npm run dev` — CommandConsole.tsx:663 disables the field on
 * `!uplinkAvailable || busy || readOnly`, and `uplinkAvailable` is
 * `typeof twinStore.executeCommand === 'function'` (CommandConsole.tsx:137), a
 * store CAPABILITY rather than a socket handshake — so this goes red only when
 * the console genuinely cannot accept a draft, which is the defect worth seeing.
 */
test('mid-command draft: an unsent TCC draft is typeable and the console survives the docked⇄windows unmount (keyboard-only)', async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await openTccKeyboardOnly(page);

  // ── HARD PRECONDITION (K5-12) ──────────────────────────────────────────
  const cmdInput = page.getByTestId('cmd-input');
  await expect(
    cmdInput,
    'PRECONDITION of the mid-command-draft journey: the TCC command input is disabled, so ' +
      'this test cannot type an unsent draft and the §5.2.3 draft variant is NOT running. ' +
      'CommandConsole.tsx:663 disables the field when `!uplinkAvailable || busy || readOnly`. ' +
      'This is a hard failure on purpose — the old else-branch annotation let the coverage ' +
      'disappear silently.',
  ).toBeEnabled({ timeout: 15000 });

  // Type the draft and deliberately do NOT press Enter: the command is never
  // uplinked, so the console sits in the mid-command state this test is about.
  const DRAFT = 'EPS_SET_BATTERY_LIMIT v=';
  await cmdInput.focus();
  await page.keyboard.type(DRAFT);
  await expect(cmdInput).toHaveValue(/EPS_SET_BATTERY_LIMIT/);

  // ▸ DOCKED: the WM shell unmounts the mounted TCC window.
  await toggleWmMode(page);
  await expect(page.getByTestId('mcc-window-mode')).toHaveCount(0);
  await expect(page.getByTestId('cmd-console')).toHaveCount(0);

  // ▸ WINDOWS again: the desktop restores. MEASURED, not assumed — a first
  // version of this step asserted the TCC window itself came back, and it does
  // NOT: the cold-seeded WINDOWS desktop after the docked round trip is
  // GROUND TRACK WALL + MASTER ALARM + TELEMETRY STRIPS, with no TCC window
  // among them. So the console is re-opened through the keyboard, and the claim
  // this test makes is exactly what the app guarantees: after a full unmount /
  // remount cycle the START menu still drives the panel, and the console that
  // comes back is a WORKING console (it accepts a draft), not a shell.
  // (The draft TEXT is deliberately not asserted to survive: `draft` is
  // CommandConsole component state and a full unmount destroys it, so
  // asserting survival would be asserting a requirement the app never made.)
  await toggleWmMode(page);
  await expect(page.getByTestId('wm-taskbar')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('[data-window-id]').first()).toBeVisible();
  await openTccFromStartMenu(page);
  const restored = page.getByTestId('cmd-input');
  await expect(
    restored,
    'after the docked⇄windows unmount the TCC console must come back enabled — a ' +
      'disabled input here is exactly the condition K5-12 used to hide behind an annotation.',
  ).toBeEnabled({ timeout: 15000 });
  await restored.focus();
  await page.keyboard.type('DISPLAY_MODE ');
  await expect(restored).toHaveValue(/DISPLAY_MODE/);

  // Dispatch marker still wired after the unmount/remount (leak class).
  // Blur first: focus is still in the freshly typed draft, and a WM binding is
  // a window-manager shortcut -- firing it from inside a text field is not the
  // journey this assertion is about (measured: with focus in cmd-input the
  // marker stays at data-handled=0).
  await restored.blur();
  await page.keyboard.press('Control+Alt+g');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-handled', '1');
  await expect(page.getByTestId('wm-keydown')).toHaveAttribute('data-action', 'tile-grid');

  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});