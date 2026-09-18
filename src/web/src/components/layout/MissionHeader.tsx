import React, { useEffect, useState } from 'react';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import { SatelliteState, SpacecraftModel } from '../../types/satellite';
import {
  Orbit, Sliders, BookOpen, Clock, Radio, Globe2, Layers, Volume2, VolumeX,
  Satellite, Cpu, Terminal, Book, SunMedium, Database, BrainCircuit, Brain,
  TimerReset, Users, Clapperboard,
} from 'lucide-react';
import { getApiToken, getApiTokenExpiresInMs } from '../../services/apiAuth';
import { VoiceIOButton } from './VoiceIOButton';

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
          ? 'bg-rose-50 border-rose-300 text-rose-700 animate-pulse'
          : 'bg-amber-50 border-amber-300 text-amber-800'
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
  missionClockUtc: string;
  missionClockIst: string;
  viewMode: '3d' | 'groundtrack';
  setViewMode: (m: '3d' | 'groundtrack') => void;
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
  missionClockUtc,
  missionClockIst,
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
  return (
    <header className="h-12 bg-white border-b border-slate-300 px-4 flex items-center justify-between shrink-0 font-mono text-xs z-20 shadow-sm">
      <div className="flex items-center space-x-3">
        <div className="flex items-center space-x-2">
          <div className="w-7 h-7 bg-gradient-to-tr from-sky-600 to-indigo-600 rounded-lg flex items-center justify-center shadow-md shadow-sky-600/20">
            <Orbit className="w-4 h-4 text-white" />
          </div>
          <span className="font-extrabold text-sm tracking-wider text-slate-900">
            ORBIT<span className="text-sky-600">DECK</span>
          </span>
        </div>
        <span className="text-slate-300">|</span>
        <select
          value={satelliteState.spacecraftModel.id}
          onChange={(e) => {
            const m = SPACECRAFT_MODELS.find((x) => x.id === e.target.value);
            if (m) onSelectSpacecraft(m);
          }}
          className="bg-slate-50 border border-slate-300 text-sky-800 px-2.5 py-1 rounded-lg text-[11px] font-bold focus:outline-none focus:border-sky-500 cursor-pointer shadow-sm"
        >
          {SPACECRAFT_MODELS.map((model) => (
            <option key={model.id} value={model.id} className="bg-white text-slate-800">
              {model.name} ({model.category})
            </option>
          ))}
        </select>
        <button
          onClick={() => setShowFleetModal(true)}
          aria-label="Open constellation fleet overview"
          className="px-2.5 py-1 bg-slate-50 hover:bg-slate-100 text-slate-700 rounded-lg border border-slate-300 text-[11px] flex items-center space-x-1.5 transition font-bold shadow-sm"
        >
          <Satellite className="w-3.5 h-3.5 text-sky-600" />
          <span>Constellation (6)</span>
        </button>
      </div>

      <div className="hidden lg:flex items-center space-x-4 bg-slate-50 px-4 py-1 rounded-full border border-slate-200 shadow-sm">
        <div className="flex items-center space-x-1.5 text-slate-700 font-semibold">
          <Clock className="w-3.5 h-3.5 text-sky-600" />
          {/* App-shell a11y (W35): polite live region on the UTC clock only — the IST
              clock and the mission T+ readouts are not announced to avoid SR spam. */}
          <span aria-live="polite">{missionClockUtc}</span>
        </div>
        <span className="text-slate-300">/</span>
        <div className="text-slate-500 font-medium">
          <span>{missionClockIst}</span>
        </div>
        <span className="text-slate-300">/</span>
        <div className="flex items-center space-x-1.5 text-emerald-700 font-bold">
          <Radio className="w-3.5 h-3.5 text-emerald-600 animate-pulse" />
          <span>{satelliteState.activeGroundStation.name}</span>
          <span className="text-slate-400 font-normal">(-{satelliteState.activeGroundStation.nextPassInSeconds.toFixed(0)}s)</span>
        </div>
      </div>

      <div className="flex items-center space-x-2">
        <SessionExpiryChip />
        <div className="bg-slate-100 rounded-lg p-0.5 border border-slate-300 flex items-center shadow-sm">
          <button
            onClick={() => setViewMode('3d')}
            aria-label="Switch to 3D digital twin view"
            aria-pressed={viewMode === '3d'}
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-mono flex items-center space-x-1 transition ${viewMode === '3d' ? 'bg-sky-600 text-white font-bold shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            <Layers className="w-3 h-3" />
            <span>3D Twin</span>
          </button>
          <button
            onClick={() => setViewMode('groundtrack')}
            aria-label="Switch to ground-track map view"
            aria-pressed={viewMode === 'groundtrack'}
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-mono flex items-center space-x-1 transition ${viewMode === 'groundtrack' ? 'bg-sky-600 text-white font-bold shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            <Globe2 className="w-3 h-3" />
            <span>Ground Track</span>
          </button>
        </div>
        <button onClick={() => setShowAICoPilotModal(true)} aria-label="Open SARASWATI AI co-pilot" className="flex items-center space-x-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition text-[11px] font-bold shadow" title="SARASWATI — AI Flight Controller Co-Pilot">
          <Brain className="w-3.5 h-3.5" />
          <span>AI Co-Pilot</span>
        </button>
        <button onClick={() => setShowMLModal(true)} aria-label="Open NASA-trained ML anomaly monitor" className="flex items-center space-x-1 px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 rounded-lg border border-indigo-300 transition text-[11px] font-bold shadow-sm" title="NASA-Trained ML Anomaly Detector">
          <BrainCircuit className="w-3.5 h-3.5 text-indigo-600" />
          <span>NASA ML</span>
        </button>
        <button onClick={() => setShowRealDataModal(true)} aria-label="Open real-time ingest feeds" className="flex items-center space-x-1 px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-lg border border-emerald-300 transition text-[11px] font-bold shadow-sm" title="Real Ingest: NOAA SWPC, ESA OPS-SAT, NASA Telemanom">
          <Database className="w-3.5 h-3.5 text-emerald-600" />
          <span>Real Ingest</span>
        </button>
        <button onClick={() => setShowCampaignModal(true)} aria-label="Open PSLV-C59 campaign orchestrator" className="flex items-center space-x-1 px-2.5 py-1 bg-sky-50 hover:bg-sky-100 text-sky-800 rounded-lg border border-sky-300 transition text-[11px] font-bold shadow-sm" title="4.6 PSLV-C59 Campaign Orchestrator — 10 scenarios T+00:00→T+12:00">
          <Clock className="w-3.5 h-3.5 text-sky-600" />
          <span>Campaign</span>
        </button>
        <button onClick={() => setShowSpaceWeatherModal(true)} aria-label="Open space weather monitor" className="flex items-center space-x-1 px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg border border-amber-300 transition text-[11px] font-bold shadow-sm" title="Space Weather, Solar Flux & SAA Monitor">
          <SunMedium className="w-3.5 h-3.5 text-amber-600" />
          <span>Space Weather</span>
        </button>
        <button onClick={() => setShowRulebookModal(true)} aria-label="Open flight operations rulebook" className="flex items-center space-x-1 px-2 py-1 bg-slate-50 hover:bg-slate-100 text-slate-700 rounded-lg border border-slate-300 transition text-[11px] font-bold shadow-sm" title="Flight Operations Rulebook (FOD Directive)">
          <Book className="w-3.5 h-3.5 text-amber-600" />
          <span>FOD</span>
        </button>
        <button onClick={() => setShowCCSDSModal(true)} aria-label="Open CCSDS telemetry packet inspector" className="flex items-center space-x-1 px-2 py-1 bg-slate-50 hover:bg-slate-100 text-slate-700 rounded-lg border border-slate-300 transition text-[11px] font-bold shadow-sm" title="CCSDS Space Packet Protocol Telemetry Inspector">
          <Terminal className="w-3.5 h-3.5 text-sky-600" />
          <span>CCSDS</span>
        </button>
        <button onClick={() => setShowSimulinkModal(true)} aria-label="Open Simulink aerospace architecture viewer" className="flex items-center space-x-1 px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-800 rounded-lg border border-rose-300 transition text-[11px] font-bold shadow-sm" title="Simulink / MathWorks Aerospace Architecture">
          <Cpu className="w-3.5 h-3.5 text-rose-600" />
          <span>Simulink</span>
        </button>
        <button onClick={onToggleAudio} aria-label={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'} aria-pressed={isAudioMuted} className="p-1.5 bg-slate-50 hover:bg-slate-100 text-slate-500 hover:text-slate-800 rounded-lg border border-slate-300 transition shadow-sm" title={isAudioMuted ? 'Unmute Audio Cues' : 'Mute Audio'}>
          {!isAudioMuted ? <Volume2 className="w-3.5 h-3.5 text-sky-600" /> : <VolumeX className="w-3.5 h-3.5 text-slate-400" />}
        </button>
        {/* ADV-03: voice I/O — spoken alarm callouts toggle + push-to-talk uplink. */}
        <VoiceIOButton />
        <button onClick={() => setShowVaultModal(true)} aria-label="Open OrbitDeck knowledge vault" className="flex items-center space-x-1.5 px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 rounded-lg border border-indigo-300 transition text-xs font-bold shadow-sm">
          <BookOpen className="w-3.5 h-3.5 text-indigo-600" />
          <span>Vault</span>
        </button>
        {/* ENH-07: two-seat multiplayer room console. */}
        <button onClick={() => setShowRoomModal(true)} aria-label="Open multiplayer training room" className="flex items-center space-x-1.5 px-2.5 py-1 bg-cyan-50 hover:bg-cyan-100 text-cyan-800 rounded-lg border border-cyan-300 transition text-xs font-bold shadow-sm">
          <Users className="w-3.5 h-3.5 text-cyan-600" />
          <span>Room</span>
        </button>
        {/* ADV-02: Mission Theater — room session journal replay. */}
        <button onClick={() => setShowTheaterModal(true)} aria-label="Open mission theater session replay" className="flex items-center space-x-1.5 px-2.5 py-1 bg-violet-50 hover:bg-violet-100 text-violet-800 rounded-lg border border-violet-300 transition text-xs font-bold shadow-sm">
          <Clapperboard className="w-3.5 h-3.5 text-violet-600" />
          <span>Theater</span>
        </button>
        <button
          onClick={() => setShowInstructorPanel(!showInstructorPanel)}
          aria-label="Open instructor injection panel"
          aria-pressed={showInstructorPanel}
          className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold transition shadow-sm ${showInstructorPanel ? 'bg-amber-600 text-white border-amber-600' : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'}`}
        >
          <Sliders className="w-3.5 h-3.5" />
          <span>Instructor</span>
        </button>
      </div>
    </header>
  );
};
