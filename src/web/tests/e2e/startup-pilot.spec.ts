import { readFile } from 'node:fs/promises';
import { test, expect } from './_fixtures';

const pilotTitle = 'Start with one spacecraft.';

test.beforeEach(async ({ page, baseURL }) => {
  // Keep archival media and other external resources out of this local smoke test.
  const origin = new URL(baseURL!).origin;
  await page.route((url) => url.origin !== origin, (route) => route.abort());
});

test('a small-satellite team can scope and export a pilot from the homepage on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  const hero = page.getByRole('region', { name: 'OrbitDeck overview' });
  await expect(hero.getByRole('heading', { name: 'Practice satellite faults safely, before launch.', level: 1 })).toBeInViewport();
  await expect(hero.getByRole('button', { name: 'Open the console', exact: true })).toBeInViewport();
  const start = hero.getByRole('link', { name: 'Scope a pilot' });
  await expect(start).toBeInViewport();
  await start.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/#pilot$/);

  const pilot = page.getByRole('region', { name: pilotTitle });
  const coverage = pilot.getByRole('button', { name: 'Check fault coverage' });
  await expect(coverage).toBeInViewport();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(coverage).toBeInViewport();

  // Watch only the coverage flow, independently of the boot-time API probes.
  const coverageRequests: string[] = [];
  page.on('request', (request) => {
    if (['fetch', 'xhr', 'ping'].includes(request.resourceType()) || request.method() !== 'GET') {
      coverageRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await coverage.click();

  const mapper = page.getByRole('dialog', { name: 'Map your FMECA' });
  const closeMapper = mapper.getByRole('button', { name: 'Close FMECA mapping' });
  await expect(closeMapper).toBeInViewport();
  await expect(mapper).toBeFocused();
  const map = mapper.getByRole('button', { name: 'Map my FMECA' });
  const exportNotes = mapper.getByRole('button', { name: 'Download coverage notes' });
  await expect(map).toBeDisabled();
  await expect(exportNotes).toHaveCount(0);
  const loadSample = mapper.getByRole('button', { name: 'Load sample lines' });
  await expect(loadSample).toBeEnabled();
  await loadSample.click();
  await expect(exportNotes).toHaveCount(0);
  await map.click();
  await expect(mapper.getByText('Exact vocabulary match', { exact: false })).toBeVisible();
  await expect(mapper.getByText('Suggested from wording', { exact: false })).toBeVisible();
  const gap = mapper.getByRole('listitem').filter({ hasText: 'Solar array deployment hinge stuck' });
  await expect(gap.getByText('No matching fault model found for this line. Try different wording or add a synonym.')).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), exportNotes.click()]);
  expect(download.suggestedFilename()).toBe('orbitdeck-pilot-coverage.txt');
  const notesPath = await download.path();
  expect(notesPath).not.toBeNull();
  const notes = await readFile(notesPath!, 'utf8');
  expect(notes).toContain('POWER_RAIL_FAILURE → POWER_RAIL_FAILURE [exact vocabulary]');
  expect(notes).toContain('Dropout on the downlink → COMMS_LINK_LOSS [suggested; confirm in a scenario]');
  expect(notes).toContain('Solar array deployment hinge stuck → no match found');

  await page.keyboard.press('Escape');
  await expect(mapper).toHaveCount(0);
  await expect(coverage).toBeFocused();
  expect(coverageRequests).toEqual([]);
});

test('desktop pilot deep link keeps contact and product paths usable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#pilot', { waitUntil: 'domcontentloaded' });
  const pilot = page.getByRole('region', { name: pilotTitle });
  await expect(pilot.getByRole('heading', { name: pilotTitle })).toBeInViewport();
  await expect(pilot.getByText('Simulation only. No live spacecraft connection or flight qualification.')).toBeVisible();

  const contact = pilot.getByRole('link', { name: 'Email about a pilot' });
  const expectedAddress = process.env.E2E_EXPECT_PILOT_EMAIL;
  if (expectedAddress) {
    await expect(contact).toBeVisible();
    const mailto = new URL((await contact.getAttribute('href'))!);
    expect(mailto.protocol).toBe('mailto:');
    expect(mailto.pathname).toBe(expectedAddress);
    expect([...mailto.searchParams.keys()].sort()).toEqual(['body', 'subject']);
    expect(mailto.searchParams.get('subject')).toBe('OrbitDeck pilot fit conversation');
    expect(mailto.searchParams.get('body')).toContain('Subsystem to rehearse');
    await expect(pilot.getByText(/opens a draft and never attaches/)).toBeVisible();
  } else {
    await expect(contact).toHaveCount(0);
    await expect(pilot.getByText(/No pilot contact is configured/)).toBeVisible();
  }

  // The static app can show pricing even without the live catalogue API.
  await page.route('**/api/commercial/plans', (route) => route.fulfill({ status: 503 }));
  const pricing = pilot.getByRole('button', { name: 'Plans & pricing' });
  await pricing.click();
  const plans = page.getByRole('dialog', { name: 'Plans & Pricing' });
  await expect(plans.getByRole('button', { name: 'Close plans and pricing' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(plans).toHaveCount(0);
  await expect(pricing).toBeFocused();

  await pilot.getByRole('button', { name: 'How a team adopts it' }).click();
  await expect(page).toHaveURL(/\?view=adopt$/);
  await expect(page.getByRole('navigation', { name: 'Adoption guide sections' })).toBeVisible();
  await expect(pilot).toBeHidden();

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('region', { name: 'OrbitDeck overview' }).getByRole('button', { name: 'Open the console' }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('view') === 'mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible();
  await expect(pilot).toBeHidden();
});
