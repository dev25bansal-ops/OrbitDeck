/**
 * W59: the speech-ownership counter must survive a THROWN `synth.speak`.
 *
 * THE DEFECT
 * ──────────
 * `ownedUtterances` exists for one reason (ADV-03): `window.speechSynthesis.cancel()`
 * is GLOBAL, so it flushes every window's queue, and muting the header used to
 * truncate the MCC VoiceLoop's launch countdown mid-word. The service added the
 * counter and `cancelQueuedSpeech()` returns early only when it is 0.
 *
 * The count was raised BEFORE `synth.speak(utter)` and lowered only by the
 * utterance's own `end`/`error` events. But an utterance that was never ACCEPTED
 * emits neither — so any throw between the increment and the enqueue leaked the
 * count permanently. Chromium raises `InvalidStateError` from `speak()` when the
 * synth engine is not started, which is exactly the state a tab is in after
 * regaining focus mid-mission.
 *
 * OPERATOR IMPACT — silent, one-way, and it breaks the very thing the counter
 * was added to protect. Once leaked, the service believes it owns an utterance
 * that does not exist, so the *first* mute anywhere in the console calls the
 * GLOBAL `cancel()` and truncates the VoiceLoop's countdown. The gate that was
 * supposed to prevent exactly that becomes permanently open, with nothing logged
 * and no way for the operator to tell a dead synth from a normal session.
 *
 * RED WITHOUT THE FIX — exact input: one `speak()` where `synth.speak` throws.
 * The probe below printed `before=0 after=1`, which is the leak in one line.
 *
 * This suite reads a PRIVATE field on purpose. The count has no public accessor
 * and needs none: it is not part of the service's contract, it is the invariant
 * under test. Reachable-by-accident rather than reachable-by-design is exactly
 * how this class of leak stays invisible — the tests that do exist all use a
 * synth stub that ACCEPTS utterances, so they never fire the throwing path.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { voiceIO } from './voiceIOService';

/**
 * A syntactically FAITHFUL utterance stub.
 *
 * The first version of this suite stubbed the utterance as a bare
 * `{rate, volume, lang}` literal. That was wrong in a way worth recording: the
 * real `SpeechSynthesisUtterance` implements `EventTarget`, so `speak()` calls
 * `utter.addEventListener(...)` and a stub without it throws BEFORE the
 * enqueue. The suite then "proved" the leak against a throw site that does not
 * exist in production. The stub now carries `addEventListener`, so each test
 * targets exactly the failure it names.
 */
const installUtterance = (): void => {
  (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = function () {
    return {
      rate: 1,
      volume: 1,
      lang: 'en-US',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
  };
};

/**
 * A synth stand-in whose `speak()` throws — Chromium's engine-not-started case.
 * `cancel` is a spy so the ADV-03 contract can be observed from the outside.
 */
const installThrowingSynth = (): { cancel: ReturnType<typeof vi.fn> } => {
  installUtterance();
  const cancel = vi.fn();
  (window as unknown as Record<string, unknown>).speechSynthesis = {
    speak: () => {
      throw new Error('InvalidStateError: synthesis engine not started');
    },
    cancel,
    speaking: false,
    paused: false,
    pending: false,
  };
  return { cancel };
};

/** The private counter under test. Absent means the field was renamed — fail loudly. */
function ownedCount(): number {
  const rec = voiceIO as unknown as { ownedUtterances?: number };
  if (typeof rec.ownedUtterances !== 'number') {
    throw new Error(
      `scan broken: voiceIOService no longer exposes an \`ownedUtterances\` counter. ` +
        `Field present: ${JSON.stringify(Object.keys(voiceIO))}`,
    );
  }
  return rec.ownedUtterances;
}

describe('W59: a speak() that throws must not leak the utterance-ownership count', () => {
  afterEach(() => {
    voiceIO.dispose();
    delete (window as unknown as Record<string, unknown>).speechSynthesis;
    delete (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance;
  });

  it('leaves the counter at zero after a throwing speak()', () => {
    installThrowingSynth();
    expect(ownedCount()).toBe(0);
    // Speech must never break the console — that behaviour is unchanged.
    expect(() => voiceIO.speak('RW-2 CURRENT HIGH')).not.toThrow();
    // RED WITHOUT THE FIX: observed 1 — the count is raised before the enqueue and
    // no `end`/`error` ever fires for an utterance that was never accepted.
    expect(ownedCount()).toBe(0);
  });

  it('does not accumulate across repeated failures', () => {
    installThrowingSynth();
    for (let i = 0; i < 5; i++) voiceIO.speak(`ALARM ${i}`);
    expect(ownedCount()).toBe(0);
  });

  it('the ADV-03 mute guard stays closed: no GLOBAL cancel() after a failed speak', () => {
    // The operator-visible consequence, asserted through the public surface rather
    // than the counter. Without the fix the count is stuck above 0, so the next
    // mute flushes the MCC VoiceLoop's queue — the exact hazard ADV-03 introduced
    // the counter to prevent.
    const { cancel } = installThrowingSynth();
    voiceIO.speak('RW-2 CURRENT HIGH');
    voiceIO.dispose(); // dispose() calls cancelQueuedSpeech()
    expect(cancel).not.toHaveBeenCalled();
  });

  it('warns with context — the failure is visible, not swallowed', () => {
    installThrowingSynth();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    voiceIO.speak('RW-2 CURRENT HIGH');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[voiceIO]'),
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it('an utterance stub without addEventListener leaks nothing either', () => {
    // The second real throw site, and the one my first attempt proved against by
    // accident. `ownedUtterances` is raised before `utter.addEventListener`, so a
    // partial utterance threw with the count already up and no event ever came
    // back to undo it.
    (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = function () {
      return { rate: 1, volume: 1, lang: 'en-US' };
    };
    (window as unknown as Record<string, unknown>).speechSynthesis = {
      speak: vi.fn(),
      cancel: vi.fn(),
    };
    expect(() => voiceIO.speak('RW-2 CURRENT HIGH')).not.toThrow();
    expect(ownedCount()).toBe(0);
  });

  it('a HEALTHY speak still counts as owned until its end event fires', () => {
    // The no-over-correction check: the rollback must only fire on the failure
    // path. If it fired unconditionally, cancelQueuedSpeech() would return early
    // at 0 during a live countdown and the ADV-03 guard would be useless.
    const listeners: Record<string, Array<() => void>> = {};
    (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = function () {
      return {
        rate: 1,
        volume: 1,
        lang: 'en-US',
        addEventListener: (type: string, fn: () => void) => {
          (listeners[type] ??= []).push(fn);
        },
        removeEventListener: vi.fn(),
      };
    };
    const cancel = vi.fn();
    (window as unknown as Record<string, unknown>).speechSynthesis = {
      speak: vi.fn(),
      cancel,
    };
    voiceIO.speak('LAUNCH IN TEN');
    expect(ownedCount()).toBe(1);
    voiceIO.dispose(); // dispose() -> cancelQueuedSpeech(), which must still flush OUR queue
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(ownedCount()).toBe(1);

    // Now the engine finishes the utterance: `end` releases the count.
    for (const fn of listeners['end'] ?? []) fn();
    expect(ownedCount()).toBe(0);
  });
});