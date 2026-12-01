/**
 * ConstellationFleetView — the NON-FINITE (NaN / no-data) cell contract.
 *
 * WHY THIS SUITE EXISTS. The fleet row cells used to guard with `!= null`, which
 * ADMITS NaN: `NaN != null` is true, so a satellite whose health / battery /
 * solar / pass-timing / miss-distance channel carries a non-finite reading
 * rendered a LITERAL "NaN%" / "NaNkm" / "In NaNm" into the operator-facing table.
 * That contradicted two things in the SAME file's own contract:
 *   1. `fleetIntegrityPct` (the card above the table) already routes NaN through
 *      `Number.isFinite` and emits the em-dash, and
 *   2. this view's sibling test asserts the card "never renders NaN or undefined".
 * A row cell that prints "NaN%" while the card above it honestly prints "—" is
 * internally inconsistent, and an operator reading a per-craft NaN cell gets a
 * measurement the data does not contain.
 *
 * THE FIX: the numeric row cells use `Number.isFinite` so a NaN/missing channel
 * renders the same em-dash the operator expects — never a literal "NaN".
 *
 * The `fleet` prop is the seam: the modal (modalRegistry) renders the static
 * demo snapshot, but the component accepts an injected `fleet`, so these tests
 * reach the genuinely-malformed rows the shipped snapshot cannot produce.
 *
 * RED-on-revert: reverting `Number.isFinite` back to `!= null` makes every NaN
 * case below render "NaN…" again and these assertions fail. Executed assertions,
 * no source scans.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ConstellationFleetView } from './ConstellationFleetView';
import type { FleetSatellite } from './fleetSelectors';

afterEach(cleanup);
afterEach(() => { vi.restoreAllMocks(); });

const nanSat = (over: Partial<FleetSatellite> = {}): FleetSatellite => ({
  id: 'nan-01',
  name: 'Ghost Sat',
  noradId: 99099,
  altitudeKm: 500,
  lat: 0,
  lng: 0,
  healthPct: Number.NaN,
  status: 'Nominal',
  activeAlarmCount: 0,
  batterySocPct: Number.NaN,
  solarWatts: Number.NaN,
  nextPassGs: 'GS-1',
  nextPassInMin: Number.NaN,
  conjunctionRisk: 'MED',
  missDistanceKm: Number.NaN,
  ...over,
});

describe('ConstellationFleetView — a NaN channel renders "—", never a literal "NaN"', () => {
  it('does not print "NaN" anywhere in the table for a fully-NaN row', () => {
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[nanSat()]}
      />,
    );
    // The load-bearing assertion: no NaN leaks into ANY rendered cell. This is
    // the operator-visible defect — a literal "NaN%" in a telemetry cell.
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('NaN');
    // And the honest em-dash IS present where the readings were unreadable.
    expect(body).toContain('—');
  });

  it('renders the bus-health em-dash for NaN, but still colour-bands a FINITE low value', () => {
    // NaN → em-dash + neutral (slate) tone.
    render(
      <ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} fleet={[nanSat()]} />,
    );
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    cleanup();

    // A FINITE low health must still read its value and take the red band — the
    // guard must route NaN to "—" without masking a real 45%.
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[nanSat({ id: 'low-01', healthPct: 45 })]}
      />,
    );
    const cell = screen.getByText('45%') as HTMLElement;
    expect(cell).toBeTruthy();
    expect(cell.className).toContain('text-mcc-critical');
  });

  it('renders the pass-timing em-dash for a NaN nextPassInMin, not "In NaNm"', () => {
    render(
      <ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} fleet={[nanSat()]} />,
    );
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('In NaN');
    // A finite future pass still reads its minutes.
    cleanup();
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[nanSat({ id: 'fin-01', nextPassInMin: 14 })]}
      />,
    );
    expect(document.body.textContent ?? '').toContain('In 14m');
  });

  it('renders the conjunction distance em-dash for a NaN missDistanceKm, not "NaNkm"', () => {
    render(
      <ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} fleet={[nanSat()]} />,
    );
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('NaNkm');
    // The card above the table and the row cell must agree: neither prints NaN.
    expect(body).not.toContain('NaN');
  });

  it('renders the altitude em-dash for a NaN altitudeKm, not "NaNkm" (W5)', () => {
    // The identification line interpolated `{sat.altitudeKm}km` with no guard,
    // so a failed-integration altitude printed "Alt: NaNkm" beside the NORAD id.
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[nanSat({ altitudeKm: Number.NaN })]}
      />,
    );
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('NaNkm');
    expect(body).toContain('Alt: —km');
    // A finite altitude still reads its value.
    cleanup();
    render(
      <ConstellationFleetView
        onSelectSatellite={vi.fn()}
        onClose={vi.fn()}
        fleet={[nanSat({ id: 'alt-ok', altitudeKm: 512.7 })]}
      />,
    );
    expect(document.body.textContent ?? '').toContain('Alt: 512.7km');
  });
});
