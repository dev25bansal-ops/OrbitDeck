/**
 * W59 — the two error boundaries (crash-containment surfaces).
 *
 * WHY THIS SUITE EXISTS. `ErrorBoundary.tsx` (root) and `RouteErrorBoundary.tsx`
 * (per-route) had no test importing them. That is the worst place in a
 * mission-control console to be untested: these components only run when
 * something has ALREADY gone wrong, so a defect in them is invisible in normal
 * operation and shows up as a blank panel or a trap the operator cannot leave at
 * the exact moment they need the console.
 *
 * Pinned here:
 *  1. A throwing child is CAUGHT (getDerivedStateFromError) and the children are
 *     unmounted — not re-thrown on every render.
 *  2. The fallback renders an alert with the route/subsystem name and the error
 *     message — an unnamed "Anomaly Contained" card tells an operator nothing about
 *     what broke.
 *  3. RouteErrorBoundary "Retry this section" re-renders the children IN PLACE
 *     (state-preserving recovery) and re-catches if the child still throws.
 *     Once the retry cap is spent the primary becomes "Reload console".
 *  4. RouteErrorBoundary "Dismiss" clears the error AND fires onDismiss — this is
 *     what ModalChrome relies on to close one dialog without touching the console.
 *  5. onRetry/onDismiss are OPTIONAL: with no callbacks the buttons still clear the
 *     boundary rather than throwing.
 *  6. A custom `fallback` prop fully replaces the default panel.
 *  7. The root boundary's "Retry" clears state WITHOUT the destructive
 *     window.location.reload — the two CTAs must not be confused for each other.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
// This suite lives INSIDE the ErrorBoundary/ folder, so the root boundary is the
// loose `../ErrorBoundary.tsx` and the route boundary is the sibling `./RouteErrorBoundary`.
import { ErrorBoundary } from '../ErrorBoundary';
import { RouteErrorBoundary } from './RouteErrorBoundary';

afterEach(cleanup);

/** A component that throws on render — the canonical boundary trigger. */
const Boom: React.FC<{ msg?: string }> = ({ msg = 'kaboom' }) => {
  throw new Error(msg);
};

/** Silences React's expected "caught an error" console noise for one case. */
function withoutConsoleError<T>(fn: () => T): T {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    return fn();
  } finally {
    spy.mockRestore();
  }
}

/**
 * W59: a child that fails until an external flag flips.
 *
 * WHY NOT a `let shouldThrow` mutated inside the component: React re-renders a
 * boundary's children immediately after catching (to re-attempt the subtree), so a
 * render-time mutation is already `false` by that second pass — the child never
 * fails twice, the fallback never renders, and any test asserting "fallback shown,
 * then recovered" silently measures nothing. This flips the flag from the TEST, so
 * the failure is deterministic and the recovery genuinely re-mounts the subtree.
 */
let failing = false;
const Flaky: React.FC<{ ok: string; err: string }> = ({ ok, err }) => {
  if (failing) throw new Error(err);
  return <span>{ok}</span>;
};

/** Render Flaky in a failing state. */
function renderFailing(node: (props: { ok: string; err: string }) => React.ReactElement) {
  failing = true;
  return withoutConsoleError(() => render(node({ ok: 'recovered content', err: 'transient' })));
}

describe('ErrorBoundary (root) — catches and recovers in place', () => {
  it('catches a throwing child and shows the anomaly panel instead of white-screening', () => {
    withoutConsoleError(() => {
      render(
        <ErrorBoundary>
          <Boom msg="twin feed exploded" />
        </ErrorBoundary>,
      );
    });
    const alert = screen.getByRole('alert');
    expect(alert).toBeTruthy();
    expect(alert.textContent).toContain('twin feed exploded');
  });

  it('renders children untouched while nothing throws', () => {
    render(
      <ErrorBoundary>
        <span>console alive</span>
      </ErrorBoundary>,
    );
    expect(screen.getByText('console alive')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"Retry" re-renders children without reloading the page', () => {
    // The root boundary's two CTAs mean different things: Hard Reload is a REAL
    // window.location.reload (loses the twin/ring buffer/AAR), Retry
    // re-renders the subtree in memory. This pins that the state-preserving one
    // does NOT navigate — an operator under pressure must be able to choose it.
    const reload = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload },
    });

    // A child that fails until the test clears the flag: retry then succeeds.
    renderFailing((p) => <ErrorBoundary><Flaky ok={p.ok} err={p.err} /></ErrorBoundary>);
    expect(screen.getByRole('alert')).toBeTruthy();

    failing = false;
    fireEvent.click(screen.getByText('Retry'));
    expect(screen.getByText('recovered content')).toBeTruthy();
    expect(reload, 'Retry must not hard-reload the console').not.toHaveBeenCalled();
  });

  it('re-catches a child that throws again on retry', () => {
    withoutConsoleError(() => {
      render(
        <ErrorBoundary>
          <Boom msg="still broken" />
        </ErrorBoundary>,
      );
    });
    fireEvent.click(screen.getByText('Retry'));
    // Still contained: the second failure is caught, not propagated.
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('still broken');
  });

  it('honours a custom fallback prop', () => {
    withoutConsoleError(() => {
      render(
        <ErrorBoundary fallback={<span>custom containment</span>}>
          <Boom />
        </ErrorBoundary>,
      );
    });
    expect(screen.getByText('custom containment')).toBeTruthy();
    expect(screen.queryByText(/Anomaly Contained/)).toBeNull();
  });
});

describe('RouteErrorBoundary — per-route containment', () => {
  it('catches a throw and names the isolated route', () => {
    withoutConsoleError(() => {
      render(
        <RouteErrorBoundary routeName="/ai">
          <Boom msg="copilot failure" />
        </RouteErrorBoundary>,
      );
    });
    const alert = screen.getByRole('alert');
    expect(alert).toBeTruthy();
    // The route name is carried by data-route-error (the stable machine
    // contract), ON the alert surface itself — the panel's surfaceProps
    // forwarding restored the pre-migration placement.
    expect(alert.getAttribute('data-route-error')).toBe('/ai');
    // The error message renders in the technical-details disclosure INSIDE
    // the panel body (the panel's children slot), not beside it.
    expect(screen.getByText('copilot failure')).toBeTruthy();
    expect(alert.contains(screen.getByText('Technical details'))).toBe(true);
  });

  it('announces via role="alert" only — no assertive aria-live spam', () => {
    withoutConsoleError(() => {
      render(
        <RouteErrorBoundary routeName="/replay">
          <Boom />
        </RouteErrorBoundary>,
      );
    });
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('aria-live')).toBeNull();
  });

  it('"Retry this section" re-renders the children in place, preserving the live twin', () => {
    renderFailing((p) => (
      <RouteErrorBoundary routeName="/console">
        <Flaky ok={p.ok} err={p.err} />
      </RouteErrorBoundary>
    ));
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry this section' }));
    expect(screen.getByText('recovered content')).toBeTruthy();
  });

  it('the primary becomes "Reload console" once the retry cap is spent', () => {
    // MAX_RETRIES=3: after three in-place retries the boundary still throws
    // on the cap, and the primary label must say the next press reloads —
    // an operator must not be told "Retry" for a press that navigates away.
    withoutConsoleError(() => {
      render(
        <RouteErrorBoundary routeName="/console">
          <Boom msg="persistent failure" />
        </RouteErrorBoundary>,
      );
    });
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Retry this section' }));
    }
    expect(screen.getByRole('button', { name: 'Reload console' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry this section' })).toBeNull();
  });

  it('"Dismiss" clears the error AND calls onDismiss — the ModalChrome close path', () => {
    // ModalChrome wires onDismiss to the modal's close, so this button must both
    // clear local state and notify the host. Losing the callback leaves the dialog
    // open with an error panel inside it, unclosable.
    const onDismiss = vi.fn();
    withoutConsoleError(() => {
      render(
        <RouteErrorBoundary routeName="/modal:cert" onDismiss={onDismiss}>
          <Boom />
        </RouteErrorBoundary>,
      );
    });
    fireEvent.click(screen.getByText('Dismiss'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('"Retry" calls onRetry when provided', () => {
    const onRetry = vi.fn();
    withoutConsoleError(() => {
      render(
        <RouteErrorBoundary routeName="/mcc" onRetry={onRetry}>
          <Boom />
        </RouteErrorBoundary>,
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry this section' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('works with NO callbacks — the buttons still clear the boundary', () => {
    // App.tsx wraps five routes with no callbacks at all, so this is the production
    // configuration, not an edge case.
    renderFailing((p) => (
      <RouteErrorBoundary routeName="/wall">
        <Flaky ok={p.ok} err={p.err} />
      </RouteErrorBoundary>
    ));
    failing = false;
    expect(() => fireEvent.click(screen.getByText('Dismiss'))).not.toThrow();
    expect(screen.getByText('recovered content')).toBeTruthy();
  });

  it('one faulty route does not blank a sibling route', () => {
    // The whole point of Q-04: a WebGL context loss in the 3D viewer must not take
    // the telemetry dashboard with it.
    withoutConsoleError(() => {
      render(
        <div>
          <RouteErrorBoundary routeName="/3d">
            <Boom msg="webgl context lost" />
          </RouteErrorBoundary>
          <RouteErrorBoundary routeName="/console">
            <span>telemetry alive</span>
          </RouteErrorBoundary>
        </div>,
      );
    });
    // data-route-error sits ON the alert surface (surfaceProps forwarding).
    expect(screen.getByRole('alert').getAttribute('data-route-error')).toBe('/3d');
    expect(screen.getByText('telemetry alive')).toBeTruthy();
  });

  it('brief boundaries get the light-paper treatment (/landing, /adopt)', () => {
    // Gap 4: the shared panel's brief variant restores the pre-migration
    // paper. The alert surface must be brief-sheet/line/ink, NOT the console
    // dialog surface, and the primary must take the brief-family accent
    // (od-public-primary = brief-mark fill — the family rule in index.css).
    withoutConsoleError(() => {
      render(
        <RouteErrorBoundary routeName="/landing" brief>
          <Boom msg="brief failure" />
        </RouteErrorBoundary>,
      );
    });
    const alert = screen.getByRole('alert');
    expect(alert.classList.contains('bg-brief-sheet')).toBe(true);
    expect(alert.classList.contains('border-brief-line')).toBe(true);
    expect(alert.classList.contains('text-brief-ink')).toBe(true);
    expect(alert.classList.contains('od-dialog-surface')).toBe(false);
    const primary = screen.getByRole('button', { name: 'Retry this section' });
    expect(primary.classList.contains('od-public-primary')).toBe(true);
    expect(screen.getByRole('button', { name: 'Dismiss' }).classList.contains('od-public-button')).toBe(true);
  });

  it('dialog-mode boundaries render at the xl width on the alert surface', () => {
    // Gap 5 (width half): dialogTitle case restores max-w-xl ON the shared
    // panel's surface (the old wrapper div carried it); the route-section
    // default stays max-w-md.
    withoutConsoleError(() => {
      render(
        <RouteErrorBoundary routeName="/modal:cert" dialogTitle="Qualification Certificate">
          <Boom />
        </RouteErrorBoundary>,
      );
    });
    const alert = screen.getByRole('alert');
    expect(alert.classList.contains('max-w-xl')).toBe(true);
    expect(alert.classList.contains('max-w-md')).toBe(false);
    expect(alert.textContent).toContain('Could not open: Qualification Certificate');
  });

  it('honours a custom fallback prop', () => {
    withoutConsoleError(() => {
      render(
        <RouteErrorBoundary routeName="/replay" fallback={<span>isolated replay</span>}>
          <Boom />
        </RouteErrorBoundary>,
      );
    });
    expect(screen.getByText('isolated replay')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});