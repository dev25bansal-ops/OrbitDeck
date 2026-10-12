/**
 * W59: `httpDeadline` — the shared deadline helper every service fetch depends on.
 *
 * NO SUITE COVERED THIS MODULE, which makes it the load-bearing gap: five call
 * sites lean on it (`apiAuth.mintToken`, `scenarioPackService.authedFetch` and
 * its one `withDeadline`, `socketService`'s token/room/checkpoint fetches, and
 * `federatedLearningService`'s four calls). Each of those suites asserts the
 * BEHAVIOUR observed AT ITS OWN call site — `apiAuth.deadline.test.ts` proves
 * the signal is attached, `scenarioPackService`'s proves the boot cannot hang —
 * so a regression in the helper itself would surface only as a confusing
 * failure in five unrelated files, or worse, as nothing at all.
 *
 * Three properties are pinned here that no call-site test can see:
 *
 *  1. FRESHNESS. `AbortSignal.timeout` is one-shot. `federatedLearningService`
 *     re-POSTs the identical body after a 401/403, so a helper that hoisted or
 *     cached its signal would hand the retry a spent signal and the retry would
 *     fail for a reason unrelated to auth.
 *  2. THE OLD-BROWSER DEGRADE. `AbortSignal.timeout` is Chrome 103+ /
 *     Firefox 100+ / Safari 16+. The fallback must return a REAL, NEVER-FIRING
 *     signal rather than throwing — a service that degrades to the pre-D-51
 *     hang is strictly better than one that throws on every call.
 *  3. FIRST-SETTLEMENT WINS. `withDeadline` must settle on whichever came first
 *     — the work or the timeout — and never re-settle when the abandoned side
 *     later rejects. A naive `Promise.race` settles on whichever promise settles
 *     LAST for the caller-visible `.then`, so a request that fails late (socket
 *     teardown) overwrites the timeout and reports a hang as a transport fault.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { deadlineSignal, withDeadline, SERVICE_FETCH_TIMEOUT_MS } from './httpDeadline';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('deadlineSignal — a fresh, un-fired, real signal every call', () => {
  it('attaches a genuine AbortSignal that has NOT already fired', () => {
    // RED WITHOUT THE FIX — a helper returning a shared/module-level signal, or
    // one built at import time, arrives already spent or already aborted and the
    // request dies on its first use rather than after its deadline.
    const signal = deadlineSignal(10_000);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  it('returns a DIFFERENT signal per call, so a retry is never handed a spent one', () => {
    // RED WITHOUT THE FIX — the property `federatedLearningService`'s post-401
    // retry depends on. Caching one signal module-wide and handing the same
    // object to every caller means the second attempt inherits whatever state
    // the first left behind: if the first call's deadline has fired, the retry
    // fails instantly and the caller reports "network error" for what is really
    // an auth problem. Two calls, two identities.
    const first = deadlineSignal(10_000);
    const second = deadlineSignal(10_000);
    expect(first).not.toBe(second);
  });

  it('actually fires after its timeout — a signal that never aborts proves nothing', async () => {
    // The load-bearing half of "is a deadline". Asserting only `!aborted` at
    // t=0 would pass for a plain `new AbortController().signal`, which is the
    // no-op fallback branch — a helper that always took the degrade path would
    // satisfy every other test in this file while bounding nothing.
    //
    // REAL timers, not fake ones: `AbortSignal.timeout` is backed by a native
    // timer the runtime owns, not by a `setTimeout` call, so `vi.advanceTimersByTime`
    // does not fire it and a fake-timer version of this test can never go green.
    // A 15 ms deadline keeps the assertion honest at a cost of ~15 ms.
    const signal = deadlineSignal(15);
    expect(signal.aborted).toBe(false);
    await new Promise((r) => setTimeout(r, 60));
    expect(signal.aborted, 'the deadline must actually abort').toBe(true);
  });
});

describe('deadlineSignal — the old-browser degrade is a hang, not a crash', () => {
  it('returns a usable never-firing signal when AbortSignal.timeout is missing', () => {
    // `AbortSignal.timeout` needs Chrome 103+ / Firefox 100+ / Safari 16+. On an
    // older embedded WebView the static is absent, and the module's stated
    // contract is to DEGRADE to the pre-D-51 behaviour rather than throw — a
    // service that still works without the deadline beats one that throws on
    // every call because one static method is missing.
    const real = AbortSignal.timeout;
    // @ts-expect-error — deliberately removing the primitive to exercise the branch
    AbortSignal.timeout = undefined;
    try {
      const signal = deadlineSignal(1_000);
      expect(signal, 'a missing primitive must degrade, not throw').toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
      // Never firing is the documented trade: the socket outlives the deadline
      // rather than being released. Asserted so a future "always fire" tweak
      // cannot quietly reintroduce the crash path.
      vi.useFakeTimers();
      vi.advanceTimersByTime(600_000);
      expect(signal.aborted).toBe(false);
    } finally {
      AbortSignal.timeout = real;
    }
  });
});

describe('withDeadline — bounds the CALLER without aborting the request', () => {
  it('resolves with the value when the work finishes first', async () => {
    const result = await withDeadline(Promise.resolve('ok'), 1_000);
    expect(result).toBe('ok');
  });

  it('rejects with a timeout error when the work never settles', async () => {
    // RED WITHOUT THE FIX — a hung `fetch` is the exact bug this helper exists
    // to contain (`scenarioPackService.fetchScenarioPacks` wraps its one-argument
    // fetch here). Without it the boot await is pending forever and the scenario
    // library never finishes loading, with no error anywhere.
    vi.useFakeTimers();
    const never = new Promise<Response>(() => undefined);
    const pending = withDeadline(never, 10_000);
    const assertion = expect(pending).rejects.toThrow(/timed out after 10000ms/);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });

  it('propagates the work’s OWN rejection rather than masking it as a timeout', async () => {
    // The distinction that decides whether an operator sees the truth. A gateway
    // that refuses a pack publish and a gateway that hangs are different events
    // and the module's contract is that only the LATTER becomes a timeout. If
    // this surfaced as "timed out", every genuine failure would be reported to
    // the operator as an outage.
    await expect(withDeadline(Promise.reject(new Error('HTTP 500')), 10_000)).rejects.toThrow('HTTP 500');
  });

  it('clears the deadline timer once the work settles — no dangling timer per request', async () => {
    // RED WITHOUT THE FIX — the resource property a naive `Promise.race` gives up:
    // it leaves the 10 s deadline timer pending after the work has already
    // resolved. Every scenario-pack fetch would strand a live timer for the
    // full deadline, so a console that exports packs in a loop accumulates a
    // queue of dead timers — and in Node (the test runner) a pending timer keeps
    // the event loop alive.
    vi.useFakeTimers();
    await withDeadline(Promise.resolve('ok'), 10_000);
    expect(vi.getTimerCount(), 'the deadline timer must be cleared on settle').toBe(0);
  });

  it('rejects with a timeout error even when the abandoned work rejects LATER', async () => {
    // The state that distinguishes this helper from a naive `Promise.race`: the
    // timeout has ALREADY won, and the request then fails late (socket teardown
    // rejects the real `fetch` with an AbortError). The caller must still receive
    // the timeout — a race that re-settled on whichever promise settled last
    // would hand the operator "AbortError: socket torn down" and report a hang
    // as a transport fault.
    let rejectWork: (e: Error) => void = () => undefined;
    const work = new Promise<string>((_res, rej) => {
      rejectWork = rej;
    });
    const pending = withDeadline(work, 20);
    const settled = pending.then(
      () => 'resolved',
      (e: Error) => `rejected:${e.message}`,
    );
    // The timeout wins first.
    await expect(settled).resolves.toBe('rejected:request timed out after 20ms');
    // Only now does the abandoned request fail.
    rejectWork(new Error('AbortError: socket torn down'));
    await new Promise((r) => setTimeout(r, 30));
    // A race re-settled on the last settler would have overwritten this.
    await expect(settled).resolves.toBe('rejected:request timed out after 20ms');
  });

  it('applies the documented default deadline when no timeout is passed', () => {
    // Every call site that omits the argument is relying on this constant; a
    // changed default would silently move every one of them.
    expect(SERVICE_FETCH_TIMEOUT_MS).toBe(10_000);
  });
});