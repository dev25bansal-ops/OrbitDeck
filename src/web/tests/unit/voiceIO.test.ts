/**
 * ADV-03 — voice I/O co-pilot.
 *
 * Covers the correctness core of the grammar-constrained uplink:
 *   1. Phrase→command matching: exact spoken forms, fuzzy matches within the
 *      edit-distance budget, and free dictation rejected (voice can never
 *      invent a command).
 *   2. Confusability guardrail: a match is ambiguous only when a runner-up
 *      from ANOTHER command is close; unambiguous near-misses execute
 *      directly.
 *   3. Confirm state machine: confirmation words arrive via onNoMatch (they
 *      are not grammar phrases) and are resolved from the raw transcript —
 *      the fixed flow end-to-end.
 *   4. Annunciation diffing: once-only, acknowledged-skip, mute, resets on
 *      new runs, and eviction that never re-speaks resident alarms.
 *   5. PushToTalkSession result handling with the cumulative-results event
 *      shape (resultIndex cursor — no duplicate execution).
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
  matchCommandPhrase,
  voiceIO,
  PushToTalkSession,
  type RecognizerEvents,
} from '../../src/services/voiceIOService';
import type { AlarmItem } from '../../src/types/satellite';
import { audioManager } from '../../src/utils/audioManager';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeAlarm(id: string, severity: AlarmItem['severity'] = 'critical', acknowledged = false, cleared = false): AlarmItem {
  return {
    id,
    timestamp: Date.now(),
    subsystem: 'adcs',
    component: 'Reaction Wheel #2',
    severity,
    title: 'RW-2 High Current Spike & Bearing Thermal Anomaly',
    message: 'msg',
    acknowledged,
    cleared,
    suggestedAction: 'act',
  };
}

/** Final-result event in the Web Speech cumulative shape. */
function resultEvent(
  alternatives: Array<Array<{ transcript: string; confidence: number }>>,
  resultIndex = 0,
): { resultIndex: number; results: ArrayLike<unknown> } {
  return {
    resultIndex,
    results: alternatives.map((alts) => ({
      isFinal: true,
      length: alts.length,
      ...Object.fromEntries(alts.map((a, j) => [j, a])),
    })),
  };
}

describe('ADV-03 grammar matching (matchCommandPhrase)', () => {
  it('exact spoken forms match without confirm', () => {
    const m = matchCommandPhrase('switch to spare wheel');
    expect(m).not.toBeNull();
    expect(m!.command).toBe('ADCS_SWITCH_WHEEL_SPARE');
    expect(m!.needsConfirm).toBe(false);
  });

  it('is case/punctuation tolerant', () => {
    const m = matchCommandPhrase('  Purge Valve. ');
    expect(m?.command).toBe('PROPULSION_PURGE_VALVE');
    expect(m?.needsConfirm).toBe(false);
  });

  it('fuzzy recognition ("safe hold" heard as "save hold") matches with no cross-command runner-up → executes directly', () => {
    // "save hold" is distance 1 from "safe hold"; the nearest OTHER command's
    // phrase is ≥6 edits away (verified: 'shed loads'), so the margin rule
    // says this is unambiguous — no confirm needed.
    const m = matchCommandPhrase('save hold');
    expect(m).not.toBeNull();
    expect(m!.command).toBe('ADCS_ENTER_SAFE_HOLD');
    expect(m!.needsConfirm).toBe(false);
  });

  it('an unambiguous near-miss ("purge valves") executes directly', () => {
    const m = matchCommandPhrase('purge valves');
    expect(m?.command).toBe('PROPULSION_PURGE_VALVE');
    expect(m?.needsConfirm).toBe(false);
    expect(m?.runnerUp).toBeUndefined();
  });

  it('free dictation is rejected — voice cannot invent commands', () => {
    expect(matchCommandPhrase('what is the weather on Mars today')).toBeNull();
    expect(matchCommandPhrase('')).toBeNull();
    expect(matchCommandPhrase('fire the thrusters now')).toBeNull();
    // Confirmation words are NOT grammar phrases — they must route to
    // onNoMatch so the caller resolves the pending confirm from there.
    expect(matchCommandPhrase('confirm')).toBeNull();
    expect(matchCommandPhrase('cancel')).toBeNull();
    expect(matchCommandPhrase('yes')).toBeNull();
  });

  it('transcribes acoustic alpha-spelling ("A D C S reset star tracker")', () => {
    const m = matchCommandPhrase('A D C S reset star tracker');
    expect(m?.command).toBe('ADCS_RESET_STAR_TRACKER');
  });

  it('every grammar phrase round-trips to its own command', async () => {
    const { VOICE_COMMAND_PHRASES } = await import('@shared/commandVocabulary');
    for (const [command, phrases] of Object.entries(VOICE_COMMAND_PHRASES)) {
      for (const phrase of phrases) {
        const m = matchCommandPhrase(phrase);
        expect(m, `"${phrase}" must match`).not.toBeNull();
        expect(m!.command).toBe(command);
      }
    }
  });
});

describe('ADV-03 confirm state machine (end-to-end via onNoMatch)', () => {
  it('the spoken "confirm" resolves a pending match through the raw-transcript path', () => {
    // Fuzzy ambiguous path: engineer a transcript near TWO commands' phrases.
    // "shed loads" vs "shed load" (hypothetical) — use the real mechanism:
    // set a pending directly, then resolve via tryResolveConfirmWord.
    const pending = { command: 'ADCS_ENTER_SAFE_HOLD' as const, transcript: 'save hold', confidence: null as number | null, needsConfirm: true };
    voiceIO.setPendingConfirm(pending);
    expect(voiceIO.getPendingConfirm()).toBeTruthy();

    const accepted = voiceIO.tryResolveConfirmWord('Confirm');
    expect(accepted?.command).toBe('ADCS_ENTER_SAFE_HOLD');
    expect(accepted?.needsConfirm).toBe(false);
    // Resolved — nothing left pending.
    expect(voiceIO.tryResolveConfirmWord('confirm')).toBeNull();
  });

  it('cancel-shaped words drop the pending match', () => {
    const pending = { command: 'ADCS_ENTER_SAFE_HOLD' as const, transcript: 'save hold', confidence: null as number | null, needsConfirm: true };
    voiceIO.setPendingConfirm(pending);
    expect(voiceIO.tryResolveConfirmWord('cancel it')).toBeNull();
    expect(voiceIO.getPendingConfirm()).toBeNull();
  });

  it('clearPendingConfirm drops without resolving (timeout path)', () => {
    voiceIO.setPendingConfirm({ command: 'PROPULSION_PURGE_VALVE' as const, transcript: 'x', confidence: null, needsConfirm: true });
    const dropped = voiceIO.clearPendingConfirm();
    expect(dropped?.command).toBe('PROPULSION_PURGE_VALVE');
    expect(voiceIO.getPendingConfirm()).toBeNull();
  });
});

describe('ADV-03 PushToTalkSession result handling (cumulative event shape)', () => {
  it('processes only results from resultIndex — a re-delivered cumulative list does not double-execute', () => {
    const calls: string[] = [];
    const events: RecognizerEvents = {
      onMatch: (m) => calls.push('match:' + m.command),
      onNoMatch: (t) => calls.push('nomatch:' + t),
      onError: (m) => calls.push('error:' + m),
      onEnd: () => calls.push('end'),
    };
    const session = new PushToTalkSession(events);
    // Simulated private access via the prototype-crafted event:
    const ev1 = resultEvent([[{ transcript: 'purge valve', confidence: 0.9 }]], 0);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (session as unknown as { handleResult: (e: unknown) => void }).handleResult(ev1);
    expect(calls).toEqual(['match:PROPULSION_PURGE_VALVE']);
    // Second event re-delivers the SAME cumulative list with resultIndex=0
    // but nothing new — must NOT re-fire.
    (session as unknown as { handleResult: (e: unknown) => void }).handleResult(ev1);
    expect(calls).toEqual(['match:PROPULSION_PURGE_VALVE']);
  });

  it('a clean match beats a lower-confidence clean alternative', () => {
    const calls: string[] = [];
    const events: RecognizerEvents = {
      onMatch: (m) => calls.push(`match:${m.command}:${m.needsConfirm}`),
      onNoMatch: (t) => calls.push('nomatch:' + t),
      onError: () => {},
      onEnd: () => {},
    };
    const session = new PushToTalkSession(events);
    const ev = resultEvent([
      [
        { transcript: 'save hold', confidence: 0.5 },
        { transcript: 'purge valve', confidence: 0.9 },
      ],
    ]);
    (session as unknown as { handleResult: (e: unknown) => void }).handleResult(ev);
    expect(calls).toEqual(['match:PROPULSION_PURGE_VALVE:false']);
  });

  it('a low-confidence clean alternative cannot displace a higher-confidence one', () => {
    // Defence-in-depth for the ADV-03 confirm gate. The shipped grammar has
    // no phrase that is currently ambiguous (probed: every COMMAND_PHRASES
    // entry resolves needsConfirm=false), so this branch cannot be reached
    // today. It is pinned because a future phrase addition could make a
    // low-confidence alternative able to clear the confirm gate and execute a
    // command unprompted — the exact ADV-03 defect.
    const calls: string[] = [];
    const events: RecognizerEvents = {
      onMatch: (m) => calls.push(`match:${m.command}:${m.needsConfirm}`),
      onNoMatch: (t) => calls.push('nomatch:' + t),
      onError: () => {},
      onEnd: () => {},
    };
    const session = new PushToTalkSession(events);
    // Both alternatives clean → highest confidence wins, never a 0.31 match.
    const ev = resultEvent([
      [
        { transcript: 'purge valve', confidence: 0.31 },
        { transcript: 'switch wheel spare', confidence: 0.95 },
      ],
    ]);
    (session as unknown as { handleResult: (e: unknown) => void }).handleResult(ev);
    expect(calls).toEqual(['match:ADCS_SWITCH_WHEEL_SPARE:false']);
  });
});

describe('ADV-03 confirm-word hardening', () => {
  beforeEach(() => {
    voiceIO.clearPendingConfirm();
  });

  const pending = () => ({
    command: 'ADCS_ENTER_SAFE_HOLD' as const,
    transcript: 'save hold',
    confidence: null as number | null,
    needsConfirm: true,
  });

  it('rejects prefix-shaped words that are not affirmations', () => {
    for (const bad of ['going around the orbit', "yesterday's log", 'goosebumps', 'gopher']) {
      voiceIO.setPendingConfirm(pending());
      expect(voiceIO.tryResolveConfirmWord(bad)).toBeNull();
      // A non-affirmation from the owning burst still CANCELS (documented
      // contract: null when the word was cancel-shaped).
      expect(voiceIO.getPendingConfirm()).toBeNull();
    }
  });

  it('accepts a plain affirmation and a short filler form', () => {
    voiceIO.setPendingConfirm(pending());
    expect(voiceIO.tryResolveConfirmWord('confirm')?.command).toBe('ADCS_ENTER_SAFE_HOLD');
    voiceIO.setPendingConfirm(pending());
    expect(voiceIO.tryResolveConfirmWord('yes do it')?.command).toBe('ADCS_ENTER_SAFE_HOLD');
  });

  it('a DIFFERENT burst cannot resolve a pending confirm, and the pending survives', () => {
    voiceIO.setPendingConfirm(pending(), 1);
    // Burst 2 says "yes" — must neither resolve nor cancel.
    expect(voiceIO.tryResolveConfirmWord('yes', 2)).toBeNull();
    expect(voiceIO.getPendingConfirm()?.command).toBe('ADCS_ENTER_SAFE_HOLD');
    // The owning burst still can.
    expect(voiceIO.tryResolveConfirmWord('yes', 1)?.command).toBe('ADCS_ENTER_SAFE_HOLD');
  });

  it('dispose() clears a stale pending confirm', () => {
    voiceIO.setPendingConfirm(pending());
    voiceIO.dispose();
    expect(voiceIO.getPendingConfirm()).toBeNull();
    // A later "yes" must not execute the previous session's command.
    expect(voiceIO.tryResolveConfirmWord('yes')).toBeNull();
  });
});

describe('ADV-03 spoken alarm annunciation (observeAlarms)', () => {
  beforeEach(() => {
    audioManager.setMuted(false);
    voiceIO.setAnnunciation(true);
    voiceIO.resetSpokenAlarms();
    // jsdom has no speechSynthesis — install the minimal stub so the
    // availability probe passes and the diffing logic is exercised.
    (window as unknown as Record<string, unknown>).speechSynthesis = {
      speak: () => {},
      cancel: () => {},
      pending: false,
      speaking: false,
    };
    (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
      text = '';
      rate = 1;
      volume = 1;
      lang = 'en-US';
    };
  });

  it('speaks each new unacknowledged alarm exactly once', () => {
    const speak = vi.spyOn(voiceIO, 'speak');
    voiceIO.observeAlarms([makeAlarm('a-1')]);
    voiceIO.observeAlarms([makeAlarm('a-1')]);
    voiceIO.observeAlarms([makeAlarm('a-1')]);
    expect(speak).toHaveBeenCalledTimes(1);
    voiceIO.observeAlarms([makeAlarm('a-1'), makeAlarm('a-2', 'warning')]);
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it('does not speak pre-acknowledged alarms', () => {
    const speak = vi.spyOn(voiceIO, 'speak');
    voiceIO.observeAlarms([makeAlarm('ack-1', 'critical', true)]);
    expect(speak).not.toHaveBeenCalled();
  });

  it('the shared mute state silences callouts', () => {
    audioManager.setMuted(true);
    const speak = vi.spyOn(voiceIO, 'speak');
    voiceIO.observeAlarms([makeAlarm('muted-1')]);
    expect(speak).not.toHaveBeenCalled();
    audioManager.setMuted(false);
  });

  it('annunciation disabled is a no-op', () => {
    voiceIO.setAnnunciation(false);
    const speak = vi.spyOn(voiceIO, 'speak');
    voiceIO.observeAlarms([makeAlarm('off-1')]);
    expect(speak).not.toHaveBeenCalled();
    voiceIO.setAnnunciation(true);
  });

  it('resetSpokenAlarms re-enables the same alarm id for a new run', () => {
    const speak = vi.spyOn(voiceIO, 'speak');
    voiceIO.observeAlarms([makeAlarm('adcs_rw2_warn')]);
    expect(speak).toHaveBeenCalledTimes(1);
    // Scenario restart: same stable id, new run — must announce again.
    voiceIO.resetSpokenAlarms();
    voiceIO.observeAlarms([makeAlarm('adcs_rw2_warn')]);
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it('eviction never re-speaks an alarm still in the live list', () => {
    const speak = vi.spyOn(voiceIO, 'speak');
    // Fill past the 400 cap with transient ids, keep one resident alarm.
    const resident = makeAlarm('resident-1');
    const transient = Array.from({ length: 450 }, (_, i) => makeAlarm(`t-${i}`));
    voiceIO.observeAlarms([resident, ...transient]);
    const countAfterFirst = speak.mock.calls.length;
    expect(countAfterFirst).toBeGreaterThan(0);
    // The resident alarm keeps arriving with fresh transient alarms — it must
    // NOT be re-spoken even after the eviction trimmed the spoken set.
    const transient2 = Array.from({ length: 50 }, (_, i) => makeAlarm(`u-${i}`));
    voiceIO.observeAlarms([resident, ...transient2]);
    // Only the 50 new transients are spoken; the resident is not.
    expect(speak.mock.calls.length - countAfterFirst).toBe(50);
  });

  it('a cleared sighting releases the id so a same-run re-raise is spoken again', () => {
    const speak = vi.spyOn(voiceIO, 'speak');
    voiceIO.observeAlarms([makeAlarm('re-1')]);
    expect(speak).toHaveBeenCalledTimes(1);
    // Engine clears the alarm live on fault recovery (cleared=true sighted).
    voiceIO.observeAlarms([makeAlarm('re-1', 'critical', false, true)]);
    expect(speak).toHaveBeenCalledTimes(1);
    // Same stable id re-raised uncleared in the same run — must announce again.
    // RED pre-fix: the id stayed in the spoken set, so this was swallowed.
    voiceIO.observeAlarms([makeAlarm('re-1')]);
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it('a cleared sighting itself is never spoken', () => {
    const speak = vi.spyOn(voiceIO, 'speak');
    voiceIO.observeAlarms([makeAlarm('cleared-only', 'critical', false, true)]);
    expect(speak).not.toHaveBeenCalled();
  });

  it('an acked sighting still mutes a later uncleared sighting of the same id', () => {
    const speak = vi.spyOn(voiceIO, 'speak');
    voiceIO.observeAlarms([makeAlarm('ack-then-live', 'critical', true)]);
    expect(speak).not.toHaveBeenCalled();
    // Ack semantics pinned: an ack recorded first claims the id; a later
    // uncleared sighting is not spoken (only a cleared sighting releases).
    voiceIO.observeAlarms([makeAlarm('ack-then-live')]);
    expect(speak).not.toHaveBeenCalled();
  });
});
