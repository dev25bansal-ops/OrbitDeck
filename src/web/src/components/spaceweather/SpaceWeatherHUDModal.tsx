import React from 'react';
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
    // Without a successful poll there is no previous live snapshot to call stale.
    if (feed.consecutiveFailures > 0 && feed.lastSuccessAt === null) {
      return {
        text: 'NO LIVE DATA — RETRYING',
        title: 'The live telemetry poll failed before any data was received. OrbitDeck retries automatically.',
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
    <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="od-dialog-surface w-full max-w-4xl max-h-[86dvh] flex flex-col overflow-hidden text-[13px] text-mcc-text">
        <header className="od-dialog-header shrink-0 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 sm:px-6 py-4">
          <div>
            <p className="flex items-center gap-2 font-medium text-mcc-dim"><SunMedium className="size-4" aria-hidden="true" /> Environment monitor</p>
            <h2 className="mt-1 text-xl sm:text-2xl font-semibold">Space weather and orbital environment</h2>
            <p className="mt-1 text-mcc-dim">NOAA observations alongside the rehearsal’s radiation and atmosphere estimates.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close space weather monitor" title="Close space weather monitor" className="od-icon-button">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto bg-mcc-void p-4 sm:p-6 space-y-6 [overflow-wrap:anywhere]">
          <section aria-label="Space weather feed status" className="rounded-lg border border-mcc-line bg-mcc-panel p-4 space-y-2">
            <span className={`inline-block rounded-md border px-2 py-1 font-semibold ${feedBadge.className}`} title={feedBadge.title} role="status">{feedBadge.text}</span>
            <p className="text-mcc-dim">{feedBadge.title}</p>
          </section>

          <section aria-label="Environmental readings" className="space-y-3">
            <h3 className="text-base font-semibold">Environmental readings</h3>
            <dl className="grid grid-cols-1 sm:grid-cols-3 overflow-hidden rounded-lg border border-mcc-line bg-mcc-panel divide-y sm:divide-y-0 sm:divide-x divide-mcc-line">
              <div className="min-w-0 p-4">
                <dt className="font-semibold text-mcc-dim">Solar X-ray flux <span className="ml-1 whitespace-nowrap font-mono text-[12px] text-mcc-faint">1–8 Å</span></dt>
                <dd className="mt-2 flex flex-wrap items-baseline gap-x-2 font-mono tabular-nums text-xl font-semibold">
                  <span>{sw.solarXrayFlux}-Class</span>
                  <span className="text-[12px] text-mcc-faint font-normal">
                    ({isReportable(sw.solarXrayMagnitude) ? `${sw.solarXrayMagnitude.toExponential(1)} W/m²` : ABSENT_READING})
                  </span>
                </dd>
                <dd className="mt-1 text-mcc-dim">{xrayStatusText(sw.solarXrayFlux)}</dd>
              </div>
              <div className="min-w-0 p-4">
                <dt className="font-semibold text-mcc-dim">Geomagnetic Kp index</dt>
                <dd className="mt-2 font-mono tabular-nums text-xl font-semibold">
                  {isReportable(sw.kpIndex) ? `Kp ${sw.kpIndex.toFixed(1)}` : ABSENT_READING}
                </dd>
                <dd className="mt-1 text-mcc-dim">
                  {isReportable(sw.kpIndex) ? kpStormText(sw.kpIndex) : 'index unavailable — storm level not assessed'}
                </dd>
              </div>
              <div className="min-w-0 p-4">
                <dt className="font-semibold text-mcc-dim">Solar wind speed</dt>
                <dd className="mt-2 font-mono tabular-nums text-xl font-semibold">
                  {isReportable(solarWindSpeed ?? NaN)
                    ? <>{solarWindSpeed} <span className="text-[12px] font-normal text-mcc-faint">km/s</span></>
                    : ABSENT_READING}
                </dd>
                <dd className="mt-1 text-mcc-dim">Solar wind feed</dd>
              </div>
            </dl>
          </section>

          <section aria-label="Radiation in the rehearsal" className="space-y-3">
            <h3 className="text-base font-semibold">Radiation in the rehearsal</h3>
            <div className="grid gap-px overflow-hidden rounded-lg border border-mcc-line bg-mcc-line sm:grid-cols-[1fr_minmax(12rem,0.42fr)]">
              <div className={`bg-mcc-panel p-4 border-l-2 ${sw.isInSaaRegion ? 'border-l-mcc-critical' : 'border-l-mcc-nominal'}`}>
                <div className="flex items-start gap-3">
                  <ShieldAlert className={`mt-0.5 size-4 shrink-0 ${sw.isInSaaRegion ? 'text-mcc-critical' : 'text-mcc-nominal'}`} aria-hidden="true" />
                  <div>
                    <p className={`font-semibold ${sw.isInSaaRegion ? 'text-mcc-critical' : 'text-mcc-text'}`}>
                      {sw.isInSaaRegion ? 'Caution: satellite inside South Atlantic Anomaly (SAA)' : 'SAA status: outside radiation belt boundary'}
                    </p>
                    <p className="mt-2 text-mcc-dim">
                      The inner radiation belt dips to 200–500 km in this region. Charged particles here can cause single-event upsets in spacecraft electronics.
                    </p>
                  </div>
                </div>
              </div>
              <dl className="bg-mcc-panel min-w-0 p-4">
                <dt className="font-semibold text-mcc-dim">Single-event upset risk</dt>
                <dd className={`mt-2 text-xl font-semibold ${sw.seuRiskLevel === 'NOMINAL' ? 'text-mcc-nominal' : 'text-mcc-critical'}`}>
                  {sw.seuRiskLevel}
                </dd>
                <dd className="mt-1 text-mcc-dim">Shielding: not modelled</dd>
                <dt className="mt-3 text-mcc-dim">Proton flux</dt>
                <dd>{isReportable(protonFlux) ? `${protonFlux.toFixed(1)} pfu · simulated` : ABSENT_READING}</dd>
              </dl>
            </div>
          </section>

          <section aria-label="Atmosphere and orbital drag" className="space-y-3">
            <h3 className="text-base font-semibold">Atmosphere and orbital drag</h3>
            <p className="text-mcc-dim">Jacchia–Bowman 2008 / NRLMSISE-00 thermospheric density estimate and related readings.</p>
            <dl className="grid grid-cols-1 sm:grid-cols-3 rounded-lg overflow-hidden border border-mcc-line bg-mcc-panel divide-y sm:divide-y-0 sm:divide-x divide-mcc-line">
              <div className="min-w-0 p-4">
                <dt className="font-semibold text-mcc-dim">Atmospheric density</dt>
                <dd className="mt-1 font-mono tabular-nums font-semibold">
                  {isReportable(sw.atmosphericDensityKgM3) ? `${sw.atmosphericDensityKgM3.toExponential(3)} kg/m³` : ABSENT_READING}
                </dd>
              </div>
              <div className="min-w-0 p-4">
                <dt className="font-semibold text-mcc-dim">Solar radio flux (F10.7)</dt>
                {typeof f107Flux === 'number' && Number.isFinite(f107Flux) ? (
                  <dd className="mt-1 font-mono tabular-nums font-semibold">{f107Flux.toFixed(1)} sfu</dd>
                ) : (
                  <dd className="mt-1 text-mcc-faint">— <span className="block">not available from current feed</span></dd>
                )}
              </div>
              <div className="min-w-0 p-4">
                <dt className="font-semibold text-mcc-dim">Orbital decay rate</dt>
                <dd className="mt-1 text-mcc-faint">— <span className="block">not available from current feed</span></dd>
              </div>
            </dl>
          </section>
          <p className="border-t border-mcc-line pt-4 text-mcc-dim">SWPC observations are read from source feeds; radiation estimates are part of the rehearsal. There is no compensation model in this build.</p>
        </div>
      </div>
    </div>
  );
};
