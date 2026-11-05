import React, { useEffect, useState } from 'react';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import { SatelliteState, SpacecraftModel } from '../../types/satellite';
import {
  Orbit, Clock, Radio, Globe2, Layers, Volume2, VolumeX,
  Satellite, TimerReset, LayoutDashboard, MonitorPlay,
} from 'lucide-react';
import { getApiToken, getApiTokenExpiresInMs } from '../../services/apiAuth';
import { VoiceIOButton } from './VoiceIOButton';
import { useMissionClock } from '../../hooks/useMissionClock';
import { openModalId } from '../../state/modalStore';
import { getModalDef, NAV_GROUP_A, NAV_GROUP_B } from './modalRegistry';
import { ModalNavButton } from './ModalChrome';

/** M10: MET / T- mission clock chip (M02 module, independent of the sim tick).
 *  Shows T-MM:SS while counting down, T+HHH:MM:SS after liftoff, and an amber
 *  HELD badge when the clock is on hold. Quiet "MET —" until a countdown starts. */
const MissionClockChip: React.FC = () => {
  const clock = useMissionClock();
  const held = clock.phase === 'HELD';
  const cold = clock.tMinusSeconds === null && clock.metSeconds === 0 && !clock.running;
  const display = clock.tMinusDisplay ?? clock.metDisplay;
  return (
    <div
      className="flex items-center space-x-1.5"
      title="Mission clock — MET/T- from the MCC mission-clock module (M02)"
      data-testid="mission-clock-chip"
    >
      <span className={`font-bold tabular-nums ${held ? 'text-mcc-caution' : 'text-mcc-info'}`}>
        {cold ? 'MET —' : display}
      </span>
      {held && (
        <span className="px-1.5 py-0.5 rounded text-[12px] leading-tight font-extrabold bg-mcc-caution/15 border border-mcc-caution/50 text-amber-300 animate-pulse motion-reduce:animate-none">
          HELD
        </span>
      )}
    </div>
  );
};

/** ENH-06: session-expiry chip shown during the final 10 minutes of the JWT.
 *  getApiToken() refreshes with a 5-minute margin, so the chip is advisory —
 *  it tells the operator their session window, and proactive refresh keeps
 *  REST calls alive beyond it.
 *
 *  Audit Med: the chip now ticks at 1 Hz ONLY while the window is visible.
 *  Previously the `setInterval(tick, 1000)` was started unconditionally and
 *  ran for the whole session — a wake-up every second for a chip that is
 *  hidden for the first ~50 minutes of a JWT's life (and permanently hidden
 *  when `getApiTokenExpiresInMs()` returns null, which is the common case
 *  after the proactive refresh). The effect structure is now: one immediate
 *  warm-up probe + one 30 s probe to notice the 10-minute boundary (cheap:
 *  one getApiTokenExpiresInMs call, no setState when nothing changed), then
 *  a second effect that arms the 1 Hz interval only when `remainingMs` is
 *  within the 10-minute window and clears it the moment it leaves the window.
 *  Cleaned up on unmount (WEB-B9). */
const SESSION_EXPIRY_VISIBLE_MS = 10 * 60 * 1000;
const SessionExpiryChip: React.FC = () => {
  const [remainingMs, setRemainingMs] = useState<number | null>(null);

  // Slow probe: warm the token, read it once, then re-probe every 30 s so the
  // 10-minute boundary is noticed without a per-second wake-up. The state only
  // changes when the value changes, so the slow probe never re-renders anyone.
  useEffect(() => {
    let cancelled = false;
    void getApiToken();
    const tick = () => {
      if (cancelled) return;
      const v = getApiTokenExpiresInMs();
      setRemainingMs((prev) => (prev === v ? prev : v));
    };
    tick();
    const timer = setInterval(tick, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const visible = remainingMs !== null && remainingMs <= SESSION_EXPIRY_VISIBLE_MS;

  // Fast tick: only while the chip is on screen. Armed after the effect that
  // first sees the window open, torn down the instant the window closes or
  // the value becomes null.
  useEffect(() => {
    if (!visible) return;
    const fastTick = () => setRemainingMs(getApiTokenExpiresInMs());
    const timer = setInterval(fastTick, 1000);
    return () => clearInterval(timer);
  }, [visible]);

  if (!visible) return null;
  const ms = remainingMs as number;
  const mm = Math.floor(ms / 60000);
  const ss = Math.floor((ms % 60000) / 1000);
  const critical = ms < 2 * 60 * 1000;
  return (
    <span
      className={`flex items-center space-x-1 px-2 py-0.5 rounded-full border text-[12px] leading-tight font-bold ${
        critical
          ? 'bg-mcc-critical/15 border-mcc-critical/50 text-rose-300 animate-pulse'
          : 'bg-mcc-caution/15 border-mcc-caution/50 text-amber-300'
      }`}
      title="Mission session token window — API calls auto-refresh before expiry (ENH-06)"
    >
      <TimerReset className="w-3 h-3" />
      <span>Session {mm}:{String(ss).padStart(2, '0')}</span>
    </span>
  );
};

interface MissionHeaderProps {
  satelliteState: SatelliteState;
  viewMode: '3d' | 'groundtrack' | 'mcc' | 'wall' | 'adopt';
  setViewMode: (m: '3d' | 'groundtrack' | 'mcc' | 'wall' | 'adopt') => void;
  isAudioMuted: boolean;
  onToggleAudio: () => void;
  onSelectSpacecraft: (m: SpacecraftModel) => void;
}

/**
 * 3.1 — MissionHeader: brand + spacecraft selector + wall clocks + view
 * toggles + tool nav. Architecture pass: the fifteen modal-open setter
 * props are GONE — nav buttons render from the modal registry
 * (<ModalNavButton>), so the header no longer knows anything about modal
 * state (it used to take 22 props, 15 of them setShow*Modal).
 */
export const MissionHeader: React.FC<MissionHeaderProps> = ({
  satelliteState,
  viewMode,
  setViewMode,
  isAudioMuted,
  onToggleAudio,
  onSelectSpacecraft,
}) => {
  // A02 MINOR-6: the 1 Hz UTC/IST wall clock is owned here (its only consumer)
  // instead of being prop-drilled from App — App no longer re-renders once per
  // second just to repaint these two header spans. Cleaned up on unmount.
  const [missionClockUtc, setMissionClockUtc] = useState('');
  const [missionClockIst, setMissionClockIst] = useState('');
  useEffect(() => {
    const id = setInterval(() => {
      const now = new Date();
      setMissionClockUtc(now.toUTCString().slice(17, 25) + ' UTC');
      setMissionClockIst(
        now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST',
      );
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <header className="h-12 bg-mcc-panel border-b border-mcc-line text-mcc-text px-4 flex items-center justify-between shrink-0 font-mono text-xs z-20 shadow-sm shadow-black/40">
      {/* min-w-0 + capped select width: at preview/narrow widths the full
          model name ("Pixxel Firefly-01 (EO-Hyperspectral) (16U CubeSat)")
          used to squeeze the right cluster until its buttons wrapped to two
          lines inside the fixed h-12 bar. */}
      <div className="flex items-center space-x-3 min-w-0">
        <div className="flex items-center space-x-2 shrink-0">
          <div className="w-7 h-7 bg-gradient-to-tr from-sky-600 to-indigo-600 rounded-lg flex items-center justify-center shadow-md shadow-sky-600/20">
            <Orbit className="w-4 h-4 text-white" />
          </div>
          <span className="font-extrabold text-sm tracking-wider text-mcc-text">
            ORBIT<span className="text-mcc-info">DECK</span>
          </span>
        </div>
        <span className="text-mcc-line shrink-0">|</span>
        <select
          value={satelliteState?.spacecraftModel?.id ?? ''}
          // A11y (audit): the only name this control had was its visual
          // position in the bar — screen readers announced a bare combobox.
          aria-label="Select spacecraft model"
          onChange={(e) => {
            const m = SPACECRAFT_MODELS.find((x) => x.id === e.target.value);
            if (m) onSelectSpacecraft(m);
          }}
          className="bg-mcc-panel2 border border-mcc-line text-mcc-text px-2.5 py-1 min-h-[24px] rounded-lg text-[12px] leading-tight font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent cursor-pointer shadow-sm min-w-0 max-w-[13rem] xl:max-w-none"
        >
          {SPACECRAFT_MODELS.map((model) => (
            <option key={model.id} value={model.id} className="bg-mcc-panel2 text-mcc-text">
              {model.name} ({model.category})
            </option>
          ))}
        </select>
        <button
          onClick={() => openModalId('fleet')}
          aria-label="Open constellation fleet overview"
          className="px-2.5 py-1 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent bg-mcc-panel2 hover:bg-mcc-line text-mcc-text rounded-lg border border-mcc-line text-[12px] leading-tight flex items-center space-x-1.5 transition font-bold shadow-sm whitespace-nowrap shrink-0"
        >
          <Satellite className="w-3.5 h-3.5 text-mcc-info" />
          {/* A02 NIT: count derived from the roster, never a hardcoded 6. */}
          <span>Constellation ({SPACECRAFT_MODELS.length})</span>
        </button>
      </div>

      {/* xl (was lg): the UTC/IST/MET/pass pill is ~400px wide — showing it
          from 1024px squeezed the tool buttons into two-line wraps. Below xl
          the clocks live on the MCC console itself, so hiding is honest. */}
      <div className="hidden xl:flex items-center space-x-4 bg-mcc-void px-4 py-1 rounded-full border border-mcc-line shadow-sm shrink-0">
        <div className="flex items-center space-x-1.5 text-mcc-text font-semibold">
          <Clock className="w-3.5 h-3.5 text-mcc-info" />
          {/* A02 MAJOR-4 (supersedes W35): NO aria-live on the wall clocks — a
              polite live region re-announced every second is SR spam, not an
              affordance. UTC/IST and the mission T+ readouts are visual-only;
              operators who need them can query them on demand. */}
          <span>{missionClockUtc}</span>
        </div>
        <span className="text-mcc-dim">/</span>
        <div className="text-mcc-dim font-medium">
          <span>{missionClockIst}</span>
        </div>
        <span className="text-mcc-dim">/</span>
        <MissionClockChip />
        <span className="text-mcc-dim">/</span>
        <div className="flex items-center space-x-1.5 text-mcc-nominal font-bold">
          <Radio className="w-3.5 h-3.5 text-mcc-nominal animate-pulse" />
          <span>{satelliteState?.activeGroundStation?.name ?? 'No Ground Station'}</span>
          {/* H-2: honest pass state — while in a pass show remaining time;
              otherwise show the AOS countdown. The old hardcoded "-Ns" was
              negative-meaning ("in Ns") but rendered as "-0s" mid-pass. */}
          {satelliteState?.activeGroundStation && (
            <span className="text-mcc-dim font-normal">
              {satelliteState.activeGroundStation.isInPass
                ? `(PASS ${Math.max(0, Math.ceil(satelliteState.activeGroundStation.passDurationSeconds ?? 0))}s)`
                : `(AOS ${Math.max(0, Math.ceil(satelliteState.activeGroundStation.nextPassInSeconds ?? 0))}s)`}
            </span>
          )}
        </div>
      </div>

      {/* Right cluster: min-w-0 + overflow-x-auto — at very narrow widths the
          tools scroll horizontally instead of stacking buttons into two
          lines (the inner groups are shrink-0 so they never wrap). W50: the
          bare overflow used to silently cut the last pill mid-glyph; a right
          edge-fade now signals "more tools to the right" and the container
          stays keyboard-scrollable (shift+wheel). */}
      <div className="relative min-w-0 shrink">
        <div className="flex items-center space-x-2 min-w-0 overflow-x-auto mcc-hscroll">
          <SessionExpiryChip />
          <nav aria-label="Primary views" className="bg-mcc-void rounded-lg p-0.5 border border-mcc-line flex items-center shadow-sm shrink-0">
            <button
              onClick={() => setViewMode('3d')}
              aria-label="Switch to 3D digital twin view"
              aria-pressed={viewMode === '3d'}
              className={`px-2.5 py-0.5 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent rounded-md text-[12px] leading-tight font-mono flex items-center space-x-1 transition ${viewMode === '3d' ? 'bg-mcc-accent text-white font-bold shadow-sm' : 'text-mcc-dim hover:text-mcc-text'}`}
            >
              <Layers className="w-3 h-3" />
              <span>3D Twin</span>
            </button>
            <button
              onClick={() => setViewMode('groundtrack')}
              aria-label="Switch to ground-track map view"
              aria-pressed={viewMode === 'groundtrack'}
              className={`px-2.5 py-0.5 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent rounded-md text-[12px] leading-tight font-mono flex items-center space-x-1 transition ${viewMode === 'groundtrack' ? 'bg-mcc-accent text-white font-bold shadow-sm' : 'text-mcc-dim hover:text-mcc-text'}`}
            >
              <Globe2 className="w-3 h-3" />
              <span>Ground Track</span>
            </button>
            {/* M10: mission-control-center workspace + video-wall big-screen modes */}
            <button
              onClick={() => setViewMode('mcc')}
              aria-label="Switch to MCC console workspace"
              aria-pressed={viewMode === 'mcc'}
              title="Mission Control Center — console positions, sequencer, poll, voice loop"
              className={`px-2.5 py-0.5 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent rounded-md text-[12px] leading-tight font-mono flex items-center space-x-1 transition ${viewMode === 'mcc' ? 'bg-mcc-accent text-white font-bold shadow-sm' : 'text-mcc-dim hover:text-mcc-text'}`}
            >
              <LayoutDashboard className="w-3 h-3" />
              <span>MCC</span>
            </button>
            <button
              onClick={() => setViewMode('wall')}
              aria-label="Switch to video wall big-screen mode"
              aria-pressed={viewMode === 'wall'}
              title="Video wall — control-room big screen (clock, alarms, ground track, sequencer)"
              className={`px-2.5 py-0.5 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent rounded-md text-[12px] leading-tight font-mono flex items-center space-x-1 transition ${viewMode === 'wall' ? 'bg-mcc-accent text-white font-bold shadow-sm' : 'text-mcc-dim hover:text-mcc-text'}`}
            >
              <MonitorPlay className="w-3 h-3" />
              <span>Wall</span>
            </button>
          </nav>
          {/* Registry-driven tool nav (architecture pass): label, icon, exact
              classes and aria text for every trigger live in its modalRegistry
              entry — adding a modal no longer touches this file. Group A sits
              before the audio/voice controls, group B after them (the
              historical visual order, preserved). */}
          <nav aria-label="Tools">{NAV_GROUP_A.map((id) => (
            <ModalNavButton key={id} def={getModalDef(id)} />
          ))}</nav>
          <button onClick={onToggleAudio} aria-label={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'} aria-pressed={isAudioMuted} className="p-1.5 min-h-[24px] min-w-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent bg-mcc-panel2 hover:bg-mcc-line text-mcc-dim hover:text-mcc-text rounded-lg border border-mcc-line transition shadow-sm shrink-0" title={isAudioMuted ? 'Unmute Audio Cues' : 'Mute Audio'}>
            {!isAudioMuted ? <Volume2 className="w-3.5 h-3.5 text-mcc-info" /> : <VolumeX className="w-3.5 h-3.5 text-mcc-dim" />}
          </button>
          {/* ADV-03: voice I/O — spoken alarm callouts toggle + push-to-talk uplink. */}
          <VoiceIOButton />
          {NAV_GROUP_B.map((id) => (
            <ModalNavButton key={id} def={getModalDef(id)} />
          ))}
        </div>
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-mcc-panel to-transparent" />
      </div>
      <footer className="sr-only">Mission header</footer>
    </header>
  );
};
