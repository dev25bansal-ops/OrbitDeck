/**
 * M05b groundWallMath unit tests — projection edges, footprint geometry at
 * 550 km, antimeridian segmentation, pass-LUT formatting.
 */
import { describe, it, expect } from 'vitest';
import type { PassRow } from '../../utils/passLut';
import { COASTLINE_GROUPS, coastlineVertexCount } from '../../data/mccCoastlines';
import {
  centralAngleDeg,
  formatDurationHms,
  formatTPlus,
  formatUtcHms,
  footprintCentralAngleDeg,
  greatCircleFootprintPoints,
  isWithinFootprint,
  lonLatToXY,
  normalizeLonDeg,
  passRowToLutRows,
  splitPolylineAtAntimeridian,
  type LatLon,
} from './groundWallMath';

const W = 720;
const H = 360;

describe('lonLatToXY (equirectangular)', () => {
  it('maps the lon/lat corners and centre of the domain exactly', () => {
    expect(lonLatToXY(-180, 90, W, H)).toEqual({ x: 0, y: 0 });
    expect(lonLatToXY(180, -90, W, H)).toEqual({ x: W, y: H });
    expect(lonLatToXY(-180, 0, W, H)).toEqual({ x: 0, y: H / 2 });
    expect(lonLatToXY(180, 0, W, H)).toEqual({ x: W, y: H / 2 });
    expect(lonLatToXY(0, 90, W, H)).toEqual({ x: W / 2, y: 0 });
    expect(lonLatToXY(0, -90, W, H)).toEqual({ x: W / 2, y: H });
    expect(lonLatToXY(0, 0, W, H)).toEqual({ x: W / 2, y: H / 2 });
  });
  it('is linear in both axes between the edges', () => {
    const q = lonLatToXY(90, 45, W, H);
    expect(q.x).toBeCloseTo((3 / 4) * W, 9);
    expect(q.y).toBeCloseTo((1 / 4) * H, 9);
  });
});

describe('footprint geometry', () => {
  it('zero-elevation circle radius at 550 km is ~23° central angle', () => {
    const r = footprintCentralAngleDeg(550);
    expect(r).toBeGreaterThan(22);
    expect(r).toBeLessThan(24);
    expect(r).toBeCloseTo(23.0, 1);
  });

  it('samples exactly n vertices, all at the circle radius from the centre', () => {
    const n = 64;
    const center: LatLon = { latDeg: 12.97, lonDeg: 77.59 }; // ISTRAC BLR
    const ring = greatCircleFootprintPoints(center.latDeg, center.lonDeg, 550, n);
    expect(ring).toHaveLength(n);
    const r = footprintCentralAngleDeg(550);
    for (const p of ring) {
      const d = centralAngleDeg(center, p);
      expect(d).toBeCloseTo(r, 6);
    }
  });

  it('keeps longitudes inside (-180, 180] and latitudes inside ±90', () => {
    const ring = greatCircleFootprintPoints(-80, 175, 550, 48);
    for (const p of ring) {
      expect(p.latDeg).toBeGreaterThanOrEqual(-90);
      expect(p.latDeg).toBeLessThanOrEqual(90);
      expect(p.lonDeg).toBeGreaterThan(-180);
      expect(p.lonDeg).toBeLessThanOrEqual(180);
    }
  });

  it('isWithinFootprint lights stations inside the circle and rejects outside', () => {
    const sub: LatLon = { latDeg: 12.97, lonDeg: 77.59 };
    expect(isWithinFootprint({ latDeg: 13.72, lonDeg: 80.23 }, sub, 550)).toBe(true); // SHAR ~2° away
    expect(isWithinFootprint({ latDeg: 78.22, lonDeg: 15.63 }, sub, 550)).toBe(false); // Svalbard antipodal-ish
  });
});

describe('splitPolylineAtAntimeridian', () => {
  it('returns a single untouched segment when no crossing occurs', () => {
    const pts: LatLon[] = [
      { latDeg: 0, lonDeg: 10 },
      { latDeg: 5, lonDeg: 20 },
      { latDeg: 10, lonDeg: 30 },
    ];
    const segs = splitPolylineAtAntimeridian(pts);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toEqual(pts);
  });

  it('creates exactly one break (two segments) for a track crossing 180°', () => {
    const pts: LatLon[] = [
      { latDeg: 0, lonDeg: 170 },
      { latDeg: 2, lonDeg: 175 },
      { latDeg: 4, lonDeg: 179 },
      { latDeg: 6, lonDeg: -179 }, // eastward crossing: Δlon = 358 > 180
      { latDeg: 8, lonDeg: -175 },
      { latDeg: 10, lonDeg: -170 },
    ];
    const segs = splitPolylineAtAntimeridian(pts);
    expect(segs).toHaveLength(2); // one break

    // Break is interpolated at the ±180 boundary, midway in latitude.
    const first = segs[0];
    const second = segs[1];
    expect(first[first.length - 1]).toEqual({ latDeg: 5, lonDeg: 180 });
    expect(second[0]).toEqual({ latDeg: 5, lonDeg: -180 });
    expect(second[1]).toEqual({ latDeg: 6, lonDeg: -179 });

    // Vertex bookkeeping: original 6 + 2 synthetic boundary points.
    expect(first.length + second.length).toBe(pts.length + 2);

    // No segment may contain a >180° jump any more.
    for (const seg of segs) {
      for (let i = 1; i < seg.length; i++) {
        expect(Math.abs(seg[i].lonDeg - seg[i - 1].lonDeg)).toBeLessThanOrEqual(180);
      }
    }
  });

  it('splits a westward crossing (negative → positive lon) too', () => {
    const pts: LatLon[] = [
      { latDeg: 0, lonDeg: -179 },
      { latDeg: 1, lonDeg: 179 },
    ];
    const segs = splitPolylineAtAntimeridian(pts);
    expect(segs).toHaveLength(2);
    expect(segs[0][segs[0].length - 1].lonDeg).toBe(-180);
    expect(segs[1][0].lonDeg).toBe(180);
  });

  it('handles multiple crossings and empty input', () => {
    const pts: LatLon[] = [
      { latDeg: 0, lonDeg: 175 },
      { latDeg: 0, lonDeg: -175 },
      { latDeg: 0, lonDeg: -160 },
      { latDeg: 0, lonDeg: 170 },
      { latDeg: 0, lonDeg: 178 },
    ];
    expect(splitPolylineAtAntimeridian(pts)).toHaveLength(3);
    expect(splitPolylineAtAntimeridian([])).toEqual([]);
  });

  it('A06 T5: normalises vertices first, so a -180 vertex is +180 and does not split', () => {
    const pts: LatLon[] = [
      { latDeg: 0, lonDeg: -180 }, // ≡ +180 after normalisation
      { latDeg: 1, lonDeg: 179 },
    ];
    const segs = splitPolylineAtAntimeridian(pts);
    expect(segs).toHaveLength(1); // old code saw Δlon = 359 and split
    expect(segs[0][0].lonDeg).toBe(180); // vertex rewritten to the +180 convention
  });

  it('A06 T5: an exact 180-degree jump is treated as a crossing (>= 180)', () => {
    const pts: LatLon[] = [
      { latDeg: 0, lonDeg: 0 },
      { latDeg: 0, lonDeg: 180 },
    ];
    const segs = splitPolylineAtAntimeridian(pts);
    expect(segs).toHaveLength(2);
    expect(segs[0][segs[0].length - 1].lonDeg).toBe(180);
    expect(segs[1][0].lonDeg).toBe(-180);
  });

  it('A06 T5: accepts 0..360-convention inputs by wrapping them first', () => {
    // 200E ≡ -160; neighbours at -170 and 179 stay within one segment.
    const pts: LatLon[] = [
      { latDeg: 0, lonDeg: 190 }, // → -170
      { latDeg: 0, lonDeg: 200 }, // → -160
      { latDeg: 0, lonDeg: -161 },
    ];
    const segs = splitPolylineAtAntimeridian(pts);
    expect(segs).toHaveLength(1);
    expect(segs[0].map((p) => p.lonDeg)).toEqual([-170, -160, -161]);
  });
});

describe('LUT formatting', () => {
  it('formatTPlus renders HH:MM:SS with sign handling', () => {
    expect(formatTPlus(0)).toBe('T+00:00:00');
    expect(formatTPlus(3_723)).toBe('T+01:02:03');
    expect(formatTPlus(95_400)).toBe('T+26:30:00');
    expect(formatTPlus(-61)).toBe('T-00:01:01');
  });

  it('formatUtcHms renders UTC wall clock', () => {
    const ms = Date.UTC(2026, 8, 18, 14, 3, 11);
    expect(formatUtcHms(ms)).toBe('14:03:11');
  });

  it('formatDurationHms upgrades past one hour', () => {
    expect(formatDurationHms(599)).toBe('09:59');
    expect(formatDurationHms(600)).toBe('10:00');
    expect(formatDurationHms(3_661)).toBe('01:01:01');
  });

  it('normalizeLonDeg wraps into (-180, 180]', () => {
    expect(normalizeLonDeg(190)).toBe(-170);
    expect(normalizeLonDeg(-190)).toBe(170);
    expect(normalizeLonDeg(360 + 45)).toBe(45);
    expect(normalizeLonDeg(-180)).toBe(180);
  });

  it('passRowToLutRows sorts by AOS, tags status, ranks next-3, formats labels', () => {
    const now = Date.UTC(2026, 8, 18, 12, 0, 0);
    const mk = (stationId: string, aosOff: number, durS: number, peak: number): PassRow => ({
      stationId,
      aosMs: now + aosOff,
      losMs: now + aosOff + durS * 1000,
      durationS: durS,
      peakElevationDeg: peak,
    });
    const rows = passRowToLutRows(
      [
        mk('goldstone', 20 * 60_000, 480, 31.2), // future #2
        mk('istrac-blr', -90 * 60_000, 600, 72.4), // past
        mk('svalbard-norway', 5 * 60_000, 540, 45.0), // future #0
        mk('kiruna-sweden', -30_000, 90, 12.5), // in progress (aos 30 s ago, los +60 s)
        mk('madrid', 50 * 60_000, 400, 20.0), // future #3 → no rank
      ],
      {
        nowMs: now,
        metEpochMs: now - 30 * 60_000, // MET epoch 30 min before "now"
        stationLabels: {
          'istrac-blr': 'BLR1',
          'svalbard-norway': 'SG02',
          'kiruna-sweden': 'KIR',
          goldstone: 'GDSC',
          madrid: 'MDSC',
        },
      },
    );

    // Sorted by AOS ascending.
    expect(rows.map((r) => r.stationId)).toEqual([
      'istrac-blr',
      'kiruna-sweden',
      'svalbard-norway',
      'goldstone',
      'madrid',
    ]);

    expect(rows[0].status).toBe('past');
    expect(rows[0].nextRank).toBeNull();
    expect(rows[0].stationLabel).toBe('BLR1');
    expect(rows[1].status).toBe('now'); // in-progress counts as upcoming
    expect(rows[2].status).toBe('future');
    expect(rows[4].status).toBe('future');
    expect(rows[4].nextRank).toBeNull(); // 4th upcoming loses the highlight

    // Next-3 ranks over upcoming rows (now counts first by AOS order).
    expect(rows[1].nextRank).toBe(0);
    expect(rows[2].nextRank).toBe(1);
    expect(rows[3].nextRank).toBe(2);

    // Labels: T+ MET (aos 5 min after epoch → T+00:05:00 for SG02), UTC, DUR, EL.
    expect(rows[0].aosTPlus).toBe('T-01:00:00'); // 90 min before epoch+30min → aos = epoch - 60 min
    expect(rows[2].aosTPlus).toBe('T+00:35:00'); // 5 min after now = 35 min after epoch
    expect(rows[2].aosUtc).toBe('12:05:00');
    expect(rows[2].durationLabel).toBe('09:00');
    expect(rows[2].elevationLabel).toBe('45.0');
    expect(rows[0].elevationLabel).toBe('72.4');

    // Without a MET epoch the T+ column is honestly empty.
    const noMet = passRowToLutRows([mk('istrac-blr', 60_000, 100, 10)], { nowMs: now });
    expect(noMet[0].aosTPlus).toBe('');
    expect(noMet[0].stationLabel).toBe('istrac-blr'); // falls back to id
  });
});

describe('mccCoastlines registry', () => {
  it('stays within the ~350-vertex wall budget and has sane coordinates', () => {
    expect(coastlineVertexCount()).toBeLessThanOrEqual(350);
    expect(COASTLINE_GROUPS.length).toBeGreaterThanOrEqual(12);
    for (const g of COASTLINE_GROUPS) {
      expect(g.path.length).toBeGreaterThanOrEqual(4);
      for (const [lon, lat] of g.path) {
        expect(lon).toBeGreaterThanOrEqual(-180);
        expect(lon).toBeLessThanOrEqual(180);
        expect(lat).toBeGreaterThanOrEqual(-90);
        expect(lat).toBeLessThanOrEqual(90);
      }
    }
  });
});
