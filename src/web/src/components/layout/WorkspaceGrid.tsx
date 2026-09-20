import React from 'react';
import { SatelliteState, AlarmItem, FDIRScenario } from '../../types/satellite';
import { TelemetryDashboard } from '../console/TelemetryDashboard';
import { FDIRChecklistPanel } from '../fdir/FDIRChecklistPanel';
import { OrbitGroundTrackMap } from '../console/OrbitGroundTrackMap';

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
  alarms: AlarmItem[];
  selectedComponent: string | null;
  setSelectedComponent: (id: string | null) => void;
  activeScenario: FDIRScenario;
  scenarioRunId: number;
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
  selectedComponent,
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
    <main id="main-content" tabIndex={-1} className="flex-1 p-3 grid grid-cols-12 gap-3 min-h-0 overflow-hidden outline-none">
      <section className="col-span-12 lg:col-span-5 h-full flex flex-col min-h-0">
        {viewMode === '3d' ? (
          <React.Suspense
            fallback={
              <div className="w-full h-full bg-slate-950 border border-slate-300 rounded-xl flex items-center justify-center font-mono text-xs text-sky-400 animate-pulse">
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

      <section className="col-span-12 lg:col-span-4 h-full flex flex-col min-h-0">
        <TelemetryDashboard state={satelliteState} alarms={alarms} onAcknowledgeAlarm={onAcknowledgeAlarm} onExecuteCommand={onExecuteCommand} />
      </section>

      <section className="col-span-12 lg:col-span-3 h-full flex flex-col min-h-0">
        <FDIRChecklistPanel key={`${activeScenario.id}:${scenarioRunId}`} scenario={activeScenario} satelliteState={satelliteState} onExecuteCommand={onExecuteCommand} onCompleteScenario={onCompleteScenario} onRestartScenario={onRestartScenario} />
      </section>
    </main>
  );
};
