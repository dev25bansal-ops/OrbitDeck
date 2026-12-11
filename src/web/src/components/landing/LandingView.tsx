import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Pause, Play } from 'lucide-react';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { SCENARIO_LIBRARY } from '../../scenarios/scenarioLibrary';
import type { FDIRScenario } from '../../types/satellite';
import { ACT_ONE_MEDIA, ACT_TWO_MEDIA } from './landingMedia';
import { FaultRehearsalPreview } from './FaultRehearsalPreview';
import { PilotSection } from './PilotSection';
import { SpacecraftFilm } from './SpacecraftFilm';
import { LANDING_PILOT_HASH } from './viewRouting';

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export interface LandingViewProps {
  onOpenConsole: () => void;
  onStartSampleDrill: (scenario: FDIRScenario) => void;
  onOpenAdoption: () => void;
  onOpenPricing: () => void;
  onOpenFmeca: () => void;
}

/** Public flight brief: the product first, contextual material last. */
export function LandingView({ onOpenConsole, onStartSampleDrill, onOpenAdoption, onOpenPricing, onOpenFmeca }: LandingViewProps) {
  const faultCount = SUPPORTED_FAULT_TYPES.length;
  const scenarioCount = SCENARIO_LIBRARY.length;
  const sampleDrill = SCENARIO_LIBRARY.find((scenario) => scenario.id === 'SCN-ADCS-01');
  const rehearsalRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash === '#rehearsal') rehearsalRef.current?.scrollIntoView?.();
  }, []);

  return (
    <main id="main-content" tabIndex={-1} data-testid="landing-view" className="od-landing od-public flex-1 min-h-0 overflow-y-auto">
      <section className="od-container od-hero" aria-label="OrbitDeck overview">
        <div>
          <p className="od-overline">Mission rehearsal for small-satellite teams</p>
          <h1>Practice satellite faults safely, before launch.</h1>
          <p className="od-lede">
            Run a simulated fault in a physics-based model of the satellite, work the recovery checklist, and review how the team responded.
            No flight hardware or headset required.
          </p>
          <p className="od-lede">For university CubeSat labs and teams building small satellites.</p>
          <div className="od-hero-actions">
            {sampleDrill && (
              <button type="button" className="od-public-button od-public-primary" onClick={() => onStartSampleDrill(sampleDrill)}>
                Run a sample drill <ArrowRight size={17} aria-hidden="true" />
              </button>
            )}
            <a href={LANDING_PILOT_HASH} className="od-public-button">Scope a pilot</a>
          </div>
          <button type="button" className="od-text-link" onClick={onOpenConsole}>Open the console</button>
        </div>
        <SpacecraftFilm />
      </section>

      <section id="rehearsal" ref={rehearsalRef} tabIndex={-1} aria-label="Interactive fault rehearsal preview" className="od-landing-section od-section-sheet">
        <div className="od-container">
          <div className="od-section-head">
            <div>
              <h2>See the fault. Work the response.</h2>
              <p>Try the walkthrough below to see how the signal changes. The full sample drill uses the simulator and scores the recovery checklist.</p>
            </div>
            <div className="od-model-counts">
              <span>{faultCount} modelled faults</span>
              <span>{scenarioCount} bundled scenarios</span>
            </div>
          </div>
          <FaultRehearsalPreview onOpenConsole={onOpenConsole} />
        </div>
      </section>

      <section aria-label="What OrbitDeck does" className="od-landing-section">
        <div className="od-container od-evidence-grid">
          <div>
            <h2>Leave with a record of the rehearsal.</h2>
            <p className="od-evidence-lede">Review the score, the time taken, and the mistakes recorded during the run. Use the debrief to decide what to rehearse next.</p>
            <div className="od-evidence-signing">
              <strong>RS256-signed when a key pair is configured</strong>
              Stored runs can be shared for verification on a configured gateway. A signature verifies the record, not flight readiness.
            </div>
          </div>
          <ol className="od-flow">
            <li>
              <span aria-hidden="true">01</span>
              <div><h3>Inject a fault</h3><p>Choose one of {faultCount} modelled fault types in a physics-based model of the satellite.</p></div>
            </li>
            <li>
              <span aria-hidden="true">02</span>
              <div><h3>Follow the recovery procedure</h3><p>Work through one of {scenarioCount} bundled scenarios with simulated alarms and commands.</p></div>
            </li>
            <li>
              <span aria-hidden="true">03</span>
              <div><h3>Debrief the result</h3><p>Compare the decisions, checklist completion, and score before you run the exercise again.</p></div>
            </li>
          </ol>
        </div>
      </section>

      <PilotSection onOpenFmeca={onOpenFmeca} onOpenAdoption={onOpenAdoption} onOpenPricing={onOpenPricing} />
      <LandingArchive />
      <footer className="od-landing-footer">
        <div className="od-container">
          <div><strong className="od-footer-brand">OrbitDeck</strong> <span className="od-footer-note ml-2">Simulation, not flight control.</span></div>
          <span className="od-footer-note">Archive footage: NASA media, public domain.</span>
        </div>
      </footer>
    </main>
  );
}

function LandingArchive() {
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  useEffect(() => setReducedMotion(prefersReducedMotion()), []);
  // Act-1 intent/event split, mirroring act 2: actOneWanted is click intent
  // and gates only the src binding and the play effect below; actOnePlaying
  // is written by the element's onPlay/onPause/onEnded events (plus the
  // catch/onError failure latches, as in act 2), so the label and
  // aria-pressed can never claim playback while the element is still
  // loading (clip.paused). The pause/ended handlers also withdraw the
  // intent, clearing the src as the old playing-gated binding did on
  // those events, so a later press re-runs the play effect.
  const [actOneWanted, setActOneWanted] = useState(false);
  const [actOnePlaying, setActOnePlaying] = useState(false);
  const [actOneUnavailable, setActOneUnavailable] = useState(false);
  const actOneVideoRef = useRef<HTMLVideoElement>(null);
  const actOnePlayAttempt = useRef(0);
  const [actTwoPaused, setActTwoPaused] = useState(false);
  const [actTwoPlaying, setActTwoPlaying] = useState(false);
  const [actTwoUnavailable, setActTwoUnavailable] = useState(false);
  const actTwoVideoRef = useRef<HTMLVideoElement>(null);
  const actTwoPlayAttempt = useRef(0);
  const [actTwoSourceReady, setActTwoSourceReady] = useState(() => typeof IntersectionObserver === 'undefined');
  const actTwoCanAutoplay = !reducedMotion && !actTwoPaused && !actTwoUnavailable;
  // Explicit-play intent for act 2 ONLY (the reduced-motion press path):
  // clicking Play while paused asks this effect to call play() after the
  // gated <source> commits. It never drives the visible label — actTwoPlaying
  // above is set exclusively by the element's onPlay/onPause/onEnded events,
  // and this flag clears as soon as that play attempt settles.
  const [actTwoPlayRequested, setActTwoPlayRequested] = useState(false);

  useEffect(() => {
    if (actTwoSourceReady) return;
    const video = actTwoVideoRef.current;
    if (!video || typeof IntersectionObserver === 'undefined') {
      setActTwoSourceReady(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setActTwoSourceReady(true);
    });
    observer.observe(video);
    return () => observer.disconnect();
  }, [actTwoSourceReady]);

  useEffect(() => {
    // Effects run after the conditional src is committed: the src binding is
    // gated on the intent flag, not on the (event-derived) playing state.
    if (!actOneWanted || actOneUnavailable) return;
    const video = actOneVideoRef.current;
    if (!video) return;
    const attempt = ++actOnePlayAttempt.current;
    void video.play().catch(() => {
      if (attempt !== actOnePlayAttempt.current) return;
      setActOneUnavailable(true);
      setActOnePlaying(false);
      setActOneWanted(false);
    });
  }, [actOneWanted, actOneUnavailable]);
  useEffect(() => {
    if (!actTwoPlayRequested || actTwoUnavailable) return;
    const video = actTwoVideoRef.current;
    if (!video) return;
    video.currentTime = 0;
    const attempt = ++actTwoPlayAttempt.current;
    void video.play().catch(() => {
      if (attempt !== actTwoPlayAttempt.current) return;
      setActTwoUnavailable(true);
      setActTwoPlaying(false);
    });
    setActTwoPlayRequested(false);
  }, [actTwoPlayRequested, actTwoUnavailable]);

  const toggleActOne = () => {
    if (actOneUnavailable) return;
    if (actOnePlaying) {
      actOnePlayAttempt.current++;
      actOneVideoRef.current?.pause();
      setActOneWanted(false);
    } else if (actOneWanted) {
      // A play press is still pending (no `play` event yet, clip.paused):
      // the visible label is still "Play", so this press is another play
      // intent, not a pause. Leave the live attempt alone — no attempt
      // bump and no false→true toggle: the toggle batches back to the
      // same `true`, so the effect deps would never change and no second
      // play() would run, while the bump would make the first attempt's
      // catch stale. Intent staying `true` keeps the original play()
      // promise authoritative: its catch still latches unavailable (and
      // withdraws the intent) if it rejects, and a later `play` event
      // flips the label as usual.
    } else {
      setActOneWanted(true);
    }
  };
  const toggleActTwo = () => {
    if (actTwoUnavailable) return;
    if (actTwoPlaying) {
      actTwoPlayAttempt.current++;
      actTwoVideoRef.current?.pause();
      setActTwoPaused(true);
    } else {
      setActTwoPaused(false);
      setActTwoSourceReady(true);
      setActTwoPlayRequested(true);
    }
  };

  return (
    <section className="od-landing-section" aria-labelledby="archive-title">
      <div className="od-container">
        <div className="od-section-head">
          <div>
            <h2 id="archive-title">Orbital operations archive</h2>
            <p>NASA footage is shown to illustrate the class of problem. It is not a recording of OrbitDeck, and not a recording of these missions using it.</p>
          </div>
        </div>
        <div className="od-reference-grid">
          <figure className="od-reference-card">
            <video
              ref={actOneVideoRef}
              src={actOneWanted && !actOneUnavailable ? ACT_ONE_MEDIA.src : undefined}
              poster={ACT_ONE_MEDIA.poster}
              preload="none"
              playsInline
              muted
              aria-label="NASA footage of Dellingr CubeSat deployment in low Earth orbit"
              data-testid="landing-clip-act1"
              onPlay={() => setActOnePlaying(true)}
              onPause={() => { setActOnePlaying(false); setActOneWanted(false); }}
              onEnded={() => { setActOnePlaying(false); setActOneWanted(false); }}
              onError={() => { setActOneUnavailable(true); setActOnePlaying(false); setActOneWanted(false); }}
            />
            <figcaption>
              <span>{ACT_ONE_MEDIA.credit}</span>
              {actOneUnavailable ? (
                <span className="od-flight-film-unavailable" role="status">Preview unavailable — loads from an external archive</span>
              ) : (
                <button type="button" className="od-public-button" onClick={toggleActOne} aria-pressed={actOnePlaying}>
                  {actOnePlaying ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
                  {actOnePlaying ? 'Stop NASA footage' : 'Play NASA footage'}
                </button>
              )}
            </figcaption>
          </figure>
          <figure className="od-reference-card">
            <video
              ref={actTwoVideoRef}
              poster={ACT_TWO_MEDIA.poster}
              preload="none"
              autoPlay={actTwoSourceReady && actTwoCanAutoplay}
              loop
              playsInline
              muted
              aria-label="NASA footage of the Orion Mission Evaluation Room"
              data-testid="landing-clip-act2"
              onPlay={() => setActTwoPlaying(true)}
              onPause={() => setActTwoPlaying(false)}
              onEnded={() => setActTwoPlaying(false)}
              onError={() => { setActTwoUnavailable(true); setActTwoPlaying(false); }}
            >
              {/* A resource-selection failure (404/DNS) fires the non-bubbling
                  `error` event at this <source>, never at the <video> — the
                  video's onError above never runs (Chrome). The same handler
                  on the source latches unavailable; once latched, the gate
                  unmounts the source, so no second event can follow. */}
              {actTwoSourceReady && !actTwoUnavailable && (
                <source
                  src={ACT_TWO_MEDIA.src}
                  type="video/mp4"
                  onError={() => { setActTwoUnavailable(true); setActTwoPlaying(false); }}
                />
              )}
            </video>
            <figcaption>
              <span>{ACT_TWO_MEDIA.credit}</span>
              {actTwoUnavailable ? (
                <span className="od-flight-film-unavailable" role="status">Preview unavailable — loads from an external archive</span>
              ) : (
                <button type="button" className="od-public-button" onClick={toggleActTwo} aria-pressed={actTwoPaused}
                  aria-label={actTwoPlaying ? 'Pause background footage' : 'Play background footage'} data-testid="landing-act2-toggle">
                  {actTwoPlaying ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
                  {actTwoPlaying ? 'Pause' : 'Play'}
                </button>
              )}
            </figcaption>
          </figure>
        </div>
      </div>
    </section>
  );
}

export default LandingView;
