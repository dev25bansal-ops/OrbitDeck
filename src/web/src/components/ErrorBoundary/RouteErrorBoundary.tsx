import React from 'react';

interface Props {
  children: React.ReactNode;
  /** Human-readable label used in the fallback panel header. */
  routeName: string;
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
}

/**
 * Q-04 fix: per-route ErrorBoundary for the /ai, /replay, and /console route
 * trees. The previous root-level boundary white-screened the entire console
 * if any sibling tree threw (e.g., WebGL context loss in the 3D viewer).
 *
 * Each route is now wrapped independently, so a fault in the AI co-pilot
 * modal cannot blank the telemetry dashboard or replay bar. The boundary
 * exposes a labelled fallback so operators immediately know which subsystem
 * was isolated rather than seeing a generic "Reload Console" CTA.
 */
export class RouteErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // In production this would report to Sentry / OpenTelemetry with the
    // routeName as a tag so per-subsystem fault rates are observable.
    console.error(`[RouteErrorBoundary:${this.props.routeName}] Uncaught error:`, error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, error: null });
    if (this.props.onRetry) this.props.onRetry();
  };

  private handleDismiss = () => {
    this.setState({ hasError: false, error: null });
    if (this.props.onDismiss) this.props.onDismiss();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div
          role="alert"
          aria-live="assertive"
          data-route-error={this.props.routeName}
          className="m-2 p-4 bg-amber-50 border border-amber-300 rounded-lg text-amber-900 font-sans"
        >
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 bg-amber-200 rounded-full flex items-center justify-center flex-shrink-0">
              <span className="text-amber-700 font-bold text-sm">!</span>
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-sm font-bold mb-1">
                {this.props.routeName} — Subsystem Isolated
              </h2>
              <p className="text-xs text-amber-800 mb-2">
                An error in this subsystem was contained. Other routes remain operational.
                Telemetry history and AAR are preserved in memory.
              </p>
              {this.state.error && (
                <pre className="text-[11px] text-left bg-white border border-amber-200 rounded p-2 mb-2 overflow-auto max-h-24">
                  {this.state.error.message}
                </pre>
              )}
              <div className="flex gap-2">
                <button
                  onClick={this.handleRetry}
                  className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded text-xs font-bold"
                >
                  Retry {this.props.routeName}
                </button>
                <button
                  onClick={this.handleDismiss}
                  className="px-3 py-1 bg-white border border-amber-300 text-amber-800 rounded text-xs"
                >
                  Dismiss
                </button>
              </div>
              <p className="text-[10px] text-amber-600 mt-2 font-mono">
                RouteErrorBoundary Q-04 • route={this.props.routeName}
              </p>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default RouteErrorBoundary;