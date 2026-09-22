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
import type { TelemetrySnapshot } from '../types/replay';

/** Bounded-precision number → keeps signatures stable against float jitter. */
const n = (v: number | undefined, k = 3): string =>
  v === undefined || !Number.isFinite(v) ? '·' : v.toFixed(k);

// ── F2 (2026-09-19): dev-mode render-backlog starvation fix ────────────────
// Root cause (measured, D01 ticket): twinStore ingests every 10 Hz worker
// snapshot and notifies all useSyncExternalStore subscribers SYNCHRONOUSLY
// on the main thread. In React DEV the per-snapshot render cost can exceed
// the 100 ms tick period, so the ingest→render task queue grows without
// bound (D01's repro: page.evaluate RTT 2 s → 17 s → 52 s and climbing;
// prod per-render cost is several times cheaper, hence dev-only). Because
// renders serialize on the main thread, wall-clock spacing does NOT coalesce
// the backlog — the fix must fold notifications per ANIMATION FRAME: at
// most one React notification pass per subscriber per frame regardless of
// snapshot rate. When the thread saturates, frames drop and pending
// notifications collapse into a single pass reading the LATEST snapshot
// (stale snapshots are redundant by construction — useSyncExternalStore
// re-reads getSnapshot at flush time). Cost: ≤ 1 frame (~16 ms) of render
// latency at 10 Hz; zero steady-state change at ≤ 1 Hz surfaces.
// Scope: ONLY the 10 Hz snapshot channel is coalesced. subscribeScenario /
// subscribeAar are user-event-driven (rare) and stay synchronous so
// click-then-assert flows keep their immediate semantics. twinStore.ts
// itself is untouched (F1 frozen).
/** React's exact useSyncExternalStore subscribe shape. */
type StoreSubscribe = (onStoreChange: () => void) => () => void;

const coalescedCache = new WeakMap<StoreSubscribe, StoreSubscribe>();

/** Stable per-base wrapper folding bursts into one rAF pass per subscriber.
 *  Exported for the F2 regression suite (tests/unit/f2RenderBacklog.test.ts). */
export function frameCoalescedSubscribe(base: StoreSubscribe): StoreSubscribe {
  const cached = coalescedCache.get(base);
  if (cached) return cached;
  const wrapped: StoreSubscribe = (listener) => {
    let rafId: number | null = null;
    const flush = () => {
      rafId = null;
      listener();
    };
    const off = base(() => {
      if (typeof requestAnimationFrame !== 'function') {
        listener(); // non-DOM fallback: synchronous pass-through
        return;
      }
      if (rafId === null) rafId = requestAnimationFrame(flush);
    });
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      off();
    };
  };
  coalescedCache.set(base, wrapped);
  return wrapped;
}

/** The 10 Hz snapshot channel, frame-coalesced (see F2 block above). */
const subscribeTwin: StoreSubscribe = frameCoalescedSubscribe(
  (notify) => twinStore.subscribe(notify),
);

// M5 (audit A04): `cleared` must be part of the fingerprint — the twin
// soft-clears alarms in place, so an id/severity/ack-only signature renders
// cleared alarms as still-active in every consumer until an unrelated change
// happens to bump it.
const alarmsSignature = (alarms: AlarmItem[]): string =>
  alarms.map((a) => `${a.id}:${a.severity}:${a.acknowledged ? 1 : 0}:${a.cleared ? 1 : 0}`).join('|');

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
  // N4 (audit A08): keep the LATEST caller closures in refs. getSnapshot
  // below must be identity-stable (useSyncExternalStore requirement), and
  // the old empty-dep useCallback froze the FIRST render's getSlice/
  // signature — a footgun the moment a caller passes a closure reading
  // props/state. Re-renders are still driven solely by signature changes
  // via the store subscription; refs are refreshed every render before any
  // later getSnapshot call can run, so reading through them is safe and the
  // exhaustive-deps suppression is no longer needed ([] is genuinely
  // complete: the refs never change identity).
  const getSliceRef = useRef(getSlice);
  const signatureRef = useRef(signature);
  getSliceRef.current = getSlice;
  signatureRef.current = signature;
  const getSnapshot = useCallback((): T => {
    const snap = twinStore.getSnapshot();
    const next = getSliceRef.current(snap);
    const sig = signatureRef.current(next, snap);
    const cache = cacheRef.current;
    if (cache && cache.sig === sig) return cache.value;
    cacheRef.current = { value: next, sig };
    return next;
  }, []);
  // F2: frame-coalesced snapshot channel (see F2 block above).
  return useSyncExternalStore(subscribeTwin, getSnapshot, getSnapshot);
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

/** RW-2 live current/temperature (viewer hotspot pin at 0.01 A / 0.1 °C).
 *  AUDIT FIX: the old `?? 24.1` / `?? 'nominal'` fallbacks rendered a
 *  plausible-looking green badge for MISSING data — the console's honesty
 *  contract (channelCatalog / ConsoleLayout NO-DATA path) says absent
 *  telemetry must read NO DATA, never a seed value masquerading as a
 *  measurement. Null now flows to the UI, which owns the honest chip. */
export function useTwinRw2Telemetry(): {
  currentDrawAmps: number | null;
  temperatureC: number | null;
  status: string | null;
} {
  return useTwinSlice(
    (s) => {
      const rw2 = s.state.reactionWheels.find((w) => w.id === 2);
      return {
        currentDrawAmps: rw2?.currentDrawAmps ?? null,
        temperatureC: rw2?.temperatureC ?? null,
        status: rw2?.status ?? null,
      };
    },
    (r) => `${r.status}|${n(r.currentDrawAmps ?? undefined, 2)}|${n(r.temperatureC ?? undefined, 1)}`,
  );
}

/** RW-1 speed/status + battery cell-2 temperature/status + SoC (viewer pins).
 *  Status fields ride along so the UI colours by the FLIGHT SYSTEM's verdict
 *  (engine thresholds) instead of duplicating its own — the old BAT pin had
 *  a local `> 45 °C` red line that contradicted the engine's 35 warn /
 *  55 critical rules. Nulls = NO DATA (see the honesty note above). */
export function useTwinViewerPins(): {
  rw1Rpm: number | null;
  rw1Status: string | null;
  batTempC: number | null;
  batStatus: string | null;
  socPct: number;
} {
  return useTwinSlice(
    (s) => {
      const rw1 = s.state.reactionWheels.find((w) => w.id === 1);
      const cell2 = s.state.battery.cells[1];
      return {
        rw1Rpm: rw1?.speedRpm ?? null,
        rw1Status: rw1?.status ?? null,
        batTempC: cell2?.temperatureC ?? null,
        batStatus: cell2?.status ?? null,
        socPct: s.state.battery.stateOfChargePct,
      };
    },
    (p) => `${p.rw1Status}|${n(p.rw1Rpm ?? undefined, 0)}|${p.batStatus}|${n(p.batTempC ?? undefined, 1)}|${n(p.socPct, 0)}`,
  );
}

/** 1 Hz replay history + playback controls (replay bar). Signature covers the
 *  bar's visible data only — the store version is deliberately excluded so the
 *  bar does not re-render at 10 Hz alongside the physics. M2 (audit A08): a
 *  length-only history key goes stale once the store caps history
 *  (HISTORY_CAP = 120): every new 1 Hz frame evicts one old frame, the length
 *  pins at 120 and the slice (classic-mode telemetryHistory via
 *  useSatelliteState, and anything else on this hook) froze on a stale array.
 *  Keying additionally on the NEWEST frame's timestamp (mirrors
 *  ConsoleLayout's useTwinHistory) keeps the slice live at exactly 1 Hz. */
export function useTwinReplay(): {
  history: TelemetrySnapshot[];
  isLive: boolean;
  playbackIndex: number;
} {
  return useTwinSlice(
    (s) => ({ history: s.history, isLive: s.isLive, playbackIndex: s.playbackIndex }),
    (slice) => {
      const h = slice.history;
      const newest = h.length > 0 ? h[h.length - 1].state.timestamp : 0;
      return `${h.length}|${newest}|${slice.isLive ? 1 : 0}|${slice.playbackIndex}`;
    },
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

/**
 * D-48 (2026-09-22): OWN the twin ticker for a mounted live-data surface, so a
 * view that reads `twinStore.history` keeps the producer alive for exactly as
 * long as it renders.
 *
 * D-54 correction (Wave 43): the original text here claimed the ticker "was
 * started exclusively by `useSatelliteState()`, the DOCKED console hook", so the
 * windowed view ingested nothing. That is not what the tree says — `App.tsx` has
 * called `useSatelliteState()` at its top level, in every view mode, since the
 * first commit. Measured with `tests/e2e/strip-motion.spec.ts`: commenting this
 * hook out of `WindowManagerShell` leaves the windowed strips' write-heads
 * travelling, while commenting out BOTH producers starves the panel. So this
 * hook is an explicit ownership statement, not the thing that ended D-48.
 *
 * The store's ticker is ref-counted (same contract `useSatelliteState` relies
 * on), so docking + windowed mounting coexist with exactly one transport
 * interval, and StrictMode double-mount is safe: each start is balanced by the
 * cleanup's stop.
 */
export function useTwinTicker(): void {
  useEffect(() => {
    twinStore.startTicker();
    return () => twinStore.stopTicker();
  }, []);
}
