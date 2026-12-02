/**
 * LandingView — the public front door at bare `/`.
 *
 * DESIGN DIRECTION (Two-Pass Studio Plan):
 *  - Hero: dark obsidian left column (#070c15) paired with an Isar-style
 *    right-offset 16:9 orbital CubeSat deployment stage (`lg:w-2/3 lg:left-1/3`)
 *    feathered into `#070c15` by a multi-stop scrim — zero black pillarboxes,
 *    zero muddy text over bright frames, zero tracked ALL-CAPS template chrome.
 *  - Center stage: `<FaultRehearsalPreview />` — visitors inject a real fault,
 *    watch the SVG oscilloscope trip the alarm, and run the recovery step
 *    inline before opening the full workspace.
 *  - Act 2: asymmetric 12-col split combining a framed 16:9 Mission Evaluation
 *    Room B-roll monitor (integrated WCAG 2.2.2 Pause header, never floating on
 *    a seam) + the verifiable After-Action Record spec board + 3-step sequence.
 *
 * HONESTY & TEST INVARIANTS (pinned by LandingView.test.tsx):
 *  - Counts (`faultTypeCount`, `scenarioCount`) computed from imports.
 *  - Visible disclaimer naming NASA footage as illustration only.
 *  - Both NASA credits visible; ZERO '$' or '%' anywhere in the copy.
 *  - Act 1 `<video>` has NO `src` / `autoplay` until the visitor clicks Play.
 *  - Act 2 `autoPlay` gated on `!reducedMotion && !actTwoPaused`.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ShieldAlert, Pause, Play } from 'lucide-react';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { SCENARIO_LIBRARY } from '../../scenarios/scenarioLibrary';
import { ACT_ONE_MEDIA, ACT_TWO_MEDIA } from './landingMedia';
import { FaultRehearsalPreview } from './FaultRehearsalPreview';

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
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion());
  useEffect(() => {
    setReducedMotion(prefersReducedMotion());
  }, []);

  const [actOnePlaying, setActOnePlaying] = useState(false);
  const actOneVideoRef = useRef<HTMLVideoElement | null>(null);
  const [actTwoPaused, setActTwoPaused] = useState(false);
  const actTwoVideoRef = useRef<HTMLVideoElement | null>(null);
  // FRONTEND-I5 (audit, VERIFIED High): act-2's <source> used to render from
  // first paint, and `preload="none"` cannot stop an autoplay-allowed video
  // from fetching once a src exists — so the ~17 MB B-roll downloaded on first
  // paint while still below the fold (act 1 already defers until press).
  // Latch the source behind a viewport check: render <source> only once the
  // monitor is near the viewport. The poster (29 KB) stays eager as the
  // placeholder. NO IntersectionObserver (jsdom; ancient browsers) degrades to
  // the eager src — a dead black monitor is worse than a download, and the
  // I5 suite pins both paths (deferred when the API exists, eager when not).
  const [actTwoInView, setActTwoInView] = useState<boolean>(
    () => typeof IntersectionObserver === 'undefined',
  );
  useEffect(() => {
    if (actTwoInView) return;
    const el = actTwoVideoRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setActTwoInView(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        // Latch: once near the viewport the clip stays loadable (scrolling
        // back up must not tear down a playing video).
        setActTwoInView(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
    // The latch is one-way (false → true); re-running on actTwoInView would
    // re-observe after the disconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const faultTypeCount = SUPPORTED_FAULT_TYPES.length;
  const scenarioCount = SCENARIO_LIBRARY.length;
  // I6: under reduced motion nothing autoplays, so the toggle's resting state
  // is PAUSED — the honest label is "Play background footage". A visitor who
  // explicitly presses play opts in (actTwoPaused=false + !reducedMotion, or
  // an explicit play under reduced motion, handled below), and the control
  // then offers Pause. `actTwoPlaying` is the single source for BOTH the
  // button's label/aria and the video's autoplay gate.
  const [actTwoUserPlaying, setActTwoUserPlaying] = useState(false);
  const actTwoPlaying = actTwoUserPlaying || (!reducedMotion && !actTwoPaused);
  const actTwoCanAutoplay = !reducedMotion && !actTwoPaused;

  const handleActOneToggle = () => {
    const video = actOneVideoRef.current;
    if (actOnePlaying) {
      video?.pause();
      setActOnePlaying(false);
      return;
    }
    setActOnePlaying(true);
    window.setTimeout(() => {
      actOneVideoRef.current?.play().catch(() => undefined);
    }, 0);
  };

  const handleActTwoToggle = () => {
    // I6: the ACTION follows the ACTUAL state (`actTwoPlaying`), not a
    // pause-first assumption. Under reduced motion the clip rests paused, so
    // the first press is a deliberate opt-in PLAY — previously the same press
    // called pause() and flipped the label to "Play" on a clip that had never
    // started, and the label claimed "Pause background footage" while nothing
    // was moving.
    if (actTwoPlaying) {
      actTwoVideoRef.current?.pause();
      setActTwoPaused(true);
      setActTwoUserPlaying(false);
    } else {
      setActTwoPaused(false);
      setActTwoUserPlaying(true);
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
      className="flex-1 min-h-0 overflow-y-auto bg-mcc-void text-mcc-text"
    >
      {/* ── HERO (Act 1): editorial dark canvas + right-offset 16:9 orbital footage ── */}
      <section
        aria-label="The problem"
        className="relative min-h-[520px] lg:min-h-[600px] flex flex-col justify-between overflow-hidden border-b border-mcc-line"
      >
        {/* Offset 16:9 media stage: full width on narrow screens, right 2/3 on desktop */}
        <figure className="absolute inset-0 lg:left-[30%] m-0">
          <video
            ref={actOneVideoRef}
            src={actOnePlaying ? ACT_ONE_MEDIA.src : undefined}
            preload="none"
            poster={ACT_ONE_MEDIA.poster}
            muted
            playsInline
            aria-label="NASA footage of Dellingr CubeSat deployment in low Earth orbit"
            className="w-full h-full object-cover"
            data-testid="landing-clip-act1"
            onEnded={() => setActOnePlaying(false)}
          />
          {/* Multi-stop directional scrim dissolving cleanly into #070c15 (solid
              across the first 10% so no subpixel vertical seam shows at left-[30%]) */}
          <div
            className="hidden lg:block absolute inset-0"
            style={{
              background:
                'linear-gradient(90deg, #070c15 0%, #070c15 10%, rgba(7,12,21,0.9) 28%, rgba(7,12,21,0.5) 56%, rgba(7,12,21,0.16) 100%)',
            }}
            aria-hidden
          />
          <div
            className="lg:hidden absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, rgba(7,12,21,0.78) 0%, rgba(7,12,21,0.68) 60%, #070c15 100%)',
            }}
            aria-hidden
          />
          <div
            className="hidden lg:block absolute inset-x-0 bottom-0 h-28"
            style={{
              background: 'linear-gradient(180deg, rgba(7,12,21,0) 0%, #070c15 100%)',
            }}
            aria-hidden
          />
        </figure>

        {/* Copy column */}
        <div className="relative z-10 max-w-6xl w-full mx-auto px-6 md:px-10 pt-12 pb-6 lg:pt-20 lg:pb-10">
          <div className="max-w-xl space-y-5">
            <p className="text-sm font-medium text-mcc-info">
              Pre-launch fault rehearsal for small-satellite teams
            </p>
            <h1 className="font-display text-3xl sm:text-5xl lg:text-[3.35rem] font-bold tracking-[-0.025em] leading-[1.06] text-white">
              A fault arrives faster than the procedure for it.
            </h1>
            <p className="text-base leading-relaxed text-slate-200 max-w-[54ch]">
              You cannot inject a fault into flying hardware on demand. A flatsat campaign costs
              weeks the team does not have, and arrives too late to change the design it was
              meant to test.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onOpenConsole}
                className="px-5 py-2.5 text-sm font-semibold bg-mcc-info text-mcc-void hover:bg-white transition-colors cursor-pointer"
              >
                Open the console
              </button>
              <button
                type="button"
                onClick={onOpenAdoption}
                className="px-5 py-2.5 text-sm font-medium border border-white/25 bg-mcc-void/60 text-white hover:bg-white/10 hover:border-white/45 transition-colors cursor-pointer"
              >
                How a team adopts it
              </button>
            </div>
          </div>
        </div>

        {/* Bottom media bar: disclaimer + credit + explicit opt-in play control */}
        <div className="relative z-10 max-w-6xl w-full mx-auto px-6 md:px-10 pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1 max-w-[60ch]">
            <p className="text-xs leading-relaxed text-mcc-dim">
              The footage above is NASA archival film, shown to illustrate the class of problem —
              a fault that arrives faster than the team's procedure for it. It is not a recording of
              OrbitDeck, and not a recording of these missions using it.
            </p>
            <p className="text-[11px] font-mono text-mcc-faint">
              {ACT_ONE_MEDIA.credit}
            </p>
          </div>
          <button
            type="button"
            onClick={handleActOneToggle}
            aria-pressed={actOnePlaying}
            className="self-start sm:self-end shrink-0 inline-flex items-center gap-2 px-3.5 py-2 text-xs font-mono border border-white/30 text-white bg-mcc-panel/85 hover:bg-mcc-panel2 hover:border-white/60 transition-colors cursor-pointer"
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
      </section>

      {/* ── INTERACTIVE PRODUCT STAGE: prove what OrbitDeck does on first scroll ── */}
      <section aria-label="Interactive fault rehearsal preview" className="border-b border-mcc-line bg-mcc-void">
        <div className="max-w-6xl mx-auto px-6 md:px-10 py-14 space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2 max-w-[58ch]">
              <h2 className="font-display text-2xl md:text-3xl font-bold tracking-[-0.02em] text-white">
                Rehearse subsystem failures in the browser.
              </h2>
              <p className="text-sm leading-relaxed text-mcc-dim">
                Select a fault preset below to watch telemetry cross its redline, trip the alarm
                queue, and clear through an operator uplink.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs font-mono text-mcc-dim shrink-0">
              <span>{faultTypeCount} modelled faults</span>
              <span className="text-mcc-line-strong">/</span>
              <span>{scenarioCount} bundled scenarios</span>
            </div>
          </div>

          <FaultRehearsalPreview onOpenConsole={onOpenConsole} />
        </div>
      </section>

      {/* ── ACT 2: Workflow sequence + Mission Evaluation Room monitor + AAR spec ── */}
      <section aria-label="What OrbitDeck does" className="bg-mcc-panel/35">
        <div className="max-w-6xl mx-auto px-6 md:px-10 py-16 grid gap-12 lg:grid-cols-12 items-start">
          {/* Left 5 cols: framed 16:9 NASA B-roll monitor + commercial/FMECA doors */}
          <div className="lg:col-span-5 space-y-6">
            <div className="border border-mcc-line-strong bg-mcc-panel overflow-hidden">
              <div className="bg-mcc-panel2 border-b border-mcc-line px-3 py-2 flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono text-mcc-dim truncate">
                  {ACT_TWO_MEDIA.credit}
                </span>
                <button
                  type="button"
                  onClick={handleActTwoToggle}
                  // I6: the accessible NAME and the action follow the ACTUAL
                  // playing state (`actTwoPlaying`): under reduced motion the
                  // clip rests stopped, so the control reads "Play background
                  // footage" and its press calls play(). aria-pressed keeps
                  // its already-pinned here-meaning polarity (pressed =
                  // paused) so the shipped contract in LandingView.test.tsx
                  // is unchanged.
                  aria-pressed={actTwoPaused}
                  aria-label={actTwoPlaying ? 'Pause background footage' : 'Play background footage'}
                  data-testid="landing-act2-toggle"
                  className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono border border-mcc-line text-mcc-text bg-mcc-void hover:bg-mcc-panel transition-colors cursor-pointer"
                >
                  {actTwoPlaying ? (
                    <><Pause className="w-3 h-3" aria-hidden="true" /> Pause</>
                  ) : (
                    <><Play className="w-3 h-3" aria-hidden="true" /> Play</>
                  )}
                </button>
              </div>
              <figure className="relative aspect-video m-0 bg-black">
                <video
                  ref={actTwoVideoRef}
                  preload="none"
                  poster={ACT_TWO_MEDIA.poster}
                  autoPlay={actTwoInView && actTwoCanAutoplay}
                  muted
                  loop
                  playsInline
                  aria-label="NASA footage of the Orion Mission Evaluation Room"
                  className="w-full h-full object-cover"
                  data-testid="landing-clip-act2"
                >
                  {/* FRONTEND-I5: no <source> until the monitor is near the
                      viewport (see actTwoInView above) — an unset source is the
                      only thing that actually stops the fetch. */}
                  {actTwoInView && <source src={ACT_TWO_MEDIA.src} type="video/mp4" />}
                </video>
                <figcaption className="sr-only">{ACT_TWO_MEDIA.credit}</figcaption>
              </figure>
            </div>

            <div className="border border-mcc-line bg-mcc-void font-mono">
              <div className="bg-mcc-panel2 border-b border-mcc-line px-3.5 py-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-mcc-text">
                  After-action output
                </span>
                {/* N6: the claim is conditional, not flat. The signed AAR
                    export answers 501 NO_RS256_KEYS on a deployment with no
                    RSA pair, and an HS256-only deployment cannot issue a
                    publicly verifiable signature at all — the badge names
                    the requirement instead of asserting the capability. */}
                <span className="text-[11px] text-mcc-nominal">RS256-signed when a key pair is configured</span>
              </div>
              <dl className="divide-y divide-mcc-line/60 text-xs">
                <div className="flex items-baseline justify-between px-3.5 py-2.5 gap-3">
                  <dt className="text-mcc-dim">Fault models in twin</dt>
                  <dd className="mcc-readout text-base font-bold text-mcc-text tabular-nums">{faultTypeCount}</dd>
                </div>
                <div className="flex items-baseline justify-between px-3.5 py-2.5 gap-3">
                  <dt className="text-mcc-dim">Bundled scenarios</dt>
                  <dd className="mcc-readout text-base font-bold text-mcc-text tabular-nums">{scenarioCount}</dd>
                </div>
                <div className="flex items-baseline justify-between px-3.5 py-2.5 gap-3">
                  <dt className="text-mcc-dim">Artifact contents</dt>
                  <dd className="text-mcc-text text-right">Score, duration, mistakes, baseline</dd>
                </div>
                <div className="flex items-baseline justify-between px-3.5 py-2.5 gap-3">
                  <dt className="text-mcc-dim">External review</dt>
                  <dd className="text-mcc-text text-right">Public verification without an account</dd>
                </div>
              </dl>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onOpenPricing}
                className="px-4 py-2 text-xs font-mono font-medium border border-mcc-line-strong text-mcc-text bg-mcc-panel hover:bg-mcc-panel2 transition-colors cursor-pointer"
              >
                Plans &amp; pricing
              </button>
              <button
                type="button"
                onClick={onOpenFmeca}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-mono font-medium border border-mcc-line-strong text-mcc-text bg-mcc-panel hover:bg-mcc-panel2 transition-colors cursor-pointer"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-mcc-info" aria-hidden="true" />
                Map your FMECA
              </button>
            </div>
          </div>

          {/* Right 7 cols: Three-step operational sequence (editorial rows, zero generic SaaS cards) */}
          <div className="lg:col-span-7 space-y-6">
            <h2 className="font-display text-2xl md:text-3xl font-bold tracking-[-0.02em] text-white">
              A run that ends in evidence, not a memory.
            </h2>

            <ol className="divide-y divide-mcc-line border-t border-b border-mcc-line">
              <li className="py-6 grid sm:grid-cols-[3.5rem_1fr] gap-3 items-baseline">
                <span className="font-mono text-sm font-bold text-mcc-info">01</span>
                <div className="space-y-1.5">
                  <h3 className="font-display text-lg font-semibold text-white">
                    Inject a declared fault
                  </h3>
                  <p className="text-sm leading-relaxed text-mcc-dim max-w-[56ch]">
                    Pick one of {faultTypeCount} modelled fault types and inject it into the
                    deterministic spacecraft twin. Repeatable on demand — no hardware on the bench.
                  </p>
                </div>
              </li>
              <li className="py-6 grid sm:grid-cols-[3.5rem_1fr] gap-3 items-baseline">
                <span className="font-mono text-sm font-bold text-mcc-info">02</span>
                <div className="space-y-1.5">
                  <h3 className="font-display text-lg font-semibold text-white">
                    Work the procedure
                  </h3>
                  <p className="text-sm leading-relaxed text-mcc-dim max-w-[56ch]">
                    Your operators respond inside a mission-control console against one of{' '}
                    {scenarioCount} bundled scenarios — working the real alarm thresholds, console
                    positions, and recovery commands.
                  </p>
                </div>
              </li>
              <li className="py-6 grid sm:grid-cols-[3.5rem_1fr] gap-3 items-baseline">
                <span className="font-mono text-sm font-bold text-mcc-nominal">03</span>
                <div className="space-y-1.5">
                  <h3 className="font-display text-lg font-semibold text-white">
                    Keep the record
                  </h3>
                  <p className="text-sm leading-relaxed text-mcc-dim max-w-[56ch]">
                    Every run writes a scored, server-stored after-action record that a flight
                    readiness reviewer can verify cryptographically — not a slide deck.
                  </p>
                </div>
              </li>
            </ol>
          </div>
        </div>
      </section>

      {/* Public-domain attribution footer */}
      <footer className="border-t border-mcc-line px-6 md:px-10 py-4 text-xs font-mono text-mcc-faint">
        <div className="max-w-6xl mx-auto">
          Act 1 footage: {ACT_ONE_MEDIA.credit}. Act 2 footage: {ACT_TWO_MEDIA.credit}. NASA media,
          public domain.
        </div>
      </footer>
    </main>
  );
};

export default LandingView;
