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
 *    GATEWAY_ACK_WINDOW_MS (commandName correlation — no nonce on the wire;
 *    see commandConsoleLogic). If the gateway path is unusable the console
 *    REJECTs honestly: "FOLLOWING HOST — uplink via room console only."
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
import {
  appendLog,
  commandEchoDetail,
  consoleAccess,
  cycleCompletionIndex,
  decideUplinkRoute,
  emitCommandEcho,
  filterCompletions,
  formatTplus,
  GATEWAY_ACK_WINDOW_MS,
  historyNav,
  isCommandEffect,
  moveCompletionIndex,
  notAuthorizedForSeat,
  parseCommand,
  type CommandLogEntry,
  type CommandOutcome,
} from './commandConsoleLogic';

export interface CommandConsoleProps {
  /** Optional wrapper classes (placement is the integrator's call). */
  className?: string;
  /** Window-sized tile: log + input only. */
  compact?: boolean;
}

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
    setLog((prev) => appendLog(prev, entry));
  }, []);

  const submit = useCallback(async () => {
    const raw = draft.trim();
    if (!raw || busyRef.current) return;
    const tMs = Math.round(clock.metSeconds * 1000);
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
    setHistory((h) => (h[h.length - 1] === raw ? h : [...h, raw]));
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
      const forbidden = notAuthorizedForSeat(raw.trim().split(/\s+/)[0] ?? '', vocabulary);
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
            resolve(r);
          };
          // Subscribe BEFORE emitting so an instant host echo cannot race us.
          offEffect = onRemoteEffect((eff) => {
            if (eff.type === 'command' && isCommandEffect(eff, commandName)) {
              finish({ outcome: 'OK', message: `ROOM ACK — executed by ${eff.by}` });
            }
          });
          offError = onRoomError((err) =>
            finish({
              outcome: 'REJECT',
              message: `GATEWAY REJ — ${err.message ?? err.code ?? 'uplink rejected'}`,
            }),
          );
          timer = setTimeout(
            () =>
              finish({
                outcome: 'ERR',
                message: `NO GATEWAY REPORT within ${GATEWAY_ACK_WINDOW_MS / 1000}s — uplink unconfirmed.`,
              }),
            GATEWAY_ACK_WINDOW_MS,
          );
          sendTelecommand(roomId, commandName, parsed.params ?? {});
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
      className={`flex flex-col gap-1.5 p-2 rounded-lg border border-mcc-line bg-mcc-panel font-mono ${className}`}
    >
      {!compact && (
        <header className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-bold tracking-widest text-mcc-text uppercase flex items-center gap-1.5">
            <Terminal className="w-3 h-3 text-mcc-info" aria-hidden="true" />
            Telecommand Console
          </h3>
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              data-testid="cmd-seat-badge"
              className={`px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-widest ${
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
              className={`px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-widest ${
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
          className="px-2 py-1 rounded border border-mcc-critical bg-mcc-critical/10 text-mcc-critical text-[9px] font-bold tracking-widest flex items-center gap-1.5"
        >
          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
          EXECUTE COMMAND PATH UNAVAILABLE — UPLINKS WILL NOT BE SENT
        </div>
      )}

      {/* W6C seat lock — amber, shown in compact tiles too: an observer
          must never see a live input. UX honesty, not security (the
          server's RBAC is authoritative either way). */}
      {readOnly && (
        <div
          data-testid="tcc-readonly-banner"
          role="status"
          className="px-2 py-1 rounded border border-mcc-caution bg-mcc-caution/10 text-mcc-caution text-[9px] font-bold tracking-widest flex items-center gap-1.5"
        >
          <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
          {access.label === 'SEAT PENDING'
            ? 'SEAT PENDING — verifying…'
            : 'SEAT: OBSERVER — UPLINK LOCKED (server RBAC is authoritative)'}
        </div>
      )}

      {/* Scrollback log — color-coded OK / REJECT / ERR over dim echoes */}
      <div
        ref={logRef}
        data-testid="cmd-log"
        role="log"
        aria-label="Command log"
        className="mcc-inset rounded overflow-y-auto flex-1 min-h-0 px-1.5 py-1 flex flex-col gap-0.5 bg-mcc-void"
      >
        {log.length === 0 && (
          /* A07 MINOR-3: slate-400 (#94a3b8) instead of text-mcc-dim —
             9px italic hint text needs the extra contrast on mcc-void. */
          <p className="text-[9px] text-slate-400 italic px-0.5">
            Console clear — type a flight command (TAB completes, ↑/↓ recall).
          </p>
        )}
        {log.map((e, i) => (
          <div key={`${e.tMs}-${i}`} data-testid="cmd-line" className="text-[10px] leading-snug px-0.5 py-0.5 rounded">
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
          className={`flex gap-1 overflow-x-auto pb-0.5 transition-opacity ${readOnly ? 'opacity-40' : ''}`}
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
              className="shrink-0 px-1.5 py-0.5 rounded border border-mcc-line bg-mcc-panel2 text-[8px] font-bold tracking-wider text-mcc-dim hover:text-mcc-info hover:border-mcc-info/50 transition-colors disabled:cursor-not-allowed disabled:hover:text-mcc-dim disabled:hover:border-mcc-line"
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
            className="absolute bottom-full left-0 mb-1 z-10 flex flex-col gap-0.5 p-1 rounded border border-mcc-info/40 bg-mcc-panel2 shadow-lg max-h-32 overflow-y-auto"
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
                onKeyDown={(e) => {
                  // Options are keyboard-actionable when focus reaches them
                  // (A07 MAJOR-5): Enter/Space apply, Tab is left to the
                  // browser so focus can keep moving.
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    applyCompletion(c);
                  }
                }}
                className={`text-left px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider hover:bg-mcc-info/15 hover:text-mcc-info ${
                  i === completionIndex ? 'bg-mcc-info/15 text-mcc-info' : 'text-mcc-text'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-bold text-mcc-nominal select-none" aria-hidden="true">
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
            className="flex-1 min-w-0 px-2 py-1.5 rounded border border-mcc-line bg-mcc-void text-mcc-text text-[11px] placeholder:text-mcc-dim focus:outline-none focus:border-mcc-info/60 disabled:opacity-60"
          />
        </div>
      </div>

      {/* Status line: last command + T+ mission stamp */}
      {/* A07 MINOR-3: slate-400 for the 8px status readout (mcc-dim failed
          contrast at this size). */}
      <div
        data-testid="cmd-status"
        className="mcc-readout flex items-center justify-between text-[8px] tracking-wider text-slate-400 px-0.5"
      >
        <span className="truncate min-w-0">{statusLine}</span>
        <span className="shrink-0 tabular-nums text-mcc-info">{clock.metDisplay}</span>
      </div>
    </section>
  );
};

export default CommandConsole;
