import React, { useState, useSyncExternalStore } from 'react';
import { FDIRScenario } from '../../types/satellite';
// FEAT-1: `Zap` (Payload Overcurrent) removed — that fault type has no physicsEngine
// handler (healthPenaltyForFault returns 0), so the button only faked a critical alarm.
import {
  Sliders, Activity, Flame, Radio, ShieldCheck, Check, ChevronRight, PlusCircle,
  Zap, Antenna, Thermometer, X,
} from 'lucide-react';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';
import {
  getActiveFaultSelection,
  getProfileRevision,
  subscribeProfileChanged,
} from '../../data/channelResolver';
import { profileFaultDefaultIntensity } from '../../scenarios/faultRouting';

/**
 * NEW-FOD-ICP: the EPS button advertised `Triggers battery short >55°C`. 55 was the
 * pre-FOD-1 raw literal the engine fired on; that branch is retired (see the comment at
 * `sim/physicsEngine.ts:994-996`), and cell #2 is now classified by
 * `isFodBatteryEmergency`, whose temperature tier is this `emergencyTempC` (45 °C,
 * `shared/fodThresholds.ts`) — reached via `THRESHOLDS.batteryCell2Temp`, which derives
 * from the same constant. The deck is an instructor's promise about what the injected
 * fault will do, so it is rendered FROM the flight rule instead of retyping it; the old
 * prose is what let this panel and the FDIR rulebook disagree.
 * Same single-source pattern as `components/fod/FlightOpsRulebookModal.tsx` and
 * `services/saraswatiToolUseService.ts:183`. Pinned by InstructorControlPanel.test.tsx.
 */
const EPS_CELL = FOD_THRESHOLDS.eps.batteryCell;

/**
 * ICP-FRICTION: the same single-source discipline as NEW-FOD-ICP above, applied to the
 * ADCS button.
 *
 * It read "Ramps bearing friction to 0.08". The engine clamps at `Math.min(0.085, …)`
 * (physicsEngine.ts), so the deck promised a value the injection cannot reach, and the
 * `0.08` was a second, undeclared copy of the ramp. The caption is now built from the
 * constants the engine reads (`FOD_THRESHOLDS.adcs.rw2Friction`), and it states the
 * TIME as well as the ceiling — because the ceiling alone is misleading too: at the
 * default rate and intensity 1.0 the ramp needs ~46 s to reach 0.080 and saturates at
 * 0.085 after ~49 s. An instructor reading "to 0.08" could watch for ten seconds,
 * see nothing, and conclude the button was broken.
 */
const RW2_FRICTION = FOD_THRESHOLDS.adcs.rw2Friction;
const rw2FrictionCeiling = RW2_FRICTION.max;
/** Mission time for the ramp to saturate at the ceiling, at intensity 1.0. */
const rw2FrictionSaturationSec = Math.round(
  (RW2_FRICTION.max - RW2_FRICTION.baseline) / RW2_FRICTION.ratePerSec,
);

/**
 * NEW-ICP-LITERALS (W67, caption half): the severity caption used to be prose typed a
 * second time beside the slider it describes — `0.2×–2.0×` under `min="0.2" max="2"`.
 * Same duplication class as NEW-FOD-ICP above, except here the twin is the panel's own
 * control rather than the physics engine, so the fix is same-file and safe: ONE
 * definition drives both the control's bounds and the caption, and the two can no
 * longer disagree in silence.
 *
 * `toFixed(1)` is load-bearing, not cosmetics. `INTENSITY_MAX` is `2`, so a naive
 * `${INTENSITY_MAX}×` would print `2×` and silently rewrite copy an instructor reads
 * today; the spec asserts the rendered caption byte-for-byte for exactly that reason.
 * The `×` (U+00D7) and `–` (U+2013) are the original codepoints, unchanged — this file
 * is UTF-8/LF and is never round-tripped through another encoding.
 */
const INTENSITY_MIN = 0.2;
const INTENSITY_MAX = 2;
const INTENSITY_STEP = 0.1;

interface InstructorControlPanelProps {
  scenarios: FDIRScenario[];
  activeScenario: FDIRScenario;
  onSelectScenario: (scenario: FDIRScenario) => void;
  onInjectManualFault: (faultType: string, intensity: number) => void;
  onClearAllFaults: () => void;
  onOpenAuthoringStudio?: () => void;
  /** Closes the docked panel (same store close the Escape chain uses). Optional
   *  so standalone renders/tests without a host close over the store flag. */
  onClose?: () => void;
}

export const InstructorControlPanel: React.FC<InstructorControlPanelProps> = ({
  scenarios,
  activeScenario,
  onSelectScenario,
  onInjectManualFault,
  onClearAllFaults,
  onOpenAuthoringStudio,
  onClose,
}) => {
  // G2: subscribe to profile changes (the ConsoleLayout StripTile pattern). Boot
  // renders with the bundled catalog and swaps the active profile in when the
  // fetch settles; a bare render-time read of `getActiveFaultSelection()` below
  // would never re-run, so a profile settling under a mounted deck left the
  // fault list (and the default intensity) stale until the next unrelated
  // render. The revision is this subscription's snapshot.
  useSyncExternalStore(subscribeProfileChanged, getProfileRevision);

  // The shared severity slider is NEUTRAL until the instructor touches it:
  // null = "no manual edit yet", so the effective value is the ACTIVE
  // PROFILE's per-fault default for whichever fault is about to be injected
  // (`faults.defaults`, via `profileFaultDefaultIntensity`), falling back to
  // the neutral 1.0 under bundled resolution or when the profile declares no
  // default for that fault. A manual edit (`manualIntensity`) is the user's
  // own choice and is NEVER clobbered by a later profile event — only the
  // DEFAULT behind the slider moves when the profile settles. The slider
  // itself is the edit path, so null-ing it back is not offered.
  const [manualIntensity, setManualIntensity] = useState<number | null>(null);
  const sliderIntensityFor = (fault: string): number =>
    manualIntensity ?? profileFaultDefaultIntensity(fault) ?? 1.0;
  const setIntensity = (value: number): void => setManualIntensity(value);

  // G2 discoverability half (same split as MultiplayerRoomModal): `admitsFault` is presentational
  // only — it decides what is ADVERTISED, not allowed. Null (bundled catalog) means the full set,
  // never "all disabled". This panel's `onInjectManualFault` handler only forwards to the store;
  // enforcement now lives at the twinStore.injectFault choke point, where `faultSelectionProblem`
  // (`scenarios/faultRouting.ts`) gates injection before any transport/ledger/journal mutation —
  // also covering boot, multiplayer receivers, and campaign.
  const activeFaultSelection = getActiveFaultSelection();
  const admitsFault = (fault: string): boolean =>
    activeFaultSelection === null ||
    (activeFaultSelection.enabled as readonly string[]).includes(fault);

  // The slider's neutral position (before any manual edit) is the profile
  // default for the FIRST fault the deck currently offers — RW2_BEARING_DEGRADATION
  // under bundled resolution, the sole admitted fault once a profile restricts
  // the deck. Anchoring it to a fault the profile no longer offers would park
  // the slider on the neutral 1.0 while the one injectable fault carries a
  // different default. Buttons still resolve per-fault via sliderIntensityFor.
  const neutralFault =
    (['RW2_BEARING_DEGRADATION', 'BATTERY_CELL2_THERMAL_RUNAWAY', 'STAR_TRACKER_LOCK_LOSS', 'PROPULSION_OVERPRESSURE', 'COMMS_LINK_LOSS', 'POWER_RAIL_FAILURE', 'SENSOR_RAIL_DROPOUT'] as const).find(
      (f) => admitsFault(f),
    ) ?? 'RW2_BEARING_DEGRADATION';
  const intensity = sliderIntensityFor(neutralFault);

  return (
    <div
      role="region"
      aria-label="Instructor Injection Deck"
      className="mcc-panel ml-auto flex h-full max-h-[min(85dvh,calc(100dvh-4.5rem))] min-h-0 w-full max-w-[calc(100vw-2rem)] min-w-0 flex-col overflow-hidden text-sm"
    >
      {/* Header */}
      <div className="px-4 sm:px-5 py-4 border-b border-mcc-line flex items-start justify-between flex-wrap gap-3">
        <div className="flex items-center space-x-2">
          <Sliders className="w-4 h-4 text-mcc-caution shrink-0" />
          <div>
            <h2 className="text-lg font-semibold leading-tight text-mcc-text">Instructor Injection Deck</h2>
            <p className="mt-1 text-[13px] text-mcc-dim">Select a rehearsal or inject a simulated fault.</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onClearAllFaults}
            aria-label="Reset nominal telemetry and clear all faults"
            className="od-control"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-mcc-nominal" />
            <span>Reset Nominal</span>
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close instructor deck"
              className="od-icon-button shrink-0"
            >
              <X className="size-5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="p-4 sm:p-5 flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-6">
        {/* Scenario Selection & Authoring Studio Trigger */}
        <div>
          <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
            <h3 className="text-base font-semibold text-mcc-text">
              Curated FDIR Scenarios ({scenarios?.length ?? 0})
            </h3>
            {onOpenAuthoringStudio && (
              <button
                type="button"
                onClick={onOpenAuthoringStudio}
                aria-label="Author YAML in scenario authoring studio"
                className="od-control"
              >
                <PlusCircle className="w-3 h-3 text-mcc-info" />
                <span>Author YAML</span>
              </button>
            )}
          </div>

          <div className="space-y-1.5 rounded-lg border border-mcc-line bg-mcc-void/50 p-1.5">
            {!scenarios?.length && <p className="p-3 text-[13px] text-mcc-dim">No scenarios loaded. Load a scenario pack to begin.</p>}
            {(scenarios ?? []).map(sc => {
              const isSelected = Boolean(activeScenario && sc.id === activeScenario.id);
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => onSelectScenario?.(sc)}
                  aria-pressed={isSelected}
                  aria-label={`Select scenario ${sc.code}: ${sc.title ?? 'Untitled'}`}
                  className={`w-full text-left p-3 rounded-md border-l-2 transition flex items-center justify-between gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                    isSelected
                      ? 'bg-mcc-panel2 border-mcc-info text-mcc-text'
                      : 'bg-mcc-panel border-mcc-line text-mcc-dim hover:border-mcc-line-strong hover:bg-mcc-panel2 hover:text-mcc-text'
                  }`}
                >
                  <div className="min-w-0 break-words">
                    <div className="flex items-center flex-wrap gap-2">
                      <span className="rounded bg-mcc-panel2 text-mcc-dim px-2 py-0.5 font-mono text-[12px] border border-mcc-line">
                        {sc.code}
                      </span>
                      <span className="font-bold text-mcc-text">{sc.title}</span>
                    </div>
                    <p className="text-[13px] leading-snug text-mcc-dim mt-1 break-words">
                      {sc.summary}
                    </p>
                  </div>
                  {isSelected
                    ? <Check className="size-4 shrink-0 text-mcc-info" aria-hidden="true" />
                    : <ChevronRight className="size-4 shrink-0 text-mcc-faint" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>

        {/* Manual Subsystem Fault Injection */}
        <div className="border-t border-mcc-line pt-5">
          <h3 className="text-base font-semibold text-mcc-text">Manual Subsystem Injections</h3>
          <div className="mcc-inset mt-3 mb-4 p-3">
            <div className="flex items-center justify-between gap-2 text-[13px] text-mcc-dim font-semibold">
              <label htmlFor="fault-intensity">Severity:</label>
              <output htmlFor="fault-intensity" className="font-mono font-semibold text-mcc-caution">
                {(Number.isFinite(intensity) ? intensity : 1.0).toFixed(1)}x
              </output>
            </div>
            <div className="mt-2 flex items-center gap-3">
              <input
                id="fault-intensity"
                type="range"
                min={INTENSITY_MIN}
                max={INTENSITY_MAX}
                step={INTENSITY_STEP}
                value={intensity}
                onChange={(event) => {
                  const v = Number(event.target.value);
                  setIntensity(Number.isFinite(v) ? v : 1.0);
                }}
                className="flex-1 min-w-0 accent-mcc-info focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              />
              <span className="font-mono text-[12px] text-mcc-dim">{INTENSITY_MIN.toFixed(1)}×–{INTENSITY_MAX.toFixed(1)}×</span>
            </div>
          </div>

          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-2.5">
            {admitsFault('RW2_BEARING_DEGRADATION') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('RW2_BEARING_DEGRADATION', sliderIntensityFor('RW2_BEARING_DEGRADATION'))}
              className="min-w-0 rounded-md p-3 bg-mcc-void/50 hover:bg-mcc-panel2 border border-mcc-line hover:border-mcc-critical/50 text-left transition group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <div className="flex items-center gap-2 text-mcc-text font-semibold">
                <Activity className="w-3.5 h-3.5 text-mcc-critical" />
                <span>ADCS: RW-2 Friction</span>
              </div>
              <p className="text-[13px] leading-snug text-mcc-dim group-hover:text-mcc-text mt-1 break-words">
                Ramps bearing friction to {rw2FrictionCeiling} (saturates ~{rw2FrictionSaturationSec}s)
              </p>
            </button>
          )}

            {admitsFault('BATTERY_CELL2_THERMAL_RUNAWAY') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('BATTERY_CELL2_THERMAL_RUNAWAY', sliderIntensityFor('BATTERY_CELL2_THERMAL_RUNAWAY'))}
              className="min-w-0 rounded-md p-3 bg-mcc-void/50 hover:bg-mcc-panel2 border border-mcc-line hover:border-mcc-critical/50 text-left transition group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <div className="flex items-center gap-2 text-mcc-text font-semibold">
                <Flame className="w-3.5 h-3.5 text-mcc-critical" />
                <span>EPS: Cell #2 Excursion</span>
              </div>
              <p className="text-[13px] leading-snug text-mcc-dim group-hover:text-mcc-text mt-1 break-words">
                Triggers battery short &gt;{EPS_CELL.emergencyTempC}°C
              </p>
            </button>
          )}

            {admitsFault('STAR_TRACKER_LOCK_LOSS') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('STAR_TRACKER_LOCK_LOSS', sliderIntensityFor('STAR_TRACKER_LOCK_LOSS'))}
              className="min-w-0 rounded-md p-3 bg-mcc-void/50 hover:bg-mcc-panel2 border border-mcc-line hover:border-mcc-caution/50 text-left transition group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <div className="flex items-center gap-2 text-mcc-text font-semibold">
                <Radio className="w-3.5 h-3.5 text-mcc-caution" />
                <span>ADCS: ST-1 Lock Loss</span>
              </div>
              <p className="text-[13px] leading-snug text-mcc-dim group-hover:text-mcc-text mt-1 break-words">
                Corrupts star pattern FPGA
              </p>
            </button>
          )}

            {/* G2: the grid used to stop at three faults while the engine grew to
                seven, so PROPULSION / COMMS / POWER-RAIL / SENSOR-RAIL could not be
                injected by hand at all. Each button below is backed by a real engine
                arm and a real recovery command — the FEAT-1 rule that removed the
                payload-overcurrent button still applies: no control that changes no
                physics. Pinned by a test that walks SUPPORTED_FAULT_TYPES. */}
            {admitsFault('PROPULSION_OVERPRESSURE') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('PROPULSION_OVERPRESSURE', sliderIntensityFor('PROPULSION_OVERPRESSURE'))}
              className="min-w-0 rounded-md p-3 bg-mcc-void/50 hover:bg-mcc-panel2 border border-mcc-line hover:border-mcc-critical/50 text-left transition group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <div className="flex items-center gap-2 text-mcc-text font-semibold">
                <Flame className="w-3.5 h-3.5 text-mcc-critical" />
                <span>PROP: Tank Overpressure</span>
              </div>
              <p className="text-[13px] leading-snug text-mcc-dim group-hover:text-mcc-text mt-1 break-words">
                Ramps tank pressure toward burst; vents via PROPULSION_PURGE_VALVE
              </p>
            </button>
          )}

            {admitsFault('COMMS_LINK_LOSS') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('COMMS_LINK_LOSS', sliderIntensityFor('COMMS_LINK_LOSS'))}
              className="min-w-0 rounded-md p-3 bg-mcc-void/50 hover:bg-mcc-panel2 border border-mcc-line hover:border-mcc-caution/50 text-left transition group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <div className="flex items-center gap-2 text-mcc-text font-semibold">
                <Antenna className="w-3.5 h-3.5 text-mcc-caution" />
                <span>TTC: Transponder Power Loss</span>
              </div>
              <p className="text-[13px] leading-snug text-mcc-dim group-hover:text-mcc-text mt-1 break-words">
                TX power collapses; downlink drops during a pass (watch TX POWER)
              </p>
            </button>
          )}

            {admitsFault('POWER_RAIL_FAILURE') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('POWER_RAIL_FAILURE', sliderIntensityFor('POWER_RAIL_FAILURE'))}
              className="min-w-0 rounded-md p-3 bg-mcc-void/50 hover:bg-mcc-panel2 border border-mcc-line hover:border-mcc-critical/50 text-left transition group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <div className="flex items-center gap-2 text-mcc-text font-semibold">
                <Zap className="w-3.5 h-3.5 text-mcc-critical" />
                <span>EPS: Bus Rail Collapse</span>
              </div>
              <p className="text-[13px] leading-snug text-mcc-dim group-hover:text-mcc-text mt-1 break-words">
                Drags the regulated bus below its 24 V redline
              </p>
            </button>
          )}

            {admitsFault('SENSOR_RAIL_DROPOUT') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('SENSOR_RAIL_DROPOUT', sliderIntensityFor('SENSOR_RAIL_DROPOUT'))}
              className="min-w-0 rounded-md p-3 bg-mcc-void/50 hover:bg-mcc-panel2 border border-mcc-line hover:border-mcc-caution/50 text-left transition group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <div className="flex items-center gap-2 text-mcc-text font-semibold">
                <Thermometer className="w-3.5 h-3.5 text-mcc-caution" />
                <span>EPS: Sensor Rail Dead</span>
              </div>
              <p className="text-[13px] leading-snug text-mcc-dim group-hover:text-mcc-text mt-1 break-words">
                Cell-1 thermistor reads open-circuit while the bus stays nominal
              </p>
            </button>
          )}

            {/* FEAT-1: Payload Overcurrent injection removed. The sim has no branch for
                'PAYLOAD_OVERCURRENT' (healthPenaltyForFault → 0), so the button previously
                played a critical alarm while nothing in the physics changed — silent fake.
                UI surface dropped instead of shipping a no-op control. */}
          </div>
        </div>
      </div>
    </div>
  );
};
