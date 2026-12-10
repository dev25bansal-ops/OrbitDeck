/**
 * Adoption section routing — the ?section= life cycle (N4) and the FMECA door's
 * deterministic next step (N1).
 *
 * WHY THIS FILE EXISTS. The adoption guide is the buyer-facing evaluation
 * surface, and `?section=` is its only routing state. Two defects shipped:
 *
 *  N4 (2026-12-02): AdoptionWorkspace writes `?section=` on every rail click
 *      and reads it on mount, but NOTHING ever cleared it when the visitor
 *      left the adopt view. Walk: open the limits register → navigate away →
 *      back to `?view=adopt` → the stale `section=__limits__` still decides
 *      where you land, so re-entry opens the register instead of the guide's
 *      first section.
 *
 *  N1 (2026-12-02): the FMECA modal's "Open the adoption guide" action only
 *      called ctx.onNavigateView('adopt') — type-correct, but the workspace
 *      then resolved the STICKY ?section= on mount, so the visitor who had
 *      just mapped their FMECA landed on whatever section was last open
 *      (possibly the limits register), not the guide's FMECA-mapping entry.
 *      Fixed at the door: it writes ?view=adopt&section=fmeca-to-scenario
 *      before switching views.
 *
 * The deep-link contract stays intact throughout: a FRESH
 * ?view=adopt&section=<slug> (or __limits__) still opens that surface — the
 * two "pin kept green" cases below hold before and after the fix.
 *
 * House rules: App is imported for its two exported URL helpers only (never
 * mounted); the heavy twin graph is vi.mocked with the same stubs the layout
 * suites use. jsdom gives every test the same URL, so it is set per case.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';
import React from 'react';
import { AdoptionWorkspace } from './AdoptionWorkspace';
import { ADOPTION_SECTIONS } from '../../data/adoption/adoptionRegistry';
import { clearSectionParam } from '../../App';
import { FMECA_ADOPTION_SECTION, setAdoptionSectionForFmeca } from '../layout/modalRegistry';
import { ModalLayer } from '../layout/ModalLayer';
import type { ModalCtx } from '../layout/modalRegistry';
import { openModalId, useModalStore } from '../../state/modalStore';

// The App / ModalLayer graphs pull the twin store and each modal's lazy chunk
// at import time; the same stubs the layout suites use keep this suite on the
// routing behaviour instead of the worker/transport furniture.
vi.mock('../../state/twinStore', () => ({
  twinStore: { transport: { onSnapshot: () => () => {} } },
}));
vi.mock('../instructor/InstructorControlPanel', () => ({
  InstructorControlPanel: () => null,
}));
vi.mock('../commercial/PricingModal', () => ({
  PricingModal: () => null,
}));

/** jsdom gives every test the same URL; set it explicitly per case. */
function setUrl(search: string): void {
  window.history.replaceState(null, '', `/${search}`);
}

beforeEach(() => {
  setUrl('');
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
});

afterEach(() => {
  cleanup();
  setUrl('');
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
});

// ─── N4 · leaving the adopt view clears the section deep link ─────────────────
describe('N4 · ?section= does not outlive the adopt view', () => {
  it('clearSectionParam removes only `section` and preserves every other param', () => {
    // THE DEFECT THIS PINS: App's URL-sync round-trips `view` and `console`
    // but never `section`, so the param survived every departure from adopt.
    // Pre-fix this test does not compile: App.tsx exports no clearSectionParam.
    setUrl('?view=mcc&section=__limits__&perf=1');
    clearSectionParam();
    const params = new URLSearchParams(window.location.search);
    expect(params.get('section')).toBeNull();
    // Same round-trip discipline as App's view sync: everything else stays.
    expect(params.get('view')).toBe('mcc');
    expect(params.get('perf')).toBe('1');
    // Idempotent: a second call is a no-op, not a malformed URL.
    clearSectionParam();
    expect(window.location.search).toBe('?view=mcc&perf=1');
  });

  it('clearSectionParam is a no-op when no section is present', () => {
    setUrl('?view=adopt');
    clearSectionParam();
    expect(window.location.search).toBe('?view=adopt');
  });

  it('the leave path is what removes it: after clearing, re-entry opens the default first section', () => {
    // The user walk from the finding: open limits → leave → come back.
    setUrl('?view=adopt&section=__limits__');
    render(<AdoptionWorkspace />);
    // The register is open (the sticky param is in force).
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Limits register');

    // Leave the view: App's URL-sync runs clearSectionParam before writing the
    // new ?view= (the same helper call sits at the top of that effect).
    clearSectionParam();
    cleanup();

    // Come back with the URL App's sync left behind: ?view=adopt and no section.
    setUrl('?view=adopt');
    render(<AdoptionWorkspace />);
    const first = ADOPTION_SECTIONS[0];
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(first.title);
  });

  it('a fresh ?view=adopt&section= deep link still opens that section (pin kept green)', () => {
    setUrl('?view=adopt&section=licensing-costs');
    render(<AdoptionWorkspace />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      ADOPTION_SECTIONS.find((s) => s.slug === 'licensing-costs')?.title,
    );
  });

  it('a fresh ?view=adopt&section=__limits__ opens the limits register (pin kept green)', async () => {
    setUrl('?view=adopt&section=__limits__');
    render(<AdoptionWorkspace />);
    // The register renders under its own header; its body arrives through the
    // lazy limits chunk.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Limits register');
    expect(
      await screen.findByText(/Most real anomalies will not map onto seven faults/i, {}, { timeout: 5000 }),
    ).toBeDefined();
  });
});

// ─── N1 · the FMECA door lands on a deterministic section ────────────────────
describe('N1 · the FMECA door opens the guide at its FMECA entry, never a stale section', () => {
  it('the registry really has the FMECA entry the door targets', () => {
    // If this slug is renamed, the door has nowhere deterministic to land and
    // this suite — not a live visitor — must find out.
    expect(ADOPTION_SECTIONS.some((s) => s.slug === FMECA_ADOPTION_SECTION)).toBe(true);
  });

  it('the door writes ?view=adopt&section=fmeca-to-scenario over a stale section', () => {
    // The visitor's previous visit left the limits register in the URL.
    setUrl('?view=adopt&section=__limits__');
    // The door's URL write, immediately before ctx.onNavigateView('adopt').
    setAdoptionSectionForFmeca();

    const params = new URLSearchParams(window.location.search);
    expect(params.get('view')).toBe('adopt');
    expect(params.get('section')).toBe('fmeca-to-scenario');

    // And the workspace a fresh mount resolves FROM THAT URL opens the FMECA
    // entry, not the stale limits register. (Pre-fix: section=__limits__
    // survives and the h1 section header never renders — this fails.)
    render(<AdoptionWorkspace />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      ADOPTION_SECTIONS.find((s) => s.slug === 'fmeca-to-scenario')?.title,
    );
  });

  it('a live-mounted workspace follows the door too (popstate sync, no remount)', () => {
    // The visitor opened the guide, read the limits register, then opened the
    // FMECA modal from the guide's own button. The workspace stays mounted;
    // the door's replaceState alone would never reach it — the workspace
    // re-reads ?section= on popstate, which the door dispatches.
    setUrl('?view=adopt&section=__limits__');
    render(<AdoptionWorkspace />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Limits register'); // limits open

    // The door's action, with the workspace alive. The door dispatches a
    // popstate; act() lets React flush the workspace's state update.
    act(() => setAdoptionSectionForFmeca());

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      ADOPTION_SECTIONS.find((s) => s.slug === 'fmeca-to-scenario')?.title,
    );
  });

  it('the REAL FMECA modal wiring performs the write before routing views', async () => {    // The integration shape: registry def open -> modal CTA clicked -> URL
    // carries the deterministic section AND the view switch is requested.
    setUrl('?view=adopt&section=__limits__');
    openModalId('fmeca');
    const onNavigateView = vi.fn();
    render(<ModalLayer ctx={{ aarRecord: null, clearAarRecord: vi.fn(), onNavigateView } as unknown as ModalCtx} />);

    // EXPLICIT BUDGET: FmecaMappingModal is React.lazy; cold imports have
    // exceeded RTL's 1 s default in this repo before (modalLayerRegistry suite).
    const box = await screen.findByLabelText(/your failure modes/i, {}, { timeout: 5000 });
    fireEvent.change(box, { target: { value: 'Reaction wheel bearing friction' } });
    fireEvent.click(screen.getByRole('button', { name: /map my fmeca/i }));

    const link = await screen.findByRole('button', { name: /open the adoption guide/i }, { timeout: 5000 });
    fireEvent.click(link);

    expect(onNavigateView).toHaveBeenCalledWith('adopt');
    // The stale limits param was overwritten at the door, not inherited.
    expect(new URLSearchParams(window.location.search).get('section')).toBe('fmeca-to-scenario');
    // And the modal closed behind it, or the visitor lands on a route they cannot see.
    expect(useModalStore.getState().open.fmeca).toBeUndefined();
  });
});
