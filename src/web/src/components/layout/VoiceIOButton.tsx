/**
 * ADV-03: push-to-talk uplink button (header control).
 *
 * Hold-to-talk: pointerdown (or Shift+V) starts a recognition burst;
 * releasing (or end-of-utterance) stops it. Matches go through the SAME
 * twinStore.executeCommand path as the keyboard (result toasts included —
 * voice is an input method, never a bypass). Ambiguous matches enter a
 * confirm state: the chip asks to "say confirm" — confirmation words are
 * NOT grammar phrases, so they arrive via onNoMatch and are resolved there
 * (see voiceIO.tryResolveConfirmWord). A pending confirm expires after 15 s
 * or when a new grammar match replaces it.
 *
 * Annunciation toggle: click the speaker icon — spoken alarm callouts,
 * off by default. Where the Web Speech API is unavailable the mic button
 * degrades to an aria-disabled span WITH an accessible reason.
 */
import React from 'react';
import { Mic, MicOff, AudioLines, Square } from 'lucide-react';
import { twinStore } from '../../state/twinStore';
import { voiceIO, PushToTalkSession, type VoiceMatch } from '../../services/voiceIOService';
import { getRoomRole, isRoomConnected } from '../../services/socketService';
import { consoleAccess } from '../mcc/commandConsoleLogic';
import { showToast } from '../../utils/toast';
import { isEditableTarget } from '../mcc/windowUiMath';

const CONFIRM_TIMEOUT_MS = 15_000;

export const VoiceIOButton: React.FC = () => {
  const [annunciation, setAnnunciation] = React.useState(voiceIO.isAnnunciationEnabled());
  const [listening, setListening] = React.useState(false);
  const [pendingConfirm, setPendingConfirm] = React.useState<VoiceMatch | null>(null);
  const sessionRef = React.useRef<PushToTalkSession | null>(null);
  const confirmTimerRef = React.useRef<number | null>(null);
  const latestConfirm = React.useRef<VoiceMatch | null>(null);

  const recognitionAvailable = voiceIO.isRecognitionAvailable();

  const executeMatch = (match: VoiceMatch) => {
    // ADV-03: the voice path called twinStore.executeCommand directly, with no
    // seat-authority gate. An OBSERVER seat (canUplink:false) could execute a
    // command by voice, and a FOLLOWER seat mutated its own bystander twin and
    // showed a success toast for a command that never reached the host. The
    // keyboard command path already consults `consoleAccess` — reuse it rather
    // than inventing a second policy.
    //
    // `roomConnected` is NOT optional here. Omitting it made a seat whose role
    // is not yet asserted (the connect race, where `getRoomRole()` is still
    // null) resolve to `consoleAccess(null, false)` => `{ canUplink: true,
    // label: 'SOLO', allowedCommands: FLIGHT_COMMANDS }` — the FULL instructor
    // vocabulary — while the keyboard console simultaneously showed
    // `SEAT PENDING` and failed closed. `CommandConsole.tsx:151` and
    // `TelemetryDashboard.tsx:103` both pass the flag; voice must too.
    const access = consoleAccess(getRoomRole(), isRoomConnected());
    if (!access.canUplink) {
      showToast(`Voice uplink not permitted for this seat (${access.label}).`, 'warning');
      return;
    }
    // `canUplink` is a seat-level permission; `allowedCommands` is the
    // per-seat vocabulary. Without this check a TRAINEE seat passes the gate
    // and can voice a command the gateway RBAC will reject.
    if (!access.allowedCommands.includes(match.command)) {
      showToast(
        `${match.command} is not authorized for this seat (${access.label}).`,
        'warning',
      );
      return;
    }
    if (twinStore.isFollowing()) {
      showToast('Voice uplink unavailable while following another seat.', 'warning');
      return;
    }
    showToast(`VOICE UPLINK: ${match.command}…`, 'info');
    void twinStore.executeCommand(match.command).then((result) => {
      showToast(result.message, result.success ? 'success' : 'warning');
    });
  };

  const clearConfirmTimer = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  };

  // `burstId` is PushToTalkSession.burstId, a monotonic NUMBER (see
  // voiceIOService). It must stay `number` end to end: the service guard is
  // `burstId !== undefined && burstId !== this.pendingConfirmBurstId`, so a
  // string here would never equal the number the session issued and the
  // cross-burst confirm check would silently never fire.
  const setConfirm = (match: VoiceMatch | null, burstId?: number) => {
    clearConfirmTimer();
    // Bind the pending confirm to the burst that produced it, so a DIFFERENT
    // press-to-talk (ambient audio, a second operator) cannot resolve it.
    //
    // `burstId` is passed in EXPLICITLY by the session callbacks rather than
    // read from `sessionRef.current`. Those callbacks null `sessionRef.current`
    // as their first act, so reading the ref here always yielded `undefined` —
    // and the service guard is `if (burstId !== undefined && ...)`, so
    // `undefined` short-circuited the check entirely and the cross-burst
    // confirm attack still worked.
    voiceIO.setPendingConfirm(match, burstId);
    latestConfirm.current = match;
    setPendingConfirm(match);
    if (match) {
      // A pending confirm that is never answered must not linger — expire it.
      confirmTimerRef.current = window.setTimeout(() => {
        voiceIO.clearPendingConfirm();
        latestConfirm.current = null;
        setPendingConfirm(null);
      }, CONFIRM_TIMEOUT_MS);
    }
  };

  const handleMatch = (match: VoiceMatch, burstId?: number) => {
    if (match.needsConfirm) {
      setConfirm(match, burstId);
      voiceIO.speak(`Did you mean ${match.command.replace(/_/g, ' ')}? Say confirm or cancel.`);
      return;
    }
    executeMatch(match);
  };

  const handleNoMatch = (transcript: string, burstId?: number) => {
    // Confirmation words are not grammar phrases — they land HERE. Resolve
    // the pending confirm from the raw transcript when one is pending.
    if (voiceIO.getPendingConfirm()) {
      const accepted = voiceIO.tryResolveConfirmWord(transcript, burstId);
      if (accepted) {
        clearConfirmTimer();
        latestConfirm.current = null;
        setPendingConfirm(null);
        executeMatch(accepted);
        return;
      }
      setConfirm(null, burstId);
      showToast('Voice uplink cancelled.', 'info');
      return;
    }
    showToast(
      transcript
        ? `Not a flight command: "${transcript.slice(0, 60)}" — voice uplink is constrained to the command grammar.`
        : 'No recognizable command.',
      'warning'
    );
  };

  const startSession = () => {
    if (sessionRef.current) return; // one burst at a time
    setListening(true);
    const session = new PushToTalkSession({
      onMatch: (match) => {
        // Capture the burst id FIRST. The next line nulls `sessionRef.current`,
        // so anything reading the ref from here on sees `undefined` — and the
        // service's cross-burst guard is skipped for `undefined`. `session` is
        // fully constructed before any callback can fire, so this is safe.
        const burstId = session.burstId;
        setListening(false);
        sessionRef.current = null;
        // A grammar match while a confirm is pending REPLACES the pending
        // match (never silently cancels): ambiguous-then-clear speech is the
        // natural "say it again properly" flow.
        if (voiceIO.getPendingConfirm() && match.needsConfirm) {
          handleMatch(match, burstId);
          return;
        }
        if (voiceIO.getPendingConfirm()) {
          // A new CLEAR command while pending: drop the pending and run it.
          setConfirm(null, burstId);
        }
        handleMatch(match, burstId);
      },
      onNoMatch: (transcript) => {
        const burstId = session.burstId;
        setListening(false);
        sessionRef.current = null;
        handleNoMatch(transcript, burstId);
      },
      onError: (message) => {
        setListening(false);
        sessionRef.current = null;
        showToast(message, 'error');
      },
      onEnd: () => {
        setListening(false);
        sessionRef.current = null;
      },
    });
    sessionRef.current = session;
    session.start();
  };

  const stopSession = () => {
    sessionRef.current?.stop();
    sessionRef.current = null;
  };

  // Shift+V is the desk alternative (hold). Keyup on V alone stops the burst
  // (releasing Shift before V must not strand a hot mic), and unmount always
  // stops a live session and clears the confirm timer.
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const target = e.target as HTMLElement | null;
      // R-HK-5: shared chord rule (editable-only) instead of a third copy.
      if (isEditableTarget(target)) return;
      if (e.code === 'KeyV' && e.shiftKey) {
        e.preventDefault();
        startSession();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'KeyV' && sessionRef.current) stopSession();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      stopSession();
      clearConfirmTimer();
      // ADV-03: the old cleanup cancelled the 15 s timer but left
      // `pendingConfirm` alive on the module singleton. Switching view
      // unmounted the header; returning and saying "yes" then resolved the
      // PREVIOUS session's command with no visible prompt. Clear it, and tear
      // down the mute subscription (a one-way ratchet until now).
      voiceIO.clearPendingConfirm();
      latestConfirm.current = null;
      setPendingConfirm(null);
      voiceIO.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keyboard equivalent of the hold-to-talk pointer burst. The mic was the one
  // header control reachable ONLY by pointer — its sole keyboard path was a
  // global Shift+V listener on `window`, which is not on the element, not in its
  // accessible name, and not exposed via aria-keyshortcuts, so a keyboard/SR user
  // focusing it had no discoverable way to talk. Enter/Space (the conventional
  // button-activation keys) now mirror the pointer burst: keydown starts, keyup
  // stops — same hold-to-talk semantics, `e.repeat` guarded so a held key does
  // not re-trigger. startSession already no-ops when a burst is live.
  const startBurstOnKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.repeat) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); // Space would otherwise scroll the page
      startSession();
    }
  };
  const stopBurstOnKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') stopSession();
  };

  const toggleAnnunciation = () => {
    const next = !annunciation;
    voiceIO.setAnnunciation(next);
    setAnnunciation(next);
    showToast(
      next
        ? 'Spoken alarm callouts ON — new alarms will be announced.'
        : 'Spoken alarm callouts OFF.',
      'info'
    );
  };

  return (
    <span role="group" aria-label="Voice controls" className="flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        onClick={toggleAnnunciation}
        aria-label={annunciation ? 'Disable spoken alarm callouts' : 'Enable spoken alarm callouts'}
        title={annunciation ? 'Disable spoken alarm callouts' : 'Enable spoken alarm callouts'}
        aria-pressed={annunciation}
        className="od-icon-button size-9 aria-pressed:border-mcc-line-strong aria-pressed:bg-mcc-panel2 aria-pressed:text-mcc-info"
      >
        <AudioLines className="size-4" aria-hidden="true" />
      </button>
      {recognitionAvailable ? (
        <button
          type="button"
          onPointerDown={(e) => { e.preventDefault(); startSession(); }}
          onPointerUp={stopSession}
          onPointerLeave={stopSession}
          onPointerCancel={stopSession}
          onKeyDown={startBurstOnKey}
          onKeyUp={stopBurstOnKey}
          // The hold-to-talk alternative is a keyboard operation; declare the
          // non-obvious global shortcut ON the control so screen readers
          // announce it. Enter/Space are the button's default activation keys
          // (implicit in the role), so only Shift+V is declared here. Previously
          // the hint lived solely in the wrapping span's mouse `title`, which
          // keyboard/SR users never see.
          aria-keyshortcuts="Shift+V"
          aria-label={listening ? 'Listening — release to stop' : 'Hold to talk: uplink a flight command (hold the button, or press and hold Shift plus V)'}
          aria-pressed={listening}
          title={listening ? 'Listening — release to stop' : 'Hold to talk · Shift+V'}
          className="od-icon-button size-9 aria-pressed:border-mcc-critical/60 aria-pressed:bg-mcc-critical/15 aria-pressed:text-mcc-critical"
        >
          {listening ? <Square className="size-4" aria-hidden="true" /> : <Mic className="size-4" aria-hidden="true" />}
        </button>
      ) : (
        <span
          role="img"
          aria-label="Speech recognition is not available in this browser — push-to-talk disabled; spoken alarm callouts remain available"
          className="grid size-9 shrink-0 place-items-center text-mcc-faint"
          title="Speech recognition is not available in this browser"
        >
          <MicOff className="size-4" aria-hidden="true" />
        </span>
      )}
      {pendingConfirm && (
        <span
          className="od-dialog-surface pointer-events-none fixed inset-x-4 bottom-4 z-30 block border-l-2 border-l-mcc-caution px-4 py-3 text-sm leading-snug sm:left-auto sm:right-6 sm:w-80"
          role="status"
        >
          <span className="block font-semibold text-mcc-caution">Voice command needs confirmation</span>
          <span className="mt-1 block text-mcc-dim">Say “confirm” to uplink <code className="break-words font-mono text-[13px] text-mcc-text">{pendingConfirm.command.replace(/_/g, ' ')}</code>, or say anything else to cancel.</span>
        </span>
      )}
    </span>
  );
};
