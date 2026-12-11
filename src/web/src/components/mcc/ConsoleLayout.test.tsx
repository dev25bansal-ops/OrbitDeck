/**
 * D37 (2026-09-19): ConsoleLayout shell suite — the render contract of the
 * console LAYOUT itself, not of the tiles it docks.
 *
 * ConsoleLayout pulls in ~16 modules (twin store + hooks, mission clock,
 * physics-derived track samples, the NOAA telemetry store, recharts/SGP4 lazy
 * tiles). Every one of those boundaries is stubbed here with a marker element
 * or a minimal fake, so the suite measures the only things this component
 * decides:
 *   - roster → DOM: one tile per `position` panel, in roster order, with the
 *     region/landmark structure (id, data-testid, aria-label, className);
 *   - the honest unknown-position tile;
 *   - strip banking: panel title → `subsystem`, channelIds order, history →
 *     sweep samples, and the NO DATA / "N CH · NO DOWNLINK" empty-bank rules;
 *   - clock, alarm-frame, map (altitude default + Kp overlay), space-Wx and
 *     lazy-telemetry / checklist prop forwarding into twinStore.
 *
 * House gate policy (mirrors LaunchSequencer.test.tsx): ZERO jest-dom matchers
 * — plain DOM assertions only (textContent / getAttribute / classList).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConsolePosition, ConsolePositionId, PanelKind } from './consolePositions';
import { CONSOLE_POSITIONS } from './consolePositions';
import type { StripChannel } from './StackedStripPanel';
import { parseTelemetryCsv } from '../../data/telemetryRecording';
import { setActiveProfile } from '../../data/channelResolver';
import { compileSpacecraftProfile } from '../../data/spacecraftProfile';
import { clearRecording, loadRecording } from '../../state/recordingStore';
import { useModalStore } from '../../state/modalStore';
import { ModalLayer } from '../layout/ModalLayer';
import { getModalDef, type ModalCtx } from '../layout/modalRegistry';
import { ConsoleLayout } from './ConsoleLayout';

// ── fake domain shapes (only the fields ConsoleLayout actually reads) ───────

interface ClockView {
  phase: string;
  metDisplay: string;
  tMinusDisplay: string | null;
  tetDisplay: string;
  running: boolean;
}

interface FrameState {
  timestamp: number;
  attitude?: { rollDeg: number; pitchDeg: number; yawDeg: number; ratesDegS: number[] };
  reactionWheels?: { id: number; speedRpm: number; currentDrawAmps?: number }[];
  starTrackers?: { id: number; locked: boolean }[];
  battery?: {
    busVoltageV?: number;
    stateOfChargePct?: number;
    totalCurrentAmps?: number;
    netPowerWatts?: number;
    cells?: { temperatureC: number }[];
  };
  solarArrays?: { panel: string; currentAmps: number }[];
  rf?: {
    rxSignalDbm?: number;
    snrDb?: number;
    downlinkDataRateKbps?: number;
    carrierLock?: boolean;
    dopplerShiftHz?: number;
    txPowerDbm?: number;
    uplinkDataRateKbps?: number;
    bitErrorRate?: number;
    frequencyMhz?: number;
  };
  altitudeKm?: number;
  velocityKmS?: number;
  globalHealth?: number;
  spaceWeather?: { kpIndex?: number };
  thermalNodes?: { temperatureC: number }[];
}

/** One 1 Hz history frame (ConsoleLayout only ever reads `frame.state`). */
type Frame = { state: FrameState };

interface TwinState {
  timestamp: number;
  missionTimeSeconds: number;
  altitudeKm: number;
  latitudeDeg: number;
  longitudeDeg: number;
  // Optional so the F2 cold-twin case can set it undefined — the production
  // store CAN commit a frame before the model exists (ConsoleLayout.tsx:408
  // reads `state.spacecraftModel?.id` for exactly that).
  spacecraftModel?: { id: string };
}

interface TwinSnapshot {
  state: TwinState;
  history: Frame[];
  alarms: AlarmItem[];
  isLive: boolean;
  playbackIndex: number;
  version: number;
}

interface AlarmItem {
  id: string;
  severity: string;
  acknowledged: boolean;
  cleared: boolean;
}

interface Scenario {
  id: string;
  name: string;
}

interface KpReading {
  latest?: { kp?: number; timestamp?: string };
  fetchedAt?: string;
}

interface TelemetrySnapshotStore {
  kp: KpReading | undefined;
}

interface PassOptions {
  altitudeKm?: number;
}

// ── hoisted fakes: shared by the vi.mock factories and the tests ────────────

const h = vi.hoisted(() => ({
  clock: {
    phase: 'COUNTDOWN',
    metDisplay: 'T+000:00:00',
    tMinusDisplay: 'T-00:10',
    tetDisplay: '000:59:50',
    running: true,
  } as ClockView,
  snap: {
    state: {
      timestamp: 1_700_000_000_000,
      missionTimeSeconds: 42,
      altitudeKm: 550,
      latitudeDeg: 12.5,
      longitudeDeg: -77.25,
      // Widened `| undefined` so the F2 cold-twin cases can drive the real
      // ConsoleLayout with a model-less frame (the store commits one before
      // the model attaches; ConsoleLayout.tsx:408 reads `?.id`).
      spacecraftModel: { id: 'test-bus' } as { id: string } | undefined,
    },
    history: [] as Frame[],
    alarms: [] as { id: string; severity: string; acknowledged: boolean; cleared: boolean }[],
    isLive: true,
    playbackIndex: 0,
    version: 1,
  },
  scenario: { id: 'loss-of-lock', name: 'Loss of downlink lock' },
  scenarioRunId: 3,
  telemetry: { kp: undefined } as TelemetrySnapshotStore,
  passOptions: null as PassOptions | null,
  stationCount: 0,
  calls: {
    acknowledgeAlarm: [] as string[],
    executeCommand: [] as { cmd: string; params: unknown }[],
    completeScenario: 0,
    completeScenarioTiming: [] as unknown[],
    restartScenario: 0,
  },
}));

vi.mock('../../hooks/useMissionClock', () => ({
  useMissionClock: (): ClockView => h.clock,
}));

vi.mock('../../state/twinStoreHooks', () => ({
  // The real hook applies its selector to the live snapshot; so does this one.
  useTwinSlice: (getSlice: (snap: TwinSnapshot) => unknown): unknown => getSlice(h.snap),
  useTwinState: (): TwinState => h.snap.state,
  useTwinAlarms: (): typeof h.snap.alarms => h.snap.alarms,
  // ConsoleLayout now starts the ref-counted transport ticker (docked mode had
  // no other owner, so the twin never ticked and every strip read "not
  // telemetered"). These tests drive the component from a fixed snapshot `h`,
  // so the hook must be a no-op here — the real one would start a transport
  // this harness does not provide.
  useTwinTicker: (): void => undefined,
  useTwinScenario: (): {
    scenarioList: Scenario[];
    activeScenario: Scenario;
    scenarioRunId: number;
  } => ({ scenarioList: [h.scenario], activeScenario: h.scenario, scenarioRunId: h.scenarioRunId }),
}));

vi.mock('../../state/twinStore', () => ({
  twinStore: {
    acknowledgeAlarm: (id: string): void => {
      h.calls.acknowledgeAlarm.push(id);
    },
    executeCommand: (cmd: string, params?: Record<string, unknown>): void => {
      h.calls.executeCommand.push({ cmd, params });
    },
    handleScenarioComplete: (timing?: { elapsedSeconds: number; stepCompletions: number[]; rejectedCommands: number }): void => {
      h.calls.completeScenario += 1;
      // Capture the timing so a test can assert the console FORWARDS it. The
      // original bug was this callback dropping the argument on the floor, which
      // made every free-play AAR read elapsed=1 / steps=all / rejected=0.
      h.calls.completeScenarioTiming.push(timing);
    },
    handleRestartScenario: (): void => {
      h.calls.restartScenario += 1;
    },
  },
}));

vi.mock('../../state/telemetryStore', () => ({
  selectKp: (snap: TelemetrySnapshotStore): KpReading | undefined => snap.kp,
  useTelemetryStore: (get: (snap: TelemetrySnapshotStore) => unknown): unknown => get(h.telemetry),
  // LANE-4: the lazily-imported space-weather HUD badge reads per-feed
  // freshness. ConsoleLayout itself does not, but vi.mock replaces the whole
  // module, so the export has to exist for the lazy import to resolve.
  selectFeedFreshness: () => ({
    kp: { stale: false, ageMs: null },
    xray: { stale: false, ageMs: null },
    solarWind: { stale: false, ageMs: null },
    f107: { stale: false, ageMs: null },
  }),
}));

vi.mock('../../utils/mccTrack', () => ({
  deriveTrackSamples: (): { tMs: number; latDeg: number; lonDeg: number }[] => [
    { tMs: 0, latDeg: 10, lonDeg: 20 },
    { tMs: 60_000, latDeg: 11, lonDeg: 21 },
    { tMs: 120_000, latDeg: 12, lonDeg: 22 },
  ],
}));

vi.mock('../../utils/passLut', () => ({
  computePasses: (
    samples: unknown[],
    stations: unknown[],
    options: PassOptions,
  ): unknown[] => {
    h.passOptions = options;
    h.stationCount = stations.length;
    return samples.map((sample) => ({ sample }));
  },
}));

vi.mock('./MasterAlarmPanel', () => ({
  MasterAlarmPanel: () => <div data-testid="panel-alarms" />,
}));

// The mock must stay FAITHFUL to the real component's landmark: it renders a
// <section aria-label="<subsystem> engineering strips">. A bare <div> with no role
// and no label removed that landmark, so the K3R-49 pin below — which proves the
// live bank and the dead-stub region carry DISTINCT accessible names — could never
// actually assert the live half, and the whole mixed-bank case was untestable.
vi.mock('./StackedStripPanel', () => ({
  StackedStripPanel: (props: { subsystem: string; channels: StripChannel[] }) => (
    <section
      data-testid="panel-strip"
      data-subsystem={props.subsystem}
      data-channels={props.channels.map((ch) => ch.id).join(',')}
      data-points={props.channels.map((ch) => ch.samples.length).join(',')}
      data-units={props.channels.map((ch) => ch.unit).join(',')}
      data-provenances={props.channels.map((ch) => ch.provenance ?? '').join(',')}
      data-provenance-keys={props.channels
        .map((ch) => (Object.prototype.hasOwnProperty.call(ch, 'provenance') ? 'key' : 'nokey'))
        .join(',')}
      aria-label={`${props.subsystem} engineering strips`}
    />
  ),
}));

vi.mock('./GroundTrackWall', () => ({
  GroundTrackWall: (props: {
    trackSamples?: { tMs: number; latDeg: number; lonDeg: number }[];
    scLat?: number;
    scLon?: number;
    altitudeKm?: number;
    compact?: boolean;
    kpReading?: { kp: number | null; timestampMs: number | null; fetchedAtMs: number | null };
  }) => (
    <div
      data-testid="panel-map"
      data-track={String(props.trackSamples?.length ?? -1)}
      data-sclat={String(props.scLat)}
      data-sclon={String(props.scLon)}
      data-alt={String(props.altitudeKm)}
      data-compact={String(Boolean(props.compact))}
      data-kp={props.kpReading ? String(props.kpReading.kp) : 'none'}
      data-kp-ts={props.kpReading ? String(props.kpReading.timestampMs) : 'none'}
    />
  ),
}));

vi.mock('./PassLutTable', () => ({
  PassLutTable: (props: { passes?: unknown[] }) => (
    <div data-testid="panel-passlut" data-passes={String(props.passes?.length ?? -1)} />
  ),
}));

vi.mock('../console/TelemetryDashboard', () => ({
  TelemetryDashboard: (props: {
    state?: { timestamp?: number };
    alarms?: { id: string }[];
    onAcknowledgeAlarm?: (id: string) => void;
    onExecuteCommand?: (cmd: string, params?: Record<string, unknown>) => void;
  }) => (
    <div
      data-testid="panel-telemetry"
      data-state-ts={String(props.state?.timestamp)}
      data-alarms={(props.alarms ?? []).map((a) => a.id).join(',')}
    >
      <button
        type="button"
        data-testid="dash-ack"
        onClick={() => props.onAcknowledgeAlarm?.('alarm-7')}
      >
        ACK
      </button>
      <button
        type="button"
        data-testid="dash-exec"
        onClick={() => props.onExecuteCommand?.('SET_MODE', { mode: 'SAFE' })}
      >
        EXEC
      </button>
    </div>
  ),
}));

vi.mock('../fdir/FDIRChecklistPanel', () => ({
  FDIRChecklistPanel: (props: {
    scenario?: { id: string };
    satelliteState?: { timestamp?: number };
    onCompleteScenario?: () => void;
    onRestartScenario?: () => void;
  }) => (
    <div
      data-testid="panel-checklist"
      data-scenario={String(props.scenario?.id)}
      data-state-ts={String(props.satelliteState?.timestamp)}
    >
      <button type="button" data-testid="fdir-complete" onClick={props.onCompleteScenario}>
        DONE
      </button>
      <button type="button" data-testid="fdir-restart" onClick={props.onRestartScenario}>
        RESTART
      </button>
    </div>
  ),
}));

vi.mock('../spaceweather/SpaceWeatherHUDModal', () => ({
  SpaceWeatherHUDModal: (props: {
    state?: { timestamp?: number };
    onClose?: () => void;
  }) => (
    <div data-testid="panel-wx-modal" data-state-ts={String(props.state?.timestamp)}>
      <div className="od-dialog-backdrop fixed inset-0 z-50">
        <div className="od-dialog-surface">
          <button type="button" data-testid="wx-close" onClick={props.onClose}>
            CLOSE
          </button>
        </div>
      </div>
    </div>
  ),
}));

// ── helpers ─────────────────────────────────────────────────────────────────

const COUNTDOWN: ClockView = {
  phase: 'COUNTDOWN',
  metDisplay: 'T+000:00:00',
  tMinusDisplay: 'T-00:10',
  tetDisplay: '000:59:50',
  running: true,
};

const IN_FLIGHT: ClockView = {
  phase: 'NOMINAL_OPS',
  metDisplay: 'T+000:12:34',
  tMinusDisplay: null,
  tetDisplay: '001:12:24',
  running: false,
};

/** Frame covering every telemetered channel the roster docks. */
const FULL_STATE: FrameState = {
  timestamp: 1_000,
  attitude: { rollDeg: 1.5, pitchDeg: -2.5, yawDeg: 3.5, ratesDegS: [0.1, 0.2, 0.3] },
  reactionWheels: [
    { id: 1, speedRpm: 1200 },
    { id: 2, speedRpm: 1300, currentDrawAmps: 1.1 },
    { id: 3, speedRpm: 1400 },
    { id: 4, speedRpm: 1500 },
  ],
  starTrackers: [{ id: 1, locked: true }],
  battery: {
    busVoltageV: 28.1,
    stateOfChargePct: 76,
    totalCurrentAmps: 9.4,
    netPowerWatts: 120,
    cells: [{ temperatureC: 22.5 }],
  },
  solarArrays: [
    { panel: 'Port', currentAmps: 6.1 },
    { panel: 'Starboard', currentAmps: 5.8 },
  ],
  rf: {
    rxSignalDbm: -85,
    snrDb: 14,
    downlinkDataRateKbps: 256,
    carrierLock: true,
    dopplerShiftHz: -1200,
    txPowerDbm: 33,
    uplinkDataRateKbps: 32,
    bitErrorRate: 0.00001,
    frequencyMhz: 2250,
  },
  altitudeKm: 552.5,
  velocityKmS: 7.58,
  globalHealth: 96,
  spaceWeather: { kpIndex: 3.2 },
  thermalNodes: [{ temperatureC: 21.4 }],
};

const frame = (timestamp: number, state: Omit<FrameState, 'timestamp'>): Frame => ({
  state: { timestamp, ...state },
});

const pushHistory = (frames: Frame[]): void => {
  h.snap.history = frames;
};

const consoleSection = (position: ConsolePositionId): HTMLElement =>
  screen.getByTestId(`console-${position}`);

/** The tile order ConsoleLayout owes a position's roster. The clock tile is
 *  ConsoleLayout's own (not a mocked child), so it pins by its built-in id. */
const MARKER_BY_KIND: Record<PanelKind, string[]> = {
  clock: ['big-clock-primary'],
  alarms: ['panel-alarms'],
  strip: ['panel-strip'],
  map: ['panel-map', 'panel-passlut'],
  telemetry: ['panel-telemetry'],
  checklist: ['panel-checklist'],
  spacewx: ['spacewx-open-btn'],
};

const ALL_MARKERS = new Set<string>(Object.values(MARKER_BY_KIND).flat());

const expectedMarkers = (pos: ConsolePosition): string[] =>
  pos.panels.flatMap((panel) => MARKER_BY_KIND[panel.kind]);

const markersOf = (root: ParentNode): string[] =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-testid]'))
    .map((el) => el.getAttribute('data-testid') ?? '')
    .filter((id) => ALL_MARKERS.has(id));

/**
 * Resolve a strip-bank region by accessible name.
 *
 * The dead-stub region's name now carries its not-telemetered qualifier (K3R-49),
 * so callers pass the qualified name. `tileByLabel` stays a raw CSS query
 * because `aria-label` values contain spaces and punctuation that would need
 * escaping inside a selector.
 */
const tileByLabel = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`section[aria-label="${label}"]`);

/** The qualified name of the not-telemetered stub region for a bank. */
const stubRegionLabel = (title: string, count: number): string =>
  `${title} engineering strips — ${count} channel${count === 1 ? '' : 's'} not telemetered`;

/** Let every React.lazy tile (mocked chunk) resolve and commit. */
const settleLazyTiles = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

beforeEach(() => {
  // The modal store is REAL (not mocked): the space-weather tile now opens
  // the registered `spaceweather` def through it. Reset between cases so a
  // flag set by one case can never leak an open dialog into the next.
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
  h.clock = { ...COUNTDOWN };
  h.snap = {
    state: {
      timestamp: 1_700_000_000_000,
      missionTimeSeconds: 42,
      altitudeKm: 550,
      latitudeDeg: 12.5,
      longitudeDeg: -77.25,
      spacecraftModel: { id: 'test-bus' },
    },
    history: [],
    alarms: [],
    isLive: true,
    playbackIndex: 0,
    version: 1,
  };
  h.scenario = { id: 'loss-of-lock', name: 'Loss of downlink lock' };
  h.scenarioRunId = 3;
  h.telemetry = { kp: undefined };
  h.passOptions = null;
  h.stationCount = 0;
  h.calls = {
    acknowledgeAlarm: [],
    executeCommand: [],
    completeScenario: 0,
    completeScenarioTiming: [] as unknown[],
    restartScenario: 0,
  };
});

afterEach(() => {
  cleanup();
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
  vi.unstubAllEnvs();
  // The recording store is a module-level source shared with panelSampling's
  // suit; a case that loads one must never leak into the next (same reset the
  // shipped recording suites do in their own afterEach).
  clearRecording();
  // Same discipline for the active spacecraft profile (channelResolver
  // singleton): the profile-active cases below set it mid-render, and every
  // other case in this file pins no-profile (bundled catalog) behaviour.
  setActiveProfile(null);
});

// ── tests ───────────────────────────────────────────────────────────────────

describe('ConsoleLayout · position resolution', () => {
  it('renders an honest error tile — and no console — for an off-roster position', () => {
    const notAConsole: string = 'CAPCOM';
    render(<ConsoleLayout position={notAConsole as ConsolePositionId} className="h-full" />);

    const tile = screen.getByTestId('console-unknown');
    expect(tile.textContent).toBe('Console position not in roster: CAPCOM');
    expect(tile.classList.contains('mcc-panel')).toBe(true);
    expect(tile.classList.contains('h-full')).toBe(true);
    // The roster never renders: no identity placard, no clock, no tiles.
    expect(screen.queryByTestId('console-callsign')).toBeNull();
    expect(screen.queryByTestId('identity-clock-primary')).toBeNull();
    expect(markersOf(document.body)).toEqual([]);
  });

  it('is case-sensitive: a lower-cased deep-link id is not a console', () => {
    const lower: string = 'eps';
    render(<ConsoleLayout position={lower as ConsolePositionId} />);
    expect(screen.getByTestId('console-unknown').textContent).toContain('eps');
  });

  it('builds the labelled, responsive region + status band for a roster position', async () => {
    render(<ConsoleLayout position="FLIGHT" className="console-shell" />);
    const section = consoleSection('FLIGHT');

    // A02 MINOR-5: the workspace tab bar targets this id via aria-controls.
    expect(section.getAttribute('id')).toBe('mcc-console-FLIGHT');
    expect(section.getAttribute('aria-label')).toBe('FLIGHT console');
    expect(section.tagName).toBe('SECTION');
    expect(section.classList.contains('bg-mcc-void')).toBe(true);
    expect(section.classList.contains('@container')).toBe(true);
    expect(section.classList.contains('console-shell')).toBe(true);

    const placard = screen.getByTestId('console-callsign');
    expect(placard.textContent).toBe('FLIGHT');
    const aside = screen.getByRole('complementary', { name: 'Console status and mission clock' });
    expect(aside.textContent).toContain('FLIGHT desk');
    expect(aside.textContent).toContain('Flight Director');
    expect(aside.textContent).toContain('Overall mission authority');

    // Status and instruments are separately arranged; the instrument grid
    // responds to the console width instead of the viewport behind the rail.
    expect(aside.nextElementSibling?.classList.contains('@2xl:grid-cols-2')).toBe(true);
    await settleLazyTiles();
  });
});

describe('ConsoleLayout · roster → tiles', () => {
  it('docks exactly one tile per roster panel, in roster order, for all six positions', async () => {
    pushHistory([frame(1_000, FULL_STATE), frame(2_000, FULL_STATE)]);
    for (const pos of CONSOLE_POSITIONS) {
      const { unmount } = render(<ConsoleLayout position={pos.id} />);
      const expected = expectedMarkers(pos);
      await waitFor(
        () => {
          expect(markersOf(consoleSection(pos.id))).toEqual(expected);
        },
        { timeout: 2_000 },
      );
      unmount();
    }
  });

  it('keeps the named MASTER ALARM region without adding a second visible frame', () => {
    render(<ConsoleLayout position="EPS" />);
    const frameEl = tileByLabel('MASTER ALARM');
    expect(frameEl?.getAttribute('class') ?? '').not.toContain('mcc-panel');
    expect(frameEl?.querySelector('[data-testid="panel-alarms"]')).not.toBeNull();
  });

  it('honours an explicit panel title override on a tile frame', async () => {
    render(<ConsoleLayout position="FLIGHT" />);
    const clockTile = tileByLabel('MISSION ELAPSED TIME');
    expect(clockTile?.textContent ?? '').toContain('T-00:10');
    expect(clockTile?.textContent ?? '').toContain('TET 000:59:50');
    expect(tileByLabel('ORBIT / GROUND TRACK')).not.toBeNull();
    // No roster position titles its alarm tile → the kind default wins.
    expect(tileByLabel('MASTER ALARM')).not.toBeNull();
    await settleLazyTiles();
  });
});

describe('ConsoleLayout · strip banks from the 1 Hz history', () => {
  it('feeds each strip bank under its panel title, in channelIds order, with per-channel samples', () => {
    pushHistory([
      frame(1_000, {
        battery: {
          busVoltageV: 28.1,
          stateOfChargePct: 76,
          totalCurrentAmps: 9.4,
          netPowerWatts: 120,
          cells: [{ temperatureC: 22.5 }],
        },
        solarArrays: [
          { panel: 'Port', currentAmps: 6.1 },
          { panel: 'Starboard', currentAmps: 5.8 },
        ],
      }),
      frame(2_000, {
        battery: {
          busVoltageV: 27.9,
          stateOfChargePct: 75,
          totalCurrentAmps: 9.8,
          netPowerWatts: 118,
          cells: [{ temperatureC: 22.7 }],
        },
        solarArrays: [
          { panel: 'Port', currentAmps: 6.2 },
          { panel: 'Starboard', currentAmps: 5.7 },
        ],
      }),
    ]);
    render(<ConsoleLayout position="EPS" />);

    const banks = screen.getAllByTestId('panel-strip');
    expect(banks.length).toBe(2);
    const [power, solar] = banks as [HTMLElement, HTMLElement];
    expect(power.getAttribute('data-subsystem')).toBe('POWER & BATTERY');
    // NEW-BATTC2: eps-batt-t2 rides the same byIdentity() positional fallback as
    // eps-batt-t here (the fixture cells are id-less), so both plot members[0].
    // NEW-IDFIXTURES will give these cells real ids and delete that tail.
    expect(power.getAttribute('data-channels')).toBe('eps-bus-v,eps-soc,eps-load-i,eps-batt-t,eps-batt-t2');
    expect(power.getAttribute('data-points')).toBe('2,2,2,2,2');
    expect(power.getAttribute('data-units')).toBe('V,%,A,°C,°C');
    expect(solar.getAttribute('data-subsystem')).toBe('SOLAR GENERATION');
    expect(solar.getAttribute('data-channels')).toBe('eps-sa-cur-p,eps-sa-cur-s,eps-net-p');
    expect(solar.getAttribute('data-points')).toBe('2,2,2');
  });

  it('drops channels with no telemetered value in ANY frame instead of fabricating a trace', () => {
    // eps-soc is absent from every frame and eps-batt-t has no cell array in
    // any frame → both stay honest NO DATA stubs. The non-finite bus-voltage
    // sample in frame 2 is filtered per sample, not per channel.
    pushHistory([
      frame(1_000, {
        battery: { busVoltageV: 28.1, totalCurrentAmps: 9.4, netPowerWatts: 120, cells: [] },
        solarArrays: [{ panel: 'Port', currentAmps: 6.1 }],
      }),
      frame(2_000, {
        battery: {
          busVoltageV: Number.NaN,
          totalCurrentAmps: 9.9,
          netPowerWatts: 118,
          cells: [],
        },
        solarArrays: [{ panel: 'Port', currentAmps: 6.2 }],
      }),
    ]);
    render(<ConsoleLayout position="EPS" />);

    const [power, solar] = screen.getAllByTestId('panel-strip') as [
      HTMLElement,
      HTMLElement,
    ];
    expect(power.getAttribute('data-channels')).toBe('eps-bus-v,eps-load-i');
    expect(power.getAttribute('data-points')).toBe('1,2');
    expect(solar.getAttribute('data-channels')).toBe('eps-sa-cur-p,eps-net-p');
    expect(solar.getAttribute('data-points')).toBe('2,2');
    expect(screen.getByTestId('strip-nodata-eps-soc').textContent).toContain(
      'not telemetered',
    );
    expect(screen.getByTestId('strip-nodata-eps-batt-t')).not.toBeNull();
    expect(screen.getByTestId('strip-nodata-eps-sa-cur-s')).not.toBeNull();
    expect(screen.queryByTestId('strip-nodata-eps-bus-v')).toBeNull();
  });

  it('an all-dead bank carries the header itself and an honest NO DOWNLINK count', async () => {
    pushHistory([]);
    render(<ConsoleLayout position="SCIENCE" />);

    const bank = tileByLabel(stubRegionLabel('PAYLOAD HEALTH', 4));
    expect(bank?.textContent ?? '').toContain('4 ch · No downlink');
    expect(bank?.textContent ?? '').toContain('PAYLOAD HEALTH');
    expect(screen.getAllByTestId(/^strip-nodata-/).length).toBe(4);
    // No StackedStripPanel at all when nothing is live.
    expect(screen.queryByTestId('panel-strip')).toBeNull();
    await settleLazyTiles();
  });

  it('a mixed bank folds the NO DATA stubs into the strip column and drops the header', async () => {
    pushHistory([frame(1_000, { thermalNodes: [{ temperatureC: 21.4 }] })]);
    render(<ConsoleLayout position="SCIENCE" />);

    const strip = screen.getByTestId('panel-strip') as HTMLElement;
    expect(strip.getAttribute('data-subsystem')).toBe('PAYLOAD HEALTH');
    expect(strip.getAttribute('data-channels')).toBe('sci-bay-temp');
    const bank = tileByLabel(stubRegionLabel('PAYLOAD HEALTH', 3));
    expect(bank?.getAttribute('aria-label')).toBe(stubRegionLabel('PAYLOAD HEALTH', 3));
    expect(bank?.textContent ?? '').not.toMatch(/no downlink/i);
    // K3R-49 (D37 ticket) — DEFECT FIXED, pin rewritten to the new contract.
    // Previously the dead-stub section and the live StackedStripPanel were
    // SIBLING landmarks both named "PAYLOAD HEALTH engineering strips", so
    // getByLabelText / getByRole('region', {name}) was ambiguous for every
    // consumer of a mixed console and a screen reader could not distinguish the
    // live bank from the not-telemetered stubs. ConsoleLayout now qualifies the
    // stub region with its channel count and a not-telemetered qualifier, so the
    // two names are distinct and the pin asserts THAT.
    const stubRegion = screen.getByRole('region', {
      name: stubRegionLabel('PAYLOAD HEALTH', 3),
    });
    expect(stubRegion).toBeTruthy();
    // StackedStripPanel is a React.lazy tile: await its chunk BEFORE querying for
    // the region it renders, or the live bank is not in the DOM yet.
    await settleLazyTiles();
    // The live panel keeps the unqualified name, and it is now UNIQUE on the page.
    expect(
      screen.getAllByRole('region', { name: 'PAYLOAD HEALTH engineering strips' })
    ).toHaveLength(1);
    // No two regions in this mixed bank share an accessible name.
    const names = screen
      .getAllByRole('region')
      .map((el) => el.getAttribute('aria-label'))
      .filter((n): n is string => n !== null);
    expect(new Set(names).size).toBe(names.length);
    expect(screen.getByTestId('strip-nodata-sci-cam-current')).not.toBeNull();
    expect(screen.getByTestId('strip-nodata-sci-data-rate')).not.toBeNull();
    expect(screen.getByTestId('strip-nodata-sci-nadir-error')).not.toBeNull();
    expect(screen.queryByTestId('strip-nodata-sci-bay-temp')).toBeNull();
    await settleLazyTiles();
  });
});

// ── G1 profile-active strips: curated ∩ profile derivation ───────────────────
//
// The suites above pin no-profile (bundled catalog) behaviour byte-for-byte.
// Under an active spacecraft profile (channelResolver.setActiveProfile),
// StripTile resolves each curated id through getChannel, so the profile's
// channel set defines the tile: curated ids the profile does not declare
// drop silently (the profile IS the spacecraft definition), and a panel
// whose whole curation is absent renders the explicit empty state — header
// plus "No channels for this position in the active spacecraft profile" —
// instead of a bare empty div indistinguishable from a rendering failure.
// Present-but-dark channels (declared, no extractor) keep the NO DATA stub.
// The deferred "PROFILE CHANNELS" strip for profile-only ids (adcs-mag-x
// etc.) is out of scope here.

describe('ConsoleLayout · strips under an active spacecraft profile', () => {
  const EMPTY_LINE = 'No channels for this position in the active spacecraft profile';
  const emptyRegionLabel = (title: string): string =>
    `${title} engineering strips — no channels for this position in the active spacecraft profile`;

  /**
   * The shipped example profile's channel set, compiled through the real
   * parser — the same six declarations `tests/unit/exampleCubesatProfile.test.ts`
   * pins against the YAML file. Compiled from an inline document here because
   * this suite is co-located with the component (fs reads + the yaml parser
   * belong to the tests/unit suite, not the jsdom component suite): ttc-snr,
   * eps-batt-t2, comms-tx telemetered (re-labelled); adcs-mag-x,
   * adcs-gyro-bias, sci-det-counts dark.
   */
  const compileExampleProfile = () => {
    const result = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'example-cubesat',
      name: 'Example 3U CubeSat (fictional)',
      channels: [
        { id: 'ttc-snr', title: 'DOWNLINK Eb/N0', unit: 'dB', range: { min: 0, max: 25 }, limits: { redlineLow: 5, warnLow: 8 }, nominalValue: 15, extractor: 'ttc-snr' },
        { id: 'eps-batt-t2', title: 'BATT-2 CELL TEMP', unit: '°C', range: { min: -20, max: 60 }, limits: { redlineLow: -10, warnLow: 0, warnHigh: 40, redlineHigh: 55 }, nominalValue: 18, extractor: 'eps-batt-t2' },
        { id: 'comms-tx', title: 'S-BAND TX POWER', unit: 'dBm', range: { min: 15, max: 40 }, limits: { redlineLow: 20, warnLow: 25, warnHigh: 35, redlineHigh: 38 }, nominalValue: 30, extractor: 'comms-tx' },
        { id: 'adcs-mag-x', title: 'MAG X BODY FIELD', unit: 'nT', range: { min: -60000, max: 60000 }, nominalValue: 0 },
        { id: 'adcs-gyro-bias', title: 'GYRO BIAS X', unit: 'deg/hr', range: { min: -5, max: 5 }, nominalValue: 0, limits: { warnLow: -1, warnHigh: 1 } },
        { id: 'sci-det-counts', title: 'PARTICLE DETECTOR COUNTS', unit: 'cps', range: { min: 0, max: 5000 }, nominalValue: 1200, limits: { warnLow: 200, warnHigh: 4000 } },
      ],
      faults: {
        enabled: ['RW2_BEARING_DEGRADATION', 'BATTERY_CELL2_THERMAL_RUNAWAY', 'COMMS_LINK_LOSS'],
        defaults: { COMMS_LINK_LOSS: 1.2 },
      },
    });
    expect(
      result.problems,
      `example-profile fixture must compile cleanly, got: ${JSON.stringify(result.problems)}`,
    ).toEqual([]);
    if (!result.profile) throw new Error('example-profile fixture rejected');
    return result.profile;
  };

  it('FLIGHT: BUS INTEGRITY SUMMARY (flt-*) has empty intersection and says so explicitly', async () => {
    setActiveProfile(compileExampleProfile());
    render(<ConsoleLayout position="FLIGHT" />);

    const empty = screen.getByTestId('strip-empty-BUS INTEGRITY SUMMARY');
    expect(empty.textContent).toBe(EMPTY_LINE);
    // The tile header survives: a named region, not a bare div.
    expect(tileByLabel(emptyRegionLabel('BUS INTEGRITY SUMMARY'))).not.toBeNull();
    // No live bank — the flt-* curation is absent from this profile, so BUS
    // INTEGRITY SUMMARY plots nothing live (T4 pin rewrite: this first
    // assertion survives verbatim; only the stub assertion below changed).
    expect(screen.queryAllByTestId('panel-strip')).toHaveLength(0);
    // T4 PIN REWRITE (deliberate): previously this asserted
    // `queryByTestId(/^strip-nodata-/)` was null — the absent curated ids
    // dropped silently and no stubs existed anywhere on FLIGHT. FLIGHT now
    // ALSO docks the synthetic PROFILE CHANNELS tile LAST (design: one
    // derived strip through the unchanged StripTile), carrying exactly the
    // three profile-only ids this profile declares and no floor renders
    // (adcs-mag-x, adcs-gyro-bias, sci-det-counts) — all dark, so each is an
    // honest NO DATA stub under the T4 stub-region name, with the
    // "3 ch · No downlink" header. The BUS INTEGRITY empty state above is
    // unchanged; what changed is only that profile-only ids are no longer
    // invisible.
    const profileRegion = tileByLabel(stubRegionLabel('PROFILE CHANNELS', 3));
    expect(profileRegion?.getAttribute('aria-label')).toBe(
      'PROFILE CHANNELS engineering strips — 3 channels not telemetered',
    );
    expect(profileRegion?.textContent ?? '').toContain('3 ch · No downlink');
    expect(profileRegion?.textContent ?? '').toContain('PROFILE CHANNELS');
    for (const id of ['adcs-mag-x', 'adcs-gyro-bias', 'sci-det-counts']) {
      expect(screen.getByTestId(`strip-nodata-${id}`)).not.toBeNull();
    }
    expect(screen.getAllByTestId(/^strip-nodata-/)).toHaveLength(3);
    // Region names stay unique (K3R-49): neither live bank exists here, and
    // the empty + profile-stub regions carry distinct names.
    const names = screen
      .getAllByRole('region')
      .map((el) => el.getAttribute('aria-label'))
      .filter((n): n is string => n !== null);
    expect(new Set(names).size).toBe(names.length);
    await settleLazyTiles();
  });

  it('EPS: SOLAR GENERATION is empty under the profile while POWER & BATTERY plots eps-batt-t2; absent ids omit silently', () => {
    setActiveProfile(compileExampleProfile());
    pushHistory([frame(1_000, FULL_STATE), frame(2_000, FULL_STATE)]);
    render(<ConsoleLayout position="EPS" />);

    expect(screen.getByTestId('strip-empty-SOLAR GENERATION').textContent).toBe(EMPTY_LINE);
    expect(screen.queryByTestId('strip-empty-POWER & BATTERY')).toBeNull();
    expect(screen.getAllByTestId(/^strip-empty-/)).toHaveLength(1);

    // The one curated id the profile declares telemetered plots normally —
    // under the profile's own re-labelled def (extractor identity is pinned
    // by tests/unit/exampleCubesatProfile.test.ts).
    const banks = screen.getAllByTestId('panel-strip');
    expect(banks).toHaveLength(1);
    const [power] = banks as [HTMLElement];
    expect(power.getAttribute('data-subsystem')).toBe('POWER & BATTERY');
    expect(power.getAttribute('data-channels')).toBe('eps-batt-t2');
    expect(power.getAttribute('data-points')).toBe('2');
    expect(power.getAttribute('data-units')).toBe('°C');

    // Individual absences are silent omission (profile IS the definition):
    // no NO DATA stubs for eps-bus-v / eps-soc / eps-load-i / eps-batt-t.
    expect(screen.queryByTestId(/^strip-nodata-/)).toBeNull();
  });

  it('GNC: ADCS ATTITUDE and REACTION WHEEL CLUSTER both render the explicit empty line', () => {
    setActiveProfile(compileExampleProfile());
    render(<ConsoleLayout position="GNC" />);

    expect(screen.getByTestId('strip-empty-ADCS ATTITUDE').textContent).toBe(EMPTY_LINE);
    expect(screen.getByTestId('strip-empty-REACTION WHEEL CLUSTER').textContent).toBe(EMPTY_LINE);
    expect(screen.getAllByTestId(/^strip-empty-/)).toHaveLength(2);
    expect(screen.queryAllByTestId('panel-strip')).toHaveLength(0);
  });

  it('SCIENCE: PAYLOAD HEALTH renders the explicit empty line (its sci-* curation is absent, not dark)', async () => {
    setActiveProfile(compileExampleProfile());
    render(<ConsoleLayout position="SCIENCE" />);

    expect(screen.getByTestId('strip-empty-PAYLOAD HEALTH').textContent).toBe(EMPTY_LINE);
    expect(tileByLabel(emptyRegionLabel('PAYLOAD HEALTH'))).not.toBeNull();
    expect(screen.queryByTestId(/^strip-nodata-/)).toBeNull();
    await settleLazyTiles();
  });

  it('a present-but-dark channel stays a NO DATA stub — only wholesale absence is the empty line', () => {
    // A profile declaring ONLY eps-soc, dark (no extractor key): the curated
    // POWER & BATTERY panel intersects at exactly that one present-but-dark
    // channel, so it must keep the stub path — NOT the empty state, which
    // would claim the position has no channels at all.
    const result = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'dark-soc-probe',
      name: 'Dark SoC probe',
      channels: [
        { id: 'eps-soc', title: 'BATTERY SoC (bench rig offline)', unit: '%', range: { min: 0, max: 100 } },
      ],
    });
    expect(result.problems).toEqual([]);
    if (!result.profile) throw new Error('dark-soc probe fixture rejected');
    setActiveProfile(result.profile);
    pushHistory([frame(1_000, FULL_STATE)]);
    render(<ConsoleLayout position="EPS" />);

    expect(screen.getByTestId('strip-nodata-eps-soc').textContent).toContain('not telemetered');
    const bank = tileByLabel(stubRegionLabel('POWER & BATTERY', 1));
    expect(bank?.textContent ?? '').toContain('1 ch · No downlink');
    expect(screen.queryByTestId('strip-empty-POWER & BATTERY')).toBeNull();
    // The wholly-absent neighbour panel still gets the explicit empty line.
    expect(screen.getByTestId('strip-empty-SOLAR GENERATION').textContent).toBe(EMPTY_LINE);
    expect(screen.queryByTestId('panel-strip')).toBeNull();
  });

  it('re-renders on profile activation after mount, and restores the bundled bank when the profile clears', () => {
    // Boot renders with the bundled catalog and swaps the profile in when the
    // fetch settles (main.tsx ProfileGate). StripTile's revision subscription
    // must carry that swap into the tiles: no remount, no stale defs.
    pushHistory([frame(1_000, FULL_STATE)]);
    const { unmount } = render(<ConsoleLayout position="EPS" />);
    const [bundled] = screen.getAllByTestId('panel-strip') as [HTMLElement];
    expect(bundled.getAttribute('data-channels')).toBe('eps-bus-v,eps-soc,eps-load-i,eps-batt-t,eps-batt-t2');
    expect(screen.queryByTestId(/^strip-empty-/)).toBeNull();

    act(() => {
      setActiveProfile(compileExampleProfile());
    });
    expect(screen.getByTestId('strip-empty-SOLAR GENERATION').textContent).toBe(EMPTY_LINE);
    const [profiled] = screen.getAllByTestId('panel-strip') as [HTMLElement];
    expect(profiled.getAttribute('data-channels')).toBe('eps-batt-t2');

    act(() => {
      setActiveProfile(null);
    });
    const [restored] = screen.getAllByTestId('panel-strip') as [HTMLElement];
    expect(restored.getAttribute('data-channels')).toBe('eps-bus-v,eps-soc,eps-load-i,eps-batt-t,eps-batt-t2');
    expect(screen.queryByTestId(/^strip-empty-/)).toBeNull();
    unmount();
  });

  // ── T4: the synthetic PROFILE CHANNELS tile (FLIGHT only, docked LAST) ──────
  //
  // Design: `profileOnly = activeCatalog − union(CONSOLE_POSITIONS channelIds
  // ∪ SUBSYSTEMS.channels ∪ TREND_CHANNEL_IDS)` in profile order (pure helper
  // `panelSampling.deriveProfileOnlyChannelIds`, pinned in panelSampling.test).
  // When non-empty it docks LAST on FLIGHT as ONE synthetic
  // `{kind:'strip', title:'PROFILE CHANNELS'}` through the unchanged StripTile:
  // telemetered (alias) ids plot live, dark ids keep NO DATA stubs, and a
  // loaded recording promotes a recorded profile-only column. It is NOT in
  // the static roster, so the bundled/default catalogs (remainder []) dock
  // nothing extra, and non-FLIGHT positions never gain the tile.

  it('T4 mixed alias+dark: a telemetered alias plots LIVE in PROFILE CHANNELS and is not duplicated in BUS INTEGRITY', () => {
    // plt-tx aliases the shipped comms-tx extractor; sci-det-counts stays
    // dark. The curated flt-* ids are absent from this profile, so BUS
    // INTEGRITY keeps its T3 explicit empty line — the alias must appear
    // ONLY under PROFILE CHANNELS, never folded into the BUS bank.
    const result = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'alias-dark-probe',
      name: 'Alias + dark probe',
      channels: [
        { id: 'plt-tx', title: 'PAYLOAD TX PRIME', unit: 'dBm', range: { min: 15, max: 40 }, nominalValue: 30, extractor: 'comms-tx' },
        { id: 'sci-det-counts', title: 'PARTICLE DETECTOR COUNTS', unit: 'cps', range: { min: 0, max: 5000 }, nominalValue: 1200 },
      ],
    });
    expect(result.problems).toEqual([]);
    if (!result.profile) throw new Error('alias+dark fixture rejected');
    setActiveProfile(result.profile);
    pushHistory([frame(1_000, FULL_STATE), frame(2_000, FULL_STATE)]);
    render(<ConsoleLayout position="FLIGHT" />);

    expect(screen.getByTestId('strip-empty-BUS INTEGRITY SUMMARY')).not.toBeNull();
    const banks = screen.getAllByTestId('panel-strip');
    expect(banks).toHaveLength(1);
    const [profileBank] = banks as [HTMLElement];
    expect(profileBank.getAttribute('data-subsystem')).toBe('PROFILE CHANNELS');
    expect(profileBank.getAttribute('data-channels')).toBe('plt-tx');
    expect(profileBank.getAttribute('data-points')).toBe('2');
    expect(profileBank.getAttribute('data-units')).toBe('dBm');
    // The dark remainder rides the same tile's qualified stub region (K3R-49
    // distinct names), with NO "No downlink" header on a mixed bank.
    const stubRegion = tileByLabel(stubRegionLabel('PROFILE CHANNELS', 1));
    expect(stubRegion?.getAttribute('aria-label')).toBe(
      'PROFILE CHANNELS engineering strips — 1 channel not telemetered',
    );
    expect(stubRegion?.textContent ?? '').not.toMatch(/no downlink/i);
    expect(screen.getByTestId('strip-nodata-sci-det-counts')).not.toBeNull();
    // No duplication: the alias id lives in exactly one bank on the console
    // (live here — never a stub, never folded into BUS INTEGRITY).
    expect(screen.queryByTestId('strip-nodata-plt-tx')).toBeNull();
    const names = screen
      .getAllByRole('region')
      .map((el) => el.getAttribute('aria-label'))
      .filter((n): n is string => n !== null);
    expect(new Set(names).size).toBe(names.length);
  });

  it('T4: non-FLIGHT positions dock no PROFILE CHANNELS tile even when profile-only ids exist', () => {
    setActiveProfile(compileExampleProfile());
    pushHistory([frame(1_000, FULL_STATE)]);
    render(<ConsoleLayout position="EPS" />);

    expect(screen.queryByTestId('strip-nodata-adcs-mag-x')).toBeNull();
    expect(screen.queryByTestId('strip-nodata-adcs-gyro-bias')).toBeNull();
    expect(screen.queryByTestId('strip-nodata-sci-det-counts')).toBeNull();
    expect(tileByLabel(stubRegionLabel('PROFILE CHANNELS', 3))).toBeNull();
    // EPS itself is unchanged by T4: SOLAR GENERATION empty line, POWER &
    // BATTERY live on eps-batt-t2 only.
    expect(screen.getByTestId('strip-empty-SOLAR GENERATION')).not.toBeNull();
    const [power] = screen.getAllByTestId('panel-strip') as [HTMLElement];
    expect(power.getAttribute('data-subsystem')).toBe('POWER & BATTERY');
    expect(power.getAttribute('data-channels')).toBe('eps-batt-t2');
  });

  it('T4: the PROFILE CHANNELS tile appears/disappears when the profile swaps after mount', () => {
    // Boot = bundled catalog (remainder []): no synthetic tile. The profile
    // fetch settling (main.tsx ProfileGate) must dock it via the parent's
    // profile-revision subscription — no remount. Clearing the profile must
    // remove it again.
    render(<ConsoleLayout position="FLIGHT" />);
    expect(screen.queryByTestId('strip-nodata-adcs-mag-x')).toBeNull();
    expect(tileByLabel(stubRegionLabel('PROFILE CHANNELS', 3))).toBeNull();

    act(() => {
      setActiveProfile(compileExampleProfile());
    });
    expect(screen.getByTestId('strip-nodata-adcs-mag-x')).not.toBeNull();
    expect(screen.getByTestId('strip-nodata-adcs-gyro-bias')).not.toBeNull();
    expect(screen.getByTestId('strip-nodata-sci-det-counts')).not.toBeNull();
    expect(tileByLabel(stubRegionLabel('PROFILE CHANNELS', 3))?.textContent ?? '').toContain(
      '3 ch · No downlink',
    );

    act(() => {
      setActiveProfile(null);
    });
    expect(screen.queryByTestId('strip-nodata-adcs-mag-x')).toBeNull();
    expect(tileByLabel(stubRegionLabel('PROFILE CHANNELS', 3))).toBeNull();
    // Back on the bundled catalog the curated BUS INTEGRITY bank is whole
    // again (dark only because this case pushed no history).
    expect(screen.getByTestId('strip-nodata-flt-health')).not.toBeNull();
  });

  it('an estimated-provenance profile channel threads provenance to the strip bank; bundled stays key-less', () => {
    // End-to-end of the docked threading: a profile re-declares the curated
    // flt-alt with provenance 'estimated' (extractor unchanged — metadata
    // never routes). StripTile builds the live StripChannel via the
    // conditional spread, so the bank carries provenance 'estimated' as an
    // OWN key; on the bundled catalog (no active profile) the same bank
    // carries no key at all — the no-key-when-absent invariant
    // (g1SpacecraftProfile.test.ts:366) that keeps bundled rendering
    // byte-identical (no badge node in StripChart). The mock stands in for
    // StackedStripPanel/StripChart; the badge itself is pinned in
    // StripChart.test.tsx.
    const result = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'provenance-probe',
      name: 'Provenance probe',
      channels: [
        { id: 'flt-alt', title: 'ALT ESTIMATE', unit: 'km', range: { min: 0, max: 1000 }, extractor: 'flt-alt', provenance: 'estimated' },
      ],
    });
    expect(result.problems).toEqual([]);
    if (!result.profile) throw new Error('provenance-probe fixture rejected');
    setActiveProfile(result.profile);
    pushHistory([frame(1_000, FULL_STATE), frame(2_000, FULL_STATE)]);
    render(<ConsoleLayout position="FLIGHT" />);
    // flt-alt is BUS INTEGRITY SUMMARY's only intersection with this
    // profile (the other curated flt-* ids are absent → silent omission),
    // and it plots live: the bank carries the declared provenance.
    const [bank] = screen.getAllByTestId('panel-strip') as [HTMLElement];
    expect(bank.getAttribute('data-channels')).toBe('flt-alt');
    expect(bank.getAttribute('data-provenances')).toBe('estimated');
    expect(bank.getAttribute('data-provenance-keys')).toBe('key');
  });

  it('bundled catalog: live strip channels carry no provenance key (byte-identical default)', () => {
    pushHistory([frame(1_000, FULL_STATE)]);
    render(<ConsoleLayout position="FLIGHT" />);
    const [bank] = screen.getAllByTestId('panel-strip') as [HTMLElement];
    expect(bank.getAttribute('data-provenances')).toBe(',,,');
    expect(bank.getAttribute('data-provenance-keys')).toBe('nokey,nokey,nokey,nokey');
  });

  it('T4 recording promotion: a recorded profile-only column plots live through PROFILE CHANNELS', () => {
    // Same fixture shape as the MCC F4 safety net below (`:919-925`-era
    // RECORDED_CSV): a CSV column the recording carries promotes its stub to
    // a live strip — here for the DARK profile-only id adcs-mag-x, which has
    // no twin extractor at all. The recording WINS (samplesForChannel G3
    // branch), so the twin's frames are irrelevant; the other two
    // profile-only ids stay honest stubs.
    setActiveProfile(compileExampleProfile());
    const parsed = parseTelemetryCsv('time,adcs-mag-x\n0,12000\n1,12100\n2,12200\n');
    if (!parsed.ok) throw new Error(`fixture rejected: ${JSON.stringify(parsed.errors)}`);
    loadRecording(parsed.recording);
    render(<ConsoleLayout position="FLIGHT" />);

    const banks = screen.getAllByTestId('panel-strip');
    expect(banks).toHaveLength(1);
    const [profileBank] = banks as [HTMLElement];
    expect(profileBank.getAttribute('data-subsystem')).toBe('PROFILE CHANNELS');
    expect(profileBank.getAttribute('data-channels')).toBe('adcs-mag-x');
    expect(profileBank.getAttribute('data-points')).toBe('3');
    expect(profileBank.getAttribute('data-units')).toBe('nT');
    expect(screen.queryByTestId('strip-nodata-adcs-mag-x')).toBeNull();
    expect(screen.getByTestId('strip-nodata-adcs-gyro-bias')).not.toBeNull();
    expect(screen.getByTestId('strip-nodata-sci-det-counts')).not.toBeNull();
  });
});

// ── MCC F4: one sampling fold, not two ─────────────────────────────────────
//
// THE DEFECT. `ConsoleLayout.StripTile` and `panelSampling.samplesForChannel`
// each carried a byte-equivalent history→sweep fold (old ConsoleLayout:96-118
// vs panelSampling:98-127), and BOTH short-circuited ahead of
// `channelResolver.getPanelExtractor` — the G3 recording branch duplicated
// inline. A one-sided edit, or a third surface wired to one of them, would
// make the docked console and the floating strips disagree about the same
// channel. The docked tile now consumes the single exported fold.
//
// THE SAFETY NET. The viewport assertions below run the REAL StripTile over a
// loaded recording and pin its output byte-for-byte. They PASS on the
// pre-consolidation code (the local fold produced exactly this), which is what
// makes them a refactor net rather than a bug pin; the structural grep is the
// red-first half — it fails on the duplicated fold and passes once the local
// one is gone.

describe('ConsoleLayout · MCC F4 — strips sample through the ONE panelSampling fold', () => {
  /** A valid recording document — the same shape Export CSV produces. */
  const RECORDED_CSV = 'time,eps-bus-v,eps-soc\n0,28,76\n1,27.5,75\n2,27,74\n';

  const loadFixture = (): void => {
    const parsed = parseTelemetryCsv(RECORDED_CSV);
    if (!parsed.ok) throw new Error(`fixture rejected: ${JSON.stringify(parsed.errors)}`);
    loadRecording(parsed.recording);
  };

  it('SAFETY NET: a loaded recording renders on the docked strips exactly as recorded', () => {
    // Characterization: pre-consolidation, StripTile's LOCAL fold produced this
    // output; post-consolidation, panelSampling.samplesForChannel must produce
    // it byte-identically. Either side drifting (timestamps, values, dropped
    // gaps) flips this red.
    loadFixture();
    render(<ConsoleLayout position="EPS" />);
    const [power] = screen.getAllByTestId('panel-strip') as [HTMLElement];
    expect(power.getAttribute('data-subsystem')).toBe('POWER & BATTERY');
    // eps-bus-v + eps-soc are recorded; every other docked channel is omitted
    // by the recording and stays an honest NO DATA stub (never twin-derived).
    expect(power.getAttribute('data-channels')).toBe('eps-bus-v,eps-soc');
    expect(power.getAttribute('data-points')).toBe('3,3');
    expect(power.getAttribute('data-units')).toBe('V,%');
    // The recording WINS over live history — the docked tile never mixes the
    // twin's frames into a recorded series.
    expect(screen.getByTestId('strip-nodata-eps-load-i')).not.toBeNull();
  });

  it('STRUCTURE: the docked console uses the shared sampler (single source)', async () => {
    // Red-first half. This fails on the pre-fix tree (samplesForChannel is
    // DEFINED in ConsoleLayout.tsx and panelSampling is not imported); it
    // passes once the local fold is deleted and the imported one is used.
    // A refactor that silently reintroduces a local copy flips it red again.
    // The rule reads the module SOURCE through vite's `?raw` loader (typed by
    // `vite/client`), so it cannot be mocked away from the component boundary.
    const { default: source } = await import('./ConsoleLayout.tsx?raw');
    expect(source).not.toMatch(/function\s+samplesForChannel\s*\(/);
    expect(source).toMatch(/import\s*\{[^}]*samplesForChannel[^}]*\}\s*from\s*'\.\/panelSampling'/s);
  });
});

describe('ConsoleLayout · mission clock tiles', () => {
  it('shows T- and the caution colour while counting down (hero + placard)', () => {
    render(<ConsoleLayout position="GNC" />);
    const hero = screen.getByTestId('big-clock-primary');
    expect(hero.textContent).toBe('T-00:10');
    expect(hero.classList.contains('text-mcc-caution')).toBe(true);
    expect(tileByLabel('MET / T-BOARD')?.textContent ?? '').toContain('COUNTDOWN');

    const placard = screen.getByTestId('identity-clock-primary');
    expect(placard.textContent).toBe('T-00:10');
    expect(placard.classList.contains('text-mcc-caution')).toBe(true);
    expect(screen.getByText('Clock running')).not.toBeNull();
    expect(screen.getByText('Simulating · 1 Hz')).not.toBeNull();
  });

  it('falls back to MET + info colour once liftoff is behind, and says STANDBY when stopped', () => {
    h.clock = { ...IN_FLIGHT };
    render(<ConsoleLayout position="GNC" />);

    const hero = screen.getByTestId('big-clock-primary');
    expect(hero.textContent).toBe('T+000:12:34');
    expect(hero.classList.contains('text-mcc-caution')).toBe(false);
    expect(hero.classList.contains('text-mcc-info')).toBe(true);
    expect(screen.getByText('Clock stopped')).not.toBeNull();
    expect(screen.getByText('Standby · No downlink')).not.toBeNull();

    const placard = screen.getByTestId('identity-clock-primary');
    expect(placard.textContent).toBe('T+000:12:34');
    expect(placard.classList.contains('text-mcc-info')).toBe(true);
    const aside = screen.getByTestId('console-callsign').closest('aside');
    expect(aside?.textContent ?? '').toContain('NOMINAL OPS');
    expect(aside?.textContent ?? '').toContain('T+000:12:34');
    expect(aside?.textContent ?? '').toContain('001:12:24');
  });

  /**
   * A stopped console must tell the operator how to start it. Verified on
   * 2026-11-29: selecting a scenario leaves PHASE at PRELAUNCH and only BEGIN
   * COUNTDOWN starts the clock — so this is the one instruction that turns
   * "STANDBY / NO DOWNLINK" from "broken" into "waiting for you".
   *
   * Non-vacuity: the second assertion fails if the guidance is rendered
   * unconditionally, which would be wrong (a running console needs no hint).
   */
  it('tells the operator how to start when stopped, and not when running', () => {
    h.clock = { ...IN_FLIGHT }; // running: false
    const { unmount } = render(<ConsoleLayout position="GNC" />);
    expect(screen.getByText(/Begin countdown/i)).toBeTruthy();
    unmount();

    h.clock = { ...COUNTDOWN }; // running: true
    render(<ConsoleLayout position="GNC" />);
    expect(screen.queryByText(/Begin countdown/i)).toBeNull();
  });
});

describe('ConsoleLayout · map tile', () => {
  it('derives track samples, passes a zero altitude through raw, and hides the Kp overlay when telemetry is silent', async () => {
    // W68: this test previously asserted that a zero altitude became 550. That
    // was the magic-literal behaviour CORRECTNESS (F1) removed — `|| 550` also
    // swallowed NaN, inventing an altitude for a frame that carried none, on the
    // surface that decides station visibility. The raw value now reaches
    // computePasses, and the fallback is stated once, in passLut.ts:137
    // (`altitudeKm ?? DEFAULT_LEO_ALTITUDE_KM`), where `0` is a real altitude and
    // only `undefined`/`null` fall back. So a zero here stays zero end to end.
    h.snap.state = { ...h.snap.state, altitudeKm: 0 };
    render(<ConsoleLayout position="FLIGHT" />);

    const wall = screen.getByTestId('panel-map');
    expect(wall.getAttribute('data-track')).toBe('3');
    // Container-query audit: the wall's height responds to the CONSOLE (the
    // @container at ConsoleLayout:582) width via @sm:, not the viewport via
    // sm: — a tile-internal rule gated on viewport width tallens a narrow
    // tile on a wide window and keeps a wide floating tile short.
    const wallBox = wall.parentElement;
    expect(wallBox?.classList.contains('@sm:h-72')).toBe(true);
    expect(wallBox?.classList.contains('sm:h-72')).toBe(false);
    expect(wall.getAttribute('data-alt')).toBe('0');
    expect(wall.getAttribute('data-sclat')).toBe('12.5');
    expect(wall.getAttribute('data-sclon')).toBe('-77.25');
    expect(wall.getAttribute('data-compact')).toBe('true');
    expect(wall.getAttribute('data-kp')).toBe('none');
    // The RAW altitude is forwarded, not the substituted default — this is the
    // assertion that makes the F1 fix observable.
    expect(h.passOptions).toEqual({ altitudeKm: 0 });
    await settleLazyTiles();
  });

  it('passes a NaN altitude through raw to BOTH the wall and computePasses', async () => {
    // The F1 NaN case, against the SHIPPED ConsoleLayout (the case above pins
    // the ZERO case). ConsoleLayoutAltitude.test.tsx covers the same hazard but
    // never renders ConsoleLayout — it re-derives the expression by hand, so
    // reinstating `state.altitudeKm || 550` at ConsoleLayout.tsx:349 or :371
    // left that file green. This case goes through the real component.
    //
    // NaN (a failed integration) is FALSY, so `|| 550` promoted it to a
    // confident 550 km orbit: the wall drew a footprint radius and an
    // "ALT 550 KM" header for a reading that does not exist, and the FLIGHT
    // director's pass LUT filled with passes at up to 27 deg peak elevation.
    h.snap.state = { ...h.snap.state, altitudeKm: Number.NaN };
    render(<ConsoleLayout position="FLIGHT" />);

    const wall = screen.getByTestId('panel-map');
    // `String(NaN)` is 'NaN'; the substituted form would print '550'.
    expect(
      wall.getAttribute('data-alt'),
      'F1: a NaN altitude was promoted to the nominal 550 km before reaching the wall. A NaN must arrive raw so the wall states (or omits) its own fallback.',
    ).toBe('NaN');
    expect(
      h.passOptions,
      'F1: a NaN altitude must reach computePasses raw. `??` names the fallback for absent input only; NaN passes through and yields no passes rather than a fabricated sky.',
    ).toEqual({ altitudeKm: Number.NaN });
    await settleLazyTiles();
  });

  it('maps a live Kp reading (latest value + parsed timestamps) into the wall overlay', async () => {
    const iso = '2026-09-18T00:00:00.000Z';
    h.telemetry = { kp: { latest: { kp: 6.7, timestamp: iso }, fetchedAt: iso } };
    render(<ConsoleLayout position="TTC" />);

    const wall = screen.getByTestId('panel-map');
    expect(wall.getAttribute('data-kp')).toBe('6.7');
    expect(wall.getAttribute('data-kp-ts')).toBe(String(Date.parse(iso)));
    expect(wall.getAttribute('data-alt')).toBe('550');
    await settleLazyTiles();
  });
});

describe('ConsoleLayout · space-weather tile', () => {
  it('keeps the HUD modal unmounted until the dock button opens it, and closes on request', async () => {
    // The tile no longer mounts the HUD itself: it flips the registered
    // `spaceweather` store flag and <ModalLayer> (mounted here as App does)
    // renders the def. Until the click the flag is unset and no HUD exists.
    renderConsoleWithLayer('COMMS');
    expect(screen.queryByTestId('panel-wx-modal')).toBeNull();
    expect(useModalStore.getState().open.spaceweather).toBeUndefined();

    fireEvent.click(screen.getByTestId('spacewx-open-btn'));

    const modal = (await screen.findByTestId('panel-wx-modal')) as HTMLElement;
    expect(useModalStore.getState().open.spaceweather).toBe(true);
    // Same content/props as the old local mount: ctx.state is the live twin
    // state the HUD reads (the registry def renders <SpaceWeatherHUDModal
    // state={ctx.state} onClose={close} />).
    expect(modal.getAttribute('data-state-ts')).toBe(String(h.snap.state.timestamp));

    fireEvent.click(screen.getByTestId('wx-close'));
    await waitFor(() => {
      expect(screen.queryByTestId('panel-wx-modal')).toBeNull();
    });
    expect(useModalStore.getState().open.spaceweather).toBeUndefined();
  });
});

// ── Space-weather tile → registered modal (single registry mount) ───────────
//
// The docked tile used to mount its own unregistered <Modal> from local
// useState (old ConsoleLayout SpaceWxMount): no onClose, so ModalLayer's
// Escape chain never saw it and Modal's backdrop dismissal was inert, and
// opening Tools→Space Weather stacked a SECOND aria-modal dialog with the
// same title. The tile now flips the `spaceweather` store flag and the
// ONE registry mount (modalRegistry def → ModalSlot → Modal with onClose)
// renders the HUD — the same door MissionHeader / the Tools menu use.
//
// Pre-fix trace (why pins (b)/(c) were red by construction): the old mount
// rendered <Modal title="Space weather and orbital environment"> with NO
// onClose prop. Modal.tsx gates backdrop dismissal on onCloseRef.current
// (null ⇒ mousedown/mouseup handlers return early), and ModalLayer's
// Escape dispatcher only closes REGISTERED defs visible via the store —
// the local useState flag was invisible to it. So Escape and backdrop
// click both did nothing, and only the body's own CLOSE button worked.
// No stash/copy red-run was done: the task forbids stash/copy games with
// live foreign edits, and the pre-fix code citation above is sufficient
// falsification. These pins mount the REAL ModalLayer + ModalSlot +
// Modal (only the HUD leaf is mocked, above) beside the console, exactly
// as App composes them (App.tsx:520).

/** Minimal ModalCtx for the registry layer — only the fields the
 *  spaceweather def path touches (`state` for the HUD, the record gates). */
const makeModalCtx = (): ModalCtx =>
  ({
    state: h.snap.state,
    aarRecord: null,
    setAarRecord: vi.fn(),
    clearAarRecord: vi.fn(),
  }) as unknown as ModalCtx;

const renderConsoleWithLayer = (position: ConsolePositionId) =>
  render(
    <>
      <ConsoleLayout position={position} />
      <ModalLayer ctx={makeModalCtx()} />
    </>,
  );

const ariaModalCount = (): number =>
  document.querySelectorAll('[aria-modal="true"]').length;

describe('ConsoleLayout · space-weather tile opens the REGISTERED modal', () => {
  it('(a) tile click opens exactly one dialog — the registered spaceweather def', async () => {
    renderConsoleWithLayer('COMMS');
    expect(screen.queryByTestId('panel-wx-modal')).toBeNull();
    expect(ariaModalCount()).toBe(0);

    fireEvent.click(screen.getByTestId('spacewx-open-btn'));

    // Exactly one aria-modal dialog, and it is the registry's: the store
    // flag is set (the tile flipped it) and the def's title is the name.
    await waitFor(() => {
      expect(useModalStore.getState().open.spaceweather).toBe(true);
      expect(screen.queryByTestId('panel-wx-modal')).not.toBeNull();
    });
    expect(ariaModalCount()).toBe(1);
    const dialog = screen.getByRole('dialog', { name: getModalDef('spaceweather').title });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const modal = screen.getByTestId('panel-wx-modal') as HTMLElement;
    expect(dialog.contains(modal)).toBe(true);
    // Same content/props as the old local mount: ctx.state is the live
    // twin state the HUD reads.
    expect(modal.getAttribute('data-state-ts')).toBe(String(h.snap.state.timestamp));
  });

  it('(b) Escape closes it through ModalLayer (red pre-fix: unregistered, no onClose)', async () => {
    renderConsoleWithLayer('COMMS');
    fireEvent.click(screen.getByTestId('spacewx-open-btn'));
    await screen.findByTestId('panel-wx-modal');
    expect(ariaModalCount()).toBe(1);

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByTestId('panel-wx-modal')).toBeNull();
    });
    expect(ariaModalCount()).toBe(0);
    expect(useModalStore.getState().open.spaceweather).toBeUndefined();
  });

  it('(c) backdrop click closes it through Modal onClose (red pre-fix: onClose omitted)', async () => {
    renderConsoleWithLayer('COMMS');
    fireEvent.click(screen.getByTestId('spacewx-open-btn'));
    await screen.findByTestId('panel-wx-modal');
    expect(ariaModalCount()).toBe(1);

    // Modal dismissal requires press AND release on the same
    // `.od-dialog-backdrop` root (Modal.tsx) — the mocked HUD renders
    // that root, mirroring the real DialogShell body.
    const backdrop = document.querySelector('.od-dialog-backdrop') as HTMLElement;
    expect(backdrop).not.toBeNull();
    fireEvent.mouseDown(backdrop);
    fireEvent.mouseUp(backdrop);

    await waitFor(() => {
      expect(screen.queryByTestId('panel-wx-modal')).toBeNull();
    });
    expect(ariaModalCount()).toBe(0);
    expect(useModalStore.getState().open.spaceweather).toBeUndefined();
  });

  it('opening again via the Tools door cannot stack a second dialog', async () => {
    renderConsoleWithLayer('COMMS');
    fireEvent.click(screen.getByTestId('spacewx-open-btn'));
    await screen.findByTestId('panel-wx-modal');
    expect(ariaModalCount()).toBe(1);

    // The registered door (what Tools → Space Weather flips) while the
    // tile's dialog is already up: the same def/store flag, so still one.
    act(() => {
      useModalStore.getState().openModal('spaceweather');
    });
    // Give React a tick to (not) mount anything new.
    await settleLazyTiles();
    expect(ariaModalCount()).toBe(1);
    expect(screen.getAllByTestId('panel-wx-modal')).toHaveLength(1);
  });
});

// ── F2 cold twin (no spacecraftModel yet) ─────────────────────────────────────
//
// Mirror of MissionTimeline.component.test.tsx:135-153. The FLIGHT roster's
// map tile (MapTile) keys its track memo on the model id INSIDE the
// dependency array (ConsoleLayout.tsx:408) — an unguarded read there throws
// BEFORE deriveTrackSamples can reach its honest no-track face, taking the
// whole console down. The sibling mccReactHygiene F2 scan pins that absence
// textually; this mounts it BEHAVIOURALLY, which is what makes that scan
// assert replace-candidate. The cold case runs through the REAL ConsoleLayout
// (full mount, FLIGHT): every tile still docks, the map tile receives the
// cold frame's raw reading (altitudeKm undefined reaching the wall and
// computePasses, F1-style), and with an empty history the strip banks keep
// their honest NO DOWNLINK face (the harness's existing empty-history
// convention) — nothing invents a track or a model.

describe('ConsoleLayout · F2 cold twin (no spacecraftModel yet)', () => {
  it('SCAN SELF-TEST: the fixture really is cold (a non-null model would pass vacuously)', () => {
    const cold: Partial<TwinState> = {
      timestamp: 1_700_000_000_000,
      missionTimeSeconds: 0,
      altitudeKm: undefined,
      spacecraftModel: undefined,
    };
    expect(cold).not.toHaveProperty('latitudeDeg');
    expect(cold.spacecraftModel).toBeUndefined();
  });

  it('REGRESSION GUARD: rendering FLIGHT with an undefined spacecraftModel does not throw and docks the honest cold face', async () => {
    // Cold twin: no spacecraftModel, no altitude, mission time 0, empty
    // history — the frame the store can commit before the model is attached.
    h.snap.state = {
      timestamp: 1_700_000_000_000,
      missionTimeSeconds: 0,
      altitudeKm: undefined as unknown as number,
      latitudeDeg: 0,
      longitudeDeg: 0,
      spacecraftModel: undefined,
    };
    pushHistory([]);
    let renderError: unknown = null;
    try {
      render(<ConsoleLayout position="FLIGHT" />);
    } catch (e) {
      renderError = e;
    }
    expect(
      renderError,
      'F2: ConsoleLayout threw on a COLD twin frame (`state.spacecraftModel` is undefined). The read sits in the MapTile memo DEPENDENCY ARRAY (ConsoleLayout.tsx:408), so it throws before deriveTrackSamples can reach its honest no-track face — the whole FLIGHT console disappears. Fix: `[memoKey, state.spacecraftModel?.id]`, matching MccWorkspace.tsx:119 and panelRegistry.ts:154.',
    ).toBeNull();

    // The console itself and the clock/alarm tiles dock…
    expect(screen.queryByTestId('console-FLIGHT')).not.toBeNull();
    expect(screen.queryByTestId('big-clock-primary')).not.toBeNull();
    expect(screen.queryByTestId('panel-alarms')).not.toBeNull();
    // …the map tile still docks and receives the cold frame's RAW reading —
    // altitude undefined reaches the wall (no invented 550), and the mocked
    // deriveTrackSamples still yields its 3 samples so the tile proves it
    // rendered THROUGH the memo rather than bailing out early.
    const wall = screen.getByTestId('panel-map');
    expect(wall.getAttribute('data-track')).toBe('3');
    expect(wall.getAttribute('data-alt')).toBe('undefined');
    expect(h.passOptions).toEqual({ altitudeKm: undefined });
    // Empty history → the FLIGHT strip bank (BUS INTEGRITY SUMMARY) keeps its
    // honest not-telemetered face: header + "No downlink" count, no live bank.
    const bank = tileByLabel(stubRegionLabel('BUS INTEGRITY SUMMARY', 4));
    expect(bank?.textContent ?? '').toContain('4 ch · No downlink');
    expect(bank?.textContent ?? '').toContain('BUS INTEGRITY SUMMARY');
    expect(screen.queryByTestId('panel-strip')).toBeNull();
    await settleLazyTiles();
  });

  it('a WARM twin with a real model still renders the map tile (guards the fix against over-correcting to "always undefined")', async () => {
    // beforeEach already restored the warm default (spacecraftModel test-bus,
    // altitudeKm 550) — assert the control mounts with a real model.
    expect(h.snap.state.spacecraftModel?.id).toBe('test-bus');
    render(<ConsoleLayout position="FLIGHT" />);
    const wall = screen.getByTestId('panel-map');
    expect(wall.getAttribute('data-track')).toBe('3');
    expect(wall.getAttribute('data-alt')).toBe('550');
    await settleLazyTiles();
  });
});

describe('ConsoleLayout · lazy dashboard / checklist tiles', () => {
  it('streams the twin snapshot and alarms into the telemetry dashboard and routes its actions to twinStore', async () => {
    h.snap.alarms = [
      { id: 'alarm-7', severity: 'warning', acknowledged: false, cleared: false },
    ];
    render(<ConsoleLayout position="FLIGHT" />);
    // (The lazy Suspense fallback is pinned in the space-weather test above:
    // React.lazy caches its payload per module instance, so a chunk that any
    // earlier test already rendered resolves without a fallback commit.)
    await settleLazyTiles();
    const dash = screen.getByTestId('panel-telemetry');
    expect(dash.getAttribute('data-state-ts')).toBe(String(h.snap.state.timestamp));
    expect(dash.getAttribute('data-alarms')).toBe('alarm-7');

    fireEvent.click(screen.getByTestId('dash-ack'));
    fireEvent.click(screen.getByTestId('dash-exec'));
    expect(h.calls.acknowledgeAlarm).toEqual(['alarm-7']);
    expect(h.calls.executeCommand).toEqual([{ cmd: 'SET_MODE', params: { mode: 'SAFE' } }]);
  });

  it('keys the FDIR checklist off the active scenario and routes its actions to twinStore', async () => {
    render(<ConsoleLayout position="TTC" />);
    expect(tileByLabel('FDIR RESPONSE CHECKLIST')).not.toBeNull();

    await settleLazyTiles();
    const panel = screen.getByTestId('panel-checklist');
    expect(panel.getAttribute('data-scenario')).toBe('loss-of-lock');
    expect(panel.getAttribute('data-state-ts')).toBe(String(h.snap.state.timestamp));

    fireEvent.click(screen.getByTestId('fdir-complete'));
    fireEvent.click(screen.getByTestId('fdir-restart'));
    expect(h.calls.completeScenario).toBe(1);
    expect(h.calls.restartScenario).toBe(1);
  });
});

// ── React-19 pilot: dev-only Profiler around strip tiles ────────────────────
// The strip case wraps StripTile in <Profiler> only when
// import.meta.env.DEV (the vitest default is true), so the callback logs
// `profiler-render strip:<title>` via console.debug per commit. Production
// builds (DEV=false) mount the bare tile — stubbing DEV false across the
// render makes the same EPS console emit nothing, while the strip bank
// itself still docks. console.debug is spied (not mocked away), so the
// callback's own DEV guard is what's under test.
describe('ConsoleLayout · dev-only strip Profiler (React-19 pilot)', () => {
  it('logs profiler-render for a strip tile in a dev build', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    try {
      pushHistory([frame(1_000, FULL_STATE)]);
      vi.stubEnv('DEV', true);
      render(<ConsoleLayout position="EPS" />);

      expect(screen.getAllByTestId('panel-strip')).toHaveLength(2);
      const stripLogs = debug.mock.calls.filter(
        (call) => typeof call[0] === 'string' && call[0].startsWith('profiler-render strip:'),
      );
      expect(stripLogs.length).toBeGreaterThan(0);
      const [message, payload] = stripLogs[0] as [
        string,
        { id: string; phase: string; actualDuration: number; baseDuration: number },
      ];
      expect(message).toMatch(/^profiler-render strip:/);
      expect(payload.id).toMatch(/^strip:/);
      expect(typeof payload.actualDuration).toBe('number');
      expect(typeof payload.baseDuration).toBe('number');
    } finally {
      debug.mockRestore();
    }
  });

  it('emits no profiler-render for the same console in a non-dev build, and the strips still dock', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    try {
      pushHistory([frame(1_000, FULL_STATE)]);
      vi.stubEnv('DEV', false);
      render(<ConsoleLayout position="EPS" />);

      expect(screen.getAllByTestId('panel-strip')).toHaveLength(2);
      const stripLogs = debug.mock.calls.filter(
        (call) => typeof call[0] === 'string' && call[0].startsWith('profiler-render strip:'),
      );
      expect(stripLogs).toEqual([]);
    } finally {
      debug.mockRestore();
    }
  });
});
