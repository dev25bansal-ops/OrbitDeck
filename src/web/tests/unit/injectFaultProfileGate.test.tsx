/**
 * G2 D1-enforcement — the STORE-LEVEL gate on twinStore.injectFault.
 *
 * Four profile-selection bypasses funnel through `twinStore.injectFault`, which
 * had NO profile consult: the instructor deck manual inject (its
 * InstructorControlPanel.tsx:113-119 comment falsely claims a handler refuses —
 * that comment is owned by another agent and is reported, not fixed here), the
 * unconditional boot fault (armStartupFault → RW2_BEARING_DEGRADATION at 1500ms),
 * the multiplayer host receiver (twinStore onHostCommand / onRemoteEffect), and
 * the campaign orchestrator (via the twin compat proxy). The scenario path was
 * already enforced (faultRouting stamps `problem`; handleSelectScenario re-checks
 * and skips the inject), but every other caller went through the unguarded store
 * method. Spec: docs/g2-fault-contribution-spec.md:176-180 (D1-enforcement).
 *
 * This suite pins the chokepoint: the gate sits at the TOP of injectFault, BEFORE
 * transport.injectFault, the activeFaultLedger write, and the journal event —
 * so a refusal leaves ledger, journal and transport untouched and surfaces the
 * named diagnostic as a warning toast. Null selection (setActiveProfile(null))
 * and admitted faults keep today's behavior byte-for-byte, and the boot fault is
 * suppressed when its fault (RW2_BEARING_DEGRADATION) is excluded.
 *
 * Harness: twinStore.test.ts (fake timers, the singleton store, journal/ledger
 * reads via getMissionEventJournal()/twin.getActiveFaults()) + the
 * compile-and-activate profile helper from g2FaultGate.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { twinStore } from '../../src/state/twinStore';
import { setActiveProfile } from '../../src/data/channelResolver';
import { compileSpacecraftProfile } from '../../src/data/spacecraftProfile';

/** Activate a profile admitting exactly `enabled`; assert it compiled clean. */
function activate(enabled: readonly string[]): void {
  const yamlText = `
schemaVersion: 1
id: inject-fault-gate-test
name: Inject Fault Gate Test Spacecraft
channels:
  - id: inject-fault-gate-test-channel
    title: GATE TEST
    unit: ""
    range: { min: 0, max: 1 }
faults:
  enabled: [${enabled.join(', ')}]
`;
  const result = compileSpacecraftProfile(parse(yamlText));
  expect(result.problems, JSON.stringify(result.problems)).toEqual([]);
  expect(result.profile).not.toBeNull();
  setActiveProfile(result.profile);
}

/** Toast roots left by earlier tests in this file — clear between cases. */
function clearToasts(): void {
  document.getElementById('orbitdeck-toast-root')?.remove();
}

beforeEach(() => {
  vi.useFakeTimers();
  twinStore.stopTicker();
  twinStore.disarmStartupFault();
  twinStore.disarmScenarioFault();
  twinStore.clearAllFaults();
  clearToasts();
});

afterEach(() => {
  twinStore.stopTicker();
  twinStore.disarmStartupFault();
  twinStore.disarmScenarioFault();
  twinStore.clearAllFaults();
  setActiveProfile(null);
  clearToasts();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('injectFault profile gate — exclusion refuses before any mutation', () => {
  it('profile excluding BATTERY_* → injectFault leaves ledger/journal/transport untouched and warns', () => {
    activate(['RW2_BEARING_DEGRADATION']);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');

    const journalBefore = twinStore.getMissionEventJournal().length;
    const ledgerBefore = twinStore.twin.getActiveFaults();

    twinStore.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);

    // Transport never received the fault.
    expect(transportSpy).not.toHaveBeenCalled();
    // Ledger unchanged (no phantom fault recorded as applied).
    expect(twinStore.twin.getActiveFaults()).toEqual(ledgerBefore);
    expect(twinStore.twin.getActiveFaults().some((f) => f.type === 'BATTERY_CELL2_THERMAL_RUNAWAY')).toBe(false);
    // Journal untouched — a refusal is not a mutation (no phantom 'inject').
    expect(twinStore.getMissionEventJournal().length).toBe(journalBefore);
    expect(
      twinStore.getMissionEventJournal().some((e) => e.kind === 'inject' && e.faultType === 'BATTERY_CELL2_THERMAL_RUNAWAY'),
    ).toBe(false);
    // Named diagnostic surfaced as a warning toast naming the refused fault.
    const root = document.getElementById('orbitdeck-toast-root');
    expect(root).not.toBeNull();
    const toast = root!.lastElementChild as HTMLElement;
    expect(toast.dataset.toastVariant).toBe('warning');
    expect(toast.textContent).toContain('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(toast.textContent).toContain('not enabled');
    expect(toast.textContent).toContain('Refusing to inject');
  });

  it('an admitted fault still injects (transport + ledger + journal)', () => {
    activate(['RW2_BEARING_DEGRADATION']);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');
    const journalBefore = twinStore.getMissionEventJournal().length;

    twinStore.injectFault('RW2_BEARING_DEGRADATION', 1.5);

    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportSpy).toHaveBeenCalledWith('RW2_BEARING_DEGRADATION', 1.5, {});
    expect(twinStore.twin.getActiveFaults()).toEqual([{ type: 'RW2_BEARING_DEGRADATION', intensity: 1.5 }]);
    const journal = twinStore.getMissionEventJournal();
    expect(journal.length).toBe(journalBefore + 1);
    expect(journal[journal.length - 1]).toMatchObject({
      kind: 'inject',
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1.5,
    });
    // No warning toast on the happy path.
    expect(document.getElementById('orbitdeck-toast-root')?.lastElementChild?.textContent ?? '').not.toContain(
      'not enabled',
    );
  });

  it('excluded fault alias is refused via normalization (BAT_CELL2_THERMAL_RUNAWAY -> BATTERY_CELL2_THERMAL_RUNAWAY)', () => {
    // faultSelectionProblem normalizes first (faultRouting.ts:458 via
    // normalizeFaultType, faultNames.ts:72), so the alias of an excluded
    // canonical fault must be refused under an RW2-only profile.
    activate(['RW2_BEARING_DEGRADATION']);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');

    const journalBefore = twinStore.getMissionEventJournal().length;
    const ledgerBefore = twinStore.twin.getActiveFaults();

    twinStore.injectFault('BAT_CELL2_THERMAL_RUNAWAY', 1.0);

    // Transport never received the fault.
    expect(transportSpy).not.toHaveBeenCalled();
    // Ledger unchanged (no phantom fault recorded as applied).
    expect(twinStore.twin.getActiveFaults()).toEqual(ledgerBefore);
    expect(twinStore.twin.getActiveFaults().some((f) => f.type === 'BAT_CELL2_THERMAL_RUNAWAY')).toBe(false);
    // Journal untouched — a refusal is not a mutation (no phantom 'inject').
    expect(twinStore.getMissionEventJournal().length).toBe(journalBefore);
    expect(
      twinStore.getMissionEventJournal().some((e) => e.kind === 'inject' && e.faultType === 'BAT_CELL2_THERMAL_RUNAWAY'),
    ).toBe(false);
    // Named diagnostic surfaced as a warning toast naming the refused fault.
    const root = document.getElementById('orbitdeck-toast-root');
    expect(root).not.toBeNull();
    const toast = root!.lastElementChild as HTMLElement;
    expect(toast.dataset.toastVariant).toBe('warning');
    expect(toast.textContent).toContain('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(toast.textContent).toContain('not enabled');
    expect(toast.textContent).toContain('Refusing to inject');
  });

  it('admitted fault alias is canonicalized at the chokepoint (FRICTION_RAMP -> RW2_BEARING_DEGRADATION)', () => {
    // FRICTION_RAMP normalizes to the admitted RW2_BEARING_DEGRADATION
    // (faultNames.ts:79), so the gate admits it — and the store canonicalizes
    // at this chokepoint before forwarding, because the engine keys fault
    // state/effects/alarm ids/recovery tails by canonical name only and
    // never normalizes (no normalizeFaultType under src/web/src/sim). The
    // raw alias formerly forwarded here was a silent no-op recorded as
    // applied in ledger/journal. Transport, ledger and journal must all
    // carry the canonical name.
    activate(['RW2_BEARING_DEGRADATION']);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');
    const journalBefore = twinStore.getMissionEventJournal().length;

    twinStore.injectFault('FRICTION_RAMP', 1.5);

    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportSpy).toHaveBeenCalledWith('RW2_BEARING_DEGRADATION', 1.5, {});
    expect(twinStore.twin.getActiveFaults()).toEqual([{ type: 'RW2_BEARING_DEGRADATION', intensity: 1.5 }]);
    const journal = twinStore.getMissionEventJournal();
    expect(journal.length).toBe(journalBefore + 1);
    expect(journal[journal.length - 1]).toMatchObject({
      kind: 'inject',
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1.5,
      label: 'RW2_BEARING_DEGRADATION',
    });
    // No warning toast on the happy path.
    expect(document.getElementById('orbitdeck-toast-root')?.lastElementChild?.textContent ?? '').not.toContain(
      'not enabled',
    );
  });

  it('null selection (setActiveProfile(null)) injects — bundled builds byte-identical', () => {
    setActiveProfile(null);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');
    const journalBefore = twinStore.getMissionEventJournal().length;

    twinStore.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);

    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportSpy).toHaveBeenCalledWith('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0, {});
    expect(twinStore.twin.getActiveFaults()).toEqual([{ type: 'BATTERY_CELL2_THERMAL_RUNAWAY', intensity: 1.0 }]);
    expect(twinStore.getMissionEventJournal().length).toBe(journalBefore + 1);
  });

  it('an unknown fault name is not the profile gate’s business (passes through untouched)', () => {
    // faultSelectionProblem returns null for unknown faults (faultRouting.ts:459);
    // the store must forward it exactly as before (the twin no-ops unsupported
    // strings) rather than inventing a refusal the shared gate does not own.
    activate(['RW2_BEARING_DEGRADATION']);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');

    twinStore.injectFault('TOTALLY_UNKNOWN_FAULT', 1.0);

    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportSpy).toHaveBeenCalledWith('TOTALLY_UNKNOWN_FAULT', 1.0, {});
    expect(twinStore.twin.getActiveFaults()).toEqual([{ type: 'TOTALLY_UNKNOWN_FAULT', intensity: 1.0 }]);
  });

  it('the twin compat proxy funnels through the same gate (campaign orchestrator path)', () => {
    activate(['PROPULSION_OVERPRESSURE']);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');

    twinStore.twin.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);

    expect(transportSpy).not.toHaveBeenCalled();
    expect(twinStore.twin.getActiveFaults()).toEqual([]);
  });
});

describe('injectFault profile gate — the boot fault is suppressed when RW2 is excluded', () => {
  it('armStartupFault does not inject RW2_BEARING_DEGRADATION under a profile that excludes it', async () => {
    activate(['BATTERY_CELL2_THERMAL_RUNAWAY']);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');
    const journalBefore = twinStore.getMissionEventJournal().length;

    twinStore.armStartupFault();
    await vi.advanceTimersByTimeAsync(1600);

    expect(transportSpy).not.toHaveBeenCalled();
    expect(twinStore.twin.getActiveFaults()).toEqual([]);
    expect(
      twinStore.getMissionEventJournal().slice(journalBefore).some((e) => e.kind === 'inject'),
    ).toBe(false);
    // The refusal is still named on screen.
    const root = document.getElementById('orbitdeck-toast-root');
    expect(root?.textContent ?? '').toContain('RW2_BEARING_DEGRADATION');
    expect(root?.textContent ?? '').toContain('not enabled');
  });

  it('armStartupFault still injects RW2 under null selection (bundled resolution)', async () => {
    setActiveProfile(null);
    const transportSpy = vi.spyOn(twinStore.transport, 'injectFault');

    twinStore.armStartupFault();
    await vi.advanceTimersByTimeAsync(1600);

    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportSpy).toHaveBeenCalledWith('RW2_BEARING_DEGRADATION', 1.0, {});
    expect(twinStore.twin.getActiveFaults()).toEqual([{ type: 'RW2_BEARING_DEGRADATION', intensity: 1.0 }]);
  });
});
