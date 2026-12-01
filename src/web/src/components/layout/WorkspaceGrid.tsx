import React from 'react';
import { SatelliteState, AlarmItem, FDIRScenario } from '../../types/satellite';
import { FDIRChecklistPanel } from '../fdir/FDIRChecklistPanel';
import { OrbitGroundTrackMap } from '../console/OrbitGroundTrackMap';

// W59 (PERF-01 regression): TelemetryDashboard was STATICALLY imported here,
// which silently undid the code-splitting vite.config.ts documents. It reaches
// recharts through ReactionWheelChart (`import { LineChart, … } from
// 'recharts'`), so the whole 351 KB LineChart chunk landed in the entry's
// static-import closure and onto first paint. The CI preload-set gate has been
// failing because of exactly this — it was correct, the code was not.
//
// The fix is the same shape already used for the 3D viewer below: a React.lazy
// boundary. TelemetryDashboard is always rendered by this grid, so the dynamic
// import resolves immediately in practice; the point is that the module
// *graph* no longer forces recharts into the eager path.
const TelemetryDashboard = React.lazy(() =>
  import('../console/TelemetryDashboard').then(m => ({ default: m.TelemetryDashboard }))
);

// §3.C #6: dynamic-import the 3D viewer so three.js + R3F (~600 KB gz) load
// in a separate chunk instead of the entry bundle. The 2D ground track and
// telemetry panels render immediately; the 3D cockpit streams in on first paint.
// T3D-6/T3D-7 fix: the vanilla three.js viewer (Satellite3DViewer.tsx) and the
// VITE_USE_R3F selector flag are deleted — the R3F viewer is the only viewer.
const Satellite3DViewerR3F = React.lazy(() =>
  import('../3d/Satellite3DViewerR3F').then(m => ({ default: m.Satellite3DViewerR3F }))
);

interface WorkspaceGridProps {
  satelliteState: SatelliteState;
  alarms?: AlarmItem[];
  // W59: selectedComponent stays in the props contract — App.tsx passes it and the
  // grid is the console's composition seam — but nothing in the LAYOUT reads it:
  // component highlighting is handled inside Satellite3DViewerR3F, which receives
  // setSelectedComponent directly. It is omitted from the destructuring below
  // (an underscore-prefixed alias would be a lie, since the caller sends the
  // un-prefixed name), not deleted, to avoid churning the console shell's API.
  selectedComponent: string | null;
  setSelectedComponent: (id: string | null) => void;
  activeScenario?: FDIRScenario | null;
  scenarioRunId?: number;
  viewMode: '3d' | 'groundtrack';
  onAcknowledgeAlarm: (id: string) => void;
  // ENH-03: worker RPC — command execution is async.
  onExecuteCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }>;
  onCompleteScenario: () => void;
  onRestartScenario: () => void;
}

/**
 * 3.1 — WorkspaceGrid (60 lines): 3-column console layout
 * Left 5 cols: 3D Viewport or Ground Track | Center 4 cols: Telemetry | Right 3 cols: FDIR
 * Keeps App as shell; no business logic, pure layout.
 */
export const WorkspaceGrid: React.FC<WorkspaceGridProps> = ({
  satelliteState,
  alarms,
  setSelectedComponent,
  activeScenario,
  scenarioRunId,
  viewMode,
  onAcknowledgeAlarm,
  onExecuteCommand,
  onCompleteScenario,
  onRestartScenario,
}) => {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label="Mission Console Workspace"
      className="flex-1 p-3 grid grid-cols-12 gap-3 min-h-0 overflow-y-auto lg:overflow-hidden outline-none"
    >
      <h1 className="sr-only">Mission Console Workspace</h1>
      <section
        aria-label={viewMode === '3d' ? '3D Digital Twin Viewport' : 'Orbit Ground Track Map'}
        className="col-span-12 lg:col-span-5 h-full flex flex-col min-h-0"
      >
        {viewMode === '3d' ? (
          <React.Suspense
            fallback={
              <div className="w-full h-full bg-mcc-void border border-slate-300 rounded-xl flex items-center justify-center font-mono text-xs text-sky-400 animate-pulse">
                Initializing 3D Digital Twin…
              </div>
            }
          >
            <Satellite3DViewerR3F state={satelliteState} onSelectComponent={setSelectedComponent} />
          </React.Suspense>
        ) : (
          <OrbitGroundTrackMap state={satelliteState} />
        )}
      </section>

      <section
        aria-label="Telemetry and Alarms Dashboard"
        className="col-span-12 lg:col-span-4 h-full flex flex-col min-h-0"
      >
        {/* W59: Suspense boundary for the lazy TelemetryDashboard. Falls back
            to the same panel-sized placeholder the 3D viewer uses, so the
            console grid keeps its layout instead of collapsing while the
            recharts chunk streams in. */}
        <React.Suspense
          fallback={
            <div className="flex-1 min-h-0 flex items-center justify-center border border-white/10 bg-black/30">
              <span className="font-mono text-[12px] leading-tight uppercase tracking-widest text-cyan-200">
                Loading telemetry…
              </span>
            </div>
          }
        >
          <TelemetryDashboard
            state={satelliteState}
            alarms={alarms ?? []}
            onAcknowledgeAlarm={onAcknowledgeAlarm}
            onExecuteCommand={onExecuteCommand}
          />
        </React.Suspense>
      </section>

      <section
        aria-label="FDIR Checklist and Procedures"
        className="col-span-12 lg:col-span-3 h-full flex flex-col min-h-0"
      >
        {activeScenario ? (
          <FDIRChecklistPanel
            key={`${activeScenario.id}:${scenarioRunId ?? 0}`}
            scenario={activeScenario}
            satelliteState={satelliteState}
            onExecuteCommand={onExecuteCommand}
            onCompleteScenario={onCompleteScenario}
            onRestartScenario={onRestartScenario}
          />
        ) : (
          <div className="flex-1 min-h-0 flex items-center justify-center border border-white/10 bg-black/30 text-mcc-text font-mono text-xs">
            No active scenario
          </div>
        )}
      </section>
    </main>
  );
};
