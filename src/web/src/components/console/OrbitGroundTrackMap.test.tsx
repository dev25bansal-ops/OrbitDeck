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

describe('OrbitGroundTrackMap — GT-06 station labels', () => {
  /** Runtime station carrying an optional registry shortCode. */
  const rtStation = (
    id: string,
    name: string,
    over: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    id,
    name,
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
    ...over,
  });

  it('labels four ISTRAC stations distinctly via shortCode, not name.split(" ")[0]', () => {
    // GT-06 (senior ground-track review): the label was `name.split(' ')[0]`
    // and four registry names begin "ISTRAC" — so four stations rendered the
    // identical label "ISTRAC" on the map and in the network table, and an
    // operator could not tell Bengaluru from Port Blair from the HQ from Biak.
    // The registry already carries a distinct shortCode per station; the
    // runtime type did not, so the component could not read it. Prefer the
    // shortCode, keep the old split as the fallback for a frame that has none.
    const istr = (id: string, name: string, shortCode: string) =>
      rtStation(id, name, { shortCode });
    const stations = [
      istr('istrac-blr', 'ISTRAC Bengaluru GS-1', 'BLR1'),
      istr('port-blair', 'ISTRAC Port Blair Downrange', 'PBL'),
      istr('istrac-hq-blr', 'ISTRAC Headquarters, Bangalore', 'HQBL'),
      istr('biak', 'ISRO Biak Station (Indonesia)', 'BIAK'),
    ];
    const { container } = render(
      <OrbitGroundTrackMap
        state={{ ...baseState, groundStations: stations as unknown as SatelliteState['groundStations'] }}
      />,
    );
    // The network table below the map renders one label div per station.
    const labels = new Set<string>();
    for (const st of container.querySelectorAll('.truncate.font-bold')) {
      labels.add((st.textContent ?? '').trim());
    }
    expect(labels.has('BLR1')).toBe(true);
    expect(labels.has('PBL')).toBe(true);
    expect(labels.has('HQBL')).toBe(true);
    expect(labels.has('BIAK')).toBe(true);
    // The defect's fingerprint — four identical "ISTRAC" labels — is gone.
    expect(labels.has('ISTRAC')).toBe(false);
    expect(labels.size).toBe(4);
  });

  it('falls back to the first name token when a frame carries no shortCode', () => {
    // The old frames (and every fixture built before this change) have no
    // shortCode field; the component must still label them, exactly as before.
    const stations = [rtStation('svalbard-norway', 'Svalbard Polar Ground Station')];
    const { container } = render(
      <OrbitGroundTrackMap
        state={{ ...baseState, groundStations: stations as unknown as SatelliteState['groundStations'] }}
      />,
    );
    const labels = [...container.querySelectorAll('.truncate.font-bold')].map(
      (el) => (el.textContent ?? '').trim(),
    );
    expect(labels).toEqual(['Svalbard']);
  });
});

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

  it('HONESTY: with no position fix the map paints NO current-position marker (no fabricated (50, 30) dot)', () => {
    // The badge below the map already prints NO DATA for a lost fix, but the
    // marker was still painted at a fixed plausible point: `projectLongitudeX`
    // substitutes x = 50 for a non-finite longitude and `satY` substitutes
    // y = 30 for a non-finite latitude. The result was a confident dot at
    // (50, 30) — the map asserting a position the telemetry does not carry,
    // while the badge beside it said NO DATA. The map must show the track but
    // no current-position dot.
    const nanState = {
      ...baseState,
      latitudeDeg: Number.NaN,
      longitudeDeg: Number.NaN,
    };
    const { container } = render(<OrbitGroundTrackMap state={nanState} />);

    const paintedAtFabricatedPoint = [...container.querySelectorAll('circle')].filter(
      (c) => c.getAttribute('cx') === '50' && c.getAttribute('cy') === '30',
    );
    expect(
      paintedAtFabricatedPoint.length,
      'the map still fabricates a sub-satellite marker at the fixed (50, 30) fallback point while the badge reads NO DATA',
    ).toBe(0);
    // The marker is a GROUP, so a whole group disappearing is also a pin.
    expect(container.querySelector('[data-testid="satellite-marker"]')).toBeNull();
    // GT-02 (contract change, documented): this used to assert the ground
    // track "must still be drawn". That assertion pinned the FABRICATION: the
    // 46-point polyline existed only because projectLongitudeX(NaN)
    // substitutes x = 50 and the model painted it as a vertical track on the
    // prime meridian — while the badge below said "LNG: NO DATA". With the
    // fix, a state that has lost its longitude fix has no track to draw at
    // all (the period guard's honesty contract, extended). The map therefore
    // shows neither a marker nor a track for a fully-lost fix — just the
    // station markers and the NO POSITION FIX announcement.
    expect(container.querySelectorAll('polyline')).toHaveLength(0);
    // ...and the honest empty-state word is present instead of geometry.
    expect(container.textContent).toContain('NO POSITION FIX');
  });

  it('GT-02: a NaN LATITUDE alone keeps the model track (latitude is not a track input)', () => {
    // Guards the fix against over-reach: the wire model track is derived from
    // longitude + period + inclination + mission time — state.latitudeDeg is
    // NOT read by it. Only the longitude is load-bearing, so a frame that lost
    // its latitude still legitimately shows the track (with no marker dot).
    const { container } = render(
      <OrbitGroundTrackMap state={{ ...baseState, latitudeDeg: Number.NaN }} />,
    );
    expect(container.querySelectorAll('polyline').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-testid="satellite-marker"]')).toBeNull();
  });

  it('HONESTY: a half-lost fix (one coordinate non-finite) also suppresses the marker', () => {
    // Either half missing means there is no position fix at all; the badge
    // prints NO DATA in precisely that half. Painting the other half's
    // coordinate against a fabricated partner is the same invention. Pre-fix
    // the dot still existed (r="1.1" at a substituted partner coordinate), so
    // the assertion is on the painted geometry, not on a wrapper that only
    // exists after the fix.
    for (const partial of [
      { latitudeDeg: Number.NaN, longitudeDeg: 77.59 },
      { latitudeDeg: 12.97, longitudeDeg: Number.NaN },
    ]) {
      const { container, unmount } = render(
        <OrbitGroundTrackMap state={{ ...baseState, ...partial }} />,
      );
      const satDot = container.querySelector('circle[r="1.1"]');
      expect(
        satDot,
        `a half-lost fix (${JSON.stringify(partial)}) still paints the sub-satellite dot at a substituted partner coordinate`,
      ).toBeNull();
      expect(container.querySelector('[data-testid="satellite-marker"]')).toBeNull();
      unmount();
    }
  });

  it('still paints the live marker when a finite fix exists, at the projected point', () => {
    // The over-correction guard: dropping the marker for EVERY frame would pass
    // the two tests above and leave the map with no current position at all.
    const { container } = render(<OrbitGroundTrackMap state={baseState} />);
    const marker = container.querySelector('[data-testid="satellite-marker"]');
    expect(marker).not.toBeNull();
    const dot = marker!.querySelector('circle[r="1.1"]');
    expect(dot).not.toBeNull();
    // Bengaluru 77.59°E → ((77.59 + 180) / 360) * 100 = 71.553; lat 12.97 →
    // ((90 - 12.97) / 180) * 60 = 25.677. Not the (50, 30) fallback.
    expect(Number(dot!.getAttribute('cx'))).toBeCloseTo(71.553, 2);
    expect(Number(dot!.getAttribute('cy'))).toBeCloseTo(25.677, 2);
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

describe('OrbitGroundTrackMap — memo keys TLE identity, not just spacecraft id', () => {
  // Real public ISS TLE (same fixture as OrbitGroundTrackMap.test.ts, epoch
  // 2008-09-20.5178) and a same-satellite reload one epoch later: identical
  // id 25544 / international designator, mean anomaly advanced 2° — a fresh
  // TLE for the SAME spacecraft. The old memo deps [memoKey, id, twinEpochMs]
  // were unchanged by such a reload within a 10s bucket, so the map served
  // the previous TLE's track for up to 10 s. The fix keys on the raw TLE lines.
  const ISS_A_L1 = '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
  const ISS_A_L2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.4981554441302';
  const ISS_B_L2 = '2 25544  51.6416 247.4627 0006703 130.5360 327.0288 15.4981554551303';

  const trackPoints = (container: HTMLElement): string =>
    [...container.querySelectorAll('polyline')]
      .map((p) => p.getAttribute('points') ?? '')
      .join(' ');

  it('same id, changed TLE, same 10s bucket → recomputes instead of serving the stale track', () => {
    const modelA = {
      id: 'tle-test',
      name: 'TLE Test Sat',
      tleLine1: ISS_A_L1,
      tleLine2: ISS_A_L2,
    } as unknown as SatelliteState['spacecraftModel'];
    const modelB = {
      id: 'tle-test', // SAME id — only the TLE content changed
      name: 'TLE Test Sat',
      tleLine1: ISS_A_L1,
      tleLine2: ISS_B_L2,
    } as unknown as SatelliteState['spacecraftModel'];
    const stateA = { ...baseState, missionTimeSeconds: 1234.5, spacecraftModel: modelA };
    // Same 10s bucket (123.45 → 123), so memoKey cannot be what flips it.
    const stateB = { ...stateA, spacecraftModel: modelB };
    expect(Math.floor(stateA.missionTimeSeconds / 10)).toBe(
      Math.floor(stateB.missionTimeSeconds / 10),
    );

    const { container, rerender } = render(<OrbitGroundTrackMap state={stateA} />);
    const first = trackPoints(container);
    expect(first.split(' ').filter(Boolean).length).toBeGreaterThanOrEqual(10);

    rerender(<OrbitGroundTrackMap state={stateB} />);
    const second = trackPoints(container);
    expect(
      second,
      'same-spacecraft TLE reload in the same 10s bucket still served the previous track from memo',
    ).not.toBe(first);
  });

  it('identical TLE in the same bucket is still a memo hit (the fix does not defeat the 10s memo)', () => {
    const modelA = {
      id: 'tle-test',
      name: 'TLE Test Sat',
      tleLine1: ISS_A_L1,
      tleLine2: ISS_A_L2,
    } as unknown as SatelliteState['spacecraftModel'];
    const { container, rerender } = render(
      <OrbitGroundTrackMap state={{ ...baseState, missionTimeSeconds: 1234.5, spacecraftModel: modelA }} />,
    );
    const first = trackPoints(container);
    // String equality alone would stay green whenever a recompute's 1-decimal
    // points coincide with the cached ones, so count the fallback builder's
    // one-per-recompute Date.now() read (twin is unregistered in this fixture)
    // across the rerender: a memo miss calls it, a memo hit does not.
    const nowSpy = vi.spyOn(Date, 'now');
    try {
      const callsBefore = nowSpy.mock.calls.length;
      rerender(
        <OrbitGroundTrackMap state={{ ...baseState, missionTimeSeconds: 1239.9, spacecraftModel: modelA }} />,
      );
      expect(nowSpy.mock.calls.length - callsBefore).toBe(0);
    } finally {
      nowSpy.mockRestore();
    }
    expect(trackPoints(container)).toBe(first);
  });
});

describe('OrbitGroundTrackMap — pass claims must follow geometry, not the rehearsal countdown (A2-Ticket-2)', () => {
  // isInPass is a pure elapsed-time rehearsal countdown (groundStationSeed +
  // physicsEngine tick). Elevation is recomputed honestly every tick and the RF
  // linkUp gate already requires elevationDeg >= minElevationDeg. A countdown
  // can therefore say "in pass" while the satellite is over the far side of
  // Earth (elevation negative). The display must not claim IN PASS then.
  const farSideStation = {
    id: 'istrac-blr',
    name: 'ISTRAC Bengaluru GS-1',
    shortCode: 'BLR1',
    country: 'India',
    latitude: 12.97,
    longitude: 77.59,
    elevationM: 920,
    frequencyBand: 'S-Band',
    minElevationDeg: 5,
    isInPass: true, // countdown says in-pass…
    azimuthDeg: 142.4,
    elevationDeg: -42.0, // …but geometry says below the horizon
    slantRangeKm: 8900,
    nextPassInSeconds: 0,
    passDurationSeconds: 480,
    maxElevationDeg: 78.4,
  };

  it('does not claim IN PASS for a countdown-in-pass station below its minimum elevation', () => {
    const { container } = render(
      <OrbitGroundTrackMap
        state={
          {
            ...baseState,
            groundStations: [farSideStation],
            activeGroundStation: farSideStation,
          } as unknown as SatelliteState
        }
      />,
    );
    const text = container.textContent ?? '';
    // Non-vacuity: the station rendered, so the passes table mounted.
    expect(text).toContain('BLR1');
    expect(text).not.toContain('IN PASS');
  });

  it('still claims IN PASS when the countdown and the geometry agree', () => {
    const overhead = { ...farSideStation, elevationDeg: 45 };
    const { container } = render(
      <OrbitGroundTrackMap
        state={
          {
            ...baseState,
            groundStations: [overhead],
            activeGroundStation: overhead,
          } as unknown as SatelliteState
        }
      />,
    );
    expect(container.textContent ?? '').toContain('IN PASS');
  });
});
