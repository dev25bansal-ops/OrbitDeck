/**
 * Component-level tests for OrbitGroundTrackMap.tsx.
 *
 * Verifies:
 *  1. Telemetry and coordinates formatting (wrapping [0, 360) longitudes to °E/°W).
 *  2. Robustness against missing/non-finite telemetry (NaN latitude/longitude, missing stations).
 *  3. SVG projection validity (finite cy coordinates on marker).
 *  4. Correct pass time format (no spurious negative sign on future passes).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import type { SatelliteState } from '../../types/satellite';
import { OrbitGroundTrackMap } from './OrbitGroundTrackMap';

vi.mock('../../state/twinStore', () => ({
  twinStore: { transport: { onSnapshot: () => () => {} } },
}));

afterEach(cleanup);

const baseState: SatelliteState = {
  timestamp: 1_700_000_000_000,
  missionTimeSeconds: 120,
  altitudeKm: 500.5,
  velocityKmS: 7.62,
  latitudeDeg: 12.97,
  longitudeDeg: 77.59,
  inclinationDeg: 97.4,
  inEclipse: false,
  orbitalPeriodMin: 95.2,
  apogeeKm: 515,
  perigeeKm: 508,
  spacecraftModel: { id: 'test-sat', name: 'Test Sat' },
  groundStations: [
    {
      id: 'BLR',
      name: 'Bengaluru GS',
      country: 'IN',
      latitude: 12.97,
      longitude: 77.59,
      elevationM: 920,
      frequencyBand: 'S-Band',
      minElevationDeg: 5,
      isInPass: false,
      azimuthDeg: 45,
      elevationDeg: 30,
      slantRangeKm: 800,
      nextPassInSeconds: 600,
      passDurationSeconds: 480,
      maxElevationDeg: 75,
    },
  ],
  activeGroundStation: {
    id: 'BLR',
    name: 'Bengaluru GS',
    country: 'IN',
    latitude: 12.97,
    longitude: 77.59,
    elevationM: 920,
    frequencyBand: 'S-Band',
    minElevationDeg: 5,
    isInPass: false,
    azimuthDeg: 45,
    elevationDeg: 30,
    slantRangeKm: 800,
    nextPassInSeconds: 600,
    passDurationSeconds: 480,
    maxElevationDeg: 75,
  },
  attitude: { mode: 'Nadir', ratesDegS: [0, 0, 0] },
  reactionWheels: [],
  starTrackers: [],
  battery: { busVoltageV: 28, stateOfChargePct: 90, cells: [] },
  solarArrays: [],
  thermalNodes: [],
  rf: { frequencyMhz: 2200, snrDb: 15, bitErrorRate: 1e-6 },
  propulsion: { tankPressureBar: 10, propellantMassKg: 2, chamberTempC: 20, valveState: 'Closed' },
  activeAlarmsCount: 0,
  globalHealth: 100,
} as unknown as SatelliteState;

describe('OrbitGroundTrackMap — coordinate badge formatting', () => {
  it('formats eastern hemisphere coordinates as °E', () => {
    render(<OrbitGroundTrackMap state={baseState} />);
    expect(screen.getByText('77.59°E')).toBeTruthy();
    expect(screen.getByText('12.97°N')).toBeTruthy();
  });

  it('wraps [0, 360) western hemisphere longitudes to degrees West (e.g. Santiago at 289.33° -> 70.67°W)', () => {
    const santiagoState = {
      ...baseState,
      latitudeDeg: -33.45,
      longitudeDeg: 289.3307, // 360 - 70.6693
    };
    render(<OrbitGroundTrackMap state={santiagoState} />);
    // Must NOT render 289.33°E; it must wrap to 70.67°W
    expect(screen.queryByText(/289\.33.*°E/)).toBeNull();
    expect(screen.getByText('70.67°W')).toBeTruthy();
    expect(screen.getByText('33.45°S')).toBeTruthy();
  });

  it('renders NO DATA when latitude or longitude is NaN, and keeps marker cy finite', () => {
    const nanState = {
      ...baseState,
      latitudeDeg: Number.NaN,
      longitudeDeg: Number.NaN,
    };
    const { container } = render(<OrbitGroundTrackMap state={nanState} />);
    expect(screen.queryByText(/NaN/)).toBeNull();
    expect(screen.getAllByText('NO DATA').length).toBeGreaterThanOrEqual(2);

    // Marker circles must have finite cx and cy
    const circles = container.querySelectorAll('circle');
    for (const circle of circles) {
      const cy = circle.getAttribute('cy');
      if (cy !== null) {
        expect(cy).not.toBe('NaN');
        expect(Number.isFinite(Number(cy))).toBe(true);
      }
    }
  });

  it('renders pass time without a spurious negative sign for upcoming passes', () => {
    render(<OrbitGroundTrackMap state={baseState} />);
    // Pass is in 600s = 10m; must render "Pass in ~10m" (not "Pass in -10m")
    expect(screen.getByText('Pass in ~10m')).toBeTruthy();
    expect(screen.queryByText('Pass in -10m')).toBeNull();
  });

  it('gracefully handles missing ground stations and active ground station without throwing', () => {
    const minimalState = {
      ...baseState,
      groundStations: undefined as unknown as SatelliteState['groundStations'],
      activeGroundStation: undefined as unknown as SatelliteState['activeGroundStation'],
    };
    expect(() => render(<OrbitGroundTrackMap state={minimalState} />)).not.toThrow();
  });

  it('renders without throwing when a frame has lost its spacecraftModel (same input the polyline builder already handles)', () => {
    // groundTrackProjection.test.ts:193 pins that buildGroundTrackPolylinePoints
    // "falls back instead of throwing" when state.spacecraftModel is absent — the W59
    // comment on the builder names this "a legitimate state, not an exception". But the
    // memo below it reads state.spacecraftModel.id as a USE-DEP, and the deps array is
    // evaluated on every render BEFORE the memo callback (and therefore before the
    // guarded builder) runs. So for the exact frame the builder was hardened for, the
    // component threw `Cannot read properties of undefined (reading 'id')` straight out
    // of render() and blanked the whole ground-track panel instead of drawing the
    // sine-model track. The panel must survive the same frame its own builder survives.
    const noModel = { ...baseState } as Record<string, unknown>;
    delete noModel.spacecraftModel;
    expect(() =>
      render(<OrbitGroundTrackMap state={noModel as unknown as SatelliteState} />),
    ).not.toThrow();
  });
});
