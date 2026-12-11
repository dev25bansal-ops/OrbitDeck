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
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, render, screen } from '@testing-library/react';
import { GroundTrackWall } from './GroundTrackWall';
import { subSatPoint } from './subSatPoint';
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

/**
 * The wall's own altitude contract (GroundTrackWall.tsx:123-126):
 *   `altitudeKm !== undefined && Number.isFinite(altitudeKm) && altitudeKm > 0`
 *
 * The CALLER is what was wrong in F1 (`|| 550` at three sites), and the caller
 * half is pinned in ConsoleLayout.test.tsx / panelSampling.test.ts. This file
 * pins the wall's half: which numbers reach the header as measurements, and
 * which resolve to the declared nominal orbit. If the wall ever starts pinning
 * everything to 550 it becomes a clamped gauge; if it ever starts trusting a
 * NaN it prints "ALT NaN KM" and a NaN footprint radius.
 */
describe('GroundTrackWall altitude header (F1 — the wall half)', () => {
  const header = (m: string): string => {
    const hit = /(?:Altitude|Reference altitude) <span class="mcc-readout">([-\d.e+]+) km<\/span>.*Footprint radius <span class="mcc-readout">([-\d.e+]+)°/.exec(m);
    if (!hit) throw new Error(`no altitude header in markup: ${m.slice(0, 300)}`);
    return hit[1] as string;
  };
  const wall = (altitudeKm: number | undefined): string =>
    renderToStaticMarkup(
      <GroundTrackWall trackSamples={[]} scLat={8} scLon={34.25} altitudeKm={altitudeKm} />,
    );

  it('prints a MEASURED altitude, not the default', () => {
    // Guards the guard against over-reach. A 412 km reading that silently
    // rendered as 550 would make the footprint radius describe an orbit the
    // vehicle is not in — the station-visibility surface would be wrong for
    // every mission that does not fly exactly at the default altitude.
    expect(header(wall(412))).toBe('412');
    expect(header(wall(198))).toBe('198');
  });

  it('resolves a NON-measurement to the declared nominal orbit, never to NaN', () => {
    // A failed integration leaves altitudeKm non-finite. `NaN.toFixed(0)` is
    // the literal string "NaN", so without the guard the header would read
    // "ALT NaN KM · FP-R NaN°" — the clamped-gauge face's uglier cousin.
    const m = wall(Number.NaN);
    expect(header(m), 'a NaN altitude must not reach the header as NaN').toBe('550');
    expect(m).toContain('Reference altitude');
    expect(m).not.toContain('NaN');
  });

  it('a 0 km altitude is not an orbit, so it resolves to the nominal — stated, not silent', () => {
    // 0 km is finite and non-negative but is not a physical orbit (sub-surface /
    // pre-launch). The wall treats it as "no altitude reported"; the header must
    // then say the nominal rather than print "ALT 0 KM" and a zero footprint
    // that no station geometry can be computed from.
    expect(header(wall(0))).toBe('550');
  });

  it('omits the header entirely in compact mode', () => {
    // `compact` drops the chrome row entirely. Pin it so a caller switching a
    // wall to compact does not silently start (or stop) publishing a header a
    // screen-reader or a screenshot pipeline was scraping.
    const m = renderToStaticMarkup(
      <GroundTrackWall compact trackSamples={[]} scLat={8} scLon={34.25} altitudeKm={412} />,
    );
    expect(m, 'compact mode must not render the ALT header').not.toContain('Footprint radius');
  });
});

describe('GroundTrackWall terminator clock (GT-03)', () => {
  // GT-03 (senior ground-track review): the terminator defaulted to
  // Date.now() and NO caller passed nowMs, so replaying a recording from
  // another date drew the SUN LINE for today — the track was anchored to the
  // recorded mission time but the day/night boundary was not, and the two
  // disagreed about the time of day for the whole session. The fix threads
  // the mission/replay clock from the two live callers; the wall's half is
  // that the injected clock is the ONLY epoch the terminator reads, and an
  // omitted prop still falls back to Date.now() (default-compatible: the
  // prop name and fallback stay stable for embedders that have no clock).
  const TERMINATOR_TAG = /<polyline[^>]*data-testid="day-night-terminator"[^>]*>/g;

  /** Every terminator segment's `points` attribute, in render order. */
  const terminatorPoints = (nowMs?: number): string[] => {
    const markup = renderToStaticMarkup(
      <GroundTrackWall compact trackSamples={[]} nowMs={nowMs} />,
    );
    return [...markup.matchAll(TERMINATOR_TAG)].map(
      (m) => /points="([^"]*)"/.exec(m[0])?.[1] ?? '',
    );
  };

  it('draws the sun line for the INJECTED mission epoch, not for today', () => {
    // Two epochs half a solar day apart put the subsolar point on opposite
    // meridians — the terminator geometry cannot coincide.
    const A = Date.UTC(2026, 0, 15, 0, 0, 0);
    const B = A + 12 * 3_600_000;
    const atA = terminatorPoints(A);
    const atB = terminatorPoints(B);
    expect(atA.length).toBeGreaterThan(0);
    expect(atA).not.toEqual(atB);
    // And the injected value is what drew it: a wall fed A must not match
    // the geometry a wall-clock-anchored render would produce today. (The
    // real Date.now() of this run is years away from the fixture epoch.)
    expect(terminatorPoints(Date.now())).not.toEqual(atA);
  });

  it('stays default-compatible: omitting nowMs falls back to Date.now()', () => {
    // The prop must remain OPTIONAL with the same name and fallback, so a
    // wall embedded without a clock (fixtures, previews) behaves exactly as
    // before GT-03. Pinning it with a frozen system clock keeps the equality
    // deterministic.
    const A = Date.UTC(2026, 0, 15, 0, 0, 0);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(A);
      expect(terminatorPoints(undefined)).toEqual(terminatorPoints(A));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('GroundTrackWall minimum typography scale', () => {
  it('keeps weather metadata below the map at the secondary instrument size', () => {
    const markup = renderToStaticMarkup(
      <GroundTrackWall
        compact
        trackSamples={[]}
        kpReading={{ kp: 5.5, timestampMs: 1_700_000_000_000, fetchedAtMs: 1_700_000_000_000 }}
        nowMs={1_700_000_060_000}
      />,
    );
    const badgeMatch = markup.match(/data-testid="kp-storm-badge" class="([^"]+)"/);
    expect(badgeMatch).not.toBeNull();
    expect(badgeMatch![1]).toContain('text-[12px]')
    expect(markup.indexOf('data-testid="kp-storm-badge"')).toBeGreaterThan(markup.indexOf('</svg>'));
    expect(badgeMatch![1]).not.toContain('text-[9px]');

    const fullMarkup = renderToStaticMarkup(<GroundTrackWall trackSamples={[]} />);
    expect(fullMarkup).toMatch(/\d+ stations/);
    expect(fullMarkup).not.toContain('text-[9px]');
  });
});

// `labelSize` (compact ? 3.4 : 4.6) is applied to each station <text> in the
// JSX map over stationMarkers, OUTSIDE the stationMarkers memo — the memo
// body never reads it, so it is not a memo dep (oxlint exhaustive-deps flagged
// it as unnecessary). Pin the consequence of that shape: flipping `compact`
// on a live wall must resize the station labels on the same render, even
// though every input the memo DOES depend on (stationSet, scLat, scLon,
// altitude) is unchanged and the memo therefore serves its cached array.
describe('GroundTrackWall station label size (compact flip)', () => {
  /** font-size attribute of the first station <text>, or a throw naming the miss. */
  function firstStationFontSize(): string {
    const [el] = screen.getAllByTestId(/^station-/);
    const text = el.querySelector('text');
    if (!text) throw new Error(`station group ${el.getAttribute('data-testid')} has no <text>`);
    const size = text.getAttribute('font-size');
    if (!size) throw new Error('station <text> carries no font-size');
    return size;
  }

  it('resizes station labels when compact flips, with memo inputs held constant', () => {
    const { rerender } = render(
      <GroundTrackWall trackSamples={[]} scLat={8} scLon={34.25} altitudeKm={412} />,
    );
    try {
      const fullSize = firstStationFontSize();
      expect(fullSize).toBe('4.6');

      rerender(
        <GroundTrackWall compact trackSamples={[]} scLat={8} scLon={34.25} altitudeKm={412} />,
      );
      expect(firstStationFontSize()).toBe('3.4');

      rerender(
        <GroundTrackWall trackSamples={[]} scLat={8} scLon={34.25} altitudeKm={412} />,
      );
      expect(firstStationFontSize()).toBe(fullSize);
    } finally {
      cleanup();
    }
  });
});

