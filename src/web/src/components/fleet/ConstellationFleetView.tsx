/**
 * ConstellationFleetView — the fleet / multi-satellite modal.
 *
 * FEAT-10 (honesty): every number this view shows is either DERIVED from
 * FLEET_SNAPSHOT below or plainly labelled a static demo snapshot. The
 * summary cards used to carry hard-coded literals ("93.1% Average",
 * "5 Nominal / 1 Active Anomaly", "ISTRAC Bengaluru GS-1 (AOS)") that had
 * already drifted out of agreement with the rows printed directly beneath
 * them — the cards claimed an index the data did not produce. W59 derives
 * each card from the same helpers the rows use, so a card can no longer
 * contradict its own table.
 */
import React, { useState } from 'react';
import { SpacecraftModel } from '../../types/satellite';
import {
  Satellite, X, ChevronRight
} from 'lucide-react';
import {
  FLEET_FILTERS,
  activePasses,
  conjunctionAlerts,
  filterFleet,
  fleetIntegrityPct,
  isFaulted,
  resolveTwinModel,
  type FleetFilter,
  type FleetSatellite,
} from './fleetSelectors';

const FLEET_SNAPSHOT: FleetSatellite[] = [
  {
    id: 'pixxel-firefly-01',
    name: 'Pixxel Firefly-01 (Shakuntala)',
    noradId: 52163,
    model: resolveTwinModel('pixxel-firefly-01'),
    altitudeKm: 520.4,
    lat: 13.4,
    lng: 77.8,
    healthPct: 65,
    status: 'Anomaly Active',
    activeAlarmCount: 2,
    batterySocPct: 91.2,
    solarWatts: 134.0,
    nextPassGs: 'ISTRAC Bengaluru GS-1',
    nextPassInMin: 0,
    conjunctionRisk: 'LOW',
    missDistanceKm: 142.5,
  },
  {
    id: 'pixxel-firefly-02',
    name: 'Pixxel Firefly-02 (Anand)',
    noradId: 54361,
    model: resolveTwinModel('pixxel-firefly-02'),
    altitudeKm: 524.1,
    lat: -28.2,
    lng: 135.4,
    healthPct: 100,
    status: 'Nominal',
    activeAlarmCount: 0,
    batterySocPct: 98.4,
    solarWatts: 142.5,
    nextPassGs: 'Santiago Ground Facility',
    nextPassInMin: 14,
    conjunctionRisk: 'LOW',
    missDistanceKm: 890.0,
  },
  {
    // W59: no twin in SPACECRAFT_MODELS — the Attach control is disabled
    // rather than silently bound to another spacecraft's model.
    id: 'pixxel-firefly-03',
    name: 'Pixxel Firefly-03',
    noradId: 58922,
    model: resolveTwinModel('pixxel-firefly-03'),
    altitudeKm: 518.9,
    lat: 64.1,
    lng: -18.2,
    healthPct: 96,
    status: 'Eclipse',
    activeAlarmCount: 0,
    batterySocPct: 84.5,
    solarWatts: 0.0,
    nextPassGs: 'Svalbard Polar Station',
    nextPassInMin: 6,
    conjunctionRisk: 'LOW',
    missDistanceKm: 345.0,
  },
  {
    id: 'galaxeye-drishti-01',
    name: 'GalaxEye Mission Drishti-01 (OptoSAR)',
    noradId: 59712,
    model: resolveTwinModel('galaxeye-drishti-01'),
    altitudeKm: 535.2,
    lat: 22.8,
    lng: 88.4,
    healthPct: 99,
    status: 'Nominal',
    activeAlarmCount: 0,
    batterySocPct: 94.0,
    solarWatts: 210.0,
    nextPassGs: 'ISTRAC Port Blair',
    nextPassInMin: 11,
    conjunctionRisk: 'LOW',
    missDistanceKm: 650.0,
  },
  {
    id: 'dhruva-p30-01',
    name: 'Dhruva Space P-30 Pathfinder',
    noradId: 56218,
    model: resolveTwinModel('dhruva-p30-01'),
    altitudeKm: 505.0,
    lat: 45.1,
    lng: 12.4,
    healthPct: 100,
    status: 'Nominal',
    activeAlarmCount: 0,
    batterySocPct: 96.8,
    solarWatts: 88.4,
    nextPassGs: 'Kiruna ESOC Station',
    nextPassInMin: 21,
    conjunctionRisk: 'MED',
    missDistanceKm: 4.2,
  },
  {
    id: 'isro-ims1-01',
    name: 'ISRO IMS-1 Disaster Sentinel',
    noradId: 32789,
    model: resolveTwinModel('isro-ims1-01'),
    altitudeKm: 630.0,
    lat: -8.4,
    lng: 55.1,
    healthPct: 98,
    status: 'Nominal',
    activeAlarmCount: 0,
    batterySocPct: 92.5,
    solarWatts: 165.0,
    nextPassGs: 'ISTRAC Mauritius Station',
    nextPassInMin: 32,
    conjunctionRisk: 'LOW',
    missDistanceKm: 420.0,
  }
];

interface ConstellationFleetViewProps {
  onSelectSatellite: (model: SpacecraftModel) => void;
  onClose: () => void;
  fleet?: FleetSatellite[];
}

export const ConstellationFleetView: React.FC<ConstellationFleetViewProps> = ({
  onSelectSatellite,
  onClose,
  fleet,
}) => {
  const [filter, setFilter] = useState<FleetFilter>('ALL');

  const fleetData = fleet ?? FLEET_SNAPSHOT;
  const filtered = filterFleet(fleetData, filter);

  // Derived summary figures — the cards read from the same snapshot the rows
  // render, so an operator can never be shown a card that disagrees with the
  // table under it.
  const integrityPct = fleetIntegrityPct(fleetData);
  const faultedCount = fleetData.filter(isFaulted).length;
  const passes = activePasses(fleetData);
  const conjunctions = conjunctionAlerts(fleetData);
  const gsCount = new Set(fleetData.map((s) => s.nextPassGs)).size;
  const firstWatch = conjunctions[0];

  return (
    <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="od-dialog-surface max-w-6xl w-full min-w-0 h-[88dvh] flex flex-col overflow-hidden text-[13px]">
        <header className="od-dialog-header flex shrink-0 items-start justify-between gap-3 px-4 sm:px-6 py-4">
          <div className="min-w-0">
            <p className="flex items-center gap-2 font-medium text-mcc-dim">
              <Satellite className="size-4 shrink-0" aria-hidden="true" />
              Sample fleet snapshot (demo data)
            </p>
            <h2 className="mt-1 text-xl sm:text-2xl font-semibold leading-tight text-mcc-text">Constellation &amp; Fleet Operations Overview</h2>
            <p className="mt-1 text-mcc-dim">{fleetData.length} In-Orbit Assets</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close Constellation &amp; Fleet Operations Overview" className="od-icon-button shrink-0">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto bg-mcc-void p-4 sm:p-6 space-y-6">
          <div className="rounded-lg border border-mcc-line bg-mcc-line grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px overflow-hidden">
            <div className="min-w-0 bg-mcc-panel p-4">
              <div className="text-mcc-dim font-medium">Total in-orbit assets</div>
              <div className="text-lg font-semibold text-mcc-text mt-1">{fleetData.length} Satellites</div>
              <div className="text-mcc-faint mt-1 break-words">Tracking {gsCount} ground stations</div>
            </div>

            <div className="min-w-0 bg-mcc-panel p-4">
              <div className="text-mcc-dim font-medium">Fleet integrity index</div>
              {/* W59: derived, not the hard-coded 93.1 the snapshot never produced. */}
              <div className="text-lg font-semibold text-mcc-text mt-1">
                {integrityPct === null ? '—' : `${integrityPct.toFixed(1)}% Average`}
              </div>
              <div className="text-mcc-faint mt-1 break-words">
                {fleetData.length - faultedCount} Nominal / {faultedCount} Active Anomaly
              </div>
            </div>

            <div className="min-w-0 bg-mcc-panel p-4">
              <div className="text-mcc-dim font-medium">Active ground passes</div>
              <div className="text-lg font-semibold text-mcc-text mt-1">
                {passes.length} Pass{passes.length === 1 ? '' : 'es'} Active
              </div>
              <div className="text-mcc-faint mt-1 break-words">
                {passes.length === 0
                  ? 'No passes in progress'
                  : `${passes.map((p) => p.nextPassGs).join(', ')} (AOS)`}
              </div>
            </div>

            <div className="min-w-0 bg-mcc-panel p-4">
              <div className="text-mcc-dim font-medium">Space traffic / conjunctions</div>
              <div className="text-lg font-semibold text-mcc-text mt-1">
                {fleetData.filter((s) => s.conjunctionRisk === 'HIGH').length} High Risk
              </div>
              <div className="text-mcc-faint mt-1 break-words">
                {firstWatch
                  ? `${conjunctions.length} Watch${conjunctions.length === 1 ? '' : 'es'}: ${firstWatch.name}${Number.isFinite(firstWatch.missDistanceKm) ? ` (${firstWatch.missDistanceKm.toFixed(1)}km Debris Dist)` : ''}`
                  : 'No conjunction watch items'}
              </div>
            </div>
          </div>

          <section aria-label="Spacecraft in the fleet">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-mcc-text">Spacecraft</h3>
                <p className="mt-1 text-mcc-dim">Inspect health and upcoming passes, or attach a twin where available.</p>
              </div>
              {/* W59: role="group" + aria-pressed. This is a toggle group — three
                  buttons that swap the visible rows — but it announced as three
                  unrelated buttons with no selected state, so a screen-reader
                  operator could not tell which filter was active. */}
              <div
                role="group"
                aria-label="Filter fleet by status"
                className="flex flex-wrap items-center gap-2"
              >
                {FLEET_FILTERS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    aria-pressed={filter === f}
                    className={`od-control min-h-9 focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                      filter === f ? 'od-control-primary' : ''
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>

            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {/* W59: the filter can legitimately match nothing; the old code left
                  the grid silently blank with no explanation. */}
              {filtered.length === 0 && (
                <p role="status" className="p-6 text-center text-mcc-dim mcc-panel sm:col-span-2">
                  No satellites match the {filter} filter.
                </p>
              )}
              {filtered.map(sat => {
                const faulted = isFaulted(sat);

                return (
                  <article key={sat.id} className="mcc-panel min-w-0 p-4 flex flex-col gap-4">
                    {/* Spacecraft Identification */}
                    <div className="flex items-start gap-3 min-w-0">
                      <div className={`rounded-md bg-mcc-panel2 p-2 shrink-0 ${faulted ? 'text-mcc-critical' : 'text-mcc-dim'}`}>
                        <Satellite className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <h4 className="font-semibold text-base leading-snug text-mcc-text break-words">{sat.name}</h4>
                        <div className="text-mcc-dim mt-1 break-words">
                          {/* W59: the bus category came from the (previously
                              mis-bound) model object, so this line named the wrong
                              satellite's bus class. Prints an em-dash when the
                              satellite has no twin rather than inventing one. */}
                          NORAD #{sat.noradId} · {sat.model?.category ?? 'No twin model'} · Alt: {Number.isFinite(sat.altitudeKm) ? `${sat.altitudeKm}km` : '—km'}
                        </div>
                      </div>
                    </div>

                    {/* Subsystem Health & Status Badge */}
                    <dl className="flex-1 grid grid-cols-2 gap-x-3 gap-y-4 min-w-0 border-t border-mcc-line pt-4 lg:grid-cols-3">
                      <div className="min-w-0 break-words">
                        <dt className="text-mcc-dim font-medium mb-1">Status</dt>
                        <dd className={`inline-block rounded px-2 py-0.5 font-semibold ${
                          sat.status === 'Anomaly Active' ? 'bg-mcc-critical/10 text-mcc-critical border border-mcc-critical/60' :
                          sat.status === 'Safe Mode' ? 'bg-mcc-caution/15 text-mcc-caution border border-mcc-caution/50' :
                          // W6: the eclipse pill used raw indigo, a colour that is
                          // not in the MCC token set at all. Eclipse maps to the crew
                          // (cyan) token — the same "illumination state" meaning the
                          // console gives crew-tagged items — so the fleet modal and
                          // the console speak one palette.
                          sat.status === 'Eclipse' ? 'bg-mcc-crew/15 text-mcc-crew border border-mcc-crew/50' :
                          sat.status === 'In Pass' ? 'bg-mcc-info/15 text-mcc-info border border-mcc-info/40' :
                          sat.status === 'Nominal' ? 'bg-mcc-nominal/15 text-mcc-nominal border border-mcc-nominal/40' :
                          'bg-mcc-panel2 text-mcc-dim border border-mcc-line'
                        }`}>
                          {sat.status ?? 'UNKNOWN'}
                        </dd>
                      </div>

                      <div className="min-w-0 break-words">
                        <dt className="text-mcc-dim font-medium mb-1">Bus health</dt>
                        {/* W-FL-HEALTH (audit): a NaN/missing bus health is an UNREADABLE reading,
                            not a measurement — `!= null` admits NaN, which would render a literal
                            "NaN%". Number.isFinite (the same test the integrity card applies in
                            fleetIntegrityPct) routes it to the em-dash the operator expects. */}
                        <dd className={`font-mono tabular-nums font-semibold ${
                          Number.isFinite(sat.healthPct)
                            ? sat.healthPct > 85
                              ? 'text-mcc-nominal'
                              : sat.healthPct > 60
                              ? 'text-mcc-caution'
                              : 'text-mcc-critical'
                            : 'text-mcc-faint'
                        }`}>
                          {Number.isFinite(sat.healthPct) ? `${sat.healthPct}%` : '—'}
                        </dd>
                      </div>

                      <div className="min-w-0 break-words">
                        <dt className="text-mcc-dim font-medium mb-1">Battery charge</dt>
                        <dd className="font-mono tabular-nums text-mcc-text">{Number.isFinite(sat.batterySocPct) ? `${sat.batterySocPct.toFixed(1)}%` : '—'}</dd>
                      </div>

                      <div className="min-w-0 break-words">
                        <dt className="text-mcc-dim font-medium mb-1">Solar power</dt>
                        <dd className="font-mono tabular-nums text-mcc-text">{Number.isFinite(sat.solarWatts) ? `${sat.solarWatts.toFixed(0)} W` : '—'}</dd>
                      </div>

                      <div className="min-w-0 break-words">
                        <dt className="text-mcc-dim font-medium mb-1">Next ground pass</dt>
                        <dd className="text-mcc-text">
                          <span className="font-semibold">{Number.isFinite(sat.nextPassInMin) ? (sat.nextPassInMin === 0 ? 'IN PASS NOW' : `In ${sat.nextPassInMin}m`) : '—'}</span>
                          <span className="block mt-0.5 text-mcc-faint" title={sat.nextPassGs ?? '—'}>{sat.nextPassGs ?? '—'}</span>
                        </dd>
                      </div>

                      <div className="min-w-0 break-words">
                        <dt className="text-mcc-dim font-medium mb-1">Conjunction</dt>
                        <dd className={`font-semibold ${
                          sat.conjunctionRisk === 'HIGH' ? 'text-mcc-critical' : sat.conjunctionRisk === 'MED' ? 'text-mcc-caution' : 'text-mcc-nominal'
                        }`}>
                          {sat.conjunctionRisk ?? 'UNKNOWN'}{Number.isFinite(sat.missDistanceKm) ? ` (${sat.missDistanceKm.toFixed(1)}km)` : ''}
                        </dd>
                      </div>
                    </dl>

                    {/* Action: Connect Digital Twin. W59: the accessible name now
                        carries the satellite — six identical "Attach Console"
                        buttons were indistinguishable in the controls list. The
                        name still BEGINS with the visible label (WCAG 2.5.3
                        label-in-name). */}
                    <button
                      type="button"
                      disabled={!sat.model}
                      aria-label={`Attach Console to ${sat.name}`}
                      title={sat.model
                        ? `Attach the ${sat.model.name} digital twin`
                        : 'No digital twin is defined for this satellite'}
                      onClick={() => {
                        if (!sat.model) return;
                        onSelectSatellite(sat.model);
                        onClose();
                      }}
                      className="od-control self-start min-h-9 gap-2"
                    >
                      <span>Attach Console</span>
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </article>
                );
              })}
            </div>
          </section>

          {/* Footer — FEAT-10: integration claim reworded honestly; no live CelesTrak/NORAD feed exists yet. */}
          <footer className="border-t border-mcc-line pt-4 flex flex-col lg:flex-row justify-between gap-2 text-mcc-dim">
            <span>CCSDS Standard Space-Ground Telemetry Transport Protocol</span>
            <span>Fleet definitions adapted from public constellation specifications</span>
            <span className="text-mcc-faint">
              Static demo dataset — live fleet telemetry is on the roadmap
            </span>
          </footer>
        </div>
      </div>
    </div>
  );
};

export default ConstellationFleetView;