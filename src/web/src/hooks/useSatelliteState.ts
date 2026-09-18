/**
 * ENH-01 (2026-09-09): this hook is now a thin **compatibility adapter** over
 * the `twinStore` module singleton (`src/state/twinStore.ts`).
 *
 * History: the H-6 fix extracted twin lifecycle + telemetry history + scenario
 * handling from App.tsx's 619-line god component into this hook. That cured
 * the *organizational* problem but kept the *runtime* one: the hook ran the
 * 100 ms tick itself and pushed a fresh `getStateForRender()` clone into React
 * state ten times per second, re-rendering every mounted component (App →
 * WorkspaceGrid → viewer/dashboard/checklist AND the whole ModalLayer) at
 * 10 Hz, defeating React.memo via fresh object identity.
 *
 * Now the tick pipeline (twin, interval, ring buffer, 1 Hz history, alarms)
 * lives in the store; components subscribe via the slice hooks in
 * `src/state/twinStoreHooks.ts` and re-render only when their visible slice
 * changes. This hook remains because App/ModalLayer/CampaignRunner consume its
 * return object; it sources everything from the store so BOTH rendering models
 * work during the incremental migration. New code should use the slice hooks
 * directly.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { twinStore } from '../state/twinStore';
import {
  useTwinScenario,
  useTwinReplay,
  useTwinAarRecord,
} from '../state/twinStoreHooks';
import { SatelliteState, SpacecraftModel, AlarmItem, FDIRScenario } from '../types/satellite';
import { TelemetrySnapshot } from '../components/replay/TelemetryReplayBar';
import { TelemetryRingBuffer } from '../utils/telemetryRingBuffer';

export function useSatelliteState() {
  // Own the ticker lifecycle for the mounted console (ref-counted inside the
  // store: StrictMode double-mount still leaves exactly one interval).
  useEffect(() => {
    twinStore.startTicker();
    twinStore.armStartupFault();
    return () => {
      twinStore.stopTicker();
      twinStore.disarmStartupFault();
    };
  }, []);

  const { scenarioList, activeScenario, scenarioRunId } = useTwinScenario();
  const { history: telemetryHistory, isLive, playbackIndex } = useTwinReplay();
  const aarRecord = useTwinAarRecord();

  // Selected component stays local UI state (nothing in the store needs it).
  const [selectedComponent, setSelectedComponent] = useState<string | null>(null);

  // Ring buffer handle: the store owns the buffer; hand out the same instance
  // (App's CSV exporter and ModalLayer consumers read it imperatively).
  const ringBufferRef = useRef<TelemetryRingBuffer>(twinStore.ringBuffer);
  const twinRef = useRef(twinStore.twin);

  return {
    twinRef,
    ringBufferRef,
    // Live path: a 2 Hz throttled App-level subscription — children own their
    // own fine-grained slices, so App itself must not re-render per tick.
    satelliteState: useTwinLiveState(),
    setSatelliteState: ((updater: SatelliteState | ((prev: SatelliteState) => SatelliteState)) => {
      // Replay-path escape hatch (kept for API compatibility). Write-through
      // into the store so the next snapshot carries the override.
      twinStore.overrideState(typeof updater === 'function' ? updater(twinStore.getSnapshot().state) : updater);
    }) as Dispatch<SetStateAction<SatelliteState>>,
    alarms: useTwinLiveAlarms(),
    setAlarms: ((next: AlarmItem[] | ((prev: AlarmItem[]) => AlarmItem[])) => {
      twinStore.overrideAlarms(typeof next === 'function' ? next(twinStore.getSnapshot().alarms) : next);
    }) as Dispatch<SetStateAction<AlarmItem[]>>,
    scenarioList,
    setScenarioList: ((next: FDIRScenario[] | ((prev: FDIRScenario[]) => FDIRScenario[])) => {
      twinStore.setScenarioList(typeof next === 'function' ? next(twinStore.getScenarioList()) : next);
    }) as Dispatch<SetStateAction<FDIRScenario[]>>,
    activeScenario,
    setActiveScenario: (sc: FDIRScenario) => twinStore.setActiveScenario(sc),
    scenarioRunId,
    selectedComponent,
    setSelectedComponent,
    telemetryHistory,
    setTelemetryHistory: ((next: TelemetrySnapshot[] | ((prev: TelemetrySnapshot[]) => TelemetrySnapshot[])) => {
      twinStore.overrideHistory(typeof next === 'function' ? next(twinStore.getSnapshot().history) : next);
    }) as Dispatch<SetStateAction<TelemetrySnapshot[]>>,
    isLive,
    setIsLive: twinStore.setIsLive,
    playbackIndex,
    setPlaybackIndex: (i: number) => twinStore.handleSeek(i),
    aarRecord,
    setAarRecord: twinStore.setAarRecord,
    handleSeek: twinStore.handleSeek,
    handleSelectSpacecraft: twinStore.handleSelectSpacecraft,
    handleSelectScenario: twinStore.handleSelectScenario,
    handleAddCustomScenario: twinStore.handleAddCustomScenario,
    handleRestartScenario: twinStore.handleRestartScenario,
    handleExecuteCommand: twinStore.executeCommand,
    handleAcknowledgeAlarm: twinStore.acknowledgeAlarm,
    handleScenarioComplete: twinStore.handleScenarioComplete,
  };
}

// The two small local hooks below live here (not in twinStoreHooks) because
// they encode the App-level *policy*: App itself must not re-render on every
// tick, so it subscribes to a sampled (throttled) state slice instead of the
// full-rate one. Children that need per-tick data use the fine-grained hooks.

/**
 * App-level state surface: 2 Hz throttled subscription. App re-renders at most
 * twice per second instead of ten, while every consumer that needs full-rate
 * data (viewer HUD, dashboard, checklist) subscribes to its own slice.
 * While paused/replaying, seek swaps push the replayed snapshot immediately.
 */
function useTwinLiveState(): SatelliteState {
  const sigRef = useRef('');
  const cacheRef = useRef<SatelliteState>(twinStore.getSnapshot().state);
  const getSnapshot = useCallback((): SatelliteState => {
    const snap = twinStore.getSnapshot();
    // Signature: store version while live (throttle bounds re-renders to 2 Hz
    // via subscribeThrottled), or the replay identity while paused.
    const sig = snap.isLive
      ? `live:v${snap.version}`
      : `replay:${snap.playbackIndex}:${snap.history[snap.playbackIndex] ? snap.history[snap.playbackIndex].timeSec : 'none'}`;
    if (sigRef.current !== sig) {
      sigRef.current = sig;
      cacheRef.current = snap.state;
    }
    return cacheRef.current;
  }, []);
  const subscribe = useCallback(
    (onStoreChange: () => void) => twinStore.subscribeThrottled(onStoreChange, 500),
    [],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** App-level alarms surface (event-driven: changes only when alarms change). */
function useTwinLiveAlarms(): AlarmItem[] {
  const sigRef = useRef('');
  const cacheRef = useRef<AlarmItem[]>(twinStore.getSnapshot().alarms);
  const getSnapshot = useCallback((): AlarmItem[] => {
    const snap = twinStore.getSnapshot();
    const sig = snap.alarms.map((a) => `${a.id}:${a.severity}:${a.acknowledged ? 1 : 0}`).join('|');
    if (sigRef.current !== sig) {
      sigRef.current = sig;
      cacheRef.current = snap.alarms;
    }
    return cacheRef.current;
  }, []);
  return useSyncExternalStore(twinStore.subscribe, getSnapshot, getSnapshot);
}

export default useSatelliteState;
