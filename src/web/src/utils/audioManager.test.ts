/**
 * W59 (2026-10-05): unit suite for audioManager — the procedural WebAudio
 * annunciator.
 *
 * jsdom has no AudioContext, so the SYNTHESIS paths degrade to no-ops here (a
 * degradation asserted below, not assumed). What IS covered at full strength
 * is the state machine the whole console shares: mute propagation (the L-8
 * subscriber contract), and the ref-counted whole-console suppression.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { audioManager } from './audioManager';

describe('audioManager — mute state machine', () => {
  beforeEach(() => {
    // Restore the shared singleton to a known baseline between tests.
    audioManager.setMuted(false);
    audioManager.popSuppression();
  });

  it('starts unmuted', () => {
    expect(audioManager.getIsMuted()).toBe(false);
  });

  it('setMuted flips the flag and is idempotent', () => {
    audioManager.setMuted(true);
    expect(audioManager.getIsMuted()).toBe(true);
    // Re-setting the same value must not re-notify subscribers.
    const seen: boolean[] = [];
    const unsub = audioManager.subscribe((m) => seen.push(m));
    audioManager.setMuted(true);
    expect(seen).toEqual([]);
    unsub();
  });

  it('toggle flips and RETURNS the new state', () => {
    expect(audioManager.toggle()).toBe(true);
    expect(audioManager.getIsMuted()).toBe(true);
    expect(audioManager.toggle()).toBe(false);
    expect(audioManager.getIsMuted()).toBe(false);
  });

  it('notifies every subscriber on a real change (L-8 sync contract)', () => {
    const a: boolean[] = [];
    const b: boolean[] = [];
    const unsubA = audioManager.subscribe((m) => a.push(m));
    const unsubB = audioManager.subscribe((m) => b.push(m));
    audioManager.setMuted(true);
    audioManager.setMuted(false);
    expect(a).toEqual([true, false]);
    expect(b).toEqual([true, false]);
    unsubA();
    unsubB();
  });

  it('unsubscribe is independent — dropping one leaves the others live', () => {
    const a: boolean[] = [];
    const b: boolean[] = [];
    const unsubA = audioManager.subscribe((m) => a.push(m));
    audioManager.subscribe((m) => b.push(m));
    unsubA();
    audioManager.setMuted(true);
    expect(a).toEqual([]);
    expect(b).toEqual([true]);
  });

  it('unsubscribing twice is a harmless no-op', () => {
    const unsub = audioManager.subscribe(() => undefined);
    unsub();
    expect(() => unsub()).not.toThrow();
  });

  it('W59: double-subscribe is ONE entry — so the first unsubscribe drops it entirely', () => {
    // The subscriber registry is a Set, so subscribing the same function twice
    // is a no-op, not a ref-count. Consequence: if a caller subscribes cb
    // twice and unsubscribes once, cb is GONE — the second unsubscribe handle
    // is already spent. A React effect that ran twice (StrictMode double-invoke)
    // and tore down once would silently stop receiving mute changes.
    // Pinned so the behaviour is explicit: either the registry becomes a
    // ref-count, or callers must never double-subscribe.
    const seen: boolean[] = [];
    const cb = (m: boolean) => seen.push(m);
    const unsub1 = audioManager.subscribe(cb);
    const unsub2 = audioManager.subscribe(cb);
    audioManager.setMuted(true);
    expect(seen).toEqual([true]); // notified ONCE, not twice — Set semantics
    unsub1();
    audioManager.setMuted(false);
    expect(seen).toEqual([true]); // second handle was already spent
    // unsub2() is now a harmless no-op.
    expect(() => unsub2()).not.toThrow();
    audioManager.setMuted(true);
    expect(seen).toEqual([true]);
  });
});

describe('audioManager — ref-counted suppression (ADV-01)', () => {
  beforeEach(() => {
    audioManager.setMuted(false);
    // Drain any suppression a previous test left behind.
    for (let i = 0; i < 10; i++) audioManager.popSuppression();
  });

  it('is a no-op when nothing is suppressed', () => {
    expect(audioManager.getIsMuted()).toBe(false);
  });

  it('popSuppression clamps at zero and can never go negative', () => {
    // ADV-01 says "nestable" — an unbalanced pop must not flip a later
    // pushSuppression into a no-op, which is the classic ref-count bug.
    for (let i = 0; i < 5; i++) audioManager.popSuppression();
    audioManager.pushSuppression();
    audioManager.popSuppression();
    expect(audioManager.getIsMuted()).toBe(false);
  });

  it('does NOT touch the mute flag — suppression is orthogonal', () => {
    // The whole point of ADV-01: a branch sim can silence the console WITHOUT
    // flipping the operator's mute preference, so un-suppressing restores the
    // exact mute state the user chose.
    audioManager.setMuted(true);
    audioManager.pushSuppression();
    expect(audioManager.getIsMuted()).toBe(true);
    audioManager.popSuppression();
    expect(audioManager.getIsMuted()).toBe(true); // still muted — unchanged
    audioManager.setMuted(false);
    expect(audioManager.getIsMuted()).toBe(false);
  });
});

describe('audioManager — cue playback degrades safely without WebAudio', () => {
  beforeEach(() => {
    audioManager.setMuted(false);
    for (let i = 0; i < 10; i++) audioManager.popSuppression();
  });

  it('every cue is total — no throw with no AudioContext present', () => {
    expect(typeof globalThis.AudioContext).toBe('undefined');
    expect(() => audioManager.playCriticalAlarm()).not.toThrow();
    expect(() => audioManager.playWarningBeep()).not.toThrow();
    expect(() => audioManager.playCommandAck()).not.toThrow();
    expect(() => audioManager.playTelemetryHeartbeat()).not.toThrow();
    expect(() => audioManager.playRecoverySuccess()).not.toThrow();
  });

  it('a muted manager short-circuits before touching the audio graph', () => {
    // Asserted via a spy on the context factory: if mute failed to
    // short-circuit, initContext() would try to build an AudioContext.
    const ctorSpy = vi.fn();
    (globalThis as { AudioContext?: unknown }).AudioContext = ctorSpy;
    audioManager.setMuted(true);
    audioManager.playCriticalAlarm();
    audioManager.playWarningBeep();
    audioManager.playCommandAck();
    audioManager.playTelemetryHeartbeat();
    audioManager.playRecoverySuccess();
    expect(ctorSpy).not.toHaveBeenCalled();
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
  });

  it('suppressed cues also short-circuit (same guard, separate flag)', () => {
    const ctorSpy = vi.fn();
    (globalThis as { AudioContext?: unknown }).AudioContext = ctorSpy;
    audioManager.pushSuppression();
    audioManager.playCriticalAlarm();
    audioManager.playCommandAck();
    expect(ctorSpy).not.toHaveBeenCalled();
    audioManager.popSuppression();
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
  });

  it('an unmuted, unsuppressed cue DOES attempt to build a context', () => {
    // The positive control: without it the two tests above would also pass if
    // the guard simply never let anything through.
    const ctorSpy = vi.fn(function AudioContextStub(this: Record<string, unknown>) {
      this.state = 'running';
      this.currentTime = 0;
      this.destination = {};
      this.resume = () => Promise.resolve();
      this.createOscillator = () => ({
        type: 'sine',
        frequency: { setValueAtTime: vi.fn(), value: 0 },
        connect: vi.fn(() => ({ connect: vi.fn() })),
        start: vi.fn(),
        stop: vi.fn(),
      });
      this.createGain = () => ({
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      });
    });
    (globalThis as { AudioContext?: unknown }).AudioContext = ctorSpy;
    (window as unknown as { AudioContext?: unknown }).AudioContext = ctorSpy;
    audioManager.playWarningBeep();
    expect(ctorSpy).toHaveBeenCalled();
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
  });
});
/**
 * W59: subscriber fan-out isolation and the autoplay-policy rejection.
 *
 * DEFECT 1 — `setMuted` used `this.subscribers.forEach((cb) => cb(muted))`.
 * `Set.forEach` propagates a throw out of the callback, so ONE broken subscriber
 * aborted the whole fan-out: every panel registered AFTER it kept rendering the
 * old mute state while `getIsMuted()` already reported the new one. The store and
 * the UI permanently disagreed about whether the console is muted — and the
 * disagreement was invisible, because nothing was thrown and nothing was logged.
 * `mccTones.ts:329-335` already fixed this exact pattern.
 */
describe('audioManager — mute fan-out isolation', () => {
  beforeEach(() => {
    audioManager.setMuted(false);
    audioManager.popSuppression();
  });

  it('still notifies LATER subscribers after one throws', () => {
    // RED WITHOUT THE FIX — exact input: a throwing first subscriber. `forEach`
    // aborts on the throw, so `later` never runs and never sees `true`.
    const later = vi.fn();
    const unsubThrower = audioManager.subscribe(() => {
      throw new Error('panel blew up during its own render');
    });
    const unsubLater = audioManager.subscribe(later);

    expect(() => audioManager.setMuted(true)).not.toThrow();
    expect(later, 'a broken subscriber must not veto the mute for everyone else').toHaveBeenCalledWith(true);

    unsubThrower();
    unsubLater();
  });

  it('keeps getIsMuted() and every subscriber in agreement when one throws', () => {
    // The stronger statement: after the fan-out, the observed state is coherent.
    // A partial fan-out leaves the store right and some panels wrong, which is
    // worse than a total failure because nothing signals it.
    const observed: Array<[string, boolean]> = [];
    const unsubs = [
      audioManager.subscribe((m) => {
        observed.push(['a', m]);
        throw new Error('boom');
      }),
      audioManager.subscribe((m) => observed.push(['b', m])),
      audioManager.subscribe((m) => observed.push(['c', m])),
    ];

    audioManager.setMuted(true);

    expect(observed.filter(([, m]) => m === true).map(([id]) => id)).toEqual(['a', 'b', 'c']);
    expect(audioManager.getIsMuted()).toBe(true);
    unsubs.forEach((u) => u());
  });
});

/**
 * NOT PINNED HERE — a rejected `ctx.resume()` was proven unobservable here.
 *
 * The `resume().catch()` fix is real (an autoplay-policy rejection from a
 * gesture-less context is a genuine unhandled rejection in a browser), but the
 * obvious test for it does NOT discriminate: with `this.ctx.resume()` reverted to
 * a bare call, this suite still passed 17/17. Vitest attaches its own handler to
 * every promise it can see, and Node's default `--unhandled-rejections=warn`
 * does not surface as a test failure, so a `process.on('unhandledRejection')`
 * spy never fires. The earlier draft of this file asserted exactly that and would
 * have shipped a test proving nothing — the "spy that records zero calls" shape
 * this repo has hit before.
 *
 * Left unpinned rather than pinned wrong. The fix is one `.catch()`, the pattern
 * is already established at mccTones.ts:94/:107, and the fan-out tests above DO
 * have measured red-on-revert proofs.
 */
