/**
 * PilotReportModal — the door onto the pilot report.
 *
 * WHY THIS FILE EXISTS. `PilotReport` (and its `aarHistory` reader) shipped
 * fully tested and imported by NOTHING: a customer-facing trajectory report
 * with no way to reach it. This modal is the mount. It is a registry dialog
 * (see layout/modalRegistry.tsx 'pilot'), opened from the cold-entry banner and
 * the adoption guide, so the report is reachable by a real click.
 *
 * WHY A DIALOG AND NOT A ROUTE. The report is owner-scoped and retrospective —
 * you open it to read your own stored runs, then close it back onto whatever
 * you were doing. It belongs in the modal stack (shared <Modal> owns the dialog
 * role, the focus trap and Escape) exactly like pricing and the FMECA intake,
 * not behind a query-param route that would need App.tsx routing.
 *
 * CHROME CONTRACT (d43ModalChromeContract.test.tsx). This component ships ZERO
 * dialog semantics of its own — no role="dialog", no aria-modal, no focus-trap
 * wiring. It owns exactly its visual overlay root (`fixed inset-0 z-50`) and its
 * panel. The registry's <Modal> wrapper supplies the role, the accessible name
 * and the trap. A bare render (in a unit test, or in a host that is not the
 * registry) is therefore a plain overlay with no role, and a registry render
 * has exactly one.
 *
 * HONEST SCOPE. The report is owner-scoped: an anonymous visitor (a deployment
 * with no gateway session) gets PilotReport's tagged `no-token` state, which
 * this modal does not reshape into an error — see PilotReport's failure block
 * for why that state renders quietly.
 *
 * LAYOUT. The panel is `w-full max-w-4xl` inside the inset overlay's padding,
 * and its body scrolls (`overflow-y-auto`). At 375 px the panel fills the
 * viewport minus padding and never sets a fixed pixel width; the report's own
 * table region already scrolls horizontally (PilotReport), so a wide row cannot
 * push the document wide. jsdom has no layout engine, so PilotReportModal.test.tsx
 * pins this structurally (w-full + a max-w-* bound + overlay padding + the
 * table's overflow-x-auto) rather than measuring pixels — the same discipline
 * TelemetryReplayBar applied when it fixed the 650-px-in-a-375-px-viewport bug.
 */
import React from 'react';
import { X, FileText } from 'lucide-react';
import { PilotReport } from './PilotReport';

export interface PilotReportModalProps {
  /** Close the surface (the host wires this to the modal store). */
  onClose: () => void;
}

export const PilotReportModal: React.FC<PilotReportModalProps> = ({ onClose }) => (
  <div
    data-testid="pilot-modal"
    // N11: the overlay uses the same converted-modal backdrop as
    // AfterActionReviewModal/PricingModal (bg-black/70 + backdrop-blur-sm),
    // not the raw bg-slate-900/60 that escaped the mcc-only palette scan.
    className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
  >
    <div
      data-testid="pilot-modal-panel"
      className="flex flex-col w-full max-w-4xl max-h-[85vh] border border-mcc-line bg-mcc-panel shadow-2xl font-mono"
    >
      {/* Header — the panel's own heading; the <Modal> slot's sr-only title is
          the accessible name for assistive tech, but a sighted operator needs a
          visible one too, matching AlarmHistoryModal's chrome. */}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-mcc-line shrink-0">
        <FileText className="w-4 h-4 text-mcc-info" aria-hidden="true" />
        <h2 className="flex-1 text-sm font-bold tracking-widest text-mcc-text">
          PILOT REPORT — STORED RUN TRAJECTORY
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close pilot report"
          data-testid="pilot-modal-close"
          className="p-1 border border-mcc-line bg-mcc-panel2 text-mcc-text hover:bg-mcc-line transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Body — the report is the whole content. It scrolls; the outer panel is
          height-capped, so a long history scrolls inside rather than growing the
          document. */}
      <div data-testid="pilot-modal-body" className="flex-1 min-h-0 overflow-y-auto p-4">
        <PilotReport />
      </div>
    </div>
  </div>
);

export default PilotReportModal;
