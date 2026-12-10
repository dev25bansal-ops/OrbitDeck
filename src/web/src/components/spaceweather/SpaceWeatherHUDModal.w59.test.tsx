/**
 * W59 — SpaceWeatherHUDModal: claims and feed-state honesty.
 *
 * This modal had NO test importing it (audit pass a0338753: absent from the v8 coverage
 * summary entirely, i.e. effectively 0%), so everything below is new coverage rather than a
 * regression guard on a known defect. Two of the cases pin defects this suite was written for;
 * the rest establish the real baseline so the next edit has something to fail against.
 *
 * DEFECT 1 — an unsupported capability claim. The footer read "Automatic Solar Radiation
 * Pressure (SRP) Dynamic Compensation Active". There is no SRP implementation in this app:
 * `grep -rni "radiationpressure|srp"` over src/sim/ and src/state/ returns nothing, so no
 * compensation is active and none could be. Same unsupported-claim shape as W59/ISS-06 /
 * ISS-18 (already removed from this codebase) and K4-14 in components/fod/.
 *
 * DEFECT 2 — a fabricated engineering figure. The SEU card read "Radiation Shielding:
 * 2.5mm Al". No spacecraft shielding is modelled anywhere: there is no `shielding` or
 * `shieldMm` field on SatelliteState or SpacecraftModel (the only "alumin*" matches in
 * src/ are procedural-texture comments under components/3d/, owned by another team). A
 * radiation page showing a specific shielding thickness an operator cannot verify, and which
 * nothing in the app reads, is the defect — the two sibling cells in the same grid (F10.7
 * and the decay rate) already model absence honestly and this now matches them.
 *
 * FEED-STATE coverage (defect-free behaviour, pinned so it cannot silently regress):
 * `feedBadge` derives four distinct states from the telemetry store's feed slice, and each
 * wording was chosen deliberately (see the W59/ISS-04 comment in the component) because
 * "backend down" and "datasets not installed" send an operator to fix different things.
 *
 * Method note: the telemetry store is mocked at the module boundary so no polling, fetch or
 * network occurs. The component itself is NOT mocked. No source scanning anywhere.
 *
 * Gate policy: ZERO jest-dom matchers — plain DOM assertions only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { SatelliteState } from '../../types/satellite';
import { Modal } from '../layout/Modal';
import { SpaceWeatherHUDModal } from './SpaceWeatherHUDModal';

const store = vi.hoisted(() => ({
  f107: null as { latest: { flux: number; timestamp?: string } } | null,
  solarWind: null as { latest: { speed: number; timestamp?: string } } | null,
  feed: {
    live: false,
    stale: false,
    consecutiveFailures: 0,
    lastSuccessAt: null as string | null,
    datasetsMissing: false,
  },
}));

vi.mock('../../state/telemetryStore', () => ({
  // The modal subscribes to F10.7, solar wind and feed freshness independently.
  useTelemetryStore: (selector: (s: { snapshot: { f107: unknown; solarWind: unknown }; feed: unknown }) => unknown) =>
    selector({ snapshot: { f107: store.f107, solarWind: store.solarWind }, feed: store.feed }),
  selectF107: (s: { snapshot: { f107: unknown } }) => s.snapshot.f107,
  selectSolarWind: (s: { snapshot: { solarWind: unknown } }) => s.snapshot.solarWind,
  selectTelemetryFeed: (s: { feed: unknown }) => s.feed,
  // LANE-4: the header badge now also reads per-feed freshness. Default to
  // "nothing stale, ages unknown" so the pre-existing W59 badge assertions
  // (datasetsMissing → stale → live → connecting) still exercise the branch
  // they were written for. The staleness branch itself is covered in
  // SpaceWeatherHUDModal.lane4.test.tsx.
  selectFeedFreshness: () => ({
    kp: { stale: false, ageMs: null },
    xray: { stale: false, ageMs: null },
    solarWind: { stale: false, ageMs: null },
    f107: { stale: false, ageMs: null },
  }),
}));

/**
 * A SpaceWeatherState with every field the modal reads, all values explicit.
 * The component takes the WHOLE SatelliteState and reads `state.spaceWeather`, so the
 * fixture is wrapped to match that shape — building it bare is the mistake this
 * comment now exists to stop repeating.
 */
function spaceWeather(overrides: Record<string, unknown> = {}) {
  return {
    spaceWeather: {
      solarXrayFlux: 'C',
      solarXrayMagnitude: 4.2e-6,
      kpIndex: 6.3,
      solarWindSpeedKmS: 512,
      protonFluxPfu: 3.4,
      seuRiskLevel: 'ELEVATED',
      isInSaaRegion: false,
      atmosphericDensityKgM3: 3.2e-12,
      ...overrides,
    },
  } as unknown as SatelliteState;
}

function renderHud(state: SatelliteState = spaceWeather()) {
  return render(
    <Modal title="Space weather and orbital environment">
      <SpaceWeatherHUDModal state={state} onClose={() => undefined} />
    </Modal>,
  );
}

function text(): string {
  return document.body.textContent ?? '';
}

afterEach(() => {
  cleanup();
  store.f107 = null;
  store.solarWind = null;
  store.feed = {
    live: false, stale: false, consecutiveFailures: 0, lastSuccessAt: null, datasetsMissing: false,
  };
});

describe('W59 — the modal makes no claim the app cannot back', () => {
  it('drops the SRP "Dynamic Compensation Active" claim from the footer', () => {
    renderHud();
    // RED pre-fix: this exact string was rendered unconditionally.
    expect(text()).not.toContain('Solar Radiation Pressure');
    expect(text()).not.toContain('Compensation Active');
    // The supported replacement statement is present.
    expect(text()).toContain('no compensation model in this build');
  });

  it('stops asserting a 2.5 mm Al shielding thickness that nothing in the app models', () => {
    renderHud();
    // RED pre-fix: "Radiation Shielding: 2.5mm Al" — a bare literal in an
    // operator-facing radiation cell with no model behind it.
    expect(text()).not.toContain('2.5mm Al');
    expect(text()).not.toContain('Radiation Shielding:');
    expect(text()).toContain('Shielding: not modelled');
  });

  it('still reports the SEU risk level, which IS computed and delivered on state', () => {
    // The fix must not remove the actionable value from that card — only the fabricated
    // shielding figure. Anti-false-negative control for the two cases above.
    renderHud(spaceWeather({ seuRiskLevel: 'CRITICAL' }));
    expect(text()).toContain('CRITICAL');
  });
});

describe('W59 — the feed badge distinguishes poll and data states', () => {
  it('says CONNECTING before the first poll finishes', () => {
    renderHud();
    expect(text()).toContain('CONNECTING…');
  });

  it.each([
    { consecutiveFailures: 1, stale: false },
    { consecutiveFailures: 2, stale: true },
  ])('reports no live data after $consecutiveFailures failed cold-start poll(s)', ({ consecutiveFailures, stale }) => {
    store.feed = { live: false, stale, consecutiveFailures, lastSuccessAt: null, datasetsMissing: false };
    renderHud();
    expect(text()).toContain('NO LIVE DATA — RETRYING');
    expect(text()).not.toContain('CONNECTING…');
    expect(text()).not.toContain('FEED STALE');
  });

  it('says FEED STALE, naming the last successful poll, when polling has degraded', () => {
    // The W59/ISS-04 defect this file already fixed: the badge used to read
    // "NOAA GOES-18 Live Sync" unconditionally, so an operator watching a frozen Kp index
    // could not tell it from a quiet Sun. Pinned here now that the modal has coverage.
    store.feed = { live: false, stale: true, consecutiveFailures: 3, lastSuccessAt: '12:04:11Z', datasetsMissing: false };
    const { container } = renderHud();
    expect(text()).toContain('FEED STALE');
    expect(text()).not.toContain('NOAA GOES-18 Live Sync');
    // The "when did it last work" detail is carried on the badge's title attribute
    // (it is tooltip copy, not visible body text), so assert it there.
    const badge = container.querySelector('span[title]');
    expect(badge?.getAttribute('title')).toContain('12:04:11Z');
  });

  it('separates DATASETS NOT INSTALLED from a backend fault — different fixes for the operator', () => {
    store.feed = { live: false, stale: false, consecutiveFailures: 0, lastSuccessAt: null, datasetsMissing: true };
    renderHud();
    expect(text()).toContain('DATASETS NOT INSTALLED');
    // Must not be conflated with the stale/backend arm.
    expect(text()).not.toContain('FEED STALE');
  });

  it('claims the live sync only while a poll is actually succeeding', () => {
    store.feed = { live: true, stale: false, consecutiveFailures: 0, lastSuccessAt: '12:05:00Z', datasetsMissing: false };
    renderHud();
    expect(text()).toContain('NOAA GOES-18 Live Sync');
  });
});

describe('W59 — derived classifications follow the live values', () => {
  it('maps the X-ray class to the matching status line (FEAT-12 derivation)', () => {
    renderHud(spaceWeather({ solarXrayFlux: 'X', solarXrayMagnitude: 1e-4 }));
    const body = text();
    expect(body).toContain('X-Class Flare — Major');
    // Anti-false-negative: a different class must NOT reuse the X wording.
    cleanup();
    renderHud(spaceWeather({ solarXrayFlux: 'B' }));
    expect(text()).toContain('Status: Quiet / Background');
  });

  it('maps Kp to the NOAA G-scale band (Kp 6.3 => G2)', () => {
    renderHud();
    expect(text()).toContain('G2 (Moderate Storm)');
  });

  /**
   * SW-NONFINITE — an unreadable index must not be dressed up as a quiet Sun.
   *
   * `kpStormText(NaN)` returned 'G0 (No Storm Activity)', because every `NaN >= n` is
   * false and the value falls through to the all-quiet arm. Measured pre-fix:
   * "Kp NaN · G0 (No Storm Activity)" — a verdict about the Earth's magnetic field printed
   * beside a number that is not a reading. Same defect shape as W59/NAN-3 in the ML panel.
   */
  it('reports no storm level when the Kp index itself is not a number', () => {
    renderHud(spaceWeather({ kpIndex: NaN }));
    const body = text();
    // The reading is absent, not "NaN".
    expect(body).not.toContain('Kp NaN');
    expect(body).toContain('index unavailable');
    // …and crucially NO G-band verdict is claimed.
    expect(body).not.toContain('G0 (No Storm Activity)');
    expect(body).not.toMatch(/G[0-5] \(/);
  });

  it('does not print NaN in the wind-speed, proton-flux or density cells', () => {
    renderHud(spaceWeather({ solarWindSpeedKmS: NaN, protonFluxPfu: NaN, atmosphericDensityKgM3: NaN }));
    const body = text();
    // Measured pre-fix: "NaN km/s", "Proton Flux: NaN pfu", "NaN kg/m³".
    expect(body).not.toContain('NaN');
    expect(body).toContain('not available from current feed');
  });

  /**
   * SW-NONFINITE — the X-RAY MAGNITUDE cell was the one reading in the top grid left
   * ungated. Every sibling (`kpIndex`, `protonFluxPfu`, `atmosphericDensityKgM3`,
   * `solarWindSpeedKmS`, `f107Flux`) routes through `isReportable`; this one called
   * `.toExponential(1)` on the raw field.
   *
   * Two distinct failures follow from that, and the second is worse than the first:
   *   - a NaN magnitude renders the literal "NaN W/m²" beside a REAL class letter
   *     (`sw.solarXrayFlux` is a separate string field), so the card reads
   *     "C-Class (NaN W/m²)" — a valued-looking flux class carrying no value;
   *   - because `.toExponential` is a NUMBER method, a null/undefined magnitude
   *     throws `TypeError` inside render and takes the whole modal down to the root
   *     ErrorBoundary. The class letter is deltas from the live feed while the
   *     magnitude comes from the same payload, so one absent field can blank the page.
   *
   * The honest form matches the density cell directly below it: absence renders as the
   * shared ABSENT_READING marker, and the class letter is preserved (it is a real
   * field: `solarXrayFlux` is 'A'|'B'|'C'|'M'|'X').
   */
  it('renders the X-ray magnitude absence honestly instead of NaN W/m²', () => {
    renderHud(spaceWeather({ solarXrayMagnitude: NaN }));
    const body = text();
    // RED pre-fix: "C-Class (NaN W/m²)".
    expect(body).not.toContain('NaN');
    // The real class letter survives — only the unreadable magnitude is absent.
    expect(body).toContain('C-Class');
    // The absence marker replaces the value, matching the density cell's own
    // convention directly below (unit drops with the value; `ABSENT_READING` alone).
    expect(body).toContain('(—)');
    // And no fabricated magnitude is printed in its place.
    expect(body).not.toMatch(/\(\d[\d.]*e[+-]\d+ W\/m²\)/);
  });

  it('does not crash when the X-ray magnitude is null (number method on absent field)', () => {
    // RED pre-fix: `null.toExponential` → TypeError, escaping render entirely.
    expect(() => renderHud(spaceWeather({ solarXrayMagnitude: null }))).not.toThrow();
    expect(text()).toContain('C-Class');
  });

  /**
   * The falsy-vs-absent trap this file could have walked into, pinned in the OTHER
   * direction: zero is a REAL Kp reading, not an absence.
   *
   * `physicsEngine.parseLiveSpaceWeather` accepts `kpIndex: 0` (`kpIndex >= 0`), and 0 is
   * the bottom of a 0–9 index — a genuinely quiet field. The guard above therefore keys on
   * `Number.isFinite` and deliberately does NOT treat 0 as missing. If someone "fixes"
   * this with `kp || ABSENT_READING`, these assertions turn red.
   */
  it('keeps Kp 0 as a real reading rather than treating it as absent', () => {
    renderHud(spaceWeather({ kpIndex: 0 }));
    const body = text();
    expect(body).toContain('Kp 0.0');
    expect(body).toContain('G0 (No Storm Activity)');
    expect(body).not.toContain('index unavailable');
  });

  it('maps every G-scale boundary to its own band, so the bands cannot drift together', () => {
    // Each NOAA G band starts at an integer Kp. Asserting the boundary pairs catches a
    // single off-by-one in any one arm of kpStormText, which "Kp 6.3 => G2" alone does not.
    const cases: Array<[number, string]> = [
      [4.9, 'G0 (No Storm Activity)'],
      [5, 'G1 (Minor Storm)'],
      [5.9, 'G1 (Minor Storm)'],
      [6, 'G2 (Moderate Storm)'],
      [7, 'G3 (Strong Storm)'],
      [8, 'G4 (Severe Storm)'],
      [9, 'G5 (Extreme Storm)'],
    ];
    for (const [kp, band] of cases) {
      cleanup();
      renderHud(spaceWeather({ kpIndex: kp }));
      expect(text(), `Kp ${kp} should read ${band}`).toContain(band);
    }
  });

  it('renders an honest em-dash for F10.7 when the feed has not supplied one', () => {
    // FEAT-12 removed the hardcoded "142.5 sfu". Pinned so it cannot come back.
    store.f107 = null;
    renderHud();
    expect(text()).toContain('not available from current feed');
  });

  it('renders the live F10.7 flux when the feed supplies one', () => {
    store.f107 = { latest: { flux: 148.27 } };
    renderHud();
    expect(text()).toContain('148.3 sfu');
  });

  it('uses the live solar-wind store value, preserves zero, and renders absence honestly', () => {
    store.solarWind = { latest: { speed: 0, timestamp: '2026-10-08T12:00:00Z' } };
    renderHud(spaceWeather({ solarWindSpeedKmS: 418 }));
    let body = text();
    expect(body).toContain('0 km/s');
    expect(body).not.toContain('418 km/s');

    cleanup();
    store.solarWind = null;
    renderHud(spaceWeather({ solarWindSpeedKmS: 418 }));
    body = text();
    expect(body).toContain('—');
    expect(body).not.toContain('418 km/s');
  });

  it('keeps the SAA banner and the decay-rate absence honest', () => {
    renderHud(spaceWaterInSAA());
    expect(text()).toContain('Caution: satellite inside South Atlantic Anomaly');
    cleanup();
    renderHud();
    expect(text()).toContain('SAA status: outside radiation belt boundary');
    // Decay rate has no feed at all — must stay "not available", never a fabricated rate.
    expect(text()).toContain('Orbital decay rate');
    expect(text()).toContain('not available from current feed');
  });
});

/** Satellite inside the anomaly, to exercise the warn arm. */
function spaceWaterInSAA() {
  return spaceWeather({ isInSaaRegion: true, seuRiskLevel: 'HIGH' });
}

describe('SpaceWeatherHUDModal — dark MCC surface, focus rings, and responsive layout', () => {
  it('renders on the dark MCC palette with zero light-mode classes, focus rings, and responsive grids', () => {
    const { container } = renderHud(spaceWaterInSAA());
    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(dialog.querySelector('.od-dialog-backdrop > .od-dialog-surface')).toBeTruthy();
    expect(dialog.innerHTML).not.toMatch(/\b(bg-white|bg-slate-50|bg-slate-100|bg-slate-200|rounded-2xl)\b/);
    expect(dialog.querySelector('.bg-mcc-panel')).toBeTruthy();

    const closeBtn = dialog.querySelector('button[aria-label="Close space weather monitor"]') as HTMLButtonElement;
    expect(closeBtn).toBeTruthy();
    expect(closeBtn.classList.contains('od-icon-button')).toBe(true);
    expect(closeBtn.tabIndex).toBe(0);

    const kpiGrid = dialog.querySelector('[aria-label="Environmental readings"] dl');
    expect(kpiGrid?.classList.contains('grid-cols-1')).toBe(true);
    expect(kpiGrid?.classList.contains('sm:grid-cols-3')).toBe(true);
  });
});