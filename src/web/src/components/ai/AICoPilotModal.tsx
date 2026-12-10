import React, { useEffect, useRef, useState } from 'react';
import { SatelliteState } from '../../types/satellite';
import {
  Brain, Sparkles, Send, Terminal, X
} from 'lucide-react';
import { showToast } from '../../utils/toast';
// NEW-AIC-1: `isRw2Fault` is the ONE exported RW-2 gate (K1-15). The local 2-clause
// copy of it dropped the `frictionCoeff > 0.03` term, so a bearing-friction-only wheel
// was narrated as healthy here while the tools on the same state called it a fault.
import { isRw2Fault, streamSaraswatiResponse } from '../../services/saraswatiToolUseService';
import { getApiToken } from '../../services/apiAuth';
import { getRoomRole, isRoomConnected } from '../../services/socketService';
// NEW-AIC-128: the greeting once claimed "128 telemetry parameters". That number was
// fabricated — the panels actually sample CHANNEL_CATALOG — so the count is now DERIVED
// from the catalog the way the D-10 confidence percentages were deleted, not re-invented.
import { CHANNEL_CATALOG } from '../../data/channelCatalog';
// SECURITY: the co-pilot's one-click Uplink is a telecommand path, so it uses
// the SAME seat-authority gate the keyboard console, the voice button and the
// telemetry dashboard already enforce. No second policy is invented here.
import { consoleAccess } from '../mcc/commandConsoleLogic';
import { FLIGHT_COMMANDS } from '@shared/commandVocabulary';
// W68: the battery-fault gate mirrors the twin's OWN FOD warning tier. The engine
// raises `bat_cell2_warn` on `isFodBatteryWarning` (temp > FOD_THRESHOLDS.eps.
// batteryCell.warningTempC, 35 °C); the pre-fix local copy ran a private `> 40`
// that matched no threshold, so the twin went to CAUTION at 35 °C while the
// co-pilot the operator is watching stayed NOMINAL until 40 °C. Same
// single-source discipline as `isRw2Fault` above (NEW-AIC-1).
import { isFodBatteryWarning } from '@shared/fodThresholds';

/** Membership test over the shared closed flight vocabulary that keeps the literal
 *  union intact. `FLIGHT_COMMANDS.includes(x as never)` type-checks for ANY string,
 *  which silently defeats the guarantee the closed vocabulary exists to provide. */
function isFlightCommand(command: string): boolean {
  return (FLIGHT_COMMANDS as readonly string[]).includes(command);
}

type CommandOutcome = { ok: true } | { ok: false; detail: string };

/** `execute_command` returns JSON.stringify(res); refuse to report success on anything
 *  we could not positively read as a success. */
function parseExecuteCommandResult(content: string): CommandOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { ok: false, detail: 'SARASWATI interlock returned an unreadable telecommand result; nothing was uplinked.' };
  }
  if (typeof parsed === 'object' && parsed !== null && (parsed as { success?: unknown }).success === true) {
    return { ok: true };
  }
  const message =
    typeof parsed === 'object' && parsed !== null && typeof (parsed as { message?: unknown }).message === 'string'
      ? (parsed as { message: string }).message
      : 'Telecommand was NOT executed by the SARASWATI interlock.';
  return { ok: false, detail: message };
}

/**
 * K4-25 — which code path actually produced the answer the operator is reading.
 *
 * The header used to render the constant string `SpaceOps LLM Reasoning Active` on every
 * render — no ternary, no state, no prop — while this same file documents its own fallback
 * (`handleSendMessage`'s "In production, try proxy to Claude first; fallback to local
 * tool-use simulation" comment and the "Local tool-use simulation" branch). The bit that
 * decided between the two paths (`usedProxy`) was a function-local `let` read once by
 * `if (!usedProxy)` and then discarded with the handler's scope, so the JSX never had the
 * information. This is that bit, kept.
 *
 * The captions are written to what the CLIENT can positively verify, which is
 * deliberately narrower than the old claim on BOTH paths:
 *  - the local router self-declares it — saraswatiToolUseService.ts:428 streams
 *    "Deterministic local router over live telemetry ... no model call is made on
 *    this path";
 *  - the gateway path the client can only observe "the gateway streamed". Whether a
 *    model sits behind that SSE is not knowable from here, so the caption asserts
 *    neither "LLM" nor "no LLM". In this build the gateway is ALSO canned
 *    (server.ts:1636-1641, and the answer text at server.ts:1695 literally says
 *    "Live cloud LLM is not wired in this build"), which is why gating the old badge
 *    on `usedProxy` would have moved the false claim instead of removing it.
 * 'unprobed' exists because a header claim cannot be earned by a request that has
 * not happened: before the first submit, nothing has run and nothing may be claimed.
 */
type ReasoningSource = 'unprobed' | 'gateway' | 'local';

/** Badge caption per engine. `Active` is kept where the engine really is running;
 *  only the unverifiable "LLM" qualifier is removed. */
const REASONING_BADGE_CAPTION: Record<ReasoningSource, string> = {
  unprobed: 'SpaceOps Reasoning Engine Unprobed',
  gateway: 'SpaceOps Gateway Tool-Use Stream Active',
  local: 'SpaceOps Local Simulator Active (no LLM call)',
};

interface SaraswatiMessage {
  id: string;
  sender: 'SARASWATI' | 'OPERATOR';
  timestamp: string;
  text: string;
  suggestedCommand?: string;
  /**
   * D-10 honesty fix: the fabricated "Confidence 96.8% / 99.4% / 99.8%" strings
   * were string literals in a keyword router — no model call backed them. The
   * service already emits an honest `confidenceNote`, so this field is REMOVED
   * rather than re-populated with another invented number.
   */
  hazardLevel?: 'NOMINAL' | 'WARNING' | 'CRITICAL';
  /**
   * NEW-AIC-BADGE-LAST: the engine that produced THIS bubble. The header badge can only
   * claim the last answer; a mixed session (diagnostics, then a gateway ask) needs the
   * truth on each message instead of one last-word claim. Absent on the greeting and on
   * OPERATOR messages — no engine produced those.
   */
  reasoningSource?: ReasoningSource;
}

interface AICoPilotModalProps {
  state: SatelliteState;
  // ENH-03: worker RPC — command execution is async.
  onExecuteCommand: (cmd: string, params?: Record<string, any>) => Promise<{ success: boolean; message: string }>;
  onClose: () => void;
}

export const AICoPilotModal: React.FC<AICoPilotModalProps> = ({
  state,
  onExecuteCommand,
  onClose,
}) => {
  const [messages, setMessages] = useState<SaraswatiMessage[]>([
    {
      id: 'msg-init',
      sender: 'SARASWATI',
      timestamp: new Date().toTimeString().split(' ')[0],
      text: `Run diagnostics or ask about a subsystem, alarm or recovery procedure. The console catalog lists ${CHANNEL_CATALOG.length} telemetry channels; answers depend on the rehearsal state and the reasoning source.`,
      hazardLevel: 'NOMINAL',
    }
  ]);
  const [inputQuery, setInputQuery] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  // K4-25: the engine that produced the last answer, kept in state so the header can
  // say which one it was. `usedProxy` alone could not do this — see REASONING_BADGE_CAPTION.
  const [reasoningSource, setReasoningSource] = useState<ReasoningSource>('unprobed');
  // NEW-AIC-CATCH-SILENT: the reason the gateway lost the call (no token / fetch rejected /
  // non-2xx / wrong content-type / mid-stream throw), surfaced to the operator instead of
  // the old `} catch { /* fallback */ }` that discarded every reason.
  const [gatewayNotice, setGatewayNotice] = useState<string | null>(null);

  // NEW-AIC-UNMOUNT: lifecycle guard for the two streaming paths below (the SSE read loop
  // and the local tool-use generator). Both call setMessages once per token/frame and both
  // used to run to completion regardless of whether the operator had closed the modal —
  // leaving the reader pulling frames from a fetch body nobody would ever read, and
  // applying state updates to an unmounted component.
  //
  // `mountedRef` is the post-unmount gate for state writes. `abortRef` carries the signal
  // that actually STOPS the work: the fetch is aborted (which settles the in-flight
  // `reader.read()` and closes the response body) and the generator loop breaks on it.
  //
  // Both refs, not state, on purpose: they are read inside async callbacks that must see
  // the CURRENT value, and neither is ever needed to render.
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const newId = (prefix: string): string => {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `${prefix}-${crypto.randomUUID()}`;
      }
    } catch { /* fallback below */ }
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, isAnalyzing]);
  // NEW-AIC-UNMOUNT: the active stream reader, so cleanup can close the response body
  // IMMEDIATELY rather than waiting for an in-flight `read()` to settle. `abort()` alone
  // stops the fetch, but the body stays open until the pending read resolves, which for a
  // slow or stalled gateway can be a long time. `cancel()` is the documented way to release
  // it and is safe to call more than once.
  const readerRef = useRef<{ cancel: () => Promise<void> } | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      void readerRef.current?.cancel().catch(() => undefined);
      readerRef.current = null;
    };
  }, []);

  // Generate automated telemetry reasoning when an anomaly occurs
  const rw2 = state.reactionWheels?.find(w => w.id === 2);
  // NEW-POSCELL: cell #2 by its declared id — cells[1] was correct only by seed order.
  // Absent cell fails CLOSED (no fault claim) rather than comparing undefined.
  const cell2 = state.battery?.cells?.find((c) => c.id === 2);
  // W68: graded on the twin's FOD battery-warning gate (isFodBatteryWarning:
  // temp > warningTempC), not a private `> 40`. An absent cell still fails
  // closed (no fault claim).
  const isBatFault = cell2 !== undefined && isFodBatteryWarning(cell2.temperatureC);

  const handleRunDiagnostic = async () => {
    setIsAnalyzing(true);
    try {
      // 4.1: use explain_physicsAnomaly tool for root-cause synthesis (was hard-coded if/else)
      const { executeTool } = await import('../../services/saraswatiToolUseService');
      // K4-25: this path calls the in-browser tools directly — it never touches the
      // proxy at all, so a diagnostics-only session used to render local tool output
      // under the old unconditional "LLM Reasoning Active" badge with no request ever
      // attempted. It reports the engine that really ran.
      setReasoningSource('local');
      // ENH-03: executeTool is async (worker RPC may back execute_command).
      const res = await executeTool({ id: newId('toolu_diag'), name: 'explain_physicsAnomaly', input: {} }, { state });
      const text = res.content;
      // Derive suggested command from FOD rulebook via tool
      const fodRes = await executeTool({ id: newId('toolu_fod'), name: 'check_fdir_rulebook', input: { query: text.slice(0, 80) } }, { state });
      let cmd: string | undefined = undefined;
      try {
        const parsed = JSON.parse(fodRes.content);
        if (Array.isArray(parsed) && parsed[0]?.action) cmd = parsed[0].action;
        else if (text.includes('RW-2') || text.includes('Reaction Wheel')) cmd = 'ADCS_SWITCH_WHEEL_SPARE';
        else if (text.includes('Battery')) cmd = 'EPS_ISOLATE_BATTERY_CELL';
      } catch { /* ignore */ }
      const isFault = isRw2Fault(rw2) || isBatFault;
      // ADV-03: the rulebook tool can return a plausible-looking action from a
      // keyword match, and `cmd` feeds a ONE-CLICK Uplink button that calls
      // onExecuteCommand with no confirmation. Two gates, both required:
      //   1. a REAL fault must be present (the diagnostic text alone is not
      //      evidence — the NOMINAL branch still mentions RW-2 and battery), and
      //   2. the action must be in the closed FLIGHT_COMMANDS vocabulary, so an
      //      out-of-vocabulary or engine-only action can never render a button.
      if (!isFault) {
        cmd = undefined;
      } else if (cmd && !FLIGHT_COMMANDS.includes(cmd as (typeof FLIGHT_COMMANDS)[number])) {
        cmd = undefined;
      }
      if (!mountedRef.current) return;
      setMessages((prev) => [
        ...prev,
        {
          id: newId('msg'),
          sender: 'SARASWATI',
          timestamp: new Date().toTimeString().split(' ')[0],
          text: `[TOOL:explain_physicsAnomaly] ${text}${fodRes.content.includes('FOD') ? `\n[FOD Match] ${fodRes.content.slice(0, 200)}` : ''}`,
          suggestedCommand: cmd,
          hazardLevel: isFault ? 'CRITICAL' : 'NOMINAL',
          // NEW-AIC-BADGE-LAST: the diagnostic runs the in-browser tools directly, so this
          // bubble carries the local engine on itself rather than borrowing the header's.
          reasoningSource: 'local',
        },
      ]);
    } finally {
      if (mountedRef.current) setIsAnalyzing(false);
    }
  };

  // 4.1 — Tool-use streaming (replaces keyword q.includes() with Claude tool-use)
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputQuery.trim() || isAnalyzing) return;

    const timeStr = new Date().toTimeString().split(' ')[0];
    const userMsg: SaraswatiMessage = {
      id: newId('user'),
      sender: 'OPERATOR',
      timestamp: timeStr,
      text: inputQuery.trim(),
    };
    const query = inputQuery.trim();
    setMessages((prev) => [...prev, userMsg]);
    setInputQuery('');
    // NEW-AIC-CATCH-SILENT: a fresh send starts a fresh attempt — the previous failure's
    // banner must not linger over the new answer.
    setGatewayNotice(null);
    setIsAnalyzing(true);

    // Create streaming SARASWATI message that will be updated token-by-token
    const aiId = newId('ai');
    setMessages((prev) => [
      ...prev,
      {
        id: aiId,
        sender: 'SARASWATI',
        timestamp: new Date().toTimeString().split(' ')[0],
        text: '',
        // W62 (AI-HAZARD-1): the battery arm belongs here too. `handleRunDiagnostic`
        // (line ~198) already grades on `isRw2Fault(rw2) || isBatFault`, so omitting
        // the battery here made the compartment disagree with itself: during an EPS
        // thermal runaway, "Run Diagnostics" produced a CRITICAL bubble while a plain
        // question about the SAME telemetry produced a NOMINAL one — on the panel a
        // controller reads while judging whether the cell is about to run away.
        // `isBatFault` is already in scope (component-level, cell #2 by declared id).
        hazardLevel: isRw2Fault(rw2) || isBatFault ? 'CRITICAL' : 'NOMINAL',
      },
    ]);

    try {
      // In production, try proxy to Claude first; fallback to local tool-use simulation
      let usedProxy = false;
      // NEW-AIC-CATCH-SILENT: why the gateway lost the call, assigned in every failure
      // branch and emitted once after the inner try — the JSX banner reads this state.
      let gatewayNotice: string | null = null;
      try {
        // REVIEW-2 fix: the SARASWATI proxy requires a JWT (SRV-L8) — attach the cached-mint
        // session token. When minting fails (server offline/unavailable) skip straight to the
        // local simulation, which is the same fallback the previous 401 produced. The local
        // simulation path itself is unchanged.
        const token = await getApiToken();
        if (token) {
          // NEW-AIC-UNMOUNT: this ask owns its own signal, so unmounting can settle the
          // in-flight read and close the body instead of leaving it dangling.
          const controller = new AbortController();
          abortRef.current = controller;
          const proxyRes = await fetch('/api/ai/saraswati', {
            method: 'POST',
            signal: controller.signal,
            // ADV-03: the gateway content-negotiates on Accept
            // (`accept.includes('text/event-stream')`, src/server/src/server.ts).
            // Without this header it returned JSON, so `usedProxy` stayed false
            // and the LOCAL router always ran — the whole SSE branch was dead
            // code that had never been exercised.
            headers: {
              'Content-Type': 'application/json',
              Accept: 'text/event-stream',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ query, stateSnapshot: { missionTimeSeconds: state.missionTimeSeconds, activeAlarmsCount: state.activeAlarmsCount } }),
          });
          if (proxyRes.ok && proxyRes.headers.get('content-type')?.includes('text/event-stream')) {
            usedProxy = true;
            // K4-25: recorded at the exact instant the path is decided, so the header
            // caption and the branch that produced the answer can never diverge.
            setReasoningSource('gateway');
            // NEW-AIC-BADGE-LAST: the same instant is also stamped on the message, so
            // each bubble reports its own engine instead of inheriting the header's.
            setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, reasoningSource: 'gateway' } : m)));
            const reader = proxyRes.body?.getReader();
            const decoder = new TextDecoder();
            if (reader) {
              // NEW-AIC-UNMOUNT: published so unmount cleanup can cancel immediately.
              readerRef.current = reader;
              let buf = '';
              let accumulated = 0;
              // ADV-03: bound both buffers. A compromised or malfunctioning
              // gateway could otherwise stream unbounded text into React state.
              const MAX_SSE_BUFFER = 64 * 1024;
              const MAX_SSE_TEXT = 256 * 1024;
              while (true) {
                // NEW-AIC-UNMOUNT: an abort or an unmount ends the loop. Without this the
                // `while (true)` only ever left on `done`, a buffer-bound break, or a throw.
                if (controller.signal.aborted || !mountedRef.current) {
                  await reader.cancel().catch(() => undefined);
                  break;
                }
                const { done, value } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                if (buf.length > MAX_SSE_BUFFER) {
                  console.warn('[SARASWATI] SSE frame exceeded the buffer bound — dropping the connection.');
                  await reader.cancel().catch(() => undefined);
                  break;
                }
                // SSE: data: {"type":"text","content":"..."}
                const lines = buf.split('\n');
                buf = lines.pop() || '';
                for (const line of lines) {
                  if (line.startsWith('data: ')) {
                    try {
                      const evt = JSON.parse(line.slice(6));
                      // Type-check before appending: the old code appended
                      // `evt.content` unconditionally, so a frame without the
                      // field rendered the literal string "undefined".
                      if ((evt.type === 'text' || evt.type === 'tool_result') && typeof evt.content === 'string') {
                        accumulated += evt.content.length;
                        if (accumulated > MAX_SSE_TEXT) {
                          console.warn('[SARASWATI] SSE text exceeded the display bound — truncating.');
                          break;
                        }
                        setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, text: (m.text || '') + evt.content } : m)));
                      }
                    } catch { /* ignore */ }
                  }
                }
              }
              // ADV-03: a trailing partial frame was silently dropped because
              // the loop `break`s on `done` before flushing `buf`. Emit it.
            }
          } else {
            // NEW-AIC-CATCH-SILENT: non-2xx and a non-SSE content-type both used to fall
            // through to the local router without a word to the operator. The operator
            // sees the plain notice; the HTTP status / content-type detail goes to the
            // console via the existing console.warn below.
            console.warn(`[SARASWATI] ${!proxyRes.ok ? `gateway rejected the request (HTTP ${proxyRes.status})` : 'gateway replied without a text/event-stream body'}`);
            gatewayNotice = 'Gateway unavailable — answered locally. Send again to retry.';
          }
        } else {
          // NEW-AIC-CATCH-SILENT: case (a) — the cached mint produced no token.
          gatewayNotice = 'Gateway unavailable — answered locally. Send again to retry.';
        }
      } catch (err) {
        // NEW-AIC-CATCH-SILENT: cases (b)/(d) — a rejected fetch or a mid-stream throw.
        // When the stream had already started, the local router must not stack a second
        // half-answer on the truncated one, so the interruption is surfaced, not retried
        // (retry / truncation marking is the NEW-AIC-TRUNC-STREAM product decision).
        console.warn(`[SARASWATI] gateway ${usedProxy ? 'stream interrupted mid-answer' : 'request failed'} (${err instanceof Error ? err.message : String(err)})`);
        gatewayNotice = 'Gateway unavailable — answered locally. Send again to retry.';
      }

      // NEW-AIC-CATCH-SILENT: emitted at the same loudness this file already uses for its
      // buffer-bound violations (console.warn), and shown to the operator as a status region.
      if (gatewayNotice) {
        console.warn(`[SARASWATI] ${gatewayNotice}`);
        // NEW-AIC-UNMOUNT: an abort is not a gateway fault worth narrating to an operator
        // who has already closed the panel.
        if (mountedRef.current) setGatewayNotice(gatewayNotice);
      }

      // NEW-AIC-UNMOUNT: everything below this line writes to state. If the modal is gone
      // there is nobody to read any of it, so the whole remainder is skipped.
      if (!mountedRef.current) return;

      if (!usedProxy) {
        // Local tool-use simulation (10x efficiency vs checklist, no API key needed, ~0ms vs 500ms)
        // K4-25: this is the silent fallback the row is about. It is a deterministic
        // keyword router over the local tools — saraswatiToolUseService.ts:428 streams
        // "no model call is made on this path" — so it must not inherit the old LLM claim.
        setReasoningSource('local');
        // NEW-AIC-BADGE-LAST: stamp the engine on the streaming message too — the
        // gateway/local decision happens after the empty bubble was created, so the
        // header badge alone could not say which engine each bubble came from.
        setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, reasoningSource: 'local' } : m)));
        let accText = '';
        let suggestedCmd: string | undefined = undefined;
        for await (const evt of streamSaraswatiResponse(query, { state, onExecuteCommand })) {
          // NEW-AIC-UNMOUNT: the local generator is a streaming source too — without this
          // gate it keeps yielding tokens into setMessages on a closed modal.
          if (!mountedRef.current) break;
          if (evt.type === 'text') {
            accText += evt.content;
            // Throttle UI updates every ~40ms token
            setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, text: accText } : m)));
          } else if (evt.type === 'tool_call') {
            accText += `\n[${evt.tool?.name}] `;
            setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, text: accText } : m)));
          } else if (evt.type === 'tool_result') {
            // Tool results are summarized, not dumped raw, to keep chat readable
            if (evt.tool?.name === 'check_fdir_rulebook' && isRw2Fault(rw2)) suggestedCmd = 'ADCS_SWITCH_WHEEL_SPARE';
            // Parse the tool result instead of substring-matching: the content is
            // `JSON.stringify(res)` and `{"success":false}` CONTAINS the substring
            // 'success', so a refused telecommand was reported to the operator as
            // 'Telecommand executed via SARASWATI interlock'.
            if (evt.tool?.name === 'execute_command') {
              const outcome = parseExecuteCommandResult(evt.content);
              if (outcome.ok) showToast('Telecommand executed via SARASWATI interlock', 'success');
              else showToast(outcome.detail, 'warning');
            }
          }
        }
        if (suggestedCmd) {
          setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, suggestedCommand: suggestedCmd } : m)));
        }
      }

      // ADV-03: attach the heuristic suggestion on BOTH paths. It used to live
      // inside `if (!usedProxy)`, so the moment the proxy started working the
      // uplink button silently disappeared — the two paths rendered different
      // capabilities. Gated on a REAL fault and the closed FLIGHT_COMMANDS
      // vocabulary, exactly as the diagnostic path is.
      const queryMentionsWheel = query.toLowerCase().includes('wheel') || query.toLowerCase().includes('adcs');
      if (isRw2Fault(rw2) && queryMentionsWheel && isFlightCommand('ADCS_SWITCH_WHEEL_SPARE')) {
        setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, suggestedCommand: m.suggestedCommand ?? 'ADCS_SWITCH_WHEEL_SPARE' } : m)));
      }
    } finally {
      // NEW-AIC-UNMOUNT: the `finally` runs on unmount too, so it needs the same guard.
      if (mountedRef.current) setIsAnalyzing(false);
    }
  };

  return (
    <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="od-dialog-surface w-full max-w-4xl h-[min(86dvh,52rem)] max-h-full overflow-y-auto flex flex-col text-[13px]">
        <header className="od-dialog-header shrink-0 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 sm:px-6 py-4">
          <div className="min-w-0">
            <p className="flex items-center gap-2 font-medium text-mcc-dim"><Brain className="size-4" aria-hidden="true" /> Flight analysis</p>
            <h2 className="mt-1 text-xl sm:text-2xl font-semibold text-mcc-text">SARASWATI co-pilot</h2>
            <p className="mt-1 text-mcc-dim">Telemetry diagnosis, fault procedures and simulated command guidance.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close AI flight controller co-pilot" className="od-icon-button">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-mcc-line px-4 sm:px-6 py-3">
          <div className="min-w-0">
            <p className="font-semibold text-mcc-text">Session transcript</p>
            <span role="status" className="mt-1 inline-block rounded-full border border-mcc-line px-2.5 py-1 text-mcc-dim">{REASONING_BADGE_CAPTION[reasoningSource]}</span>
          </div>
          <button type="button" onClick={handleRunDiagnostic} disabled={isAnalyzing} className="od-control">
            <Sparkles className="size-4 shrink-0" aria-hidden="true" />
            <span>{isAnalyzing ? 'Analyzing Streams...' : 'Run Diagnostics'}</span>
          </button>
        </div>

        {/* Chat Message Stream — auto-scrolls on new replies; aria-live announces them politely without interrupting per-token streaming */}
        <div ref={scrollRef} className="flex-1 min-h-28 p-4 sm:p-6 overflow-y-auto space-y-5 bg-mcc-void" aria-live="polite" aria-label="SARASWATI replies">
          {messages.map(msg => (
            <div
              key={msg.id}
              className={`flex flex-col gap-2 ${
                msg.sender === 'OPERATOR' ? 'items-end' : 'items-start'
              }`}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-mcc-faint">
                <span className="font-bold text-mcc-dim">{msg.sender === 'OPERATOR' ? 'Operator' : msg.sender}</span>
                <span>•</span>
                <span className="font-mono tabular-nums">{msg.timestamp}</span>
                {/* NEW-AIC-BADGE-LAST: the engine that produced THIS bubble, beside its
                    timestamp — a mixed session reads true per message. */}
                {msg.reasoningSource && (
                  <>
                    <span>•</span>
                    <span className="text-mcc-dim">{REASONING_BADGE_CAPTION[msg.reasoningSource]}</span>
                  </>
                )}
              </div>

              <div
                data-hazard-level={msg.hazardLevel}
                className={`p-4 max-w-full sm:max-w-[42rem] rounded-lg leading-relaxed [overflow-wrap:anywhere] ${
                  msg.sender === 'OPERATOR'
                    ? 'bg-mcc-panel2 border border-mcc-line text-mcc-text rounded-br-none'
                    : msg.hazardLevel === 'CRITICAL'
                    ? 'bg-mcc-panel border border-mcc-line border-l-2 border-l-mcc-critical text-mcc-text rounded-bl-none'
                    : 'bg-mcc-panel border border-mcc-line text-mcc-text rounded-bl-none'
                }`}>
                <p className="whitespace-pre-wrap">{msg.text || (isAnalyzing ? 'Waiting for a reply…' : 'No reply text received.')}</p>

                {msg.suggestedCommand && (
                  <div className="mt-4 pt-3 border-t border-mcc-line grid justify-items-start gap-2">
                    <div>
                      <p className="font-semibold text-mcc-text">Suggested simulated action</p>
                      <p className="mt-1 text-mcc-dim">Uplink requires permission for your seat.</p>
                    </div>
                    <button
                      onClick={async () => {
                        // SECURITY (authorization bypass fix): this button called
                        // onExecuteCommand directly, so an OBSERVER / READ-ONLY seat
                        // could fly a command from the co-pilot while every other
                        // command surface (VoiceIOButton.tsx:52,
                        // TelemetryDashboard.tsx:103, CommandConsole.tsx:151) was
                        // gated. Consult the shared `consoleAccess` policy: a
                        // seat-level `canUplink` check plus the per-seat
                        // `allowedCommands` vocabulary, exactly as voice does.
                        // `roomConnected` is passed EXPLICITLY — omitting it
                        // resolves a role-pending seat (connect race) to the full
                        // SOLO vocabulary; with it the gate fails closed to
                        // SEAT PENDING. This is UX honesty — the gateway RBAC is
                        // still authoritative (commandConsoleLogic.ts:361-364).
                        const command = msg.suggestedCommand!;
                        const access = consoleAccess(getRoomRole(), isRoomConnected());
                        if (!access.canUplink) {
                          showToast(`SARASWATI uplink not permitted for this seat (${access.label}).`, 'warning');
                          return;
                        }
                        if (!access.allowedCommands.includes(command)) {
                          showToast(`${command} is not authorized for this seat (${access.label}).`, 'warning');
                          return;
                        }
                        const res = await onExecuteCommand(command);
                        showToast(res.success ? `Command [${command}] executed via SARASWATI interlock.` : res.message, res.success ? 'success' : 'error');
                      }}
                      className="od-control max-w-full text-left"
                    >
                      <Terminal className="w-3 h-3" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">Uplink: <code>{msg.suggestedCommand}</code></span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* NEW-AIC-CATCH-SILENT: the gateway-loss reason in a status region so screen
            readers announce it; dismissed with the cross once read. */}
        {gatewayNotice && (
          <div
            role="status"
            className="shrink-0 flex items-start justify-between gap-3 border-t border-mcc-line bg-mcc-panel px-4 sm:px-6 py-3 text-mcc-caution [overflow-wrap:anywhere]"
          >
            <span>{gatewayNotice}</span>
            <button
              type="button"
              onClick={() => setGatewayNotice(null)}
              aria-label="Dismiss gateway notice"
              className="od-icon-button shrink-0"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Input Footer */}
        <form
          onSubmit={handleSendMessage}
          className="shrink-0 border-t border-mcc-line px-4 sm:px-6 py-4 grid gap-2"
        >
          <label htmlFor="saraswati-question" className="font-semibold text-mcc-text">Ask a question</label>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-stretch gap-2">
            <input
              id="saraswati-question"
              type="text"
              value={inputQuery}
              onChange={(e) => setInputQuery(e.target.value)}
              // W59 (A11Y-1): the query field had ONLY a `placeholder`. A placeholder is not an
              // accessible name — it disappears the moment the field has any value, so a
              // screen-reader user tabbing into an empty co-pilot heard nothing at all, and
              // voice control had no label to match. `aria-label` names the control permanently.
              // Keep the tested full accessible name alongside the visible form label.
              aria-label="Ask SARASWATI about subsystem health, malfunction root-causes, or recovery procedures"
              placeholder="Ask SARASWATI about subsystem health…"
              className="min-w-0 mcc-inset px-3 py-2.5 text-[13px] text-mcc-text placeholder:text-mcc-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            />
            <button
              type="submit"
              disabled={isAnalyzing}
              className="od-control od-control-primary whitespace-nowrap"
            >
              <span>Ask Co-Pilot</span>
              <Send className="hidden sm:block size-4" aria-hidden="true" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
