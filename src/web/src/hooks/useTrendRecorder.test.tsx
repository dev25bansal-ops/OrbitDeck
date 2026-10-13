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
 * Test 5 is the K1-11 proof. It was filed EXPECTED RED (U2 was barred from
 * editing state/trendRecorder.ts) until the cancellation token landed in
 * `startTrendRecorder` — it is now GREEN: an unmount that lands while the
 * dynamic import is in flight invalidates the arm token, so the late `.then`
 * neither attaches nor seeds. This suite now pins that cancellation; it goes
 * red again the day the token stops being checked.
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

/** Identity probe: one entry per committed render — the hook's whole result. */
const identityProbe = vi.hoisted(() => ({
  results: [] as unknown[],
}));

function IdentityProbe(_props: { tick: number }) {
  const res = useTrendRecorder();
  // Render-phase capture: the subject is "what identity did React hand out on
  // render N". Nothing renders from identityProbe.
  // oxlint-disable-next-line react/immutability
  identityProbe.results.push(res);
  return null;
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
  identityProbe.results = [];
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

    // The unmount above claimed no detach target (`unsubscribeFeed === null`),
    // but it DID invalidate the async-arm token; the late `.then` checks it via
    // `isAsyncArmCurrent(armToken)` in startTrendRecorder (state/trendRecorder.ts)
    // and no-ops — neither the attach nor the seed snapshot lands, so no
    // owner-less subscription is left behind.
    expect(feed.listeners).toHaveLength(0);
    expect(getTrendRecorder().isAttached()).toBe(false);
  });
});

describe('W-layhooks — result identity (ITEM 2a: no per-render minting)', () => {
  it('a re-render with an unchanged recorder returns the SAME result object and SAME getSeries/stats', async () => {
    // The hook's result is useMemo([recorder, version]). The churn class the
    // audit flags is a hook that mints a fresh object (or fresh function
    // identities) every render — which defeats every React.memo'd chart
    // consumer of getSeries/stats and can drag a consumer into a re-render
    // loop when the result feeds a dep array. Pin both directions:
    //   1. no version change → same result identity (the memo holds);
    //   2. a real frame bump → new result identity (the memo is not over-frozen).
    //
    // The arm seed (startTrendRecorder's post-attach snapshot) may already have
    // bumped the version once by the time flushArm() settles, so every
    // assertion below is RELATIVE to the version the probe first saw — the test
    // does not depend on whether the seed fired.
    const { rerender } = render(<IdentityProbe tick={0} />);
    await flushArm();
    expect(feed.listeners, 'the recorder is not armed for the test').toHaveLength(1);

    const first = identityProbe.results[identityProbe.results.length - 1]! as {
      getSeries: (id: string) => unknown[];
      stats: (id: string, w: number) => unknown;
      version: number;
      isRecording: boolean;
    };
    const firstVersion = first.version;

    // Direction 1: a committed re-render with NO new frame keeps the same
    // result object AND the same bound-method identities.
    const rendersAfterMount = identityProbe.results.length;
    rerender(<IdentityProbe tick={1} />);
    expect(
      identityProbe.results.length,
      'the probe did not commit a second render',
    ).toBe(rendersAfterMount + 1);
    const second = identityProbe.results[identityProbe.results.length - 1]! as typeof first;
    expect(second.version, 'an unchanged recorder bumped the version').toBe(firstVersion);
    expect(second, 'a no-frame re-render minted a fresh result object').toBe(first);
    expect(second.getSeries, 'getSeries identity moved across renders').toBe(first.getSeries);
    expect(second.stats, 'stats identity moved across renders').toBe(first.stats);

    // Direction 2: push a frame that GUARANTEEDLY bumps the version. The seed
    // left the recorder live (isLive: true), so an isLive: false frame flips
    // the live flag — the one bump independent of channel data. The result
    // object must be REPLACED, or a 1 Hz frame would never reach a memoised
    // consumer.
    const rendersBeforeFrame = identityProbe.results.length;
    await act(async () => {
      for (const l of feed.listeners) {
        l({ history: [], isLive: false });
      }
    });
    expect(
      identityProbe.results.length,
      'a version bump did not re-render the consumer',
    ).toBeGreaterThan(rendersBeforeFrame);
    const third = identityProbe.results[identityProbe.results.length - 1]! as typeof first;
    expect(third.version, 'the pushed frame did not bump the recorder version').toBe(firstVersion + 1);
    expect(third, 'a real frame did not replace the result object').not.toBe(first);
    // The bound methods still come from the SAME singleton — only the memoised
    // object wrapper is new.
    expect(third.getSeries, 'getSeries stopped coming from the singleton').toBe(first.getSeries);
    expect(third.stats).toBe(first.stats);
    expect(third.isRecording, 'the isLive flip did not reach the live flag').toBe(false);
  });
});
