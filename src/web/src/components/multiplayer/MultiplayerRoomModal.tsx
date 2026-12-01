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
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Users, Wifi, WifiOff, MonitorPlay, Eye, LogOut, ShieldAlert, X } from 'lucide-react';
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
import { getActiveFaultSelection } from '../../data/channelResolver';
import { faultSelectionProblem } from '../../scenarios/faultRouting';
import type { RoomSessionView } from '@shared/roomEvents';
import { showToast } from '../../utils/toast';

/** Uplinkable commands — single-sourced from the shared flight vocabulary
 *  (the SARASWATI tool enum and the debrief branch editor use the same list). */
const SUPPORTED_COMMANDS = FLIGHT_COMMANDS;

type Phase = 'setup' | 'connected' | 'joined';

interface MultiplayerRoomModalProps {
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

// W59: onClose stays in the props contract — modalRegistry wires it to the shared
// Modal's `close`. The shared Modal chrome owns Escape; the body now also renders
// its own named close control (bare-overlay audit: the prop was renamed `_onClose`
// and never invoked, so the dialog had no clickable dismissal of its own).
export const MultiplayerRoomModal: React.FC<MultiplayerRoomModalProps> = ({ onClose }) => {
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
  // W59: surface gateway-side refusals. `message` is optional in RoomErrorPayload
  // (shared/roomEvents.ts:145-155) — the gateway's zod validation errors carry only
  // `{ code, details }` — so the code is always shown and the detail is appended only
  // when the gateway actually sent one. Silent-on-arrival was the defect.
  useEffect(() => onRoomError((err) => {
    const detail = err.message ? ` ${err.message}` : '';
    setGatewayError(`${err.code}:${detail}`.trimEnd());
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
      if (mountedRef.current) setLastError(err instanceof Error ? err.message : String(err));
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
        setLastError(res.error ?? `Could not create room (HTTP ${res.status})`);
        return;
      }
      await joinRoom(roomId);
      if (!mountedRef.current) return;
      setPhase('joined');
      showToast(`Room ${roomId} created — you are the instructor seat.`, 'success');
    } catch (err) {
      if (mountedRef.current) setLastError(err instanceof Error ? err.message : String(err));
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
      if (mountedRef.current) setLastError(err instanceof Error ? err.message : String(err));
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
    <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel text-mcc-text border border-mcc-line-strong max-w-[880px] w-full max-h-[88vh] overflow-y-auto shadow-2xl font-mono text-xs">
        <div className="p-4 sm:p-6 space-y-4">
      {/* status row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-mcc-line">
        <div className="flex items-center space-x-2">
          {connected ? <Wifi className="w-4 h-4 text-mcc-nominal" /> : <WifiOff className="w-4 h-4 text-mcc-faint" />}
          <span className="text-[11px] font-bold text-mcc-text">
            {connected ? `GATEWAY LINKED · SEAT: ${role.toUpperCase()}` : 'NOT CONNECTED'}
          </span>
        </div>
        <span id={headingId} className="text-[10px] text-mcc-dim font-mono">room: {roomId}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close multiplayer training room"
          className="text-mcc-dim hover:text-mcc-text p-1 border border-transparent hover:border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* W59: one banner, two sources. `lastError` is this seat's own click failing
          (connect / create / join); `gatewayError` is the gateway refusing something
          we already sent, or the link refusing to carry it at all. Pre-fix the second
          had no surface, so every server-side refusal was invisible. `role="alert"`
          because it arrives asynchronously and must be announced. */}
      {(lastError ?? gatewayError) && (
        <div
          role="alert"
          className="p-3 bg-mcc-critical/15 border border-mcc-critical/50 text-mcc-critical flex items-start space-x-2"
        >
          <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
          <span className="text-[11px]">{lastError ?? gatewayError}</span>
        </div>
      )}

      {/* setup */}
      {phase === 'setup' && (
        <div className="space-y-3">
          <div>
            <label className="block text-[10px] font-bold text-mcc-dim mb-1">SEAT ROLE</label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {ROLES.map((r) => (
                <button
                  type="button"
                  key={r}
                  onClick={() => setRole(r)}
                  aria-pressed={role === r}
                  className={`px-3 py-2 border text-[11px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                    role === r
                      ? 'bg-mcc-info text-mcc-void border-mcc-info'
                      : 'bg-mcc-panel2 text-mcc-dim border-mcc-line hover:text-mcc-text hover:border-mcc-line-strong'
                  }`}
                >
                  {r.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          {role !== 'trainee' && (
            <div>
              <label htmlFor="multiplayer-secret-input" className="block text-[10px] font-bold text-mcc-dim mb-1">
                REGISTRATION SECRET <span className="text-mcc-faint font-normal">(server TOKEN_REGISTRATION_SECRET — privileged roles are secret-gated)</span>
              </label>
              <input
                id="multiplayer-secret-input"
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="server's TOKEN_REGISTRATION_SECRET"
                className="w-full px-3 py-2 mcc-inset text-mcc-text placeholder:text-mcc-faint text-[11px] font-mono focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent focus:border-mcc-accent"
              />
            </div>
          )}

          <div>
            <label htmlFor="multiplayer-room-id-input" className="block text-[10px] font-bold text-mcc-dim mb-1">ROOM ID</label>
            <input
              id="multiplayer-room-id-input"
              value={roomId}
              onChange={(e) => setRoomId(e.target.value.trim())}
              className="w-full px-3 py-2 mcc-inset text-mcc-text placeholder:text-mcc-faint text-[11px] font-mono focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent focus:border-mcc-accent"
            />
            <p className="text-[10px] text-mcc-faint mt-1">Letters, digits, dash, underscore — max 64 chars.</p>
          </div>

          <button
            type="button"
            onClick={handleConnect}
            disabled={busy || roomId.length === 0}
            className="w-full px-4 py-2.5 bg-mcc-info hover:bg-mcc-info/90 disabled:opacity-50 disabled:cursor-not-allowed text-mcc-void text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            {busy ? 'CONNECTING…' : `CONNECT AS ${role.toUpperCase()}`}
          </button>
        </div>
      )}

      {/* connected: create/join */}
      {phase === 'connected' && (
        <div className="space-y-3">
          <p className="text-[11px] text-mcc-dim">
            Gateway linked. {role === 'instructor' ? 'Open a room, then join it.' : "Join the instructor's room."}
          </p>
          {role === 'instructor' && (
            <button
              type="button"
              onClick={handleCreateRoom}
              disabled={busy}
              className="w-full px-4 py-2.5 bg-mcc-nominal hover:bg-mcc-nominal/90 disabled:opacity-50 disabled:cursor-not-allowed text-mcc-void text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              {busy ? 'CREATING…' : 'CREATE + JOIN ROOM'}
            </button>
          )}
          <button
            type="button"
            onClick={handleJoin}
            disabled={busy}
            className="w-full px-4 py-2.5 bg-mcc-info hover:bg-mcc-info/90 disabled:opacity-50 disabled:cursor-not-allowed text-mcc-void text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            {busy ? 'JOINING…' : 'JOIN ROOM'}
          </button>
        </div>
      )}

      {/* joined: session + physics ownership.
          K4-11: gated on PHASE ALONE. joinRoom() resolves on the gateway's
          MEMBERSHIP ack, not on the session view, so a joined seat can hold no
          `session` — and the old `&& session` conjunct hid LEAVE along with it. */}
      {phase === 'joined' && (
        <div className="space-y-4">
          {session && (
            <div className="p-3 bg-mcc-panel2 border border-mcc-line space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-mcc-text">
                <span className="flex items-center space-x-1.5"><Users className="w-3.5 h-3.5" /> SESSION</span>
                <span className="font-mono text-[10px] text-mcc-dim">{session.roomId}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-0.5 text-[10px] text-mcc-dim font-mono">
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
              className="p-3 bg-mcc-caution/15 border border-mcc-caution/50 text-[11px] text-mcc-caution space-y-1"
            >
              <p className="font-bold">Waiting for the room&rsquo;s session broadcast&hellip;</p>
              <p>
                This seat is in room {roomId}, but no session view has arrived yet. The
                controls below act on THIS seat; LEAVE ROOM returns you to setup.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleToggleHost}
              aria-pressed={hosting}
              className={`px-3 py-2.5 border text-[11px] font-bold transition flex items-center justify-center space-x-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                hosting
                  ? 'bg-mcc-caution text-mcc-void border-mcc-caution'
                  : 'bg-mcc-panel2 text-mcc-dim border-mcc-line hover:text-mcc-text hover:border-mcc-line-strong'
              }`}
            >
              <MonitorPlay className="w-4 h-4" />
              <span>{hosting ? 'HOSTING PHYSICS (ON)' : 'HOST PHYSICS'}</span>
            </button>
            <button
              type="button"
              onClick={handleToggleFollow}
              aria-pressed={following}
              className={`px-3 py-2.5 border text-[11px] font-bold transition flex items-center justify-center space-x-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                following
                  ? 'bg-mcc-info text-mcc-void border-mcc-info'
                  : 'bg-mcc-panel2 text-mcc-dim border-mcc-line hover:text-mcc-text hover:border-mcc-line-strong'
              }`}
            >
              <Eye className="w-4 h-4" />
              <span>{following ? 'FOLLOWING HOST (ON)' : 'FOLLOW HOST'}</span>
            </button>
          </div>
          <p className="text-[10px] text-mcc-faint">
            Exactly one seat should HOST PHYSICS (it owns the twin — single-writer). Other seats FOLLOW.
          </p>

          <div className="p-3 bg-mcc-panel2 border border-mcc-line space-y-2">
            <div className="text-[10px] font-bold text-mcc-dim">REMOTE FAULT INJECTION (to the host twin)</div>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <select
                value={selectedFault}
                onChange={(e) => setSelectedFault(e.target.value)}
                aria-label="Remote fault type to inject"
                disabled={!canInject}
                className="flex-1 min-w-0 px-2 py-1.5 mcc-inset text-mcc-text text-[11px] font-mono disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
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
                className="px-3 py-1.5 bg-mcc-critical hover:bg-mcc-critical/90 disabled:opacity-50 disabled:cursor-not-allowed text-mcc-void text-[11px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              >
                INJECT
              </button>
            </div>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <select
                value={selectedCommand}
                onChange={(e) => setSelectedCommand(e.target.value)}
                aria-label="Remote flight command to uplink"
                disabled={!canUplink}
                className="flex-1 min-w-0 px-2 py-1.5 mcc-inset text-mcc-text text-[11px] font-mono disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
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
                className="px-3 py-1.5 bg-mcc-info hover:bg-mcc-info/90 disabled:opacity-50 disabled:cursor-not-allowed text-mcc-void text-[11px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              >
                UPLINK
              </button>
            </div>
            <button
              type="button"
              onClick={() => { if (canInject) clearRemote(); }}
              disabled={!canInject}
              className="w-full px-3 py-1.5 bg-mcc-panel hover:bg-mcc-line disabled:opacity-50 disabled:cursor-not-allowed text-mcc-text border border-mcc-line-strong text-[11px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              CLEAR ALL FAULTS
            </button>
          </div>

          <button
            type="button"
            onClick={teardown}
            className="w-full px-3 py-2 bg-mcc-panel2 hover:bg-mcc-line text-mcc-dim hover:text-mcc-text border border-mcc-line text-[11px] font-bold transition flex items-center justify-center space-x-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>LEAVE ROOM</span>
          </button>
        </div>
      )}
        </div>
      </div>
    </div>
  );
};
