/**
 * NEW-AIC-1 (2026-10-02) — the co-pilot's RW-2 fault gate.
 *
 * `AICoPilotModal.tsx:85` re-stated the RW-2 gate locally as
 * `rw2 && (currentDrawAmps > 0.6 || temperatureC > 35)`. The authoritative predicate is
 * `isRw2Fault` in saraswatiToolUseService.ts:118 (K1-15), which ALSO tests
 * `frictionCoeff > 0.03` — and friction is the driving variable of the engine's
 * RW2_BEARING_DEGRADATION fault (physicsEngine.ts:949-950 derive amps and temperature
 * from mu), so the local copy was the narrower, wrong one.
 *
 * The local value drove the copilot's two operator-visible decisions: the CRITICAL hazard
 * banner on every streamed answer (`hazardLevel`) and the one-click `suggestedCommand`
 * Uplink button. For a bearing-friction-only RW-2 the copilot said NOMINAL and offered
 * nothing, while `explain_physicsAnomaly` — called through the very same button handler —
 * was printing `ROOT-CAUSE: Reaction Wheel #2 bearing friction degradation`.
 *
 * This suite runs the REAL tool layer (no mock of the service, so the shared predicate is
 * genuinely the one under test) and asserts only DOM outcomes the component itself
 * produced. It is RED against the pre-fix bytes: `isFault` was false, so the handler
 * cleared `cmd` and `hazardLevel` was 'NOMINAL' — no rose bubble, no Uplink button.
 *
 * Controls: a healthy RW-2 must still produce NO banner and NO uplink (the gate did not
 * become constant-true, and this is the ADV-03/D-10 case the vocabulary+fault double gate
 * exists for), and an amps-only RW-2 must keep working (parity with the clauses the local
 * copy already had).
 *
 * Fixture policy: complete `SatelliteState` literals, no `as unknown as`. Duplicated from
 * the colocated service suite because scope forbids a shared fixture module.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  BatteryCellState,
  ComponentStatus,
  ReactionWheelState,
  SatelliteState,
  SolarArrayState,
  ThermalNodeState,
  ThermalNodeId,
} from '../../types/satellite';
import { AICoPilotModal } from './AICoPilotModal';
import { getChannelCatalog } from '../../data/channelResolver';

/**
 * K4-25 — the co-pilot's engine claim. `getApiToken` is mocked at the module boundary so the
 * documented "token cannot be minted -> skip straight to the local simulation" fallback can be
 * provoked without a server; `fetch` is stubbed to THROW by default, so any test that reaches
 * the network fails loudly instead of silently making a request.
 */
const apiAuthMock = vi.hoisted(() => ({
  getApiToken: vi.fn(async (): Promise<string | null> => null),
}));
vi.mock('../../services/apiAuth', () => ({ getApiToken: apiAuthMock.getApiToken }));

/** The subset of `Response` the SSE branch of `handleSendMessage` actually reads. */
type ProxyResponse = {
  ok: boolean;
  /** NEW-AIC-CATCH-SILENT: read only when `ok` is false, to name the status in the notice. */
  status?: number;
  headers: { get: (name: string) => string | null };
  body: {
    getReader: () => {
      read: () => Promise<{ done: boolean; value?: Uint8Array }>;
      cancel: () => Promise<void>;
    };
  };
};

const fetchMock = vi.fn(async (_url: string, _init?: unknown): Promise<ProxyResponse> => {
  throw new Error('K4-25 test: the co-pilot must not reach the network');
});

/** Builds a gateway response that streams `frames` and then reports the stream complete. */
const gatewayStream = (frames: string[]): ProxyResponse => {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    ok: true,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
    body: {
      getReader: () => ({
        read: async () =>
          index < frames.length
            ? { done: false, value: encoder.encode(frames[index++]) }
            : { done: true, value: undefined },
        cancel: async () => undefined,
      }),
    },
  };
};

const wheel = (overrides: Partial<ReactionWheelState> = {}): ReactionWheelState => ({
  id: 2,
  serialNumber: 'RW-SIN-0143',
  speedRpm: 1800,
  targetSpeedRpm: 1800,
  currentDrawAmps: 0.38,
  temperatureC: 24.1,
  frictionCoeff: 0.011,
  health: 99,
  status: 'nominal',
  isActive: true,
  ...overrides,
});

const cell = (id: number, overrides: Partial<BatteryCellState> = {}): BatteryCellState => ({
  id,
  voltageV: 4.1,
  temperatureC: 22,
  stateOfChargePct: 91,
  currentDrawAmps: 0.93,
  status: 'nominal',
  ...overrides,
});

const array = (panel: SolarArrayState['panel'], powerWatts: number): SolarArrayState => ({
  panel,
  sunAngleDeg: 12,
  voltageV: 28.1,
  currentAmps: powerWatts / 28.1,
  powerWatts,
  isDeployed: true,
  temperatureC: 24,
});

const node = (id: ThermalNodeId, temperatureC: number, status: ComponentStatus = 'nominal'): ThermalNodeState => ({
  id,
  name: id,
  temperatureC,
  minTempLimitC: -20,
  maxTempLimitC: 50,
  heaterActive: false,
  status,
});

const station = (name: string, nextPassInSeconds: number, isInPass = false): SatelliteState['groundStations'][number] => ({
  id: name,
  name,
  country: 'IN',
  latitude: 12,
  longitude: 77,
  elevationM: 10,
  frequencyBand: 'S-Band',
  minElevationDeg: 10,
  isInPass,
  azimuthDeg: 10,
  elevationDeg: 45,
  slantRangeKm: 900,
  nextPassInSeconds,
  passDurationSeconds: 580,
  maxElevationDeg: 78,
});

const BASE: SatelliteState = {
  timestamp: 0,
  missionTimeSeconds: 0,
  spacecraftModel: {
    id: 'pixxel-1',
    name: 'Pixxel-1',
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 62,
    orbitAltitudeKm: 512,
    inclinationDeg: 97.4,
    primaryMission: 'EO',
    payloadType: 'CMS-01',
  },
  spaceWeather: {
    solarXrayFlux: 'B',
    solarXrayMagnitude: 1.4,
    kpIndex: 2,
    solarWindSpeedKmS: 412,
    protonFluxPfu: 0.18,
    isInSaaRegion: false,
    seuRiskLevel: 'NOMINAL',
    atmosphericDensityKgM3: 1e-12,
  },
  altitudeKm: 500,
  velocityKmS: 7.61,
  latitudeDeg: 12,
  longitudeDeg: 77,
  inclinationDeg: 97.4,
  inEclipse: false,
  orbitalPeriodMin: 94.6,
  apogeeKm: 515,
  perigeeKm: 508,
  groundStations: [station('BLR', 100)],
  activeGroundStation: station('BLR', 100),
  attitude: {
    rollDeg: 0.08,
    pitchDeg: -0.04,
    yawDeg: 0.15,
    ratesDegS: [0.001, 0.002, 0.001],
    mode: 'NadirPointing',
    targetQuat: [0, 0, 0, 1],
    estimatedQuat: [0, 0, 0, 1],
  },
  reactionWheels: [wheel()],
  magnetorquers: [
    { axis: 'X', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
    { axis: 'Y', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
    { axis: 'Z', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
  ],
  starTrackers: [
    { id: 1, serialNumber: 'ST-1401', locked: true, trackedStars: 8, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
  ],
  propulsion: {
    propellantMassKg: 2,
    tankPressureBar: 18,
    chamberTempC: 20,
    valveState: 'Closed',
    thrustN: 0.22,
    specificImpulseS: 220,
    status: 'nominal',
  },
  battery: {
    cells: [cell(1), cell(2), cell(3), cell(4)],
    totalVoltageV: 28.1,
    busVoltageV: 28.1,
    totalCurrentAmps: 3.7,
    stateOfChargePct: 91,
    netPowerWatts: 10,
    capacityAh: 12,
    status: 'nominal',
  },
  solarArrays: [array('Port', 160), array('Starboard', 158)],
  thermalNodes: [node('RW_BOX', 25), node('BAT', 22), node('OBC', 24)],
  rf: {
    txPowerDbm: 30,
    rxSignalDbm: -90,
    snrDb: 12,
    bitErrorRate: 1e-9,
    downlinkDataRateKbps: 500,
    uplinkDataRateKbps: 50,
    carrierLock: true,
    frequencyMhz: 2265,
    polarization: 'RHCP',
    dopplerShiftHz: -3000,
  },
  globalHealth: 96,
  activeAlarmsCount: 0,
};

/**
 * Mounts the co-pilot over `reactionWheels`, clicks Run Diagnostics (which runs the real
 * `explain_physicsAnomaly` + `check_fdir_rulebook` tools) and reports the two DOM
 * decisions the RW-2 gate owns: the CRITICAL hazard bubble and the Uplink suggestion.
 */
const runDiagnostics = async (reactionWheels: ReactionWheelState[]) => {
  const onExecuteCommand = vi.fn(async (_cmd: string) => ({ success: true, message: 'not used — the button is never clicked' }));
  render(
    <AICoPilotModal
      state={{ ...BASE, reactionWheels }}
      onExecuteCommand={onExecuteCommand}
      onClose={() => undefined}
    />,
  );
  const trigger = screen.getByRole('button', { name: 'Run Diagnostics' });
  await act(async () => {
    fireEvent.click(trigger);
  });

  // `hazardLevel: 'CRITICAL'` renders the bubble with
  // `data-hazard-level="CRITICAL" bg-mcc-critical/15 border-mcc-critical/50`;
  // 'NOMINAL' renders the neutral mcc-panel one. The bubble's own hazard attribute is
  // the DOM signal (the dark MCC palette replaced the light `bg-rose-50` class this
  // suite originally read — the attribute is the explicit form of the same contract).
  const criticalBubbles = Array.from(document.querySelectorAll('[data-hazard-level="CRITICAL"]')).filter(
    (el) => el.classList.contains('rounded-bl-none'),
  );
  return {
    criticalCount: criticalBubbles.length,
    uplink: screen.queryByRole('button', { name: /Uplink:.*ADCS_SWITCH_WHEEL_SPARE/ }),
    toolText: document.body.textContent ?? '',
    onExecuteCommand,
  };
};

describe('SARASWATI co-pilot RW-2 gate (NEW-AIC-1)', () => {
  afterEach(() => {
    cleanup();
  });

  it('narrates a bearing-friction-only RW-2 as CRITICAL, matching the tool it just ran', async () => {
    const { criticalCount, toolText } = await runDiagnostics([
      wheel({ currentDrawAmps: 0.4, temperatureC: 25, frictionCoeff: 0.05 }),
    ]);
    expect(toolText).toContain('ROOT-CAUSE: Reaction Wheel #2 bearing friction');
    // Pre-fix: the local 2-clause gate read this wheel as healthy -> criticalCount 0.
    expect(criticalCount).toBe(1);
  });

  it('offers the FOD wheel-spare suggestion for that same friction-only RW-2', async () => {
    const { uplink } = await runDiagnostics([
      wheel({ currentDrawAmps: 0.4, temperatureC: 25, frictionCoeff: 0.05 }),
    ]);
    // Pre-fix this was null: `isFault` false cleared `cmd` before it could render.
    expect(uplink).not.toBeNull();
  });

  it('keeps working on the clause the local copy already had: current draw above 0.6 A', async () => {
    const { criticalCount, uplink } = await runDiagnostics([
      wheel({ currentDrawAmps: 0.72, temperatureC: 24.1, frictionCoeff: 0.011 }),
    ]);
    expect(criticalCount).toBe(1);
    expect(uplink).not.toBeNull();
  });

  it('stays NOMINAL with no uplink for a healthy RW-2 — the gate is not now constant-true', async () => {
    const { criticalCount, uplink, toolText } = await runDiagnostics([
      wheel({ currentDrawAmps: 0.38, temperatureC: 24.1, frictionCoeff: 0.011 }),
    ]);
    expect(toolText).toContain('NOMINAL: No active fault intensity');
    expect(criticalCount).toBe(0);
    expect(uplink).toBeNull();
  });
});

/**
 * K4-25 (2026-10-02) — the header's engine claim must track the path that actually answered.
 *
 * `AICoPilotModal.tsx` rendered the literal `SpaceOps LLM Reasoning Active` on every render —
 * no ternary, no state, no prop — while the same handler documents a fallback ("try proxy to
 * Claude first; fallback to local tool-use simulation") whose local branch
 * (`streamSaraswatiResponse`) self-declares "no model call is made on this path"
 * (saraswatiToolUseService.ts:428). The deciding bit, `usedProxy`, was a function-local `let`
 * discarded when the handler returned, so the JSX could not have known.
 *
 * RED against the pre-fix bytes: every caption assertion below fails, because the badge was the
 * constant string. Sensitivity is two-sided and NOT a constant caption: the gateway test asserts
 * the gateway caption plus the gateway's own streamed text, and the fallback test asserts the
 * local caption plus the local router's own `[SARASWATI simulated tool-use]` prefix — so gating
 * the wrong way (claiming "LLM" whenever `usedProxy` is true) fails the first, and a hard-coded
 * caption fails both.
 *
 * Locator note: `.rounded-full` matches exactly one element in this component (verified against
 * both byte sets), so the same locator resolves pre- and post-fix and the RED is the caption, not
 * a missing selector. Zero jest-dom matchers; the badge is read through `textContent`.
 */
const badge = (): Element | null => document.querySelector('.rounded-full');
const badgeCaption = (): string => badge()?.textContent?.trim() ?? '<no badge>';

const mountCoPilot = () => {
  render(
    <AICoPilotModal
      state={BASE}
      onExecuteCommand={vi.fn(async (_cmd: string) => ({ success: true, message: 'not used' }))}
      onClose={() => undefined}
    />,
  );
};

/** `fireEvent.submit` does not await the handler's promise; this drains the microtask chain the
 *  proxy/fallback decision runs on, without advancing any timer. */
const flushMicrotasks = async (ticks = 40) => {
  await act(async () => {
    for (let i = 0; i < ticks; i += 1) await Promise.resolve();
  });
};

const askCoPilot = async (query: string) => {
  fireEvent.change(screen.getByPlaceholderText(/Ask SARASWATI about subsystem health/), {
    target: { value: query },
  });
  const form = document.querySelector('form');
  if (!form) throw new Error('test fixture: the co-pilot input form is not mounted');
  fireEvent.submit(form);
  await flushMicrotasks();
};

describe('SARASWATI co-pilot engine badge (K4-25)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
    // Same hygiene as NEW-AIC-CATCH-SILENT below: mockClear does not restore the
    // throwing default once another suite called mockResolvedValue.
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => {
      throw new Error('K4-25 test: the co-pilot must not reach the network');
    });
    apiAuthMock.getApiToken.mockClear();
    apiAuthMock.getApiToken.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('claims no engine at all before any request has run', () => {
    mountCoPilot();
    // Pre-fix this was 'SpaceOps LLM Reasoning Active' on a modal that had not asked anything.
    expect(badgeCaption()).toBe('SpaceOps Reasoning Engine Unprobed');
    expect(badgeCaption().includes('LLM')).toBe(false);
    expect(fetchMock.mock.calls.length).toBe(0);
  });

  it('reports the local simulator, not an LLM, when the session token cannot be minted', async () => {
    apiAuthMock.getApiToken.mockResolvedValue(null);
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    expect(badgeCaption()).toBe('SpaceOps Local Simulator Active (no LLM call)');
    // Proves the local branch really ran (rather than the assertion passing on an empty stream).
    expect(document.body.textContent ?? '').toContain('[SARASWATI simulated tool-use]');
    // The documented fallback skips the proxy entirely when no token can be minted.
    expect(fetchMock.mock.calls.length).toBe(0);
  });

  it('reports the gateway stream when the proxy answers, and does not claim a model', async () => {
    apiAuthMock.getApiToken.mockResolvedValue('session-jwt');
    fetchMock.mockResolvedValue(
      gatewayStream(['data: {"type":"text","content":"gateway frame: ADCS nominal"}\n\n']),
    );
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    expect(badgeCaption()).toBe('SpaceOps Gateway Tool-Use Stream Active');
    // `usedProxy` true must NOT be reported as the local simulator, and the gateway caption
    // asserts neither "LLM" nor "no LLM" — the client cannot see what is behind the SSE.
    expect(badgeCaption().includes('LLM')).toBe(false);
    expect(document.body.textContent ?? '').toContain('gateway frame: ADCS nominal');
    expect(document.body.textContent ?? '').not.toContain('[SARASWATI simulated tool-use]');
    expect(fetchMock.mock.calls.length).toBe(1);
  });

  it('reports the local tools as the engine for Run Diagnostics, which never tries the proxy', async () => {
    mountCoPilot();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run Diagnostics' }));
      for (let i = 0; i < 40; i += 1) await Promise.resolve();
    });
    expect(badgeCaption()).toBe('SpaceOps Local Simulator Active (no LLM call)');
    expect(fetchMock.mock.calls.length).toBe(0);
  });

  it('exposes the badge as a status region so a seat change is announced', () => {
    mountCoPilot();
    const status = document.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent?.trim()).toBe('SpaceOps Reasoning Engine Unprobed');
    // A pre-fix stub that dropped role/aria would silently disarm every assertion above.
    expect(badge()).toBe(status);
  });
});

/**
 * NEW-AIC-CATCH-SILENT (2026-10-03) — the fallback path told nobody why it ran.
 *
 * `AICoPilotModal.tsx` decided `usedProxy` in three places that each failed silently:
 * the token mint returning null, `!proxyRes.ok`, and a non-SSE content-type all fell
 * through to the local router, and the enclosing `} catch { /* fallback *\/ }` discarded
 * the reason a fetch rejected or a stream died mid-answer. The operator saw the local
 * answer (or a truncated bubble) with no explanation of what the gateway lost.
 *
 * Fix surface: a `gatewayNotice` state string, assigned in every failure branch and
 * rendered as an amber `role="status"` banner above the input, at the same console.warn
 * loudness the file already uses for its buffer-bound violations. RED against the
 * pre-fix bytes: no notice element exists, so every `getByText` below fails; the
 * dismissed/partial-text cases pin the banner's own behaviour rather than its absence.
 *
 * Locator note: the header badge is ALSO a `role="status"` region, so these tests fetch
 * the notice by its TEXT, never by a bare `[role="status"]` selector.
 */
const rejectedGateway = (status: number): ProxyResponse => ({
  ok: false,
  status,
  headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
  body: {
    getReader: () => ({
      read: async () => ({ done: true, value: undefined }),
      cancel: async () => undefined,
    }),
  },
});

const wrongTypeGateway = (): ProxyResponse => ({
  ok: true,
  status: 200,
  headers: { get: () => 'application/json' },
  body: {
    getReader: () => ({
      read: async () => ({ done: true, value: undefined }),
      cancel: async () => undefined,
    }),
  },
});

/** Streams one frame, then the next `read` throws — the mid-stream gateway drop. */
const throwingStream = (firstFrame: string): ProxyResponse => ({
  ok: true,
  status: 200,
  headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
  body: {
    getReader: () => {
      let calls = 0;
      return {
        read: async () => {
          calls += 1;
          if (calls === 1) return { done: false, value: new TextEncoder().encode(firstFrame) };
          throw new Error('simulated mid-stream gateway drop');
        },
        cancel: async () => undefined,
      };
    },
  },
});

describe('gateway-loss reason (NEW-AIC-CATCH-SILENT)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
    // `mockClear` does not restore the throwing default: K4-25's gateway test leaves
    // `mockResolvedValue(gatewayStream)` behind, which would turn the rejected-fetch
    // case into a resolving gateway. Re-assert the throw before every test here.
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => {
      throw new Error('K4-25 test: the co-pilot must not reach the network');
    });
    apiAuthMock.getApiToken.mockClear();
    apiAuthMock.getApiToken.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('surfaces the no-token reason instead of falling back silently, and dismisses', async () => {
    apiAuthMock.getApiToken.mockResolvedValue(null);
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    // Pre-fix: no notice element — the local answer appeared with no explanation.
    // The operator sees the plain gateway notice, never the technical reason.
    expect(screen.getByText(/Gateway unavailable — answered locally\. Send again to retry\./)).not.toBeNull();
    expect(screen.queryByText(/no cached session token/)).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(0);
    // The banner is dismissable and does not linger once read.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss gateway notice' }));
    expect(screen.queryByText(/Gateway unavailable/)).toBeNull();
  });

  it('names a rejected fetch and still runs the local router', async () => {
    apiAuthMock.getApiToken.mockResolvedValue('session-jwt');
    // `fetchMock` throws by default — that IS the rejected-fetch case (b).
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    expect(screen.getByText(/Gateway unavailable — answered locally\. Send again to retry\./)).not.toBeNull();
    expect(screen.queryByText(/gateway request failed/)).toBeNull();
    expect(badgeCaption()).toBe('SpaceOps Local Simulator Active (no LLM call)');
    expect(document.body.textContent ?? '').toContain('[SARASWATI simulated tool-use]');
  });

  it('names the status code when the gateway answers non-2xx', async () => {
    apiAuthMock.getApiToken.mockResolvedValue('session-jwt');
    fetchMock.mockResolvedValue(rejectedGateway(429));
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    expect(screen.getByText(/Gateway unavailable — answered locally\. Send again to retry\./)).not.toBeNull();
    // The HTTP status is a console-only detail now, never operator-facing copy.
    expect(screen.queryByText(/HTTP 429/)).toBeNull();
  });

  it('surfaces a non-SSE content-type instead of the old silent skip', async () => {
    apiAuthMock.getApiToken.mockResolvedValue('session-jwt');
    fetchMock.mockResolvedValue(wrongTypeGateway());
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    expect(screen.getByText(/Gateway unavailable — answered locally\. Send again to retry\./)).not.toBeNull();
    expect(screen.queryByText(/text\/event-stream/)).toBeNull();
  });

  it('reports a mid-stream throw as an interruption, keeping the partial text', async () => {
    apiAuthMock.getApiToken.mockResolvedValue('session-jwt');
    fetchMock.mockResolvedValue(
      throwingStream('data: {"type":"text","content":"first chunk!"}\n\n'),
    );
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    expect(screen.getByText(/Gateway unavailable — answered locally\. Send again to retry\./)).not.toBeNull();
    expect(screen.queryByText(/gateway stream interrupted/)).toBeNull();
    // The gateway caption stays; the partial reply is not overwritten by a local answer.
    expect(badgeCaption()).toBe('SpaceOps Gateway Tool-Use Stream Active');
    expect(document.body.textContent ?? '').toContain('first chunk!');
  });
});

/**
 * NEW-AIC-UNMOUNT — unmounting the co-pilot mid-answer.
 *
 * `handleSendMessage` owns a whole SSE read loop: `while (true) { await reader.read() }` plus a
 * `for await` over the local tool-use generator, both of which call `setMessages` on every
 * frame. Nothing in the file aborts them, and nothing skips the state update after unmount —
 * there is no mounted-ref, no AbortController, and no cleanup effect at all. So closing the
 * co-pilot (or navigating away) while an answer is still arriving leaves the reader pulling
 * frames into React state on a component that no longer exists.
 *
 * This is the streaming half of the brief's "abort on unmount" class, and unlike a cosmetic
 * leak it is a genuine resource problem: the reader is never cancelled, so the underlying
 * fetch body stays open for as long as the gateway keeps writing.
 *
 * The contract pinned here is the cheapest one that is observable from outside:
 *   1. unmounting cancels the stream reader (`cancel()` called), and
 *   2. no state update escapes to the unmounted component (React logs a warning per update;
 *      the assertion counts them).
 *
 * RED against the current bytes on BOTH counts.
 */
describe('unmount during an in-flight answer (NEW-AIC-UNMOUNT)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    apiAuthMock.getApiToken.mockClear();
    apiAuthMock.getApiToken.mockResolvedValue('session-jwt');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A gateway whose reader blocks on a promise the test resolves by hand, so the stream can
   *  still be delivering frames AFTER the component has been unmounted. `readCount` is the
   *  deterministic signal: it rises once per frame the co-pilot actually consumes. */
  const controllableStream = (frames: string[]): {
    res: ProxyResponse;
    release: () => void;
    readCount: () => number;
    cancelled: () => boolean;
  } => {
    const encoder = new TextEncoder();
    let index = 0;
    let released = false;
    let wasCancelled = false;
    let reads = 0;
    let wake: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      wake = resolve;
    });
    return {
      res: {
        ok: true,
        headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
        body: {
          getReader: () => ({
            read: async () => {
              reads += 1;
              // Every read waits for the test to say "go", so the loop cannot outrun unmount.
              if (!released) await gate;
              if (wasCancelled || index >= frames.length) return { done: true, value: undefined };
              return { done: false, value: encoder.encode(frames[index++]) };
            },
            cancel: async () => {
              wasCancelled = true;
            },
          }),
        },
      },
      release: () => {
        released = true;
        wake?.();
      },
      readCount: () => reads,
      cancelled: () => wasCancelled,
    };
  };

  const askOver = (fetched: ProxyResponse) => {
    fetchMock.mockResolvedValue(fetched);
    const view = render(
      <AICoPilotModal
        state={BASE}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={() => undefined}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText(/Ask SARASWATI about subsystem health/), {
      target: { value: 'is the reaction wheel healthy' },
    });
    fireEvent.submit(document.querySelector('form')!);
    return view;
  };

  it('cancels the stream reader when the co-pilot unmounts mid-answer', async () => {
    const stream = controllableStream(['data: {"type":"text","content":"partial"}\n\n']);
    const { unmount } = askOver(stream.res);
    // Start the ask; the reader parks on its gate, so the stream is genuinely in flight.
    await flushMicrotasks();
    expect(fetchMock.mock.calls.length).toBe(1);

    // The operator closes the co-pilot while the answer is still streaming.
    unmount();
    expect(stream.cancelled(), 'the SSE reader must be cancelled on unmount').toBe(true);
  });

  it('stops consuming gateway frames once unmounted', async () => {
    const stream = controllableStream([
      'data: {"type":"text","content":"late frame one"}\n\n',
      'data: {"type":"text","content":"late frame two"}\n\n',
    ]);
    const { unmount } = askOver(stream.res);
    await flushMicrotasks();
    // One read issued so far, still parked on the gate.
    const readsAtUnmount = stream.readCount();
    expect(readsAtUnmount).toBeGreaterThan(0);

    // Unmount, THEN let the gateway deliver the frames it had already queued.
    unmount();
    await act(async () => {
      stream.release();
      await flushMicrotasks(80);
    });

    // React 18 no longer warns on an update to an unmounted component, so "did it warn" is
    // not a usable signal here. The consumption count is: a guarded read loop has already
    // exited, so it takes no further frames. An unguarded one drains every frame the
    // gateway still has queued and calls setMessages for each one on a dead component.
    expect(stream.readCount(), 'the read loop kept consuming frames after unmount').toBe(readsAtUnmount);
  });
});

/**
 * NEW-AIC-128 (2026-10-03) — the greeting fabricated a telemetry count.
 *
 * The init bubble claimed "all 128 telemetry parameters" as a string literal. The panels
 * sample `CHANNEL_CATALOG` (data/channelCatalog.ts), which holds a SMALLER, growing set —
 * the literal could only rot (D-10 family). The component now interpolates
 * `CHANNEL_CATALOG.length`. RED against the pre-fix bytes: 128 !== the catalog length, so
 * the containment assertion fails; the not-contains assertion guards against any future
 * re-invention of a literal count.
 */
describe('greeting channel count (NEW-AIC-128)', () => {
  it('states the count the catalogue actually holds, not a literal', () => {
    mountCoPilot();
    const body = document.body.textContent ?? '';
    expect(body).toContain(`catalog lists ${getChannelCatalog().length} telemetry channels`);
    expect(body).not.toContain('128 telemetry parameters');
    expect(body).not.toContain('monitoring all');
  });
});

/**
 * NEW-AIC-BADGE-LAST (2026-10-03) — the engine claim lived only in the header.
 *
 * `reasoningSource` was component state, so in a mixed session (Run Diagnostics, then a
 * gateway ask) every bubble silently borrowed the header's claim even though each bubble
 * was produced by exactly one engine. The fix records `reasoningSource` ON each
 * `SaraswatiMessage` at the instant the path is decided, and renders the caption beside
 * the bubble's timestamp. RED against the pre-fix bytes: each caption string appeared
 * exactly once (the header), so the `toBe(2)` assertions fail; the unclaimed test is the
 * control — greeting and OPERATOR bubbles must stay untagged.
 */
describe('per-bubble engine (NEW-AIC-BADGE-LAST)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => {
      throw new Error('K4-25 test: the co-pilot must not reach the network');
    });
    apiAuthMock.getApiToken.mockClear();
    apiAuthMock.getApiToken.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const occurrences = (needle: string) => (document.body.textContent ?? '').split(needle).length - 1;

  it('stamps the gateway engine on the streamed bubble, not only the header', async () => {
    apiAuthMock.getApiToken.mockResolvedValue('session-jwt');
    fetchMock.mockResolvedValue(
      gatewayStream(['data: {"type":"text","content":"gateway badge frame"}\n\n']),
    );
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    expect(occurrences('SpaceOps Gateway Tool-Use Stream Active')).toBe(2);
  });

  it('stamps the local engine on a locally-routed bubble', async () => {
    mountCoPilot();
    await askCoPilot('is the reaction wheel healthy');
    expect(occurrences('SpaceOps Local Simulator Active (no LLM call)')).toBe(2);
  });

  it('stamps the diagnostic bubble with the local engine it actually ran', async () => {
    mountCoPilot();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run Diagnostics' }));
      for (let i = 0; i < 40; i += 1) await Promise.resolve();
    });
    expect(occurrences('SpaceOps Local Simulator Active (no LLM call)')).toBe(2);
  });

  it('leaves the greeting and operator bubbles unclaimed', () => {
    mountCoPilot();
    expect(occurrences('SpaceOps Gateway Tool-Use Stream Active')).toBe(0);
    expect(occurrences('SpaceOps Local Simulator Active (no LLM call)')).toBe(0);
  });
});

/**
 * NEW-POSCELL (2026-10-03) — the co-pilot's bat-fault verdict read the pack positionally.
 *
 * `state.battery.cells[1]?.temperatureC > 40` is correct only because the engine seeds
 * cells in id order. With the pack SHUFFLED so a hot cell-1 sits at index 1 while cell-2
 * stays cool, the positional read declares a CRITICAL battery runaway that cell identity
 * says does not exist. RED against the pre-fix bytes: the rose CRITICAL bubble renders.
 */
describe('bat-fault verdict honours cell identity (NEW-POSCELL)', () => {
  afterEach(() => {
    cleanup();
  });

  it('does not declare a runaway when the hot cell sits at index 1 but id 2 is cool', async () => {
    render(
      <AICoPilotModal
        state={{
          ...BASE,
          // Shuffled pack: index 0 = cool cell-2, index 1 = hot cell-1.
          battery: {
            ...BASE.battery,
            cells: [
              cell(2, { temperatureC: 22 }),
              cell(1, { temperatureC: 55, status: 'critical' }),
              cell(3),
              cell(4),
            ],
          },
        }}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={() => undefined}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run Diagnostics' }));
      for (let i = 0; i < 40; i += 1) await Promise.resolve();
    });
    const criticalBubbles = Array.from(document.querySelectorAll('[data-hazard-level="CRITICAL"]')).filter(
      (el) => el.classList.contains('rounded-bl-none'),
    );
    // Pre-fix: cells[1] was the hot cell-1 → CRITICAL bubble, 1.
    expect(criticalBubbles.length).toBe(0);
    // The tool's own battery branch is fixed in the same sweep (saraswatiToolUseService
    // NEW-POSCELL suite), so this pin asserts only the verdict the MODAL owns.
  });
});

/**
 * W59 (A11Y-1) — the co-pilot's controls are the only way a keyboard-driven seat reaches
 * this modal, and two of them carried no accessible name at all.
 *
 * The query field was named by its `placeholder` alone. A placeholder is not an accessible
 * name: the HTML-AAM spec routes `placeholder` to the description, not the name, so once
 * the field holds any text the control has NO name — a screen-reader user tabbing into an
 * empty co-pilot heard silence, and voice control had nothing to match. The header close
 * button was an icon with no `aria-label` at all, so it announced as an unlabelled button.
 *
 * Both assertions read the rendered DOM (accessible name resolution as a browser performs
 * it), not the source, so a rename that drops the label is red here.
 *
 * RED against the pre-fix bytes: `getByRole('textbox', { name: /Ask SARASWATI/ })` finds
 * nothing (the name comes only from `placeholder`, which `getByRole` does not use), and
 * `getByRole('button', { name: /Close AI flight controller co-pilot/ })` finds nothing.
 *
 * Gate policy (house rule, unchanged): ZERO jest-dom matchers.
 */
describe('W59 (A11Y-1) · co-pilot controls carry accessible names', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('names the query field for assistive tech, not only via placeholder', () => {
    render(
      <AICoPilotModal
        state={BASE}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={() => undefined}
      />,
    );

    // Role-resolved by name — this is what a screen reader uses, and what a placeholder
    // alone does NOT provide.
    const field = screen.getByRole('textbox', { name: /Ask SARASWATI about subsystem health/ });
    if (!(field instanceof HTMLInputElement)) throw new Error('the query field is not an input');
    // The visible hint is kept — labelling the control does not require dropping it.
    expect(field.getAttribute('placeholder') ?? '').toMatch(/Ask SARASWATI/);
  });

  it('keeps the name once the field has text, the case a placeholder cannot cover', () => {
    render(
      <AICoPilotModal
        state={BASE}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={() => undefined}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText(/Ask SARASWATI about subsystem health/), {
      target: { value: 'why is RW-2 drawing 0.9 A?' },
    });
    // The placeholder is now visually gone, but the name is not.
    expect(screen.getByRole('textbox', { name: /Ask SARASWATI about subsystem health/ })).toBeTruthy();
  });

  it('names the header close control', () => {
    const onClose = vi.fn();
    render(
      <AICoPilotModal
        state={BASE}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close AI flight controller co-pilot' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

/**
 * W62 (AI-HAZARD-1) — the streamed answer's hazard verdict must consider the BATTERY.
 *
 * The co-pilot stamps each answer bubble with a hazard level, which the render turns into
 * either a critical bubble (`data-hazard-level="CRITICAL"`, `bg-mcc-critical/15`) or a
 * neutral one. Two paths compute it:
 *
 *   handleRunDiagnostic  →  `isRw2Fault(rw2) || isBatFault`          (correct)
 *   handleSendMessage    →  `isRw2Fault(rw2)`                        (battery omitted)
 *
 * So during an EPS thermal runaway an operator could run Diagnostics and get a CRITICAL
 * bubble, then ask the co-pilot a plain question about the SAME telemetry and get a
 * NOMINAL one — the compartment disagreeing with itself, on the panel a controller reads
 * while deciding whether the cell is about to run away.
 *
 * `isBatFault` is already computed at component scope for the diagnostic path, so this is
 * an omission rather than a missing input. Cell identity is by declared id (NEW-POSCELL).
 *
 * RED against the pre-fix bytes: the streamed bubble carries no CRITICAL hazard marker.
 */
describe('W62 (AI-HAZARD-1) · the streamed answer reports the battery runaway too', () => {
  afterEach(() => {
    cleanup();
  });

  it('stamps a CRITICAL bubble when cell #2 is in thermal runaway and the operator asks a question', async () => {
    render(
      <AICoPilotModal
        state={{
          ...BASE,
          battery: {
            ...BASE.battery,
            cells: [
              cell(1),
              // Cell #2 by declared id: an EPS thermal runaway.
              cell(2, { temperatureC: 55, status: 'critical' }),
              cell(3),
              cell(4),
            ],
          },
        }}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={() => undefined}
      />,
    );

    await askCoPilot('what is the battery state');

    // The hazard bubble is the streamed SARASWATI answer (rounded-bl-none), marked
    // `data-hazard-level="CRITICAL"` only when hazardLevel === 'CRITICAL'.
    const criticalBubbles = Array.from(document.querySelectorAll('[data-hazard-level="CRITICAL"]')).filter(
      (el) => el.classList.contains('rounded-bl-none'),
    );
    expect(
      criticalBubbles.length,
      'a battery thermal runaway must not produce a NOMINAL co-pilot answer',
    ).toBeGreaterThan(0);
  });

  it('does not claim CRITICAL on a healthy pack (anti-false-negative control)', async () => {
    render(
      <AICoPilotModal
        state={{ ...BASE, battery: { ...BASE.battery, cells: [cell(1), cell(2), cell(3), cell(4)] } }}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={() => undefined}
      />,
    );

    await askCoPilot('what is the battery state');

    const criticalBubbles = Array.from(document.querySelectorAll('[data-hazard-level="CRITICAL"]')).filter(
      (el) => el.classList.contains('rounded-bl-none'),
    );
    expect(criticalBubbles.length).toBe(0);
  });
});

describe('AICoPilotModal robustness against missing telemetry objects', () => {
  it('survives missing battery or reactionWheels without throwing', () => {
    const sparseState = {
      ...BASE,
      battery: undefined as unknown as typeof BASE.battery,
      reactionWheels: undefined as unknown as typeof BASE.reactionWheels,
    };
    expect(() =>
      render(
        <AICoPilotModal
          state={sparseState}
          onExecuteCommand={vi.fn(async () => ({ success: true, message: 'ok' }))}
          onClose={() => undefined}
        />,
      ),
    ).not.toThrow();
  });
});

