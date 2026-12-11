/**
 * ENH-07: multiplayer room modal — the two-seat training session UI.
 *
 * Role model (matches the gateway):
 *  - Instructor (second console): needs the TOKEN_REGISTRATION_SECRET to mint
 *    a privileged token (S-01 — unauthenticated instructor issuance was
 *    CVSS 8.1, so this is deliberate). Opens rooms via POST /api/rooms,
 *    injects faults / uplinks commands through the RBAC-gated server events.
 *  - Trainee: self-minted token (no secret). Joins the room and optionally
 *    HOSTS the physics (founding scenario: trainee console runs the twin,
 *    instructor seat injects and watches).
 *  - Observer: same privileged gating as instructor, mirrors the session.
 *
 * Host-authoritative rule: exactly ONE seat streams host_state (the host);
 * followers render mirrored snapshots through the SAME store ingest path as
 * local physics (single render path — ENH-01). Non-host seats never apply
 * physics locally (single-writer).
 *
 * D-43: dialog chrome (role="dialog", aria-modal, accessible name, focus
 * trap, Escape) comes from the shared <Modal> primitive that ModalSlot wraps
 * around this component — this file owns its visual overlay root only. It
 * previously had NO overlay root and rendered as an in-flow strip at the
 * page bottom instead of a centered dialog.
 *
 * K4-11: the joined chrome is gated on `phase === 'joined'` ALONE — `session` is a
 * gateway projection a joined seat may not hold yet, and the old guard hid every
 * control, LEAVE included, behind it. Only the SESSION card needs `session`.
 *
 * K4-45: closing this window (Escape / route change / unmount) drops the singleton
 * gateway socket and stops hosting/following. That is honest, but it used to be
 * silent, so the unmount path now says so. The proposed "confirm before leaving"
 * gate was deliberately NOT shipped: this file owns no dialog chrome (D-43 above),
 * so it would need a second registry slot, and it would park operators behind a
 * prompt on the most reversible action in the surface.
 *
 * W59: the three control paths below (INJECT / UPLINK / CLEAR ALL FAULTS) reported
 * success by TOAST only, unconditionally, and every one of them bottoms out in
 * `socket?.emit(...)` (socketService.ts:635-650). `socket` is null whenever this
 * seat has no gateway connection — on the very screen an operator reaches for
 * these controls after a link drops. The emit was then a silent no-op and the
 * toast still read "Uplinked inject BATTERY_CELL2_THERMAL_RUNAWAY (RBAC path)."
 *
 * That is the worst failure mode for a training console: an instructor injects a
 * fault, sees a success confirmation, and the trainee's spacecraft never faults —
 * so the trainee is scored against a fault that was never applied. Every send
 * below now routes through `sendToGateway`, which refuses when there is no link
 * and tells the operator so instead of confirming a phantom uplink. That is the
 * same rule the rest of this file already follows for its chrome (K4-11, K4-45:
 * admit ignorance rather than show a definite state).
 */
import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Check, Users, Wifi, WifiOff, MonitorPlay, Eye, LogOut, ShieldAlert, X } from 'lucide-react';
import {
  configureRoomRole,
  createRoom,
  disconnectFromRoom,
  getRoomConnection,
  joinRoom,
  onRoomConnectionChange,
  onRoomError,
  onSessionState,
  sendClearFaults,
  sendHostCommand,
  sendInjectAnomaly,
  sendTelecommand,
} from '../../services/socketService';
import { twinStore } from '../../state/twinStore';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { FLIGHT_COMMANDS, TRAINEE_ALLOWED_COMMANDS } from '@shared/commandVocabulary';
import {
  getActiveFaultSelection,
  getProfileRevision,
  subscribeProfileChanged,
} from '../../data/channelResolver';
import { faultSelectionProblem } from '../../scenarios/faultRouting';
import type { RoomSessionView } from '@shared/roomEvents';
import { showToast } from '../../utils/toast';
import { DialogShell } from '../layout/ModalChrome';

/** Uplinkable commands — single-sourced from the shared flight vocabulary
 *  (the SARASWATI tool enum and the debrief branch editor use the same list). */
const SUPPORTED_COMMANDS = FLIGHT_COMMANDS;

type Phase = 'setup' | 'connected' | 'joined';

interface MultiplayerRoomModalProps {
  /** ModalLayer owns the role and focus when this tool is hosted there. */
  hostedByModal?: boolean;
  onClose: () => void;
}

const ROLES = ['instructor', 'trainee', 'observer'] as const;
type Role = (typeof ROLES)[number];

/** K4-45: what this seat was doing at the moment its window closed. The
 *  unmount notice names the thing that was lost so a disconnect can never
 *  happen invisibly. */
type SeatMode = 'plain' | 'host' | 'follow';

const UNMOUNT_NOTICES: Record<SeatMode, string> = {
  plain: 'Multiplayer room closed — this seat left the room and the gateway link was dropped.',
  host: 'Multiplayer room closed — this seat was HOSTING the twin: hosting stopped and the gateway link was dropped.',
  follow: 'Multiplayer room closed — this seat was FOLLOWING the host twin: follow stopped and the gateway link was dropped.',
};

/**
 * Plain-English next step for each code the gateway (and the client-side
 * socketService transport) can actually put on the room `error` channel —
 * server `socket.emit('error', …)` sites in server.ts / roomAdmission.ts,
 * the entitlement codes joined from @shared/commercial, and socketService's
 * own AUTH / CONNECT transport notices. An unlisted code falls back to a
 * generic sentence; the raw code is never rendered.
 */
const GATEWAY_ERROR_MESSAGES: Record<string, string> = {
  RATE_LIMITED: 'Rate limited — wait a moment, then try again.',
  VALIDATION_ERROR: 'The room details were not accepted. Check the values and try again.',
  AUTH: 'Room authentication failed. Reconnect and try again.',
  CONNECT: 'Could not connect to the room gateway. Check the connection and try again.',
  UNAUTHENTICATED: 'You are not signed in for the room gateway. Reconnect and try again.',
  UNAUTHORIZED: 'Your session token expired or was revoked. Reconnect with a fresh mission token and try again.',
  ROOM_NOT_FOUND: 'That room was not found. Check the room ID and try again.',
  NOT_FOUND: 'That room was not found. Check the room ID and try again.',
  ROOM_HAS_INSTRUCTOR: 'That room already has an instructor. Join as a trainee or observer, or ask the instructor to hand over the seat.',
  HANDOVER_NOT_AUTHORIZED: 'Instructor handover for this room has not been authorized. Ask the room creator to authorize you.',
  JOIN_DENIED: 'Joining that room was refused. Check the room ID and your seat, then try again.',
  NO_INSTRUCTOR: 'That room has no instructor present yet. Ask the instructor to join first, then try again.',
  ROOM_FULL: 'That room is full. Ask the instructor for another room, then try again.',
  ROOM_EXPIRED: 'That room has ended. Create a new room and try again.',
  CAPACITY: 'The room gateway is at capacity. Wait a moment, then try again.',
  FORBIDDEN: 'Your seat is not allowed to do that. Use a seat with the right permission, or ask the instructor.',
  INSTRUCTOR_REQUIRED: 'Only an instructor seat can do that. Switch to the instructor seat and try again.',
  NOT_AUTHORIZED: 'Your seat is not allowed to do that. Use a seat with the right permission, or ask the instructor.',
  NOT_IN_ROOM: 'You are not in that room. Join the room first, then try again.',
  NO_HOST: 'No console is hosting physics in this room yet. A seat needs to enable Host physics first.',
  HOST_TAKEN: 'Another seat is already hosting physics in this room. Follow that host instead.',
  FAULTS_FULL: 'Too many faults are active. Clear faults before injecting another.',
  ROOM_QUOTA: 'Room quota exceeded. Close an unused room or wait before creating another.',
  PACK_QUOTA: 'Pack quota exceeded. Remove an unused pack or contact your administrator.',
  ENTITLEMENT_DENIED: 'Your plan does not allow this action.',
  PLAN_LIMIT_ROOMS: 'Your plan has reached its live-room limit.',
  PLAN_LIMIT_SEATS: 'Your plan has reached its named-seat limit.',
  PLAN_LIMIT_TRAINEES: 'Your plan has reached its trainee limit for this room.',
  PLAN_FEATURE_REQUIRED: 'This capability is not part of your plan.',
  PLAN_INACTIVE: 'This subscription is not active.',
  ACCOUNT_REQUIRED: 'This action needs an organisation account.',
};

/** The user's own click failed before the gateway answered: name the step that failed, in plain words. */
const JOIN_ERROR_MESSAGES: Array<readonly [RegExp, string]> = [
  [/^No room token available|^Room connect timed out|^Room connection aborted|disconnected before membership/i, 'Could not connect to the room gateway. Check the connection and try again.'],
  [/^Token mint failed \(HTTP 401\)|^Room authentication failed/i, 'Room authentication failed. Reconnect and try again.'],
  [/^Join timed out|^Join failed:/i, 'Something went wrong joining the room. Please try again.'],
  [/^Token mint failed \(HTTP (\d+)\)$/i, 'Could not connect to the room gateway (server returned $1). Check the connection and try again.'],
];

/**
 * Turn a failure from this seat's own click (createRoom / joinRoom /
 * getRoomConnection rejections) into a plain next step. A server-supplied
 * `res.error` (createRoom's refusal body) is already a sentence — keep it.
 */
function describeLocalError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  for (const [pattern, text] of JOIN_ERROR_MESSAGES) {
    const match = raw.match(pattern);
    if (match) {
      // Whole-sentence replacement (with $n group substitution), never a
      // substring splice that would leave a technical tail behind.
      return match.reduce(
        (out, group, i) => (i > 0 && group !== undefined ? out.replace(`\$${i}`, group) : out),
        text,
      );
    }
  }
  return raw || 'Something went wrong joining the room. Please try again.';
}

// W59: onClose stays in the props contract — modalRegistry wires it to the shared
// Modal's `close`. The shared Modal chrome owns Escape; the body now also renders
// its own named close control (bare-overlay audit: the prop was renamed `_onClose`
// and never invoked, so the dialog had no clickable dismissal of its own).
export const MultiplayerRoomModal: React.FC<MultiplayerRoomModalProps> = ({ onClose, hostedByModal = false }) => {
  const headingId = useId();
  const [role, setRole] = useState<Role>('trainee');
  const [secret, setSecret] = useState('');
  const [roomId, setRoomId] = useState('room-demo-1');
  const [phase, setPhase] = useState<Phase>('setup');
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [session, setSession] = useState<RoomSessionView | null>(null);
  const [hosting, setHosting] = useState(false);
  const [following, setFollowing] = useState(false);
  const [selectedFault, setSelectedFault] = useState<string>(SUPPORTED_FAULT_TYPES[0]);
  const [selectedCommand, setSelectedCommand] = useState<string>(SUPPORTED_COMMANDS[0]);
  const [lastError, setLastError] = useState<string | null>(null);
  // W59: gateway-side faults, subscribed below. `lastError` only ever held errors
  // THIS seat's own click produced (createRoom / joinRoom / connect rejections), so a
  // `RATE_LIMITED`, `VALIDATION_ERROR` or auth rejection that arrives on the socket's
  // own 'error' event was raised by socketService and consumed by nobody — the operator
  // pressed a control, the gateway refused, and the dialog showed nothing.
  const [gatewayError, setGatewayError] = useState<string | null>(null);

  // Mirror the connection state into React (the service holds the socket).
  useEffect(() => onRoomConnectionChange(setConnected), []);
  useEffect(() => onSessionState(setSession), []);
  // W59: surface gateway-side refusals with a plain-English next step; the raw
  // machine code is never rendered. `message` is optional in RoomErrorPayload
  // (shared/roomEvents.ts:145-155) — the gateway's zod validation errors carry
  // only `{ code, details }`. Silent-on-arrival was the defect.
  useEffect(() => onRoomError((err) => {
    setGatewayError(GATEWAY_ERROR_MESSAGES[err.code] ?? 'Something went wrong joining the room. Please try again.');
  }), []);

  // Async room actions can settle after the shared modal closes. Teardown drops
  // the singleton socket, but each continuation must also stop before starting
  // the next network step, writing state, or announcing a success for a closed UI.
  const mountedRef = useRef(true);

  // K4-45: an unmount cleanup always sees the FIRST render's closure, so the
  // notice cannot read `phase`/`hosting`/`connected` directly — it reads these
  // refs, mirrored by the effect below on every relevant change.
  const liveRef = useRef(false);
  const seatModeRef = useRef<SeatMode>('plain');

  const teardown = useCallback(() => {
    twinStore.stopHosting();
    twinStore.stopFollowing();
    disconnectFromRoom();
    setHosting(false);
    setFollowing(false);
    setSession(null);
    setPhase('setup');
    // An explicit LEAVE is already self-evident (the dialog returns to setup),
    // so cold-mark here — otherwise closing the dialog right after LEAVE would
    // report a disconnect the operator caused on purpose.
    liveRef.current = false;
  }, []);

  useEffect(() => {
    liveRef.current = connected || phase !== 'setup' || hosting || following;
    seatModeRef.current = hosting ? 'host' : following ? 'follow' : 'plain';
  }, [connected, phase, hosting, following]);

  // W68: the command picker must offer only what the server's RBAC gate lets
  // THIS seat uplink. The full FLIGHT_COMMANDS is instructor-only; a trainee is
  // limited to TRAINEE_ALLOWED_COMMANDS (the SAME list the server gate imports,
  // so the picker cannot drift from it); an observer is read-only and may
  // uplink nothing. The pre-fix picker rendered all 9 to every role, so a
  // trainee/observer saw commands their UPLINK would be refused.
  const uplinkableCommands =
    role === 'instructor'
      ? SUPPORTED_COMMANDS
      : role === 'trainee'
        ? (TRAINEE_ALLOWED_COMMANDS as readonly string[])
        : ([] as readonly string[]);
  const canUplink = uplinkableCommands.length > 0;

  // W68: fault injection and clear-all-faults are INSTRUCTOR-ONLY on the server
  // (authorizeCommandAction → INSTRUCTOR_REQUIRED for every other role, on both
  // the server-side inject_anomaly/clear_faults routes and the host_command
  // relay). The pre-fix INJECT / CLEAR ALL FAULTS buttons were live for every
  // role, so a trainee or observer clicked INJECT, saw the success-shaped
  // "Proposed inject … to the host seat." toast FIRST, and only then received
  // the async INSTRUCTOR_REQUIRED refusal — the same silent-fake class W59
  // fixed for the gateway-link case. The controls are inert for the roles the
  // server refuses.
  const canInject = role === 'instructor';

  // G2 D1-enforcement: the picker offers only the faults the ACTIVE PROFILE
  // admits. Null selection (bundled catalog / no profile) => the full set, so
  // the default build's picker is unchanged. `injectRemote` re-checks the same
  // gate, so a stale post-activation selection is refused rather than emitted —
  // the picker is the discoverability half, the handler is the enforcement half.
  //
  // Subscribe to profile changes (the ConsoleLayout StripTile pattern): the
  // bare render-time read below never re-ran when a profile settled under a
  // mounted dialog, so the picker kept advertising the pre-profile fault set
  // until some unrelated render happened. The revision subscription forces
  // that re-render; the reconciler effect further down then also corrects a
  // selection the newly-active profile excludes.
  useSyncExternalStore(subscribeProfileChanged, getProfileRevision);
  const activeFaultSelection = getActiveFaultSelection();
  const selectableFaults: readonly string[] = activeFaultSelection
    ? SUPPORTED_FAULT_TYPES.filter((f) => activeFaultSelection.enabled.includes(f))
    : SUPPORTED_FAULT_TYPES;

  // Keep the selection valid against the profile the same way `selectedCommand`
  // is reconciled against the role: a fault chosen before a profile activation
  // must not stay selected when the picker no longer lists it.
  useEffect(() => {
    if (canInject && !selectableFaults.includes(selectedFault)) {
      setSelectedFault(selectableFaults[0] ?? '');
    }
    // selectableFaults is derived from a module-level singleton read at render;
    // the reconciler must run when the profile-driven list or the role changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canInject, selectedFault, activeFaultSelection]);

  // The picker's selected value must always name a command this seat may send —
  // on a role change it can no longer (e.g. trainee→observer drops to empty;
  // instructor→trainee may make the current selection instructor-only). Reconcile
  // to the first uplinkable command, or clear it when the seat has none. This is
  // what stops a trainee defaulting to ADCS_SWITCH_WHEEL_SPARE (instructor-only).
  useEffect(() => {
    if (canUplink) {
      if (!uplinkableCommands.includes(selectedCommand)) {
        setSelectedCommand(uplinkableCommands[0]);
      }
    } else if (selectedCommand !== '') {
      setSelectedCommand('');
    }
    // `selectedCommand` is intentionally NOT a dependency: the effect reconciles
    // on ROLE change, and reading the current selection without re-running on
    // every keystroke in the select keeps the role-switch the only trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, canUplink]);

  // K4-45: unmount (including Escape closing the dialog) tears this seat's
  // socket and twin ownership down — it must never be invisible, so the notice
  // goes out whenever the seat was actually live.
  // teardown() runs on EVERY unmount regardless: D-11 requires that a typed
  // registration secret / privileged role never outlives the dialog, even if the
  // operator never clicked CONNECT. `teardown` is memoised on [] and is this
  // effect's ONLY dependency, so this cleanup runs once at unmount — a
  // per-render value in that array would disconnect and reconnect the seat on
  // every keystroke in the room form.
  useEffect(() => {
    // StrictMode replays setup → cleanup → setup in development. Re-arm the
    // instance on each setup so async actions remain live after that replay.
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const wasLive = liveRef.current;
      const notice = UNMOUNT_NOTICES[seatModeRef.current];
      teardown();
      if (wasLive) showToast(notice, 'info');
    };
  }, [teardown]);

  const handleConnect = async () => {
    setBusy(true);
    setLastError(null);
    try {
      configureRoomRole(role, role === 'trainee' ? undefined : secret || undefined);
      await getRoomConnection();
      if (!mountedRef.current) return;
      setPhase('connected');
      showToast(`Connected to session gateway as ${role}.`, 'success');
    } catch (err) {
      if (mountedRef.current) setLastError(describeLocalError(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleCreateRoom = async () => {
    setBusy(true);
    setLastError(null);
    try {
      const res = await createRoom({ roomId });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setLastError(res.error ?? `Could not create the room (server returned ${res.status}). Check the connection and try again.`);
        return;
      }
      await joinRoom(roomId);
      if (!mountedRef.current) return;
      setPhase('joined');
      showToast(`Room ${roomId} created — you are the instructor seat.`, 'success');
    } catch (err) {
      if (mountedRef.current) setLastError(describeLocalError(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleJoin = async () => {
    setBusy(true);
    setLastError(null);
    try {
      await joinRoom(roomId);
      if (!mountedRef.current) return;
      setPhase('joined');
      showToast(`Joined room ${roomId} as ${role}.`, 'success');
    } catch (err) {
      if (mountedRef.current) setLastError(describeLocalError(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleToggleHost = () => {
    if (hosting) {
      twinStore.stopHosting();
      setHosting(false);
      showToast('HOST PHYSICS off — you are now a passive seat.', 'info');
      return;
    }
    if (following) {
      twinStore.stopFollowing();
      setFollowing(false);
    }
    twinStore.startHosting();
    setHosting(true);
    showToast('HOST PHYSICS on — this console is the authoritative twin; the room mirrors it.', 'success');
  };

  const handleToggleFollow = () => {
    if (following) {
      twinStore.stopFollowing();
      setFollowing(false);
      showToast('FOLLOW off — local physics restored.', 'info');
      return;
    }
    if (hosting) {
      twinStore.stopHosting();
      setHosting(false);
    }
    twinStore.startFollowing();
    setFollowing(true);
    showToast("FOLLOW on — rendering the room host's twin.", 'success');
  };

  /**
   * W59: refuse to CONFIRM an uplink that was never sent.
   *
   * Every gateway send in this file bottoms out in `socket?.emit(...)`
   * (socketService.ts:635-650) — an optional-chain no-op when there is no socket. The
   * pre-fix handlers toasted success unconditionally, so a dropped gateway link turned
   * "INJECT" into a silently discarded fault the operator was told had been uplinked.
   * `connected` mirrors the service's own `notify(connectionListeners, true/false)`
   * (socketService.ts:240/:243), so it is the signal available at the moment of the click.
   *
   * Returns true when the emit was dispatched; callers toast success ONLY on true. On a
   * refusal the message goes to the dialog's error banner instead of a toast — a banner
   * outlives the toast and is what an operator re-reads when asking "did that uplink go
   * out?", whereas a 4-second toast is gone before anyone notices.
   */
  const sendToGateway = (what: string, emit: () => void): boolean => {
    if (!connected) {
      setGatewayError(`${what} was NOT sent — no gateway link. Reconnect before uplinking.`);
      return false;
    }
    // A successful send clears a previously raised gateway fault, so the banner
    // reflects the CURRENT state rather than accumulating stale refusals.
    setGatewayError(null);
    emit();
    return true;
  };

  const injectRemote = (faultType: string, intensity = 1.0) => {
    // W68: backstop for the role gate — even if a click reached this handler for
    // a non-instructor seat (a stale event, a keyboard path), the server answers
    // INSTRUCTOR_REQUIRED, so nothing is emitted. canInject === (role ===
    // 'instructor'), so after the early return only the instructor arm remains.
    if (!canInject) return;
    // G2 D1-enforcement: the ACTIVE PROFILE decides which faults this spacecraft
    // admits. Refuse BEFORE the emit so no gateway event is sent and no success is
    // announced — a phantom "Uplinked inject" for a fault the trainee's spacecraft
    // does not have is the same class of lie sendToGateway exists to prevent. No
    // profile active => null selection => full fault set => no-op (today's behaviour).
    const refusal = faultSelectionProblem(faultType);
    if (refusal) {
      setGatewayError(refusal.message);
      return;
    }
    if (sendToGateway(`Inject ${faultType}`, () => sendInjectAnomaly(roomId, faultType, intensity))) {
      showToast(`Uplinked inject ${faultType} (RBAC path).`, 'info');
    }
  };

  const clearRemote = () => {
    // W68: clear-all-faults is instructor-only (authorizeCommandAction) — same
    // backstop as injectRemote.
    if (!canInject) return;
    const emit = () => sendClearFaults(roomId);
    sendToGateway('Clear-all-faults', emit);
  };

  const uplinkRemote = (commandName: string) => {
    // W59: this handler had NO toast at all, so even a genuinely dispatched uplink was
    // unacknowledged — an instructor could not tell "sent" from "dropped" without a
    // round-trip through the mirrored session view.
    const emit = () => {
      if (role === 'instructor' || role === 'trainee') {
        // The trainee whitelist is enforced server-side (TRAINEE_ALLOWED_CMDS).
        sendTelecommand(roomId, commandName);
      } else {
        sendHostCommand({ kind: 'command', commandName });
      }
    };
    if (sendToGateway(`Uplink ${commandName}`, emit)) {
      showToast(`Uplinked ${commandName} to the room.`, 'info');
    }
  };

  return (
    <DialogShell
      backdropProps={{
        role: hostedByModal ? undefined : 'dialog',
        'aria-modal': hostedByModal ? undefined : true,
        'aria-labelledby': hostedByModal ? undefined : headingId,
      }}
      size="md"
      className="bg-mcc-panel flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden text-sm"
    >
        <div className="od-dialog-header flex shrink-0 items-start justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 id={headingId} className="text-xl font-semibold leading-tight">Multiplayer training room</h2>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-mcc-dim">
              <span className="inline-flex items-center gap-2">
                {connected ? <Wifi className="size-4 text-mcc-nominal" aria-hidden="true" /> : <WifiOff className="size-4" aria-hidden="true" />}
                {connected ? `Gateway linked · ${role} seat` : 'Not connected'}
              </span>
              {roomId && <span className="min-w-0 break-all">Room <code>{roomId}</code></span>}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close multiplayer training room" className="od-icon-button">
            <X className="size-5" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-5">
          {/* W59: one banner, two sources. `lastError` is this seat's own click failing
              (connect / create / join); `gatewayError` is the gateway refusing something
              we already sent, or the link refusing to carry it at all. Pre-fix the second
              had no surface, so every server-side refusal was invisible. `role="alert"`
              because it arrives asynchronously and must be announced. */}
          {(lastError ?? gatewayError) && (
            <div
              role="alert"
              className="rounded-md p-3 bg-mcc-critical/10 border border-mcc-critical/50 text-mcc-critical flex items-start gap-2 break-words"
            >
              <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
              <span className="min-w-0 text-[13px]">{lastError ?? gatewayError}</span>
            </div>
          )}

          {/* setup */}
          {phase === 'setup' && (
            <section className="space-y-5" aria-label="Set up a seat">
              <div>
                <h3 className="text-base font-semibold">1. Choose a seat</h3>
                <p className="mt-1 mb-3 text-mcc-dim">Your seat determines which rehearsal controls you can use.</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {ROLES.map((r) => (
                    <button
                      type="button"
                      key={r}
                      onClick={() => setRole(r)}
                      aria-pressed={role === r}
                      aria-label={r.toUpperCase()}
                      className={`od-control min-w-0 flex-col items-stretch justify-start gap-1 text-left ${role === r ? 'border-mcc-info' : ''}`}
                    >
                      <span className="flex items-center justify-between gap-2 capitalize">
                        {r}
                        {role === r && <Check className="size-4 shrink-0 text-mcc-info" aria-hidden="true" />}
                      </span>
                      <span className="text-[13px] font-normal text-mcc-dim">
                        {r === 'instructor' ? 'Manage the room and set faults' : r === 'trainee' ? 'Join and rehearse responses' : 'Observe without uplink'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-mcc-line pt-4 space-y-4">
                <h3 className="text-base font-semibold">2. Connect to the gateway</h3>
                {role !== 'trainee' && (
                  <div>
                    <label htmlFor="multiplayer-secret-input" className="block text-[13px] font-semibold text-mcc-text mb-1">
                      Registration secret
                    </label>
                    <input
                      id="multiplayer-secret-input"
                      aria-describedby="multiplayer-secret-help"
                      type="password"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      className="w-full min-w-0 min-h-10 px-3 py-2 mcc-inset text-mcc-text text-sm font-mono focus-visible:ring-2 focus-visible:ring-mcc-accent"
                    />
                    <p id="multiplayer-secret-help" className="mt-1 break-words text-[13px] text-mcc-dim">Privileged roles require the server’s <code>TOKEN_REGISTRATION_SECRET</code>.</p>
                  </div>
                )}

                <div>
                  <label htmlFor="multiplayer-room-id-input" className="block text-[13px] font-semibold text-mcc-text mb-1">Room ID</label>
                  <input
                    id="multiplayer-room-id-input" aria-describedby="multiplayer-room-id-help"
                    value={roomId}
                    onChange={(e) => setRoomId(e.target.value.trim())}
                    className="w-full min-w-0 min-h-10 px-3 py-2 mcc-inset text-mcc-text text-sm font-mono focus-visible:ring-2 focus-visible:ring-mcc-accent"
                  />
                  <p id="multiplayer-room-id-help" className="text-[13px] text-mcc-dim mt-1">Letters, digits, dash, underscore — max 64 chars.</p>
                </div>

                <button
                  type="button"
                  onClick={handleConnect}
                  disabled={busy || roomId.length === 0}
                  aria-label={busy ? 'CONNECTING…' : `CONNECT AS ${role.toUpperCase()}`}
                  className="od-control od-control-primary w-full sm:w-auto"
                >
                  {busy ? 'Connecting…' : `Connect as ${role}`}
                </button>
              </div>
            </section>
          )}

          {/* connected: create/join */}
          {phase === 'connected' && (
            <section className="space-y-3" aria-label="Enter the room">
              <h3 className="text-base font-semibold">3. Enter the room</h3>
              <p className="text-mcc-dim">
                Gateway linked. {role === 'instructor' ? 'Open a room, then join it.' : "Join the instructor's room."}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
                {role === 'instructor' && (
                  <button
                    type="button"
                    onClick={handleCreateRoom}
                    disabled={busy}
                    className="od-control od-control-primary"
                  >
                    {busy ? 'Creating…' : 'Create + join room'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleJoin}
                  disabled={busy}
                  aria-label={busy ? 'JOINING…' : 'JOIN ROOM'}
                  className={`od-control ${role === 'instructor' ? '' : 'od-control-primary'}`}
                >
                  {busy ? 'Joining…' : 'Join room'}
                </button>
              </div>
            </section>
          )}

          {/* joined: session + physics ownership.
              K4-11: gated on PHASE ALONE. joinRoom() resolves on the gateway's
              MEMBERSHIP ack, not on the session view, so a joined seat can hold no
              `session` — and the old `&& session` conjunct hid LEAVE along with it. */}
          {phase === 'joined' && (
            <div className="space-y-5">
              {session && (
                <div className="rounded-lg p-4 mcc-inset space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-mcc-text">
                    <h3 className="flex items-center gap-2 text-base font-semibold"><Users className="size-4" aria-hidden="true" /> Session</h3>
                    <span className="font-mono text-[12px] break-all text-mcc-dim">{session.roomId}</span>
                  </div>
                  <div className="grid min-w-0 grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 border-t border-mcc-line pt-3 text-[13px] text-mcc-dim break-words">
                    <span>scenario: {session.scenarioId}</span>
                    <span>spacecraft: {session.spacecraftId}</span>
                    <span>trainees: {session.traineeCount}</span>
                    <span>instructor: {session.instructorPresent ? 'present' : 'absent'}</span>
                    {/* S1 m-1: the gateway derives hosting from the host seat's
                        presence in the broadcast — surfaced here honestly. */}
                    <span className="sm:col-span-2">host: {session.hostedBy ? `hosted by ${session.hostedBy}` : 'unclaimed'}</span>
                    <span className="sm:col-span-2">active faults: {session.activeFaults.length ? session.activeFaults.join(', ') : 'none'}</span>
                  </div>
                </div>
              )}

              {!session && (
                <div
                  role="status"
                  className="rounded-md p-3 bg-mcc-caution/10 border border-mcc-caution/50 text-[13px] text-mcc-caution space-y-1 break-words"
                >
                  <p className="font-bold">Waiting for the room&rsquo;s session broadcast&hellip;</p>
                  <p>
                    This seat is in room {roomId}, but no session view has arrived yet. The
                    controls below act on this seat. Leave room returns you to setup.
                  </p>
                </div>
              )}

              <section className="space-y-3 border-t border-mcc-line pt-4" aria-label="Physics ownership">
                <h3 className="text-base font-semibold">Physics ownership</h3>
                <p className="text-mcc-dim">One seat should host physics. It owns the twin; the other seats follow.</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleToggleHost}
                    aria-pressed={hosting}
                    className={`od-control ${hosting ? 'border-mcc-info text-mcc-info' : ''}`}
                  >
                    <MonitorPlay className="w-4 h-4" />
                    <span>{hosting ? 'Hosting physics (on)' : 'Host physics'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleFollow}
                    aria-pressed={following}
                    className={`od-control ${following ? 'border-mcc-info text-mcc-info' : ''}`}
                  >
                    <Eye className="w-4 h-4" />
                    <span>{following ? 'Following host (on)' : 'Follow host'}</span>
                  </button>
                </div>
              </section>

              <section className="space-y-4 border-t border-mcc-line pt-4" aria-label="Remote simulation controls">
                <h3 className="text-base font-semibold">Remote simulation controls</h3>
                <p className="text-mcc-dim">Commands and fault injections act on the host twin.</p>
                <div className="space-y-1.5">
                  <label htmlFor="room-fault" className="text-[13px] font-semibold">Fault injection</label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <select
                      id="room-fault"
                      value={selectedFault}
                      onChange={(e) => setSelectedFault(e.target.value)}
                      aria-label="Remote fault type to inject"
                      disabled={!canInject}
                      className="w-full min-w-0 truncate px-2 py-2 mcc-inset text-mcc-text text-[13px] font-mono disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-mcc-accent"
                    >
                      {canInject ? (
                        selectableFaults.map((f) => (
                          <option key={f} value={f}>{f}</option>
                        ))
                      ) : (
                        <option value="">(fault injection is instructor-only)</option>
                      )}
                    </select>
                    <button
                      type="button"
                      onClick={() => { if (canInject) injectRemote(selectedFault); }}
                      disabled={!canInject}
                      aria-label="INJECT"
                      className="od-control justify-self-start text-mcc-critical"
                    >
                      Inject
                    </button>
                  </div>
                  {canInject && selectedFault && <p className="break-all font-mono text-[12px] text-mcc-dim sm:hidden">{selectedFault}</p>}
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="room-command" className="text-[13px] font-semibold">Flight command</label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <select
                      id="room-command"
                      value={selectedCommand}
                      onChange={(e) => setSelectedCommand(e.target.value)}
                      aria-label="Remote flight command to uplink"
                      disabled={!canUplink}
                      className="w-full min-w-0 truncate px-2 py-2 mcc-inset text-mcc-text text-[13px] font-mono disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-mcc-accent"
                    >
                      {canUplink ? (
                        uplinkableCommands.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))
                      ) : (
                        // W68: an observer is read-only — the server refuses every
                        // uplink for it, so the picker names that instead of offering
                        // a command that can never be sent.
                        <option value="">(no uplink rights for this role)</option>
                      )}
                    </select>
                    <button
                      type="button"
                      onClick={() => uplinkableCommands.length > 0 && uplinkRemote(selectedCommand)}
                      disabled={!canUplink}
                      aria-label="UPLINK"
                      className="od-control justify-self-start"
                    >
                      Uplink
                    </button>
                  </div>
                  {canUplink && selectedCommand && <p className="break-all font-mono text-[12px] text-mcc-dim sm:hidden">{selectedCommand}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => { if (canInject) clearRemote(); }}
                  aria-label="CLEAR ALL FAULTS"
                  disabled={!canInject}
                  className="od-control"
                >
                  Clear all faults
                </button>
              </section>

              <div className="border-t border-mcc-line pt-4">
                <button
                  type="button"
                  onClick={teardown}
                  className="od-control"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Leave room</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </DialogShell>
  );
};
