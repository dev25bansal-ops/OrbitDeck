import React from 'react';
import { CircleAlert, Orbit } from 'lucide-react';

interface Props {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * H-7 fix: React error boundary — was missing in App.tsx:1-619. Any throw from
 * Satellite3DViewer (WebGL context lost), OrbitPropagator null, or FDIR step
 * would white-screen and lose AAR. Now catches, shows recovery UI, preserves session.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // In production this would report to Sentry / OpenTelemetry
    console.error('[ErrorBoundary] Uncaught error:', error, info.componentStack);
  }

  private handleRetry = () => {
    // BUG-10 fix: this really is a hard reload — the twin, ring buffer, replay
    // history and AAR all live in JS memory and are lost. The old comment claimed
    // a "soft reload keeps ring buffer in memory", which was never true. Retry In Place
    // (below) avoids a full reload: it re-renders children in place.
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <main role="alert" className="grid h-dvh w-full place-items-center overflow-y-auto bg-mcc-void p-4 text-mcc-text sm:p-8">
          <div className="mcc-panel w-full max-w-xl">
            <div className="flex items-center gap-2.5 border-b border-mcc-line px-5 py-4 text-base font-semibold sm:px-7">
              <Orbit className="size-5 text-mcc-dim" aria-hidden="true" /> OrbitDeck
            </div>
            <div className="space-y-4 px-5 py-5 sm:px-7 sm:py-6">
              <div className="flex items-center gap-3">
                <CircleAlert className="size-6 shrink-0 text-mcc-critical" aria-hidden="true" />
                <h1 className="text-xl font-semibold">The workspace stopped</h1>
              </div>
              <p className="text-sm leading-relaxed text-mcc-dim">
                Try reopening the workspace in place first. A hard reload restarts the console and clears the current twin, telemetry history and any in-memory after-action record.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => this.setState({ hasError: false, error: null })}
                  className="od-control od-control-primary"
                >
                  Retry In Place
                </button>
                <button type="button" onClick={this.handleRetry} className="od-control">
                  Hard Reload
                </button>
              </div>
              {this.state.error && (
                <details className="mcc-inset rounded-md px-3 py-2 text-[13px] text-mcc-dim">
                  <summary className="w-fit cursor-pointer font-semibold">Technical details</summary>
                  <pre className="mt-2 max-h-32 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs">{this.state.error.message}</pre>
                </details>
              )}
            </div>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
