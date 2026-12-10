import { test, expect } from './_fixtures';

// Canvas-free route. Verify the real editor, read-only metadata and validator;
// the shared Modal owns role and focus, not the CSS overlay.

test('authoring studio: canonical template loads, flight test reports, legacy DSL is rejected honestly', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  await page.getByRole('button', { name: 'Open tools menu' }).click();
  await page.getByRole('menuitem', { name: 'Open instructor injection panel' }).click();
  const instructor = page.getByRole('region', { name: 'Instructor Injection Deck' });
  await instructor.getByRole('button', { name: 'Author YAML in scenario authoring studio' }).click();

  const dialog = page.getByRole('dialog', { name: 'FDIR Scenario Authoring Studio & YAML Compiler' });
  const editor = dialog.getByRole('textbox', { name: /Edit scenario YAML/ });
  await expect(editor).toHaveValue(/scenario_id: SCN-ADCS-05/);
  const metadata = dialog.getByRole('region', { name: 'Parsed scenario preview' });
  await expect(metadata.getByText('SCN-ADCS-05 / ADCS-RW-005', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Pass \(YAML \+ canonical scenario schema \+ supported fault\)/i)).toBeVisible();

  // Flight test: runs the headless twin (deterministic, maxSimSeconds 240) and
  // reports a verdict with the step count.
  await dialog.getByRole('button', { name: /Flight Test/ }).click();
  await expect(dialog.getByText(/Flight-tested · \d+ steps/i)).toBeVisible({ timeout: 30_000 });

  // ── Negative: legacy DSL must fail honestly, never a false PASS ──
  await editor.fill(
    [
      'scenario_id: SCN-LEGACY-01',
      'code: LEGACY-001',
      'title: "Legacy DSL pack"',
      'subsystem: eps',
      'difficulty: Routine',
      'summary: Legacy checklist dialect.',
      'trigger_time_s: 5',
      'fdir_checklist:',
      '  - "Acknowledge the bus undervolt alarm"',
      'acceptance_criteria:',
      '  - "Bus voltage restored above 26 V"',
    ].join('\n'),
  );
  await expect(
    dialog.getByText(/Legacy DSL — migrate to steps/),
  ).toBeVisible({ timeout: 10000 });
  await expect(dialog.getByText(/Schema Check:/)).toContainText('Legacy DSL');
  // The save path is gated: Compile & Load stays disabled on invalid input.
  await expect(dialog.getByRole('button', { name: /Compile & Load to Simulator/ })).toBeDisabled();

  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});
