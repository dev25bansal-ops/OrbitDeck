import React from 'react';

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
    // a "soft reload keeps ring buffer in memory", which was never true. Dismiss
    // (below) is the state-preserving path: it re-renders children in place.
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div className="h-screen w-screen flex items-center justify-center bg-slate-100 p-8 font-sans">
          <div className="max-w-lg w-full bg-white border border-red-300 rounded-xl p-6 shadow-lg text-center">
            <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <span className="text-red-600 font-bold text-xl">!</span>
            </div>
            <h1 className="text-lg font-bold text-slate-900 mb-2">OrbitDeck — Anomaly Contained</h1>
            <p className="text-sm text-slate-600 mb-3">
              A subsystem error was intercepted before it could propagate to the console.
              Dismiss re-renders the subsystem in place, preserving the live twin, telemetry
              ring buffer and AAR in memory. Reload Console performs a full restart.
            </p>
            {this.state.error && (
              <pre className="text-xs text-left bg-slate-50 border border-slate-200 rounded p-2 mb-4 overflow-auto max-h-32">
                {this.state.error.message}
              </pre>
            )}
            <div className="flex gap-2 justify-center">
              <button
                onClick={this.handleRetry}
                className="px-4 py-2 bg-white border border-slate-300 text-slate-700 rounded-lg text-sm"
              >
                Hard Reload
              </button>
              <button
                onClick={() => this.setState({ hasError: false, error: null })}
                className="px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-sm font-bold"
              >
                Retry In Place
              </button>
            </div>
            <p className="text-[10px] text-slate-400 mt-3 font-mono">
              ErrorBoundary H-7 • FDIR: Isolate → Recover → Verify
            </p>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
