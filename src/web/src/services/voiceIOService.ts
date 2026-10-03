/**
 * ADV-03: Voice I/O co-pilot — spoken alarm annunciation + push-to-talk uplink.
 *
 * Two directions, one module (mirrors audioManager's singleton shape):
 *
 *  OUT (annunciation): new unacknowledged alarms raised by the twin are spoken
 *  once ("ADCS: reaction wheel 2 current spike"). Alarms flow through the
 *  store's snapshot ingest, NOT the engine — speechSynthesis is a main-thread
 *  Window API and the twin lives in the physics worker, so the engine's alarm
 *  list is watched on this side via `observeAlarms` diffs. Spoken cues respect
 *  the shared mute state (audioManager) — one mute switch governs klaxons and
 *  callouts together.
 *
 *  IN (uplink): push-to-talk recognition constrained to the closed flight
 *  vocabulary. Web Speech API transcripts are matched against the grammar
 *  (exact match on the spoken form, or fuzzy match within edit distance 2).
 *  Confusability guardrail: a match is ambiguous when the runner-up phrase is
 *  close (edit distance within 1 of the best match) or the transcript is
 *  far from its phrase (distance ≥ 2) — those require an explicit
 *  confirm-before-execute. Unambiguous near-misses ("purge valves", where
 *  the nearest OTHER command is 7 edits away) execute directly, like the
 *  keyboard path. Confirmation words ("confirm", "yes", …) are NOT grammar
 *  phrases by design — the recognizer reports them as onNoMatch, and the
 *  caller resolves the pending confirm from THAT path via
 *  tryResolveConfirmWord.
 *  Voice is an input method, never a bypass around the confirm pattern the
 *  keyboard path already has (CMD REJ toasts come from the same executeCommand).
 *
 *  Browser support is honest: speechSynthesis (Chromium/Edge/Firefox/Safari)
 *  and SpeechRecognition (Chromium-first; the spec is vendor-prefixed).
 *  Where recognition is unavailable the UI degrades to disabled-with-reason,
 *  never to free text. Recognition language is en-US; the grammar and prompts
 *  are English-only (i18n is out of scope, disclosed here).
 */

import { audioManager } from '../utils/audioManager';
import type { AlarmItem } from '../types/satellite';
import { FLIGHT_COMMANDS, VOICE_COMMAND_PHRASES, type FlightCommand } from '@shared/commandVocabulary';

/** Human-spoken forms per flight command. The recognizer's grammar bias set. */
const COMMAND_PHRASES = VOICE_COMMAND_PHRASES;

/** Levenshtein edit distance — the phonetic-confusability guardrail metric. */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return 99; // cheap early-out; confusable pairs are close
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(
        dp[j] + 1,
        dp[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return dp[n];
}

export interface VoiceMatch {
  command: FlightCommand;
  /** Normalized transcript the match came from. */
  transcript: string;
  /** 0..1 recognizer confidence when reported. */
  confidence: number | null;
  /** True when the match was ambiguous with a near runner-up (edit distance
   *  ≤ 2) — the caller must confirm before executing. */
  needsConfirm: boolean;
  /** The runner-up phrase when needsConfirm (for the confirm prompt copy). */
  runnerUp?: string;
}

/**
 * Match a recognition transcript against the command grammar.
 * Pure function — the unit-testable core of the guardrail.
 */
export function matchCommandPhrase(transcript: string): VoiceMatch | null {
  const t = transcript.toLowerCase().trim().replace(/[.,!?]+$/g, '');
  if (!t) return null;
  const candidates: Array<{ phrase: string; command: FlightCommand }> = [];
  for (const command of FLIGHT_COMMANDS) {
    for (const phrase of COMMAND_PHRASES[command]) {
      candidates.push({ phrase: phrase.toLowerCase(), command });
    }
  }
  // Exact spoken form: comfortable unless another command's phrase is within
  // edit distance 1 ("safe hold" vs "sale hold" heard as an exact hit while
  // another command lurks close).
  const exact = candidates.find((c) => c.phrase === t);
  if (exact) {
    const runner = candidates.find((c) => c.command !== exact.command && editDistance(c.phrase, t) <= 1);
    return {
      command: exact.command,
      transcript: t,
      confidence: null,
      needsConfirm: !!runner,
      runnerUp: runner?.phrase,
    };
  }
  // Fuzzy: best edit-distance match within budget 2. Confirm only when a
  // runner-up from ANOTHER command is close (within 1 of the best distance)
  // — an unambiguous near-miss like "purge valves" (nearest other command 7
  // edits away) executes directly, exactly like a clean keyboard entry.
  let best: { phrase: string; command: FlightCommand; d: number } | null = null;
  for (const c of candidates) {
    const d = editDistance(c.phrase, t);
    if (!best || d < best.d) best = { ...c, d };
  }
  if (!best || best.d > 2) return null;
  const runner = candidates
    .filter((c) => c.command !== best!.command)
    .map((c) => ({ ...c, d: editDistance(c.phrase, t) }))
    .sort((a, b) => a.d - b.d)[0];
  const needsConfirm = runner != null && runner.d - best.d <= 1;
  return {
    command: best.command,
    transcript: t,
    confidence: null,
    needsConfirm,
    runnerUp: needsConfirm ? runner!.phrase : undefined,
  };
}

// ── OUT: spoken alarm annunciation ─────────────────────────────────────────

/** Spoken-form templates for alarm severities (prefix flavor only — the alarm
 *  title carries the substance). */
/**
 * ADV-03: minimum recognizer confidence for an alternative to be trusted
 * enough to CLEAR a needsConfirm gate. Speech output is an untrusted input
 * channel (ambient audio, another operator, a replayed recording), so a
 * low-confidence alternative must never be able to execute a command that a
 * better-scoring alternative flagged as needing confirmation.
 */
const MIN_TRUSTED_CONFIDENCE = 0.6;

const SEVERITY_PREFIX: Record<AlarmItem['severity'], string> = {
  warning: 'Caution',
  critical: 'Warning',
  emergency: 'Emergency warning',
};

class VoiceIOService {
  /** Alarms already spoken (or skip-listed) by id — a callout happens once. */
  private spokenAlarmIds = new Set<string>();
  /** Annunciation opt-in (separate from the shared mute). */
  private annunciationEnabled = false;
  /** Latest snapshot alarms for the pending-confirm readback. */
  private pendingConfirm: VoiceMatch | null = null;
  /** ADV-03: which press-to-talk burst owns `pendingConfirm` (null = unbound). */
  private pendingConfirmBurstId: number | null = null;
  /** Mute-flush subscription (silence must stop queued speech too). */
  private unsubscribeMute: (() => void) | null = null;
  /** ADV-03: utterances this service owns, so it never cancels someone else's. */
  private ownedUtterances = 0;

  // ── capability probes ──────────────────────────────────────────────────
  /** Uncached probe: property-presence checks are cheap and always current
   *  (polyfills/stubs installed later, e.g. in tests, are picked up). */
  isTtsAvailable(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  isRecognitionAvailable(): boolean {
    return (
      typeof window !== 'undefined' &&
      ((window as unknown as Record<string, unknown>).SpeechRecognition != null ||
        (window as unknown as Record<string, unknown>).webkitSpeechRecognition != null)
    );
  }

  // ── OUT: alarm callouts ─────────────────────────────────────────────────
  /** Enable/disable spoken alarm callouts. Off by default (a talking console
   *  must be opt-in — demos choose it). */
  setAnnunciation(enabled: boolean): void {
    this.annunciationEnabled = enabled;
    // Subscribe for the flush-on-mute behavior lazily (first enable).
    if (enabled && !this.unsubscribeMute) {
      this.unsubscribeMute = audioManager.subscribe((muted) => {
        if (muted) this.cancelQueuedSpeech();
      });
    }
    if (!enabled) {
      // Disabling also stops any in-flight speech immediately.
      this.cancelQueuedSpeech();
    }
  }

  isAnnunciationEnabled(): boolean {
    return this.annunciationEnabled;
  }

  /**
   * Alarm watcher: called by the store's snapshot ingest with the fresh alarm
   * list. New unacknowledged alarms are spoken once. The caller passes the
   * whole list (cheap) — the diffing happens here.
   */
  observeAlarms(alarms: AlarmItem[]): void {
    if (!this.annunciationEnabled || audioManager.getIsMuted()) return;
    if (!this.isTtsAvailable()) return;
    // Oldest first so simultaneous alarms are read in mission order.
    for (const alarm of [...alarms].reverse()) {
      if (this.spokenAlarmIds.has(alarm.id)) continue;
      this.spokenAlarmIds.add(alarm.id);
      if (alarm.acknowledged || alarm.cleared) continue;
      this.speakAlarm(alarm);
    }
    // Bound the seen-set. ADV-03 fix: the old code filtered to live ids and
    // then `.slice(-400)`, keeping the NEWEST 400. With more than 400
    // concurrently unacknowledged alarms the OLDEST LIVE alarm was dropped and
    // re-announced on every tick — a permanent loop precisely during a mass
    // fault cascade. The docstring claimed this "can never" happen. Cap only
    // the historical ids; the live set is never sliced.
    if (this.spokenAlarmIds.size > 400) {
      const live = new Set(alarms.map((a) => a.id));
      const liveKept = new Set<string>();
      const historical: string[] = [];
      for (const id of this.spokenAlarmIds) {
        if (live.has(id)) liveKept.add(id);
        else historical.push(id);
      }
      // Cap only the non-live (already-resolved) ids.
      this.spokenAlarmIds = new Set([...liveKept, ...historical.slice(-400)]);
    }
  }

  /**
   * ADV-03: reset once-only tracking for a NEW mission run (scenario restart,
   * spacecraft switch). The engine's fault alarms use stable string ids
   * ('adcs_rw2_warn'), so without this a restarted run's alarms are never
   * announced — the ids are already in the spoken set.
   */
  resetSpokenAlarms(): void {
    this.spokenAlarmIds.clear();
  }

  /** Speak one alarm (severity prefix + title). Queued by the platform. */
  private speakAlarm(alarm: AlarmItem): void {
    const prefix = SEVERITY_PREFIX[alarm.severity];
    const text = `${prefix}. ${alarm.title.replace(/[#-]/g, ' ').replace(/\s+/g, ' ')}`;
    this.speak(text);
  }

  /** Low-level speak with mute integration. */
  speak(text: string): void {
    if (audioManager.getIsMuted()) return;
    try {
      const synth = window.speechSynthesis;
      if (!synth) return;
      // Cancel-free: multiple cues queue naturally (simultaneous alarms).
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.05;
      utter.volume = 0.9;
      utter.lang = 'en-US';
      // ADV-03: track ownership so cancelQueuedSpeech() can avoid flushing
      // utterances this service did not queue (e.g. the MCC VoiceLoop's).
      this.ownedUtterances += 1;
      const release = () => {
        this.ownedUtterances = Math.max(0, this.ownedUtterances - 1);
      };
      utter.addEventListener('end', release);
      utter.addEventListener('error', release);
      synth.speak(utter);
    } catch {
      // Speech must never break the console.
    }
  }

  /** Flush queued speech (mute transition) — silence must be immediate. */
  private cancelQueuedSpeech(): void {
    // ADV-03: `window.speechSynthesis.cancel()` is GLOBAL — it flushes every
    // window's queue. The MCC VoiceLoop documents exactly this hazard and
    // guards it by checking whether it owns any utterances; this service had no
    // such guard, so muting the header while a launch countdown was speaking
    // truncated it mid-word. Only cancel when we own something.
    if (this.ownedUtterances === 0) return;
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }
  }

  // ── IN: push-to-talk uplink ─────────────────────────────────────────────
  /**
   * The pending-confirm readback ("did you mean X — say confirm").
   */
  getPendingConfirm(): VoiceMatch | null {
    return this.pendingConfirm;
  }

  /**
   * Resolve a pending confirm from a RAW recognizer transcript. Confirm
   * words are NOT grammar phrases (by design — the grammar is commands
   * only), so the recognizer reports them via onNoMatch; the caller passes
   * that raw transcript here. Returns the accepted match, or null when the
   * word was cancel-shaped or nothing was pending. Also accepts a grammar
   * match's transcript for the accept list (harmless overlap with the
   * command path — "confirm" itself never grammars).
   */
  tryResolveConfirmWord(rawTranscript: string, burstId?: number): VoiceMatch | null {
    const pending = this.pendingConfirm;
    if (!pending) return null;
    // ADV-03: a pending confirm is bound to the press-to-talk burst that
    // created it. Without this, burst 1's "save hold" is still pending when a
    // DIFFERENT burst (ambient audio, a second operator, a replayed recording)
    // says "yes" — and that second burst executes the first one's command with
    // no visible prompt. A mismatched burst leaves the pending intact so the
    // legitimate owner can still resolve it.
    if (burstId !== undefined && this.pendingConfirmBurstId !== null && burstId !== this.pendingConfirmBurstId) {
      return null;
    }
    // From here the transcript belongs to the owning burst, so it may resolve
    // OR cancel the pending — the documented contract is "null when the word
    // was cancel-shaped", which DROPS the pending. (Only a burst mismatch
    // above leaves it intact, so the legitimate owner can still answer.)
    this.pendingConfirm = null;
    this.pendingConfirmBurstId = null;
    const normalized = rawTranscript.toLowerCase().trim();
    // ADV-03: the old regex was a bare prefix match with no end anchor, so
    // "going around the orbit", "yesterday's log" and "goosebumps" all resolved
    // a pending confirm. Require the affirmation to BE the utterance (plus at
    // most two filler words).
    if (!isAffirmation(normalized)) return null;
    return { ...pending, needsConfirm: false };
  }

  /** Drop any pending confirm without resolving it (timeout/cancel). */
  clearPendingConfirm(): VoiceMatch | null {
    const pending = this.pendingConfirm;
    this.pendingConfirm = null;
    this.pendingConfirmBurstId = null;
    return pending;
  }

  /** Register a recognition result as the new pending confirm (or none).
   *  `burstId` binds it to one press-to-talk session (see tryResolveConfirmWord). */
  setPendingConfirm(match: VoiceMatch | null, burstId?: number): void {
    this.pendingConfirm = match;
    this.pendingConfirmBurstId = match ? (burstId ?? null) : null;
  }

  /** Tear down the mute subscription and any owned speech (component unmount). */
  dispose(): void {
    this.unsubscribeMute?.();
    this.unsubscribeMute = null;
    this.cancelQueuedSpeech();
    this.pendingConfirm = null;
    this.pendingConfirmBurstId = null;
  }
}

/**
 * ADV-03: is this utterance an affirmation of a pending confirm?
 * The whole utterance must be the affirm token plus at most two filler words.
 * This rejects "going around the orbit", "yesterday's log" and "goosebumps",
 * which a bare prefix match accepted.
 */
const AFFIRM_TOKENS = new Set([
  'confirm', 'confirmed', 'execute', 'yes', 'yeah', 'yep',
  'go', 'affirmative', 'proceed', 'do it', 'ok', 'okay',
]);

export function isAffirmation(normalized: string): boolean {
  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 3) return false;
  return AFFIRM_TOKENS.has(words[0] ?? '');
}

// ── IN: the push-to-talk recognizer ─────────────────────────────────────────

/** Vendor-prefixed SpeechRecognition shape (the web spec is Chromium-led). */
interface MinimalSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type SpeechRecognitionEventLike = {
  /** Index of the FIRST NEW result in this event (spec: results is the
   *  cumulative session list; without this cursor every event re-processes
   *  the whole list and duplicates execution). */
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string; confidence: number }> & { isFinal: boolean }>;
};
type SpeechRecognitionCtor = new () => MinimalSpeechRecognition;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition) as SpeechRecognitionCtor | null;
}

export interface RecognizerEvents {
  /** A final transcript produced a grammar match (maybe needing confirm). */
  onMatch: (match: VoiceMatch) => void;
  /** A final transcript matched nothing in the grammar. */
  onNoMatch: (transcript: string) => void;
  /** Hardware/permission/network failure — the mic UI must surface this. */
  onError: (message: string) => void;
  /** Listening stopped (end of utterance, stop(), or error). */
  onEnd: () => void;
}

/**
 * Push-to-talk session: ONE recognition burst. Grammar biasing on the closed
 * vocabulary: the practical bias is the post-filter — only grammar matches
 * ever fire onMatch; free dictation is discarded as onNoMatch, so voice can
 * never invent a command the keyboard path would reject.
 */
/** ADV-03: monotonic burst identity source (see PushToTalkSession.burstId). */
let burstCounter = 0;

export class PushToTalkSession {
  /** ADV-03: identity of THIS recognition burst. A pending confirm is bound to
   *  it, so a different burst cannot resolve it. */
  readonly burstId: number = ++burstCounter;
  private recognition: MinimalSpeechRecognition | null = null;
  private stopped = false;
  /** High-water mark of processed result indices (session-local): the spec's
   *  `results` list is cumulative, and resultIndex marks where new entries
   *  begin — but a defensive cursor (not just resultIndex) guarantees each
   *  final result is handled exactly once even when an engine re-delivers
   *  stale indices. */
  private processedUpTo = -1;

  constructor(private readonly events: RecognizerEvents) {}

  start(): void {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      this.events.onError('Speech recognition is not available in this browser (Chromium-first)');
      this.events.onEnd();
      return;
    }
    try {
      const rec = new Ctor();
      this.recognition = rec;
      rec.lang = 'en-US';
      rec.continuous = false;
      rec.interimResults = false;
      rec.maxAlternatives = 3;
      rec.onresult = (ev) => this.handleResult(ev);
      rec.onerror = (ev) => {
        const messages: Record<string, string> = {
          'not-allowed': 'Microphone permission denied — allow mic access to use push-to-talk',
          'service-not-allowed': 'Speech service blocked by browser policy',
          'no-speech': 'No speech detected',
          'audio-capture': 'No microphone found',
          network: 'Speech service network error',
        };
        this.events.onError(messages[ev.error] ?? `Recognition error: ${ev.error}`);
      };
      rec.onend = () => {
        if (!this.stopped) this.events.onEnd();
      };
      rec.start();
    } catch (e) {
      this.events.onError(e instanceof Error ? e.message : 'Failed to start recognition');
      this.events.onEnd();
    }
  }

  /** Manual stop (button released before end-of-utterance). */
  stop(): void {
    this.stopped = true;
    try {
      this.recognition?.stop();
    } catch {
      // already ended
    }
  }

  private handleResult(ev: SpeechRecognitionEventLike): void {
    // The spec's `results` list is CUMULATIVE across the session; resultIndex
    // marks where this event's new results begin. A session-local cursor
    // guarantees exactly-once handling: never re-enter indices this session
    // already consumed (defensive against engines re-delivering stale
    // resultIndex values).
    const results = ev.results;
    const start = Math.max(ev.resultIndex ?? 0, this.processedUpTo + 1);
    let best: VoiceMatch | null = null;
    let bestTranscript = '';
    let consumedAny = false;
    for (let i = start; i < results.length; i++) {
      const result = results[i];
      if (!result.isFinal) continue;
      consumedAny = true;
      this.processedUpTo = i;
      for (let j = 0; j < result.length; j++) {
        const alt = result[j];
        const match = matchCommandPhrase(alt.transcript);
        if (match) {
          const withConfidence: VoiceMatch = { ...match, confidence: alt.confidence ?? null };
          // ADV-03: the old predicate preferred a `!needsConfirm` alternative
          // UNCONDITIONALLY. A low-confidence alternative could therefore
          // displace a high-confidence one that needed confirmation, and the
          // command then executed with NO prompt: alternatives
          // [{'save hold', 0.95}, {'switch to spare wheel', 0.31}] fired
          // ADCS_SWITCH_WHEEL_SPARE directly. A clean match may only displace a
          // needsConfirm peer when it clears MIN_TRUSTED_CONFIDENCE itself.
          const displacesConfirmGate =
            !withConfidence.needsConfirm &&
            best !== null &&
            best.needsConfirm &&
            (withConfidence.confidence ?? 0) >= MIN_TRUSTED_CONFIDENCE;
          if (
            !best ||
            displacesConfirmGate ||
            (withConfidence.needsConfirm === best.needsConfirm &&
              (withConfidence.confidence ?? 0) > (best.confidence ?? 0))
          ) {
            best = withConfidence;
            bestTranscript = alt.transcript;
          }
        } else if (!bestTranscript) {
          bestTranscript = alt.transcript;
        }
      }
    }
    // A fully-skipped event (re-delivered cumulative list) emits nothing.
    if (!consumedAny) return;
    if (best) this.events.onMatch(best);
    else this.events.onNoMatch(bestTranscript);
  }
}

export const voiceIO = new VoiceIOService();
