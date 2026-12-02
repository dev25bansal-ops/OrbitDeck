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
import { HeaderToolMenu } from './ModalChrome';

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
      className={`flex items-center space-x-1 px-2 py-0.5 border text-[12px] leading-tight font-bold ${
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
  // `landing` is the front-door view: the header still renders on it (the
  // e2e ground-track spec enters bare `/` and clicks "Switch to ground-track
  // map view"), but no segment is active because no button maps to it.
  viewMode: 'landing' | '3d' | 'groundtrack' | 'mcc' | 'wall' | 'adopt';
  setViewMode: (m: 'landing' | '3d' | 'groundtrack' | 'mcc' | 'wall' | 'adopt') => void;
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
  // I7: the cluster renders `hidden 2xl:flex` (min-width: 1536px), so on any
  // narrower viewport the interval was a per-second wake-up painting spans the
  // browser never shows. Gate it on the same media query as the CSS; when the
  // viewport crosses 1536px the interval arms and one immediate tick fills the
  // spans, and it disarms again on the way back down. No matchMedia support
  // (jsdom, ancient browsers) degrades to always ticking — the spans still
  // exist and the try/catch pattern matches prefersReducedMotion elsewhere.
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
      mql = window.matchMedia?.('(min-width: 1536px)') ?? null;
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
  const isLanding = viewMode === 'landing';
  return (
    // Below md the header takes two rows (brand+select+fleet, then the
    // view switch and controls right-aligned). On the landing view, spacecraft
    // controls stay hidden so a first-time visitor meets a calm startup bar
    // while keeping every primary view route accessible.
    <header className="min-h-12 bg-mcc-void border-b border-mcc-line text-mcc-text px-3 md:px-6 py-1.5 md:py-0 flex flex-col md:flex-row md:flex-nowrap md:items-center justify-between gap-y-1.5 md:gap-y-0 md:gap-x-3 shrink-0 font-mono text-xs z-20">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 overflow-hidden">
        <button
          type="button"
          onClick={() => setViewMode('landing')}
          aria-label="OrbitDeck home"
          className="flex items-center gap-2 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent cursor-pointer"
        >
          <div className="w-6 h-6 border border-mcc-line-strong flex items-center justify-center bg-mcc-panel2">
            <Orbit className="w-3.5 h-3.5 text-mcc-info" aria-hidden />
          </div>
          <span className="font-bold text-[13px] tracking-[0.14em] text-mcc-text">
            ORBIT<span className="text-mcc-dim">DECK</span>
          </span>
        </button>
        {!isLanding && (
          <>
            <span className="w-px h-5 bg-mcc-line shrink-0" aria-hidden />
            <select
              value={satelliteState?.spacecraftModel?.id ?? ''}
              // A11y (audit): the only name this control had was its visual
              // position in the bar — screen readers announced a bare combobox.
              aria-label="Select spacecraft model"
              onChange={(e) => {
                const m = SPACECRAFT_MODELS.find((x) => x.id === e.target.value);
                if (m) onSelectSpacecraft(m);
              }}
              className="bg-transparent border border-mcc-line text-mcc-text pl-2 pr-6 h-8 rounded-none text-[12px] leading-tight font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent cursor-pointer min-w-0 flex-1 max-w-[10.5rem] xl:max-w-[19rem] truncate"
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
              className="px-2 h-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent text-mcc-dim hover:text-mcc-text border border-mcc-line hover:border-mcc-line-strong text-[12px] leading-tight flex items-center gap-1.5 transition-colors shrink-0"
            >
              <Satellite className="w-3.5 h-3.5" aria-hidden />
              {/* Label collapses to the count on narrow widths so the bar never
                  overflows into the view switch (the collision the pills caused). */}
              <span className="hidden lg:inline">Fleet</span>
              <span className="tabular-nums">{SPACECRAFT_MODELS.length}</span>
            </button>
          </>
        )}
      </div>

      {/* 2xl (was xl): the UTC/IST/MET/pass cluster is ~420px wide — showing it
          at 1280px alongside the 19rem select and view labels exceeded 1280px
          and squeezed the left cluster until Fleet overlapped 3D Twin. */}
      {!isLanding && (
        <div className="hidden 2xl:flex items-center space-x-4 bg-mcc-void px-4 py-1 border border-mcc-line shrink-0">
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
          {/* N8: the pulse respects prefers-reduced-motion (the F8 scan fences
              components/mcc only, so this outlier needed its own companion
              class). The text state below, not this colour/pulse, is what
              carries the "linked" meaning to a screen reader. */}
          <Radio
            data-testid="link-state-icon"
            className="w-3.5 h-3.5 text-mcc-nominal animate-pulse motion-reduce:animate-none"
            aria-hidden
          />
          <span>{satelliteState?.activeGroundStation?.name ?? 'No Ground Station'}</span>
          {/* N8: text equivalent for the colour+pulse link state, so colour is
              not the sole carrier. Visually hidden: the station name and the
              green dot already say "linked" to sighted operators, but a screen
              reader heard only a station name. */}
          <span className="sr-only">
            {satelliteState?.activeGroundStation ? 'LINK LIVE' : 'NO LINK'}
          </span>
          {/* N8 + H-2: passDurationSeconds is DECREMENTED by the producer
              (physicsEngine.updateGroundStations: `passDurationSeconds -=
              stepSeconds` until LOS) — it is REMAINING pass time, so the chip
              says LEFT; the bare "(PASS 192s)" read exactly like a duration.
              Without a station the AOS countdown is meaningless, so no state
              suffix renders. */}
          {satelliteState?.activeGroundStation && (
            <span className="text-mcc-dim font-normal">
              {satelliteState.activeGroundStation.isInPass
                ? `PASS ${Math.max(0, Math.ceil(satelliteState.activeGroundStation.passDurationSeconds ?? 0))}s LEFT`
                : `(AOS ${Math.max(0, Math.ceil(satelliteState.activeGroundStation.nextPassInSeconds ?? 0))}s)`}
            </span>
          )}
        </div>
      </div>
      )}

      {/* Right cluster: view switch + tools menu + (on operational views) audio/voice.
          When viewMode === 'landing', hide cockpit-only audio/voice/session controls
          so a first-time visitor meets a clean startup navigation bar. */}
      <div className="flex items-center gap-2 shrink-0 self-end md:self-auto">
        {!isLanding && <SessionExpiryChip />}
        <nav
          aria-label="Primary views"
          className="flex items-center border border-mcc-line shrink-0"
        >
          {([
            ['3d', '3D Twin', Layers, 'Switch to 3D digital twin view'],
            ['groundtrack', 'Ground Track', Globe2, 'Switch to ground-track map view'],
            ['mcc', 'MCC', LayoutDashboard, 'Switch to MCC console workspace'],
            ['wall', 'Wall', MonitorPlay, 'Switch to video wall big-screen mode'],
          ] as const).map(([mode, label, Icon, ariaLabel]) => {
            const active = viewMode === mode;
            return (
              <button
                key={mode}
                onClick={() => setViewMode(mode)}
                aria-label={ariaLabel}
                aria-pressed={active}
                className={`h-8 px-2.5 flex items-center gap-1.5 text-[12px] font-mono border-r border-mcc-line last:border-r-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent focus-visible:z-10 ${
                  active
                    ? 'bg-mcc-panel2 text-mcc-text font-semibold shadow-[inset_0_-2px_0_0_var(--color-mcc-accent)]'
                    : 'text-mcc-dim hover:text-mcc-text hover:bg-mcc-panel'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden />
                <span className="hidden lg:inline">{label}</span>
              </button>
            );
          })}
        </nav>
        {/* I13: the Tools menu is flight-only — every NAV_HEADER entry is a console
            surface (ML, campaign, rulebook, CCSDS, instructor, pilot report, …). The
            front-door entries (plans & pricing, FMECA mapping) live on the landing
            page itself and are deliberately NOT in NAV_HEADER (see modalRegistry.tsx
            on the `fmeca` def). So on landing the trigger hides with the other
            cockpit controls above, and no flight tool is offered before entry. */}
        {!isLanding && <HeaderToolMenu />}
        {!isLanding && (
          <>
            <button
              onClick={onToggleAudio}
              aria-label={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'}
              aria-pressed={isAudioMuted}
              className="h-8 w-8 flex items-center justify-center border border-mcc-line text-mcc-dim hover:text-mcc-text hover:border-mcc-line-strong transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent shrink-0"
              title={isAudioMuted ? 'Unmute audio cues' : 'Mute audio cues'}
            >
              {!isAudioMuted ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            </button>
            <VoiceIOButton />
          </>
        )}
      </div>
      <footer className="sr-only">Mission header</footer>
    </header>
  );
};
