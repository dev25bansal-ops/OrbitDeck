import React from 'react';
import { TriangleAlert } from 'lucide-react';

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
      const panel = (
        <div
          role="alert"
          data-route-error={routeName}
          className={dialogTitle
            ? 'od-dialog-surface flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col overflow-y-auto sm:max-h-[calc(100dvh-3rem)]'
            : `m-4 min-w-0 rounded-lg border ${brief ? 'border-brief-line bg-brief-sheet text-brief-ink' : 'border-mcc-line bg-mcc-panel text-mcc-text'}`}
        >
          <div className={`flex items-center gap-3 px-4 py-3 sm:px-5 ${dialogTitle ? 'od-dialog-header' : brief ? 'border-b border-brief-line' : 'border-b border-mcc-line'}`}>
            <TriangleAlert className={`size-5 shrink-0 ${brief ? 'text-brief-mark' : 'text-mcc-caution'}`} aria-hidden="true" />
            <h2 className="min-w-0 break-words text-base font-semibold">
              {dialogTitle ? `Could not open: ${dialogTitle}` : 'This section could not load'}
            </h2>
          </div>
          <div className="space-y-3 px-4 py-4 sm:px-5">
            <p className={`max-w-prose text-sm leading-relaxed ${brief ? 'text-brief-muted' : 'text-mcc-dim'}`}>
              {needsReload
                ? 'This section still could not load. Reloading restarts the console and clears any in-memory telemetry or after-action record.'
                : 'The error is isolated to this section. Other views and any in-memory telemetry or after-action record are unaffected.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={this.handleRetry} className={brief ? 'od-public-button od-public-primary' : 'od-control od-control-primary'}>
                {needsReload ? 'Reload console' : `Retry ${routeName}`}
              </button>
              <button type="button" onClick={this.handleDismiss} className={brief ? 'od-public-button' : 'od-control'}>
                Dismiss
              </button>
            </div>
            {this.state.error && (
              <details className={`rounded-md px-3 py-2 text-[13px] ${brief ? 'bg-brief-tint text-brief-muted' : 'bg-mcc-void text-mcc-dim'}`}>
                <summary tabIndex={0} className="w-fit cursor-pointer font-semibold">Technical details</summary>
                <pre className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs">{this.state.error.message}</pre>
              </details>
            )}
          </div>
        </div>
      );
      return dialogTitle ? (
        <div className="od-dialog-backdrop fixed inset-0 z-50 grid place-items-center p-4 sm:p-6">{panel}</div>
      ) : panel;
    }
    return this.props.children;
  }
}

export default RouteErrorBoundary;
