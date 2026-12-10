import { test, expect } from './_fixtures';

test('a visitor runs the bundled reaction-wheel drill from the homepage without a gateway', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('https://images-assets.nasa.gov/**', (route) => route.abort());
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Run a sample drill' }).click();
  await expect(page).toHaveURL(/\?view=groundtrack$/);

  const checklist = page.getByRole('region', { name: 'FDIR Checklist and Procedures' });
  await expect(checklist).toBeFocused();
  await expect(checklist.getByText('Reaction Wheel Bearing Degradation & Stalling', { exact: true })).toBeVisible();
  await expect(page.getByText(/RW-2 High Current Spike|RW-2 Current Deviation/).first()).toBeVisible({ timeout: 15_000 });

  await checklist.getByRole('button', { name: 'Confirm & Proceed', exact: true }).click();
  await expect(checklist.getByText('2. Perform Subsystem Diagnostics & Cross-Check Friction Model', { exact: true })).toBeVisible();
  await checklist.getByRole('button', { name: 'Uplink Recovery CMD', exact: true }).click();
  await expect(checklist.getByText('3. Execute Command: Deselect Degraded RW-2 & Spin Down', { exact: true })).toBeVisible();
  await checklist.getByRole('button', { name: 'Uplink Recovery CMD', exact: true }).click();

  const debrief = page.getByRole('heading', { name: 'After-action review', exact: false });
  await expect(debrief).toBeVisible({ timeout: 10_000 });
  const report = page.getByRole('dialog', { name: 'After-Action Review (AAR) Debrief' });
  const scores = report.locator('dl > div').filter({ hasText: 'Operator Readiness Score' });
  await expect(scores.locator('dd')).toHaveText(/\d+(?:\.\d+)?\s*\/\s*100/);
  await expect(report.locator('dl > div').filter({ hasText: 'Checklist steps' }).locator('dd')).toHaveText('4/4');
  await expect(report.getByText('Not stored (offline)', { exact: true })).toBeVisible();
  await expect(page.getByText(/RW-4 Commanded Active|Momentum compensation/i).first()).toBeVisible();

  await report.getByRole('button', { name: 'View Official Certificate' }).click();
  const certificate = page.getByRole('dialog', { name: 'Certificate of FDIR Operational Competency' });
  // A visible box can still be buried behind the report; it must receive pointer events.
  await certificate.getByRole('button', { name: 'Close qualification certificate' }).click({ trial: true, timeout: 5_000 });
  await expect(certificate.getByText('Signed export requires a stored run and gateway signing keys.', { exact: false })).toBeVisible();
  // Check the print stylesheet without opening an OS print dialog or signing anything.
  await page.emulateMedia({ media: 'print' });
  // The interactive dialog and its accessible title are hidden for print; only the sheet is visible.
  const paper = page.locator('.certificate-print-body');
  await expect(paper).toBeVisible();
  await expect(paper.getByRole('heading', { name: /Certificate of FDIR Operational Competency/i })).toBeVisible();
  await expect(page.locator('nav[aria-label="Primary views"]')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await page.keyboard.press('Escape');
  await expect(certificate).toHaveCount(0);
  await expect(debrief).toBeVisible();
  await expect(report.getByRole('button', { name: 'View Official Certificate' })).toBeFocused();
});
