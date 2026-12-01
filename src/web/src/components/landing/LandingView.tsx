/**
 * LandingView — the public front door at bare `/`.
 *
 * THE GAP THIS CLOSES. A cold visitor met a running cockpit with no statement
 * of the product, or a dismissible banner doing the job of a page. This view is
 * the page: two acts, the problem class (over real, credited NASA footage) and
 * what the product does about it (over the Mission Control B-roll).
 *
 * COPY DISCIPLINE — every sentence here is checkable, and the assertions are
 * deliberately narrow:
 *  - The footage is NASA, not OrbitDeck. The visible caption says so: it
 *    ILLUSTRATES the class of problem, it is not a recording of this product
 *    or of these missions using it. NASA is credited visibly beside both clips.
 *  - The two step counts are COMPUTED from the imports (`SUPPORTED_FAULT_TYPES`,
 *    `SCENARIO_LIBRARY`), never literals — a scenario added to the library and
 *    not to this page's prose cannot happen.
 *  - No customer names, no revenue, no market sizing, no invented statistics.
 *    "A flatsat campaign costs weeks" is the problem framing the brief asked
 *    for, stated as a general fact about the class of hardware tests.
 *
 * ROUTING. Doors are PROPS (callbacks) like ColdEntryBanner: this component
 * holds NO router and no store. App decides what "console" / "adoption guide" /
 * "pricing" / "FMECA" mean. The only link rendered here is to the console,
 * because "what does it do" should end with somewhere to go.
 *
 * MEDIA (PERF-01 + WCAG 2.2.2) — this is the load-bearing part; read it before
 * touching the clips.
 *  - Act 1 (Apollo 13) is a 62-minute documentary. A LANDING VISIT MUST NEVER
 *    AUTOPLAY IT. `preload="none"` is not a download guard either: a video with
 *    a `src` and `autoPlay` ignores preload and buffers the film. So the act-1
 *    <video> ships with NO `src` and NO `autoplay`, shows only the poster, and
 *    a visible "Play NASA footage" button sets the source and starts it. A
 *    second press (or reaching the end of the clip) stops it and unloads the
 *    source. No loop.
 *  - Act 2 (Mission Control B-roll) is short. It may autoplay ONLY when the
 *    visitor has not asked for reduced motion, and it is stopped by a visible
 *    toggle — WCAG 2.2.2 asks for a mechanism to stop auto-starting motion, so
 *    the control is always rendered while the clip could be moving.
 *  - Both fall back to a poster-only still under `prefers-reduced-motion:
 *    reduce` (the AAR confetti guard's matchMedia pattern, same shape).
 */
import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ShieldAlert, FlaskConical, MonitorPlay, FileCheck2, Pause, Play } from 'lucide-react';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { SCENARIO_LIBRARY } from '../../scenarios/scenarioLibrary';
// Media constants live in the sibling module so this file exports only the
// component (`react/only-export-components` — same split as the AAR folder).
import { ACT_ONE_MEDIA, ACT_TWO_MEDIA } from './landingMedia';

/**
 * `prefers-reduced-motion: reduce` check, same shape as the AAR confetti guard.
 * Returns false in jsdom/private mode where matchMedia is absent, so the
 * reduced-motion branch is opt-in on evidence, not assumed.
 */
function prefersReducedMotion(): boolean {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export interface LandingViewProps {
  /** Open the live MCC console ('mcc' view). */
  onOpenConsole: () => void;
  /** Open the adoption guide ('adopt' view). */
  onOpenAdoption: () => void;
  /** Open the plans & pricing modal. */
  onOpenPricing: () => void;
  /** Open the FMECA mapping modal. */
  onOpenFmeca: () => void;
}

export const LandingView: React.FC<LandingViewProps> = ({
  onOpenConsole,
  onOpenAdoption,
  onOpenPricing,
  onOpenFmeca,
}) => {
  // Landings are the one place the user is expected to READ. Reduced motion is
  // read once on mount — the pattern is the AAR confetti guard, not a listener.
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion());
  useEffect(() => {
    // Re-read on mount only (state initializer ran once); this effect exists so
    // the value is correct after HMR and under StrictMode double-mount.
    setReducedMotion(prefersReducedMotion());
  }, []);

  // ── Act 1: user-initiated only. `actOnePlaying` gates whether the <video>
  // carries a src at all. Default false = poster only, zero video bytes.
  const [actOnePlaying, setActOnePlaying] = useState(false);
  const actOneVideoRef = useRef<HTMLVideoElement | null>(null);
  // ── Act 2: autoplays only when motion is allowed; this records an explicit
  // user pause so the toggle can stop it (and a resume can restart it).
  const [actTwoPaused, setActTwoPaused] = useState(false);
  const actTwoVideoRef = useRef<HTMLVideoElement | null>(null);

  // Counts from the imports, never literals. If either source changes, the page
  // changes — which is the only honest way to state a shipped count.
  const faultTypeCount = SUPPORTED_FAULT_TYPES.length;
  const scenarioCount = SCENARIO_LIBRARY.length;

  // Whether the act-2 clip is actually allowed to be moving right now.
  const actTwoCanAutoplay = !reducedMotion && !actTwoPaused;

  const handleActOneToggle = () => {
    const video = actOneVideoRef.current;
    if (actOnePlaying) {
      // Second press: stop, and drop the source so the buffer can be released.
      video?.pause();
      setActOnePlaying(false);
      return;
    }
    setActOnePlaying(true);
    // The src is only in the DOM after this state lands; play on the next frame.
    // `play()` returns a promise that rejects when the browser blocks it — the
    // visible poster + control remain the fallback, so swallow only that.
    window.setTimeout(() => {
      actOneVideoRef.current?.play().catch(() => undefined);
    }, 0);
  };

  const handleActTwoToggle = () => {
    const next = !(reducedMotion || actTwoPaused);
    if (next) {
      actTwoVideoRef.current?.pause();
      setActTwoPaused(true);
    } else {
      setActTwoPaused(false);
      // If motion is allowed again, resume from the beginning of the B-roll.
      window.setTimeout(() => {
        const v = actTwoVideoRef.current;
        if (!v) return;
        v.currentTime = 0;
        v.play().catch(() => undefined);
      }, 0);
    }
  };

  return (
    <main
      id="main-content"
      data-testid="landing-view"
      className="flex-1 min-h-0 overflow-y-auto bg-mcc-void text-mcc-text font-sans"
    >
      {/* ACT 1 — the problem, over real footage. Poster + explicit play control;
          the film never loads until the visitor asks for it. */}
      <section
        aria-label="The problem"
        className="relative min-h-[480px] md:min-h-[560px] flex flex-col justify-center overflow-hidden"
      >
        <figure className="absolute inset-0 m-0">
          <video
            ref={actOneVideoRef}
            // PERF-01: `src` is attached ONLY while playing. Undefined omits the
            // attribute entirely, so the poster loads and no video bytes do.
            src={actOnePlaying ? ACT_ONE_MEDIA.src : undefined}
            preload="none"
            poster={ACT_ONE_MEDIA.poster}
            // No autoplay, no loop: this is a 62-minute documentary.
            muted
            playsInline
            aria-label="NASA archival footage of the Apollo 13 splashdown and recovery"
            className="absolute inset-0 w-full h-full object-cover"
            data-testid="landing-clip-act1"
            onEnded={() => setActOnePlaying(false)}
          />
          <div className="absolute inset-0 bg-gradient-to-r from-black/80 via-black/55 to-black/20" aria-hidden />
          {/* Single flex footer inside figure: credit + opt-in play control wrap
              cleanly at 375px instead of colliding across bottom corners. */}
          <div className="absolute inset-x-0 bottom-3 z-20 flex flex-wrap items-center justify-between gap-2 px-6 md:px-12">
            <figcaption className="text-[10px] font-mono text-white/85 bg-black/65 px-2 py-1">
              {ACT_ONE_MEDIA.credit}
            </figcaption>
            <button
              type="button"
              onClick={handleActOneToggle}
              aria-pressed={actOnePlaying}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-white/60 text-white bg-black/65 hover:bg-white/20 transition-colors"
            >
              {actOnePlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" /> Stop NASA footage
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" aria-hidden="true" /> Play NASA footage
                </>
              )}
            </button>
          </div>
        </figure>
        <div className="relative z-10 max-w-2xl px-6 pt-10 pb-24 sm:pb-20 md:px-12 space-y-4">
          <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-white/80 border border-white/25 px-2 py-0.5 inline-block bg-black/45">
            OrbitDeck — satellite fault rehearsal
          </p>
          <h1 className="text-2xl md:text-4xl font-bold leading-tight text-white">
            A fault arrives faster than the procedure for it.
          </h1>
          <p className="text-sm md:text-base leading-relaxed text-white/90 max-w-[62ch]">
            You cannot inject a fault into flying hardware on demand. A flatsat campaign costs
            weeks the team does not have, and it arrives too late to change the design it was
            meant to test.
          </p>
          {/* The VISIBLE disclaimer the brief requires: this footage illustrates
              the class of problem — it is not a recording of OrbitDeck, and not a
              recording of these missions using it. */}
          <p className="text-[11px] leading-relaxed text-white/85 bg-black/60 border-l-2 border-white/40 pl-3 pr-2 py-1.5 max-w-[64ch]">
            The footage above is NASA archival film, shown to illustrate the class of problem — a
            fault that arrives faster than the team's procedure for it. It is not a recording of
            OrbitDeck, and not a recording of these missions using it.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={onOpenConsole}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold font-mono bg-mcc-info text-mcc-void hover:bg-white transition-colors"
            >
              Open the console <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onOpenAdoption}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-white/40 text-white hover:bg-white/10 transition-colors"
            >
              How a team adopts it
            </button>
          </div>
        </div>
      </section>

      {/* ACT 2 — what it does. Asymmetric on purpose: the left half is an
          instrument board (what the run produces, in its own units — no
          invented numbers), the right half is the procedure as a numbered
          rail because "inject → work → keep" genuinely is a sequence. The
          three identical rounded cards this replaces read as a SaaS template
          and buried the counts inside prose. */}
      <section
        aria-label="What OrbitDeck does"
        className="relative"
      >
        <div className="absolute inset-0 overflow-hidden" aria-hidden>
          <figure className="absolute inset-0 m-0">
            <video
              ref={actTwoVideoRef}
              // Same PERF-01 guard: preload="none" + poster. Unlike act 1, this
              // short B-roll may autoplay — but only when motion is allowed.
              preload="none"
              poster={ACT_TWO_MEDIA.poster}
              autoPlay={actTwoCanAutoplay}
              muted
              loop
              playsInline
              aria-label="NASA archival footage of Apollo Mission Control operations"
              className="absolute inset-0 w-full h-full object-cover"
              data-testid="landing-clip-act2"
            >
              <source src={ACT_TWO_MEDIA.src} type="video/mp4" />
            </video>
            <figcaption className="absolute bottom-2 left-3 z-10 text-[10px] font-mono text-white/70 bg-black/40 px-1.5 py-0.5">
              {ACT_TWO_MEDIA.credit}
            </figcaption>
          </figure>
          <div className="absolute inset-0 bg-mcc-void/92" />
        </div>
        {/* WCAG 2.2.2: a page-level control to stop the auto-starting B-roll.
            Deliberately OUTSIDE the aria-hidden media wrapper above — a control
            inside an aria-hidden subtree is invisible to assistive tech and
            unfocusable, which would leave the stop mechanism unreachable.
            Rendered regardless of motion preference. */}
        <button
          type="button"
          onClick={handleActTwoToggle}
          aria-pressed={actTwoPaused}
          aria-label={actTwoPaused ? 'Play background footage' : 'Pause background footage'}
          data-testid="landing-act2-toggle"
          className="absolute top-3 right-3 z-20 inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono border border-mcc-line text-mcc-text bg-mcc-panel/90 hover:bg-mcc-panel2 transition-colors"
        >
          {actTwoPaused ? (
            <><Play className="w-3 h-3" aria-hidden="true" /> Play background</>
          ) : (
            <><Pause className="w-3 h-3" aria-hidden="true" /> Pause background</>
          )}
        </button>

        <div className="relative z-10 px-6 py-10 md:px-12 md:py-12 grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:gap-12">
          {/* Left: the instrument board — what a finished run hands you. */}
          <div className="space-y-4 min-w-0">
            <h2 className="text-lg md:text-2xl font-bold max-w-[30ch]">
              A run that ends in evidence, not a memory.
            </h2>
            <div className="border border-mcc-line bg-mcc-void/80 font-mono">
              <div className="mcc-tile-head px-3 py-1.5 flex items-center justify-between">
                <span className="mcc-label">AFTER-ACTION RECORD — ONE RUN</span>
                <span className="text-[10px] text-mcc-dim tabular-nums">STORED · SIGNED</span>
              </div>
              <dl className="divide-y divide-mcc-line/60">
                <div className="flex items-baseline justify-between px-3 py-2 gap-3">
                  <dt className="text-[11px] text-mcc-dim">Fault models available to inject</dt>
                  <dd className="mcc-readout text-xl font-bold text-mcc-text tabular-nums">{faultTypeCount}</dd>
                </div>
                <div className="flex items-baseline justify-between px-3 py-2 gap-3">
                  <dt className="text-[11px] text-mcc-dim">Bundled scenarios a team can run</dt>
                  <dd className="mcc-readout text-xl font-bold text-mcc-text tabular-nums">{scenarioCount}</dd>
                </div>
                <div className="flex items-baseline justify-between px-3 py-2 gap-3">
                  <dt className="text-[11px] text-mcc-dim">What the record carries</dt>
                  <dd className="text-[11px] text-mcc-text text-right">score · timeline · mistakes · baseline</dd>
                </div>
                <div className="flex items-baseline justify-between px-3 py-2 gap-3">
                  <dt className="text-[11px] text-mcc-dim">How a reviewer checks it</dt>
                  <dd className="text-[11px] text-mcc-text text-right">RS256 bundle — no account needed</dd>
                </div>
              </dl>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onOpenPricing}
                className="inline-flex items-center px-3 py-1.5 text-xs font-mono border border-mcc-line text-mcc-text hover:bg-mcc-panel2 transition-colors"
              >
                Plans &amp; pricing
              </button>
              <button
                type="button"
                onClick={onOpenFmeca}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-mcc-line text-mcc-text hover:bg-mcc-panel2 transition-colors"
              >
                <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                Map your FMECA
              </button>
            </div>
          </div>

          {/* Right: the procedure rail — a real sequence, numbered. */}
          <ol className="space-y-0 border-l-2 border-mcc-line min-w-0">
            <li className="relative pl-5 pb-6">
              <span className="absolute -left-[9px] top-0 w-4 h-4 border-2 border-mcc-info bg-mcc-void" aria-hidden="true" />
              <h3 className="text-sm font-bold flex items-center gap-2">
                <FlaskConical className="w-4 h-4 text-mcc-info" aria-hidden="true" />
                Inject a declared fault
              </h3>
              <p className="text-xs leading-relaxed text-mcc-dim mt-1 max-w-[52ch]">
                Pick one of {faultTypeCount} modelled fault types and drop it into the digital
                twin. Deterministic and repeatable — no hardware on the bench.
              </p>
            </li>
            <li className="relative pl-5 pb-6">
              <span className="absolute -left-[9px] top-0 w-4 h-4 border-2 border-mcc-info bg-mcc-void" aria-hidden="true" />
              <h3 className="text-sm font-bold flex items-center gap-2">
                <MonitorPlay className="w-4 h-4 text-mcc-info" aria-hidden="true" />
                Work the procedure
              </h3>
              <p className="text-xs leading-relaxed text-mcc-dim mt-1 max-w-[52ch]">
                The team runs the response at a mission-control console against one of{' '}
                {scenarioCount} bundled scenarios — the same steps, alarms and decision points as
                the real procedure.
              </p>
            </li>
            <li className="relative pl-5">
              <span className="absolute -left-[9px] top-0 w-4 h-4 border-2 border-mcc-nominal bg-mcc-void" aria-hidden="true" />
              <h3 className="text-sm font-bold flex items-center gap-2">
                <FileCheck2 className="w-4 h-4 text-mcc-nominal" aria-hidden="true" />
                Keep the record
              </h3>
              <p className="text-xs leading-relaxed text-mcc-dim mt-1 max-w-[52ch]">
                Every run ends with a scored, server-stored after-action record — a durable,
                cryptographically verifiable artifact a reviewer can re-check, not a slide deck.
              </p>
            </li>
          </ol>
        </div>
      </section>

      {/* The B-roll credit sits below the fold-level caption in the act-2 figure;
          this footer credit repeats it for the case where the clip is hidden by
          the overlay — a credit must be reachable, not clipped. */}
      <footer className="border-t border-mcc-line px-6 py-3 text-[10px] font-mono text-mcc-faint md:px-12">
        Act 2 footage: {ACT_TWO_MEDIA.credit}. Act 1 footage: {ACT_ONE_MEDIA.credit}.{' '}
        NASA media, public domain.
      </footer>
    </main>
  );
};

export default LandingView;
