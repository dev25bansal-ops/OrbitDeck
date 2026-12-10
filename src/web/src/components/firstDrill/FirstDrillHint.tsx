/**
 * FirstDrillHint — plain-language coach-mark for the first sample drill.
 *
 * Contract (one comment, per the wave brief): CONTROLLED props.
 *   - `visible` — App owns when the hint shows. In App it is
 *     `isConsoleView(viewMode) && Boolean(activeScenario) && !dismissed`:
 *     console-gated so the strip never renders over the landing/adopt front
 *     door (twinStore's activeScenario defaults to the library's first
 *     scenario, so truthiness alone would show it on the landing page), and
 *     scenario-gated per the brief's seam.
 *   - `onDismiss` — called when the user clicks the close button.
 * The component also hides itself after a dismiss click so a direct mount
 * (tests, previews) behaves the same without a parent re-render. Dismissal
 * state lives here and in App only — never in twinStore, and no persistence
 * key is invented: a page reload may show the hint again while a drill is
 * active, which is the honest session-scoped behaviour.
 *
 * Copy carries no numeric thresholds: the numbers live in the scenario pack
 * (01_ADCS-RW-001.yaml) and would silently go stale here if the pack changed.
 */
import React, { useState } from 'react';
import { X } from 'lucide-react';

export interface FirstDrillHintProps {
  /** App-owned visibility decision. */
  visible: boolean;
  /** Called once when the user dismisses the hint. */
  onDismiss: () => void;
}

export const FirstDrillHint: React.FC<FirstDrillHintProps> = ({ visible, onDismiss }) => {
  const [dismissed, setDismissed] = useState(false);

  if (!visible || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    onDismiss();
  };

  return (
    <section
      aria-label="First-drill hint"
      data-testid="first-drill-hint"
      className="shrink-0 border-b border-mcc-line bg-mcc-panel px-4 py-3 sm:px-6 lg:px-8"
    >
      <div className="grid min-w-0 grid-cols-[1fr_auto] items-start gap-x-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-mcc-text">This is the drill fault.</h2>
          <p className="mt-1 max-w-prose text-[13px] leading-relaxed text-mcc-dim">
            Watch the wheel current climb — that spike is the fault arriving.
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-mcc-dim">
            Open the alarm and work the checklist on the right.
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss first-drill hint"
          title="Dismiss hint"
          className="od-icon-button -mr-1 self-start"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
};

export default FirstDrillHint;
