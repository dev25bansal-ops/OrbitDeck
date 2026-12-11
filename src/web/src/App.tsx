import React, { useState, useEffect, useMemo } from 'react';
import { PanelsTopLeft } from 'lucide-react';
import { TelemetryReplayBar } from './components/replay/TelemetryReplayBar';
import { MissionHeader } from './components/layout/MissionHeader';
import { ColdEntryBanner } from './components/layout/ColdEntryBanner';
import { FirstDrillHint } from './components/firstDrill/FirstDrillHint';
import { SAMPLE_AAR_RECORD } from './data/sampleAarRecord';
import { WorkspaceGrid } from './components/layout/WorkspaceGrid';
import { ModalLayer } from './components/layout/ModalLayer';
import type { ModalCtx } from './components/layout/modalRegistry';
import { audioManager } from './utils/audioManager';
import { useSatelliteState } from './hooks/useSatelliteState';
import { twinStore } from './state/twinStore';
import {
  startTelemetryPolling,
  refreshDatasetPresence,
} from './state/telemetryStore';
import { RouteErrorBoundary } from './components/ErrorBoundary/RouteErrorBoundary';
import { isConsolePositionId, type ConsolePositionId } from './types/console';
import { useModalStore } from './state/modalStore';
import { openModalId } from './state/modalStore';
import { downloadTelemetryCsv } from './services/telemetryExport';
import { getJoinedRoomId } from './services/socketService';
import { hasRecording } from './state/recordingStore';
import { resolveScenarioFault } from './scenarios/faultRouting';
import { SPACECRAFT_MODELS } from './sim/spacecraftModels';
import type { FDIRScenario } from './types/satellite';
import { showToast } from './utils/toast';
import { resolveInitialView, viewParamFor, isConsoleView, shouldShowColdEntryBanner, LANDING_PILOT_HASH, type AppViewMode } from './components/landing/viewRouting';

// M10: MCC-mode shells lazy-loaded so the entry chunk stays lean (they pull
// strip charts + sequencer). CI index-chunk gate: largest index-*.js <= 700
// KiB raw — a regression tripwire; first-paint is the preload-set gate's job.
// This is the ONLY lazy boundary needed for the ML path: modalRegistry.tsx
// already lazy-loads MLAnomalyMonitorModal via React.lazy (see
// MLAnomalyMonitorModal = React.lazy(() => import('../ml/MLAnomalyMonitorModal'))),
// and inside that chunk the ONNX runtime (onnxruntime-web) is dynamically
// imported only inside services/mlInference.worker.ts (getOrt lazy-imports on
// first inference), so the 27 MB WASM never reaches the eager entry — it is
// worker-fetched on ML modal open + first inference, not on app load.
const MccWorkspace = React.lazy(() =>
  import('./components/mcc/MccWorkspace').then((m) => ({ default: m.MccWorkspace }))
);
const VideoWall = React.lazy(() =>
  import('./components/mcc/VideoWall').then((m) => ({ default: m.VideoWall }))
);
// Adoption programme — the guide for universities and small-sat teams. Lazy for
// the same reason as every other view: its markdown bodies are build-time `?raw`
// imports that must not sit on the entry's critical path.
const AdoptionWorkspace = React.lazy(() =>
  import('./components/adoption/AdoptionWorkspace').then((m) => ({ default: m.AdoptionWorkspace }))
);
// Landing — the public front door at bare `/`. Lazy for the same reason as the
// rest: the two NASA clips are `preload="none"`, but the component's own chunk
// (and its YAML-glob scenario import) still must not sit in the eager entry.
const LandingView = React.lazy(() =>
  import('./components/landing/LandingView').then((m) => ({ default: m.LandingView }))
);

/**
 * The view union. `landing` is the only member with no MissionHeader button:
 * it is the entry screen, not a console mode. Everything else is unchanged.
 * Declared in components/landing/viewRouting.ts (with the query-string
 * resolver) so the landing-omits-`view` rule is unit-tested without App's
 * import graph (twin store + worker transport).
 */
export type { AppViewMode };

/**
 * N4 (2026-12-02): drop the adoption guide's `?section=` deep link.
 *
 * AdoptionWorkspace writes `?section=` on every rail click and reads it on
 * mount, but nothing ever cleared it when the visitor left the adopt view —
 * so `open limits → navigate away → back to adopt` re-opened the register
 * instead of the guide's first section, because the stale param outlived the
 * visit it belonged to. App's URL-sync calls this whenever the active view is
 * not 'adopt'; the write stays a replaceState (no history entry), and every
 * OTHER query param is preserved — the same round-trip discipline the view
 * and console sync already use. A fresh ?view=adopt&section=x deep link is
 * untouched: it is read on mount, before any view change runs this.
 *
 * Exported so the contract is unit-tested without mounting App (which builds
 * the twin store + worker transport).
 */
export function clearSectionParam(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('section')) return;
    params.delete('section');
    const qs = params.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`,
    );
  } catch {
    /* jsdom/private mode — URL sync is best-effort */
  }
}

// T3D-6/T3D-7 fix: the deprecated vanilla three.js viewer (Satellite3DViewer.tsx)
// and its VITE_USE_R3F selector flag are deleted — the R3F viewer is the only
// viewer, so no env read is needed here anymore.

function ViewLoading({ title, brief = false }: { title: string; brief?: boolean }) {
  return (
    <main id="main-content" tabIndex={-1} className="grid min-h-0 flex-1 place-items-center overflow-y-auto px-4 py-6">
      <div
        role="status"
        className={`flex w-full max-w-sm items-center gap-3 rounded-lg border p-4 text-sm font-semibold ${brief ? 'border-brief-line bg-brief-sheet text-brief-ink' : 'border-mcc-line bg-mcc-panel text-mcc-text'}`}
      >
        <PanelsTopLeft className={`size-5 shrink-0 ${brief ? 'text-brief-mark' : 'text-mcc-info'}`} aria-hidden="true" />
        {title}
      </div>
    </main>
  );
}

/**
 * 3.1 — App shell: composes MissionHeader + active view + replay bar +
 * ModalLayer. Architecture pass collapsed the old 407-line shell:
 *  - the 17 modal useState booleans → state/modalStore (registry-driven),
 *  - the CSV export domain logic → services/telemetryExport,
 *  - the ?console= deep-link guard → types/console (no shell→mcc import),
 *  - ~49 drilled modal props → ONE ModalCtx object handed to ModalLayer.
 * What remains is genuine shell work: view state + URL round-trip, audio
 * mute mirror, quality override publish, telemetry poll lifecycle, and the
 * twin handler wiring.
 */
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
  // LANDING: bare `/` with NO routing query now opens the landing view; every
  // `?view=` deep link is unchanged, and `?view=landing` is accepted as a
  // marketing deep link (URL-sync below then normalises it back to bare `/`).
  // `?perf=1` (with no `?view=`) pins the 3D console, because the perf/visual/
  // soak harnesses enter there and assert 'BUS INTEGRITY:' on the 3D dashboard
  // (perf.spec.ts:102, visual-regression.spec.ts:136, remount-soak.spec.ts:128).
  // The rules live in resolveInitialView (components/landing/viewRouting.ts),
  // unit-tested directly — App mounts too much state to instantiate in a test.
  const [viewMode, setViewMode] = useState<AppViewMode>(() =>
    resolveInitialView(window.location.search),
  );
  // I2: capture the search ONCE, before the URL-sync effect below rewrites it.
  // The cold-entry banner's placement keys on where the session STARTED (bare
  // `/` / marketing link → the front door), not on the live URL, which by the
  // time the banner renders already says `?view=<console>`.
  const [initialSearch] = useState(() => window.location.search);
  // I2: once the visitor has been in a console view and leaves it again, the
  // onboarding strip is retired for the session — it must never pop back in
  // mid-session (the banner component's own comments argue this).
  const [consoleOnboardingRetired, setConsoleOnboardingRetired] = useState(false);
  // First drill: session-only dismissal for the coach-mark under the cold-entry
  // strip. Deliberately NOT persisted and NOT in twinStore — a reload while a
  // drill is active may re-show it, which is the honest session behaviour.
  const [firstDrillHintDismissed, setFirstDrillHintDismissed] = useState(false);
  const enteredConsoleRef = React.useRef(false);
  useEffect(() => {
    if (isConsoleView(viewMode)) {
      enteredConsoleRef.current = true;
    } else if (enteredConsoleRef.current) {
      setConsoleOnboardingRetired(true);
    }
  }, [viewMode]);
  const [consolePosition, setConsolePosition] = useState<ConsolePositionId>(() => {
    try {
      const c = (new URLSearchParams(window.location.search).get('console') || '').toUpperCase();
      return isConsolePositionId(c) ? c : 'FLIGHT';
    } catch {
      return 'FLIGHT';
    }
  });
  // M11 NIT-5 / A02 MAJOR-1: round-trip the deep link — keep BOTH `?view=` and
  // `?console=` in the URL bar in sync with the live selection (replaceState:
  // no history entry, no navigation), so a reload re-opens the same screen.
  // A02 MINOR-2: the console param only means anything in MCC mode, so it is
  // written solely while viewMode === 'mcc' (and dropped otherwise).
  useEffect(() => {
    try {
      // N4: `?section=` belongs to the adopt view alone; leaving it must drop
      // the param, or re-entry (and reload) re-opens the last-read section
      // instead of the guide's first section. Runs before the early return
      // below so a view/console pair that is already in sync still clears it.
      if (viewMode !== 'adopt') clearSectionParam();
      const params = new URLSearchParams(window.location.search);
      // `view` is omitted ONLY for the landing front door, so it stays at bare
      // `/` (and `?view=landing` normalises to `/` after first paint). Every
      // console view — INCLUDING `3d` — writes `?view=<mode>`, so landing →
      // "3D Twin" leaves `?view=3d` and a reload re-opens the 3D console
      // instead of falling back to the landing page. `perf` is preserved by the
      // param round-trip, so `?perf=1` still resolves to 3d on reload.
      // The rule is viewParamFor() in components/landing/viewRouting.ts — pure
      // and unit-tested (App itself mounts the twin store + worker transport).
      const wantView = viewParamFor(viewMode);
      const wantConsole = viewMode === 'mcc' ? consolePosition.toLowerCase() : '';
      const hash = window.location.hash;
      const wantHash = viewMode !== 'landing' && hash === LANDING_PILOT_HASH ? '' : hash;
      if (
        (params.get('view') ?? '') === wantView &&
        (params.get('console') ?? '') === wantConsole &&
        hash === wantHash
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
        `${window.location.pathname}${qs ? `?${qs}` : ''}${wantHash}`,
      );
    } catch {
      /* jsdom/private mode — URL sync is best-effort */
    }
  }, [viewMode, consolePosition]);
  // L-8 fix: subscribe to the audio manager as the single source of truth for the
  // mute state. Both the header and the dashboard now read the same boolean.
  const [isAudioMuted, setIsAudioMuted] = useState(audioManager.getIsMuted());
  React.useEffect(() => audioManager.subscribe(setIsAudioMuted), []);
  // A02 MINOR-6: the 1 Hz UTC/IST wall clock lives in MissionHeader (its
  // only consumer) — App does not re-render once per second just to repaint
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
    // I10: the 5 s poll now lives in the store's startTelemetryPolling so it is
    // visibility-aware (pauses on document.hidden, immediate fetch on return) —
    // the raw setInterval here polled all night in a background tab.
    const stopPolling = startTelemetryPolling();
    // W59/ISS-04 (Priority #4): ask once at boot which public datasets are
    // installed, so the HUD can distinguish "backend unreachable" from "datasets
    // never installed". Deliberately NOT folded into the 5 s poll — the answer
    // only changes when someone installs data mid-session, and _markLive clears
    // the flag on the next successful poll in that case.
    refreshDatasetPresence();
    return stopPolling;
  }, []);

  // Scope item 9: twinStore.dispose() teardown — the worker transport (and
  // its Physics Worker thread) is released when the shell unmounts / the tab
  // is torn down, so the store's ref-counted ticker count and the worker
  // never leak. dispose() is idempotent, so StrictMode double-mount and
  // HMR remounts are safe — the singleton is only dead until the next
  // `getTwinTransport()` call, which rebuilds it.
  useEffect(() => {
    const onBeforeUnload = () => twinStore.dispose();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      twinStore.dispose();
    };
  }, []);

  const toggleAudio = () => {
    // L-8 fix: drive the audio manager directly; the subscription installed above
    // updates isAudioMuted so the header icon re-renders in sync with the dashboard.
    audioManager.toggle();
  };

  // The single modal-stack context (architecture pass): ModalLayer + the
  // registry read everything they need from this one object instead of ~49
  // drilled props. Rebuilt when any input changes; cheap.
  const modalCtx = useMemo<ModalCtx>(() => ({
    state: satelliteState,
    scenarioList,
    activeScenario,
    aarRecord,
    setAarRecord: (r) => setAarRecord(r),
    clearAarRecord: () => setAarRecord(null),
    onExecuteCommand: handleExecuteCommand,
    onSelectScenario: handleSelectScenario,
    onAddCustomScenario: handleAddCustomScenario,
    onSelectSpacecraft: handleSelectSpacecraft,
    onRestartScenario: handleRestartScenario,
    twinRef,
    ringBufferRef,
    onNavigateView: setViewMode,
  }), [
    satelliteState,
    scenarioList,
    activeScenario,
    aarRecord,
    setAarRecord,
    handleExecuteCommand,
    handleSelectScenario,
    handleAddCustomScenario,
    handleSelectSpacecraft,
    handleRestartScenario,
    twinRef,
    ringBufferRef,
    setViewMode,
  ]);

  const requestDebriefFork = useModalStore((s) => s.requestDebriefFork);
  const focusSampleChecklist = React.useRef(false);
  useEffect(() => {
    if (viewMode !== 'groundtrack' || !focusSampleChecklist.current) return;
    focusSampleChecklist.current = false;
    document.getElementById('fdir-checklist')?.focus();
  }, [viewMode]);

  const startSampleDrill = (scenario: FDIRScenario) => {
    // The sample is a solo simulation. Do not replace the twin a room is using
    // or silently switch a visitor away from imported telemetry.
    if (getJoinedRoomId() || hasRecording()) {
      showToast('Use a new tab for the sample drill while a room or imported recording is active.', 'warning');
      return;
    }
    const { problem } = resolveScenarioFault(scenario);
    if (problem) {
      showToast(`Sample drill unavailable: ${problem.message}`, 'warning');
      return;
    }
    setIsLive(true);
    handleSelectSpacecraft(SPACECRAFT_MODELS[0]); // fresh nominal twin, even on a second try
    handleSelectScenario(scenario); // exercise the normal checklist and fault timer
    focusSampleChecklist.current = true;
    setViewMode('groundtrack');
  };

  const isBrief = viewMode === 'landing' || viewMode === 'adopt';
  return (
    <div className={`flex h-dvh w-full min-w-0 flex-col overflow-hidden font-sans ${isBrief ? 'bg-brief-paper text-brief-ink' : 'bg-mcc-void text-mcc-text'}`}>
      {/* G04: skip link — the header is a dense nav strip; let keyboard/AT users
          jump straight to the live console. #main-content is mounted by whichever
          view root is active (exactly one renders at a time). */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-mcc-panel focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-mcc-text focus:outline-2 focus:outline-mcc-info"
      >
        Skip to content
      </a>
      <MissionHeader
        satelliteState={satelliteState}
        viewMode={viewMode}
        setViewMode={setViewMode}
        isAudioMuted={isAudioMuted}
        onToggleAudio={toggleAudio}
        onSelectSpacecraft={handleSelectSpacecraft}
      />
      {/* Startup front door: a cold visitor at bare `/` met a running cockpit with
          no statement of what this is. The banner says it in three lines and
          routes to the console or the adoption guide. */}
      {/* I2 placement: the landing view IS the onboarding, so the strip renders
          only once the visitor has ENTERED a console view in a session that
          started at the front door (bare `/`, `?view=landing`, or a marketing
          `?utm_…` link — I1 resolves those to landing). A deep link straight to
          a console (`?view=mcc`, `?view=3d`, `?perf=1`) is a deliberate
          destination and never carries it; `wall` and `adopt` stay excluded;
          and once the session leaves the console the strip stays retired. The
          decision is the pure, unit-tested shouldShowColdEntryBanner(). */}
      {shouldShowColdEntryBanner({ initialSearch, currentView: viewMode, consoleOnboardingRetired }) && (
        <ColdEntryBanner
          placement={true}
          onNavigate={(v) => setViewMode(v)}
          onOpenFmeca={() => openModalId('fmeca')}
          onOpenLimits={() => {
            // The limits register is a section of the adopt view, and
            // AdoptionWorkspace reads `?section=` on mount. Update the URL
            // BEFORE switching views so the workspace opens on the register
            // rather than on its default first section.
            try {
              const params = new URLSearchParams(window.location.search);
              params.set('view', 'adopt');
              params.set('section', '__limits__');
              window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
            } catch {
              /* jsdom/private mode — the view switch below still works */
            }
            setViewMode('adopt');
          }}
          // A worked example of what a session produces. The record carries
          // isSynthetic, so every AAR and certificate surface renders it as a
          // demo run; setting it here reuses the exact path a real debrief
          // takes rather than a parallel demo renderer that could drift.
          onOpenSampleAar={() => setAarRecord(SAMPLE_AAR_RECORD)}
          onOpenPricing={() => openModalId('pricing')}
          onOpenPilot={() => openModalId('pilot')}
        />
      )}
      {/* First-drill coach-mark: plain-language framing for a new user who just
          started the sample drill. Console-gated alongside the truthy
          activeScenario — the store's default active scenario is non-null
          from boot, so scenario truthiness alone would paint this over the
          landing front door. The fault itself still arms through the existing
          handleSelectScenario timer. */}
      <FirstDrillHint
        visible={isConsoleView(viewMode) && Boolean(activeScenario) && !firstDrillHintDismissed}
        onDismiss={() => setFirstDrillHintDismissed(true)}
      />
      {viewMode === 'landing' ? (
        <RouteErrorBoundary routeName="/landing" brief>
          <React.Suspense
            fallback={<ViewLoading title="Opening the OrbitDeck brief…" brief />}
          >
            <LandingView
              onOpenConsole={() => setViewMode('mcc')}
              onStartSampleDrill={startSampleDrill}
              onOpenAdoption={() => setViewMode('adopt')}
              onOpenPricing={() => openModalId('pricing')}
              onOpenFmeca={() => openModalId('fmeca')}
            />
          </React.Suspense>
        </RouteErrorBoundary>
      ) : viewMode === 'mcc' ? (
        <RouteErrorBoundary routeName="/mcc">
          <React.Suspense
            fallback={<ViewLoading title="Opening mission control…" />}
          >
            <MccWorkspace position={consolePosition} onPosition={setConsolePosition} />
          </React.Suspense>
        </RouteErrorBoundary>
      ) : viewMode === 'wall' ? (
        <RouteErrorBoundary routeName="/wall">
          <React.Suspense
            fallback={<ViewLoading title="Opening the video wall…" />}
          >
            <VideoWall className="flex-1 min-h-0" />
          </React.Suspense>
        </RouteErrorBoundary>
      ) : viewMode === 'adopt' ? (
        <RouteErrorBoundary routeName="/adopt" brief>
          <React.Suspense
            fallback={<ViewLoading title="Opening the adoption guide…" brief />}
          >
            <AdoptionWorkspace />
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
      {/* The replay bar is a console artifact — the landing page and the adoption
          guide have no telemetry to scrub. `wall` keeps its own exclusion. */}
      {viewMode !== 'wall' && viewMode !== 'adopt' && viewMode !== 'landing' && (
      <RouteErrorBoundary routeName="/replay">
        <TelemetryReplayBar
          history={telemetryHistory} isLive={isLive} playbackIndex={playbackIndex}
          onToggleLive={setIsLive} onSeek={handleSeek}
          onExportCsv={() => downloadTelemetryCsv(ringBufferRef.current, telemetryHistory)}
          onForkCounterfactual={() => {
            // ADV-01: seed the debrief's fork with the frame the operator is
            // looking at (live = the newest frame; paused = the seek target).
            const frame = isLive
              ? telemetryHistory[telemetryHistory.length - 1]
              : telemetryHistory[Math.min(playbackIndex, telemetryHistory.length - 1)];
            requestDebriefFork(frame?.timeSec);
          }}
        />
      </RouteErrorBoundary>
      )}
      <ModalLayer ctx={modalCtx} />
    </div>
  );
}

export default App;
