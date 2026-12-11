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
 * LAYOUT. The panel is the DialogShell 'xl' token (`w-full max-w-5xl`, see
 * layout/ModalChrome.tsx) inside the inset overlay's padding,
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
import { DialogHeader, DialogShell } from '../layout/ModalChrome';
import '../aar/evidence-report.css';

export interface PilotReportModalProps {
  /** Close the surface (the host wires this to the modal store). */
  onClose: () => void;
}

export const PilotReportModal: React.FC<PilotReportModalProps> = ({ onClose }) => (
  <DialogShell
    size="xl"
    className="flex max-h-[92dvh] flex-col overflow-hidden"
    backdropProps={{ 'data-testid': 'pilot-modal' }}
    surfaceProps={{ 'data-testid': 'pilot-modal-panel' }}
  >
      <DialogHeader
        paddingX="7"
        title={(
          <div className="min-w-0 space-y-1">
            <div className="evidence-kicker flex items-center gap-2"><FileText className="size-4" aria-hidden="true" /> Training evidence</div>
            <h2 className="evidence-heading">
              Pilot report <span className="block pt-1 text-sm font-medium text-mcc-dim">Stored run trajectory</span>
            </h2>
          </div>
        )}
        actions={(
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pilot report"
            data-testid="pilot-modal-close"
            className="od-icon-button shrink-0"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        )}
      />

      {/* Body — the report is the whole content. It scrolls; the outer panel is
          height-capped, so a long history scrolls inside rather than growing the
          document. */}
      <div data-testid="pilot-modal-body" className="evidence-body flex-1 overflow-y-auto">
        <PilotReport />
      </div>
  </DialogShell>
);

export default PilotReportModal;
