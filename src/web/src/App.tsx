import React, { useState, useEffect } from 'react';
import { TelemetryReplayBar } from './components/replay/TelemetryReplayBar';
import type { TelemetrySnapshot } from './components/replay/TelemetryReplayBar';
import { MissionHeader } from './components/layout/MissionHeader';
import { WorkspaceGrid } from './components/layout/WorkspaceGrid';
import { ModalLayer } from './components/layout/ModalLayer';
import { audioManager } from './utils/audioManager';
import { useSatelliteState } from './hooks/useSatelliteState';
import {
  refreshTelemetrySnapshot,
  TELEMETRY_POLL_MS,
} from './state/telemetryStore';
import { RouteErrorBoundary } from './components/ErrorBoundary/RouteErrorBoundary';
import type { ConsolePositionId } from './components/mcc/consolePositions';

// M10: MCC-mode shells lazy-loaded so the classic entry chunk keeps its
// 700 KB budget (ConsoleLayout/VideoWall pull the strip charts + sequencer).
const MccWorkspace = React.lazy(() =>
  import('./components/mcc/MccWorkspace').then((m) => ({ default: m.MccWorkspace }))
);
const VideoWall = React.lazy(() =>
  import('./components/mcc/VideoWall').then((m) => ({ default: m.VideoWall }))
);

// T3D-6/T3D-7 fix: the deprecated vanilla three.js viewer (Satellite3DViewer.tsx)
// and its VITE_USE_R3F selector flag are deleted — the R3F viewer is the only
// viewer, so no env read is needed here anymore.

/**
 * 3.1 — App shell (120 lines): composes MissionHeader + WorkspaceGrid + ModalLayer + hook
 * Was 619 lines / 23 useState. Trade-off: hook prop-drilling vs Zustand 1KB — currently prop-drilling
 * (measure gzip <500KB passes at 482KB). Zustand would add indirection; keep until multi-tenant needs it.
 */

// ---------------------------------------------------------------------------
// WEB-B22: CSV export (pure helpers, exported for unit tests).
//
// Export window — the console holds TWO telemetry buffers:
//   - ringBufferRef: the 10 Hz physics ring, capacity 600 frames → only the
//     last ~60 s of mission data;
//   - telemetryHistory: the 1 Hz presentation history, capped at 120 entries →
//     ~120 s of mission data.
// The old exporter silently emitted ONLY the ring (last 60 s) and fell back to
// the history, mixing two timestamp formats (T+MM:SS rows vs wall-clock
// HH:MM:SS rows) depending on which branch fired. The exporter now keeps both
// sources and prefers whichever currently spans longer (the history wins once
// the mission runs past ~60 s; the ring wins during the first minute), and both
// paths emit ONE timestamp format: T+MM:SS derived from mission time, with an
// ISO fallback only when a history entry has no usable mission-time stamp.
// ---------------------------------------------------------------------------

export const TELEMETRY_CSV_HEADER =
  'Timestamp,MissionTimeSec,AltKm,Lat,Lng,RollRate,PitchRate,YawRate,RW1CurrentA,RW2CurrentA,RW2TempC,BusVoltageV,BatterySocPct,TankPressureBar\n';

/** Unified export timestamp (WEB-B22): T+MM:SS derived from mission time. */
export function formatTPlusTimestamp(timeSec: number): string {
  const total = Number.isFinite(timeSec) ? Math.max(0, Math.floor(timeSec)) : 0;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `T+${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** WEB-B22 fallback: mission time unavailable → ISO from the stored wall-clock
 *  stamp (returned as-is when it cannot be parsed at all). */
export function formatIsoTimestamp(wallClock: string): string {
  const parsed = new Date(wallClock).getTime();
  return Number.isNaN(parsed) ? wallClock : new Date(parsed).toISOString();
}

/** WEB-B22: prefer the source with the longer span; ties go to the ring
 *  (10 Hz fidelity beats 1 Hz for the same window). */
export function pickTelemetryCsvSource(ringSpanSec: number, historySpanSec: number): 'ring' | 'history' {
  return historySpanSec > ringSpanSec ? 'history' : 'ring';
}

/** One CSV row from a 10 Hz ring frame (timestamps unified to T+MM:SS). */
export function buildRingCsvRow(frame: { timeSec: number; values: ArrayLike<number> }): string {
  const v = frame.values;
  return `${formatTPlusTimestamp(frame.timeSec)},${frame.timeSec.toFixed(1)},${v[0].toFixed(1)},${v[1].toFixed(3)},${v[2].toFixed(3)},${v[3].toFixed(4)},${v[4].toFixed(4)},${v[5].toFixed(4)},${v[6].toFixed(3)},${v[7].toFixed(3)},${v[8].toFixed(1)},${v[9].toFixed(2)},${v[10].toFixed(1)},${v[11].toFixed(1)}\n`;
}

/** One CSV row from a 1 Hz history snapshot (timestamps unified to T+MM:SS). */
export function buildHistoryCsvRow(snapshot: TelemetrySnapshot): string {
  const s = snapshot.state;
  const timestamp = Number.isFinite(snapshot.timeSec)
    ? formatTPlusTimestamp(snapshot.timeSec)
    : formatIsoTimestamp(snapshot.timestamp);
  const rw1 = s.reactionWheels.find((w) => w.id === 1)?.currentDrawAmps || 0;
  const rw2 = s.reactionWheels.find((w) => w.id === 2)?.currentDrawAmps || 0;
  const rw2Temp = s.reactionWheels.find((w) => w.id === 2)?.temperatureC || 0;
  return `${timestamp},${s.missionTimeSeconds.toFixed(1)},${s.altitudeKm.toFixed(1)},${s.latitudeDeg.toFixed(3)},${s.longitudeDeg.toFixed(3)},${s.attitude.ratesDegS[0].toFixed(4)},${s.attitude.ratesDegS[1].toFixed(4)},${s.attitude.ratesDegS[2].toFixed(4)},${rw1.toFixed(3)},${rw2.toFixed(3)},${rw2Temp.toFixed(1)},${s.battery.busVoltageV.toFixed(2)},${s.battery.stateOfChargePct.toFixed(1)},${s.propulsion.tankPressureBar.toFixed(1)}\n`;
}
export function App() {
  const {
    twinRef,
    ringBufferRef,
    satelliteState,
    alarms,
    scenarioList,
    activeScenario,
    scenarioRunId,
    selectedComponent,
    setSelectedComponent,
    telemetryHistory,
    isLive,
    setIsLive,
    playbackIndex,
    aarRecord,
    setAarRecord,
    handleSeek,
    handleSelectSpacecraft,
    handleSelectScenario,
    handleAddCustomScenario,
    handleRestartScenario,
    handleExecuteCommand,
    handleAcknowledgeAlarm,
    handleScenarioComplete,
  } = useSatelliteState();

  // ENH-02: deep-linkable view — `?view=groundtrack` skips the WebGL canvas
  // entirely (instructor screens, e2e UI specs on software-GL runners, and
  // users who want the map first). Default remains the 3D twin.
  // M10: `?view=mcc` opens the mission-control console workspace,
  // `?view=wall` the video wall; `&console=EPS` picks the desk.
  const [viewMode, setViewMode] = useState<'3d' | 'groundtrack' | 'mcc' | 'wall'>(() => {
    try {
      const v = new URLSearchParams(window.location.search).get('view');
      if (v === 'groundtrack' || v === 'mcc' || v === 'wall') return v;
      return '3d';
    } catch {
      return '3d';
    }
  });
  const [consolePosition, setConsolePosition] = useState<ConsolePositionId>(() => {
    try {
      const c = (new URLSearchParams(window.location.search).get('console') || '').toUpperCase();
      return (['FLIGHT', 'GNC', 'EPS', 'TTC', 'COMMS', 'SCIENCE'] as const).includes(
        c as ConsolePositionId,
      )
        ? (c as ConsolePositionId)
        : 'FLIGHT';
    } catch {
      return 'FLIGHT';
    }
  });
  // M11 NIT-5 / A02 MAJOR-1: round-trip the deep link — keep BOTH `?view=` and
  // `?console=` in the URL bar in sync with the live selection (replaceState:
  // no history entry, no navigation), so a reload re-opens the same screen.
  // A02 MINOR-2: the console param only means anything in MCC mode, so it is
  // written solely while viewMode === 'mcc' (and dropped otherwise); `view`
  // is omitted for the default 3D twin to keep the plain URL clean.
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const wantView = viewMode === '3d' ? '' : viewMode;
      const wantConsole = viewMode === 'mcc' ? consolePosition.toLowerCase() : '';
      if (
        (params.get('view') ?? '') === wantView &&
        (params.get('console') ?? '') === wantConsole
      ) {
        return;
      }
      if (wantView) params.set('view', wantView);
      else params.delete('view');
      if (wantConsole) params.set('console', wantConsole);
      else params.delete('console');
      const qs = params.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`,
      );
    } catch {
      /* jsdom/private mode — URL sync is best-effort */
    }
  }, [viewMode, consolePosition]);
  // L-8 fix: subscribe to the audio manager as the single source of truth for the
  // mute state. Both the header and the dashboard now read the same boolean.
  const [isAudioMuted, setIsAudioMuted] = useState(audioManager.getIsMuted());
  React.useEffect(() => audioManager.subscribe(setIsAudioMuted), []);
  const [showInstructorPanel, setShowInstructorPanel] = useState(false);
  const [showVaultModal, setShowVaultModal] = useState(false);
  // ENH-07: multiplayer room console (two-seat instructor/trainee sessions).
  const [showRoomModal, setShowRoomModal] = useState(false);
  // ADV-01: counterfactual-branching mission debrief.
  const [showDebriefModal, setShowDebriefModal] = useState(false);
  // ADV-02: Mission Theater (room session journal replay).
  const [showTheaterModal, setShowTheaterModal] = useState(false);
  const [debriefForkTimeSec, setDebriefForkTimeSec] = useState<number | undefined>(undefined);
  const [showFleetModal, setShowFleetModal] = useState(false);
  const [showSimulinkModal, setShowSimulinkModal] = useState(false);
  const [showCCSDSModal, setShowCCSDSModal] = useState(false);
  const [showRulebookModal, setShowRulebookModal] = useState(false);
  const [showSpaceWeatherModal, setShowSpaceWeatherModal] = useState(false);
  const [showAuthoringModal, setShowAuthoringModal] = useState(false);
  const [showRealDataModal, setShowRealDataModal] = useState(false);
  const [showMLModal, setShowMLModal] = useState(false);
  const [showAICoPilotModal, setShowAICoPilotModal] = useState(false);
  const [showCertModal, setShowCertModal] = useState(false);
  const [showCampaignModal, setShowCampaignModal] = useState(false);
  // A02 MINOR-6: the 1 Hz UTC/IST wall clock moved INTO MissionHeader (its
  // only consumer) — App no longer re-renders once per second just to repaint
  // two header spans.

  // ENH-02: publish the resolved quality override for the perf gate when the
  // user explicitly forced a tier (?quality= / localStorage). The 3D viewer
  // separately publishes probe-accurate quality whenever the canvas mounts;
  // this App-level publish makes overrides visible on canvas-free views too.
  React.useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('quality');
      if (q === 'safe') window.__orbitdeckPerfQuality = { tier: 0, label: 'safe', source: 'query-param' };
      else if (q === 'reduced') window.__orbitdeckPerfQuality = { tier: 1, label: 'reduced', source: 'query-param' };
      else if (q === 'full') window.__orbitdeckPerfQuality = { tier: 2, label: 'full', source: 'query-param' };
      else {
        const stored = window.localStorage.getItem('orbitdeck.quality');
        if (stored === 'safe') window.__orbitdeckPerfQuality = { tier: 0, label: 'safe', source: 'localStorage' };
        else if (stored === 'reduced') window.__orbitdeckPerfQuality = { tier: 1, label: 'reduced', source: 'localStorage' };
        else if (stored === 'full') window.__orbitdeckPerfQuality = { tier: 2, label: 'full', source: 'localStorage' };
      }
    } catch {
      /* jsdom/private-mode — no override */
    }
  }, []);

  // A-01: telemetry store polling lifecycle. The 3D viewer used to setInterval
  // fetchLiveStreams every 5s; that work now lives here once for the whole app
  // and subscribers (viewer, modal) read the cached snapshot.
  useEffect(() => {
    refreshTelemetrySnapshot();
    const id = setInterval(refreshTelemetrySnapshot, TELEMETRY_POLL_MS);
    return () => clearInterval(id);
  }, []);

  const toggleAudio = () => {
    // L-8 fix: drive the audio manager directly; the subscription installed above
    // updates isAudioMuted so the header icon re-renders in sync with the dashboard.
    audioManager.toggle();
  };

  const handleExportCsv = () => {
    // WEB-B22: see the export-window comment above the pure helpers. Span comparison
    // decides the source; both builders share one unified T+MM:SS timestamp column.
    const ring = ringBufferRef.current;
    const ringCount = ring.getCount();
    const firstFrame = ringCount > 0 ? ring.getFrame(0) : null;
    const lastFrame = ringCount > 0 ? ring.getFrame(ringCount - 1) : null;
    const ringSpanSec = firstFrame && lastFrame ? Math.max(0, lastFrame.timeSec - firstFrame.timeSec) : 0;
    const historySpanSec =
      telemetryHistory.length > 1
        ? Math.max(0, telemetryHistory[telemetryHistory.length - 1].timeSec - telemetryHistory[0].timeSec)
        : 0;

    let csv = TELEMETRY_CSV_HEADER;
    const source = pickTelemetryCsvSource(ringSpanSec, historySpanSec);
    if (source === 'history' && telemetryHistory.length > 0) {
      for (const h of telemetryHistory) csv += buildHistoryCsvRow(h);
    } else if (ringCount > 0) {
      for (let i = 0; i < ringCount; i++) {
        const frame = ring.getFrame(i);
        if (!frame) continue;
        csv += buildRingCsvRow(frame);
      }
    } else {
      // Neither buffer has data spanning — history may still hold frames while the
      // ring was reset (scenario restart); export whatever exists, else header only.
      for (const h of telemetryHistory) csv += buildHistoryCsvRow(h);
    }
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.setAttribute('href', url);
    a.setAttribute('download', `orbitdeck_telemetry_export_${Date.now()}.csv`);
    a.click();
    setTimeout(() => window.URL.revokeObjectURL(url), 2000);
  };

  return (
    <div className="flex flex-col h-screen w-screen bg-mcc-void text-mcc-text font-sans overflow-hidden">
      <MissionHeader
        satelliteState={satelliteState}
        viewMode={viewMode}
        setViewMode={setViewMode}
        isAudioMuted={isAudioMuted}
        onToggleAudio={toggleAudio}
        onSelectSpacecraft={handleSelectSpacecraft}
        showInstructorPanel={showInstructorPanel}
        setShowInstructorPanel={setShowInstructorPanel}
        setShowVaultModal={setShowVaultModal}
        setShowRoomModal={setShowRoomModal}
        setShowTheaterModal={setShowTheaterModal}
        setShowFleetModal={setShowFleetModal}
        setShowSimulinkModal={setShowSimulinkModal}
        setShowCCSDSModal={setShowCCSDSModal}
        setShowRulebookModal={setShowRulebookModal}
        setShowSpaceWeatherModal={setShowSpaceWeatherModal}
        setShowAuthoringModal={setShowAuthoringModal}
        setShowRealDataModal={setShowRealDataModal}
        setShowMLModal={setShowMLModal}
        setShowAICoPilotModal={setShowAICoPilotModal}
        setShowCampaignModal={setShowCampaignModal}
      />
      {viewMode === 'mcc' ? (
        <RouteErrorBoundary routeName="/mcc">
          <React.Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center font-mono text-xs text-mcc-info animate-pulse">
                Initializing MCC workspace…
              </div>
            }
          >
            <MccWorkspace position={consolePosition} onPosition={setConsolePosition} />
          </React.Suspense>
        </RouteErrorBoundary>
      ) : viewMode === 'wall' ? (
        <RouteErrorBoundary routeName="/wall">
          <React.Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center font-mono text-xs text-mcc-info animate-pulse">
                Warming up video wall…
              </div>
            }
          >
            <VideoWall className="flex-1 min-h-0" />
          </React.Suspense>
        </RouteErrorBoundary>
      ) : (
        <RouteErrorBoundary routeName="/console">
          <WorkspaceGrid
            satelliteState={satelliteState}
            alarms={alarms}
            selectedComponent={selectedComponent}
            setSelectedComponent={setSelectedComponent}
            activeScenario={activeScenario}
            scenarioRunId={scenarioRunId}
            viewMode={viewMode === '3d' ? '3d' : 'groundtrack'}
            onAcknowledgeAlarm={handleAcknowledgeAlarm}
            onExecuteCommand={handleExecuteCommand}
            onCompleteScenario={handleScenarioComplete}
            onRestartScenario={handleRestartScenario}
          />
        </RouteErrorBoundary>
      )}
      {viewMode !== 'wall' && (
      <RouteErrorBoundary routeName="/replay">
        <TelemetryReplayBar
          history={telemetryHistory} isLive={isLive} playbackIndex={playbackIndex}
          onToggleLive={setIsLive} onSeek={handleSeek} onExportCsv={handleExportCsv}
          onForkCounterfactual={() => {
            // ADV-01: seed the debrief's fork with the frame the operator is
            // looking at (live = the newest frame; paused = the seek target).
            const frame = isLive
              ? telemetryHistory[telemetryHistory.length - 1]
              : telemetryHistory[Math.min(playbackIndex, telemetryHistory.length - 1)];
            setDebriefForkTimeSec(frame?.timeSec);
            setShowDebriefModal(true);
          }}
        />
      </RouteErrorBoundary>
      )}
      <ModalLayer
        state={satelliteState}
        scenarioList={scenarioList}
        activeScenario={activeScenario}
        aarRecord={aarRecord}
        setAarRecord={setAarRecord}
        showAICoPilot={showAICoPilotModal} setShowAICoPilot={setShowAICoPilotModal}
        showML={showMLModal} setShowML={setShowMLModal}
        showRealData={showRealDataModal} setShowRealData={setShowRealDataModal}
        showSpaceWeather={showSpaceWeatherModal} setShowSpaceWeather={setShowSpaceWeatherModal}
        showAuthoring={showAuthoringModal} setShowAuthoring={setShowAuthoringModal}
        showFleet={showFleetModal} setShowFleet={setShowFleetModal}
        showSimulink={showSimulinkModal} setShowSimulink={setShowSimulinkModal}
        showCCSDS={showCCSDSModal} setShowCCSDS={setShowCCSDSModal}
        showRulebook={showRulebookModal} setShowRulebook={setShowRulebookModal}
        showCert={showCertModal} setShowCert={setShowCertModal}
        showVault={showVaultModal} setShowVault={setShowVaultModal}
        showRoom={showRoomModal} setShowRoom={setShowRoomModal}
        showDebrief={showDebriefModal} setShowDebrief={setShowDebriefModal}
        showTheater={showTheaterModal} setShowTheater={setShowTheaterModal}
        debriefForkTimeSec={debriefForkTimeSec}
        showInstructor={showInstructorPanel} setShowInstructor={setShowInstructorPanel}
        showCampaign={showCampaignModal} setShowCampaign={setShowCampaignModal}
        onExecuteCommand={handleExecuteCommand}
        onSelectScenario={handleSelectScenario}
        onAddCustomScenario={handleAddCustomScenario}
        onSelectSpacecraft={handleSelectSpacecraft}
        onRestartScenario={handleRestartScenario}
        onInjectManualFault={(f, i) => twinRef.current.injectFault(f, i)}
        onClearAllFaults={() => twinRef.current.clearAllFaults()}
        twinRef={twinRef}
        ringBufferRef={ringBufferRef}
      />
    </div>
  );
}

export default App;
