/**
 * First-console-entry brief. App owns eligibility after public navigation;
 * direct mounts retain the original no-query rule. Dismissal persists, and
 * Escape never dismisses the brief when another overlay consumed the key.
 * Coverage counts are drawn from the checked-in models and scenarios.
 */
import React, { useEffect, useState } from 'react';
import { X, ArrowRight, FlaskConical } from 'lucide-react';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { SCENARIO_LIBRARY } from '../../scenarios/scenarioLibrary';
import { isAnyModalOpen } from '../../state/modalStore';

const DISMISS_KEY = 'orbitdeck.coldEntry.dismissed';

/** A cold entry is `/` with no routing query. Anything else is a destination. */
function isColdEntry(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    // Any query at all means the visitor (or a harness) asked for something
    // specific. `?perf=1` in particular must never be covered by a banner.
    return params.toString() === '';
  } catch {
    return false;
  }
}

function wasDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    // Private mode / jsdom: treat as not-dismissed so the banner still renders
    // where storage is simply unavailable. The dismissal button then degrades
    // to a session-only hide, which is the honest behaviour.
    return false;
  }
}

export interface ColdEntryBannerProps {
  /**
   * I2: the caller's placement decision. App owns the placement contract
   * (shouldShowColdEntryBanner — "first console entry in a session that
   * started at the front door"), because the banner can no longer infer a
   * cold entry from the live URL: App's URL-sync writes `?view=<console>` by
   * the time the strip mounts. When provided, this decides visibility
   * (dismissal still applies). When omitted — direct mounts, legacy callers —
   * the original "no query at all" gate applies.
   */
  placement?: boolean;
  /** Navigate to a named view. Supplied by App so the banner holds no routing. */
  onNavigate: (view: 'mcc' | 'adopt' | 'wall') => void;
  /** Open the FMECA intake — the product's strongest first-contact asset. */
  onOpenFmeca: () => void;
  /** Open the 30-section limits register (`?view=adopt&section=__limits__`). */
  onOpenLimits: () => void;
  /**
   * Open the worked-example after-action record. The AAR is the artifact that
   * distinguishes OrbitDeck from every anomaly detector in the open-source
   * ecosystem, and it was unreachable until a visitor finished a full rehearsal.
   * See data/sampleAarRecord.ts for what keeps the sample honest.
   */
  onOpenSampleAar: () => void;
  /**
   * Open the plans & pricing surface. The modal, its tier data and its whole
   * test suite already existed; nothing imported it, so a visitor evaluating
   * the product commercially had no way to see what it costs.
   */
  onOpenPricing: () => void;
  /**
   * Open the pilot report: the visitor's own stored runs, scored and durable.
   * The report and its owner-scoped AAR reader shipped fully tested and
   * imported by nothing — this entry point (with the registry def) is its door.
   */
  onOpenPilot: () => void;
}

export const ColdEntryBanner: React.FC<ColdEntryBannerProps> = ({ placement, onNavigate, onOpenFmeca, onOpenLimits, onOpenSampleAar, onOpenPricing, onOpenPilot }) => {
  // Decide ONCE on mount. This is deliberately not reactive to the URL: the App
  // rewrites `?view=` with replaceState as the user moves around, and a banner
  // that popped back in mid-session would be worse than no banner.
  const [visible, setVisible] = useState<boolean>(() => {
    const eligible = placement === undefined ? isColdEntry() : placement;
    return eligible && !wasDismissed();
  });

  const dismiss = () => {
    setVisible(false);
    try {
      window.localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* storage unavailable — hide for this session only */
    }
  };

  // Esc dismisses, matching the modal-stack convention elsewhere in the app —
  // but ONLY when no dialog is layered above. Opening a modal from this banner
  // (pricing, FMECA, …) layers it over the strip; an Escape meant to close
  // THAT dialog must not also dismiss the banner forever (dismissal persists
  // in localStorage, so the visitor's next visit would lose the onboarding).
  // The modal registry is the single source of truth for open overlays; read
  // it per keypress (not at mount) so a modal opened mid-session is honoured.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // R-ESC-1/2: one Escape, one consumer. A listener that already acted
      // (ModalLayer closing a dialog, the Tools menu closing itself) marks the
      // event consumed — this listener runs LATER (registered at first console
      // entry, after App's ModalLayer mount) and must not also dismiss. The
      // isAnyModalOpen check below stays as the defence for programmatic closes
      // and for the first-Escape-while-open case (nothing consumed it).
      if (e.defaultPrevented) return;
      // Read per keypress (not at mount) so a modal opened mid-session is
      // honoured; the store is the single source of truth for open overlays.
      if (isAnyModalOpen()) return;
      dismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible]);

  if (!visible) return null;

  const resources = [
    ['How a team adopts it', () => onNavigate('adopt')],
    ['See a worked after-action record', onOpenSampleAar],
    ['Plans & pricing', onOpenPricing],
    ['Your pilot report', onOpenPilot],
    ['Map your FMECA', onOpenFmeca],
    ['What it cannot do', onOpenLimits],
  ] as const;

  return (
    <section
      aria-label="About OrbitDeck"
      data-testid="cold-entry-banner"
      className="max-h-[46dvh] shrink-0 overflow-y-auto overscroll-contain border-b border-mcc-line bg-mcc-panel px-4 py-3 sm:px-6 lg:px-8"
    >
      <div className="grid min-w-0 grid-cols-[1fr_auto] gap-x-3 gap-y-2 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.9fr)_auto] lg:gap-x-6">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold text-mcc-text">
            <FlaskConical className="size-4 shrink-0 text-mcc-info" aria-hidden="true" />
            OrbitDeck rehearses satellite faults.
          </h2>
          <p className="mt-1 max-w-prose text-[13px] leading-relaxed text-mcc-dim">
            Inject faults, follow procedures and review a scored record. Built for the team building the spacecraft, before launch.
            Not a mission control system and not connected to any real vehicle.
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-mcc-dim">
            <span className="font-semibold text-mcc-text">Simulation only.</span>{' '}
            {SUPPORTED_FAULT_TYPES.length} fault models, {SCENARIO_LIBRARY.length} scenarios. Nothing here is flight data.
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss the OrbitDeck introduction"
          title="Dismiss introduction"
          className="od-icon-button -mr-1 self-start lg:col-start-3 lg:row-start-1"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
        <div className="col-span-full min-w-0 border-t border-mcc-line pt-2 lg:col-span-1 lg:col-start-2 lg:row-start-1 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button type="button" onClick={() => onNavigate('mcc')} className="od-control od-control-primary min-h-8 gap-2 px-3 py-1.5">
              Open the MCC console <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
            <p className="max-w-[42ch] flex-1 basis-40 text-[13px] leading-snug text-mcc-dim">
              Follow the checklist for a fault drill. To start the separate flight clock, use Begin countdown on the Flight desk.
            </p>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5">
            {resources.map(([label, onClick]) => (
              <button
                key={label}
                type="button"
                onClick={onClick}
                className="min-h-7 rounded-sm text-left text-[13px] font-medium text-mcc-info hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mcc-info"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};

export default ColdEntryBanner;
