/**
 * ColdEntryBanner — the front door the app never had.
 *
 * THE GAP THIS CLOSES. Before this component, a visitor arriving at `/` booted
 * straight into a live cockpit: telemetry strips, a command uplink field and an
 * FDIR checklist, all already running, with no statement of what the product is,
 * who it is for, or what to do first. A person evaluating OrbitDeck — the buyer
 * docs/startup-strategy.md §3 describes — met the deep end of the pool first.
 *
 * WHY A BANNER AND NOT A LANDING PAGE. The cockpit at `/` is load-bearing:
 * `tests/e2e/fdir.spec.ts` clicks the ground-track toggle from bare `/`, and the
 * perf/visual-regression harnesses enter at `/?perf=1`. Moving the landing view
 * would break those gates for a cosmetic win. A dismissible strip keeps the
 * product-first demo intact (the cockpit is the strongest asset — show it
 * immediately, per docs/startup-strategy.md §7) while giving a cold visitor the
 * three things the cockpit cannot say for itself: what this is, who it is for,
 * and where to go to evaluate it properly.
 *
 * WHEN IT SHOWS. (I2: placement now lives with the caller — App renders the
 * strip on the visitor's FIRST entry to a console view when the session
 * started at the front door, via viewRouting's shouldShowColdEntryBanner; see
 * the `placement` prop. The original rule — "a genuine cold entry with no
 * routing query at all", applied when mounted directly without `placement` —
 * is kept below for legacy/direct mounts.) A deep link (`?view=mcc`,
 * `?view=adopt`, `?perf=1`, …) is a deliberate destination — someone who typed
 * it does not want a banner eating vertical space. Dismissal persists in
 * localStorage so a returning operator never sees it twice. Escape dismisses
 * only when no dialog is layered above (I3: the modal registry is consulted
 * per keypress), so closing an opened modal never eats the onboarding.
 *
 * COPY PROVENANCE. Every number below is a build fact, not a marketing claim:
 * the fault-model and scenario counts are COMPUTED from the same modules
 * LandingView's hero copy uses — SUPPORTED_FAULT_TYPES (@shared/faultNames)
 * and SCENARIO_LIBRARY (scenarios/scenarioLibrary) — so adding or removing a
 * scenario updates first-contact copy automatically instead of letting it
 * silently lie (N3: these used to be the hardcoded words "seven"/"ten"). The
 * positioning sentence is the defensible claim recorded in docs/pricing.md
 * §6.1 (CyberRTS comparison) and §3 of docs/startup-strategy.md.
 */
import React, { useEffect, useState } from 'react';
import { X, ArrowRight, ShieldAlert } from 'lucide-react';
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

  return (
    <section
      aria-label="About OrbitDeck"
      data-testid="cold-entry-banner"
      className="shrink-0 bg-mcc-panel2 border-b border-mcc-line px-3 py-2"
    >
      <div className="flex items-start gap-3">
        <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0 text-mcc-info" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <p className="text-[12px] leading-snug text-mcc-text">
            <span className="font-semibold">OrbitDeck rehearses satellite faults.</span>{' '}
            Subsystem fault injection, procedure execution and a scored after-action record —
            for the team building the spacecraft, before launch. Not a mission control system,
            and not connected to any real vehicle.
          </p>
          <p className="mt-1 text-[11px] leading-snug text-mcc-dim">
            You are looking at a live rehearsal console: a running twin, {SUPPORTED_FAULT_TYPES.length} fault
            models, {SCENARIO_LIBRARY.length} scenarios. Nothing here is flight data.
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              onClick={() => onNavigate('mcc')}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-mcc-info hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-mcc-info"
            >
              Open the MCC console <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
            {/* A visitor who takes "Open the MCC console" lands on a console
                that honestly reads PHASE: PRELAUNCH / STATUS: STOP / NO
                DOWNLINK. That is CORRECT — missionClock starts `running: false`
                (state/missionClock.ts) — but without a word of warning it reads
                as "broken" rather than "stopped, waiting for you".

                The gate is the LAUNCH COUNTDOWN, not scenario selection:
                walking the flow on 2026-11-29 showed picking a scenario leaves
                the clock at PRELAUNCH/STOP, and only the LaunchSequencer's
                BEGIN COUNTDOWN button (aria-label "Begin 600-second terminal
                count") moves it to COUNTDOWN/RUN with T-minus counting and TET
                advancing. The hint quotes the ON-SCREEN label, because that is
                what a visitor looks for; quoting the aria-label would send them
                hunting for words that are not on the screen.

                N10: the control lives ONLY on the FLIGHT desk — MccWorkspace
                mounts LaunchSequencer in the "Flight director rail" aside and
                nowhere else, so a visitor whose session defaults to another
                desk read a hint pointing at a control that was not on their
                screen. The hint now names the desk path. */}
            <span className="text-[10.5px] font-mono text-mcc-faint">
              (it starts stopped — on the FLIGHT desk, press BEGIN COUNTDOWN in the launch sequence to run it)
            </span>
            <button
              type="button"
              onClick={() => onNavigate('adopt')}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-mcc-info hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-mcc-info"
            >
              How a team adopts it <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
            {/* What the product actually emits. Placed right after "How a team
                adopts it" because a buyer's real question is not "what are the
                features" but "what do I get at the end of a session" — and the
                answer is a scored debrief, which was previously invisible
                without completing a full run. The record opens with the
                SYNTHETIC — DEMO RUN badge already on it. */}
            <button
              type="button"
              onClick={onOpenSampleAar}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-mcc-info hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-mcc-info"
            >
              See a worked after-action record <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
            {/* A buyer's next question after "what does it produce" is "what
                does it cost". The price list existed in full and was
                unreachable; this is the door. The modal carries the honest
                "from …" rendering for indicative ranges itself. */}
            <button
              type="button"
              onClick={onOpenPricing}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-mcc-info hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-mcc-info"
            >
              Plans &amp; pricing <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
            {/* The retrospective half of the product: a pilot reads their own
                stored runs back. The report existed with nothing opening it. */}
            <button
              type="button"
              onClick={onOpenPilot}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-mcc-info hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-mcc-info"
            >
              Your pilot report
            </button>
            {/* The strongest first-contact asset: an honest gap list against
                the visitor's own FMECA, produced before any sales call. See
                data/fmecaMapping.ts for why unmapped lines are first-class. */}
            <button
              type="button"
              onClick={onOpenFmeca}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-mcc-info hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-mcc-info"
            >
              Map your FMECA <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
            {/* The 30-section limits register, where every limitation is quoted
                verbatim from its source section. For the builder audience this
                is the differentiator, not a disclaimer: docs/competitive-research
                found this buyer reads build guides and trust registers, and a
                register that opens "most real anomalies will not map onto seven
                faults" is more credible than any feature list. */}
            <button
              type="button"
              onClick={() => onOpenLimits()}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-amber-300 hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-mcc-caution"
            >
              What it cannot do <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss the OrbitDeck introduction"
          className="shrink-0 p-1 text-mcc-dim hover:text-mcc-text focus-visible:outline focus-visible:outline-1 focus-visible:outline-mcc-info"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
};

export default ColdEntryBanner;
