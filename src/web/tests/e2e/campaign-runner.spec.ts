import { test, expect } from '@playwright/test';

// Wave-9/D03: PSLV-C59 campaign runner spec — canvas-free via ?view=mcc.
//
// Selectors verified against the live components (2026-09-19):
//  - MissionHeader.tsx:263 — button aria-label="Open PSLV-C59 campaign orchestrator".
//  - ModalLayer.tsx:218 — wraps CampaignRunner in <Modal title="PSLV-C59 Campaign
//    Orchestrator"> (sr-only name).
//  - CampaignRunner.tsx — renders campaign title (from data/pslv-c59.json:
//    "PSLV-C59 Proba-3 Formation Flying — 12-Hour LEOP Rehearsal"), the 10-scenario
//    list (SCN-ADCS-01 "RW-2 Bearing Friction — Separation Tip-Off" first), and a
//    footer that names the source of truth campaigns/pslv-c59.yaml (A11 MINOR-3
//    honest provenance: the runner executes the bundled JSON, parity pinned in CI).
//  - "Complete Current (AAR)" calls completeCurrentScenario → onAAR mounts the
//    After-Action Review modal (AfterActionReviewModal.tsx:78, visible h2
//    "AFTER-ACTION REVIEW (AAR) DEBRIEF") — that modal IS the verdict path.
//
// LOCATOR NOTE: the FEAT-14 <Modal> wrapper is a ZERO-SIZE flow div (the real
// visuals live in each modal's own fixed inset-0 z-50 overlay root), so the
// role="dialog" wrapper itself always measures "hidden" to Playwright. Every
// assertion here scopes to the overlay ROOT via its visible content instead.
//
// DEVIATION vs the brief: the requested honest negative ("unknown scenario id
// shows a warning") is not reachable — the runner exposes NO scenario-id input;
// it always executes the bundled pslv-c59.json. The negative covered instead:
// before Start the footer progress reads 0/10 and Pause is disabled (a stale
// orchestrator state cannot fake progress).

test('campaign runner: renders scenario list, source-of-truth footer, start log, AAR verdict', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.goto('/?view=mcc');
  await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

  // Open the orchestrator from the header; scope to its fixed overlay root
  // (identified by its visible campaign heading text).
  await page.getByRole('button', { name: 'Open PSLV-C59 campaign orchestrator' }).click();
  const runner = page
    .locator('div.fixed.inset-0.z-50')
    .filter({ hasText: 'PSLV-C59 Proba-3 Formation Flying' });
  await expect(runner).toBeVisible({ timeout: 10000 });

  // Campaign header + full scenario list render from the bundled JSON.
  await expect(
    runner.getByText('PSLV-C59 Proba-3 Formation Flying — 12-Hour LEOP Rehearsal'),
  ).toBeVisible();
  await expect(runner.getByText('SCN-ADCS-01').first()).toBeVisible();
  await expect(runner.getByText('RW-2 Bearing Friction — Separation Tip-Off')).toBeVisible();
  await expect(runner.getByText('SCN-EPS-02').first()).toBeVisible();

  // Honest provenance footer names the YAML source of truth.
  await expect(runner.getByText(/campaigns\/pslv-c59\.yaml/)).toBeVisible();

  // Negative (see header DEVIATION): pristine progress, Pause inert before start.
  await expect(runner.getByText('0/10 completed')).toBeVisible();
  const pauseBtn = runner.getByRole('button', { name: /Pause/ });
  await expect(pauseBtn).toBeDisabled();

  // Start the compressed 12h→120s campaign; the log confirms it armed.
  const startBtn = runner.getByRole('button', { name: /Start Campaign/ });
  await expect(startBtn).toBeEnabled();
  await startBtn.click();
  await expect(runner.getByText(/\[Campaign\] Started/)).toBeVisible({ timeout: 10000 });

  // The orchestrator arms scenario #1 on a ≥3 s timer (scheduleNext floor).
  // completeCurrentScenario() BEFORE that fires returns null by contract
  // (no currentScenario yet). Wait for the scenario-1 list row to flip to
  // RUNNING — NOT a /T\+00:00 —/ text match, which the static scenario list
  // satisfies from mount and would race the timer.
  await expect(runner.getByText('RUNNING').first()).toBeVisible({ timeout: 10000 });

  // Complete the current scenario → AAR record mounts the debrief modal
  // (the verdict, identified by its visible h2) and the campaign log prints
  // the scored AAR line.
  await runner.getByRole('button', { name: /Complete Current \(AAR\)/ }).click();
  const aarModal = page
    .locator('div.fixed.inset-0.z-50')
    .filter({ hasText: 'AFTER-ACTION REVIEW (AAR) DEBRIEF' });
  await expect(aarModal).toBeVisible({ timeout: 15000 });
  await expect(runner.getByText(/\[AAR\]/)).toBeVisible({ timeout: 15000 });

  // Dismiss the AAR (Escape — ModalLayer priority stack closes aarRecord first);
  // the campaign modal must remain with the completed scenario scored.
  await page.keyboard.press('Escape');
  await expect(aarModal).toHaveCount(0);
  await expect(runner.getByText(/\[AAR\]/)).toBeVisible();
  await expect(runner.getByText('1/10 completed')).toBeVisible();

  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});
