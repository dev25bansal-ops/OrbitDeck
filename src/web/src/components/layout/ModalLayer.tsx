import React, { Suspense } from 'react';
import { SatelliteState, FDIRScenario, AARRecord, SpacecraftModel } from '../../types/satellite';
import { InstructorControlPanel } from '../instructor/InstructorControlPanel';
import { TelemetryRingBuffer } from '../../utils/telemetryRingBuffer';
import { RouteErrorBoundary } from '../ErrorBoundary/RouteErrorBoundary';
import { Modal } from './Modal';

// 3.1 — ModalLayer (40 lines): centralized {showX && <Modal>} with React.lazy + Suspense
// Keeps App shell thin; modals code-split (each <~30KB) and hydrate on demand.
// FEAT-14: every lazy modal is now mounted inside the <Modal> dialog primitive
// (role="dialog" + aria-modal + accessible name + focus trap/restore) so the
// semantics live here once instead of being duplicated in 13 modal files.
// A02 MAJOR-3: every lazy modal mount is additionally fenced in its own
// RouteErrorBoundary (the AICoPilot /ai pattern, extended to all): a crash or
// rejected chunk in one modal now isolates to that dialog with a Retry /
// Dismiss panel — Dismiss closes the modal flag — instead of white-screening
// the console behind it.
const AICoPilotModal = React.lazy(() => import('../ai/AICoPilotModal').then(m => ({ default: m.AICoPilotModal })));
const MLAnomalyMonitorModal = React.lazy(() => import('../ml/MLAnomalyMonitorModal').then(m => ({ default: m.MLAnomalyMonitorModal })));
const RealDataStreamingModal = React.lazy(() => import('../live/RealDataStreamingModal').then(m => ({ default: m.RealDataStreamingModal })));
const SpaceWeatherHUDModal = React.lazy(() => import('../spaceweather/SpaceWeatherHUDModal').then(m => ({ default: m.SpaceWeatherHUDModal })));
const ScenarioAuthoringModal = React.lazy(() => import('../scenarios/ScenarioAuthoringModal').then(m => ({ default: m.ScenarioAuthoringModal })));
const ConstellationFleetView = React.lazy(() => import('../fleet/ConstellationFleetView').then(m => ({ default: m.ConstellationFleetView })));
const SimulinkModelViewerModal = React.lazy(() => import('../mathworks/SimulinkModelViewerModal').then(m => ({ default: m.SimulinkModelViewerModal })));
const CCSDSPacketInspectorModal = React.lazy(() => import('../ccsds/CCSDSPacketInspectorModal').then(m => ({ default: m.CCSDSPacketInspectorModal })));
const FlightOpsRulebookModal = React.lazy(() => import('../fod/FlightOpsRulebookModal').then(m => ({ default: m.FlightOpsRulebookModal })));
const QualificationCertificateModal = React.lazy(() => import('../aar/QualificationCertificateModal').then(m => ({ default: m.QualificationCertificateModal })));
const VaultViewerModal = React.lazy(() => import('../vault/VaultViewerModal').then(m => ({ default: m.VaultViewerModal })));
// ENH-07: two-seat multiplayer room console.
const MultiplayerRoomModal = React.lazy(() => import('../multiplayer/MultiplayerRoomModal').then(m => ({ default: m.MultiplayerRoomModal })));
// ADV-01: deterministic counterfactual branching debrief.
const MissionDebriefModal = React.lazy(() => import('../debrief/MissionDebriefModal').then(m => ({ default: m.MissionDebriefModal })));
// ADV-02: Mission Theater — room session journal replay.
const MissionTheaterModal = React.lazy(() => import('../theater/MissionTheaterModal').then(m => ({ default: m.MissionTheaterModal })));
const AfterActionReviewModal = React.lazy(() => import('../aar/AfterActionReviewModal').then(m => ({ default: m.AfterActionReviewModal })));
const CampaignRunner = React.lazy(() => import('../campaign/CampaignRunner').then(m => ({ default: m.CampaignRunner })));

interface ModalLayerProps {
  state: SatelliteState;
  scenarioList: FDIRScenario[];
  activeScenario: FDIRScenario;
  aarRecord: AARRecord | null;
  setAarRecord: (r: AARRecord | null) => void;
  showAICoPilot: boolean; setShowAICoPilot: (v: boolean) => void;
  showML: boolean; setShowML: (v: boolean) => void;
  showRealData: boolean; setShowRealData: (v: boolean) => void;
  showSpaceWeather: boolean; setShowSpaceWeather: (v: boolean) => void;
  showAuthoring: boolean; setShowAuthoring: (v: boolean) => void;
  showFleet: boolean; setShowFleet: (v: boolean) => void;
  showSimulink: boolean; setShowSimulink: (v: boolean) => void;
  showCCSDS: boolean; setShowCCSDS: (v: boolean) => void;
  showRulebook: boolean; setShowRulebook: (v: boolean) => void;
  showCert: boolean; setShowCert: (v: boolean) => void;
  showVault: boolean; setShowVault: (v: boolean) => void;
  // ENH-07: multiplayer room console.
  showRoom: boolean; setShowRoom: (v: boolean) => void;
  // ADV-01: mission debrief (counterfactual branching).
  showDebrief: boolean; setShowDebrief: (v: boolean) => void;
  /** Optional fork preselect (mission time s) captured when FORK was pressed. */
  debriefForkTimeSec?: number;
  // ADV-02: Mission Theater (room session replay).
  showTheater: boolean; setShowTheater: (v: boolean) => void;
  showInstructor: boolean; setShowInstructor: (v: boolean) => void;
  showCampaign: boolean; setShowCampaign: (v: boolean) => void;
  // ENH-03: worker RPC — command execution is async.
  onExecuteCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }>;
  onSelectScenario: (sc: FDIRScenario) => void;
  onAddCustomScenario: (sc: FDIRScenario) => void;
  onSelectSpacecraft: (m: SpacecraftModel) => void;
  onRestartScenario: () => void;
  onInjectManualFault: (fault: string, intensity: number) => void;
  onClearAllFaults: () => void;
  twinRef: React.MutableRefObject<{
    injectFault: (f: string, i: number) => void;
    clearAllFaults: () => void;
    /** ENH-03: structural — callers only count entries (worker mode has no
     *  sync state access). */
    getAlarms: () => readonly unknown[];
  }>;
  ringBufferRef: React.MutableRefObject<TelemetryRingBuffer>;
}

export const ModalLayer: React.FC<ModalLayerProps> = (p) => {
  const propsRef = React.useRef(p);
  // No deps array on purpose — the once-bound keydown handler below reads propsRef.current, so
  // it must track the latest props on every commit; writing at commit (not render) is the BUG-01 fix.
  React.useLayoutEffect(() => { propsRef.current = p; });

  // M-5: one consistent Escape affordance for every modal. Individual modals keep their explicit
  // close buttons; Escape closes the highest-priority visible overlay without affecting the console.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const current = propsRef.current;
      if (current.showCert) current.setShowCert(false);
      else if (current.aarRecord) current.setAarRecord(null);
      else if (current.showCampaign) current.setShowCampaign(false);
      else if (current.showInstructor) current.setShowInstructor(false);
      else if (current.showAICoPilot) current.setShowAICoPilot(false);
      else if (current.showML) current.setShowML(false);
      else if (current.showRealData) current.setShowRealData(false);
      else if (current.showSpaceWeather) current.setShowSpaceWeather(false);
      else if (current.showAuthoring) current.setShowAuthoring(false);
      else if (current.showFleet) current.setShowFleet(false);
      else if (current.showSimulink) current.setShowSimulink(false);
      else if (current.showCCSDS) current.setShowCCSDS(false);
      else if (current.showRulebook) current.setShowRulebook(false);
      else if (current.showVault) current.setShowVault(false);
      else if (current.showRoom) current.setShowRoom(false);
      else if (current.showDebrief) current.setShowDebrief(false);
      else if (current.showTheater) current.setShowTheater(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <Suspense fallback={<div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 text-white font-mono text-xs">Loading module…</div>}>
      {p.showAICoPilot && (
        <Modal title="SARASWATI — AI Flight Controller Co-Pilot">
          <RouteErrorBoundary routeName="/ai" onDismiss={() => p.setShowAICoPilot(false)}>
            <AICoPilotModal state={p.state} onExecuteCommand={p.onExecuteCommand} onClose={() => p.setShowAICoPilot(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showML && (
        <Modal title="NASA Flight Data Trained Machine Learning Anomaly Detector">
          <RouteErrorBoundary routeName="/modal:ml-anomaly" onDismiss={() => p.setShowML(false)}>
            <MLAnomalyMonitorModal state={p.state} ringBufferRef={p.ringBufferRef} onClose={() => p.setShowML(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showRealData && (
        <Modal title="Real-Time Telemetry Feeds & Public On-Orbit Data Assets">
          <RouteErrorBoundary routeName="/modal:real-data" onDismiss={() => p.setShowRealData(false)}>
            <RealDataStreamingModal onClose={() => p.setShowRealData(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showSpaceWeather && (
        <Modal title="Space Weather & Orbital Radiation Environment (SWPC Feed)">
          <RouteErrorBoundary routeName="/modal:space-weather" onDismiss={() => p.setShowSpaceWeather(false)}>
            <SpaceWeatherHUDModal state={p.state} onClose={() => p.setShowSpaceWeather(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showAuthoring && (
        <Modal title="FDIR Scenario Authoring Studio & YAML Compiler">
          <RouteErrorBoundary routeName="/modal:scenario-authoring" onDismiss={() => p.setShowAuthoring(false)}>
            <ScenarioAuthoringModal onAddCustomScenario={p.onAddCustomScenario} onClose={() => p.setShowAuthoring(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showFleet && (
        <Modal title="Constellation & Fleet Operations Overview">
          <RouteErrorBoundary routeName="/modal:fleet" onDismiss={() => p.setShowFleet(false)}>
            <ConstellationFleetView onSelectSatellite={(m) => p.onSelectSpacecraft(m)} onClose={() => p.setShowFleet(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showSimulink && (
        <Modal title="MATLAB / Simulink Aerospace Blockset & Digital Twin Architecture">
          <RouteErrorBoundary routeName="/modal:simulink" onDismiss={() => p.setShowSimulink(false)}>
            <SimulinkModelViewerModal onClose={() => p.setShowSimulink(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showCCSDS && (
        <Modal title="CCSDS 133.0-B-2 Space Packet Protocol (SPP) Telemetry Stream Inspector">
          <RouteErrorBoundary routeName="/modal:ccsds" onDismiss={() => p.setShowCCSDS(false)}>
            <CCSDSPacketInspectorModal state={p.state} onClose={() => p.setShowCCSDS(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showRulebook && (
        <Modal title="Flight Operations Directive (FOD) Malfunction & FDIR Rulebook">
          <RouteErrorBoundary routeName="/modal:rulebook" onDismiss={() => p.setShowRulebook(false)}>
            <FlightOpsRulebookModal onClose={() => p.setShowRulebook(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showCert && p.aarRecord && (
        <Modal title="Certificate of FDIR Operational Competency">
          <RouteErrorBoundary routeName="/modal:cert" onDismiss={() => p.setShowCert(false)}>
            <QualificationCertificateModal record={p.aarRecord} onClose={() => p.setShowCert(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showVault && (
        <Modal title="OrbitDeck Knowledge Vault">
          <RouteErrorBoundary routeName="/modal:vault" onDismiss={() => p.setShowVault(false)}>
            <VaultViewerModal onClose={() => p.setShowVault(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showRoom && (
        <Modal title="Multiplayer Training Room — Instructor / Trainee Session">
          <RouteErrorBoundary routeName="/modal:room" onDismiss={() => p.setShowRoom(false)}>
            <MultiplayerRoomModal onClose={() => p.setShowRoom(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showDebrief && (
        <Modal title="Mission Debrief — Counterfactual Branching">
          <RouteErrorBoundary routeName="/modal:debrief" onDismiss={() => p.setShowDebrief(false)}>
            <MissionDebriefModal onClose={() => p.setShowDebrief(false)} initialForkTimeSec={p.debriefForkTimeSec} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showTheater && (
        <Modal title="Mission Theater — Room Session Replay">
          <RouteErrorBoundary routeName="/modal:theater" onDismiss={() => p.setShowTheater(false)}>
            <MissionTheaterModal onClose={() => p.setShowTheater(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {p.showCampaign && (
        <Modal title="PSLV-C59 Campaign Orchestrator">
          <RouteErrorBoundary routeName="/modal:campaign" onDismiss={() => p.setShowCampaign(false)}>
            <CampaignRunner twinRef={p.twinRef} onAAR={p.setAarRecord} onClose={() => p.setShowCampaign(false)} />
          </RouteErrorBoundary>
        </Modal>
      )}
      {/* Instructor panel: docked side panel (fixed top-14 right-4), not a modal
          overlay — intentionally left outside the <Modal> dialog primitive. */}
      {p.showInstructor && (
        <div className="fixed top-14 right-4 z-40 w-96 max-h-[85vh] shadow-2xl animate-in slide-in-from-right-4 duration-200">
          <InstructorControlPanel
            scenarios={p.scenarioList}
            activeScenario={p.activeScenario}
            onSelectScenario={(sc) => { p.onSelectScenario(sc); p.setShowInstructor(false); }}
            onInjectManualFault={(f, i) => p.twinRef.current.injectFault(f, i)}
            onClearAllFaults={() => p.twinRef.current.clearAllFaults()}
            onOpenAuthoringStudio={() => { p.setShowInstructor(false); p.setShowAuthoring(true); }}
          />
        </div>
      )}
      {p.aarRecord && (
        <Modal title="After-Action Review (AAR) Debrief">
          <RouteErrorBoundary routeName="/modal:aar" onDismiss={() => p.setAarRecord(null)}>
            <AfterActionReviewModal record={p.aarRecord} onClose={() => p.setAarRecord(null)} onRestart={p.onRestartScenario} onOpenCertificate={() => p.setShowCert(true)} />
          </RouteErrorBoundary>
        </Modal>
      )}
    </Suspense>
  );
};
