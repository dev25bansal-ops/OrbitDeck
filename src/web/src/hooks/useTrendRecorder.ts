/**
 * W5D (2026-09-19): useTrendRecorder — React access to the trend recorder.
 *
 * MINOR-8 (A03 audit): arming no longer happens during render. Render only
 * touches `getTrendRecorder()` — a pure, idempotent, side-effect-free
 * singleton getter (it never imports twinStore) — while `startTrendRecorder()`
 * (dynamic store import + feed subscribe) runs inside an EFFECT. This keeps
 * the hook concurrent-render-safe and StrictMode-clean (the recorder's
 * attach guard keeps exactly one feed subscription across double-invocation).
 *
 * The recorder only notifies when a NEW 1 Hz history frame lands (or
 * live/paused flips), so `version` — and therefore this hook's consumers —
 * re-render at exactly 1 Hz, never at the store's 10 Hz tick rate.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { getTrendRecorder, startTrendRecorder } from '../state/trendRecorder';
import type { StripSample } from '../components/mcc/stripMath';
import type { TrendStats } from '../state/trendRecorder';

export interface UseTrendRecorderResult {
  /** Materialized ring copy (chronological) for one recorded channel id. */
  getSeries: (channelId: string) => StripSample[];
  /** Trailing-window min/max/avg/n for one channel. */
  stats: (channelId: string, windowS: number) => TrendStats;
  /** Recorder change counter (bumps at 1 Hz) — include in render deps. */
  version: number;
  /** True while the twin is live (drives the REC dot). */
  isRecording: boolean;
}

export function useTrendRecorder(): UseTrendRecorderResult {
  // Pure getter in render: safe to call at any time, arms nothing.
  const recorder = getTrendRecorder();
  // Arm the feed AFTER mount (MINOR-8). Idempotent + StrictMode-safe.
  useEffect(() => {
    startTrendRecorder();
  }, []);
  const subscribe = useCallback(
    (onStoreChange: () => void) => recorder.subscribe(onStoreChange),
    [recorder],
  );
  const version = useSyncExternalStore(
    subscribe,
    recorder.getVersion,
    recorder.getVersion,
  );
  // Re-derived per (1 Hz) render: fresh copies + current live flag.
  return useMemo(
    () => ({
      getSeries: recorder.getSeries,
      stats: recorder.stats,
      version,
      isRecording: recorder.isRecording(),
    }),
    [recorder, version],
  );
}

export default useTrendRecorder;
