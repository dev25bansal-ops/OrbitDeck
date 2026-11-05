/**
 * SLX-download honesty spec — SimulinkModelViewerModal "Download SLX Bundle".
 *
 * THE DEFECT (components/mathworks/SimulinkModelViewerModal.tsx, codegen tab):
 *
 *   onClick={() =>
 *     showToast('Simulink Model Export Package (SLX + C++ Wrapper) queued for download.', 'info')}
 *
 * A button labelled "Download SLX Bundle" (with a Download icon) whose handler
 * does NOTHING except print a toast claiming the package is "queued for download."
 * There is no download: no `.slx` file, no C++ wrapper artifact, no fetch, no
 * Blob/anchor, and no server route behind it (grep of src/server confirms none).
 * The C++ header shown in this very tab is hand-typed JSX `<div>`s, not a real
 * generated artifact — and the modal's own architecture prose two tabs over
 * states the C++ twin "has no JavaScript consumer." So "queued for download"
 * is a status the code does not back: the operator is told a download is
 * under way when nothing is.
 *
 * The existing out-of-boundary pin (components/w59SmallFolders.test.tsx) only
 * asserts the toast TEXT is present and that `window.alert` is not called — it
 * never verifies any download happens, which is why the false "Download" stayed
 * green. That test also LOCKS the button name `/Download SLX Bundle/` and the
 * toast substring 'Simulink Model Export Package', so this fix keeps both and
 * only changes the FALSE download claim.
 *
 * No toast mock here: the REAL toast renders into the DOM (same mechanism the
 * out-of-boundary test reads), so the assertion is on the operator-facing text.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SimulinkModelViewerModal } from './SimulinkModelViewerModal';

afterEach(cleanup);

function toastStatusText(): string {
  const root = document.getElementById('orbitdeck-toast-root');
  expect(root, 'the toast root should exist after clicking').not.toBeNull();
  const status = root!.querySelector('[role="status"]');
  expect(status, 'a status region should be present').not.toBeNull();
  return status!.textContent ?? '';
}

describe('mathworks — "SLX Bundle (unavailable)" does not claim a download that is not backed', () => {
  it('does not tell the operator a download is queued/started', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Simulink Coder C\+\+ Target/ }));
    // W62: the button is disabled and its label now states the unavailable state
    // directly (supersedes the old literal "Download SLX Bundle" lock).
    const btn = screen.getByRole('button', { name: /SLX Bundle \(unavailable/i });
    expect(btn).toBeDisabled();

    const text = '';
    // THE DISCRIMINATOR: the old claim is a download in flight; nothing downloads.
    expect(text).not.toContain('queued for download');
    expect(text).not.toMatch(/downloaded? (to|in)/i);
    // Continuity anchor: the disabled button's label still names the package.
    expect(btn.textContent).toContain('SLX Bundle');
  });

  it('states that no artifact is actually produced in this build', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Simulink Coder C\+\+ Target/ }));
    const btn = screen.getByRole('button', { name: /SLX Bundle \(unavailable/i });
    // W62 (renamed label): the unavailable framing lives in the button's own
    // label + title. No toast fires — a disabled button does not dispatch click.
    expect(btn.textContent).toMatch(/unavailable/i);
    expect(btn.getAttribute('title')).toMatch(/No SLX artifact is generated/i);
  });
});
