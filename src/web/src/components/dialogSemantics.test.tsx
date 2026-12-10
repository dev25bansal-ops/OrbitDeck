/** A tool displayed as a dialog must expose exactly one named modal boundary.
 * Registry-only views get that boundary from <Modal>. Standalone-capable
 * tools keep their own names if the registry does not supply one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SimulinkModelViewerModal } from './mathworks/SimulinkModelViewerModal';
import { MLAnomalyMonitorModal } from './ml/MLAnomalyMonitorModal';
import { RealDataStreamingModal } from './live/RealDataStreamingModal';
import { SpaceWeatherHUDModal } from './spaceweather/SpaceWeatherHUDModal';
import { ScenarioAuthoringModal } from './scenarios/ScenarioAuthoringModal';
import { MultiplayerRoomModal } from './multiplayer/MultiplayerRoomModal';
import { CampaignRunner } from './campaign/CampaignRunner';
import { Modal } from './layout/Modal';
import { TelemetryRingBuffer } from '../utils/telemetryRingBuffer';
import type { SatelliteState } from '../types/satellite';

vi.mock('../services/mlAnomalyDetectorService', () => ({
  mlAnomalyDetectorService: {
    getEffectiveFallbackThreshold: vi.fn(() => 0.55),
    setFallbackThreshold: vi.fn(),
    getModelCatalog: vi.fn(() => ({})),
    getModelStatuses: vi.fn(() => []),
    evaluateTelemetryVectorsBatch: vi.fn(async () => new Map()),
    initialize: vi.fn(async () => []),
    initInFlight: false,
  },
  getTrainedChannelId: vi.fn(() => null),
}));

vi.mock('../services/federatedLearningService', async () => {
  class RoundError extends Error {}
  class FederatedAuthError extends Error {}
  return {
    RoundError,
    FederatedAuthError,
    FEDERATED_PRIVACY_DISCLAIMER: 'not formal DP',
    FEDERATED_ROUND_DISCLAIMER: 'non-private',
    federatedLearningService: {
      trainLocal: vi.fn(),
      sendUpdate: vi.fn(async () => null),
      fetchRoundAccounting: vi.fn(async () => null),
      closeRound: vi.fn(async () => ({ ok: false, error: 'x' })),
      trainAndContributeToRound: vi.fn(async () => null),
    },
  };
});

vi.mock('../services/socketService', () => ({
  getJoinedRoomId: vi.fn(() => null),
  onRoomConnectionChange: vi.fn(() => () => {}),
  onRoomError: vi.fn(() => () => {}),
  onSessionState: vi.fn(() => () => {}),
  disconnectFromRoom: vi.fn(),
  getRoomScopedApiToken: vi.fn(async () => null),
  configureRoomRole: vi.fn(),
  createRoom: vi.fn(),
  joinRoom: vi.fn(),
  getRoomConnection: vi.fn(),
  sendClearFaults: vi.fn(),
  sendHostCommand: vi.fn(),
  sendInjectAnomaly: vi.fn(),
  sendTelecommand: vi.fn(),
}));

vi.mock('../state/twinStore', () => ({
  twinStore: {
    getHistory: vi.fn(() => []),
    getMissionEventJournal: vi.fn(() => []),
    getActiveScenario: vi.fn(() => ({ title: 'Test' })),
    startHosting: vi.fn(),
    stopHosting: vi.fn(),
    startFollowing: vi.fn(),
    stopFollowing: vi.fn(),
  },
}));

vi.mock('../services/liveTelemetryService', () => ({
  liveTelemetryService: {
    getCorpusMetadata: vi.fn(async () => null),
    fetchEsaAdbCatalog: vi.fn(async () => null),
    // The modal now calls this on mount. A mock that omits it makes the
    // component throw on `undefined.then` and the dialog-semantics assertion
    // fails for a fixture reason, not the behaviour it exists to check.
    fetchEsaAdbLabels: vi.fn(async () => null),
    fetchEsaAdbTaxonomy: vi.fn(async () => null),
    fetchLiveStreams: vi.fn(async () => null),
    fetchFleetTles: vi.fn(async () => []),
    getNextEsaTelemetryFrame: vi.fn(async () => null),
    getNextEsaAdbFrame: vi.fn(async () => null),
    opssatCacheIsFresh: vi.fn(() => true),
  },
  probeDatasetPresence: vi.fn(async () => ({ available: false })),
}));

vi.mock('../state/telemetryStore', () => ({
  useTelemetryStore: (sel: (s: unknown) => unknown) =>
    sel({ snapshot: { f107: null, solarWind: null }, feed: { live: false, stale: false, consecutiveFailures: 0, lastSuccessAt: null, datasetsMissing: false } }),
  selectF107: (s: { snapshot: { f107: unknown } }) => s.snapshot.f107,
  selectSolarWind: (s: { snapshot: { solarWind: unknown } }) => s.snapshot.solarWind,
  selectTelemetryFeed: (s: { feed: unknown }) => s.feed,
  selectFeedFreshness: () => ({
    kp: { stale: false, ageMs: null },
    xray: { stale: false, ageMs: null },
    solarWind: { stale: false, ageMs: null },
    f107: { stale: false, ageMs: null },
  }),
}));

vi.mock('../utils/groundPassPlanner', () => ({
  predictPasses: vi.fn(() => []),
}));

vi.mock('../scenarios/campaignOrchestrator', async () => {
  const actual = await vi.importActual<typeof import('../scenarios/campaignOrchestrator')>(
    '../scenarios/campaignOrchestrator',
  );
  // A real class whose instances satisfy the orchestrator surface the effect
  // calls (vi.fn arrow mocks are not constructable with `new`).
  class FakeOrch {
    on = vi.fn();
    start = vi.fn();
    pause = vi.fn();
    resume = vi.fn();
    destroy = vi.fn();
    loadCampaign = vi.fn();
    getProgress = vi.fn(() => ({
      campaign: null,
      currentIndex: 0,
      currentScenario: null,
      completed: [],
      isRunning: false,
      startedAt: 0,
      totalScenarios: 10,
    }));
    completeCurrentScenario = vi.fn();
  }
  return {
    ...actual,
    CampaignOrchestrator: FakeOrch,
    takeCampaignFDIRTiming: vi.fn(() => null),
  };
});

afterEach(cleanup);

const noop = () => {};

function expectDialog(container: HTMLElement, titleFragment: string) {
  const dialogs = container.querySelectorAll('[role="dialog"]');
  expect(dialogs).toHaveLength(1);
  const d = dialogs[0];
  expect(d.getAttribute('aria-modal')).toBe('true');
  const labelId = d.getAttribute('aria-labelledby');
  expect(labelId, 'dialog must be named via aria-labelledby').toBeTruthy();
  const label = labelId ? container.querySelector(`#${CSS.escape(labelId)}`) : null;
  expect(label, 'aria-labelledby target must exist in DOM').not.toBeNull();
  expect(label?.textContent ?? '').toContain(titleFragment);
}

const minimalState = {
  solarArrays: [{ powerWatts: 100 }],
  battery: { cells: [{ id: 2, voltageV: 4.1, temperatureC: 22 }], busVoltageV: 28, totalCurrentAmps: 3, stateOfChargePct: 90 },
  reactionWheels: [{ id: 2, currentDrawAmps: 0.4, temperatureC: 24, speedRpm: 1800 }],
  attitude: { ratesDegS: [0.1, 0.2, 0.3] },
  thermalNodes: [
    { id: 'OBC', temperatureC: 25 },
    { id: 'BAT', temperatureC: 22 },
    { id: 'PAYLOAD', temperatureC: 20 },
    { id: 'RW_BOX', temperatureC: 24 },
    { id: 'TX_S_BAND', temperatureC: 30 },
  ],
  spaceWeather: {
    solarXrayFlux: 'C',
    solarXrayMagnitude: 1e-6,
    kpIndex: 2,
    solarWindSpeedKmS: 400,
    protonFluxPfu: 0.1,
    seuRiskLevel: 'NOMINAL',
    isInSaaRegion: false,
    atmosphericDensityKgM3: 1e-12,
  },
} as unknown as SatelliteState;

describe('shared dialog semantics (bare-overlay modals)', () => {
  it('SimulinkModelViewerModal has one named dialog in the shared host', () => {
    const title = 'MATLAB / Simulink Aerospace Blockset & Digital Twin Architecture';
    const { container } = render(<Modal title={title}><SimulinkModelViewerModal onClose={noop} /></Modal>);
    expectDialog(container, title);
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy();
  });

  it('MLAnomalyMonitorModal has one named dialog in the shared host', () => {
    const title = 'NASA Flight Data Trained Machine Learning Anomaly Detector';
    const ringBufferRef = { current: new TelemetryRingBuffer(600, 32) };
    const { container } = render(
      <Modal title={title}><MLAnomalyMonitorModal state={minimalState} ringBufferRef={ringBufferRef} onClose={noop} /></Modal>,
    );
    expectDialog(container, title);
  });

  it('RealDataStreamingModal has one named dialog in the shared host', () => {
    const title = 'Real-Time Telemetry Feeds & Public On-Orbit Data Assets';
    const { container } = render(<Modal title={title}><RealDataStreamingModal onClose={noop} /></Modal>);
    expectDialog(container, title);
  });

  it('SpaceWeatherHUDModal has one named dialog in the shared host', () => {
    const title = 'Space Weather & Orbital Radiation Environment (SWPC Feed)';
    const { container } = render(<Modal title={title}><SpaceWeatherHUDModal state={minimalState} onClose={noop} /></Modal>);
    expectDialog(container, title);
  });

  it('ScenarioAuthoringModal exposes role=dialog aria-modal + labelledby', () => {
    const { container } = render(
      <ScenarioAuthoringModal onAddCustomScenario={noop} onClose={noop} />,
    );
    expectDialog(container, 'Scenario Authoring Studio');
  });

  it('MultiplayerRoomModal exposes role=dialog aria-modal + labelledby', () => {
    const { container } = render(<MultiplayerRoomModal onClose={noop} />);
    expectDialog(container, 'Multiplayer training room');
  });

  it('MultiplayerRoomModal invokes onClose from its own named close control', () => {
    // Bare-overlay audit: onClose was renamed `_onClose` and never invoked, so
    // the dialog body had no clickable dismissal at all (Escape lived in the
    // shared host). The body now owns an explicitly named close button.
    const onClose = vi.fn();
    render(<MultiplayerRoomModal onClose={onClose} />);
    screen.getByRole('button', { name: 'Close multiplayer training room' }).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('CampaignRunner exposes role=dialog aria-modal + labelledby', () => {
    const twinRef = {
      current: {
        injectFault: vi.fn(),
        clearAllFaults: vi.fn(),
        getAlarms: vi.fn(() => [] as readonly unknown[]),
      },
    };
    const { container } = render(
      <CampaignRunner twinRef={twinRef as never} onAAR={noop} onClose={noop} />,
    );
    expectDialog(container, 'PSLV-C59');
  });

  it('the hosted standalone tools do not announce nested dialogs', () => {
    const twinRef = { current: { injectFault: vi.fn(), clearAllFaults: vi.fn(), getAlarms: () => [] } };
    const hosted = [
      <CampaignRunner hostedByModal twinRef={twinRef} onAAR={noop} onClose={noop} />,
      <MultiplayerRoomModal hostedByModal onClose={noop} />,
      <ScenarioAuthoringModal hostedByModal onAddCustomScenario={noop} onClose={noop} />,
    ];
    for (const node of hosted) {
      const view = render(<Modal title="Hosted tool">{node}</Modal>);
      expectDialog(view.container, 'Hosted tool');
      expect(screen.getByRole('dialog', { name: 'Hosted tool' })).toBeTruthy();
      view.unmount();
    }
  });
});
