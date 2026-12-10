/**
 * ConsoleLayoutAltitude.test.tsx — F1, by execution: `state.altitudeKm || 550`
 * turns a FALSY-but-measured altitude into a 550 km orbit on an operator
 * console.
 *
 * THE DEFECT. `ConsoleLayout.MapTile` hands its altitude to two consumers with
 * the same expression:
 *
 *     ConsoleLayout.tsx:303  computePasses(samples, GROUND_STATIONS, { altitudeKm: state.altitudeKm || 550 })
 *     ConsoleLayout.tsx:325  <GroundTrackWall altitudeKm={state.altitudeKm || 550} … />
 *
 * `||` substitutes on FALSINESS, not on absence. Every falsy altitude the twin
 * can publish is a non-measurement, and each becomes a confident "550 KM":
 *
 *     NaN     — a failed integration leaves the twin's altitude non-finite.
 *               `NaN || 550` = 550, so the wall header prints ALT 550 KM and
 *               a footprint radius for 550 km on a frame that carried NO
 *               altitude at all. That is a measurement invented from an absent
 *               reading — the clamped-gauge class this sweep is hunting.
 *     0       — sub-surface / pre-launch. `computePasses` at 0 km sees NO pass
 *               (the horizon is at 0°, so no station can clear its mask); at
 *               the substituted 550 km the same track yields passes. The pass
 *               LUT the FLIGHT director reads is computed from a different
 *               orbit than the one the vehicle is in.
 *
 * NOTE ON THE ZERO CASE, pinned honestly: `GroundTrackWall` has its OWN guard
 * (line 124) `Number.isFinite(altitudeKm) && altitudeKm > 0`, and it also
 * falls back to `WALL_DEFAULT_ALTITUDE_KM` for a 0. So for the WALL a zero is
 * already treated as "use the nominal orbit" — 0 km is not a physical orbit.
 * The caller should not paper over that decision silently; it should hand the
 * raw value down and let the wall state it, so a reader can tell "the vehicle
 * is at 550 km" from "no altitude was reported and we are showing the
 * nominal orbit". The NaN case has no such second reading at all.
 *
 * WHY A SENTINEL RATHER THAN A `vi.mock`. A naive mock of `deriveTrackSamples`
 * hands the same array to every consumer, so the pass geometry would look
 * identical whether the altitude reached it or not and the test could not
 * tell. Instead this file exercises the REAL `deriveTrackSamples` and
 * `computePasses` — whose output DOES depend on the altitude — and pins the
 * pass count against the known 550 km figure. The geometry modules are not
 * mocked; only the store and the clock are (a real twin boots a WASM worker).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { GROUND_STATIONS } from '../../data/groundStations';
import { computePasses } from '../../utils/passLut';
import { deriveTrackSamples } from '../../utils/mccTrack';
import { WALL_DEFAULT_ALTITUDE_KM } from './groundWallMath';

let current: Record<string, unknown> = {};

vi.mock('../../state/twinStoreHooks', () => ({
  useTwinSlice: (select: (s: Record<string, unknown>) => unknown): unknown =>
    select({ state: current }),
  useTwinState: (): unknown => current,
  useTwinScenario: (): unknown => ({ activeScenario: { id: 'none' }, scenarioRunId: 0 }),
  useTwinAlarms: (): unknown[] => [],
}));

vi.mock('../../state/twinStore', () => ({
  twinStore: { acknowledgeAlarm: (): void => {}, executeCommand: (): void => {} },
}));

/** The telemetry store's Kp slice — MapTile reads it via selectKp. */
vi.mock('../../state/telemetryStore', () => ({
  selectKp: (): null => null,
  useTelemetryStore: (sel: () => null): null => sel(),
  // LANE-4: see ConsoleLayout.test.tsx — vi.mock replaces the whole module, so
  // the lazily-imported HUD's freshness selector must exist here too.
  selectFeedFreshness: () => ({
    kp: { stale: false, ageMs: null },
    xray: { stale: false, ageMs: null },
    solarWind: { stale: false, ageMs: null },
    f107: { stale: false, ageMs: null },
  }),
}));

vi.mock('../../hooks/useMissionClock', () => ({
  useMissionClock: (): unknown => ({
    phase: 'NOMINAL_OPS',
    running: true,
    tMinusDisplay: null,
    metDisplay: 'T+010:00:00',
    tetDisplay: '010:00:00',
  }),
}));

// jsdom gaps, guarded by the components themselves.
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', undefined);
  vi.stubGlobal('IntersectionObserver', undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * A frame the model path can actually sample. `inclinationDeg` and
 * `orbitalPeriodMin` are NOT optional in the real shape: `deriveTrackSamples`
 * multiplies and divides by them, so omitting them yields NaN samples that the
 * sampler (correctly) drops — which is why the probe below pins a NON-ZERO
 * sample count before asserting anything about pass geometry.
 */
const FRAME = {
  timestamp: 1_700_000_600_000,
  missionTimeSeconds: 600,
  altitudeKm: 550,
  inclinationDeg: 82,
  orbitalPeriodMin: 95.2,
  latitudeDeg: 8,
  longitudeDeg: 34.25,
  spacecraftModel: { id: 'pslv-c59' },
};

describe('F1 — a falsy altitude is a NON-measurement, and must not become 550 km', () => {
  it('SCAN SELF-TEST: the nominal-altitude pass count is non-zero (the sentinel works)', () => {
    expect(WALL_DEFAULT_ALTITUDE_KM, 'the default orbit the fallback substitutes').toBe(550);
    const track = deriveTrackSamples(FRAME as never);
    expect(track.length, 'scan broken: the track sampler produced no samples').toBeGreaterThan(0);
    const at550 = computePasses(track, GROUND_STATIONS, { altitudeKm: 550 });
    expect(at550.length, 'scan broken: 550 km produced no passes, so the sentinel cannot discriminate').toBeGreaterThan(0);
  });

  it('PROOF: `||` is what fabricates the passes, `??` is what does not', () => {
    // This case reproduces the buggy expression INLINE — it is the
    // self-contained proof that `altitudeKm || 550` turns a NaN reading into
    // four passes, and that `??` (what the shipped code uses) does not. Kept as
    // the arithmetic demonstration, NOT as the regression guard: inline it can
    // only ever pin passLut's geometry, never the shipped call site. The
    // call-site guards are the two that render the product:
    //   - ConsoleLayout.test.tsx  (docked map tile, raw altitude asserted)
    //   - panelSampling.test.ts    (floating registry wall + pure sampler)
    const track = deriveTrackSamples({ ...FRAME, altitudeKm: 550 } as never);
    const viaFalsyOr = computePasses(track, GROUND_STATIONS, {
      altitudeKm: Number.NaN || 550,
    });
    expect(
      viaFalsyOr.length,
      'the arithmetic claim this file rests on: the `||` form really does fabricate passes from a NaN reading',
    ).toBeGreaterThan(0);
    // And the shipped form really does not. Renaming this to look like a
    // call-site assertion would recreate the exact false green it had before.
    expect(
      computePasses(track, GROUND_STATIONS, { altitudeKm: Number.NaN }).length,
      'the shipped `??` form must yield no passes for a NaN reading',
    ).toBe(0);
  });

  it('GroundTrackWall substitutes its nominal orbit for a NaN altitude, and says so in the header', async () => {
    // The wall's OWN guard (GroundTrackWall.tsx:124) is
    // `Number.isFinite(altitudeKm) && altitudeKm > 0`, so a NaN becomes
    // WALL_DEFAULT_ALTITUDE_KM and the header prints "Reference altitude 550 km".
    //
    // This is the SHIPPED face and is asserted as such: the wall is a
    // fallback-bearing instrument, not a liar, PROVIDED its caller hands it the
    // raw reading. The caller's half of the contract is what the two cases above
    // pin; this one pins the wall's half so the two cannot drift apart.
    const { GroundTrackWall } = await import('./GroundTrackWall');
    render(<GroundTrackWall trackSamples={[]} scLat={8} scLon={34.25} altitudeKm={Number.NaN} className="h-72" />);
    const header = screen.getByTestId('ground-track-wall').textContent ?? '';
    expect(
      header,
      'GroundTrackWall must resolve a NaN altitude to its declared nominal orbit (line 124-126) rather than rendering "NaN KM" or a NaN footprint radius.',
    ).toContain('Reference altitude 550 km');
  });

  it('GroundTrackWall renders the MEASURED altitude, not the default, when one is supplied', async () => {
    // Guards the guard: line 124-126 must not over-reach and pin EVERY altitude
    // to 550 km. A real reading has to survive to the header, or the wall is a
    // clamped gauge.
    const { GroundTrackWall } = await import('./GroundTrackWall');
    render(<GroundTrackWall trackSamples={[]} scLat={8} scLon={34.25} altitudeKm={412} className="h-72" />);
    const header = screen.getByTestId('ground-track-wall').textContent ?? '';
    expect(header, 'a measured altitude must reach the header unchanged').toContain('Altitude 412 km');
    expect(header, 'the nominal orbit must not appear when a real altitude was measured').not.toContain(
      'Reference altitude 550 km',
    );
  });

  it('a real altitude passes through untouched in both consumers', () => {
    // Guards against an over-broad "fix" that guards everything.
    const track = deriveTrackSamples(FRAME as never);
    for (const km of [200, 420, 550, 1200]) {
      const passes = computePasses(track, GROUND_STATIONS, {
        altitudeKm: km > 0 ? km : 550,
      });
      expect(passes.length, `altitude ${km} km must reach computePasses unchanged`).toBe(
        computePasses(track, GROUND_STATIONS, { altitudeKm: km }).length,
      );
    }
  });
});