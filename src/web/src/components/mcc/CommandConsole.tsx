/**
 * W4C (2026-09-19): CommandConsole — a NASA TCC-style telecommand console.
 *
 * A terminal window for direct command uplink: mono scrollback log, "TCC>"
 * input line, Tab autocomplete over the CLOSED flight vocabulary, ↑/↓
 * history recall, and honest execution through the SAME command path as the
 * keyboard buttons and the voice loop — every accepted line goes through
 * `twinStore.executeCommand(command, params)` (async worker RPC). Nothing
 * here bypasses the twin: unknown grammar is rejected locally before the
 * RPC (the terminal cannot invent a command the engine would not take), and
 * a CMD REJ from the twin renders amber exactly like a parse rejection,
 * because from the operator's seat they are the same thing: the uplink did
 * not go.
 *
 * The vocabulary is single-sourced from @shared/commandVocabulary (the same
 * FLIGHT_COMMANDS the voice grammar and the AI tool schema use), so the
 * terminal, voice and keyboard surfaces can never drift.
 *
 * compact = window-sized tile: log + input only (no header deck, no
 * vocabulary chips). Where executeCommand is somehow unavailable the panel
 * says so with an honest banner and refuses input rather than faking ACKs.
 *
 * W6C (2026-09-19): seat-aware permission display. When the local seat is
 * an OBSERVER in a multiplayer room, the console locks to READ-ONLY —
 * input disabled, amber banner, dimmed vocabulary chips, scrollback still
 * readable. This mirrors the gateway's RBAC client-side and is UX honesty,
 * NOT security: the server remains authoritative and would reject an
 * observer uplink regardless; the lock just stops the console pretending
 * it can send. The role comes from socketService's minimal accessor
 * (getRoomRole, the same source useSeatOccupancy reads); no room → SOLO,
 * unchanged W4C behavior.
 *
 * A07 (2026-09-19) audit fixes on this console:
 *  - BLOCKER-1: on a CONNECTED, NON-HOST seat the local twin is a private
 *    bystander — a local executeCommand "OK | ACK" was a lie about the room
 *    mission. Uplinks from such seats now route through the gateway RBAC
 *    path (socketService.sendTelecommand) and print OK only when the
 *    gateway's telecommand_executed broadcast confirms execution within
 *    GATEWAY_ACK_WINDOW_MS. AUDIT HIGH-2: that frame carries no nonce, so the
 *    ACK is correlated against an IN-FLIGHT QUEUE keyed on the exact
 *    parameters sent plus this seat's own operatorId (seatIdForRole) — not on
 *    commandName alone, which let two seats uplinking the same command
 *    cross-satisfy each other into a false OK. AUDIT HIGH-3: a room error is
 *    only reported as GATEWAY REJECT when its code is one the
 *    telecommand_uplink handler actually emits; anything else is a UPLINK
 *    FAULT with the outcome UNKNOWN. If the gateway path is unusable the
 *    console REJECTs honestly: "FOLLOWING HOST — uplink via room console only."
 *  - MINOR-1: "room connected but role not yet asserted" (the connect race)
 *    is a fail-closed SEAT PENDING, never a SOLO uplink affordance.
 *  - MAJOR-5/NIT-1: Tab is a real combobox — escapes on zero matches,
 *    cycles completions, ArrowUp/Down navigate the listbox with
 *    aria-activedescendant/expanded/controls; options act on Enter/Space.
 *  - MINOR-5: the status line stamps the LAST command with its own T+
 *    capture, not the live clock.
 *
 * B06 (2026-09-19, A07 MAJOR-1): the console's grammar is now the SEAT'S
 * allowed set from consoleAccess — a trainee seat parses/completes/renders
 * chips against the single-sourced TRAINEE_ALLOWED_COMMANDS (exactly what
 * the server RBAC gate permits), instructor and SOLO keep the full
 * FLIGHT_COMMANDS vocabulary, and a genuine flight command outside the
 * seat's authority is rejected with an honest NOT AUTHORIZED message rather
 * than a misleading "Unknown command".
 *
 * W54 (2026-09-24, audit 1.5): numeric near-miss parameter values (`v=1,5`,
 * `v=1.`, `v=1.2.3`, `v=+-1`) now REJECT in parseCommand with an amber
 * typed warning naming the parameter and the expected dot-decimal form —
 * a near-miss numeric never silently uplinks as a STRING with an OK ACK.
 * `1e5` remains an accepted numeric literal (NUMERIC_LITERAL exponent).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Lock, Terminal } from 'lucide-react';
import { twinStore } from '../../state/twinStore';
import {
  getJoinedRoomId,
  getRoomRole,
  isRoomConnected,
  onRemoteEffect,
  onRoomConnectionChange,
  onRoomError,
  onSessionState,
  sendTelecommand,
} from '../../services/socketService';
import { useMissionClock } from '../../hooks/useMissionClock';
import { missionClock } from '../../state/missionClock';
import {
  appendLog,
  classifyRoomError,
  commandEchoDetail,
  consoleAccess,
  cycleCompletionIndex,
  decideUplinkRoute,
  emitCommandEcho,
  filterCompletions,
  formatTplus,
  GATEWAY_ACK_WINDOW_MS,
  historyNav,
  matchUplinkAck,
  moveCompletionIndex,
  notAuthorizedForSeat,
  parseCommand,
  seatIdForRole,
  type CommandLogEntry,
  type CommandOutcome,
  type PendingUplink,
} from './commandConsoleLogic';

export interface CommandConsoleProps {
  /** Optional wrapper classes (placement is the integrator's call). */
  className?: string;
  /** Window-sized tile: log + input only. */
  compact?: boolean;
}

/**
 * Item 3: ↑/↓ recall history cap — matches the scrollback ring's LOG_CAP
 * (commandConsoleLogic.ts:298). Drop-oldest, dedupe preserved in submit().
 */
const HISTORY_CAP = 200;

const OUTCOME_CLASS: Record<CommandLogEntry['outcome'], string> = {
  OK: 'text-mcc-nominal',
  REJECT: 'text-mcc-caution',
  ERR: 'text-mcc-critical',
};

export const CommandConsole: React.FC<CommandConsoleProps> = ({ className = '', compact = false }) => {
  const clock = useMissionClock();
  const [log, setLog] = useState<CommandLogEntry[]>([]);
  const [draft, setDraft] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [histCursor, setHistCursor] = useState(-1);
  const [completions, setCompletions] = useState<string[]>([]);
  const [completionIndex, setCompletionIndex] = useState(-1);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const busyRef = useRef(false);
  // AUDIT HIGH-2: uplinks this seat has emitted and not yet resolved. The
  // gateway broadcasts telecommand_executed to the WHOLE room, so the ACK is
  // correlated against this queue instead of on commandName alone.
  const inFlightRef = useRef<PendingUplink[]>([]);
  const uplinkSeqRef = useRef(0);
  // MCC audit: monotonic entry ids — the log's ring buffer trims from the front,
  // so every surviving row's index shifts on trim. Keys must be position-
  // independent. Minted at pushEntry (TelemetryDashboard pattern).
  const logSeqRef = useRef(0);

  const uplinkAvailable = typeof twinStore.executeCommand === 'function';

  // W6C seat role: minimal accessor from socketService (same source
  // useSeatOccupancy reads). getRoomRole() is a snapshot, not an event, so
  // we re-read on connection AND session-state events — the latter also
  // covers the connect race where the gateway's session_state_update lands
  // one beat after myRole is assigned. Not in a room → null → SOLO.
  // A07 MINOR-1: connection truth is tracked separately — "connected but
  // role not yet asserted" is a SEAT PENDING (fail-closed READ-ONLY), never
  // a SOLO uplink affordance during the connect race.
  const [roomRole, setRoomRole] = useState<string | null>(() =>
    isRoomConnected() ? getRoomRole() : null,
  );
  const [roomConnected, setRoomConnected] = useState<boolean>(() => isRoomConnected());
  useEffect(() => {
    const read = () => {
      const connected = isRoomConnected();
      setRoomConnected(connected);
      setRoomRole(connected ? getRoomRole() : null);
    };
    const offConnection = onRoomConnectionChange(read);
    const offSession = onSessionState(read);
    read(); // mount-time truth (covers room joined before this tile mounted)
    return () => {
      offConnection();
      offSession();
    };
  }, []);
  const access = consoleAccess(roomRole, roomConnected);
  const readOnly = !access.canUplink;
  // B06 (A07 MAJOR-1): the seat's ACTUAL authority — a trainee seat parses,
  // completes and renders chips against TRAINEE_ALLOWED_COMMANDS (the exact
  // list the server gate enforces); instructor/SOLO keep the full vocabulary.
  const vocabulary = access.allowedCommands;

  // Scrollback follows the newest line.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log]);

  const pushEntry = useCallback((entry: CommandLogEntry) => {
    setLog((prev) => appendLog(prev, { ...entry, id: (logSeqRef.current += 1) }));
  }, []);

  const submit = useCallback(async () => {
    const raw = draft.trim();
    if (!raw || busyRef.current) return;
    // Item 2 (solo-operator clock): missionClock is armed ONLY by
    // LaunchSequencer's BEGIN COUNTDOWN (LaunchSequencer.tsx:312). A solo
    // operator who never opens that panel otherwise lives on a PRELAUNCH
    // clock with metSeconds pinned to 0, so every scrollback line stamped
    // T+000:00:00 while the twin's own missionTimeSeconds advanced. When
    // the mission clock is unarmed (never liftoff-referenced), fall back
    // to the twin's mission time — the same source TelemetryDashboard
    // stamps its strip axis with (TelemetryDashboard.tsx:284) — so the
    // stamp is real mission time. An ARMED clock still wins unchanged:
    // deriveClock (missionClock.ts:137) only produces a live MET once
    // liftoffAtMs is set, so liftoffReached / tMinusSeconds!==null /
    // liftoffAtMs!==null all mean the sequencer's clock is live and its
    // value is authoritative (including a genuine held/zero MET). We read
    // the singleton imperatively at submit — never arm it from render.
    // Item 5: `running` alone must NOT count as armed. A startMission-only
    // clock sets running=true with liftoffAtMs still null (deriveClock then
    // pins metSeconds to 0, missionClock.ts:150), so counting it suppressed
    // the twin fallback and stamped T+000:00:00 forever. LaunchSequencer
    // arms exclusively via startCountdown (:312), which sets liftoffAtMs —
    // so the surviving three arms cover every real sequencer state.
    const snap = missionClock.getSnapshot();
    const clockArmed =
      snap.liftoffReached || snap.tMinusSeconds !== null || snap.liftoffAtMs !== null;
    const fallbackSeconds = twinStore.getLastState().missionTimeSeconds;
    const effectiveSeconds = clockArmed
      ? clock.metSeconds
      : Number.isFinite(fallbackSeconds)
        ? fallbackSeconds
        : clock.metSeconds;
    const tMs = Number.isFinite(effectiveSeconds)
      ? Math.round(effectiveSeconds * 1000)
      : // MET is not finite (twin not yet reporting). Stamping the line with the
        // raw product would render "T+NaN:NaN" in the scrollback — a fabricated
        // mission time on the record of the shift. 0 keeps the row honestly
        // early-mission rather than nonsense; formatTplus is finite-guarded too,
        // so this cannot reintroduce a NaN stamp.
        0;
    if (readOnly) {
      // Unreachable through the UI (input is disabled); belt-and-braces so
      // a scripted submit can never slip past the seat lock. Log the
      // attempt honestly — the scrollback stays the record of the shift.
      pushEntry({
        tMs,
        raw,
        outcome: 'REJECT',
        message:
          access.label === 'SEAT PENDING'
            ? 'SEAT PENDING — uplink locked until the gateway asserts this seat.'
            : 'SEAT LOCKED — READ-ONLY (server RBAC is authoritative).',
      });
      return;
    }
    // Grammar history: every non-empty line the operator sent is recallable,
    // accepted or not — TCC history logs attempts, not just successes.
    setHistory((h) => {
      if (h[h.length - 1] === raw) return h;
      const next = [...h, raw];
      return next.length > HISTORY_CAP ? next.slice(next.length - HISTORY_CAP) : next;
    });
    setHistCursor(-1);
    setDraft('');
    setCompletions([]);
    setCompletionIndex(-1);

    const parsed = parseCommand(raw, vocabulary);
    if (!parsed.ok || !parsed.command) {
      // B06 (A07 MAJOR-1): a real flight command outside THIS seat's
      // authority must be rejected HONESTLY as NOT AUTHORIZED — calling it
      // "unknown" would lie about the grammar to an operator who typed a
      // genuine telecommand the gateway simply will not accept from them.
      // K3-28: the `?? ''` was dead. String.prototype.split ALWAYS returns at
      // least one element, so `[0]` is a string (possibly empty) and can never
      // be nullish -- the fallback could not be observed by any input.
      const forbidden = notAuthorizedForSeat(raw.trim().split(/\s+/)[0], vocabulary);
      const sugg = parsed.suggestions?.length
        ? ` Closest: ${parsed.suggestions.join(', ')}.`
        : '';
      pushEntry({
        tMs,
        raw,
        outcome: 'REJECT',
        message: forbidden
          ? `NOT AUTHORIZED for this seat — ${forbidden} is instructor-only (server RBAC is authoritative).`
          : `${parsed.error ?? 'Rejected.'}${sugg}`,
      });
      return;
    }
    if (!uplinkAvailable) {
      pushEntry({ tMs, raw, outcome: 'ERR', message: 'Uplink path unavailable — command NOT sent.' });
      return;
    }

    // A07 BLOCKER-1 — honest routing on non-host seats. twinStore's public
    // isHosting() flag (ENH-07 room block) is the physics-authority truth:
    // connected && !hosting means the local twin is a private bystander and
    // a local executeCommand ACK would be a LIE about the room mission.
    // Those uplinks go through the gateway RBAC path (sendTelecommand) and
    // the console only prints OK when the gateway's telecommand_executed
    // broadcast confirms execution (correlation: first matching commandName
    // within GATEWAY_ACK_WINDOW_MS — no nonce exists on the wire; see
    // commandConsoleLogic.GATEWAY_ACK_WINDOW_MS docs).
    const route = decideUplinkRoute({
      roomConnected: isRoomConnected(),
      isHost: twinStore.isHosting(),
      roomId: getJoinedRoomId(),
      gatewayAvailable: typeof sendTelecommand === 'function',
    });
    if (route === 'no-route') {
      pushEntry({
        tMs,
        raw,
        outcome: 'REJECT',
        message: 'FOLLOWING HOST — uplink via room console only.',
      });
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      if (route === 'gateway') {
        const commandName = parsed.command;
        const roomId = getJoinedRoomId();
        if (!roomId) {
          // Room vanished between the route decision and send — same honest
          // rejection, never a bystander ACK.
          pushEntry({
            tMs,
            raw,
            outcome: 'REJECT',
            message: 'FOLLOWING HOST — uplink via room console only.',
          });
          return;
        }
        // AUDIT HIGH-2: record the uplink BEFORE emitting it. The ACK the
        // gateway broadcasts goes to the WHOLE room and carries no nonce, so
        // correlating on commandName alone let a second seat uplinking the
        // same command satisfy OUR wait and print a false OK. The queue holds
        // the exact parameters sent plus this seat's own operatorId when the
        // console can prove one (seatIdForRole) so matchUplinkAck can reject
        // another seat's ACK outright.
        const uplink: PendingUplink = {
          seq: (uplinkSeqRef.current += 1),
          commandName,
          parameters: parsed.params ?? {},
          seatId: seatIdForRole(getRoomRole()),
        };
        inFlightRef.current = [...inFlightRef.current, uplink];
        const result = await new Promise<{ outcome: CommandOutcome; message: string }>((resolve) => {
          let settled = false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          let offEffect: () => void = () => {};
          let offError: () => void = () => {};
          const finish = (r: { outcome: CommandOutcome; message: string }) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            offEffect();
            offError();
            inFlightRef.current = inFlightRef.current.filter((u) => u.seq !== uplink.seq);
            resolve(r);
          };
          // Subscribe BEFORE emitting so an instant host echo cannot race us.
          offEffect = onRemoteEffect((eff) => {
            if (eff.type !== 'command') return;
            if (matchUplinkAck(inFlightRef.current, eff) === null) return;
            finish({
              outcome: 'OK',
              message:
                uplink.seatId === null
                  ? `ROOM ACK — ${eff.by} executed this command (parameters matched; the gateway does not expose this seat's id to it).`
                  : `ROOM ACK — executed by ${eff.by}`,
            });
          });
          offError = onRoomError((err) => {
            // AUDIT HIGH-3: a room error is NOT automatically a rejection of
            // THIS telecommand. classifyRoomError only calls it a gateway
            // rejection when the code is one the telecommand_uplink handler
            // actually emits; a transport fault (AUTH/CONNECT) or another
            // domain's error is reported as a fault with the uplink outcome
            // explicitly UNKNOWN.
            const verdict = classifyRoomError(err);
            finish({ outcome: verdict.outcome, message: verdict.message });
          });
          timer = setTimeout(
            () =>
              finish({
                outcome: 'ERR',
                message: `NO GATEWAY REPORT within ${GATEWAY_ACK_WINDOW_MS / 1000}s — uplink unconfirmed.`,
              }),
            GATEWAY_ACK_WINDOW_MS,
          );
          sendTelecommand(roomId, commandName, uplink.parameters);
        });
        pushEntry({ tMs, raw, outcome: result.outcome, message: result.message });
        // C07: a ROOM-ACK'd uplink visually confirms on the 3D twin.
        emitCommandEcho(commandEchoDetail(result.outcome, commandName, tMs, result.message));
      } else {
        const res = await twinStore.executeCommand(parsed.command, parsed.params ?? {});
        pushEntry({
          tMs,
          raw,
          outcome: res.success ? 'OK' : 'REJECT',
          message: res.message || (res.success ? 'ACK' : 'CMD REJ'),
        });
        // C07: only a twin-confirmed OK echoes — a CMD REJ never flashes.
        emitCommandEcho(
          commandEchoDetail(res.success ? 'OK' : 'REJECT', parsed.command, tMs, res.message ?? 'ACK'),
        );
      }
    } catch (e) {
      pushEntry({
        tMs,
        raw,
        outcome: 'ERR',
        message: e instanceof Error ? e.message : 'Execution fault — no ACK received.',
      });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [draft, clock.metSeconds, pushEntry, uplinkAvailable, readOnly, access.label, vocabulary]);

  // A07 MAJOR-5 / NIT-1 — Tab autocomplete as a proper combobox:
  //  * Tab with ZERO matches never preventDefaults: focus escapes the
  //    terminal (previously Tab was trapped even when it did nothing).
  //  * Tab with the list open CYCLES the completions (rotating index)
  //    instead of always re-picking the first entry.
  //  * ArrowUp/Down navigate the open listbox (aria-activedescendant
  //    follows); with the list closed they keep the ↑/↓ history recall.
  /** Replace the draft's first token with `name`, preserving any tail. */
  const completeTo = useCallback(
    (name: string) => {
      const trimmed = draft.trim();
      const token = trimmed.split(/\s+/)[0] ?? '';
      const rest = trimmed.slice(token.length);
      setDraft(`${name}${rest}`);
    },
    [draft],
  );

  const closeCompletions = useCallback(() => {
    setCompletions([]);
    setCompletionIndex(-1);
  }, []);

  const applyCompletion = useCallback(
    (name: string) => {
      completeTo(name);
      closeCompletions();
      inputRef.current?.focus();
    },
    [completeTo, closeCompletions],
  );

  const handleTab = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // Shift+Tab always walks focus backwards — never hijacked.
      if (e.shiftKey) return;
      if (completions.length > 0) {
        // List already open: rotate through the STORED matches (the draft
        // was completed once, re-filtering it would only ever hit one).
        e.preventDefault();
        const next = cycleCompletionIndex(completions.length, completionIndex);
        setCompletionIndex(next);
        const pick = completions[next];
        if (pick) completeTo(pick);
        return;
      }
      const token = draft.trim().split(/\s+/)[0]?.toUpperCase() ?? '';
      const matches = filterCompletions(token, vocabulary);
      if (matches.length === 0) return; // nothing to complete — Tab escapes
      e.preventDefault();
      if (matches.length === 1) {
        applyCompletion(matches[0]!);
        return;
      }
      setCompletions(matches);
      setCompletionIndex(0);
      completeTo(matches[0]!);
      inputRef.current?.focus();
    },
    [draft, completions, completionIndex, completeTo, applyCompletion, vocabulary],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Tab') {
      handleTab(e);
    } else if (e.key === 'Escape') {
      closeCompletions();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (completions.length > 0) {
        // Listbox mode: arrows move the active option (wrapping) and
        // complete the draft to it.
        const next = moveCompletionIndex(
          completions.length,
          completionIndex,
          e.key === 'ArrowUp' ? 'up' : 'down',
        );
        setCompletionIndex(next);
        const pick = completions[next];
        if (pick) completeTo(pick);
        return;
      }
      const nav = historyNav(history, histCursor, e.key === 'ArrowUp' ? 'up' : 'down');
      setHistCursor(nav.cursor);
      setDraft(nav.value);
    }
  };

  const last = log[log.length - 1];
  const statusLine = useMemo(() => {
    if (!last) return 'NO CMD — vocabulary loaded, awaiting operator';
    // A07 MINOR-5: stamp the LAST command with its own T+ capture (the
    // entry's tMs), not the live MET clock — a static "LAST" line that
    // ticks with the wall clock is a lie about when the command flew.
    return `LAST ${last.outcome} — ${last.raw} @ ${formatTplus(last.tMs)}`;
  }, [last]);

  return (
    <section
      data-testid="cmd-console"
      aria-label="Telecommand console"
      className={`mcc-panel flex min-w-0 flex-col gap-3 p-3 sm:p-4 ${className}`}
    >
      {!compact && (
        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-mcc-line pb-3">
          <h3 className="text-base font-semibold text-mcc-text flex items-center gap-2">
            <Terminal className="w-3 h-3 text-mcc-info" aria-hidden="true" />
            Telecommand Console
          </h3>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span
              data-testid="cmd-seat-badge"
              className={`rounded-md px-2 py-1 border text-xs font-semibold normal-case ${
                access.label === 'READ-ONLY' || access.label === 'SEAT PENDING'
                  ? 'border-mcc-caution/50 bg-mcc-caution/10 text-mcc-caution'
                  : access.label === 'SOLO'
                    ? 'border-mcc-line bg-mcc-panel2 text-mcc-dim'
                    : 'border-mcc-nominal/50 bg-mcc-nominal/10 text-mcc-nominal'
              }`}
            >
              {access.label}
            </span>
            <span
              data-testid="cmd-uplink-led"
              className={`rounded-md px-2 py-1 border text-xs font-semibold normal-case ${
                uplinkAvailable
                  ? 'border-mcc-nominal/50 bg-mcc-nominal/10 text-mcc-nominal'
                  : 'border-mcc-critical/50 bg-mcc-critical/10 text-mcc-critical'
              }`}
            >
              {uplinkAvailable ? (busy ? 'UPLINK…' : 'UPLINK RDY') : 'UPLINK N/A'}
            </span>
          </div>
        </header>
      )}

      {!uplinkAvailable && (
        <div
          data-testid="cmd-unavailable-banner"
          role="status"
          className="px-3 py-2 border-s-2 border-mcc-critical bg-mcc-critical/10 text-mcc-critical text-sm flex items-center gap-2"
        >
          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
          Command path unavailable. No uplinks will be sent.
        </div>
      )}

      {/* W6C seat lock — amber, shown in compact tiles too: an observer
          must never see a live input. UX honesty, not security (the
          server's RBAC is authoritative either way). */}
      {readOnly && (
        <div
          data-testid="tcc-readonly-banner"
          role="status"
          className="px-3 py-2 border-s-2 border-mcc-caution bg-mcc-caution/10 text-mcc-caution text-sm flex items-center gap-2"
        >
          <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
          {access.label === 'SEAT PENDING'
            ? 'SEAT PENDING — verifying…'
            : 'Observer seat. Uplink locked by server permissions.'}
        </div>
      )}

      {/* Scrollback log — color-coded OK / REJECT / ERR over dim echoes */}
      <div
        ref={logRef}
        data-testid="cmd-log"
        role="log"
        tabIndex={0}
        aria-label="Command log"
        className="mcc-inset overflow-auto flex-1 min-h-0 min-w-0 px-3 py-2 flex flex-col divide-y divide-mcc-line/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-info"
      >
        {log.length === 0 && (
          <p className="text-sm text-mcc-dim py-3">
            Console clear. Type a flight command; Tab completes it and ↑/↓ recall earlier commands.
          </p>
        )}
        {log.map((e) => (
          // Stable identity: monotonic entry id only. The pre-fix key
          // `${e.tMs}-${e.outcome}-${e.raw}-${i}` mixed in the array INDEX, so
          // front-trimming (ring buffer in appendLog) re-keyed EVERY surviving
          // row on each trim, destroying text selection / scroll position
          // (K3R-25). The monotonic id is minted at pushEntry and never
          // renumbers.
          <div
            key={e.id}
            data-testid="cmd-line"
            className="py-2 font-mono text-xs leading-relaxed"
          >
            <span className="text-mcc-dim tabular-nums">[{formatTplus(e.tMs)}]</span>{' '}
            <span className="text-mcc-dim">&gt;</span>{' '}
            <span className="text-mcc-text break-all">{e.raw}</span>{' '}
            <span className={`${OUTCOME_CLASS[e.outcome]} font-bold break-words`}>| {e.message}</span>
          </div>
        ))}
      </div>

      {/* Vocabulary chips — the closed grammar, visible so the terminal
          never looks like free text (hidden in compact tiles). B06 (A07
          MAJOR-1): the deck renders the SEAT'S allowed set — a trainee
          sees only the two commands the server gate actually permits. */}
      {!compact && (
        <div
          data-testid="cmd-vocab"
          aria-label="Flight command vocabulary"
          className={`flex flex-wrap gap-2 transition-opacity ${readOnly ? 'opacity-40' : ''}`}
        >
          {vocabulary.map((c) => (
            <button
              key={c}
              type="button"
              data-testid={`cmd-chip-${c}`}
              disabled={readOnly}
              onClick={() => {
                setDraft(c);
                setHistCursor(-1);
                inputRef.current?.focus();
              }}
              className="od-control min-w-0 break-all font-mono"
            >
              {c}
            </button>
          ))}
        </div>
      )}

      {/* Input deck with Tab-completion dropdown (ARIA 1.2 combobox:
          aria-expanded / aria-controls / aria-activedescendant, A07 MAJOR-5) */}
      <div className="relative">
        {completions.length > 0 && (
          <div
            id="cmd-completion-list"
            data-testid="cmd-completions"
            role="listbox"
            aria-label="Command completions"
            className="absolute bottom-full left-0 mb-2 z-10 flex max-w-full flex-col gap-1 rounded-lg p-1 border border-mcc-line-strong bg-mcc-panel2 shadow-lg max-h-40 overflow-auto"
          >
            {completions.map((c, i) => (
              <button
                key={c}
                id={`cmd-opt-${c}`}
                type="button"
                role="option"
                aria-selected={i === completionIndex}
                data-testid={`cmd-complete-${c}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyCompletion(c);
                }}
                /* K3R-26: this listbox is driven by aria-activedescendant — DOM
                   focus stays on the input, which owns Tab (complete), Arrow
                   (move active option) and Escape (dismiss). A natively focusable
                   <button role="option"> mixed the two models: Tab walked INTO the
                   list, taking focus off the input while the input still claimed
                   aria-activedescendant, so screen readers announced the active
                   option for an element that no longer held focus, and Tab out of
                   the list dumped the operator into the page instead of back to
                   the text field. tabIndex={-1} keeps the mouse path and the
                   role/aria wiring while leaving focus where the combobox
                   contract requires it: on the input. */
                tabIndex={-1}
                className={`rounded-md text-left px-3 py-2 break-all font-mono text-[13px] hover:bg-mcc-info/15 hover:text-mcc-info ${
                  i === completionIndex ? 'bg-mcc-info/15 text-mcc-info' : 'text-mcc-text'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        )}
        <div className="mb-1 text-[13px] font-semibold text-mcc-dim" aria-hidden="true">
          Flight command
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[13px] font-semibold text-mcc-dim select-none" aria-hidden="true">
            TCC&gt;
          </span>
          <input
            ref={inputRef}
            type="text"
            data-testid="cmd-input"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setHistCursor(-1);
              setCompletions([]);
              setCompletionIndex(-1);
            }}
            onKeyDown={handleKeyDown}
            disabled={!uplinkAvailable || busy || readOnly}
            spellCheck={false}
            autoComplete="off"
            aria-label="Telecommand input"
            role="combobox"
            aria-expanded={completions.length > 0}
            aria-haspopup="listbox"
            aria-controls={completions.length > 0 ? 'cmd-completion-list' : undefined}
            aria-activedescendant={
              completions.length > 0 && completionIndex >= 0 && completions[completionIndex]
                ? `cmd-opt-${completions[completionIndex]}`
                : undefined
            }
            aria-autocomplete="list"
            placeholder={
              readOnly
                ? access.label === 'SEAT PENDING'
                  ? 'Verifying seat…'
                  : 'Observer seat — uplink locked'
                : busy
                  ? 'Awaiting ACK…'
                  : 'ADCS_ENTER_SAFE_HOLD · EPS_ISOLATE_BATTERY_CELL cell=2'
            }
            /* A07 MINOR-4: placeholder at full-opacity text-mcc-dim (the
               /60 alpha dropped it below readable contrast on mcc-void). */
            className="flex-1 min-w-0 rounded-md px-3 py-2 border border-mcc-line-strong bg-mcc-void font-mono text-mcc-text text-[13px] placeholder:text-mcc-dim focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-info disabled:opacity-60"
          />
        </div>
      </div>

      {/* Status line: last command + T+ mission stamp */}
      <div
        data-testid="cmd-status"
        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-mcc-line pt-2 text-[13px] text-mcc-dim"
      >
        <span className="min-w-0 break-all font-mono text-xs">{statusLine}</span>
        <span className="shrink-0 font-mono text-base tabular-nums text-mcc-text">{clock.metDisplay}</span>
      </div>
    </section>
  );
};

export default CommandConsole;
