/**
 * A06 MAJOR-1 — GroundTrackWall sub-satellite marker canvas containment.
 *
 * The wall's equirectangular map speaks lon ∈ [-180, 180]; lonLatToXY does
 * NOT clamp, so a live sub-satellite longitude in the 0..360 convention
 * (e.g. 200°E straight from OrbitPropagator) projected the crosshair at
 * x > VIEW_W — off-canvas. The fix normalises through groundWallMath.
 * normalizeLonDeg at the single subSat construction site, which feeds the
 * marker, the footprint ring and station lighting alike.
 *
 * Repo convention: pure-logic tests. These pin (a) the exported pure helper
 * subSatPoint and (b) the actual rendered markup via renderToStaticMarkup
 * (no interaction, no timers) so the projection itself is covered.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { GroundTrackWall, subSatPoint } from './GroundTrackWall';
import { lonLatToXY } from './groundWallMath';
import type { GroundTrackSample } from '../../utils/passLut';

// Must match the component's internal equirectangular viewBox.
const VIEW_W = 360;
const VIEW_H = 180;

/** cx of the subsat-marker's first circle in rendered markup. */
function markerCx(markup: string): number {
  const m = markup.match(/data-testid="subsat-marker"><circle cx="([-\d.e+]+)"/);
  if (!m) throw new Error('subsat-marker not rendered');
  return Number(m[1]);
}

describe('subSatPoint (A06 MAJOR-1 pure helper)', () => {
  it('normalises lon 200E into (-180, 180] so the projection stays on-canvas', () => {
    const p = subSatPoint(10, 200);
    expect(p).not.toBeNull();
    expect(p!.lonDeg).toBe(-160);
    const { x, y } = lonLatToXY(p!.lonDeg, p!.latDeg, VIEW_W, VIEW_H);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThan(VIEW_W); // the bug: 200E used to yield x ≈ 380 > W
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(VIEW_H);
  });

  it('is convention-agnostic: 200 and -160 land on the same point', () => {
    expect(subSatPoint(10, 200)).toEqual(subSatPoint(10, -160));
  });

  it('returns null for missing or non-finite inputs', () => {
    expect(subSatPoint(undefined, 200)).toBeNull();
    expect(subSatPoint(10, undefined)).toBeNull();
    expect(subSatPoint(Number.NaN, 10)).toBeNull();
    expect(subSatPoint(10, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('GroundTrackWall rendered marker (A06 MAJOR-1)', () => {
  it('pins the crosshair on-canvas for scLon = 200E (x < VIEW_W)', () => {
    const markup = renderToStaticMarkup(
      <GroundTrackWall compact scLat={0} scLon={200} />,
    );
    const cx = markerCx(markup);
    expect(cx).toBeCloseTo(20, 6); // -160°E → x = (20/360)*360
    expect(cx).toBeGreaterThanOrEqual(0);
    expect(cx).toBeLessThan(VIEW_W);
  });

  it('renders the same crosshair position for the ±180 convention', () => {
    const a = markerCx(renderToStaticMarkup(<GroundTrackWall compact scLat={0} scLon={200} />));
    const b = markerCx(renderToStaticMarkup(<GroundTrackWall compact scLat={0} scLon={-160} />));
    expect(a).toBeCloseTo(b, 6);
  });
});

describe('GroundTrackWall track samples (A06 T7)', () => {
  it('accepts 0..360-convention samples instead of dropping them', () => {
    // lon 190 → normalised -170 → x = 10.0, lat 0 → y = 90.0 (toFixed(1)).
    const track: GroundTrackSample[] = [
      { tMs: 0, latDeg: 0, lonDeg: 190 },
      { tMs: 60_000, latDeg: 0, lonDeg: 200 },
    ];
    const markup = renderToStaticMarkup(<GroundTrackWall compact trackSamples={track} />);
    expect(markup).toContain('10.0,90.0');
    expect(markup).toContain('20.0,90.0');
    expect(markup).not.toContain('AWAITING TRACK');
  });

  it('still rejects non-finite and out-of-range latitudes', () => {
    const track: GroundTrackSample[] = [
      { tMs: 0, latDeg: Number.NaN, lonDeg: 10 },
      { tMs: 60_000, latDeg: 91, lonDeg: 10 },
    ];
    const markup = renderToStaticMarkup(<GroundTrackWall compact trackSamples={track} />);
    expect(markup).toContain('AWAITING TRACK');
  });
});
