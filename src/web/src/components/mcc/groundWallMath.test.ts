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
  kpBand,
  kpEffectiveBand,
  kpOverlayInfo,
  kpTintFill,
  kpTintOpacity,
  KP_STALE_MS,
  lonLatToXY,
  normalizeLonDeg,
  passRowToLutRows,
  splitPolylineAtAntimeridian,
  extendTrackProjection,
  subsolarLatLonDeg,
  terminatorPointsDeg,
  type KpBand,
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

// ─── C09 — Kp storm-watch overlay ───────────────────────────────────────────

describe('kpBand (NOAA bands)', () => {
  it('classifies the standard NOAA bands', () => {
    expect(kpBand(0).band).toBe('QUIET');
    expect(kpBand(2).band).toBe('QUIET');
    expect(kpBand(3).band).toBe('UNSETTLED');
    expect(kpBand(4).band).toBe('UNSETTLED');
    expect(kpBand(5).band).toBe('STORM'); // G1 per NOAA
    expect(kpBand(6).band).toBe('STORM'); // G2
    expect(kpBand(7).band).toBe('SEVERE'); // G3
    expect(kpBand(9).band).toBe('SEVERE'); // G5
  });

  it('handles boundary values 2.9 / 3.0 / 4.9 / 5.0 exactly', () => {
    expect(kpBand(2.9).band).toBe('QUIET');
    expect(kpBand(3.0).band).toBe('UNSETTLED');
    expect(kpBand(4.9).band).toBe('UNSETTLED');
    expect(kpBand(5.0).band).toBe('STORM');
  });

  it('treats null and non-finite values as UNKNOWN with a neutral label', () => {
    expect(kpBand(null).band).toBe('UNKNOWN');
    expect(kpBand(NaN).band).toBe('UNKNOWN');
    expect(kpBand(Infinity).band).toBe('UNKNOWN');
    expect(kpBand(null).label).not.toContain('QUIET');
    expect(kpBand(5.3).label).toBe('STORM G1+');
    expect(kpBand(8).label).toBe('SEVERE G3+');
  });
});

/**
 * The `--color-mcc-*` tokens DECLARED in the Tailwind v4 `@theme` block of
 * src/index.css (lines 12-29), written as the `var(…)` strings a consumer
 * uses. Being in this set is the precondition for a tint painting at all:
 * a token that is referenced but never declared resolves to nothing, which
 * is how `--color-mcc-warn` / `--color-mcc-crit` emptied the Kp badge in
 * exactly the storm bands it exists to signal (K3R-29).
 *
 * Vitest stubs CSS imports (a `?raw` import of index.css resolves to the
 * empty string), and a src/-resident spec cannot import node:fs without
 * breaking `tsc -b` -- whose tsconfig.app.json admits no node types. So the
 * declared set is stated here rather than read at runtime; the assertion
 * that matters -- kpTintFill never returns an undeclared name -- still runs.
 */
const DECLARED_MCC_TOKENS: ReadonlySet<string> = new Set([
  'var(--color-mcc-void)',
  'var(--color-mcc-panel)',
  'var(--color-mcc-panel2)',
  'var(--color-mcc-line)',
  'var(--color-mcc-text)',
  'var(--color-mcc-dim)',
  'var(--color-mcc-nominal)',
  'var(--color-mcc-caution)',
  'var(--color-mcc-critical)',
  'var(--color-mcc-info)',
  'var(--color-mcc-accent)',
  'var(--color-mcc-crew)',
]);

/** Every band kpTintFill must answer for, in overlay display order. */
const KP_TINT_BANDS: KpBand[] = ['QUIET', 'UNSETTLED', 'STORM', 'SEVERE', 'UNKNOWN'];

describe('kpTintOpacity / kpTintFill', () => {
  it('maps bands to a subtle opacity ramp capped at 0.18', () => {
    expect(kpTintOpacity('QUIET')).toBe(0);
    expect(kpTintOpacity('UNSETTLED')).toBe(0.06);
    expect(kpTintOpacity('STORM')).toBe(0.12);
    expect(kpTintOpacity('SEVERE')).toBe(0.18);
    expect(kpTintOpacity('UNKNOWN')).toBe(0.04);
    for (const band of ['QUIET', 'UNSETTLED', 'STORM', 'SEVERE', 'UNKNOWN'] as KpBand[]) {
      expect(kpTintOpacity(band)).toBeLessThanOrEqual(0.18);
    }
  });

  /**
   * K3R-10: the pre-fix test compared kpTintFill's own return values against
   * EACH OTHER (`kpTintFill('STORM') === kpTintFill('SEVERE')`), so it stayed
   * green for any set of strings whatsoever — including
   * `var(--color-mcc-warn)` / `var(--color-mcc-crit)`, the two token names that
   * were never declared and so painted nothing at all.
   *
   * Now: pin the band -> token mapping outright, then prove each returned
   * token is a name src/index.css actually declares inside @theme.
   */
  it('returns only @theme tokens that index.css actually declares (K3R-10)', () => {
    const expected: Record<KpBand, string> = {
      QUIET: 'var(--color-mcc-nominal)',
      UNSETTLED: 'var(--color-mcc-caution)',
      STORM: 'var(--color-mcc-critical)',
      SEVERE: 'var(--color-mcc-critical)',
      UNKNOWN: 'var(--color-mcc-dim)',
    };
    const declared = DECLARED_MCC_TOKENS;
    for (const band of KP_TINT_BANDS) {
      const fill = kpTintFill(band);
      expect(fill).toBe(expected[band]);
      // RED if kpTintFill ever returns a name that is not a declared theme
      // token — the silent no-paint failure K3R-10 was blind to.
      expect(declared.has(fill)).toBe(true);
    }
    // The separation the old test meant to pin: both storm bands read as a
    // storm, and neither shares a token with the quiet / unsettled / unknown
    // bands (which must never be mistaken for a storm tint).
    expect(kpTintFill('STORM')).toBe(kpTintFill('SEVERE'));
    expect(kpTintFill('STORM')).not.toBe(kpTintFill('QUIET'));
    expect(kpTintFill('STORM')).not.toBe(kpTintFill('UNSETTLED'));
    expect(kpTintFill('UNKNOWN')).not.toBe(kpTintFill('STORM'));
  });
});

describe('kpEffectiveBand staleness', () => {
  const now = Date.UTC(2026, 8, 19, 12, 0, 0);

  it('keeps a fresh reading live', () => {
    const r = { kp: 5.3, timestampMs: now - 5 * 60_000, fetchedAtMs: now - 60_000 };
    const eff = kpEffectiveBand(r, now);
    expect(eff.stale).toBe(false);
    expect(eff.noData).toBe(false);
    expect(eff.band).toBe('STORM');
    expect(eff.ageMs).toBe(5 * 60_000);
  });

  it('demotes a reading older than 30 min to UNKNOWN', () => {
    const r = { kp: 5.3, timestampMs: now - (KP_STALE_MS + 1), fetchedAtMs: now - 60_000 };
    const eff = kpEffectiveBand(r, now);
    expect(eff.stale).toBe(true);
    expect(eff.band).toBe('UNKNOWN');
  });

  it('treats exactly 30 min as stale (>= threshold)', () => {
    const r = { kp: 2.1, timestampMs: now - KP_STALE_MS, fetchedAtMs: now };
    expect(kpEffectiveBand(r, now).stale).toBe(true);
  });

  it('falls back to fetchedAtMs when the reading has no timestamp', () => {
    const fresh = { kp: 1.7, timestampMs: null, fetchedAtMs: now - 60_000 };
    const eff = kpEffectiveBand(fresh, now);
    expect(eff.stale).toBe(false);
    expect(eff.band).toBe('QUIET');

    const old = { kp: 1.7, timestampMs: null, fetchedAtMs: now - KP_STALE_MS };
    expect(kpEffectiveBand(old, now).stale).toBe(true);
  });

  it('is stale when neither timestamp exists, and UNKNOWN when kp is null', () => {
    const noTimes = { kp: 4.2, timestampMs: null, fetchedAtMs: null };
    expect(kpEffectiveBand(noTimes, now).stale).toBe(true);
    expect(kpEffectiveBand(noTimes, now).band).toBe('UNKNOWN');

    const noKp = { kp: null, timestampMs: now - 60_000, fetchedAtMs: now - 60_000 };
    expect(kpEffectiveBand(noKp, now).noData).toBe(true);
    expect(kpEffectiveBand(noKp, now).band).toBe('UNKNOWN');
  });
});

describe('kpOverlayInfo composition', () => {
  const now = Date.UTC(2026, 8, 19, 12, 0, 0);

  it('exposes the live value and age for fresh data', () => {
    const info = kpOverlayInfo({ kp: 5.3, timestampMs: now - 12 * 60_000, fetchedAtMs: now - 60_000 }, now);
    expect(info.band).toBe('STORM');
    expect(info.valueLabel).toBe('5.3');
    expect(info.ageLabel).toBe('12m');
    expect(info.stale).toBe(false);
    expect(info.tintOpacity).toBe(0.12);
  });

  it('withholds the value when stale and reports the age', () => {
    const info = kpOverlayInfo({ kp: 6.7, timestampMs: now - 45 * 60_000, fetchedAtMs: now - 60_000 }, now);
    expect(info.stale).toBe(true);
    expect(info.valueLabel).toBeNull();
    expect(info.ageLabel).toBe('45m');
    expect(info.band).toBe('UNKNOWN');
    expect(info.tintOpacity).toBe(0.04);
  });

  it('reports NO DATA honestly when there is no reading at all', () => {
    const info = kpOverlayInfo({ kp: null, timestampMs: null, fetchedAtMs: null }, now);
    expect(info.noData).toBe(true);
    expect(info.valueLabel).toBeNull();
    expect(info.ageLabel).toBe('');
    expect(info.band).toBe('UNKNOWN');
  });

  it('formats hours for very old data and "now" for sub-minute data', () => {
    const hours = kpOverlayInfo({ kp: 3.3, timestampMs: now - 3 * 3_600_000, fetchedAtMs: now }, now);
    expect(hours.ageLabel).toBe('3h');
    expect(hours.stale).toBe(true);

    const fresh = kpOverlayInfo({ kp: 3.3, timestampMs: now - 20_000, fetchedAtMs: now }, now);
    expect(fresh.ageLabel).toBe('now');
    expect(fresh.stale).toBe(false);
  });
});

describe('Wave 54 — terminator + next-pass projection (MCC audit enhancement)', () => {
  it('every terminator point sits exactly 90° from the subsolar point', () => {
    const epoch = Date.UTC(2025, 5, 21, 12, 0, 0); // June solstice, solar noon
    const sub = subsolarLatLonDeg(epoch);
    const pts = terminatorPointsDeg(epoch, 36);
    for (const p of pts.slice(0, -1)) {
      expect(centralAngleDeg(sub, p)).toBeCloseTo(90, 0);
    }
  });

  it('the subsolar longitude advances ~15° per hour (east-positive)', () => {
    const a = subsolarLatLonDeg(Date.UTC(2025, 0, 1, 6, 0, 0));
    const b = subsolarLatLonDeg(Date.UTC(2025, 0, 1, 7, 0, 0));
    expect(normalizeLonDeg(b.lonDeg - a.lonDeg)).toBeCloseTo(-15, 0);
  });

  it('extendTrackProjection continues the mean per-sample drift and stays finite', () => {
    const track: LatLon[] = [];
    for (let i = 0; i < 10; i++) track.push({ latDeg: 10 + i * 0.5, lonDeg: 65 + i * 2 });
    const proj = extendTrackProjection(track, 6, 12);
    expect(proj.length).toBe(12);
    for (const p of proj) {
      expect(Number.isFinite(p.latDeg)).toBe(true);
      expect(Number.isFinite(p.lonDeg)).toBe(true);
      // K3-19: the preview is no longer clamped to ±72°. What IS guaranteed is
      // that the extrapolated latitude stays inside the valid [-90, 90] band the
      // equirectangular projection is defined over.
      expect(Math.abs(p.latDeg)).toBeLessThanOrEqual(90);
    }
    const first = proj[0];
    expect(first.latDeg).toBeCloseTo(14.5 + 0.5, 0);
    expect(first.lonDeg).toBeCloseTo(normalizeLonDeg(83 + 2), 0);
  });

  /**
   * K3-19: the pre-fix code clamped the extrapolated latitude to ±72° WITHOUT
   * applying the same clamp to the input track. For any orbit inclined above
   * 72° the observed ground track ran pole-to-pole while its own next-pass
   * preview flattened into a horizontal band at exactly ±72° — the predicted
   * line visibly detached from the track it was predicting.
   */
  it('a high-inclination track is NOT flattened at 72° (K3-19)', () => {
    const track: LatLon[] = [];
    for (let i = 0; i < 10; i++) track.push({ latDeg: 60 + i * 2.0, lonDeg: 10 + i * 3 });
    const proj = extendTrackProjection(track, 6, 12);
    // The unclamped continuation runs past 72 and keeps climbing.
    expect(proj[0].latDeg).toBeGreaterThan(72);
    expect(proj.some((p) => p.latDeg > 78)).toBe(true);
    // …and stays inside the projection's valid domain rather than running to ∞.
    for (const p of proj) expect(Math.abs(p.latDeg)).toBeLessThanOrEqual(90);
  });

  it('extendTrackProjection on an empty/short track returns nothing', () => {
    expect(extendTrackProjection([])).toEqual([]);
    expect(extendTrackProjection([{ latDeg: 0, lonDeg: 0 }])).toEqual([]);
  });
});

/**
 * K3-25: `terminatorPointsDeg(epoch, 0)` looped zero times and then read
 * `pts[0]` to close the ring, throwing
 * `TypeError: Cannot read properties of undefined (reading 'latDeg')`.
 * A caller that computed `steps` from a collapsed viewport crashed the render.
 */
describe('terminatorPointsDeg — degenerate step counts (K3-25)', () => {
  const epoch = Date.UTC(2025, 5, 21, 12, 0, 0);

  it('steps=0 returns a closed ring instead of throwing', () => {
    const pts = terminatorPointsDeg(epoch, 0);
    expect(pts.length).toBeGreaterThanOrEqual(4);
    expect(pts[0].latDeg).toBeCloseTo(pts[pts.length - 1].latDeg, 9);
  });

  it('steps=1 and steps=2 also close the ring', () => {
    for (const n of [1, 2]) {
      const pts = terminatorPointsDeg(epoch, n);
      expect(pts.length).toBeGreaterThanOrEqual(4);
      expect(pts[0].latDeg).toBeCloseTo(pts[pts.length - 1].latDeg, 9);
    }
  });

  it('a non-finite steps value falls back to the minimum, not to zero', () => {
    expect(terminatorPointsDeg(epoch, Number.NaN).length).toBeGreaterThanOrEqual(4);
    expect(terminatorPointsDeg(epoch, Number.POSITIVE_INFINITY).length).toBeGreaterThanOrEqual(4);
  });

  /**
   * K3R-05: the original terminator test iterated `pts.slice(0, -1)` and never
   * asserted the count, so a silently-dropped last point was invisible. Pin both.
   */
  it('returns steps+1 points with the last equal to the first (K3R-05)', () => {
    const pts = terminatorPointsDeg(epoch, 12);
    expect(pts).toHaveLength(13);
    expect(pts[0].latDeg).toBeCloseTo(pts[12].latDeg, 9);
    expect(pts[0].lonDeg).toBeCloseTo(pts[12].lonDeg, 9);
  });
});

/**
 * K3-38: `subsolarLatLonDeg` had no finite guard, so a non-finite epoch fell
 * through to `new Date(NaN)` and produced all-NaN terminator points — invisible
 * geometry that still cost a full sample loop and that a caller could not tell
 * apart from a real terminator.
 */
describe('subsolarLatLonDeg — non-finite clock (K3-38)', () => {
  it('returns finite coordinates for a non-finite epoch', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const sub = subsolarLatLonDeg(bad);
      expect(Number.isFinite(sub.latDeg)).toBe(true);
      expect(Number.isFinite(sub.lonDeg)).toBe(true);
    }
  });

  it('the terminator built on a non-finite epoch has no NaN coordinates', () => {
    const pts = terminatorPointsDeg(Number.NaN, 12);
    expect(pts).toHaveLength(13);
    for (const p of pts) {
      expect(Number.isFinite(p.latDeg)).toBe(true);
      expect(Number.isFinite(p.lonDeg)).toBe(true);
    }
  });
});
