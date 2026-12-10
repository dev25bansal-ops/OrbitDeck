import React, { memo, useEffect, useState } from 'react';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import { SatelliteState, SpacecraftModel, finiteCountdownSeconds, isStationInPassByGeometry } from '../../types/satellite';
import {
  Orbit, Clock, Radio, Globe2, Layers, Volume2, VolumeX,
  Satellite, TimerReset, LayoutDashboard, MonitorPlay, BookOpen,
} from 'lucide-react';
import { getApiToken, getApiTokenExpiresInMs } from '../../services/apiAuth';
import { VoiceIOButton } from './VoiceIOButton';
import { useMissionClock } from '../../hooks/useMissionClock';
import { openModalId } from '../../state/modalStore';
import { HeaderToolMenu } from './ModalChrome';

/** M10: MET / T- mission clock chip (M02 module, independent of the sim tick).
 *  Shows T-MM:SS while counting down, T+HHH:MM:SS after liftoff, and an amber
 *  Held label when the clock is on hold. Quiet "MET —" until a countdown starts. */
const MissionClockChip: React.FC = () => {
  const clock = useMissionClock();
  const held = clock.phase === 'HELD';
  const cold = clock.tMinusSeconds === null && clock.metSeconds === 0 && !clock.running;
  const display = clock.tMinusDisplay ?? clock.metDisplay;
  return (
    <div
      className="flex items-center gap-2 whitespace-nowrap"
      title="Mission clock — MET/T- from the MCC mission-clock module (M02)"
      data-testid="mission-clock-chip"
    >
      <span className={`font-mono font-semibold tabular-nums ${held ? 'text-mcc-caution' : 'text-mcc-info'}`}>
        {cold ? 'MET —' : display}
      </span>
      {held && (
        <span className="text-sm font-semibold text-mcc-caution">
          Held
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
      className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1.5 border text-sm leading-tight font-semibold ${
        critical
          ? 'bg-mcc-critical/15 border-mcc-critical/50 text-mcc-critical'
          : 'bg-mcc-caution/15 border-mcc-caution/50 text-mcc-caution'
      }`}
      title="Mission session token window — API calls auto-refresh before expiry (ENH-06)"
    >
      <TimerReset className="w-3 h-3" />
      <span>Session expires in <span className="font-mono tabular-nums">{mm}:{String(ss).padStart(2, '0')}</span></span>
    </span>
  );
};

interface MissionHeaderProps {
  satelliteState: SatelliteState;
  // `landing` is the front-door view: the header still renders on it (the
  // e2e ground-track spec enters bare `/` and clicks "Switch to ground-track
  // map view"), but no segment is active because no button maps to it.
  viewMode: 'landing' | '3d' | 'groundtrack' | 'mcc' | 'wall' | 'adopt';
  setViewMode: (m: 'landing' | '3d' | 'groundtrack' | 'mcc' | 'wall' | 'adopt') => void;
  isAudioMuted: boolean;
  onToggleAudio: () => void;
  onSelectSpacecraft: (m: SpacecraftModel) => void;
}

const VIEW_LINKS = [
  ['3d', '3D Twin', Layers, 'Switch to 3D digital twin view', 'Spacecraft twin'],
  ['groundtrack', 'Ground Track', Globe2, 'Switch to ground-track map view', 'Ground track workspace'],
  ['mcc', 'MCC', LayoutDashboard, 'Switch to MCC console workspace', 'Mission control'],
  ['wall', 'Wall', MonitorPlay, 'Switch to video wall big-screen mode', 'Video wall'],
] as const;

/** Wall clocks run only while the operational readouts are visible (≥1440px wide variant). */
const MissionReadouts: React.FC<{ station: SatelliteState['activeGroundStation'] }> = ({ station }) => {
  const [missionClockUtc, setMissionClockUtc] = useState('');
  const [missionClockIst, setMissionClockIst] = useState('');
  useEffect(() => {
    const tick = () => {
      const now = new Date();
      setMissionClockUtc(now.toUTCString().slice(17, 25) + ' UTC');
      setMissionClockIst(
        now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST',
      );
    };
    let mql: MediaQueryList | null = null;
    try {
      mql = window.matchMedia?.('(min-width: 1440px)') ?? null;
    } catch {
      mql = null;
    }
    if (!mql) {
      tick();
      const id = setInterval(tick, 1000);
      return () => clearInterval(id);
    }
    let id: ReturnType<typeof setInterval> | null = null;
    const sync = () => {
      if (mql!.matches && id === null) {
        tick(); // fill the spans immediately — no blank second on entry
        id = setInterval(tick, 1000);
      } else if (!mql!.matches && id !== null) {
        clearInterval(id);
        id = null;
      }
    };
    sync();
    try {
      mql.addEventListener('change', sync);
      return () => {
        mql!.removeEventListener('change', sync);
        if (id !== null) clearInterval(id);
      };
    } catch {
      // Older Safari spell it addListener; still a valid gate, still cleaned up.
      mql.addListener(sync);
      return () => {
        mql!.removeListener(sync);
        if (id !== null) clearInterval(id);
      };
    }
  }, []);
  const live = station ? isStationInPassByGeometry(station) : false;
  const passLeftSeconds = finiteCountdownSeconds(station?.passDurationSeconds);
  const aosSeconds = finiteCountdownSeconds(station?.nextPassInSeconds);
  return (
    <>
      {/* Compact readout below 1440px: link dot + station + next AOS, so the
          station/link/AOS facts survive the narrow header. The wall clocks
          stay wide-only (they need the 1 Hz tick this component gates).
          Hidden below lg: at ~800px the row is brand + readout + select +
          Fleet + voice/mute + Tools, and the select's min-content crushed
          the readout into the controls (overlap around the Fleet label).
          The full readout returns at lg+; below that the station facts
          live in the MCC status card and ground track. */}
      <div className="hidden min-w-0 items-center gap-2 text-sm text-mcc-dim lg:flex min-[1440px]:hidden">
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ${live ? 'bg-mcc-nominal' : 'bg-mcc-faint'}`}
        />
        <span className="truncate" title={station?.name}>{station?.name ?? 'No Ground Station'}</span>
        <span className="sr-only">{live ? 'LINK LIVE' : 'NO LINK'}</span>
        {station && (
          <span className="shrink-0 whitespace-nowrap font-mono text-mcc-faint tabular-nums">
            {live
              ? (passLeftSeconds !== null ? `PASS ${Math.max(0, Math.ceil(passLeftSeconds))}s LEFT` : '')
              : (aosSeconds !== null ? `(AOS ${Math.max(0, Math.ceil(aosSeconds))}s)` : '')}
          </span>
        )}
      </div>
      <div className="hidden min-w-0 items-center gap-4 text-sm text-mcc-dim min-[1440px]:flex">
      <div className="flex items-center gap-2 whitespace-nowrap font-mono tabular-nums">
        <Clock className="size-4 shrink-0" aria-hidden="true" />
        {/* Read on demand rather than re-announcing every second. */}
        <span>{missionClockUtc}</span>
        <span className="text-mcc-faint">{missionClockIst}</span>
      </div>
      <div className="border-l border-mcc-line pl-4"><MissionClockChip /></div>
      <div className="flex min-w-0 items-center gap-2 border-l border-mcc-line pl-4">
        <Radio
          data-testid="link-state-icon"
          className={`size-4 shrink-0 ${live ? 'text-mcc-nominal' : 'text-mcc-faint'}`}
          aria-hidden="true"
        />
        <span className="truncate" title={station?.name}>{station?.name ?? 'No Ground Station'}</span>
        <span className="sr-only">{live ? 'LINK LIVE' : 'NO LINK'}</span>
        {station && (
          <span className="shrink-0 whitespace-nowrap font-mono text-mcc-faint tabular-nums">
            {live
              ? (passLeftSeconds !== null ? `PASS ${Math.max(0, Math.ceil(passLeftSeconds))}s LEFT` : '')
              : (aosSeconds !== null ? `(AOS ${Math.max(0, Math.ceil(aosSeconds))}s)` : '')}
          </span>
        )}
      </div>
      </div>
    </>
  );
};

export const MissionHeader = memo(({
  satelliteState, viewMode, setViewMode, isAudioMuted, onToggleAudio, onSelectSpacecraft,
}: MissionHeaderProps) => {
  const isAdopt = viewMode === 'adopt';
  const isPublic = viewMode === 'landing' || isAdopt;
  const activeView = VIEW_LINKS.find(([mode]) => mode === viewMode);
  const headerRef = React.useRef<HTMLElement>(null);
  const pendingFocus = React.useRef<MissionHeaderProps['viewMode'] | null>(null);
  const navigate = (mode: MissionHeaderProps['viewMode']) => {
    // Switching between paper and instrument navigation replaces the launcher.
    // Return keyboard focus to its new counterpart, not the document body.
    if (mode !== viewMode) pendingFocus.current = mode;
    setViewMode(mode);
  };
  React.useLayoutEffect(() => {
    if (pendingFocus.current === viewMode) {
      headerRef.current?.querySelector<HTMLButtonElement>(`[data-view-target="${viewMode}"]`)?.focus({ preventScroll: true });
    }
    pendingFocus.current = null;
  }, [viewMode]);
  const brand = (
    // NOT a heading: each view root owns the document's single h1 (Landing
    // hero, adoption section, MCC workspace). A brand h1 here produced two
    // h1s on every public/console view (reviewer finding #3, polish wave) —
    // the original defect this pass set out to fix was a banner h2 preceding
    // any h1, which the view roots' own h1s already satisfy.
    <div className="shrink-0">
      <button
        type="button"
        data-view-target="landing"
        onClick={() => navigate('landing')}
        aria-label="OrbitDeck home"
        className={`flex shrink-0 cursor-pointer items-center gap-2.5 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 ${isPublic ? 'focus-visible:outline-brief-mark' : 'focus-visible:outline-mcc-info'}`}
      >
        <span className={`grid size-8 shrink-0 place-items-center rounded-md ${isPublic ? 'bg-brief-ink text-brief-sheet' : 'border border-mcc-line bg-mcc-panel2 text-mcc-text'}`}>
          <Orbit className="size-5" aria-hidden="true" />
        </span>
        <span className="text-lg font-semibold leading-none">OrbitDeck</span>
      </button>
    </div>
  );
  const views = (
    <nav aria-label="Primary views" className={isPublic
      ? 'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 md:gap-x-5'
      : 'grid w-full grid-cols-[auto_auto_auto_auto] justify-between gap-1 sm:flex sm:w-auto sm:justify-start sm:gap-2'}
    >
      {VIEW_LINKS.map(([mode, label, Icon, ariaLabel]) => (
       <span key={mode} className="contents">
        <button
          type="button"
          data-view-target={mode}
          onClick={() => navigate(mode)}
          aria-label={ariaLabel}
          aria-current={viewMode === mode ? 'page' : undefined}
          className={isPublic
            ? `min-h-11 rounded-md px-1 text-sm font-semibold hover:text-brief-mark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brief-mark ${mode === 'mcc' ? 'od-public-button px-2.5' : 'text-brief-muted'}`
            : `flex min-h-11 items-center justify-center gap-1.5 rounded-md border px-1.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mcc-info sm:px-3 ${viewMode === mode ? 'border-mcc-line-strong bg-mcc-panel2 text-mcc-text' : 'border-transparent text-mcc-dim hover:bg-mcc-panel2 hover:text-mcc-text'}`}
        >
          {!isPublic && <Icon className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />}
          {isPublic && mode === 'mcc' ? 'MCC console' : label}
        </button>
       </span>
      ))}
    </nav>
  );
  const spacecraftControls = (
    <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-initial sm:gap-2">
      <select
        value={satelliteState?.spacecraftModel?.id ?? ''}
        aria-label="Select spacecraft model"
        title={satelliteState?.spacecraftModel?.name}
        onChange={(e) => {
          const model = SPACECRAFT_MODELS.find((item) => item.id === e.target.value);
          if (model) onSelectSpacecraft(model);
        }}
        className="min-h-11 min-w-0 flex-1 cursor-pointer rounded-md border border-mcc-line bg-mcc-panel2 px-2 text-sm text-mcc-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mcc-info sm:max-w-64"
      >
        {SPACECRAFT_MODELS.map((model) => (
          <option key={model.id} value={model.id}>{model.name} ({model.category})</option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => openModalId('fleet')}
        aria-label="Open constellation fleet overview"
        title="Fleet overview"
        className="od-control min-h-11 shrink-0 gap-1.5 px-2"
      >
        <Satellite className="size-4" aria-hidden="true" />
        <span className="hidden sm:inline">Fleet</span>
        <span className="hidden font-mono tabular-nums lg:inline">{SPACECRAFT_MODELS.length}</span>
      </button>
    </div>
  );
  const consoleControls = (
    <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
      <button
        type="button"
        onClick={onToggleAudio}
        aria-label={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'}
        aria-pressed={isAudioMuted}
        className="od-icon-button size-11 shrink-0"
        title={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'}
      >
        {isAudioMuted ? <VolumeX className="size-4" aria-hidden="true" /> : <Volume2 className="size-4" aria-hidden="true" />}
      </button>
      <VoiceIOButton />
      <HeaderToolMenu />
    </div>
  );

  if (isPublic) {
    return (
      <header ref={headerRef} className="relative z-20 shrink-0 border-b border-brief-line bg-brief-sheet text-brief-ink">
        <div className="mx-auto flex max-w-[78rem] flex-wrap items-center justify-between gap-x-8 gap-y-2 px-4 py-2.5 sm:px-6 md:py-3.5 lg:px-8">
          <div className="flex min-w-0 flex-1 basis-full items-center justify-between gap-3 md:basis-auto md:justify-start md:gap-5">
            {brand}
            <button
              type="button"
              aria-current={isAdopt ? 'page' : undefined}
              data-view-target="adopt"
              onClick={() => navigate('adopt')}
              className="inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-semibold text-brief-mark hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brief-mark md:border-l md:border-brief-line md:pl-5"
            >
              <BookOpen className="size-4" aria-hidden="true" /> Adoption guide
            </button>
          </div>
          {views}
        </div>
        {/* Adopt-only utility strip (brief tokens — NOT the old dark console
            strip the polish wave removed): an evaluator arriving on a shared
            ?view=adopt link keeps spacecraft switch, Fleet, audio, voice,
            Tools modals and the session-expiry warning reachable without
            leaving the guide (reviewer finding #2). Landing stays clean —
            the front door never needed console controls. */}
        {isAdopt && (
          <div className="border-t border-brief-line">
            <div className="mx-auto flex max-w-[78rem] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 sm:px-6 lg:px-8">
              {spacecraftControls}
              <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={onToggleAudio}
                  aria-label={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'}
                  aria-pressed={isAudioMuted}
                  className="od-icon-button size-11 shrink-0"
                  title={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'}
                >
                  {isAudioMuted ? <VolumeX className="size-4" aria-hidden="true" /> : <Volume2 className="size-4" aria-hidden="true" />}
                </button>
                <VoiceIOButton />
                <HeaderToolMenu />
                <SessionExpiryChip />
              </div>
            </div>
          </div>
        )}
      </header>
    );
  }

  return (
    <header ref={headerRef} className="relative z-20 shrink-0 border-b border-mcc-line bg-mcc-panel text-mcc-text">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 px-4 py-2 sm:px-6 lg:px-8">
        <div className="flex basis-full items-center gap-3 sm:basis-auto">
          {brand}
          <span className="border-l border-mcc-line pl-3 text-sm font-medium text-mcc-dim">{activeView?.[4]}</span>
        </div>
        <MissionReadouts station={satelliteState?.activeGroundStation} />
        <div className="ml-auto flex w-full min-w-0 items-center justify-between gap-2 lg:w-auto lg:flex-1 lg:justify-end xl:flex-none">
          {spacecraftControls}
          {consoleControls}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-mcc-line bg-mcc-void px-4 py-1 sm:px-6 lg:px-8">
        {views}
        <SessionExpiryChip />
      </div>
    </header>
  );
});
