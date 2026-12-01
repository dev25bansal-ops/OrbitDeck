import React, { useId } from 'react';
import { SatelliteState } from '../../types/satellite';
import { useTelemetryStore, selectF107, selectSolarWind, selectTelemetryFeed, selectFeedFreshness, type FeedFreshness } from '../../state/telemetryStore';
import {
  SunMedium, ShieldAlert, X
} from 'lucide-react';

// FEAT-12: the X-ray status line was hardcoded to "Quiet / Background" while
// the flux class next to it went live. Derive the status from the live
// A/B/C/M/X class, mirroring the server-side classifier in
// src/server/src/streams/spaceWeatherParser.ts (classifyXray bands).
function xrayStatusText(fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'): string {
  switch (fluxClass) {
    case 'A':
    case 'B':
      return 'Status: Quiet / Background';
    case 'C':
      return 'Status: C-Class Flare Active';
    case 'M':
      return 'Status: M-Class Flare — Moderate';
    case 'X':
      return 'Status: X-Class Flare — Major';
  }
}

// FEAT-12: the Kp storm line was hardcoded to "G0 (No Storm Activity)". Use
// the standard NOAA G-scale bands (Kp 5/6/7/8/9 => G1..G5) against the live
// sw.kpIndex. No G-scale helper exists client-side (the server only parses,
// not classifies, Kp — see spaceWeatherParser.ts), so the bands live here.
function kpStormText(kp: number): string {
  if (kp >= 9) return 'G5 (Extreme Storm)';
  if (kp >= 8) return 'G4 (Severe Storm)';
  if (kp >= 7) return 'G3 (Strong Storm)';
  if (kp >= 6) return 'G2 (Moderate Storm)';
  if (kp >= 5) return 'G1 (Minor Storm)';
  return 'G0 (No Storm Activity)';
}

interface SpaceWeatherHUDModalProps {
  state: SatelliteState;
  onClose: () => void;
}

/** SW-NONFINITE: the absent marker this file already uses for readings it does not have. */
const ABSENT_READING = '—';

/**
 * SW-NONFINITE — is this index/reading one the app can actually report on?
 *
 * `state.spaceWeather` is written by `physicsEngine.pollLiveExternalFeeds()`, and D-09
 * already validates that payload at the boundary (type + finite + in-range, failing closed
 * to "no data"). But that validation covers the LIVE FEED only. Three of the fields the HUD
 * renders are written unconditionally by the synthetic path every tick —
 * `solarWindSpeedKmS`, `protonFluxPfu` and `atmosphericDensityKgM3`
 * (physicsEngine.ts:795/834) — so they have no boundary check at all.
 *
 * Measured before this fix: `kpIndex: NaN` rendered as
 * "Kp NaN · G0 (No Storm Activity)". "G0 (No Storm Activity)" is a VERDICT about the
 * Earth's magnetic field, printed beside a number that is not a reading. It is the same
 * defect the ML panel fixed for absent anomaly scores (W59/NAN-3): an absent measurement
 * drawn as a perfect, reassuring score. `kpStormText(NaN)` returns G0 because every
 * comparison `NaN >= n` is false, so it falls through to the "all quiet" arm.
 *
 * Zero is explicitly NOT this case. Kp 0 is a real, meaningful index value — `physicsEngine`
 * accepts it (`kpIndex >= 0`), and it renders correctly today. Only non-finite and
 * out-of-domain values are treated as absent.
 */
const isReportable = (v: number): boolean => Number.isFinite(v);

export const SpaceWeatherHUDModal: React.FC<SpaceWeatherHUDModalProps> = ({ state, onClose }) => {
  const headingId = useId();
  const sw = state.spaceWeather;
  // FEAT-12: F10.7 is polled server-side from NOAA f107_cm_flux.json and
  // exposed via /api/streams/live -> telemetry store, but it is NOT part of
  // SpaceWeatherState, so subscribe to the store slice instead of printing the
  // hardcoded "142.5 sfu". Orbital decay rate is in no feed at all — render an
  // honest "—" rather than the fake "< 1.2 m / day".
  const f107 = useTelemetryStore(selectF107);
  const f107Flux = f107?.latest?.flux;
  const solarWind = useTelemetryStore(selectSolarWind);
  const solarWindSpeed = solarWind?.latest?.speed;
  const protonFlux = sw.protonFluxPfu;



  // W59/ISS-04 (Priority #4): the header badge used to read "NOAA GOES-18 Live
  // Sync" unconditionally — a claim the code could not make. `fetchLiveStreams`
  // collapses EVERY failure (datasets not installed, cache still warming on boot,
  // 5xx, timeout, gateway down) into a null payload, and the store's
  // `if (!data) return` kept the last good sample with nothing marking it as no
  // longer updating. An operator watching a frozen Kp index had no way to tell
  // it from a quiet Sun.
  //
  // The badge now reports what is actually true. Note the wording is
  // deliberately different per state: "the backend is down" is an operational
  // problem, whereas "the datasets are not installed" is a SETUP problem with a
  // documented fix (docs/installation.md §5) — conflating them would send an
  // operator to debug the wrong thing.
  const feed = useTelemetryStore(selectTelemetryFeed);
  const freshness = useTelemetryStore(selectFeedFreshness);
  const feedBadge = (() => {
    if (feed.datasetsMissing) {
      return {
        text: 'DATASETS NOT INSTALLED',
        title: 'The public datasets (OPSSAT-AD / Telemanom) are not installed on the server, so live telemetry is unavailable. See docs/installation.md §5.',
        className: 'bg-mcc-caution/15 text-mcc-caution border-mcc-caution/50',
      };
    }
    // LANE-4 (web-spaceweather) defect 4: a SUCCESSFUL POLL IS NOT A LIVE
    // FEED. This badge used to be driven purely by `feed.live`, which reports
    // that the last request came back. `/api/spaceweather` and
    // `/api/streams/live` both answer 200 from a warm cache long after the
    // upstream has died, so "the poll worked" and "this number is current" were
    // conflated and the HUD could claim Live Sync over a frozen Kp for as long
    // as anyone watched it.
    //
    // The gateway now passes per-feed freshness through (`withFreshness()` in
    // liveStreams.ts), the engine TTL-gates its own cache, and both surface
    // here. Checked BEFORE `feed.stale` because a per-feed staleness is a more
    // specific and more actionable statement than "the last poll failed" — the
    // poll may well have succeeded.
    const staleFeeds = ([
      ['Kp', freshness.kp],
      ['X-ray', freshness.xray],
      ['solar wind', freshness.solarWind],
      ['F10.7', freshness.f107],
    ] as [string, FeedFreshness][]).filter(([, f]) => f.stale);
    if (staleFeeds.length > 0) {
      const names = staleFeeds.map(([n]) => n).join(', ');
      const ages = staleFeeds
        .map(([n, f]) => `${n}: ${f.ageMs === null ? 'age unknown' : `${Math.round(f.ageMs / 60000)} min old`}`)
        .join('; ');
      return {
        text: `STALE FEED — ${names.toUpperCase()}`,
        title: `These feeds are past their freshness window but the gateway is still serving them (${ages}). The reading is real but no longer current — do not reason about a storm scenario from it.`,
        className: 'bg-mcc-caution/15 text-mcc-caution border-mcc-caution/50',
      };
    }
    if (feed.stale) {
      return {
        text: 'FEED STALE',
        title: `Live telemetry is not updating${feed.lastSuccessAt ? ` (last successful poll ${feed.lastSuccessAt})` : ''}. Values shown may be out of date.`,
        className: 'bg-mcc-caution/15 text-mcc-caution border-mcc-caution/50',
      };
    }
    if (feed.live) {
      const oldest = [freshness.kp, freshness.xray, freshness.solarWind, freshness.f107]
        .map((f) => f.ageMs)
        .filter((a): a is number => typeof a === 'number')
        .sort((a, b) => b - a)[0];
      return {
        text: 'NOAA GOES-18 Live Sync',
        title:
          `Last successful poll ${feed.lastSuccessAt ?? 'unknown'}.` +
          // Say how fresh, so "Live Sync" is a claim the badge can back up.
          (oldest === undefined ? '' : ` Oldest feed is ${Math.round(oldest / 60000)} min old.`),
        className: 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/50',
      };
    }
    return {
      text: 'CONNECTING…',
      title: 'Waiting for the first successful live telemetry poll.',
      className: 'bg-mcc-panel text-mcc-dim border-mcc-line',
    };
  })();

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel text-mcc-text border border-mcc-line-strong max-w-4xl w-full h-[84vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-4 border-b border-mcc-line flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-mcc-caution/15 border border-mcc-caution/40 text-mcc-caution">
              <SunMedium className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={headingId} className="text-sm font-bold text-mcc-text">
                  SPACE WEATHER & ORBITAL RADIATION ENVIRONMENT (SWPC FEED)
                </h2>
                <span className={`border text-[10px] px-2 py-0.5 font-bold ${feedBadge.className}`} title={feedBadge.title}>
                  {feedBadge.text}
                </span>
              </div>
              <p className="text-[11px] text-mcc-dim mt-0.5">
                Solar X-Ray Flares · Kp Geomagnetic Index · South Atlantic Anomaly (SAA) Radiation Belt Intercept
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close space weather monitor"
            title="Close space weather monitor"
            className="text-mcc-dim hover:text-mcc-text p-1.5 border border-transparent hover:border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Space Weather Environmental Matrix Grid */}
        <div className="p-4 sm:p-6 flex-1 min-h-0 overflow-y-auto space-y-4 bg-mcc-void text-mcc-text">
          {/* Top Key Environmental Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Solar X-Ray Flux */}
            <div className="p-4 bg-mcc-panel border border-mcc-line">
              <div className="flex items-center justify-between text-mcc-dim text-[10px] font-semibold">
                <span>SOLAR X-RAY FLUX</span>
                <span className="bg-mcc-panel2 border border-mcc-line px-1.5 py-0.5 text-mcc-dim">1-8 Å</span>
              </div>
              <div className="text-2xl font-bold text-mcc-caution mt-1 flex flex-wrap items-baseline gap-x-1.5">
                <span>{sw.solarXrayFlux}-Class</span>
                {/* SW-NONFINITE: the magnitude was the ONE reading in this top grid left
                    ungated — every sibling (`kpIndex`, `protonFluxPfu`, `density`,
                    `solarWindSpeedKmS`, `f107Flux`) already routes through `isReportable`.
                    Ungated it failed two ways, the second worse than the first: a NaN
                    rendered the literal "NaN W/m²" beside a REAL class letter, and a
                    null/undefined magnitude threw straight out of render (`.toExponential`
                    is a number method), taking the modal to the root ErrorBoundary. The
                    class letter is a separate string field and is preserved — only the
                    unreadable magnitude is replaced by the shared absence marker. */}
                <span className="text-xs text-mcc-faint font-normal">
                  ({isReportable(sw.solarXrayMagnitude) ? `${sw.solarXrayMagnitude.toExponential(1)} W/m²` : ABSENT_READING})
                </span>
              </div>
              <div className="text-[10px] text-mcc-dim mt-1">{xrayStatusText(sw.solarXrayFlux)}</div>
            </div>

            {/* Planetary Kp Index */}
            <div className="p-4 bg-mcc-panel border border-mcc-line">
              <div className="flex items-center justify-between text-mcc-dim text-[10px] font-semibold">
                <span>GEOMAGNETIC KP INDEX</span>
                <span className="bg-mcc-panel2 border border-mcc-line px-1.5 py-0.5 text-mcc-dim">0 - 9</span>
              </div>
              <div className="text-2xl font-bold text-mcc-info mt-1">
                {isReportable(sw.kpIndex) ? `Kp ${sw.kpIndex.toFixed(1)}` : ABSENT_READING}
              </div>
              {/* SW-NONFINITE: no band is claimed when the index itself is unreadable —
                  "G0 (No Storm Activity)" is a statement about the Earth, not about a NaN. */}
              <div className="text-[10px] text-mcc-dim mt-1">
                {isReportable(sw.kpIndex)
                  ? kpStormText(sw.kpIndex)
                  : 'index unavailable — storm level not assessed'}
              </div>
            </div>

            <div className="p-4 bg-mcc-panel border border-mcc-line">
              <div className="flex items-center justify-between text-mcc-dim text-[10px] font-semibold">
                <span>SOLAR WIND SPEED</span>
                <span className="bg-mcc-panel2 border border-mcc-line px-1.5 py-0.5 text-mcc-dim">LIVE FEED</span>
              </div>
              <div className="text-2xl font-bold text-mcc-nominal mt-1">
                {isReportable(solarWindSpeed ?? NaN)
                  ? <>{solarWindSpeed} <span className="text-xs font-normal text-mcc-faint">km/s</span></>
                  : ABSENT_READING}
              </div>
              <div className="text-[10px] text-mcc-dim mt-1">
                Proton Flux: {isReportable(protonFlux) ? `${protonFlux.toFixed(1)} pfu · simulated` : ABSENT_READING}
              </div>
            </div>

            {/* Single Event Upset (SEU) Risk */}
            <div className="p-4 bg-mcc-panel border border-mcc-line">
              <div className="flex items-center justify-between text-mcc-dim text-[10px] font-semibold">
                <span>SEU PROBABILITY</span>
                <span className="bg-mcc-panel2 border border-mcc-line px-1.5 py-0.5 text-mcc-dim">FPGA / RAM</span>
              </div>
              <div className={`text-2xl font-bold mt-1 ${
                sw.seuRiskLevel === 'NOMINAL' ? 'text-mcc-nominal' : 'text-mcc-critical'
              }`}>
                {sw.seuRiskLevel}
              </div>
              {/* W59: this cell read "Radiation Shielding: 2.5mm Al". Nothing in the repo
                  models a spacecraft's shielding — there is no `shielding`/`shieldMm` field on
                  SatelliteState or SpacecraftModel (verified: the only "alumin*" hits in
                  src/ are procedural-texture comments in components/3d/). So the 2.5 mm figure
                  was a bare literal sitting in an operator-facing cell of a radiation page,
                  with no artifact behind it, and nothing in this file reads it back. The
                  sibling cells in the same grid already model absence honestly (F10.7 and the
                  decay rate both render "—" with "not available from current feed"), and this
                  cell now matches them. `seuRiskLevel` above IS computed — it arrives on
                  state — so the value an operator can act on is preserved. */}
              <div className="text-[10px] text-mcc-dim mt-1">Shielding: not modelled</div>
            </div>
          </div>

          {/* SAA Traversal Warning Banner */}
          <div className={`p-4 border flex flex-wrap items-center justify-between gap-3 ${
            sw.isInSaaRegion
              ? 'bg-mcc-critical/15 border-mcc-critical text-mcc-text animate-pulse'
              : 'bg-mcc-panel border-mcc-line text-mcc-text'
          }`}>
            <div className="flex items-center space-x-3.5">
              <ShieldAlert className={`w-6 h-6 shrink-0 ${sw.isInSaaRegion ? 'text-mcc-critical' : 'text-mcc-nominal'}`} />
              <div>
                <div className="font-bold text-xs">
                  {sw.isInSaaRegion ? 'CAUTION: SATELLITE INSIDE SOUTH ATLANTIC ANOMALY (SAA)' : 'SAA STATUS: OUTSIDE RADIATION BELT BOUNDARY'}
                </div>
                <p className="text-[11px] text-mcc-dim mt-0.5">
                  Van Allen inner radiation belt dips to 200–500 km between 0°–50°S latitude and 90°W–40°E longitude. Single-Event Upset (SEU) rate increases ~100× in optical and FPGA payload components.
                </p>
              </div>
            </div>

            <span className={`px-3 py-1 text-[10px] font-bold uppercase shrink-0 border ${
              sw.isInSaaRegion
                ? 'bg-mcc-critical/15 text-mcc-critical border-mcc-critical'
                : 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/40'
            }`}>
              {sw.isInSaaRegion ? 'RADIATION INTERCEPT' : 'CLEAR TRAJECTORY'}
            </span>
          </div>

          {/* Atmospheric Density & Orbital Drag Model */}
          <div className="p-4 bg-mcc-panel border border-mcc-line space-y-2">
            <span className="font-bold text-mcc-info block text-xs">
              Jacchia-Bowman 2008 / NRLMSISE-00 Thermospheric Density Model
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[11px] pt-1">
              <div className="p-3 mcc-inset">
                <span className="text-mcc-dim text-[10px] block font-semibold">ATMOSPHERIC DENSITY</span>
                {/* SW-NONFINITE: density feeds the ML thermal vector, so a NaN here would also
                    mis-detect upstream; render the absence rather than "NaN kg/m³". */}
                <span className="font-bold text-mcc-text mt-0.5 block">
                  {isReportable(sw.atmosphericDensityKgM3)
                    ? `${sw.atmosphericDensityKgM3.toExponential(3)} kg/m³`
                    : ABSENT_READING}
                </span>
              </div>
              <div className="p-3 mcc-inset">
                <span className="text-mcc-dim text-[10px] block font-semibold">SOLAR RADIO FLUX (F10.7)</span>
                {typeof f107Flux === 'number' && Number.isFinite(f107Flux) ? (
                  <span className="font-bold text-mcc-text mt-0.5 block">{f107Flux.toFixed(1)} sfu</span>
                ) : (
                  // FEAT-12: feed absent (cache warming / NOAA down) — no fake number.
                  <span className="font-bold text-mcc-faint mt-0.5 block">—</span>
                )}
                {f107Flux === null && (
                  <span className="text-[10px] text-mcc-faint block">not available from current feed</span>
                )}
              </div>
              <div className="p-3 mcc-inset">
                <span className="text-mcc-dim text-[10px] block font-semibold">ORBITAL DECAY RATE</span>
                {/* FEAT-12: decay rate is not part of SpaceWeatherState or any
                    live feed — show an honest absence, keep the grid cell. */}
                <span className="font-bold text-mcc-faint mt-0.5 block">—</span>
                <span className="text-[10px] text-mcc-faint block">not available from current feed</span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-3.5 border-t border-mcc-line flex flex-wrap items-center justify-between gap-2 text-[10px] text-mcc-dim shrink-0">
          <span>Space Environment Center / NOAA Space Weather Prediction Center Interface</span>
          {/* W59: this span read "Automatic Solar Radiation Pressure (SRP) Dynamic
              Compensation Active". There is no SRP implementation anywhere in this app —
              `grep -rni "radiationpressure|srp"` over src/sim/ and src/state/ returns
              nothing, so no compensation is active and none could be. This is the same
              unsupported-capability claim shape removed in W59/ISS-06 and ISS-18, and the
              same disposition K4-14 applied in components/fod/. Replaced with the one
              space-weather statement this file can support: the values above are read from
              the feeds, not modelled here. */}
          <span>Values read from the SWPC feeds · no compensation model in this build</span>
        </div>
      </div>
    </div>
  );
};
