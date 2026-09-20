import { test, expect } from '@playwright/test';

// Wave-9/D03: FDIR Scenario Authoring Studio spec — canvas-free via ?view=mcc.
//
// Selectors verified against the live components (2026-09-19):
//  - MissionHeader.tsx:302 — "Instructor" button (aria-label="Open instructor
//    injection panel", aria-pressed) → InstructorControlPanel (ModalLayer.tsx:226,
//    fixed side panel) → "Author YAML" button → setShowAuthoring(true).
//  - ModalLayer.tsx:148 — <Modal title="FDIR Scenario Authoring Studio & YAML
//    Compiler"> wraps ScenarioAuthoringModal → role="dialog" with that name.
//  - ScenarioAuthoringModal.tsx — the default template is the CANONICAL DSL
//    (scenario_id SCN-ADCS-05, A11 MAJOR-2); the footer "Schema Check:" line
//    shows PASS with the canonical validator text; the "Flight Test" button
//    runs the headless twin and reports "✓ FLIGHT-TESTED · N steps"; the
//    "Compile & Load to Simulator" button is disabled while invalid.
//
// No testids exist inside the modal — assertions use visible text/roles per
// the brief. LOCATOR NOTE: the FEAT-14 <Modal> wrapper is a ZERO-SIZE flow div
// (the real visuals live in the modal's own fixed inset-0 z-50 overlay root),
// so the role="dialog" wrapper itself always measures "hidden" to Playwright;
// the spec scopes to the overlay root via its visible heading instead. The
// legacy-DSL negative is asserted on the footer error text (honest error, no
// false PASS) plus the disabled save button.

test('authoring studio: canonical template loads, flight test reports, legacy DSL is rejected honestly', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  // Instructor panel → Author YAML.
  await page.getByRole('button', { name: 'Open instructor injection panel' }).click();
  await expect(page.getByText('INSTRUCTOR INJECTION DECK')).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: /Author YAML/ }).click();

  const dialog = page
    .locator('div.fixed.inset-0.z-50')
    .filter({ hasText: 'FDIR SCENARIO AUTHORING STUDIO & YAML COMPILER' });
  await expect(dialog).toBeVisible({ timeout: 10000 });

  // Default template = canonical DSL: SCN-ADCS-05 mirrored into the metadata
  // form (read-only input) and present in the YAML editor textarea. The modal
  // renders 5 read-only inputs + a read-only summary textarea + the editable
  // YAML textarea — role=textbox would hit the TITLE input, so the editor is
  // scoped as the LAST textarea (the summary box precedes it).
  const idInput = dialog.getByRole('textbox').first(); // "Scenario ID / Code" field
  await expect(idInput).toHaveValue('SCN-ADCS-05 / ADCS-RW-005');
  await expect(
    dialog.locator('textarea').last(), // the editable YAML editor
  ).toContainText('scenario_id: SCN-ADCS-05');
  await expect(dialog.getByText('Canonical DSL')).toBeVisible();

  // Footer schema check: PASS on the canonical validator text (no false PASS —
  // the string names the shared schema + supported-fault gate).
  await expect(
    dialog.getByText(/PASS \(YAML \+ canonical scenario schema \+ supported fault\)/),
  ).toBeVisible();

  // Flight test: runs the headless twin (deterministic, maxSimSeconds 240) and
  // reports a verdict with the step count.
  await dialog.getByRole('button', { name: /Flight Test/ }).click();
  await expect(dialog.getByText(/FLIGHT-TESTED/)).toBeVisible({ timeout: 30000 });
  await expect(dialog.getByText(/FLIGHT-TESTED · \d+ steps/)).toBeVisible();

  // ── Negative: legacy DSL must fail honestly, never a false PASS ──
  const editor = dialog.locator('textarea').nth(1); // right column YAML editor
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
