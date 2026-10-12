/**
 * W59: the confirm-word gate — the sentence-level bypass it used to have.
 *
 * tests/unit/voiceIO.test.ts pins the ADV-03 hardening ("rejects prefix-shaped
 * words", "a DIFFERENT burst cannot resolve a pending confirm", the
 * MIN_TRUSTED_CONFIDENCE alternative-displacement guard). It pins only the REJECT
 * side of ambiguous input; nothing pinned what happens after an affirm token is
 * followed by something else.
 *
 * The defect
 * ──────────
 * `isAffirmation` tested `AFFIRM_TOKENS.has(words[0])` and nothing else, while
 * allowing up to THREE words. The documented rule — "the whole utterance must be
 * the affirm token plus at most two filler words" — was enforced on the HEAD only.
 * So any trailing text confirmed a pending confirm:
 *
 *     "confirm no"      → resolves → the command is EXECUTED
 *     "yes go away"     → resolves → the command is EXECUTED
 *     "affirmative kill"→ resolves → the command is EXECUTED
 *
 * Voice is an untrusted input channel by construction — ambient audio, a second
 * operator, a replayed recording — and this gate is the last thing between a
 * garbled transcript and an uplink. The ceiling made it worse, not better: it
 * bounded the sentence's LENGTH while leaving its TAIL unbounded.
 *
 * RED WITHOUT THE FIX — exact inputs are the three strings above.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { isAffirmation, PushToTalkSession, voiceIO } from './voiceIOService';

const pending = () => ({
  command: 'ADCS_ENTER_SAFE_HOLD' as const,
  transcript: 'safe hold',
  confidence: null as number | null,
  needsConfirm: true,
});

describe('isAffirmation — the tail of the utterance is part of the question', () => {
  it('rejects an affirm token followed by a negation', () => {
    // RED WITHOUT THE FIX: "confirm no" returned true, so tryResolveConfirmWord
    // resolved the pending and the operator's own refusal executed the command.
    expect(isAffirmation('confirm no')).toBe(false);
    expect(isAffirmation('yes no')).toBe(false);
    expect(isAffirmation('ok not really')).toBe(false);
  });

  it('rejects an affirm token followed by unrelated speech', () => {
    // RED WITHOUT THE FIX: all four returned true on words[0] alone.
    for (const bad of ['yes go away', 'affirmative kill', 'confirm abort', 'go to bed']) {
      expect(isAffirmation(bad), bad).toBe(false);
    }
  });

  it('still accepts the plain forms the grammar produces', () => {
    // No regression on the accept side: every documented shape must still work,
    // or the gate is simply broken in the other direction.
    for (const good of ['confirm', 'yes', 'yep', 'ok', 'okay', 'go', 'affirmative', 'proceed', 'execute', 'do it', 'yes do it', 'confirm now']) {
      expect(isAffirmation(good), good).toBe(true);
    }
  });

  it('still rejects the shapes ADV-03 rejected', () => {
    for (const bad of ['', '   ', 'going around the orbit', "yesterday's log", 'goosebumps', 'gopher', 'confirmation', 'yes please go now and stop']) {
      expect(isAffirmation(bad), bad).toBe(false);
    }
  });

  it('the 3-word ceiling is still a hard bound, not a suggestion', () => {
    // Four affirm tokens is one word past the documented ceiling. A looser rule
    // would accept it; this pins the ceiling independently of the tail rule.
    expect(isAffirmation('yes go ok')).toBe(true);
    expect(isAffirmation('yes go ok now')).toBe(false);
  });
});

describe('tryResolveConfirmWord — the end-to-end effect of the tail rule', () => {
  beforeEach(() => {
    voiceIO.setPendingConfirm(null);
    voiceIO.dispose();
  });

  it('"confirm no" cancels instead of executing', () => {
    // RED WITHOUT THE FIX: this resolved to the pending match, and the caller
    // executes `match.command`. Now it takes the documented cancel path.
    voiceIO.setPendingConfirm(pending());
    expect(voiceIO.tryResolveConfirmWord('confirm no')).toBeNull();
    expect(voiceIO.getPendingConfirm()).toBeNull();
  });

  it('"yes go away" cancels instead of executing', () => {
    voiceIO.setPendingConfirm(pending());
    expect(voiceIO.tryResolveConfirmWord('yes go away')).toBeNull();
    expect(voiceIO.getPendingConfirm()).toBeNull();
  });

  it('an explicit confirm still resolves (no over-blocking)', () => {
    voiceIO.setPendingConfirm(pending());
    expect(voiceIO.tryResolveConfirmWord('confirm')?.command).toBe('ADCS_ENTER_SAFE_HOLD');
  });
});

describe('PushToTalkSession.abort — hard recognizer teardown', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  });

  /**
   * W59: the callback slots are declared as MUTABLE (not `null` literals).
   *
   * `{ onend: null }` infers the literal type `null`, so `rec.onend?.()` after
   * the session assigns a handler is TS2349 ("This expression is not callable.
   * Type 'never' has no call signatures") — TS narrows the *declared* type to
   * `null`, `?.` removes the null and leaves `never`. Annotating the slots as
   * their real handler-or-null types keeps the stub honest AND callable, which
   * matters: this stub is what stands in for the browser engine, so it must be
   * able to fire the callback the way a browser does.
   */
  type HandlerSlot = ((ev: never) => void) | null;
  type EndSlot = (() => void) | null;

  /** A recognizer stub that records what was called and never fires `onend`. */
  const installRecognizer = (opts: { stopThrows?: boolean } = {}) => {
    const rec: {
      lang: string;
      continuous: boolean;
      interimResults: boolean;
      maxAlternatives: number;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      abort: ReturnType<typeof vi.fn>;
      onresult: HandlerSlot;
      onerror: HandlerSlot;
      onend: EndSlot;
    } = {
      lang: '',
      continuous: false,
      interimResults: false,
      maxAlternatives: 0,
      start: vi.fn(),
      stop: vi.fn(() => {
        if (opts.stopThrows) throw new Error('InvalidStateError');
      }),
      abort: vi.fn(),
      onresult: null,
      onerror: null,
      onend: null,
    };
    (window as unknown as Record<string, unknown>).SpeechRecognition = function () {
      return rec;
    };
    return rec;
  };

  it('abort() releases the engine and suppresses the onend it provokes', async () => {
    // RED WITHOUT THE FIX: only `stop()` existed, and it merely ASKS the engine
    // to finish. A wedged recognizer never fires `end`, so the mic indicator stays
    // on and the recognizer keeps its slot. `abort()` is the spec's "release now",
    // and `stopped` must be set FIRST so the abort-driven onend does not surface a
    // spurious end for a burst the caller already abandoned.
    const rec = installRecognizer();
    const events = { onMatch: vi.fn(), onNoMatch: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
    const session = new PushToTalkSession(events);
    session.start();
    expect(rec.start).toHaveBeenCalledTimes(1);

    session.abort();
    expect(rec.abort).toHaveBeenCalledTimes(1);

    // The engine's end callback now fires (as it would in a browser) — and must
    // NOT report the burst as ended normally.
    rec.onend?.();
    expect(events.onEnd).not.toHaveBeenCalled();
  });

  it('abort() on a session that never started is harmless', () => {
    const rec = installRecognizer();
    void rec;
    const events = { onMatch: vi.fn(), onNoMatch: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
    const session = new PushToTalkSession(events);
    expect(() => session.abort()).not.toThrow();
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('a stop() that THROWS is surfaced rather than silently swallowed', async () => {
    // RED WITHOUT THE FIX: the bare `catch { // already ended }` assumed every
    // throw is the benign already-ended case. A recognizer rejecting `stop()` is
    // not that, and the caller is left believing the burst closed cleanly while
    // the mic may still be live.
    installRecognizer({ stopThrows: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const events = { onMatch: vi.fn(), onNoMatch: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
    const session = new PushToTalkSession(events);
    session.start();
    expect(() => session.stop()).not.toThrow();
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[0])).toContain('stop() failed');
  });
});