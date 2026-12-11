import { expect, test, type Page } from './_fixtures';

async function waitForPlayback(page: Page) {
  const video = page.getByTestId('spacecraft-film');
  await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.15);
  return video;
}

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await page.route((url) => url.origin !== origin, (route) => route.abort());
});

test('decodes, loops, pauses offscreen, and preserves a user pause', async ({ page, browserName }) => {
  // H.264 decode/playback is not available off-Chromium in this runner
  // (Firefox/WebKit builds ship without the codec path this asserts).
  test.skip(browserName !== 'chromium', 'H.264 decode/playback not available off-Chromium — chromium-only');
  await page.setViewportSize({ width: 1440, height: 900 });
  const media: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'media') media.push(new URL(request.url()).pathname);
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const video = await waitForPlayback(page);
  const metadata = await video.evaluate((v: HTMLVideoElement) => ({ width: v.videoWidth, height: v.videoHeight, seconds: v.duration, muted: v.muted, loop: v.loop, inline: v.playsInline }));
  expect(metadata).toEqual({ width: 960, height: 640, seconds: 9, muted: true, loop: true, inline: true });
  expect(media).toContain('/brief/spacecraft-orbit.mp4');
  expect(media.every((path) => path === '/brief/spacecraft-orbit.mp4')).toBe(true);

  // Let the browser wrap naturally; the static test server does not promise range seeking.
  await video.evaluate((v: HTMLVideoElement) => { v.playbackRate = 2; });
  const readTime = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect.poll(readTime, { timeout: 8_000, intervals: [100, 150] }).toBeGreaterThan(7.8);
  await expect.poll(readTime, { timeout: 3_000, intervals: [100, 150] }).toBeLessThan(2);
  await video.evaluate((v: HTMLVideoElement) => { v.playbackRate = 1; });
  await page.locator('#rehearsal').evaluate((section) => section.scrollIntoView());
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.getByRole('region', { name: 'OrbitDeck overview' }).evaluate((section) => section.scrollIntoView());
  await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible();

  await page.getByRole('button', { name: 'Pause animation' }).focus();
  await page.keyboard.press('Enter');
  const play = page.getByRole('button', { name: 'Play animation' });
  await expect(play).toBeFocused();
  await page.locator('#rehearsal').evaluate((section) => section.scrollIntoView());
  await page.getByRole('region', { name: 'OrbitDeck overview' }).evaluate((section) => section.scrollIntoView());
  await expect(play).toBeVisible();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
});

test('phone with reduced motion or data saving loads only the poster until Play', async ({ page, browserName }) => {
  // Playback half (Play → H.264 decode via waitForPlayback) is not available
  // off-Chromium in this runner, so the whole test is chromium-only here.
  test.skip(browserName !== 'chromium', 'H.264 playback after Play not available off-Chromium — chromium-only');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const mediaRequests: string[] = [];
  page.on('request', (request) => { if (request.url().includes('/spacecraft-orbit.mp4')) mediaRequests.push(request.url()); });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const video = page.getByTestId('spacecraft-film');
  const play = page.getByRole('button', { name: 'Play animation' });
  await expect(play).toBeInViewport();
  await expect(video).not.toHaveAttribute('src', /.+/);
  expect(mediaRequests).toEqual([]);
  await expect.poll(() => page.locator('.od-flight-film-stage img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1200);
  await play.click();
  await waitForPlayback(page);
  expect(mediaRequests.length).toBeGreaterThan(0);
  const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: window.innerWidth }));
  expect(widths.page).toBeLessThanOrEqual(widths.viewport);

  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: Object.assign(new EventTarget(), { saveData: true }) });
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(play).toBeInViewport();
  await expect(video).not.toHaveAttribute('src', /.+/);
});

test('a failed video transfer leaves the poster and homepage actions usable', async ({ page }) => {
  await page.route('**/spacecraft-orbit.mp4', (route) => route.fulfill({ status: 503 }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const hero = page.getByRole('region', { name: 'OrbitDeck overview' });
  await expect(hero.getByRole('status')).toHaveText(/Preview unavailable/);
  await expect(hero.locator('img')).toBeVisible();
  await expect(page.getByTestId('spacecraft-film')).toBeHidden();
  await expect(hero.getByRole('button', { name: 'Run a sample drill' })).toBeEnabled();
});
