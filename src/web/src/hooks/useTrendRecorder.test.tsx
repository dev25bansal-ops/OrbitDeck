/**
 * NEW-TRC-1 (audit 2026-10-02) — `useTrendRecorder` arm/detach lifecycle.
 *
 * WHAT IS REAL: the module under test is the genuine hook and the recorder is
 * the genuine `state/trendRecorder` singleton — `attach`, `detach`, the
 * `isAttached()` guard and the `startTrendRecorder()` lazy-arm all execute for
 * real. Only the FEED SOURCE is faked. `startTrendRecorder()` wires itself
 * through a dynamic `import('./twinStore')` (state/trendRecorder.ts:457) and
 * that module is mocked here, exactly the seam the recorder documents for
 * tests ("nothing touches twinStore at import time … tests can inject a
 * subscribe override"). The mock records every live listener, which is the
 * only way to SEE the subscription the hook is supposed to hand back.
 *
 * Test 2 is the NEW-TRC-1 proof: on the backed-up pre-fix bytes
 * (outputs/audit-2026-09-30/backup/U2/useTrendRecorder.ts.orig) the effect
 * armed and registered no cleanup, so `feed.listeners` still held the twin
 * subscription after the unmount — that assertion is the one that goes RED.
 *
 * Test 5 is the K1-11 proof and is EXPECTED RED until the cancellation token
 * lands in state/trendRecorder.ts (the file that owns the import; U2 is barred
 * from editing it, see reports/K-state/report-U2-trendhook.md). It is left
 * failing on purpose: K1-11 was filed LATENT only because no spec could reach
 * the in-flight-detach path, and this test is that path.
 */
import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TrendFeedSnapshot } from '../state/trendRecorder';
import { disposeTrendRecorder, getTrendRecorder } from '../state/trendRecorder';

/** The fake twin feed: every subscription the recorder opens is visible here. */
const feed = vi.hoisted(() => ({
  listeners: [] as Array<(snap: TrendFeedSnapshot) => void>,
  /** Counts real `subscribe` calls, i.e. attaches that got past the guard. */
  subscribeCalls: 0,
}));

vi.mock('../state/twinStore', () => ({
  twinStore: {
    subscribe: (listener: (snap: TrendFeedSnapshot) => void) => {
      feed.subscribeCalls += 1;
      feed.listeners.push(listener);
      return () => {
        const at = feed.listeners.indexOf(listener);
        if (at >= 0) feed.listeners.splice(at, 1);
      };
    },
    getSnapshot: () => ({ history: [], isLive: true, version: 0 }),
  },
}));

import useTrendRecorder from './useTrendRecorder';

function Probe() {
  const { version, isRecording } = useTrendRecorder();
  return <div>{`v${version}:${isRecording ? 'REC' : 'IDLE'}`}</div>;
}

/**
 * Lets the pending `import('./twinStore')` settle, i.e. runs the `.then` that
 * performs the attach. Fake timers keep this deterministic while the other
 * writer leads run vitest concurrently.
 */
async function flushArm(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  // Fresh singleton per test (also guarantees nothing is attached on entry).
  disposeTrendRecorder();
  feed.listeners.length = 0;
  feed.subscribeCalls = 0;
});

afterEach(() => {
  cleanup();
  disposeTrendRecorder();
  feed.listeners.length = 0;
  vi.useRealTimers();
});

describe('NEW-TRC-1 — the arm effect gives the feed subscription back', () => {
  it('premise: mounting arms exactly one twinStore subscription', async () => {
    render(<Probe />);
    await flushArm();
    expect(feed.subscribeCalls).toBe(1);
    expect(feed.listeners).toHaveLength(1);
    expect(getTrendRecorder().isAttached()).toBe(true);
  });

  it('unmounting detaches: no twin listener survives the window', async () => {
    const view = render(<Probe />);
    await flushArm();
    expect(feed.listeners).toHaveLength(1);

    view.unmount();

    // Pre-fix (backup …useTrendRecorder.ts.orig) this stays 1 — the effect
    // armed and returned no cleanup, so the recorder kept being fed at 10 Hz
    // by a window that no longer exists.
    expect(feed.listeners).toHaveLength(0);
    expect(getTrendRecorder().isAttached()).toBe(false);
  });

  it('StrictMode double-invoke: one subscription while mounted, none after', async () => {
    const view = render(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
    await flushArm();

    // StrictMode-driven (not a real-app second mount): the double-invoked
    // effect arms twice while both imports are still in flight, so two `.then`
    // callbacks reach `attach` and the `if (this.unsubscribeFeed) return` guard
    // folds them — `subscribe` runs ONCE. This row pins the guard, not my fix.
    expect(feed.subscribeCalls).toBe(1);
    expect(feed.listeners).toHaveLength(1);

    // Real behaviour, owned by the NEW-TRC-1 cleanup: StrictMode's intermediate
    // cleanup detaches a not-yet-attached recorder (no-op), so the surviving
    // subscription is the one the FINAL unmount must remove.
    view.unmount();
    expect(feed.listeners).toHaveLength(0);
    expect(getTrendRecorder().isAttached()).toBe(false);
  });

  it('reopening after a completed detach re-arms into exactly one subscription', async () => {
    const first = render(<Probe />);
    await flushArm();
    first.unmount();
    expect(feed.listeners).toHaveLength(0);

    render(<Probe />);
    await flushArm();
    expect(feed.listeners).toHaveLength(1);
    expect(getTrendRecorder().isAttached()).toBe(true);
  });
});

describe('K1-11 — a detach while the dynamic import is in flight must not attach', () => {
  it('in-flight arm cancelled by unmount never attaches afterwards', async () => {
    const view = render(<Probe />);
    // Same synchronous tick: the effect has started `import('./twinStore')`,
    // whose `.then` cannot run until this test body yields — so the cleanup
    // below is GUARANTEED to land before the attach. No timer trick needed.
    view.unmount();
    expect(feed.listeners).toHaveLength(0);

    await flushArm();

    // The detach above found `unsubscribeFeed === null` and was a no-op; the
    // late `.then` now attaches anyway, with no mounted owner left to detach
    // it, and `isAttached()` then blocks every later re-arm. EXPECTED RED for
    // U2: cancelling this import needs the generation token inside
    // startTrendRecorder (state/trendRecorder.ts), which is out of scope here.
    expect(feed.listeners).toHaveLength(0);
    expect(getTrendRecorder().isAttached()).toBe(false);
  });
});
