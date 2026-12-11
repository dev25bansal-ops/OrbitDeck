import React from 'react';
// Shared dialog error chrome (ModalChrome). Imported here, never edited: the
// owner of that module adds any slot this boundary needs (see below).
import { ModalErrorPanel } from '../layout/ModalChrome';

interface Props {
  children: React.ReactNode;
  /** Human-readable label used in the fallback panel header. */
  routeName: string;
  /** Use the public paper treatment when the surrounding view is a brief. */
  brief?: boolean;
  /** A failed dialog still needs its own visible surface within the focus trap. */
  dialogTitle?: string;
  /** Optional custom fallback element. If omitted, a default panel is rendered. */
  fallback?: React.ReactNode;
  /** Optional retry callback (defaults to clearing local state). */
  onRetry?: () => void;
  /** Optional dismiss callback (defaults to clearing local state). */
  onDismiss?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  retryCount: number;
}

const MAX_RETRIES = 3;

/**
 * Q-04 fix: per-route ErrorBoundary for the /ai, /replay, and /console route
 * trees. The previous root-level boundary white-screened the entire console
 * if any sibling tree threw (e.g., WebGL context loss in the 3D viewer).
 *
 * Each route is now wrapped independently, so a fault in the AI co-pilot
 * modal cannot blank the telemetry dashboard or replay bar. The boundary
 * exposes a labelled fallback so operators immediately know which subsystem
 * was isolated rather than seeing a generic "Reload Console" CTA.
 *
 * Retry is capped at MAX_RETRIES (3): a subtree that keeps throwing is not
 * going to recover by re-mounting it forever — the third failure reloads the
 * page so the operator starts from a clean state.
 */
export class RouteErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, retryCount: 0 };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // In production this would report to Sentry / OpenTelemetry with the
    // routeName as a tag so per-subsystem fault rates are observable.
    console.error(`[RouteErrorBoundary:${this.props.routeName}] Uncaught error:`, error, info.componentStack);
  }

  private handleRetry = () => {
    const next = this.state.retryCount + 1;
    if (next > MAX_RETRIES) {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, error: null, retryCount: next });
    if (this.props.onRetry) this.props.onRetry();
  };

  private handleDismiss = () => {
    this.setState({ hasError: false, error: null, retryCount: 0 });
    if (this.props.onDismiss) this.props.onDismiss();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      const { brief, dialogTitle, routeName } = this.props;
      const needsReload = this.state.retryCount >= MAX_RETRIES;
      // Migrated onto the shared ModalErrorPanel chrome. The panel's slot
      // contract now carries everything this boundary needs, so the old
      // wrapper div and sidecar disclosure are gone:
      //  - children slot      → the technical-details disclosure renders
      //    inside the panel body (pre-migration tint restored per family);
      //  - surfaceProps       → `data-route-error` (the stable machine
      //    contract pinned by errorBoundary.test.tsx) sits on the
      //    role="alert" surface itself again;
      //  - retryLabel         → 'Retry this section', or 'Reload console'
      //    once the retry cap is spent (the pre-migration copy);
      //  - variant='brief'    → /landing + /adopt get the light-paper
      //    treatment back (brief-sheet/line/ink, brief-mark primary);
      //  - size='xl' in dialog mode → max-w-xl, the pre-migration width.
      // Non-dialog presentation stays the panel's full-viewport centred
      // surface (deliberate decision recorded in ModalChrome's JSDoc);
      // dialog mode keeps it too — the boundary already sits inside
      // <Modal>'s trap (ModalSlot), so the panel's backdrop nests inside
      // the dialog, same as the pre-migration hand-rolled backdrop did,
      // and the host surface owns any overflow scrolling.
      return (
        <ModalErrorPanel
          title={dialogTitle ? `Could not open: ${dialogTitle}` : 'This section could not load'}
          message={needsReload
            ? 'This section still could not load. Reloading restarts the console and clears any in-memory telemetry or after-action record.'
            : 'The error is isolated to this section. Other views and any in-memory telemetry or after-action record are unaffected.'}
          onClose={this.handleDismiss}
          onRetry={this.handleRetry}
          retryLabel={needsReload ? 'Reload console' : 'Retry this section'}
          variant={brief ? 'brief' : 'console'}
          size={dialogTitle ? 'xl' : 'md'}
          surfaceProps={{ 'data-route-error': routeName }}
        >
          {this.state.error && (
            <details
              className={`rounded-md px-3 py-2 text-[13px] ${brief ? 'bg-brief-tint text-brief-muted' : 'bg-mcc-void text-mcc-dim'}`}
            >
              <summary tabIndex={0} className="w-fit cursor-pointer font-semibold">Technical details</summary>
              <pre className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs">{this.state.error.message}</pre>
            </details>
          )}
        </ModalErrorPanel>
      );
    }
    return this.props.children;
  }
}

export default RouteErrorBoundary;
