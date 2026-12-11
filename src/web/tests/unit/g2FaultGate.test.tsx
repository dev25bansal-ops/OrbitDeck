/**
 * G2 D1-enforcement — a profile's `faults.enabled` is ENFORCED at inject time.
 *
 * The spec (`docs/g2-fault-contribution-spec.md` §1.3) records the defect this
 * suite pins: G1 shipped the `faults:` block and its accessor
 * `getActiveFaultSelection()` (`channelResolver.ts`), but the accessor had zero
 * consumers, so a profile could exclude a fault and nothing consulted it at
 * injection. A contributed fault would then be selectable in a profile that
 * explicitly excluded it — a profile format the runtime does not keep.
 *
 * WHAT THIS PROVES
 *   - `resolveScenarioFault` refuses an excluded fault with a NAMED diagnostic
 *     (`problem.code === 'fault/not-selected'`), never a silent drop and never
 *     a `DEFAULT_FALLBACK_FAULT` substitution (the fault in the resolution is
 *     the one that was refused, so the operator reads the right name).
 *   - the refusal covers BOTH branches: an authored `fault_type` and the
 *     library-id / fallback fault.
 *   - null selection (no profile) is today's full set — the gate is a no-op.
 *   - the shipped default profile (all four enabled) changes nothing: every
 *     scenario resolution is identical to the no-profile answer.
 *   - the instructor inject path (MultiplayerRoomModal) offers only admitted
 *     faults and its handler refuses a stale excluded selection.
 *   - the profile's per-fault `faults.defaults` intensity is a FALLBACK, not an
 *     override: a scenario that declares no intensity injects at the profile
 *     default for the resolved fault, and a scenario that declares one always
 *     wins over the profile.
 *
 * WHAT IT DOES NOT PROVE
 *   - The server does not enforce `faults.enabled`; the profile is a web-side
 *     concept and the gateway validates structure only (spec §1.4). A raw socket
 *     client is out of scope here and is documented as such in the spec.
 *   - It does not prove the profile FORMAT is right — that is
 *     `g1SpacecraftProfile.test.ts` / `spacecraftProfileEquivalence.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { ConnectionHandler, ErrorHandler, SessionStateHandler } from '../../src/services/socketService';

// The instructor path renders the real dialog with the gateway mocked (the same
// harness shape as MultiplayerRoomModal.test.tsx): no socket is opened and every
// emit is observed on the mock. Declared BEFORE the component import.
const socket = vi.hoisted(() => ({
  sendInjectAnomaly: vi.fn(),
  sendClearFaults: vi.fn(),
  sendTelecommand: vi.fn(),
  sendHostCommand: vi.fn(),
  createRoom: vi.fn(),
  joinRoom: vi.fn(),
  configureRoomRole: vi.fn(),
  disconnectFromRoom: vi.fn(),
  getRoomConnection: vi.fn(),
  onRoomConnectionChange: vi.fn((cb: ConnectionHandler) => {
    void cb;
    return () => {};
  }),
  onSessionState: vi.fn((cb: SessionStateHandler) => {
    void cb;
    return () => {};
  }),
  onRoomError: vi.fn((cb: ErrorHandler) => {
    void cb;
    return () => {};
  }),
}));
vi.mock('../../src/services/socketService', () => socket);
vi.mock('../../src/state/twinStore', () => ({
  twinStore: {
    startHosting: vi.fn(),
    stopHosting: vi.fn(),
    startFollowing: vi.fn(),
    stopFollowing: vi.fn(),
  },
}));

const { MultiplayerRoomModal } = await import('../../src/components/multiplayer/MultiplayerRoomModal');
const { getActiveFaultSelection, setActiveProfile } = await import('../../src/data/channelResolver');
const { compileSpacecraftProfile } = await import('../../src/data/spacecraftProfile');
const { faultSelectionProblem, resolveScenarioFault, SUPPORTED_FAULT_TYPES } = await import(
  '../../src/scenarios/faultRouting'
);
const { InstructorControlPanel } = await import('../../src/components/instructor/InstructorControlPanel');

/** Activate a profile that admits exactly `enabled`; assert it compiled clean. */
function activate(enabled: readonly string[]): void {
  activateWithDefaults(enabled, {});
}

/** Activate a profile admitting `enabled` with per-fault default intensities. */
function activateWithDefaults(
  enabled: readonly string[],
  defaults: Readonly<Record<string, number>>,
): void {
  const defaultsYaml = Object.entries(defaults)
    .map(([fault, intensity]) => `    ${fault}: ${intensity}`)
    .join('\n');
  const yamlText = `
schemaVersion: 1
id: g2-gate-test
name: G2 Gate Test Spacecraft
channels:
  - id: g2-gate-test-channel
    title: GATE TEST
    unit: ""
    range: { min: 0, max: 1 }
faults:
  enabled: [${enabled.join(', ')}]${defaultsYaml ? `\n  defaults:\n${defaultsYaml}` : ''}
`;
  const result = compileSpacecraftProfile(parse(yamlText));
  expect(result.problems, JSON.stringify(result.problems)).toEqual([]);
  expect(result.profile).not.toBeNull();
  setActiveProfile(result.profile);
}

afterEach(() => {
  setActiveProfile(null);
  vi.clearAllMocks();
});

describe('G2 gate — resolveScenarioFault refuses a fault the active profile excludes', () => {
  it('refuses an AUTHORED fault with a named diagnostic', () => {
    activate(['RW2_BEARING_DEGRADATION']);
    const r = resolveScenarioFault({ id: 'SCN-X', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY' });

    expect(r.problem?.code).toBe('fault/not-selected');
    // The refused fault is NAMED — not swapped for DEFAULT_FALLBACK_FAULT.
    expect(r.problem?.fault).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(r.fault).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(r.problem?.enabled).toEqual(['RW2_BEARING_DEGRADATION']);
    expect(r.problem?.message).toContain('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(r.problem?.message).toContain('not enabled');
  });

  it('admits an authored fault the profile enables (no problem on the happy path)', () => {
    activate(['RW2_BEARING_DEGRADATION']);
    const r = resolveScenarioFault({ id: 'SCN-X', faultType: 'RW2_BEARING_DEGRADATION' });
    expect(r.problem).toBeUndefined();
    expect(r.fault).toBe('RW2_BEARING_DEGRADATION');
    expect(r.usedAuthoredFault).toBe(true);
  });

  it('refuses the LIBRARY-MAPPED fault too, not just an authored one', () => {
    // SCN-EPS-02's hardcoded fault is BATTERY_CELL2_THERMAL_RUNAWAY with no
    // authored faultType; the profile governs the spacecraft, so this branch is
    // gated as well.
    activate(['RW2_BEARING_DEGRADATION']);
    const r = resolveScenarioFault({ id: 'SCN-EPS-02' });
    expect(r.problem?.code).toBe('fault/not-selected');
    expect(r.problem?.fault).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(r.usedAuthoredFault).toBe(false);
  });

  it('refuses the DEFAULT FALLBACK fault when the profile excludes it', () => {
    activate(['PROPULSION_OVERPRESSURE']);
    const r = resolveScenarioFault({ id: 'SCN-unknown-id' });
    expect(r.problem?.code).toBe('fault/not-selected');
    expect(r.problem?.fault).toBe('RW2_BEARING_DEGRADATION');
  });

  it('does not invent a problem for an unsupported declaration (separate diagnostic)', () => {
    // The profile admits the PROPULSION fault and NOT the RW-2 fallback, so the
    // unsupported declaration still resolves to the fallback and the gate reports
    // that fallback — the two diagnostics stay distinguishable and never collapse
    // into one another.
    activate(['PROPULSION_OVERPRESSURE']);
    const r = resolveScenarioFault({ id: 'SCN-X', faultType: 'sensor_noise_injection' });
    expect(r.declaredFaultType).toBe('sensor_noise_injection');
    expect(r.problem?.fault).toBe('RW2_BEARING_DEGRADATION');
    expect(r.problem?.message).not.toContain('not supported');
  });

  it('keeps the parameter contract bound even on a refused resolution', () => {
    activate(['RW2_BEARING_DEGRADATION']);
    const r = resolveScenarioFault({
      id: 'SCN-X',
      faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY',
      injectParams: { terminal_temperature_c: 60, not_a_battery_key: 1 },
    });
    expect(r.injectParams).toEqual({ terminal_temperature_c: 60 });
  });
});

describe('G2 gate — profile fault defaults are a fallback, scenario intensity always wins', () => {
  it('injects at the profile default when the scenario declares no intensity', () => {
    activateWithDefaults(['BATTERY_CELL2_THERMAL_RUNAWAY'], { BATTERY_CELL2_THERMAL_RUNAWAY: 1.6 });
    const r = resolveScenarioFault({ id: 'SCN-X', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY' });
    expect(r.problem).toBeUndefined();
    expect(r.intensity).toBe(1.6);
  });

  it('lets an explicit scenario intensity override the profile default', () => {
    activateWithDefaults(['BATTERY_CELL2_THERMAL_RUNAWAY'], { BATTERY_CELL2_THERMAL_RUNAWAY: 1.6 });
    const r = resolveScenarioFault({
      id: 'SCN-X',
      faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY',
      injectParams: { intensity: 0.4 },
    });
    expect(r.intensity).toBe(0.4);
  });

  it('sanitizes a present-but-invalid scenario intensity to the neutral 1.0 — declared still beats the profile default', () => {
    // Presence is the precedence key, not validity: a scenario that spoke
    // (even unintelligibly) keeps the documented legacy sanitize outcome
    // rather than silently inheriting the profile's severity.
    activateWithDefaults(['BATTERY_CELL2_THERMAL_RUNAWAY'], { BATTERY_CELL2_THERMAL_RUNAWAY: 1.6 });
    const r = resolveScenarioFault({
      id: 'SCN-X',
      faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY',
      injectParams: { intensity: -1 },
    });
    expect(r.intensity).toBe(1.0);
  });

  it('falls back to the neutral 1.0 when the profile declares no default for the fault', () => {
    activateWithDefaults(['BATTERY_CELL2_THERMAL_RUNAWAY'], { RW2_BEARING_DEGRADATION: 1.8 });
    const r = resolveScenarioFault({ id: 'SCN-X', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY' });
    expect(r.intensity).toBe(1.0);
  });

  it('applies the profile default through the library/fallback branch too — for the RESOLVED fault', () => {
    // SCN-EPS-02 maps to BATTERY_CELL2_THERMAL_RUNAWAY with no authored faultType;
    // the default keyed on the resolved fault applies, exactly as the
    // authored branch does.
    activateWithDefaults(['BATTERY_CELL2_THERMAL_RUNAWAY'], { BATTERY_CELL2_THERMAL_RUNAWAY: 1.3 });
    const r = resolveScenarioFault({ id: 'SCN-EPS-02' });
    expect(r.usedAuthoredFault).toBe(false);
    expect(r.fault).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(r.intensity).toBe(1.3);
  });

  it('honors an explicit intensity carried on the library branch over the profile default', () => {
    // Legacy shape: injectParams present, faultType absent. The branch used to
    // hardcode 1.0 and drop the carried intensity; explicit still wins.
    activateWithDefaults(['BATTERY_CELL2_THERMAL_RUNAWAY'], { BATTERY_CELL2_THERMAL_RUNAWAY: 1.3 });
    const r = resolveScenarioFault({ id: 'SCN-EPS-02', injectParams: { intensity: 0.7 } });
    expect(r.intensity).toBe(0.7);
  });

  it('still answers the profile default on a REFUSED resolution, so the named diagnostic carries the would-be severity', () => {
    activateWithDefaults(['RW2_BEARING_DEGRADATION'], { BATTERY_CELL2_THERMAL_RUNAWAY: 1.9 });
    const r = resolveScenarioFault({ id: 'SCN-X', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY' });
    expect(r.problem?.code).toBe('fault/not-selected');
    expect(r.intensity).toBe(1.9);
  });
});

describe('G2 gate — null selection is today’s full fault set (no-op)', () => {
  it('refuses nothing when no profile is active', () => {
    expect(getActiveFaultSelection()).toBeNull();
    for (const fault of SUPPORTED_FAULT_TYPES) {
      const r = resolveScenarioFault({ id: 'SCN-X', faultType: fault });
      expect(r.problem, `${fault} must not be refused under bundled resolution`).toBeUndefined();
      expect(r.fault).toBe(fault);
    }
  });

  it('faultSelectionProblem answers null under bundled resolution', () => {
    for (const fault of SUPPORTED_FAULT_TYPES) {
      expect(faultSelectionProblem(fault)).toBeNull();
    }
    expect(faultSelectionProblem('not-a-fault')).toBeNull();
  });
});

describe('G2 gate — the shipped default profile enables all four, so nothing changes', () => {
  /** The real bundled profile, read from disk — not a fixture. */
  const defaultYamlPath = resolve(process.cwd(), 'public/profiles/default.yaml');

  it('default.yaml enables every supported fault', () => {
    const result = compileSpacecraftProfile(parse(readFileSync(defaultYamlPath, 'utf8')));
    expect(result.problems).toEqual([]);
    expect(result.profile?.faults.enabled.slice().sort()).toEqual([...SUPPORTED_FAULT_TYPES].sort());
  });

  it('every scenario resolution is identical with the default profile active', () => {
    const cases: Array<{ id: string; faultType?: string }> = [
      ...SUPPORTED_FAULT_TYPES.map((f) => ({ id: 'SCN-X', faultType: f })),
      ...['SCN-ADCS-01', 'SCN-EPS-02', 'SCN-ADCS-03', 'SCN-PROP-04', 'SCN-unknown-id'].map((id) => ({ id })),
      { id: 'SCN-X', faultType: 'sensor_noise_injection' },
    ];

    // Bundled (no profile) answers first…
    setActiveProfile(null);
    const baseline = cases.map((c) => resolveScenarioFault(c));

    // …then the shipped default profile active.
    const compiled = compileSpacecraftProfile(parse(readFileSync(defaultYamlPath, 'utf8')));
    expect(compiled.problems).toEqual([]);
    setActiveProfile(compiled.profile);

    const withDefault = cases.map((c) => resolveScenarioFault(c));
    expect(withDefault).toEqual(baseline);
    for (const r of withDefault) expect(r.problem).toBeUndefined();
  });
});

/**
 * The instructor inject path — REMOTE FAULT INJECTION in the room dialog.
 *
 * Harness shape copied from MultiplayerRoomModal.w59.test.tsx: role is a button,
 * CONNECT AS → JOIN ROOM → the joined view, and the gateway's `connected` mirror
 * is driven through the captured `onRoomConnectionChange` listener. The unmount
 * cleanup runs `twinStore.stopHosting()` (mocked above), so each render is
 * explicitly unmounted via RTL's automatic cleanup.
 */
describe('G2 gate — the instructor inject path', () => {
  // Captured listeners, exactly like the sibling suite's socket mock.
  const connectionListeners = new Set<ConnectionHandler>();
  const sessionListeners = new Set<SessionStateHandler>();
  const errorListeners = new Set<ErrorHandler>();

  // The module-level `vi.mock` above returns plain fns; the sibling suite wires
  // listener capture at declaration time. Re-wire here before each render.
  beforeEach(() => {
    socket.onRoomConnectionChange.mockImplementation((cb: ConnectionHandler) => {
      connectionListeners.add(cb);
      return () => connectionListeners.delete(cb);
    });
    socket.onSessionState.mockImplementation((cb: SessionStateHandler) => {
      sessionListeners.add(cb);
      return () => sessionListeners.delete(cb);
    });
    socket.onRoomError.mockImplementation((cb: ErrorHandler) => {
      errorListeners.add(cb);
      return () => errorListeners.delete(cb);
    });
    socket.getRoomConnection.mockResolvedValue(undefined);
    socket.joinRoom.mockResolvedValue(undefined);
  });
  afterEach(() => {
    connectionListeners.clear();
    sessionListeners.clear();
    errorListeners.clear();
  });

  /** setup → connected → joined with the gateway link LIVE. */
  async function joinWithLiveLink(): Promise<void> {
    render(<MultiplayerRoomModal onClose={() => undefined} />);
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /^INSTRUCTOR$/i }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /CONNECT AS/ }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /^JOIN ROOM$/i }));
    });
    for (const l of [...connectionListeners]) l(true);
    await act(async () => {});
  }

  it('offers only the faults the active profile admits, and emits an admitted one', async () => {
    activate(['RW2_BEARING_DEGRADATION']);
    await joinWithLiveLink();

    const picker = screen.getByLabelText(/remote fault type to inject/i) as HTMLSelectElement;
    expect(Array.from(picker.options).map((o) => o.value)).toEqual(['RW2_BEARING_DEGRADATION']);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^INJECT$/i }));
    });
    expect(socket.sendInjectAnomaly).toHaveBeenCalledWith('room-demo-1', 'RW2_BEARING_DEGRADATION', 1);
  });

  it('offers all four and emits unchanged under bundled resolution (no profile)', async () => {
    setActiveProfile(null);
    await joinWithLiveLink();

    const picker = screen.getByLabelText(/remote fault type to inject/i) as HTMLSelectElement;
    expect(Array.from(picker.options).map((o) => o.value)).toEqual([...SUPPORTED_FAULT_TYPES]);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^INJECT$/i }));
    });
    expect(socket.sendInjectAnomaly).toHaveBeenCalledWith('room-demo-1', SUPPORTED_FAULT_TYPES[0], 1);
  });

  it('never emits an excluded fault even when the selection predates the profile', async () => {
    // No profile: the picker starts on RW2_BEARING_DEGRADATION (SUPPORTED_FAULT_TYPES[0]).
    setActiveProfile(null);
    await joinWithLiveLink();
    expect((screen.getByLabelText(/remote fault type to inject/i) as HTMLSelectElement).value).toBe(
      SUPPORTED_FAULT_TYPES[0]
    );

    // A profile activates that excludes the current selection. The handler gate is
    // what closes the residual gap (a stale event / a future caller), so assert it
    // through the same contract function the handler uses…
    activate(['BATTERY_CELL2_THERMAL_RUNAWAY']);
    expect(faultSelectionProblem(SUPPORTED_FAULT_TYPES[0])?.code).toBe('fault/not-selected');
    expect(faultSelectionProblem('BATTERY_CELL2_THERMAL_RUNAWAY')).toBeNull();

    // …and prove the observable: clicking INJECT can only ever emit an ADMITTED
    // fault. Under this profile that means the excluded one never reaches the wire.
    socket.sendInjectAnomaly.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^INJECT$/i }));
    });
    for (const call of socket.sendInjectAnomaly.mock.calls) {
      expect(call[1]).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    }
  });
});

/**
 * Subscriptions: a profile settling AFTER a panel mounted must reach it.
 *
 * At boot the app renders with the bundled catalog and swaps the profile in
 * when the fetch settles (`main.tsx` ProfileGate). Both fault pickers read
 * `getActiveFaultSelection()` at render, so without `useSyncExternalStore`
 * a mounted panel kept the pre-profile fault list (and, for the deck, the
 * neutral slider default) forever. These two pins flip the profile under a
 * MOUNTED panel — no remount, no unrelated re-render — and read the result.
 */
describe('G2 gate — a profile settling under a mounted panel refreshes it', () => {
  it('MultiplayerRoomModal: the picker follows a profile activated after mount', async () => {
    setActiveProfile(null);
    await (async () => {
      const connectionListeners = new Set<ConnectionHandler>();
      socket.onRoomConnectionChange.mockImplementation((cb: ConnectionHandler) => {
        connectionListeners.add(cb);
        return () => connectionListeners.delete(cb);
      });
      socket.getRoomConnection.mockResolvedValue(undefined);
      socket.joinRoom.mockResolvedValue(undefined);

      render(<MultiplayerRoomModal onClose={() => undefined} />);
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: /^INSTRUCTOR$/i }));
      });
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: /CONNECT AS/ }));
      });
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: /^JOIN ROOM$/i }));
      });
      for (const l of [...connectionListeners]) l(true);
      await act(async () => {});

      // Bundled resolution first: the full seven-fault picker.
      const picker = screen.getByLabelText(/remote fault type to inject/i) as HTMLSelectElement;
      expect(Array.from(picker.options).map((o) => o.value)).toEqual([...SUPPORTED_FAULT_TYPES]);

      // The profile settles under the mounted modal — no remount, no props change.
      act(() => {
        activateWithDefaults(['COMMS_LINK_LOSS'], {});
      });

      expect(Array.from(picker.options).map((o) => o.value)).toEqual(['COMMS_LINK_LOSS']);
      expect(picker.value).toBe('COMMS_LINK_LOSS');
    })();
  });

  it('InstructorControlPanel: the slider default follows the profile, a manual edit is never clobbered', async () => {
    const { default: React } = await import('react');
    const onInjectManualFault = vi.fn();
    const scenario = {
      id: 'SCN-X',
      code: 'TEST-001',
      title: 'Gate Test',
      subsystem: 'eps',
      difficulty: 'Critical',
      summary: 'surface',
      historicalAnalog: '',
      triggerTimeSeconds: 0,
      steps: [],
      successCriteria: [],
      recommendedTelemetryLookups: [],
    } as never;

    const view = (
      <InstructorControlPanel
        scenarios={[scenario]}
        activeScenario={scenario}
        onSelectScenario={vi.fn()}
        onInjectManualFault={onInjectManualFault}
        onClearAllFaults={vi.fn()}
      />
    );
    void React;
    render(view);

    const slider = screen.getByLabelText(/severity/i) as HTMLInputElement;
    const output = slider.closest('div')?.parentElement?.querySelector('output') as HTMLOutputElement | null;
    // Bundled resolution: neutral default.
    expect(Number(slider.value)).toBe(1.0);

    // The profile settles under the mounted deck: the slider (untouched)
    // follows the per-fault default for the first offered fault.
    act(() => {
      activateWithDefaults(['BATTERY_CELL2_THERMAL_RUNAWAY'], { BATTERY_CELL2_THERMAL_RUNAWAY: 1.6 });
    });
    expect(Number(slider.value)).toBe(1.6);
    expect(output?.textContent).toBe('1.6x');

    // A manual edit is the instructor's own choice: a later profile event
    // moves the DEFAULT behind the slider, never the slider itself.
    await act(async () => {
      fireEvent.change(slider, { target: { value: '0.5' } });
    });
    expect(Number(slider.value)).toBe(0.5);
    act(() => {
      activateWithDefaults(['BATTERY_CELL2_THERMAL_RUNAWAY'], { BATTERY_CELL2_THERMAL_RUNAWAY: 1.9 });
    });
    expect(Number(slider.value)).toBe(0.5);
  });
});
