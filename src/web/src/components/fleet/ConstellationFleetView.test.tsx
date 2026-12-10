import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ConstellationFleetView } from './ConstellationFleetView';
import type { FleetSatellite } from './fleetSelectors';

afterEach(cleanup);
afterEach(() => { vi.restoreAllMocks(); });

const sampleSat = (over: Partial<FleetSatellite> = {}): FleetSatellite => ({
  id: 'sat-test-01',
  name: 'Test Satellite 01',
  noradId: 99001,
  altitudeKm: 500,
  lat: 0,
  lng: 0,
  healthPct: 90,
  status: 'Nominal',
  activeAlarmCount: 0,
  batterySocPct: 95,
  solarWatts: 120,
  nextPassGs: 'GS-1',
  nextPassInMin: 10,
  conjunctionRisk: 'LOW',
  missDistanceKm: 500,
  ...over,
});

describe('ConstellationFleetView — telemetry status mapping and fallback states', () => {
  it('does not map Safe Mode to emerald nominal style', () => {
    const fleet: FleetSatellite[] = [
      sampleSat({ id: 'safe-01', status: 'Safe Mode' }),
    ];
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={fleet}
      />,
    );

    const badge = screen.getByText('Safe Mode');
    expect(badge.className).not.toContain('bg-emerald-100');
    expect(badge.className).not.toContain('bg-mcc-nominal');
    expect(badge.className).toContain('bg-mcc-caution');
  });

  it('styles the Eclipse pill with the MCC crew token, not raw indigo (W6)', () => {
    // The eclipse status pill used `text-indigo-300` / `border-indigo-400`,
    // colours that are not in the MCC token set — the one place the fleet modal
    // broke the console palette. Eclipse now maps to the crew (cyan) token.
    const fleet: FleetSatellite[] = [sampleSat({ id: 'ecl-01', status: 'Eclipse', solarWatts: 0 })];
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={fleet}
      />,
    );
    const badge = screen.getByText('Eclipse');
    expect(badge.className).toContain('text-mcc-crew');
    expect(badge.className).toContain('border-mcc-crew/50');
    expect(badge.className).not.toContain('indigo');
  });

  it('renders fallback values when telemetry metrics are null or undefined without throwing', () => {
    const partialSat = sampleSat({
      id: 'partial-01',
      status: undefined as unknown as FleetSatellite['status'],
      batterySocPct: undefined as unknown as number,
      solarWatts: undefined as unknown as number,
      missDistanceKm: undefined as unknown as number,
      nextPassInMin: undefined as unknown as number,
    });

    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[partialSat]}
      />,
    );

    // Should render UNKNOWN badge rather than blank emerald badge
    expect(screen.getByText('UNKNOWN')).toBeTruthy();
    // Should render em-dashes for missing telemetry metrics
    const body = document.body.textContent ?? '';
    expect(body).toContain('—');
  });

  it('pluralizes watch items when multiple conjunction watches exist', () => {
    const multiWatchFleet: FleetSatellite[] = [
      sampleSat({ id: 'w1', name: 'Sat A', conjunctionRisk: 'MED', missDistanceKm: 5 }),
      sampleSat({ id: 'w2', name: 'Sat B', conjunctionRisk: 'HIGH', missDistanceKm: 1 }),
    ];

    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={multiWatchFleet}
      />,
    );

    expect(screen.getByText(/2 Watches:/)).toBeTruthy();
  });

  /**
   * NEXTPASS-LABEL — the NEXT GROUND PASS cell renders `In -${sat.nextPassInMin}m`
   * (ConstellationFleetView.tsx:364) for any future pass. `nextPassInMin` is minutes
   * UNTIL the pass (the field is compared `=== 0` for the in-progress case and fed to
   * `activePasses` as the "currently in progress" selector), so a value of 14 means the
   * pass is 14 minutes in the FUTURE. The literal `In -14m` reads as "in minus 14
   * minutes" — 14 minutes AGO — the direct opposite of the data, and it contradicts the
   * cell's own "NEXT GROUND PASS" header. This is a UI string claiming a direction the
   * code does not back: an operator planning an uplink window reads a past pass as a
   * future one. The in-progress case (`nextPassInMin === 0` → "IN PASS NOW") is
   * unaffected; only the future-pass label is wrong.
   */
  it('labels a future pass as minutes in the future, not a negative/elapsed reading', () => {
    const futureSat = sampleSat({ id: 'future-01', nextPassInMin: 14 });
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[futureSat]}
      />,
    );

    const body = document.body.textContent ?? '';
    // RED on the pre-fix `In -14m`: a future pass must not read as a negative/elapsed
    // time. The cell must say the pass is 14 minutes out, not -14.
    expect(body).not.toContain('In -14');
    // The label reads "In 14m" (minutes until), not "In -14m" (elapsed).
    expect(body).toContain('In 14m');
  });

  it('still reports an in-progress pass (nextPassInMin 0) as IN PASS NOW', () => {
    const inPassSat = sampleSat({ id: 'inpass-01', nextPassInMin: 0 });
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[inPassSat]}
      />,
    );

    expect(document.body.textContent ?? '').toContain('IN PASS NOW');
  });

  it('uses the dark MCC palette, responsive layout, and focus-visible rings with no light-mode classes', () => {
    const { container } = render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[sampleSat({ id: 'dark-01' })]}
      />,
    );

    const html = container.innerHTML;
    for (const forbidden of ['bg-white', 'bg-slate-50', 'bg-slate-100', 'text-slate-900', 'bg-sky-600', 'rounded-2xl']) {
      expect(html).not.toContain(forbidden);
    }

    const activeFilter = screen.getByRole('button', { name: 'ALL' });
    expect(activeFilter.getAttribute('aria-pressed')).toBe('true');
    expect(activeFilter.classList.contains('od-control-primary')).toBe(true);
    expect(activeFilter.className).toContain('focus-visible:ring-mcc-accent');

    expect(container.querySelector('.grid-cols-1.sm\\:grid-cols-2.lg\\:grid-cols-4')).not.toBeNull();
  });
});
