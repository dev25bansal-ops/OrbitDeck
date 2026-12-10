import { useEffect, useRef } from 'react';
import { ShieldAlert } from 'lucide-react';
import { LANDING_PILOT_HASH } from './viewRouting';

function pilotEmailLink() {
  const address = import.meta.env.VITE_PILOT_CONTACT_EMAIL?.trim();
  // Accept a single mailbox, not a URL or mailto query from deployment config.
  if (!address || !/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(address)) return null;
  const subject = 'OrbitDeck pilot fit conversation';
  const body = [
    'Hi OrbitDeck,',
    '',
    'Could we schedule a short pilot fit call?',
    'Team type:',
    'Upcoming review or rehearsal milestone:',
    'Subsystem to rehearse (e.g. power or comms):',
  ].join('\r\n');
  return `mailto:${address}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function PilotSection({ onOpenFmeca, onOpenAdoption, onOpenPricing }: {
  onOpenFmeca: () => void;
  onOpenAdoption: () => void;
  onOpenPricing: () => void;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const mailto = pilotEmailLink();
  useEffect(() => {
    // The landing chunk can mount after the browser's initial fragment scroll.
    if (window.location.hash === LANDING_PILOT_HASH) sectionRef.current?.scrollIntoView?.();
  }, []);

  return (
    <section
      ref={sectionRef}
      id={LANDING_PILOT_HASH.slice(1)}
      tabIndex={-1}
      aria-labelledby="pilot-heading"
      className="od-landing-section od-pilot focus-visible:-outline-offset-2"
    >
      <div className="od-container od-pilot-grid">
        <div>
          <p className="od-overline">Design-partner pilot</p>
          <h2 id="pilot-heading">Start with one spacecraft.</h2>
          <p className="od-pilot-lede">
            Choose a recovery procedure ahead of your design review or launch. Check which parts you can rehearse today and where the model stops.
          </p>
          <div className="od-action-row">
            <button type="button" onClick={onOpenFmeca} className="od-public-button od-public-primary">
              <ShieldAlert size={17} aria-hidden="true" /> Check fault coverage
            </button>
            {mailto && <a href={mailto} className="od-public-button">Email about a pilot</a>}
          </div>
          <p className="od-aside-note">
            Try sample faults or use redacted lines; the coverage checker does not upload them.
            {mailto
              ? ' The email link opens a draft and never attaches your coverage notes.'
              : ' No pilot contact is configured on this deployment.'}
          </p>
          <div className="flex flex-wrap">
            <button type="button" onClick={onOpenAdoption} className="od-text-link">How a team adopts it</button>
            <button type="button" onClick={onOpenPricing} className="od-text-link">Plans &amp; pricing</button>
          </div>
        </div>
        <div>
          <ol className="od-flow">
            <li>
              <span aria-hidden="true">01</span>
              <div><h3>Map the failure mode</h3><p>Download coverage notes with candidate matches and gaps.</p></div>
            </li>
            <li>
              <span aria-hidden="true">02</span>
              <div><h3>Rehearse the procedure</h3><p>Run the same simulated fault against an agreed checklist.</p></div>
            </li>
            <li>
              <span aria-hidden="true">03</span>
              <div><h3>Review the runs</h3><p>Compare checklist scores, mistakes and time to complete.</p></div>
            </li>
          </ol>
          <p className="od-aside-note">Simulation only. No live spacecraft connection or flight qualification.</p>
        </div>
      </div>
    </section>
  );
}
