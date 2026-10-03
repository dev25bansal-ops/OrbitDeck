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
  useTwinAlarms,
} from '../state/twinStoreHooks';
import { SatelliteState, SpacecraftModel, AlarmItem, FDIRScenario } from '../types/satellite';
import { TelemetrySnapshot } from '../types/replay';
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
  //
  // K2-11 (audit 2026-09-30) — capture-once is safe HERE, and the reason is a
  // store invariant, not luck: `twinStore` is a `const` module singleton built
  // once at import (`twinStore.ts:863`), and both fields below are `readonly`
  // and assigned only in its constructor (`ringBuffer` `:103`/`:183`, `twin`
  // `:110`/`:216`). The paths that look like a swap mutate in place instead —
  // spacecraft reset calls `this.ringBuffer.clear()` (`:605`) and scenario load
  // only rebuilds the transport's inner engine (`twinTransport.ts:561`), while
  // the `twin` handle is a fixed bag of closures over the store (`:216-224`)
  // that keeps routing to whatever engine is current. There is no runtime
  // re-init today, so no refresh branch is shipped; the identity invariant is
  // pinned by a test instead (see useSatelliteState.test.tsx K2-11) — it goes
  // red the day someone adds a swap, which is when this code must resolve
  // through a getter at call time.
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
    // AUDIT FIX (M5 parity): this used to be a local duplicate hook whose
    // fingerprint omitted `cleared` — the twin soft-clears alarms in place,
    // so the App/ModalCtx/TelemetryDashboard surface kept showing CLEARED
    // alarms as active until an unrelated mutation bumped the signature.
    // The canonical useTwinAlarms (twinStoreHooks.ts, M5 audit A04) owns it
    // now — one signature, rAF-coalesced subscription, cleared included.
    alarms: useTwinAlarms(),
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

/** App-level re-render floor: notifications (and therefore renders) at most every 500 ms. */
const LIVE_RENDER_MIN_INTERVAL_MS = 500;

/**
 * App-level state surface: 2 Hz throttled subscription. App re-renders at most
 * twice per second instead of ten, while every consumer that needs full-rate
 * data (viewer HUD, dashboard, checklist) subscribes to its own slice.
 * While paused/replaying, seek swaps push the replayed snapshot immediately.
 *
 * K2-09 (audit 2026-09-30): `getSnapshot` is now PURE. It used to mutate
 * `sigRef`/`cacheRef` during render to hold a signature cache, which breaks the
 * `useSyncExternalStore` purity contract (React may call it any number of times
 * per render, plus outside render in its post-commit staleness checks).
 *
 * The cache was verified to buy nothing before it was removed — `twinStore`
 * hands out a snapshot object that is stable *per commit*, never rebuilt per
 * call (`twinStore.ts:506` returns `this.snap`; only `commit()` at `:513`
 * replaces it), and the `state` inside it is a fresh clone per live tick
 * (`physicsEngine.getStateForRender()`, emitted by the transport at
 * `twinTransport.ts:522`). So a pure read cannot return a new identity on every
 * call, which is the condition that makes `useSyncExternalStore` loop forever.
 * While live the old key was `live:v${version}` and `version` bumps on every
 * commit, so the cache always re-pinned to exactly the same object the pure
 * form returns; the 2 Hz bound is carried entirely by `subscribeThrottled`
 * below, which is what limits how often React is notified at all.
 *
 * Dropping it also fixes a real staleness bug the cache created: while paused,
 * a commit that replaces `state` without moving `playbackIndex` — the
 * `setSatelliteState` → `overrideState` replay escape hatch — left the replay
 * signature unchanged, so the hook served the frozen frame indefinitely.
 */
function useTwinLiveState(): SatelliteState {
  const getSnapshot = useCallback(
    (): SatelliteState => twinStore.getSnapshot().state,
    [],
  );
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      twinStore.subscribeThrottled(onStoreChange, LIVE_RENDER_MIN_INTERVAL_MS),
    [],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export default useSatelliteState;
