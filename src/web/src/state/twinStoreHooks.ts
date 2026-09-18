/**
 * ENH-01 (2026-09-09): slice-subscription hooks over `twinStore`.
 *
 * `useSyncExternalStore` requires a **referentially stable** getSnapshot result
 * between store changes — returning a fresh selector result every call would
 * loop. We therefore cache each subscription's last value and only produce a
 * new one when the data it renders actually changed, compared via a
 * **signature** (a cheap string fingerprint of the relevant fields). Signature
 * comparisons use bounded decimal formatting (`.toFixed(k)`) so sub-resolution
 * jitter does not spuriously re-render; object-ish fields fall back to
 * identity when a stable string form is impractical (documented per hook).
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { twinStore, type TwinSnapshot } from './twinStore';
import type { SatelliteState, AlarmItem, FDIRScenario, AARRecord } from '../types/satellite';
import type { TelemetrySnapshot } from '../components/replay/TelemetryReplayBar';

/** Bounded-precision number → keeps signatures stable against float jitter. */
const n = (v: number | undefined, k = 3): string =>
  v === undefined || !Number.isFinite(v) ? '·' : v.toFixed(k);

const alarmsSignature = (alarms: AlarmItem[]): string =>
  alarms.map((a) => `${a.id}:${a.severity}:${a.acknowledged ? 1 : 0}`).join('|');

/**
 * Core slice hook. `getSlice` extracts the rendered value from the snapshot;
 * `signature` fingerprints exactly the fields the component renders. The
 * cached value is returned unchanged (stable identity) until the signature
 * differs. Selector may return `undefined` transiently (e.g. seeking to an
 * empty history slot) — the hook then re-extracts from the new snapshot.
 */
export function useTwinSlice<T>(
  getSlice: (snap: TwinSnapshot) => T,
  signature: (slice: T, snap: TwinSnapshot) => string,
): T {
  const cacheRef = useRef<{ value: T; sig: string } | null>(null);
  const getSnapshot = useCallback((): T => {
    const snap = twinStore.getSnapshot();
    const next = getSlice(snap);
    const sig = signature(next, snap);
    const cache = cacheRef.current;
    if (cache && cache.sig === sig) return cache.value;
    cacheRef.current = { value: next, sig };
    return next;
    // getSlice/signature are recreated per render by callers; they close over
    // nothing that changes subscription identity, so they are safe to omit:
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return useSyncExternalStore(twinStore.subscribe, getSnapshot, getSnapshot);
}

/** Full state object — for components that legitimately re-render per tick
 *  (rare; prefer a narrower slice). Signature includes the store version. */
export function useTwinState(): SatelliteState {
  return useTwinSlice(
    (s) => s.state,
    (_slice, snap) => `v${snap.version}`,
  );
}

/** Alarm list — re-renders only when an alarm is raised, acked or cleared. */
export function useTwinAlarms(): AlarmItem[] {
  return useTwinSlice(
    (s) => s.alarms,
    (slice) => alarmsSignature(slice),
  );
}

/** Attitude slice (HUD readouts): roll/pitch/yaw/mode at 0.01° resolution. */
export function useTwinAttitude(): SatelliteState['attitude'] {
  return useTwinSlice(
    (s) => s.state.attitude,
    (a) => `${n(a.rollDeg, 2)}|${n(a.pitchDeg, 2)}|${n(a.yawDeg, 2)}|${a.mode}`,
  );
}

/** Power slice: bus voltage, SoC, total current, battery status. */
export function useTwinPower(): Pick<SatelliteState['battery'], 'busVoltageV' | 'stateOfChargePct' | 'totalCurrentAmps' | 'status'> {
  return useTwinSlice(
    (s) => ({
      busVoltageV: s.state.battery.busVoltageV,
      stateOfChargePct: s.state.battery.stateOfChargePct,
      totalCurrentAmps: s.state.battery.totalCurrentAmps,
      status: s.state.battery.status,
    }),
    (p) => `${n(p.busVoltageV, 2)}|${n(p.stateOfChargePct, 1)}|${n(p.totalCurrentAmps, 3)}|${p.status}`,
  );
}

/** Global health / active alarm count (BUS INTEGRITY badge etc.). */
export function useTwinHealth(): { globalHealth: number; activeAlarmsCount: number; inEclipse: boolean } {
  return useTwinSlice(
    (s) => ({
      globalHealth: s.state.globalHealth,
      activeAlarmsCount: s.state.activeAlarmsCount,
      inEclipse: s.state.inEclipse,
    }),
    (h) => `${n(h.globalHealth, 1)}|${h.activeAlarmsCount}|${h.inEclipse ? 1 : 0}`,
  );
}

/** Mission clock + orbit position at 1 s / 0.001° resolution. */
export function useTwinMissionClock(): { missionTimeSeconds: number; altitudeKm: number; latitudeDeg: number; longitudeDeg: number } {
  return useTwinSlice(
    (s) => ({
      missionTimeSeconds: s.state.missionTimeSeconds,
      altitudeKm: s.state.altitudeKm,
      latitudeDeg: s.state.latitudeDeg,
      longitudeDeg: s.state.longitudeDeg,
    }),
    (m) => `${n(m.missionTimeSeconds, 1)}|${n(m.altitudeKm, 1)}|${n(m.latitudeDeg, 3)}|${n(m.longitudeDeg, 3)}`,
  );
}

/** Reaction wheels slice (status pills, viewer toolbar). */
export function useTwinReactionWheels(): SatelliteState['reactionWheels'] {
  return useTwinSlice(
    (s) => s.state.reactionWheels,
    (rws) => rws.map((w) => `${w.id}:${w.status}:${w.isActive ? 1 : 0}:${n(w.speedRpm, 0)}`).join('|'),
  );
}

/** Model-static slice for the 3D viewer: everything the canvas subtree needs
 *  that only changes on a spacecraft-model switch or an eclipse transition —
 *  NOT per-tick data (the canvas loop reads `useTwinStateRef` for that).
 *  Subscribing the viewer to THIS (instead of the full state) is what takes
 *  the whole canvas from 10 re-renders/s to ~2 per orbit. */
export interface TwinOrbitStatic {
  inEclipse: boolean;
  orbitalPeriodMin: number;
  altitudeKm: number;
  inclinationDeg: number;
  modelId: string;
  modelName: string;
  modelCategory: string;
  busType: string;
}
export function useTwinOrbitStatic(): TwinOrbitStatic {
  return useTwinSlice(
    (s) => ({
      inEclipse: s.state.inEclipse,
      orbitalPeriodMin: s.state.orbitalPeriodMin,
      altitudeKm: s.state.altitudeKm,
      inclinationDeg: s.state.inclinationDeg,
      modelId: s.state.spacecraftModel.id,
      modelName: s.state.spacecraftModel.name,
      modelCategory: s.state.spacecraftModel.category,
      busType: s.state.spacecraftModel.busType,
    }),
    (o) => `${o.inEclipse ? 1 : 0}|${n(o.orbitalPeriodMin, 2)}|${n(o.altitudeKm, 1)}|${n(o.inclinationDeg, 2)}|${o.modelId}|${o.busType}`,
  );
}

/** RW-2 live current/temperature (viewer hotspot pin at 0.01 A / 0.1 °C). */
export function useTwinRw2Telemetry(): { currentDrawAmps: number; temperatureC: number; status: string } {
  return useTwinSlice(
    (s) => {
      const rw2 = s.state.reactionWheels.find((w) => w.id === 2);
      return {
        currentDrawAmps: rw2?.currentDrawAmps ?? 0,
        temperatureC: rw2?.temperatureC ?? 24.1,
        status: rw2?.status ?? 'nominal',
      };
    },
    (r) => `${r.status}|${n(r.currentDrawAmps, 2)}|${n(r.temperatureC, 1)}`,
  );
}

/** RW-1 speed RPM + battery cell-2 temperature / SoC (viewer pins/badges). */
export function useTwinViewerPins(): { rw1Rpm: number; batTempC: number; socPct: number } {
  return useTwinSlice(
    (s) => {
      const rw1 = s.state.reactionWheels.find((w) => w.id === 1);
      return {
        rw1Rpm: rw1?.speedRpm ?? 0,
        batTempC: s.state.battery.cells[1]?.temperatureC ?? 21.8,
        socPct: s.state.battery.stateOfChargePct,
      };
    },
    (p) => `${n(p.rw1Rpm, 0)}|${n(p.batTempC, 1)}|${n(p.socPct, 0)}`,
  );
}

/** 1 Hz replay history + playback controls (replay bar). Signature covers the
 *  bar's visible data only — a 1 Hz history sample bumps `history.length`; the
 *  store version is deliberately excluded so the bar does not re-render at
 *  10 Hz alongside the physics. */
export function useTwinReplay(): {
  history: TelemetrySnapshot[];
  isLive: boolean;
  playbackIndex: number;
} {
  return useTwinSlice(
    (s) => ({ history: s.history, isLive: s.isLive, playbackIndex: s.playbackIndex }),
    (slice) => `${slice.history.length}|${slice.isLive ? 1 : 0}|${slice.playbackIndex}`,
  );
}

// ── scenario / AAR surfaces (own listener sets; mutations are rare) ────────

export function useTwinScenario(): {
  scenarioList: FDIRScenario[];
  activeScenario: FDIRScenario;
  scenarioRunId: number;
} {
  const cacheRef = useRef<{ value: { scenarioList: FDIRScenario[]; activeScenario: FDIRScenario; scenarioRunId: number }; sig: string } | null>(null);
  const getSnapshot = useCallback(() => {
    const next = {
      scenarioList: twinStore.getScenarioList(),
      activeScenario: twinStore.getActiveScenario(),
      scenarioRunId: twinStore.getScenarioRunId(),
    };
    const sig = `${next.scenarioList.length}|${next.activeScenario.id}|${next.scenarioRunId}`;
    const cache = cacheRef.current;
    if (cache && cache.sig === sig) return cache.value;
    cacheRef.current = { value: next, sig };
    return next;
  }, []);
  return useSyncExternalStore(twinStore.subscribeScenario, getSnapshot, getSnapshot);
}

export function useTwinAarRecord(): AARRecord | null {
  const cacheRef = useRef<{ value: AARRecord | null; sig: string } | null>(null);
  const getSnapshot = useCallback(() => {
    const value = twinStore.getAarRecord();
    const sig = value === null ? 'null' : `set:${value.scenarioId}:${value.endTime}`;
    const cache = cacheRef.current;
    if (cache && cache.sig === sig) return cache.value;
    cacheRef.current = { value, sig };
    return value;
  }, []);
  return useSyncExternalStore(twinStore.subscribeAar, getSnapshot, getSnapshot);
}

/**
 * Non-reactive twin access for event handlers and `useFrame` readers: returns
 * a *ref that always points at the latest snapshot state* WITHOUT re-rendering
 * the component. This is the zero-re-render path for the 3D viewer — the
 * per-frame loop reads `ref.current` (already the pattern inside
 * SatelliteModel/OrbitalMotionRig), so canvas rendering no longer depends on
 * React renders at all.
 */
export function useTwinStateRef(): React.MutableRefObject<SatelliteState> {
  const ref = useRef<SatelliteState>(twinStore.getSnapshot().state);
  useEffect(() => {
    // Keep the ref fresh WITHOUT re-rendering: a plain store subscription that
    // mutates the ref. StrictMode double-mount just adds a second transient
    // subscription; both clean up correctly.
    ref.current = twinStore.getSnapshot().state;
    return twinStore.subscribe((snap) => {
      ref.current = snap.state;
    });
  }, []);
  return ref;
}
