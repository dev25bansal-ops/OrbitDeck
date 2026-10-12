/**
 * D-42 (defect register) — OrbitGroundTrackMap twin registration.
 *
 * The SGP4 ground-track epoch must come from the registered twin
 * (getMissionStartMs() + missionTimeSeconds*1000), NOT the wall-clock
 * Date.now() fallback — the fallback mixed wall clock with sim time and made
 * the polyline slide at ~2x the live marker, the exact regression the
 * component header claims was fixed. This suite pins the pure polyline
 * builder's epoch-anchoring contract (registration itself is wired in the
 * component's mount effect over twinStore.transport.onSnapshot).
 *
 * Repo convention: pure-logic tests. buildGroundTrackPolylinePoints reads
 * only the orbit-bearing fields of SatelliteState, so the state is a minimal
 * cast (same technique as mccTrack.test.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import type { SatelliteState } from '../../types/satellite';
import { OrbitPropagator } from '../../sim/orbitPropagator';
import { buildGroundTrackPolylinePoints } from './groundTrackPolyline';

// The component module imports twinStore, whose construction spins up the
// physics twin and live-feed pollers. The pure builder never touches it —
// stub the module so the import stays hermetic.
vi.mock('../../state/twinStore', () => ({
  twinStore: { transport: { onSnapshot: () => () => {} } },
}));

/** Minimal orbit-bearing state — only the fields the polyline builder reads. */
const orbitState = (over: Partial<SatelliteState> = {}): SatelliteState =>
  ({
    missionTimeSeconds: 1234.5,
    longitudeDeg: 13.5,
    latitudeDeg: 0,
    inclinationDeg: 28.5,
    orbitalPeriodMin: 95.2,
    timestamp: 1_700_000_000_000,
    ...over,
  }) as unknown as SatelliteState;

const tleModel = (tleLine1: string, tleLine2: string): SatelliteState['spacecraftModel'] =>
  ({ id: 'tle-test', name: 'TLE Test Sat', tleLine1, tleLine2 }) as unknown as SatelliteState['spacecraftModel'];

// Real public ISS TLE (canonical satellite.js README example, epoch
// 2008-09-20.5178) — anchored frames near noon UTC that day so the ±45 min
// sampling window propagates cleanly (same fixture as mccTrack.test.ts).
const ISS_LINE1 = '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
const ISS_LINE2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.4981554441302';
const FRAME_MS = 1_221_912_000_000; // 2008-09-20T12:00:00Z
const MET_S = 1234.5;

/**
 * Independent expected-value builder: the same ±45 min @ 2 min SGP4 grid and
 * 100x60 viewBox projection as the component, anchored at an explicit epoch —
 * no wall clock anywhere, so a mismatch proves Date.now() leaked in.
 *
 * W59: the projection wraps to [-180, 180] exactly as `projectLongitudeX` does,
 * because the ISS TLE genuinely puts this track through longitudes above 180°E:
 * with the old bare `((lng + 180) / 360) * 100` the oracle here EXPECTED x = 122.3
 * while the live marker sat at 22.3 — the oracle was pinning the same phantom-180°
 * bug the builder had. Both sides now wrap, so a divergence means a REAL
 * difference, not two copies of one bug. (The dateline sweep that pins the wrap
 * itself against an independent oracle lives in groundTrackProjection.test.ts.)
 */
function expectedPolyline(baseTimeMs: number, model: SatelliteState['spacecraftModel']): string {
  const m = model as { tleLine1?: string; tleLine2?: string };
  const prop = new OrbitPropagator(m.tleLine1, m.tleLine2);
  const pts: string[] = [];
  for (let offsetMin = -45; offsetMin <= 45; offsetMin += 2) {
    const pos = prop.propagate(new Date(baseTimeMs + offsetMin * 60 * 1000));
    if (!pos) continue;
    const wrappedLng = (((pos.longitudeDeg + 180) % 360) + 360) % 360 - 180;
    const x = ((wrappedLng + 180) / 360) * 100;
    const y = ((90 - pos.latitudeDeg) / 180) * 60;
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

describe('buildGroundTrackPolylinePoints — D-42 twin epoch anchoring', () => {
  const issModel = () => tleModel(ISS_LINE1, ISS_LINE2);

  it('anchors the SGP4 epoch on the registered twin, not wall clock', () => {
    const state = orbitState({ missionTimeSeconds: MET_S, spacecraftModel: issModel() });
    const twin = { getMissionStartMs: () => FRAME_MS - MET_S * 1000 };
    const got = buildGroundTrackPolylinePoints(state, twin);
    expect(got.split(' ')).toHaveLength(46); // full grid propagated cleanly near the TLE epoch
    // The 2008-anchored string could only match if the twin's epoch fed the
    // propagator — a wall-clock (post-2008) anchor would differ on every point.
    expect(got).toBe(expectedPolyline(FRAME_MS, issModel()));
  });

  it('moves the polyline when a different epoch is registered (D-42 contract)', () => {
    const state = orbitState({ missionTimeSeconds: MET_S, spacecraftModel: issModel() });
    const a = buildGroundTrackPolylinePoints(state, { getMissionStartMs: () => FRAME_MS - MET_S * 1000 });
    const b = buildGroundTrackPolylinePoints(state, {
      getMissionStartMs: () => FRAME_MS - MET_S * 1000 + 60 * 60_000,
    });
    expect(a).not.toBe(b);
    expect(b).toBe(expectedPolyline(FRAME_MS + 60 * 60_000, issModel()));
  });

  it('keeps the Date.now() fallback only for the genuinely-unregistered state', () => {
    const state = orbitState({ missionTimeSeconds: MET_S, spacecraftModel: issModel() });
    const fallback = buildGroundTrackPolylinePoints(state, null);
    const anchored = buildGroundTrackPolylinePoints(state, { getMissionStartMs: () => FRAME_MS });
    expect(fallback.split(' ').length).toBeGreaterThanOrEqual(10);
    // Wall-clock (run era) vs the 2008 frame anchor: the twin registration is
    // what separates the two paths, so the fallback can never coincide.
    expect(fallback).not.toBe(anchored);
  });

  it('the no-TLE model path is epoch-free — identical with or without a twin', () => {
    const state = orbitState({
      spacecraftModel: { id: 'no-tle', name: 'No TLE Sat' } as unknown as SatelliteState['spacecraftModel'],
    });
    const withTwin = buildGroundTrackPolylinePoints(state, { getMissionStartMs: () => FRAME_MS });
    const withoutTwin = buildGroundTrackPolylinePoints(state, null);
    expect(withTwin).toBe(withoutTwin);
    expect(withTwin.split(' ')).toHaveLength(46);
  });

  it('a garbage TLE falls back to the model path without throwing', () => {
    const state = orbitState({ spacecraftModel: tleModel('1 GARBAGE', '2 GARBAGE') });
    expect(() => buildGroundTrackPolylinePoints(state, null)).not.toThrow();
    expect(buildGroundTrackPolylinePoints(state, null).split(' ')).toHaveLength(46);
  });
});