/**
 * M06 (2026-09-18): usePollSequencer — React slice over the pollSequencer
 * module singleton (same useSyncExternalStore pattern as useMissionClock).
 *
 * The store replaces its snapshot object ONLY on a real transition (the pure
 * reducers return the same state object for no-ops), so getSnapshot is
 * referentially stable between commits — the contract useSyncExternalStore
 * requires. Components re-render exactly when the poll state changes: never
 * on a timer that produced nothing.
 */
import { useSyncExternalStore } from 'react';
import { pollSequencer, type PollSnapshot } from '../state/pollSequencer';

export function usePollSequencer(): PollSnapshot {
  return useSyncExternalStore(
    pollSequencer.subscribe,
    pollSequencer.getSnapshot,
    pollSequencer.getSnapshot,
  );
}

export default usePollSequencer;
