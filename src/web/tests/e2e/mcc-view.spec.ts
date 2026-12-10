import { test, expect } from './_fixtures';

// A15/D01: MCC deep-link view spec — canvas-free via ?view=mcc (ENH-02 pattern,
// same rationale as fdir.spec.ts: software-GL runners stall the shared main
// thread on the 3D canvas; every assertion here is canvas-independent).
//
// Selectors verified against the live components (2026-09-19):
//  - MccWorkspace.tsx: data-testid="mcc-workspace", tab bar role="tablist" with
//    console-tab-{FLIGHT|GNC|EPS|TTC|COMMS|SCIENCE} (role="tab", aria-selected).
//  - App.tsx: URL round-trip keeps ?view= and ?console= (lowercase) in the
//    address bar via replaceState, so a reload re-opens the same desk.
//  - MissionHeader.tsx: view buttons carry aria-label + aria-current="page" on the active view.

const TAB_IDS = ['FLIGHT', 'GNC', 'EPS', 'TTC', 'COMMS', 'SCIENCE'] as const;

test('MCC deep link renders workspace with all six console tabs', async ({ page }) => {
  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });
  for (const id of TAB_IDS) {
    await expect(page.getByTestId(`console-tab-${id}`)).toBeVisible();
  }
  // Default desk is FLIGHT (no ?console= param → App falls back to 'FLIGHT').
  await expect(page.getByTestId('console-tab-FLIGHT')).toHaveAttribute('aria-selected', 'true');
});

test('clicking the EPS tab writes console=eps into the URL and survives reload', async ({ page }) => {
  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  await page.getByTestId('console-tab-EPS').click();
  // App.tsx syncs the selection into the address bar (replaceState, lowercase).
  await expect.poll(() => page.url(), { timeout: 5000 }).toContain('console=eps');
  await expect(page.getByTestId('console-tab-EPS')).toHaveAttribute('aria-selected', 'true');

  // Reload: the deep link must restore the EPS seat.
  await page.reload();
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('console-tab-EPS')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('console-tab-FLIGHT')).toHaveAttribute('aria-selected', 'false');
});

test('header ground-track toggle leaves MCC: workspace unmounts, MCC button loses aria-current', async ({ page }) => {
  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });
  const mccButton = page.getByRole('button', { name: 'Switch to MCC console workspace' });
  await expect(mccButton).toHaveAttribute('aria-current', 'page');

  await page.getByRole('button', { name: 'Switch to ground-track map view' }).click();
  // App swaps the whole main region (viewMode === 'mcc' ? MccWorkspace : WorkspaceGrid),
  // so the workspace and its tab bar are GONE, not merely hidden.
  await expect(page.getByTestId('mcc-workspace')).toHaveCount(0);
  await expect(page.getByTestId('console-tab-EPS')).toHaveCount(0);
  await expect(mccButton).not.toHaveAttribute('aria-current', 'page');
  // Positive control: the ground-track view really took over.
  await expect(page.getByText(/2D ORBITAL GROUND TRACK/i)).toBeVisible({ timeout: 8000 });
});
