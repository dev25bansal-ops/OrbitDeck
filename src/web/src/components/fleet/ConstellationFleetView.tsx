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
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel border border-mcc-line-strong text-mcc-text max-w-6xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Top Header */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-4 border-b border-mcc-line flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 bg-mcc-info/15 border border-mcc-info/40 text-mcc-info shrink-0">
              <Satellite className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-mcc-text">
                  CONSTELLATION &amp; FLEET OPERATIONS OVERVIEW
                </h2>
                <span className="bg-mcc-info/15 text-mcc-info border border-mcc-info/40 text-[10px] px-2 py-0.5 font-bold">
                  {fleetData.length} In-Orbit Assets
                </span>
              </div>
              {/* FEAT-10: honest labeling — this is a static demo snapshot, not a live matrix. */}
              <p className="text-[11px] text-mcc-dim mt-0.5">
                Multi-Mission Fleet Health · Autonomous Conjunction Assessment (SSA) · Sample Fleet Snapshot (demo data)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* W59: role="group" + aria-pressed. This is a toggle group — three
                buttons that swap the visible rows — but it announced as three
                unrelated buttons with no selected state, so a screen-reader
                operator could not tell which filter was active. */}
            <div
              role="group"
              aria-label="Filter fleet by status"
              className="mcc-inset p-0.5 flex items-center text-[10px]"
            >
              {FLEET_FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  aria-pressed={filter === f}
                  className={`px-3 py-1 transition font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                    filter === f ? 'bg-mcc-info text-mcc-void' : 'text-mcc-dim hover:text-mcc-text'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>

            {/* W59: the close control is icon-only; without an accessible name
                it announced as a bare "button". */}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Constellation &amp; Fleet Operations Overview"
              className="text-mcc-dim hover:text-mcc-text p-1.5 border border-transparent hover:border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable body: summary strip + row list share one scroll region so
            the rows stay reachable at 375px (four stacked summary cards plus a
            fixed header and footer previously left the list a ~60px sliver). */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-mcc-void">
          {/* Metric Summary Cards */}
          <div className="bg-mcc-panel2/60 p-4 border-b border-mcc-line grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3 bg-mcc-panel border border-mcc-line">
            <div className="text-mcc-dim text-[10px] font-bold">TOTAL IN-ORBIT ASSETS</div>
            <div className="text-xl font-bold text-mcc-info mt-0.5">{fleetData.length} Satellites</div>
            <div className="text-[10px] text-mcc-faint mt-1">Tracking {gsCount} ground stations</div>
          </div>

          <div className="p-3 bg-mcc-panel border border-mcc-line">
            <div className="text-mcc-dim text-[10px] font-bold">FLEET INTEGRITY INDEX</div>
            {/* W59: derived, not the hard-coded 93.1 the snapshot never produced. */}
            <div className="text-xl font-bold text-mcc-nominal mt-0.5">
              {integrityPct === null ? '—' : `${integrityPct.toFixed(1)}% Average`}
            </div>
            <div className="text-[10px] text-mcc-faint mt-1">
              {fleetData.length - faultedCount} Nominal / {faultedCount} Active Anomaly
            </div>
          </div>

          <div className="p-3 bg-mcc-panel border border-mcc-line">
            <div className="text-mcc-dim text-[10px] font-bold">ACTIVE GROUND PASSES</div>
            <div className="text-xl font-bold text-mcc-caution mt-0.5">
              {passes.length} Pass{passes.length === 1 ? '' : 'es'} Active
            </div>
            <div className="text-[10px] text-mcc-faint mt-1">
              {passes.length === 0
                ? 'No passes in progress'
                : `${passes.map((p) => p.nextPassGs).join(', ')} (AOS)`}
            </div>
          </div>

          <div className="p-3 bg-mcc-panel border border-mcc-line">
            <div className="text-mcc-dim text-[10px] font-bold">SPACE TRAFFIC / CONJUNCTIONS</div>
            <div className="text-xl font-bold text-mcc-nominal mt-0.5">
              {fleetData.filter((s) => s.conjunctionRisk === 'HIGH').length} High Risk
            </div>
            <div className="text-[10px] text-mcc-faint mt-1">
              {firstWatch
                ? `${conjunctions.length} Watch${conjunctions.length === 1 ? '' : 'es'}: ${firstWatch.name}${Number.isFinite(firstWatch.missDistanceKm) ? ` (${firstWatch.missDistanceKm.toFixed(1)}km Debris Dist)` : ''}`
                : 'No conjunction watch items'}
            </div>
          </div>
          </div>

        {/* Main Satellite Grid */}
        <div className="p-4 sm:p-5 space-y-3">
          {/* W59: the filter can legitimately match nothing; the old code left
              the grid silently blank with no explanation. */}
          {filtered.length === 0 && (
            <p role="status" className="p-6 text-center text-mcc-dim text-xs bg-mcc-panel border border-dashed border-mcc-line-strong">
              No satellites match the {filter} filter.
            </p>
          )}
          {filtered.map(sat => {
            const faulted = isFaulted(sat);

            return (
              <div
                key={sat.id}
                className={`p-4 border transition flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                  faulted
                    ? 'bg-mcc-critical/10 border-mcc-critical/70 ring-1 ring-mcc-critical/50'
                    : 'bg-mcc-panel border-mcc-line hover:border-mcc-line-strong'
                }`}
              >
                {/* Spacecraft Identification */}
                <div className="flex items-center gap-3.5 min-w-0 lg:w-72 lg:shrink-0">
                  <div className={`p-2.5 border shrink-0 ${
                    faulted
                      ? 'bg-mcc-critical/10 border-mcc-critical/60 text-mcc-critical animate-pulse'
                      : 'bg-mcc-panel2 border-mcc-line text-mcc-info'
                  }`}>
                    <Satellite className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-mcc-text break-words">{sat.name}</span>
                    </div>
                    <div className="text-[10px] text-mcc-dim mt-0.5">
                      {/* W59: the bus category came from the (previously
                          mis-bound) model object, so this line named the wrong
                          satellite's bus class. Prints an em-dash when the
                          satellite has no twin rather than inventing one. */}
                      NORAD #{sat.noradId} · {sat.model?.category ?? 'No twin model'} · Alt: {Number.isFinite(sat.altitudeKm) ? `${sat.altitudeKm}km` : '—km'}
                    </div>
                  </div>
                </div>

                {/* Subsystem Health & Status Badge */}
                <div className="flex flex-wrap items-center gap-3 flex-1">
                  <div className="text-left sm:text-center min-w-[6.5rem]">
                    <span className="text-[10px] text-mcc-dim block font-semibold">STATUS</span>
                    <span className={`inline-block mt-0.5 px-2 py-0.5 text-[10px] font-bold uppercase ${
                      sat.status === 'Anomaly Active' ? 'bg-mcc-critical/10 text-mcc-critical border border-mcc-critical/60 animate-pulse' :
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
                    </span>
                  </div>

                  <div className="text-left sm:text-center min-w-[5.5rem]">
                    <span className="text-[10px] text-mcc-dim block font-semibold">BUS HEALTH</span>
                    {/* W-FL-HEALTH (audit): a NaN/missing bus health is an UNREADABLE reading,
                        not a measurement — `!= null` admits NaN, which would render a literal
                        "NaN%". Number.isFinite (the same test the integrity card applies in
                        fleetIntegrityPct) routes it to the em-dash the operator expects. */}
                    <span className={`font-extrabold text-sm ${
                      Number.isFinite(sat.healthPct)
                        ? sat.healthPct > 85
                          ? 'text-mcc-nominal'
                          : sat.healthPct > 60
                          ? 'text-mcc-caution'
                          : 'text-mcc-critical'
                        : 'text-mcc-faint'
                    }`}>
                      {Number.isFinite(sat.healthPct) ? `${sat.healthPct}%` : '—'}
                    </span>
                  </div>

                  <div className="text-left sm:text-center min-w-[5.5rem]">
                    <span className="text-[10px] text-mcc-dim block font-semibold">BATTERY SOC</span>
                    <span className="text-mcc-text font-bold">{Number.isFinite(sat.batterySocPct) ? `${sat.batterySocPct.toFixed(1)}%` : '—'}</span>
                  </div>

                  <div className="text-left sm:text-center min-w-[5.5rem]">
                    <span className="text-[10px] text-mcc-dim block font-semibold">SOLAR PWR</span>
                    <span className="text-mcc-caution font-bold">{Number.isFinite(sat.solarWatts) ? `${sat.solarWatts.toFixed(0)} W` : '—'}</span>
                  </div>

                  <div className="text-left sm:text-center min-w-[8rem] max-w-full">
                    <span className="text-[10px] text-mcc-dim block font-semibold">NEXT GROUND PASS</span>
                    <span className="text-mcc-info font-bold">
                      {Number.isFinite(sat.nextPassInMin) ? (sat.nextPassInMin === 0 ? 'IN PASS NOW' : `In ${sat.nextPassInMin}m`) : '—'}
                    </span>
                    <span className="text-[9px] text-mcc-faint block truncate" title={sat.nextPassGs ?? '—'}>{sat.nextPassGs ?? '—'}</span>
                  </div>

                  <div className="text-left sm:text-center min-w-[6.5rem]">
                    <span className="text-[10px] text-mcc-dim block font-semibold">CONJUNCTION</span>
                    <span className={`text-[10px] font-bold ${
                      sat.conjunctionRisk === 'HIGH' ? 'text-mcc-critical' : sat.conjunctionRisk === 'MED' ? 'text-mcc-caution' : 'text-mcc-nominal'
                    }`}>
                      {sat.conjunctionRisk ?? 'UNKNOWN'}{Number.isFinite(sat.missDistanceKm) ? ` (${sat.missDistanceKm.toFixed(1)}km)` : ''}
                    </span>
                  </div>
                </div>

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
                  className="px-3.5 py-1.5 bg-mcc-info hover:bg-mcc-info/90 disabled:bg-mcc-panel2 disabled:text-mcc-faint disabled:border disabled:border-mcc-line disabled:cursor-not-allowed text-mcc-void font-bold text-xs flex items-center justify-center gap-1.5 transition shrink-0 self-start lg:self-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
                >
                  <span>Attach Console</span>
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
        </div>

        {/* Footer — FEAT-10: integration claim reworded honestly; no live CelesTrak/NORAD feed exists yet. */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-3 border-t border-mcc-line flex flex-wrap items-center justify-between gap-2 text-[11px] text-mcc-dim shrink-0">
          <span>CCSDS Standard Space-Ground Telemetry Transport Protocol</span>
          <span>Fleet definitions adapted from public constellation specifications</span>
          <span className="text-[10px] text-mcc-faint italic">
            Static demo dataset — live fleet telemetry is on the roadmap
          </span>
        </div>
      </div>
    </div>
  );
};

export default ConstellationFleetView;