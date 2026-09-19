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
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Lock, Terminal } from 'lucide-react';
import { FLIGHT_COMMANDS } from '@shared/commandVocabulary';
import { twinStore } from '../../state/twinStore';
import {
  getRoomRole,
  isRoomConnected,
  onRoomConnectionChange,
  onSessionState,
} from '../../services/socketService';
import { useMissionClock } from '../../hooks/useMissionClock';
import {
  appendLog,
  consoleAccess,
  formatTplus,
  historyNav,
  parseCommand,
  type CommandLogEntry,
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
  const [roomRole, setRoomRole] = useState<string | null>(() =>
    isRoomConnected() ? getRoomRole() : null,
  );
  useEffect(() => {
    const read = () => setRoomRole(isRoomConnected() ? getRoomRole() : null);
    const offConnection = onRoomConnectionChange(read);
    const offSession = onSessionState(read);
    read(); // mount-time truth (covers room joined before this tile mounted)
    return () => {
      offConnection();
      offSession();
    };
  }, []);
  const access = consoleAccess(roomRole);
  const readOnly = !access.canUplink;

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
        message: 'SEAT LOCKED — READ-ONLY (server RBAC is authoritative).',
      });
      return;
    }
    // Grammar history: every non-empty line the operator sent is recallable,
    // accepted or not — TCC history logs attempts, not just successes.
    setHistory((h) => (h[h.length - 1] === raw ? h : [...h, raw]));
    setHistCursor(-1);
    setDraft('');
    setCompletions([]);

    const parsed = parseCommand(raw, FLIGHT_COMMANDS);
    if (!parsed.ok || !parsed.command) {
      const sugg = parsed.suggestions?.length
        ? ` Closest: ${parsed.suggestions.join(', ')}.`
        : '';
      pushEntry({ tMs, raw, outcome: 'REJECT', message: `${parsed.error ?? 'Rejected.'}${sugg}` });
      return;
    }
    if (!uplinkAvailable) {
      pushEntry({ tMs, raw, outcome: 'ERR', message: 'Uplink path unavailable — command NOT sent.' });
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await twinStore.executeCommand(parsed.command, parsed.params ?? {});
      pushEntry({
        tMs,
        raw,
        outcome: res.success ? 'OK' : 'REJECT',
        message: res.message || (res.success ? 'ACK' : 'CMD REJ'),
      });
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
  }, [draft, clock.metSeconds, pushEntry, uplinkAvailable, readOnly]);

  // Tab autocomplete: prefix-filter the vocabulary on the first token.
  const handleTab = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      e.preventDefault();
      const token = draft.trim().split(/\s+/)[0]?.toUpperCase() ?? '';
      const matches = FLIGHT_COMMANDS.filter((c) => c.startsWith(token));
      if (matches.length === 0) {
        setCompletions([]);
        return;
      }
      if (matches.length === 1 || completions.length > 0) {
        // Single hit (or the list is already up): complete with the first pick.
        const pick = matches.length === 1 ? matches[0]! : completions[0]!;
        const rest = draft.trim().slice(token.length);
        setDraft(`${pick}${rest}`);
        setCompletions([]);
        inputRef.current?.focus();
      } else {
        setCompletions([...matches]);
      }
    },
    [draft, completions],
  );

  const applyCompletion = useCallback(
    (name: string) => {
      const token = draft.trim().split(/\s+/)[0]?.toUpperCase() ?? '';
      const rest = draft.trim().slice(token.length);
      setDraft(`${name}${rest}`);
      setCompletions([]);
      inputRef.current?.focus();
    },
    [draft],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Tab') {
      handleTab(e);
    } else if (e.key === 'Escape') {
      setCompletions([]);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const nav = historyNav(history, histCursor, 'up');
      setHistCursor(nav.cursor);
      setDraft(nav.value);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nav = historyNav(history, histCursor, 'down');
      setHistCursor(nav.cursor);
      setDraft(nav.value);
    }
  };

  const last = log[log.length - 1];
  const statusLine = useMemo(() => {
    if (!last) return 'NO CMD — vocabulary loaded, awaiting operator';
    return `LAST ${last.outcome} — ${last.raw} @ ${clock.metDisplay}`;
  }, [last, clock.metDisplay]);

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
                access.label === 'READ-ONLY'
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
          SEAT: OBSERVER — UPLINK LOCKED (server RBAC is authoritative)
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
          <p className="text-[9px] text-mcc-dim italic px-0.5">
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
          never looks like free text (hidden in compact tiles) */}
      {!compact && (
        <div
          data-testid="cmd-vocab"
          aria-label="Flight command vocabulary"
          className={`flex gap-1 overflow-x-auto pb-0.5 transition-opacity ${readOnly ? 'opacity-40' : ''}`}
        >
          {FLIGHT_COMMANDS.map((c) => (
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

      {/* Input deck with Tab-completion dropdown */}
      <div className="relative">
        {completions.length > 0 && (
          <div
            data-testid="cmd-completions"
            role="listbox"
            aria-label="Command completions"
            className="absolute bottom-full left-0 mb-1 z-10 flex flex-col gap-0.5 p-1 rounded border border-mcc-info/40 bg-mcc-panel2 shadow-lg max-h-32 overflow-y-auto"
          >
            {completions.map((c) => (
              <button
                key={c}
                type="button"
                role="option"
                aria-selected={false}
                data-testid={`cmd-complete-${c}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyCompletion(c);
                }}
                className="text-left px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider text-mcc-text hover:bg-mcc-info/15 hover:text-mcc-info"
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
            }}
            onKeyDown={handleKeyDown}
            disabled={!uplinkAvailable || busy || readOnly}
            spellCheck={false}
            autoComplete="off"
            aria-label="Telecommand input"
            placeholder={
              readOnly
                ? 'Observer seat — uplink locked'
                : busy
                  ? 'Awaiting ACK…'
                  : 'ADCS_ENTER_SAFE_HOLD · EPS_ISOLATE_BATTERY_CELL cell=2'
            }
            className="flex-1 min-w-0 px-2 py-1.5 rounded border border-mcc-line bg-mcc-void text-mcc-text text-[11px] placeholder:text-mcc-dim/60 focus:outline-none focus:border-mcc-info/60 disabled:opacity-60"
          />
        </div>
      </div>

      {/* Status line: last command + T+ mission stamp */}
      <div
        data-testid="cmd-status"
        className="mcc-readout flex items-center justify-between text-[8px] tracking-wider text-mcc-dim px-0.5"
      >
        <span className="truncate min-w-0">{statusLine}</span>
        <span className="shrink-0 tabular-nums text-mcc-info">{clock.metDisplay}</span>
      </div>
    </section>
  );
};

export default CommandConsole;
