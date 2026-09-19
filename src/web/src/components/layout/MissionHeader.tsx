import React, { useEffect, useState } from 'react';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import { SatelliteState, SpacecraftModel } from '../../types/satellite';
import {
  Orbit, Sliders, BookOpen, Clock, Radio, Globe2, Layers, Volume2, VolumeX,
  Satellite, Cpu, Terminal, Book, SunMedium, Database, BrainCircuit, Brain,
  TimerReset, Users, Clapperboard, LayoutDashboard, MonitorPlay,
} from 'lucide-react';
import { getApiToken, getApiTokenExpiresInMs } from '../../services/apiAuth';
import { VoiceIOButton } from './VoiceIOButton';
import { useMissionClock } from '../../hooks/useMissionClock';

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
        <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-mcc-caution/15 border border-mcc-caution/50 text-amber-300 animate-pulse">
          HELD
        </span>
      )}
    </div>
  );
};

/** ENH-06: session-expiry chip shown during the final 10 minutes of the JWT.
 *  getApiToken() refreshes with a 5-minute margin, so the chip is advisory —
 *  it tells the operator their session window, and proactive refresh keeps
 *  REST calls alive beyond it. Ticks at 1 Hz; cleaned up on unmount (WEB-B9). */
const SessionExpiryChip: React.FC = () => {
  const [remainingMs, setRemainingMs] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Warm the token so the expiry is known even before the first API call.
    void getApiToken();
    const tick = () => {
      if (!cancelled) setRemainingMs(getApiTokenExpiresInMs());
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (remainingMs === null || remainingMs > 10 * 60 * 1000) return null;
  const mm = Math.floor(remainingMs / 60000);
  const ss = Math.floor((remainingMs % 60000) / 1000);
  const critical = remainingMs < 2 * 60 * 1000;
  return (
    <span
      className={`flex items-center space-x-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${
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
  viewMode: '3d' | 'groundtrack' | 'mcc' | 'wall';
  setViewMode: (m: '3d' | 'groundtrack' | 'mcc' | 'wall') => void;
  isAudioMuted: boolean;
  onToggleAudio: () => void;
  onSelectSpacecraft: (m: SpacecraftModel) => void;
  showInstructorPanel: boolean;
  setShowInstructorPanel: (v: boolean) => void;
  setShowVaultModal: (v: boolean) => void;
  /** ENH-07: open the multiplayer room console. */
  setShowRoomModal: (v: boolean) => void;
  /** ADV-02: Mission Theater (room session replay). */
  setShowTheaterModal: (v: boolean) => void;
  setShowFleetModal: (v: boolean) => void;
  setShowSimulinkModal: (v: boolean) => void;
  setShowCCSDSModal: (v: boolean) => void;
  setShowRulebookModal: (v: boolean) => void;
  setShowSpaceWeatherModal: (v: boolean) => void;
  setShowAuthoringModal: (v: boolean) => void;
  setShowRealDataModal: (v: boolean) => void;
  setShowMLModal: (v: boolean) => void;
  setShowAICoPilotModal: (v: boolean) => void;
  setShowCampaignModal: (v: boolean) => void;
}

/**
 * 3.1 — MissionHeader (80 lines): spacecraft selector + clocks + nav tools
 * Extracted from App.tsx god component (was 619 lines). Keeps App as 120-line shell.
 */
export const MissionHeader: React.FC<MissionHeaderProps> = ({
  satelliteState,
  viewMode,
  setViewMode,
  isAudioMuted,
  onToggleAudio,
  onSelectSpacecraft,
  showInstructorPanel,
  setShowInstructorPanel,
  setShowVaultModal,
  setShowRoomModal,
  setShowTheaterModal,
  setShowFleetModal,
  setShowSimulinkModal,
  setShowCCSDSModal,
  setShowRulebookModal,
  setShowSpaceWeatherModal,
  setShowAuthoringModal,
  setShowRealDataModal,
  setShowMLModal,
  setShowAICoPilotModal,
  setShowCampaignModal,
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
      <div className="flex items-center space-x-3">
        <div className="flex items-center space-x-2">
          <div className="w-7 h-7 bg-gradient-to-tr from-sky-600 to-indigo-600 rounded-lg flex items-center justify-center shadow-md shadow-sky-600/20">
            <Orbit className="w-4 h-4 text-white" />
          </div>
          <span className="font-extrabold text-sm tracking-wider text-mcc-text">
            ORBIT<span className="text-mcc-info">DECK</span>
          </span>
        </div>
        <span className="text-mcc-line">|</span>
        <select
          value={satelliteState.spacecraftModel.id}
          onChange={(e) => {
            const m = SPACECRAFT_MODELS.find((x) => x.id === e.target.value);
            if (m) onSelectSpacecraft(m);
          }}
          className="bg-mcc-panel2 border border-mcc-line text-mcc-text px-2.5 py-1 rounded-lg text-[11px] font-bold focus:outline-none focus:border-mcc-accent cursor-pointer shadow-sm"
        >
          {SPACECRAFT_MODELS.map((model) => (
            <option key={model.id} value={model.id} className="bg-mcc-panel2 text-mcc-text">
              {model.name} ({model.category})
            </option>
          ))}
        </select>
        <button
          onClick={() => setShowFleetModal(true)}
          aria-label="Open constellation fleet overview"
          className="px-2.5 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text rounded-lg border border-mcc-line text-[11px] flex items-center space-x-1.5 transition font-bold shadow-sm"
        >
          <Satellite className="w-3.5 h-3.5 text-mcc-info" />
          {/* A02 NIT: count derived from the roster, never a hardcoded 6. */}
          <span>Constellation ({SPACECRAFT_MODELS.length})</span>
        </button>
      </div>

      <div className="hidden lg:flex items-center space-x-4 bg-mcc-void px-4 py-1 rounded-full border border-mcc-line shadow-sm">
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
          <span>{satelliteState.activeGroundStation.name}</span>
          <span className="text-mcc-dim font-normal">(-{satelliteState.activeGroundStation.nextPassInSeconds.toFixed(0)}s)</span>
        </div>
      </div>

      <div className="flex items-center space-x-2">
        <SessionExpiryChip />
        <div className="bg-mcc-void rounded-lg p-0.5 border border-mcc-line flex items-center shadow-sm">
          <button
            onClick={() => setViewMode('3d')}
            aria-label="Switch to 3D digital twin view"
            aria-pressed={viewMode === '3d'}
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-mono flex items-center space-x-1 transition ${viewMode === '3d' ? 'bg-mcc-accent text-white font-bold shadow-sm' : 'text-mcc-dim hover:text-mcc-text'}`}
          >
            <Layers className="w-3 h-3" />
            <span>3D Twin</span>
          </button>
          <button
            onClick={() => setViewMode('groundtrack')}
            aria-label="Switch to ground-track map view"
            aria-pressed={viewMode === 'groundtrack'}
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-mono flex items-center space-x-1 transition ${viewMode === 'groundtrack' ? 'bg-mcc-accent text-white font-bold shadow-sm' : 'text-mcc-dim hover:text-mcc-text'}`}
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
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-mono flex items-center space-x-1 transition ${viewMode === 'mcc' ? 'bg-mcc-accent text-white font-bold shadow-sm' : 'text-mcc-dim hover:text-mcc-text'}`}
          >
            <LayoutDashboard className="w-3 h-3" />
            <span>MCC</span>
          </button>
          <button
            onClick={() => setViewMode('wall')}
            aria-label="Switch to video wall big-screen mode"
            aria-pressed={viewMode === 'wall'}
            title="Video wall — control-room big screen (clock, alarms, ground track, sequencer)"
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-mono flex items-center space-x-1 transition ${viewMode === 'wall' ? 'bg-mcc-accent text-white font-bold shadow-sm' : 'text-mcc-dim hover:text-mcc-text'}`}
          >
            <MonitorPlay className="w-3 h-3" />
            <span>Wall</span>
          </button>
        </div>
        <button onClick={() => setShowAICoPilotModal(true)} aria-label="Open SARASWATI AI co-pilot" className="flex items-center space-x-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition text-[11px] font-bold shadow" title="SARASWATI — AI Flight Controller Co-Pilot">
          <Brain className="w-3.5 h-3.5" />
          <span>AI Co-Pilot</span>
        </button>
        <button onClick={() => setShowMLModal(true)} aria-label="Open NASA-trained ML anomaly monitor" className="flex items-center space-x-1 px-2.5 py-1 bg-indigo-950/60 hover:bg-indigo-900/70 text-indigo-300 rounded-lg border border-indigo-800/70 transition text-[11px] font-bold shadow-sm" title="NASA-Trained ML Anomaly Detector">
          <BrainCircuit className="w-3.5 h-3.5 text-indigo-300" />
          <span>NASA ML</span>
        </button>
        <button onClick={() => setShowRealDataModal(true)} aria-label="Open real-time ingest feeds" className="flex items-center space-x-1 px-2 py-1 bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-300 rounded-lg border border-emerald-800/70 transition text-[11px] font-bold shadow-sm" title="Real Ingest: NOAA SWPC, ESA OPS-SAT, NASA Telemanom">
          <Database className="w-3.5 h-3.5 text-emerald-400" />
          <span>Real Ingest</span>
        </button>
        <button onClick={() => setShowCampaignModal(true)} aria-label="Open PSLV-C59 campaign orchestrator" className="flex items-center space-x-1 px-2.5 py-1 bg-sky-950/60 hover:bg-sky-900/70 text-sky-300 rounded-lg border border-sky-800/70 transition text-[11px] font-bold shadow-sm" title="4.6 PSLV-C59 Campaign Orchestrator — 10 scenarios T+00:00→T+12:00">
          <Clock className="w-3.5 h-3.5 text-sky-400" />
          <span>Campaign</span>
        </button>
        <button onClick={() => setShowSpaceWeatherModal(true)} aria-label="Open space weather monitor" className="flex items-center space-x-1 px-2 py-1 bg-amber-950/60 hover:bg-amber-900/70 text-amber-300 rounded-lg border border-amber-800/70 transition text-[11px] font-bold shadow-sm" title="Space Weather, Solar Flux & SAA Monitor">
          <SunMedium className="w-3.5 h-3.5 text-amber-400" />
          <span>Space Weather</span>
        </button>
        <button onClick={() => setShowRulebookModal(true)} aria-label="Open flight operations rulebook" className="flex items-center space-x-1 px-2 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text rounded-lg border border-mcc-line transition text-[11px] font-bold shadow-sm" title="Flight Operations Rulebook (FOD Directive)">
          <Book className="w-3.5 h-3.5 text-mcc-caution" />
          <span>FOD</span>
        </button>
        <button onClick={() => setShowCCSDSModal(true)} aria-label="Open CCSDS telemetry packet inspector" className="flex items-center space-x-1 px-2 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text rounded-lg border border-mcc-line transition text-[11px] font-bold shadow-sm" title="CCSDS Space Packet Protocol Telemetry Inspector">
          <Terminal className="w-3.5 h-3.5 text-mcc-info" />
          <span>CCSDS</span>
        </button>
        <button onClick={() => setShowSimulinkModal(true)} aria-label="Open Simulink aerospace architecture viewer" className="flex items-center space-x-1 px-2 py-1 bg-rose-950/60 hover:bg-rose-900/70 text-rose-300 rounded-lg border border-rose-800/70 transition text-[11px] font-bold shadow-sm" title="Simulink / MathWorks Aerospace Architecture">
          <Cpu className="w-3.5 h-3.5 text-rose-400" />
          <span>Simulink</span>
        </button>
        <button onClick={onToggleAudio} aria-label={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'} aria-pressed={isAudioMuted} className="p-1.5 bg-mcc-panel2 hover:bg-mcc-line text-mcc-dim hover:text-mcc-text rounded-lg border border-mcc-line transition shadow-sm" title={isAudioMuted ? 'Unmute Audio Cues' : 'Mute Audio'}>
          {!isAudioMuted ? <Volume2 className="w-3.5 h-3.5 text-mcc-info" /> : <VolumeX className="w-3.5 h-3.5 text-mcc-dim" />}
        </button>
        {/* ADV-03: voice I/O — spoken alarm callouts toggle + push-to-talk uplink. */}
        <VoiceIOButton />
        <button onClick={() => setShowVaultModal(true)} aria-label="Open OrbitDeck knowledge vault" className="flex items-center space-x-1.5 px-2.5 py-1 bg-indigo-950/60 hover:bg-indigo-900/70 text-indigo-300 rounded-lg border border-indigo-800/70 transition text-xs font-bold shadow-sm">
          <BookOpen className="w-3.5 h-3.5 text-indigo-300" />
          <span>Vault</span>
        </button>
        {/* ENH-07: two-seat multiplayer room console. */}
        <button onClick={() => setShowRoomModal(true)} aria-label="Open multiplayer training room" className="flex items-center space-x-1.5 px-2.5 py-1 bg-cyan-950/60 hover:bg-cyan-900/70 text-cyan-300 rounded-lg border border-cyan-800/70 transition text-xs font-bold shadow-sm">
          <Users className="w-3.5 h-3.5 text-mcc-info" />
          <span>Room</span>
        </button>
        {/* ADV-02: Mission Theater — room session journal replay. */}
        <button onClick={() => setShowTheaterModal(true)} aria-label="Open mission theater session replay" className="flex items-center space-x-1.5 px-2.5 py-1 bg-violet-950/60 hover:bg-violet-900/70 text-violet-300 rounded-lg border border-violet-800/70 transition text-xs font-bold shadow-sm">
          <Clapperboard className="w-3.5 h-3.5 text-violet-300" />
          <span>Theater</span>
        </button>
        <button
          onClick={() => setShowInstructorPanel(!showInstructorPanel)}
          aria-label="Open instructor injection panel"
          aria-pressed={showInstructorPanel}
          className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold transition shadow-sm ${showInstructorPanel ? 'bg-mcc-caution text-black border-mcc-caution' : 'bg-mcc-panel2 text-mcc-text border-mcc-line hover:bg-mcc-line'}`}
        >
          <Sliders className="w-3.5 h-3.5" />
          <span>Instructor</span>
        </button>
      </div>
    </header>
  );
};
