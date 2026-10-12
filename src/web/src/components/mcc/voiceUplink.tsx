/**
 * APPS-42 / W65: the WebXR voice-command EXECUTION path.
 *
 * `webxrManager` recognizes a spoken command (via `matchCommandPhrase` over the
 * single-sourced `VOICE_COMMAND_PHRASES`) and fires `onCommand`. The 3D viewer
 * maps that to the canonical `orbitdeck-voice-command` DOM event — payload the
 * OBJECT `{ command }`, not a bare string — and mounts
 * `<VoiceCommandExecutor/>`, which is the listener that actually RUNS the
 * command through the SAME gated uplink path the telecommand console uses
 * (consoleAccess → parseCommand → decideUplinkRoute → twinStore.executeCommand
 * / gateway). The success/failure toast is emitted HERE, after real execution
 * resolves — the pre-fix code toasted "success" in webxrManager BEFORE
 * onCommand ever fired, so the toast was green while nothing had executed.
 *
 * The executor deliberately does NOT live in `CommandEchoLayer`: that layer's
 * pinned negative test (CommandEchoLayer.test.tsx:285-294) dispatches
 * `{ detail: { command: 'X' } }` on 'orbitdeck-voice-command' and asserts the
 * echo pool stays INERT. An executor co-located there would break that pin —
 * the voice path executes commands; the echo layer only flashes confirmed
 * uplinks, and it reacts to a DIFFERENT event name ('orbitdeck-command-echo').
 */
import React, { useEffect } from 'react';
import { twinStore } from '../../state/twinStore';
import {
  getJoinedRoomId,
  getRoomRole,
  isRoomConnected,
  onRemoteEffect,
  onRoomError,
  sendTelecommand,
} from '../../services/socketService';
import {
  classifyRoomError,
  commandEchoDetail,
  consoleAccess,
  decideUplinkRoute,
  emitCommandEcho,
  GATEWAY_ACK_WINDOW_MS,
  matchUplinkAck,
  parseCommand,
  seatIdForRole,
  type CommandOutcome,
} from './commandConsoleLogic';
import { showToast } from '../../utils/toast';

/** Canonical DOM event name for a recognized voice uplink (viewer dispatch +
 *  this executor's listener must agree on it). */
export const VOICE_COMMAND_EVENT = 'orbitdeck-voice-command';

/** The canonical payload: an OBJECT `{ command }` — matches the
 *  CommandEchoLayer shape guard and the pinned test, never a bare string. */
export interface VoiceCommandDetail {
  command: string;
}

export interface VoiceUplinkResult {
  outcome: CommandOutcome;
  message: string;
}

/**
 * Run a recognized voice command through the console's gated uplink path.
 *
 * Mirrors `CommandConsole.submit`: seat access gate → vocabulary parse →
 * local / gateway / no-route decision → execution. A REJECT here means the
 * command was NOT executed (seat lock, unknown command, or follower seat with
 * no gateway) — the caller must not toast a success. The gateway branch
 * replicates the console's in-flight ACK correlation (matchUplinkAck against
 * the exact parameters sent + this seat's operatorId, GATEWAY_ACK_WINDOW_MS
 * window) so a voice uplink on a follower seat prints OK only when the room
 * actually executed it.
 */
export async function executeVoiceUplink(command: string): Promise<VoiceUplinkResult> {
  const roomConnected = isRoomConnected();
  const role = roomConnected ? getRoomRole() : null;

  // Seat gate — the same fail-closed access the console applies. An
  // observer / SEAT-PENDING seat can never uplink, voice or otherwise.
  const access = consoleAccess(role, roomConnected);
  if (!access.canUplink) {
    return {
      outcome: 'REJECT',
      message:
        access.label === 'SEAT PENDING'
          ? 'SEAT PENDING — uplink locked until the gateway asserts this seat.'
          : 'SEAT LOCKED — READ-ONLY (server RBAC is authoritative).',
    };
  }

  // Vocabulary gate — the command must be a real flight command WITHIN this
  // seat's allowed set (a trainee cannot voice a command the server rejects).
  const parsed = parseCommand(command, access.allowedCommands);
  if (!parsed.ok || !parsed.command) {
    return { outcome: 'REJECT', message: parsed.error ?? 'Rejected.' };
  }

  const route = decideUplinkRoute({
    roomConnected,
    isHost: twinStore.isHosting(),
    roomId: getJoinedRoomId(),
    gatewayAvailable: typeof sendTelecommand === 'function',
  });
  if (route === 'no-route') {
    // Follower seat without a usable gateway: a local executeCommand here
    // would mutate a private bystander twin and print a LIE. Reject honestly.
    return { outcome: 'REJECT', message: 'FOLLOWING HOST — uplink via room console only.' };
  }

  const commandName = parsed.command!;
  const parameters = parsed.params ?? {};

  if (route === 'gateway') {
    const roomId = getJoinedRoomId();
    if (!roomId) {
      return { outcome: 'REJECT', message: 'FOLLOWING HOST — uplink via room console only.' };
    }
    const seatId = seatIdForRole(role);
    const uplink = {
      seq: 1,
      commandName,
      parameters,
      seatId,
    };
    const inFlight = [uplink];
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
        if (eff.type !== 'command') return;
        if (matchUplinkAck(inFlight, eff) === null) return;
        finish({
          outcome: 'OK',
          message:
            uplink.seatId === null
              ? `ROOM ACK — ${eff.by} executed this command.`
              : `ROOM ACK — executed by ${eff.by}`,
        });
      });
      offError = onRoomError((err) => {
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
      sendTelecommand(roomId, commandName, parameters);
    });
    // A ROOM-ACK'd uplink visually confirms on the 3D twin, exactly as the
    // console does for a gateway-confirmed uplink.
    emitCommandEcho(commandEchoDetail(result.outcome, commandName, 0, result.message));
    return result;
  }

  // route === 'local' — this seat is the physics authority (SOLO or room host).
  try {
    const res = await twinStore.executeCommand(commandName, parameters);
    const outcome: CommandOutcome = res.success ? 'OK' : 'REJECT';
    const message = res.message || (res.success ? 'ACK' : 'CMD REJ');
    // A local-confirmed OK echoes on the 3D twin; a CMD REJ never flashes.
    emitCommandEcho(commandEchoDetail(outcome, commandName, 0, message));
    return { outcome, message };
  } catch (e) {
    return {
      outcome: 'ERR',
      message: e instanceof Error ? e.message : 'Execution fault — no ACK received.',
    };
  }
}

/**
 * Mounted by the 3D viewer; listens for the canonical voice-command event and
 * runs each command through {@link executeVoiceUplink}, then toasts the REAL
 * outcome (success only after a confirmed OK). Renders nothing — it is a pure
 * DOM-event → execution bridge, deliberately separate from `CommandEchoLayer`
 * (see the file header).
 *
 * Malformed events (missing detail, non-string/empty command) are ignored —
 * no command reaches the twin and no toast fires, matching the "degrades
 * safely, never actuates on a phrase nobody meant" contract of the voice path.
 */
export const VoiceCommandExecutor: React.FC = () => {
  useEffect(() => {
    const onVoiceCommand = (e: Event) => {
      const detail = (e as CustomEvent<VoiceCommandDetail>).detail;
      if (!detail || typeof detail.command !== 'string' || !detail.command) return;
      const command = detail.command;
      // Fire-and-forget: the async uplink settles on its own; the toast
      // reflects the outcome at the moment it is known — never before.
      void executeVoiceUplink(command).then((r) => {
        showToast(
          `Voice APPS-42: ${command} — ${r.message}`,
          r.outcome === 'OK' ? 'success' : r.outcome === 'REJECT' ? 'warning' : 'error',
        );
      });
    };
    document.addEventListener(VOICE_COMMAND_EVENT, onVoiceCommand);
    return () => document.removeEventListener(VOICE_COMMAND_EVENT, onVoiceCommand);
  }, []);
  return null;
};
