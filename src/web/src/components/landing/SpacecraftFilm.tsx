import { useEffect, useId, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';

const BRIEF_ASSETS = `${import.meta.env.BASE_URL}brief/`;
// Every URL this film loads is spelled out in this block — the one place to
// audit. These are local `brief/` assets. The landing page's only external
// runtime dependencies are the NASA archive URLs pinned in `landingMedia.ts`
// (rendered by LandingArchive in LandingView.tsx); the self-host vs accept
// decision for those is pending (parent) — do not add further external
// runtime dependencies, and do not change those URLs without that decision.
const FILM = `${BRIEF_ASSETS}spacecraft-orbit.mp4`;
const POSTER = `${BRIEF_ASSETS}spacecraft-orbit.webp`;
const LEGACY_STILL = `${BRIEF_ASSETS}spacecraft-plate.webp`;
type FilmIntent = 'auto' | 'play' | 'pause';

/** Decorative offline camera animation, separate from any running simulation. */
export function SpacecraftFilm() {
  const filmId = useId();
  const film = useRef<HTMLVideoElement>(null);
  const playAttempt = useRef(0);
  const [intent, setIntent] = useState<FilmIntent>('auto');
  const [posterReady, setPosterReady] = useState(false);
  const [poster, setPoster] = useState(POSTER);
  const [autoAllowed, setAutoAllowed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const video = film.current;
    const attemptRef = playAttempt;
    return () => {
      attemptRef.current++;
      if (video?.hasAttribute('src')) video.pause();
    };
  }, []);

  useEffect(() => {
    if (!posterReady || intent !== 'auto' || unavailable) return;
    const video = film.current;
    if (!video) return;
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const network = (navigator as Navigator & { connection?: EventTarget & { saveData?: boolean } }).connection;
    const supportsObservation = typeof IntersectionObserver !== 'undefined';
    let visible = !supportsObservation;
    const update = () => setAutoAllowed(visible && !document.hidden && motion?.matches === false && !network?.saveData);
    const observer = supportsObservation ? new IntersectionObserver(([entry]) => {
      visible = (entry?.intersectionRatio ?? 0) >= 0.1;
      update();
    }, { threshold: 0.1 }) : null;
    observer?.observe(video);
    motion?.addEventListener?.('change', update);
    network?.addEventListener?.('change', update);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      observer?.disconnect();
      motion?.removeEventListener?.('change', update);
      network?.removeEventListener?.('change', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [posterReady, intent, unavailable]);

  const play = (video: HTMLVideoElement) => {
    if (!video.getAttribute('src')) video.src = FILM;
    const attempt = ++playAttempt.current;
    // Use the actual media events for the display: labels follow
    // onPlay/onPause, never intent alone. A FATAL play() rejection or a
    // <video> error event shows the unavailable state instead of a live-
    // looking control over a film that never started. Transient rejections
    // do NOT latch unavailable — they fall back to the retryable Play
    // control so a later user gesture can still start the film:
    // NotAllowedError (autoplay policy blocked the attempt) and AbortError
    // (a play() interrupted by pause()/load()) are transient. Everything
    // else (NotSupportedError, unknown classes) is fatal and latches.
    void video.play().catch((error: unknown) => {
      if (attempt !== playAttempt.current) return;
      const name = (error as { name?: unknown } | null)?.name;
      if (name === 'NotAllowedError' || name === 'AbortError') {
        setPlaying(false);
        return;
      }
      setUnavailable(true);
      setPlaying(false);
      setHasFrame(false);
    });
  };

  useEffect(() => {
    const video = film.current;
    if (!video || intent !== 'auto' || unavailable) return;
    if (autoAllowed) play(video);
    else if (video.hasAttribute('src')) {
      playAttempt.current++;
      video.pause();
    }
  }, [autoAllowed, intent, unavailable]);

  const toggle = () => {
    const video = film.current;
    if (!video || unavailable) return;
    if (playing || !video.paused) {
      playAttempt.current++;
      video.pause();
      setIntent('pause');
    } else {
      setIntent('play');
      // The play() call stays in the user's gesture for mobile browsers.
      play(video);
    }
  };

  return (
    <figure className="od-flight-plate">
      <div className="od-flight-plate-label">
        <span>Spacecraft model</span>
        {unavailable ? (
          <span className="od-flight-film-unavailable" role="status">Preview unavailable — the animation could not load</span>
        ) : (
          <button type="button" className="od-flight-film-control" aria-controls={filmId} onClick={toggle}>
            {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
            {playing ? 'Pause animation' : 'Play animation'}
          </button>
        )}
      </div>
      <div className="od-flight-film-stage">
        <img
          src={poster}
          width={1200}
          height={800}
          fetchPriority="high"
          alt=""
          onLoad={() => setPosterReady(true)}
          onError={() => {
            if (poster !== LEGACY_STILL) setPoster(LEGACY_STILL);
            else setPosterReady(true);
          }}
        />
        <video
          id={filmId}
          ref={film}
          data-testid="spacecraft-film"
          className="od-flight-film"
          data-has-frame={hasFrame}
          preload="none"
          muted
          loop
          playsInline
          aria-hidden="true"
          onPlay={() => setPlaying(true)}
          onPlaying={() => setHasFrame(true)}
          onPause={() => setPlaying(false)}
          // Inert while `loop` (above) is set: a looping element wraps and
          // never fires `ended`. Kept as a latent guard — if `loop` is ever
          // removed, this resets the label to Play instead of stranding a
          // Pause control over a finished film. The unit test pins it
          // synthetically and says so.
          onEnded={() => setPlaying(false)}
          onError={() => { setUnavailable(true); setPlaying(false); setHasFrame(false); }}
        />
      </div>
      <figcaption>
        <div className="od-flight-film-caption">
          <strong>Spacecraft in motion</strong>
          <span>Rendered animation · not flight imagery</span>
        </div>
        <span>9-second loop</span>
      </figcaption>
    </figure>
  );
}
