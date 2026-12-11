/**
 * modalRegistry — the ONE declaration site for every overlay, dialog and
 * docked panel in the app (architecture pass).
 *
 * Previously each modal was wired in four places: an App useState boolean,
 * a MissionHeader setter prop + button, a ModalLayer show/set prop pair +
 * slot, and the hardcoded 18-branch Escape chain. Adding a modal meant
 * touching all four. Now a modal is ONE entry in MODAL_DEFS below; the
 * header renders its trigger via <ModalNavButton>, ModalLayer renders its
 * slot, and the Escape priority is the escapeOrder field.
 *
 * This module is DATA + LOGIC only (no component exports) — the render
 * components (ModalNavButton / ModalSlot) live in ModalChrome.tsx, which
 * keeps Vite fast-refresh boundaries precise (component-only modules).
 *
 * Invariants preserved from the pre-registry code (do not regress):
 *  - D03-takeover: ONE Suspense boundary per slot (a chunk load never
 *    unmounts sibling modals).
 *  - FEAT-14: dialog semantics (role/aria/focus trap) come from <Modal>.
 *  - A02 MAJOR-3: every lazy mount is fenced in its own RouteErrorBoundary;
 *    Dismiss closes that modal only.
 *  - M-5: Escape closes the highest-priority visible overlay (lowest
 *    escapeOrder) without touching the console.
 *  - The AAR dialog is data-driven (visible while aarRecord exists) so the
 *    twin store can open it on scenario completion without importing UI.
 */
import React, { type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Brain, BrainCircuit, Book, BookOpen, Clapperboard, Clock, Cpu, Database,
  History, Sliders, SunMedium, Terminal, Users,
} from 'lucide-react';
import type { AARRecord, FDIRScenario, SatelliteState, SpacecraftModel } from '../../types/satellite';
import type { MissionEvent } from '../../sim/branchSimulator';
import type { TelemetryRingBuffer } from '../../utils/telemetryRingBuffer';
import {
  closeModalId, openModalId, useModalStore, type ModalId,
} from '../../state/modalStore';
import { InstructorControlPanel } from '../instructor/InstructorControlPanel';
import { showToast } from '../../utils/toast';

/** Everything a modal render may need, assembled once by App. */
export interface ModalCtx {
  state: SatelliteState;
  scenarioList: FDIRScenario[];
  activeScenario: FDIRScenario;
  aarRecord: AARRecord | null;
  setAarRecord: (r: AARRecord) => void;
  clearAarRecord: () => void;
  onExecuteCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }>;
  onSelectScenario: (sc: FDIRScenario) => void;
  onAddCustomScenario: (sc: FDIRScenario) => void;
  onSelectSpacecraft: (m: SpacecraftModel) => void;
  onRestartScenario: () => void;
  /** ENH-03: worker RPC refs — instructor panel + campaign + ML modal. */
  twinRef: React.MutableRefObject<{
    injectFault: (f: string, i: number) => void;
    clearAllFaults: () => void;
    getAlarms: () => readonly unknown[];
    /** Evidence pack step 3: optional journal provider — type only here;
     *  the campaign runner is the consumer (see TwinFaultInjector). */
    getMissionEventJournal?: () => readonly MissionEvent[];
  }>;
  ringBufferRef: React.MutableRefObject<TelemetryRingBuffer>;
  /**
   * View routing, supplied by App. Optional because most modals never leave the
   * console; the ones that do (the FMECA intake's "what now") have no other way
   * to reach `setViewMode`, which lives in App and is not part of the URL until
   * the next reload.
   */
  onNavigateView?: (view: '3d' | 'groundtrack' | 'mcc' | 'wall' | 'adopt') => void;
}

/** Header trigger metadata (undefined = no header button). */
export interface ModalNav {
  label: string;
  icon: LucideIcon;
  /** Icon color override (defaults to the button's inherited color). */
  iconClass?: string;
  /** Verbatim button classes — the two design tiers keep their exact looks. */
  className: string;
  /** Open-state classes for toggle buttons (instructor). */
  activeClassName?: string;
  ariaLabel: string;
  title?: string;
  /** Toggle semantics (docked panel) instead of open-only (dialog). */
  toggle?: boolean;
}

export interface ModalDef {
  /** Registry key; 'aar' is data-driven (see header). */
  id: ModalId | 'aar';
  /** Flag-driven store id for the header/slot controls. Null for the record-driven 'aar' def.
   *  ModalChrome's nav buttons and ModalLayer's visibility both read this, so the
   *  `def.id as ModalId` casts at those call sites are unnecessary. */
  readonly storeId: ModalId | null;
  /** Accessible dialog name (ModalSlot title). */
  title: string;
  /** RouteErrorBoundary label. */
  routeName: string;
  /** Escape priority: lowest number closes first (M-5 chain order). */
  escapeOrder: number;
  /** 'panel' renders outside the <Modal> dialog primitive (instructor). */
  variant?: 'dialog' | 'panel';
  nav?: ModalNav;
  /** Visibility beyond the store flag (cert/aar need the record). */
  isOpen?: (open: boolean, ctx: ModalCtx) => boolean;
  /** Close side effects beyond clearing the flag (aar clears the record). */
  close?: (ctx: ModalCtx) => void;
  render: (ctx: ModalCtx, close: () => void) => ReactNode;
}

/**
 * N1 (2026-12-02): the adoption guide's FMECA-mapping entry.
 *
 * The FMECA modal's "Open the adoption guide" step used to call
 * ctx.onNavigateView('adopt') and nothing else. AdoptionWorkspace resolves a
 * STICKY `?section=` on mount, so the visitor who had just mapped their FMECA
 * landed on whatever section was last open — possibly the limits register —
 * rather than the guide's own FMECA→scenario walkthrough. The callback was
 * type-correct; the defect was the stale param. This is the slug the door
 * writes so the next step is deterministic.
 */
export const FMECA_ADOPTION_SECTION = 'fmeca-to-scenario';

/**
 * N1: write the adopt deep link at the FMECA door, OVERWRITING any stale
 * section, immediately before the view switch. Kept here (not in App) so the
 * door and its target slug are declared together and unit-tested as a pair.
 */
export function setAdoptionSectionForFmeca(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    params.set('view', 'adopt');
    params.set('section', FMECA_ADOPTION_SECTION);
    window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
    // If the workspace is ALREADY mounted (the modal was opened from inside
    // the guide), a replaceState alone never reaches it — AdoptionWorkspace
    // re-reads `?section=` on popstate, which is exactly the signal a
    // same-document URL update emits. Dispatching it makes the door
    // deterministic on both paths: fresh mount (reads the URL) and live move.
    window.dispatchEvent(new PopStateEvent('popstate'));
  } catch {
    /* jsdom/private mode — the view switch itself still works */
  }
}

// ── lazy modal chunks (unchanged code-split discipline: each <~30KB) ────────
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
// PricingModal shipped with a 380-line test suite and NO importer: a complete,
// honest price list (five tiers, indicative ranges rendered as "from …", USD
// conversion) that no visitor could reach. This is that door.
const PricingModal = React.lazy(() => import('../commercial/PricingModal').then(m => ({ default: m.PricingModal })));
// ENH-07: two-seat multiplayer room console.
const MultiplayerRoomModal = React.lazy(() => import('../multiplayer/MultiplayerRoomModal').then(m => ({ default: m.MultiplayerRoomModal })));
// ADV-01: deterministic counterfactual branching debrief.
const MissionDebriefModal = React.lazy(() => import('../debrief/MissionDebriefModal').then(m => ({ default: m.MissionDebriefModal })));
// ADV-02: Mission Theater — room session journal replay.
const MissionTheaterModal = React.lazy(() => import('../theater/MissionTheaterModal').then(m => ({ default: m.MissionTheaterModal })));
const AfterActionReviewModal = React.lazy(() => import('../aar/AfterActionReviewModal').then(m => ({ default: m.AfterActionReviewModal })));
const CampaignRunner = React.lazy(() => import('../campaign/CampaignRunner').then(m => ({ default: m.CampaignRunner })));
// Startup intake: paste-a-FMECA → honest gap list. Lazy like every other modal;
// it is reached from the cold-entry banner, not the header strip.
const FmecaMappingModal = React.lazy(() => import('../adoption/FmecaMappingModal').then(m => ({ default: m.FmecaMappingModal })));
// C06: post-scenario alarm history review timeline.
const AlarmHistoryModal = React.lazy(() => import('../mcc/AlarmHistoryModal').then(m => ({ default: m.AlarmHistoryModal })));
// The pilot report and its owner-scoped AAR reader (services/aarHistory) shipped
// fully tested and imported by nothing — a customer-facing trajectory report with
// no door. This is that door (banner + adoption guide open it). Lazy like every
// other modal so its fetch/AAR graph stays off the entry chunk.
const PilotReportModal = React.lazy(() => import('../pilot/PilotReportModal').then(m => ({ default: m.PilotReportModal })));

// ── the registry ─────────────────────────────────────────────────────────────
// escapeOrder mirrors the historical M-5 chain exactly (cert first, alarm
// history last); nav entries carry the verbatim MissionHeader button
// classes so the redesign is visually byte-identical.
export const MODAL_DEFS: readonly ModalDef[] = [
  {
    id: 'cert',
    storeId: 'cert',
    title: 'Qualification record',
    routeName: '/modal:cert',
    escapeOrder: 0,
    isOpen: (open, ctx) => open && ctx.aarRecord !== null,
    render: (ctx, close) =>
      ctx.aarRecord ? (
        <QualificationCertificateModal record={ctx.aarRecord} onClose={close} />
      ) : null,
  },
  {
    id: 'aar',
    storeId: null,
    title: 'After-action review',
    routeName: '/modal:aar',
    escapeOrder: 1,
    // Data-driven: visible while aarRecord exists (twinStore/campaign set it).
    isOpen: (_open, ctx) => ctx.aarRecord !== null,
    close: (ctx) => ctx.clearAarRecord(),
    render: (ctx, close) =>
      ctx.aarRecord ? (
        <AfterActionReviewModal
          record={ctx.aarRecord}
          onClose={close}
          onRestart={ctx.onRestartScenario}
          onOpenCertificate={() => openModalId('cert')}
        />
      ) : null,
  },
  {
    id: 'campaign',
    storeId: 'campaign',
    title: 'PSLV-C59 ISRO IMS-1 MicroSat — 12-Hour LEOP Rehearsal',
    routeName: '/modal:campaign',
    escapeOrder: 2,
    nav: {
      label: 'Campaign',
      icon: Clock,
      iconClass: 'text-sky-400',
      className: 'flex items-center space-x-1 px-2.5 py-1 bg-sky-950/60 hover:bg-sky-900/70 text-sky-300 rounded-lg border border-sky-800/70 transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open PSLV-C59 campaign orchestrator',
      title: '4.6 PSLV-C59 Campaign Orchestrator — 10 scenarios T+00:00→T+12:00',
    },
    render: (ctx, close) => (
      <CampaignRunner hostedByModal twinRef={ctx.twinRef} onAAR={ctx.setAarRecord} onClose={close} />
    ),
  },
  {
    id: 'fmeca',
    storeId: 'fmeca',
    title: 'Map your FMECA',
    routeName: '/modal:fmeca',
    // 13 is free since the vault modal was removed; a duplicate here is a
    // registry invariant violation (modalLayerRegistry test pins uniqueness).
    escapeOrder: 13,
    // Deliberately NOT in NAV_HEADER: this is a first-contact evaluation
    // surface (reached from the cold-entry banner), not a permanent tool an
    // operator needs while flying. Keeping it off the header strip is what
    // stops it cluttering the console for a working team.
    render: (ctx, close) => (
      <FmecaMappingModal
        onClose={close}
        // Before this was wired, the modal's "what now" call-to-action never
        // rendered at all: the prop was optional and no caller supplied it, so
        // a visitor who mapped their FMECA got a verdict and no next step.
        onOpenAdoption={
          ctx.onNavigateView
            ? () => {
                // N1: deterministic next step. Write the guide's FMECA entry
                // over any stale ?section= BEFORE switching views, so the
                // workspace's mount-time read lands there — not on the last
                // section the visitor happened to have open.
                setAdoptionSectionForFmeca();
                close();
                ctx.onNavigateView?.('adopt');
              }
            : undefined
        }
      />
    ),
  },
  {
    id: 'pricing',
    storeId: 'pricing',
    title: 'Plans & pricing',
    routeName: '/modal:pricing',
    // Next free value after the 18 existing defs (0 is already taken twice);
    // the uniqueness invariant in modalLayerRegistry.test.ts rejects a tie.
    escapeOrder: 18,
    // NO `variant`. `variant: 'panel'` makes ModalSlot render the node BARE,
    // with no <Modal> wrapper or overlay (ModalChrome.tsx:171-174) — correct for
    // the docked instructor side-panel, which supplies its own fixed container,
    // but wrong for PricingModal, which renders dialog CONTENT and expects to be
    // wrapped. Shipped with `variant: 'panel'`, the store set pricing:true and
    // NOTHING appeared. Unit tests passed because they render ModalLayer in a
    // harness, which never exercised the difference; only a live click found it.
    render: (_ctx, close) => <PricingModal onClose={close} />,
  },
  {
    id: 'instructor',
    storeId: 'instructor',
    title: 'Instructor Injection Deck',
    routeName: '/modal:instructor',
    escapeOrder: 3,
    variant: 'panel',
    nav: {
      label: 'Instructor',
      icon: Sliders,
      className: 'flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold transition shadow-sm bg-mcc-panel2 text-mcc-text border-mcc-line hover:bg-mcc-line',
      activeClassName: 'flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold transition shadow-sm bg-mcc-caution text-black border-mcc-caution',
      ariaLabel: 'Open instructor injection panel',
      toggle: true,
    },
    render: (ctx, close) => (
      <div className="fixed right-4 top-[min(9rem,20dvh)] z-40 w-[min(29rem,calc(100vw-2rem))] max-h-[calc(100dvh-min(9rem,20dvh)-1rem)] overflow-y-auto rounded-lg shadow-xl shadow-black/30">
        <InstructorControlPanel
          scenarios={ctx.scenarioList}
          activeScenario={ctx.activeScenario}
          onSelectScenario={(sc) => { ctx.onSelectScenario(sc); close(); }}
          onInjectManualFault={(f, i) => { ctx.twinRef.current.injectFault(f, i); showToast(`Fault injected: ${f} at ${i}% intensity.`, 'warning'); }}
          onClearAllFaults={() => ctx.twinRef.current.clearAllFaults()}
          onOpenAuthoringStudio={() => { close(); openModalId('authoring'); }}
          onClose={close}
        />
      </div>
    ),
  },
  {
    id: 'aicopilot',
    storeId: 'aicopilot',
    title: 'SARASWATI co-pilot',
    routeName: '/ai',
    escapeOrder: 4,
    nav: {
      label: 'AI Co-Pilot',
      icon: Brain,
      className: 'flex items-center space-x-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition text-[11px] font-bold shadow',
      ariaLabel: 'Open SARASWATI AI co-pilot',
      title: 'SARASWATI — AI Flight Controller Co-Pilot',
    },
    render: (ctx, close) => (
      <AICoPilotModal state={ctx.state} onExecuteCommand={ctx.onExecuteCommand} onClose={close} />
    ),
  },
  {
    id: 'ml',
    storeId: 'ml',
    title: 'ML anomaly monitor',
    routeName: '/modal:ml-anomaly',
    escapeOrder: 5,
    nav: {
      label: 'NASA ML',
      icon: BrainCircuit,
      iconClass: 'text-indigo-300',
      className: 'flex items-center space-x-1 px-2.5 py-1 bg-indigo-950/60 hover:bg-indigo-900/70 text-indigo-300 rounded-lg border border-indigo-800/70 transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open NASA-trained ML anomaly monitor',
      title: 'NASA-Trained ML Anomaly Detector',
    },
    render: (ctx, close) => (
      <MLAnomalyMonitorModal state={ctx.state} ringBufferRef={ctx.ringBufferRef} onClose={close} />
    ),
  },
  {
    id: 'realdata',
    storeId: 'realdata',
    title: 'Telemetry feeds and archives',
    routeName: '/modal:real-data',
    escapeOrder: 6,
    nav: {
      label: 'Real Ingest',
      icon: Database,
      iconClass: 'text-emerald-400',
      className: 'flex items-center space-x-1 px-2 py-1 bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-300 rounded-lg border border-emerald-800/70 transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open real-time ingest feeds',
      title: 'Real Ingest: NOAA SWPC, ESA OPS-SAT, NASA Telemanom',
    },
    render: (_ctx, close) => <RealDataStreamingModal onClose={close} />,
  },
  {
    id: 'spaceweather',
    storeId: 'spaceweather',
    title: 'Space weather and orbital environment',
    routeName: '/modal:space-weather',
    escapeOrder: 7,
    nav: {
      label: 'Space Weather',
      icon: SunMedium,
      iconClass: 'text-amber-400',
      className: 'flex items-center space-x-1 px-2 py-1 bg-amber-950/60 hover:bg-amber-900/70 text-amber-300 rounded-lg border border-amber-800/70 transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open space weather monitor',
      title: 'Space Weather, Solar Flux & SAA Monitor',
    },
    render: (ctx, close) => <SpaceWeatherHUDModal state={ctx.state} onClose={close} />,
  },
  {
    id: 'authoring',
    storeId: 'authoring',
    title: 'FDIR Scenario Authoring Studio & YAML Compiler',
    routeName: '/modal:scenario-authoring',
    escapeOrder: 8,
    render: (ctx, close) => (
      <ScenarioAuthoringModal hostedByModal onAddCustomScenario={ctx.onAddCustomScenario} onClose={close} />
    ),
  },
  {
    id: 'fleet',
    storeId: 'fleet',
    title: 'Constellation & Fleet Operations Overview',
    routeName: '/modal:fleet',
    escapeOrder: 9,
    render: (ctx, close) => (
      <ConstellationFleetView
        onSelectSatellite={(m) => { ctx.onSelectSpacecraft(m); close(); }}
        onClose={close}
      />
    ),
  },
  {
    id: 'simulink',
    storeId: 'simulink',
    title: 'Simulink & digital twin architecture',
    routeName: '/modal:simulink',
    escapeOrder: 10,
    nav: {
      label: 'Simulink',
      icon: Cpu,
      iconClass: 'text-rose-400',
      className: 'flex items-center space-x-1 px-2 py-1 bg-rose-950/60 hover:bg-rose-900/70 text-rose-300 rounded-lg border border-rose-800/70 transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open Simulink aerospace architecture viewer',
      title: 'Simulink / MathWorks Aerospace Architecture',
    },
    render: (_ctx, close) => <SimulinkModelViewerModal onClose={close} />,
  },
  {
    id: 'ccsds',
    storeId: 'ccsds',
    title: 'CCSDS Space Packet Protocol (SPP) packet visualiser',
    routeName: '/modal:ccsds',
    escapeOrder: 11,
    nav: {
      label: 'CCSDS',
      icon: Terminal,
      iconClass: 'text-mcc-info',
      className: 'flex items-center space-x-1 px-2 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text rounded-lg border border-mcc-line transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open CCSDS packet visualiser',
      title: 'CCSDS packet visualiser',
    },
    render: (ctx, close) => <CCSDSPacketInspectorModal state={ctx.state} onClose={close} />,
  },
  {
    id: 'rulebook',
    storeId: 'rulebook',
    title: 'Flight operations rulebook',
    routeName: '/modal:rulebook',
    escapeOrder: 12,
    nav: {
      label: 'FOD',
      icon: Book,
      iconClass: 'text-mcc-caution',
      className: 'flex items-center space-x-1 px-2 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text rounded-lg border border-mcc-line transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open flight operations rulebook',
      title: 'Flight Operations Rulebook (FOD Directive)',
    },
    render: (_ctx, close) => <FlightOpsRulebookModal onClose={close} />,
  },
  {
    id: 'room',
    storeId: 'room',
    title: 'Multiplayer training room',
    routeName: '/modal:room',
    escapeOrder: 14,
    nav: {
      label: 'Room',
      icon: Users,
      iconClass: 'text-mcc-info',
      className: 'flex items-center space-x-1.5 px-2.5 py-1 bg-cyan-950/60 hover:bg-cyan-900/70 text-cyan-300 rounded-lg border border-cyan-800/70 transition text-xs font-bold shadow-sm',
      ariaLabel: 'Open multiplayer training room',
    },
    render: (_ctx, close) => <MultiplayerRoomModal hostedByModal onClose={close} />,
  },
  {
    id: 'debrief',
    storeId: 'debrief',
    title: 'Mission debrief',
    routeName: '/modal:debrief',
    escapeOrder: 15,
    render: (_ctx, close) => (
      <MissionDebriefModal
        onClose={close}
        initialForkTimeSec={useModalStore.getState().debriefForkTimeSec}
      />
    ),
  },
  {
    id: 'theater',
    storeId: 'theater',
    title: 'Mission theater',
    routeName: '/modal:theater',
    escapeOrder: 16,
    nav: {
      label: 'Theater',
      icon: Clapperboard,
      iconClass: 'text-violet-300',
      className: 'flex items-center space-x-1.5 px-2.5 py-1 bg-violet-950/60 hover:bg-violet-900/70 text-violet-300 rounded-lg border border-violet-800/70 transition text-xs font-bold shadow-sm',
      ariaLabel: 'Open mission theater session replay',
    },
    render: (_ctx, close) => <MissionTheaterModal onClose={close} />,
  },
  {
    id: 'alarmHistory',
    storeId: 'alarmHistory',
    title: 'Alarm history',
    routeName: '/modal:alarm-history',
    escapeOrder: 17,
    nav: {
      label: 'Alarms',
      icon: History,
      iconClass: 'text-mcc-info',
      className: 'flex items-center space-x-1 px-2 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text rounded-lg border border-mcc-line transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open alarm history review',
      title: 'Alarm History — Mission Timeline Review',
    },
    render: (_ctx, close) => <AlarmHistoryModal hostedByModal onClose={close} />,
  },
  {
    id: 'pilot',
    storeId: 'pilot',
    title: 'Pilot report Stored run trajectory',
    routeName: '/modal:pilot',
    escapeOrder: 19,
    // I4: the banner (its original only door) persists dismissal and never
    // rendered for deep links, so the report was unreachable for anyone who
    // closed the strip. A durable door belongs in the tools menu that every
    // console view already carries.
    nav: {
      label: 'Pilot Report',
      icon: BookOpen,
      iconClass: 'text-mcc-info',
      className: 'flex items-center space-x-1 px-2 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text rounded-lg border border-mcc-line transition text-[11px] font-bold shadow-sm',
      ariaLabel: 'Open pilot report',
      title: 'Pilot Report — your stored, scored rehearsal runs',
    },
    render: (_ctx, close) => <PilotReportModal onClose={close} />,
  },
];

/** Default close: clear the store flag. */
export function closeModalDef(def: ModalDef, ctx: ModalCtx): void {
  if (def.close) def.close(ctx);
  if (def.storeId !== null) closeModalId(def.storeId);
}

/**
 * Visibility given the CURRENT open map (passed by the subscriber so React
 * re-renders on flag changes) — default is the store flag; cert/aar layer
 * the aarRecord data gate on top via isOpen.
 */
export function modalDefVisible(
  def: ModalDef,
  openMap: Partial<Record<ModalId, boolean>>,
  ctx: ModalCtx,
): boolean {
  const open = def.id === 'aar' ? false : openMap[def.id as ModalId] === true;
  return def.isOpen ? def.isOpen(open, ctx) : open;
}

/** Registry lookup for header wiring. */
export function getModalDef(id: ModalId | 'aar'): ModalDef {
  const def = MODAL_DEFS.find((d) => d.id === id);
  if (!def) throw new Error(`modalRegistry: unknown modal id "${id}"`);
  return def;
}

/**
 * Header trigger order (visual left→right). Group A sits before the audio
 * + voice controls, group B after them — the pre-registry MissionHeader
 * order, preserved exactly.
 */
/**
 * Header trigger order — now a single tool menu instead of a row of pills.
 *
 * REDESIGN: the header used to render every nav entry as a coloured pill
 * (bg-sky-950, rose-950, indigo-600, amber-950 …). Fourteen loud pills at
 * three different sizes wrapped into a second row that overlapped the console
 * tab strip, and because each pill carried its own hue, colour stopped
 * meaning "severity" and started meaning "which button is this" — the one
 * thing a flight console cannot afford. The menu keeps every accessible name
 * and the same store wiring, so behaviour and tests are unchanged; only the
 * presentation collapsed.
 */
export const NAV_HEADER: readonly ModalId[] = [
  'aicopilot', 'ml', 'realdata', 'campaign', 'alarmHistory', 'spaceweather',
  'rulebook', 'ccsds', 'simulink', 'room', 'theater', 'instructor',
  // I4: durable door for the pilot report — the cold-entry banner persists
  // dismissal and never rendered on deep links, which left the report with no
  // reliable entry at all.
  'pilot',
];

/** Kept for compatibility with callers that still split the two groups. */
export const NAV_GROUP_A: readonly ModalId[] = NAV_HEADER;
export const NAV_GROUP_B: readonly ModalId[] = [];

// The render components (ModalNavButton / ModalSlot) live in ModalChrome.tsx:
// fast-refresh needs component-only modules, so this file stays pure data +
// logic and that one exports only components.
