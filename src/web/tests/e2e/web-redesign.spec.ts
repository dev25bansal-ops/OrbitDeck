import { test, expect, type Page } from './_fixtures';

const screenSizes = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];

async function noPageOverflow(page: Page) {
  const sizes = await page.evaluate(() => {
    const root = document.querySelector('#root');
    const main = document.getElementById('main-content');
    return {
      viewport: window.innerWidth,
      page: document.documentElement.scrollWidth,
      root: root?.scrollWidth ?? 0,
      main: main?.scrollWidth ?? 0,
      mainWidth: main?.clientWidth ?? 0,
    };
  });
  expect(sizes.root, JSON.stringify(sizes)).toBeLessThanOrEqual(sizes.viewport + 1);
  expect(sizes.page, JSON.stringify(sizes)).toBeLessThanOrEqual(sizes.viewport + 1);
  expect(sizes.main, JSON.stringify(sizes)).toBeLessThanOrEqual(sizes.mainWidth + 1);
}

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route((url) => url.origin !== origin, (route) => route.abort());
});

for (const size of screenSizes) {
  test(`public brief, walkthrough, adoption and operating views fit ${size.width}px`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(size);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const hero = page.getByRole('region', { name: 'OrbitDeck overview' });
    await expect(hero.getByRole('heading', { level: 1, name: 'Practice satellite faults safely, before launch.' })).toBeInViewport();
    await expect(hero.getByRole('button', { name: 'Run a sample drill' })).toBeInViewport();
    const plate = hero.locator('img');
    await expect.poll(() => plate.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1200);
    expect(await page.evaluate(async () => {
      await document.fonts.ready;
      return Array.from(document.fonts).some((font) => font.family.replaceAll('"', '') === 'Instrument Sans' && font.status === 'loaded');
    })).toBe(true);
    await noPageOverflow(page);

    const preview = page.getByTestId('landing-interactive-preview');
    const inject = preview.getByRole('button', { name: 'Inject fault', exact: true });
    await inject.focus();
    await page.keyboard.press('Enter');
    await expect(preview.getByRole('status')).toContainText('CRITICAL');
    const recover = preview.getByRole('button', { name: 'Recover', exact: true });
    await expect(recover).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(preview.getByRole('status')).toContainText('RECOVERED');
    await noPageOverflow(page);

    await page.goto('/?view=adopt&section=licensing-costs', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('navigation', { name: 'Adoption guide sections' })).toBeVisible();
    const article = page.getByRole('article', { name: 'Guide section' });
    await expect(article.getByRole('heading', { name: 'Honest limits', exact: true })).toBeVisible();
    await noPageOverflow(page);

    await page.goto('/?view=groundtrack', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('region', { name: 'FDIR Checklist and Procedures' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Orbit Ground Track Map' })).toBeVisible();
    await noPageOverflow(page);
    await page.getByRole('button', { name: 'Switch to 3D digital twin view' }).click();
    await expect(page.getByRole('region', { name: '3D Digital Twin Viewport' })).toBeVisible();
    await expect(page.getByText('Spacecraft imaging', { exact: true })).toBeVisible({ timeout: 15_000 });
    await noPageOverflow(page);

    await page.goto('/?view=mcc', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('console-tab-FLIGHT')).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('console-tab-EPS').click();
    await expect(page.getByTestId('console-tab-EPS')).toHaveAttribute('aria-selected', 'true');
    await noPageOverflow(page);
    await page.getByTestId('wm-mode-toggle').click();
    await expect(page.getByTestId('wm-taskbar')).toBeVisible();
    await noPageOverflow(page);

    await page.getByRole('button', { name: 'Switch to video wall big-screen mode' }).click();
    await expect(page.getByTestId('video-wall')).toBeVisible();
    await noPageOverflow(page);
  });
}

// Note: backend lone-function is not asserted for backend tools (chrome/degradation only),
// multiplayer included — this loop checks dialog chrome, legibility, and focus restoration
// with no gateway listening, not that any backend-backed tool works end-to-end.
const toolOpeners = [
  'Open SARASWATI AI co-pilot', 'Open NASA-trained ML anomaly monitor', 'Open real-time ingest feeds',
  'Open PSLV-C59 campaign orchestrator', 'Open alarm history review', 'Open space weather monitor',
  'Open flight operations rulebook', 'Open CCSDS packet visualiser', 'Open Simulink aerospace architecture viewer',
  'Open multiplayer training room', 'Open mission theater session replay', 'Open pilot report',
];

for (const size of screenSizes) {
  test(`registered tools open legibly and restore keyboard focus at ${size.width}px`, async ({ page }) => {
    test.setTimeout(100_000);
    await page.setViewportSize(size);
    await page.goto('/?view=mcc', { waitUntil: 'domcontentloaded' });
    const unavailableFeeds = new Set([
      '/api/streams/tles', '/api/telemetry/esaadb-labels', '/api/telemetry/esaadb-taxonomy',
      '/api/telemetry/esaadb/catalog', '/api/telemetry/nasa-telemanom/summary',
      '/api/telemetry/opssat/channels', '/api/telemetry/opssat',
    ]);
    // The feed tool must remain operable when its public sources are unavailable.
    await page.route((url) => unavailableFeeds.has(url.pathname), (route) => route.fulfill({ status: 503 }));
    const launcher = page.getByRole('button', { name: 'Tools', exact: true });
    await expect(launcher).toBeInViewport();
    for (const name of toolOpeners) {
      await test.step(name, async () => {
        await launcher.click();
        await page.getByRole('menuitem', { name, exact: true }).click();
        const dialog = page.getByRole('dialog');
        // Cold lazy-chunk transform under load can exceed the 5s default before the dialog mounts.
        await expect(dialog).toHaveCount(1, { timeout: 30_000 });
        await expect(dialog.getByRole('button', { name: /^close\b/i }).first()).toBeInViewport({ timeout: 30_000 });
        await noPageOverflow(page);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(launcher).toBeFocused();
      });
    }
    const fleet = page.getByRole('button', { name: 'Open constellation fleet overview' });
    await fleet.click();
    const fleetDialog = page.getByRole('dialog', { name: 'Constellation & Fleet Operations Overview' });
    await expect(fleetDialog.getByRole('button', { name: /^close\b/i })).toBeInViewport();
    await noPageOverflow(page);
    await page.keyboard.press('Escape');
    await expect(fleetDialog).toHaveCount(0);
    await expect(fleet).toBeFocused();

    await launcher.click();
    await page.getByRole('menuitem', { name: 'Open instructor injection panel' }).click();
    const instructor = page.getByRole('region', { name: 'Instructor Injection Deck' });
    await expect(instructor.getByRole('heading', { name: 'Instructor Injection Deck' })).toBeInViewport();
    const panelBox = await instructor.boundingBox();
    expect(panelBox!.x).toBeGreaterThanOrEqual(0);
    expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(size.width);
    await instructor.getByRole('button', { name: 'Author YAML in scenario authoring studio' }).click();
    const studio = page.getByRole('dialog', { name: 'FDIR Scenario Authoring Studio & YAML Compiler' });
    await expect(studio.getByRole('button', { name: 'Close scenario authoring studio' })).toBeInViewport();
    await noPageOverflow(page);
  });
}
