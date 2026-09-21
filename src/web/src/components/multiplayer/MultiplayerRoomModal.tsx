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
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Users, Wifi, WifiOff, MonitorPlay, Eye, LogOut, ShieldAlert } from 'lucide-react';
import {
  configureRoomRole,
  createRoom,
  disconnectFromRoom,
  getRoomConnection,
  joinRoom,
  onRoomConnectionChange,
  onSessionState,
  sendClearFaults,
  sendHostCommand,
  sendInjectAnomaly,
  sendTelecommand,
} from '../../services/socketService';
import { twinStore } from '../../state/twinStore';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { FLIGHT_COMMANDS } from '@shared/commandVocabulary';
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

export const MultiplayerRoomModal: React.FC<MultiplayerRoomModalProps> = ({ onClose }) => {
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

  // Mirror the connection state into React (the service holds the socket).
  useEffect(() => onRoomConnectionChange(setConnected), []);
  useEffect(() => onSessionState(setSession), []);

  const teardown = useCallback(() => {
    twinStore.stopHosting();
    twinStore.stopFollowing();
    disconnectFromRoom();
    setHosting(false);
    setFollowing(false);
    setSession(null);
    setPhase('setup');
  }, []);

  useEffect(() => () => teardown(), [teardown]);

  const handleConnect = async () => {
    setBusy(true);
    setLastError(null);
    try {
      configureRoomRole(role, role === 'trainee' ? undefined : secret || undefined);
      await getRoomConnection();
      setPhase('connected');
      showToast(`Connected to session gateway as ${role}.`, 'success');
    } catch (err) {
      setLastError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRoom = async () => {
    setBusy(true);
    setLastError(null);
    try {
      const res = await createRoom({ roomId });
      if (!res.ok) {
        setLastError(res.error ?? `Could not create room (HTTP ${res.status})`);
        return;
      }
      await joinRoom(roomId);
      setPhase('joined');
      showToast(`Room ${roomId} created — you are the instructor seat.`, 'success');
    } catch (err) {
      setLastError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleJoin = async () => {
    setBusy(true);
    setLastError(null);
    try {
      await joinRoom(roomId);
      setPhase('joined');
      showToast(`Joined room ${roomId} as ${role}.`, 'success');
    } catch (err) {
      setLastError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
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

  const injectRemote = (faultType: string, intensity = 1.0) => {
    if (role === 'instructor') {
      sendInjectAnomaly(roomId, faultType, intensity);
      showToast(`Uplinked inject ${faultType} (RBAC path).`, 'info');
    } else {
      sendHostCommand({ kind: 'inject', faultType, intensity });
      showToast(`Proposed inject ${faultType} to the host seat.`, 'info');
    }
  };

  const clearRemote = () => {
    if (role === 'instructor') sendClearFaults(roomId);
    else sendHostCommand({ kind: 'clear' });
  };

  const uplinkRemote = (commandName: string) => {
    if (role === 'instructor' || role === 'trainee') {
      // The trainee whitelist is enforced server-side (TRAINEE_ALLOWED_CMDS).
      sendTelecommand(roomId, commandName);
    } else {
      sendHostCommand({ kind: 'command', commandName });
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-slate-50 text-slate-700 border border-slate-300 rounded-xl max-w-[880px] w-full max-h-[88vh] overflow-y-auto shadow-2xl">
        <div className="p-6 space-y-4">
      {/* status row */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-2">
          {connected ? <Wifi className="w-4 h-4 text-emerald-600" /> : <WifiOff className="w-4 h-4 text-slate-400" />}
          <span className="text-[11px] font-bold text-slate-600">
            {connected ? `GATEWAY LINKED · SEAT: ${role.toUpperCase()}` : 'NOT CONNECTED'}
          </span>
        </div>
        <span className="text-[10px] text-slate-400 font-mono">room: {roomId}</span>
      </div>

      {lastError && (
        <div className="p-3 bg-rose-50 border border-rose-300 rounded-xl text-rose-700 flex items-start space-x-2">
          <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
          <span className="text-[11px]">{lastError}</span>
        </div>
      )}

      {/* setup */}
      {phase === 'setup' && (
        <div className="space-y-3">
          <div>
            <label className="block text-[10px] font-bold text-slate-500 mb-1">SEAT ROLE</label>
            <div className="grid grid-cols-3 gap-2">
              {ROLES.map((r) => (
                <button
                  key={r}
                  onClick={() => setRole(r)}
                  className={`px-3 py-2 rounded-xl border text-[11px] font-bold transition ${
                    role === r ? 'bg-indigo-600 text-white border-indigo-700' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {r.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          {role !== 'trainee' && (
            <div>
              <label className="block text-[10px] font-bold text-slate-500 mb-1">
                REGISTRATION SECRET <span className="text-slate-400 font-normal">(server TOKEN_REGISTRATION_SECRET — privileged roles are secret-gated)</span>
              </label>
              <input
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="server's TOKEN_REGISTRATION_SECRET"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-[11px] font-mono focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold text-slate-500 mb-1">ROOM ID</label>
            <input
              value={roomId}
              onChange={(e) => setRoomId(e.target.value.trim())}
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-[11px] font-mono focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
            <p className="text-[10px] text-slate-400 mt-1">Letters, digits, dash, underscore — max 64 chars.</p>
          </div>

          <button
            onClick={handleConnect}
            disabled={busy || roomId.length === 0}
            className="w-full px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition"
          >
            {busy ? 'CONNECTING…' : `CONNECT AS ${role.toUpperCase()}`}
          </button>
        </div>
      )}

      {/* connected: create/join */}
      {phase === 'connected' && (
        <div className="space-y-3">
          <p className="text-[11px] text-slate-500">
            Gateway linked. {role === 'instructor' ? 'Open a room, then join it.' : "Join the instructor's room."}
          </p>
          {role === 'instructor' && (
            <button
              onClick={handleCreateRoom}
              disabled={busy}
              className="w-full px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition"
            >
              {busy ? 'CREATING…' : 'CREATE + JOIN ROOM'}
            </button>
          )}
          <button
            onClick={handleJoin}
            disabled={busy}
            className="w-full px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition"
          >
            {busy ? 'JOINING…' : 'JOIN ROOM'}
          </button>
        </div>
      )}

      {/* joined: session + physics ownership */}
      {phase === 'joined' && session && (
        <div className="space-y-4">
          <div className="p-3 bg-white border border-slate-300 rounded-xl space-y-1">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-700">
              <span className="flex items-center space-x-1.5"><Users className="w-3.5 h-3.5" /> SESSION</span>
              <span className="font-mono text-[10px] text-slate-400">{session.roomId}</span>
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px] text-slate-500 font-mono">
              <span>scenario: {session.scenarioId}</span>
              <span>spacecraft: {session.spacecraftId}</span>
              <span>trainees: {session.traineeCount}</span>
              <span>instructor: {session.instructorPresent ? 'present' : 'absent'}</span>
              {/* S1 m-1: the gateway derives hosting from the host seat's
                  presence in the broadcast — surfaced here honestly. */}
              <span className="col-span-2">host: {session.hostedBy ? `hosted by ${session.hostedBy}` : 'unclaimed'}</span>
              <span className="col-span-2">active faults: {session.activeFaults.length ? session.activeFaults.join(', ') : 'none'}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleToggleHost}
              className={`px-3 py-2.5 rounded-xl border text-[11px] font-bold transition flex items-center justify-center space-x-1.5 ${
                hosting ? 'bg-amber-500 text-white border-amber-600' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <MonitorPlay className="w-4 h-4" />
              <span>{hosting ? 'HOSTING PHYSICS (ON)' : 'HOST PHYSICS'}</span>
            </button>
            <button
              onClick={handleToggleFollow}
              className={`px-3 py-2.5 rounded-xl border text-[11px] font-bold transition flex items-center justify-center space-x-1.5 ${
                following ? 'bg-sky-500 text-white border-sky-600' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Eye className="w-4 h-4" />
              <span>{following ? 'FOLLOWING HOST (ON)' : 'FOLLOW HOST'}</span>
            </button>
          </div>
          <p className="text-[10px] text-slate-400">
            Exactly one seat should HOST PHYSICS (it owns the twin — single-writer). Other seats FOLLOW.
          </p>

          <div className="p-3 bg-white border border-slate-300 rounded-xl space-y-2">
            <div className="text-[10px] font-bold text-slate-500">REMOTE FAULT INJECTION (to the host twin)</div>
            <div className="flex space-x-2">
              <select
                value={selectedFault}
                onChange={(e) => setSelectedFault(e.target.value)}
                className="flex-1 px-2 py-1.5 border border-slate-300 rounded-lg text-[11px] font-mono bg-white"
              >
                {SUPPORTED_FAULT_TYPES.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
              <button
                onClick={() => injectRemote(selectedFault)}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[11px] font-bold transition"
              >
                INJECT
              </button>
            </div>
            <div className="flex space-x-2">
              <select
                value={selectedCommand}
                onChange={(e) => setSelectedCommand(e.target.value)}
                className="flex-1 px-2 py-1.5 border border-slate-300 rounded-lg text-[11px] font-mono bg-white"
              >
                {SUPPORTED_COMMANDS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <button
                onClick={() => uplinkRemote(selectedCommand)}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-bold transition"
              >
                UPLINK
              </button>
            </div>
            <button
              onClick={clearRemote}
              className="w-full px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-lg text-[11px] font-bold transition"
            >
              CLEAR ALL FAULTS
            </button>
          </div>

          <button
            onClick={teardown}
            className="w-full px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[11px] font-bold transition flex items-center justify-center space-x-1.5"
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
