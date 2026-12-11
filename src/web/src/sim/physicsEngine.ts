import {
  SatelliteState, AlarmItem, GroundStation, InjectParams, SpacecraftModel, SpaceWeatherState, SubsystemType
} from '../types/satellite';
import { SPACECRAFT_MODELS } from './spacecraftModels';
import { audioManager } from '../utils/audioManager';
import { liveTelemetryService } from '../services/liveTelemetryService';
import { OrbitPropagator } from './orbitPropagator';
import { buildInitialGroundStations, NOMINAL_PASS_DURATION_S } from './groundStationSeed';
// W58 (ARCH-07): the WebGPU physics module was removed — computeOrbitsBatch was a no-op,
// computeThermal had no caller and webgpuReady was never read; every twin construction
// paid a navigator.gpu init attempt (and its console noise) for nothing. JS propagation
// below is the only physics path.
// Architecture pass: the predictPasses/PlannerStation import was dead too (passes are
// computed inline in update() — the planner is only used by the campaign runner).
// A06 MAJOR-2: shared circular-orbit lat model (utils/groundTrack imports nothing from sim/ — no cycle).
import { groundTrackLatitudeDeg } from '../utils/groundTrack';
import { EARTH_RADIUS_KM, lookAngles } from '../utils/orbitalGeometry';
import { dayOfYear, solarBetaRad } from '../utils/sunGeometry';
import { FOD_THRESHOLDS, isFodAdcsWarning, isFodBatteryEmergency, isFodBatteryWarning } from '@shared/fodThresholds';

// WEB-B23: canonical FDIR warn/crit thresholds — single source of truth for the physics
// engine, the FOD rulebook and the saraswati telemetry tool output (which previously
// drifted: physics used 0.65 crit, the tool/rulebook said 0.85). Frozen so no consumer
// can mutate the values. The fault handlers below keep their historical limits until a
// dedicated re-wire; new code must import from here.
export const THRESHOLDS = Object.freeze({
  // DETERMINISM-1: warnConsecutiveFrames is the FOD persistence window — the engine
  // gate on the RW-2 current warning, so it travels with the other RW-2 thresholds.
  rw2Current: Object.freeze({
    warnAmps: 0.55,
    critAmps: 0.85,
    warnConsecutiveFrames: FOD_THRESHOLDS.adcs.rwCurrent.warningConsecutiveFrames,
  }),
  rw2Temp: Object.freeze({ critC: 45 }),
  // FOD-1 / DETERMINISM-1: the EPS emergency tier is a CONJUNCTION (temperature AND
  // low voltage — see isFodBatteryEmergency), so the threshold object publishes both
  // halves or callers cannot reproduce the engine's gate.
  batteryCell2Temp: Object.freeze({
    emergencyTempC: FOD_THRESHOLDS.eps.batteryCell.emergencyTempC,
    emergencyVoltageV: FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV,
  }),
  // FOD rulebook publishes a propulsion WARNING tier only (tankPressure.warningBar);
  // there is no authored critical pressure, so this object deliberately exposes no
  // critBar key and the engine has no emergency branch to raise.
  tankPressure: Object.freeze({ warnBar: FOD_THRESHOLDS.propulsion.tankPressure.warningBar }),
} as const);

// WEB-B2: recovery-tail tuning — after a fault is cleared (or the spare wheel switch
// runs), degraded telemetry decays exponentially toward nominal and snaps to the exact
// nominal value at the end of the tail, so readings never freeze at faulted levels.
const RECOVERY_TAIL_TAU_SEC = 2.5;
const RECOVERY_TAIL_DURATION_SEC = 10;
/** T2-2: every recovery-tail slot the engine knows. The TWO paths that schedule
 *  tails — `scheduleRecoveryTailForFault` on a clear and
 *  `synthesizeTailsForDegradedState` on a checkpoint restore — both go through
 *  the ONE factory `buildRecoveryTail(key)`, so the tail set and their behaviour
 *  cannot drift apart again (the restore path used to synthesize only 4 of the 7
 *  fault tails plus neither switch transient). */
type RecoveryTailKey =
  | 'rw2_recovery'
  | 'cell2_recovery'
  | 'prop_recovery'
  | 'st_recovery'
  | 'comms_recovery'
  | 'bus_recovery'
  | 'sensor_recovery'
  | 'rw4_spinup';
type RecoveryTail = (dtSeconds: number) => boolean;
/** Nominal ST-1 star count — the getInitialNominalState seed. The
 *  star-tracker recovery tail's target, matching how the other tails decay to
 *  their seed nominal (friction 0.011, cell-2 temp 24.5, …). The distinct 16 the
 *  ADCS_RESET_STAR_TRACKER command restores is a *command* outcome (a watchdog
 *  reset regains a slightly degraded lock), not the pristine nominal a generic
 *  clear restores — so the tail deliberately targets the seed, not 16. */
const STAR_TRACKER_NOMINAL_STARS = 18;

// WEB-B20: battery power-balance constants — ONE coherent topology (documented in the
// section-4 comment of update()): FOUR PARALLEL cell strings feeding a regulated 28 V
// bus. All power math is LOAD-SIDE in watts; every derived quantity uses exactly one
// voltage:
//   totalCurrentAmps      = loadDemandWatts / busVoltageV      (28 V bus equation)
//   per-cell currentDraw  = totalCurrentAmps / active strings  (≈0.93 A each)
//   SOC integrates netPowerWatts against Wh at the NOMINAL 4-string pack voltage (14.8 V).
// T2-5: totalVoltageV (the ≈16.5 V cell-voltage sum) is display telemetry, NOT a series
// stack — the cells share the bus current, they do not stack their 4.1 V across it, so
// totalVoltageV × totalCurrentAmps is not the pack power. The power identity is
// busVoltageV × totalCurrentAmps = loadDemandWatts (61.5 W vs 105 W if read the series way).
export const ORBITDECK_BASE_LOAD_W = 105;   // housekeeping + ADCS + comms bus demand (W)
const ORBITDECK_SHED_SAVINGS_W = 30;        // payload share dropped by emergency shedding (W)
const ORBITDECK_PACK_NOMINAL_V = 14.8;      // nominal pack voltage, 4 parallel strings (Wh math only)
const ORBITDECK_NOMINAL_CELL_DRAW_A = 0.93; // ≈ 105 W / 28.12 V bus / 4 active strings

// Invalid orbital periods must not reach the fallback's divisions or phase calculation.
// Values below a minute are inconsistent with an Earth-orbiting spacecraft and are the
// common failure case (e.g. a zero/default-missing field); valid high-orbit periods remain
// untouched. Non-finite values are also rejected. This is a fallback-only safety guard;
// TLE propagation remains authoritative for valid element sets.
const DEFAULT_ORBITAL_PERIOD_MIN = 95.2;
const MIN_ORBITAL_PERIOD_MIN = 1;
const MAX_UPDATE_DT_SECONDS = 10;

function normalizeOrbitalPeriodMin(value: number): number {
  return Number.isFinite(value) && value >= MIN_ORBITAL_PERIOD_MIN
    ? value
    : DEFAULT_ORBITAL_PERIOD_MIN;
}

// ADCS attitude propagation helpers (section 3c of update()).
/** Wrap a signed angle into (-180, +180]. */
const wrap180 = (deg: number): number => ((deg % 360) + 540) % 360 - 180;
/** Commissioning pointing seed [roll, pitch, yaw]° — the point-hold modes
 *  steer back to these angles (matches getInitialNominalState's seed). */
const ATT_NOMINAL_DEG: readonly [number, number, number] = [0.08, -0.04, 0.15];
/** T2-B1 sampled-target offsets [roll, pitch, yaw]° from the commissioning
 *  seed: the sun- and target-tracking laws hold these distinct fixed points
 *  (reduced geometry — a sun/target vector would need ephemeris the twin does
 *  not carry; the minimum honest form is a separate hold target per mode). */
const ATT_SUN_OFFSET_DEG: readonly [number, number, number] = [8.0, -6.0, 20.0];
const ATT_TARGET_OFFSET_DEG: readonly [number, number, number] = [-12.0, 10.0, -24.0];

/** A usable GOES X-ray reading, in the shape the state consumes. */
type LiveXray = {
  fluxClass: SatelliteState['spaceWeather']['solarXrayFlux'];
  fluxMagnitude: number;
};

/**
 * LANE-4 (web-spaceweather): how long a successfully-captured live feed may
 * keep repainting into `state.spaceWeather` after the upstream stops answering.
 *
 * Matches `CACHED_VALUE_TTL_MS` in liveTelemetryService and the `kp`/`xray`
 * windows in the server's `FRESH_WINDOWS_MS` — all three describe the same
 * NOAA product, so the engine expires on the same clock the service and the
 * gateway already use rather than inventing a fourth one.
 */
export const LIVE_FEED_TTL_MS = 10 * 60_000;

/**
 * A parsed live space-weather feed: usable numbers, or explicitly no data.
 *
 * The `*Stale` / `*AgeMs` pair rides along with the values on purpose. The
 * server attaches them per feed (`withFreshness()` in liveStreams.ts) and the
 * engine is the layer that repaints a cached value into the twin every tick, so
 * this is the last place the age can still be attached before it is lost. The
 * direct-NOAA fallback below fetches live and therefore reports fresh, which is
 * what actually happened.
 */
interface LiveSpaceWeather {
  kp: number | null;
  xray: LiveXray | null;
  kpStale?: boolean;
  kpAgeMs?: number;
  xrayStale?: boolean;
  xrayAgeMs?: number;
}

const FLUX_CLASSES: readonly string[] = ['A', 'B', 'C', 'M', 'X'];

/**
 * D-09: this payload used to be CAST (`res.json() as { kpIndex: number | null … }`),
 * so a 200-OK `{}` sailed through the `!== null` checks and two writes later the
 * twin was integrating `undefined` as `state.spaceWeather.kpIndex` — NaN into the
 * aurora and atmospheric-density consumers. Every field is now checked for type,
 * finiteness and range, and anything that fails is reported as NO DATA, which is
 * the one value the callers already treat as "keep the synthetic twin". Kp is a
 * 0–9 index; the flux class is one of five letters; magnitude is a non-negative
 * W/m² reading. Exported so the payload contract is testable without driving a
 * fetch through a live twin (the same move D-42 made for the LOS pathfinder).
 */
export function parseLiveSpaceWeather(raw: unknown): LiveSpaceWeather {
  const o: Record<string, unknown> =
    typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const kp =
    typeof o.kpIndex === 'number' && Number.isFinite(o.kpIndex) &&
    o.kpIndex >= 0 && o.kpIndex <= 9
      ? o.kpIndex
      : null;
  const x: Record<string, unknown> | null =
    typeof o.xray === 'object' && o.xray !== null
      ? (o.xray as Record<string, unknown>)
      : null;
  const fluxClass =
    x !== null && typeof x.fluxClass === 'string' && FLUX_CLASSES.includes(x.fluxClass)
      ? (x.fluxClass as LiveXray['fluxClass'])
      : null;
  const fluxMagnitude =
    x !== null && typeof x.fluxMagnitude === 'number' &&
    Number.isFinite(x.fluxMagnitude) && x.fluxMagnitude >= 0
      ? x.fluxMagnitude
      : null;
  return {
    kp,
    xray: fluxClass !== null && fluxMagnitude !== null ? { fluxClass, fluxMagnitude } : null,
    // LANE-4 defect 2: the gateway now passes per-feed freshness through
    // instead of re-stamping a fresh `fetchedAt` on every response, so read it
    // here. Same fail-closed discipline as the numeric fields above.
    //
    // `undefined` (not `null`) means "this payload said nothing about the age".
    // A gateway that predates the pass-through simply omits the fields, and
    // inventing a `0` would render an unknown-age feed as brand new — the exact
    // lie LANE-4 removes. Absent keys are also invisible to `toEqual`, so the
    // parser's existing contract is unchanged for payloads without freshness.
    kpStale: typeof o.kpStale === 'boolean' ? o.kpStale : undefined,
    kpAgeMs: typeof o.kpAgeMs === 'number' && Number.isFinite(o.kpAgeMs) ? o.kpAgeMs : undefined,
    xrayStale: typeof o.xrayStale === 'boolean' ? o.xrayStale : undefined,
    xrayAgeMs: typeof o.xrayAgeMs === 'number' && Number.isFinite(o.xrayAgeMs) ? o.xrayAgeMs : undefined,
  };
}

export class SatelliteDigitalTwin {
  private state: SatelliteState;
  private alarms: AlarmItem[] = [];
  // A4 (engine-clear ticket, 2026-12-10): fault → alarm ids raised by that
  // fault's FDIR arm via triggerAlarmIfNotExists below. clearFault /
  // clearAllFaults set `cleared = true` on exactly these ids (cleared ONLY —
  // `acknowledged` is never forced; panel/history already handle a CLEAR with
  // no prior ACK). The faultless addAlarm event alarms (ADCS_SWITCH_WHEEL_SPARE
  // confirmations, ids `alarm_<n>_<seq>`, raised at :932-933) are deliberately
  // NOT in this map and NEVER auto-clear: they record operator actions, not
  // fault symptoms, so no fault recovery can retract them — the operator
  // acknowledges them like any other event alarm.
  private static readonly FAULT_ALARM_IDS: Readonly<Record<string, readonly string[]>> = {
    RW2_BEARING_DEGRADATION: ['adcs_rw2_warn', 'adcs_rw2_critical'],
    BATTERY_CELL2_THERMAL_RUNAWAY: ['bat_cell2_warn', 'bat_cell2_critical'],
    STAR_TRACKER_LOCK_LOSS: ['st1_loss'],
    PROPULSION_OVERPRESSURE: ['prop_overpressure_warn'],
    COMMS_LINK_LOSS: ['comms_link_critical'],
    POWER_RAIL_FAILURE: ['eps_bus_undervoltage'],
    SENSOR_RAIL_DROPOUT: ['eps_sensor_rail_dropout'],
  };
  private activeFaults: Map<string, { type: string; intensity: number; params: InjectParams; startTime: number; startMissionTime: number }> = new Map();
  private missionStartTime: number;
  // I2/I16: SGP4 propagator per spacecraft model; null means use fallback sine
  private orbitPropagator: OrbitPropagator | null = null;
  // I9/I10: cached live external data (updated via external 30s poll, not hot loop)
  private cachedLiveKp: number | null = null;
  private cachedLiveXray: LiveXray | null = null;
  // LANE-4 (web-spaceweather) defect 1: WHEN each cached value was captured.
  //
  // These two fields are the whole fix. `cachedLiveKp`/`cachedLiveXray` are
  // repainted into `state.spaceWeather` on every 10 Hz tick from two places
  // (the poll and `update()`), so a value captured once lived forever: the
  // moment the upstream died, the HUD showed a frozen Kp that was
  // indistinguishable from a quiet Sun, indefinitely.
  //
  // Deliberately wall-clock (`Date.now()`), NOT the mission clock: this is
  // about how long a network reading has been cached, which is independent of
  // scenario time. The alternative — reading mission time — would make a
  // determinism-locked replay (pinned epoch, `enableLiveFeeds: false`) expire
  // differently on every run and break the replay hashes.
  private cachedLiveKpSetAtMs = 0;
  private cachedLiveXraySetAtMs = 0;
  // The gateway's own verdict on this feed, from `withFreshness()`. The TTL
  // above can only catch a feed that stopped being re-captured; this catches
  // one the gateway is still serving past its freshness window (e.g. the 4 s
  // /api/spaceweather response succeeded but was already stale underneath).
  private cachedLiveKpServerStale = false;
  private cachedLiveXrayServerStale = false;
  private livePollTimer: ReturnType<typeof setInterval> | null = null;
  // H-2 fix: latched load-shedding state — EPS_ENABLE_EMERGENCY_SHEDDING must persist across ticks
  private loadSheddingActive = false;
  // Monotonic sequence counter for 100% deterministic alarm IDs across replays
  private alarmSequenceId: number = 0;
  // Accumulated propellant pressure vented via purge commands (bars)
  private propulsionPurgeReliefBar: number = 0;
  // L-7 fix: stale health penalty for cleared faults. When a fault is cleared, the
  // health-penalty it contributed is moved here and decays over ~20s so the global health
  // gauge recovers gradually instead of snapping to 100.
  private staleHealthPenalty = 0;
  // T2-3: the health penalty EACH active fault contributed on the PREVIOUS tick, keyed
  // by fault type — written fresh every update() from the tier each arm actually
  // reached (warning vs critical), read by clearFault/clearAllFaults to snapshot what
  // the run was really paying. Charging the type MAXIMUM on clear (the old
  // healthPenaltyForFault constants) made a warn-only RW-2 clear read 35 points WORSE
  // than the fault it recovered from, and a two-fault clearAll floor the gauge at 5.
  private faultPaidHealthPenalty: Map<string, number> = new Map();
  // DETERMINISM-1: FOD persistence window for the RW-2 current warning — the count
  // of CONSECUTIVE frames RW-2 has been above the warning current. Checkpointed so a
  // restored twin does not have to re-accumulate the window before the warning latches.
  private rw2CurrentWarningFrames = 0;
  // DETERMINISM-1: monotonic tick counter. The per-call noise is seeded from the
  // mission clock, but the tick count is the coarse replay position a failover twin
  // needs to resume the same stream rather than restarting it at zero.
  private tickIndex = 0;
  // WEB-B2: pending telemetry recovery tails (key → apply(dt) returning true when settled).
  // Each tail is a deterministic function of state+dt (no RNG, no wall clock) so the
  // Mulberry32 replay contract holds. Driven from update() before the fault handlers.
  private recoveryTails: Map<string, (dtSeconds: number) => boolean> = new Map();
  // ADV-01: headless instances (branch simulations) run silent — cues from a
  // what-if twin must never sound over the live console, and the flag is
  // twin-scoped so even a main-thread branch run cannot mute live alarms.
  public silent: boolean = false;
  constructor(
    initialModel?: SpacecraftModel,
    // W51 determinism option: pin the mission epoch so replays are wall-clock-independent
    // (eclipse geometry and SGP4 ground tracks derive from missionStartTime + Date.now()
    // otherwise — two runs at different times of day diverge). Production callers omit it;
    // the determinism certificate and replay verification pass it explicitly.
    options?: { missionStartMs?: number; enableLiveFeeds?: boolean }
  ) {
    this.missionStartTime = options?.missionStartMs ?? Date.now();
    const model = initialModel || SPACECRAFT_MODELS[0];
    this.state = this.getInitialNominalState(model);
    this.initPropagatorForModel(model);
    // P1-11: Quarantines live network polling during scripted determinism replays or when disabled
    const shouldPoll = options?.enableLiveFeeds ?? (options?.missionStartMs === undefined);
    if (shouldPoll) {
      this.startLiveFeedPolling();
    }
  }

  private initPropagatorForModel(model: SpacecraftModel) {
    if (model.tleLine1 && model.tleLine2) {
      try {
        this.orbitPropagator = new OrbitPropagator(model.tleLine1, model.tleLine2);
      } catch (e) {
        // AUDIT P2: the empty catch nulled the propagator on ANY construction
        // throw (a malformed element pair whose twoline2satrec throws rather
        // than returning non-finite fields, an out-of-memory during satrec
        // setup, etc.) and the twin silently ran the sine fallback for the
        // rest of the session. OrbitPropagator's own `setTle` already warns
        // once for the non-finite-field shape; this covers the throwing shape,
        // which is otherwise indistinguishable from "model has no TLE".
        console.warn(
          `[OrbitDeck] physicsEngine: OrbitPropagator construction failed for ${model.id} ` +
            `(${(e as Error)?.message ?? String(e)}) — falling back to the sine ground-track model.`,
        );
        this.orbitPropagator = null;
      }
    } else {
      this.orbitPropagator = null;
    }
  }

  /**
   * LANE-4 (web-spaceweather) defect 1: the ONE place a cached live reading is
   * allowed to paint itself into `state.spaceWeather`.
   *
   * Both the 30 s poll and the 10 Hz `update()` used to do this inline, and
   * neither checked age — so a cached value never stopped painting. Two gates
   * now apply, and a value must pass BOTH:
   *
   *   1. LOCAL TTL — `Date.now() - cachedLive*SetAtMs < LIVE_FEED_TTL_MS`.
   *      Catches the feed that simply stopped updating.
   *   2. SERVER VERDICT — the gateway's `withFreshness()` `stale` flag, latched
   *      at capture. Catches the feed the gateway is still serving past its own
   *      window: the poll succeeds (HTTP 200) while the value underneath is old.
   *      Without this a fresh response over a stale cache would look healthy.
   *
   * When a feed fails a gate the VALUE IS LEFT ALONE — the last reading stays on
   * screen — but `spaceWeather.*FeedStale` flips to true so the UI can say so.
   * Blanking the number instead would be worse: an operator would read a missing
   * Kp as "no geomagnetic activity", which is a different and equally wrong
   * conclusion than a stale one. Age is published on every pass, including the
   * fresh case, so a consumer never has to infer it.
   */
  private applyCachedLiveWeather(now: number = Date.now()): void {
    const sw = this.state.spaceWeather;
    if (this.cachedLiveKp !== null) {
      const ageMs = Math.max(0, now - this.cachedLiveKpSetAtMs);
      const stale = this.cachedLiveKpServerStale || ageMs >= LIVE_FEED_TTL_MS;
      if (!stale) sw.kpIndex = this.cachedLiveKp;
      sw.kpFeedAgeMs = ageMs;
      sw.kpFeedStale = stale;
    }
    if (this.cachedLiveXray !== null) {
      const ageMs = Math.max(0, now - this.cachedLiveXraySetAtMs);
      const stale = this.cachedLiveXrayServerStale || ageMs >= LIVE_FEED_TTL_MS;
      if (!stale) {
        sw.solarXrayFlux = this.cachedLiveXray.fluxClass;
        sw.solarXrayMagnitude = this.cachedLiveXray.fluxMagnitude;
      }
      sw.xrayFeedAgeMs = ageMs;
      sw.xrayFeedStale = stale;
    }
  }

  // I9/I10: Poll external feeds on 30s cadence via backend proxy preferred; not in 10 Hz hot loop
  private async pollLiveExternalFeeds() {
    try {
      // Prefer backend proxy /api/spaceweather (avoids CORS); fallback to direct NOAA
      const proxyKp = await this.fetchViaProxyOrDirect();
      if (proxyKp.kp !== null) {
        this.cachedLiveKp = proxyKp.kp;
        // LANE-4: re-stamp on every poll that actually returns a reading.
        //
        // Deliberately NOT "only when the value differs". A stable Kp is not a
        // stale Kp: the real feed sits at one value for hours at a time, and
        // stamping only on change would expire a perfectly healthy feed. The
        // danger LANE-4 has to catch is the opposite case — the gateway serving
        // a dead cache — and that is gate 2 below, the gateway's own `stale`
        // verdict. This local TTL's job is narrower: catch a feed whose polls
        // stop returning anything at all.
        this.cachedLiveKpSetAtMs = Date.now();
        this.cachedLiveKpServerStale = proxyKp.kpStale ?? false;
      }
      if (proxyKp.xray !== null) {
        this.cachedLiveXray = proxyKp.xray;
        this.cachedLiveXraySetAtMs = Date.now();
        this.cachedLiveXrayServerStale = proxyKp.xrayStale ?? false;
      }
      this.applyCachedLiveWeather();
      // I9: ISS proxy conflates altitude — only update lat/lng if altitude within LEO bounds for this bus
      const liveCoords = await liveTelemetryService.fetchLiveSatelliteCoordinates();
      if (liveCoords !== null) {
        const modelAlt = this.state.spacecraftModel.orbitAltitudeKm;
        // Only accept ISS as lat/lng proxy if delta-alt < 150km (prevents 520km bus jumping to 420km ISS)
        if (Math.abs(liveCoords.altKm - modelAlt) < 150) {
          // Use SGP4 if available; otherwise accept lat/lng but keep model alt/vel authoritative
          if (!this.orbitPropagator) {
            this.state.latitudeDeg = liveCoords.lat;
            this.state.longitudeDeg = (liveCoords.lng + 360) % 360;
          }
        }
      }
    } catch { /* graceful degrade to synthetic twin */ }
  }

  private async fetchViaProxyOrDirect(): Promise<LiveSpaceWeather> {
    // Try backend proxy first (avoids CORS, respects rate limits)
    try {
      const res = await fetch('/api/spaceweather', { signal: AbortSignal.timeout(4000) });
      if (res.ok) return parseLiveSpaceWeather(await res.json());
    } catch { /* fall through to direct */ }
    // Direct fallback (I9: with timeout semantics handled in liveTelemetryService which rate-limits 30s)
    const [kp, xray] = await Promise.all([
      liveTelemetryService.fetchRealKpIndex(),
      liveTelemetryService.fetchRealXrayFlux(),
    ]);
    // LANE-4: this leg talks to NOAA directly, so anything it returns is
    // genuinely fresh — say so explicitly rather than leaving the fields
    // undefined, so a UI reading freshness cannot mistake this path for an
    // age it was never told.
    return {
      kp,
      xray,
      kpStale: false,
      kpAgeMs: kp === null ? undefined : 0,
      xrayStale: false,
      xrayAgeMs: xray === null ? undefined : 0,
    };
  }

  private startLiveFeedPolling() {
    // Initial poll
    this.pollLiveExternalFeeds();
    // 30s cadence (not in 10 Hz loop per I10)
    this.livePollTimer = setInterval(() => this.pollLiveExternalFeeds(), 30000);
  }

  public destroy() {
    if (this.livePollTimer) clearInterval(this.livePollTimer);
  }

  public setSpacecraftModel(model: SpacecraftModel) {
    this.state = this.getInitialNominalState(model);
    this.alarms = [];
    this.activeFaults.clear();
    // WEB-B1: vehicle B must not inherit vehicle A's latched load-shed nor its
    // still-decaying health deficit — both are per-vehicle state that outlived the
    // model swap. Pending recovery tails reference the old vehicle's objects, so
    // they are dropped too.
    this.loadSheddingActive = false;
    this.propulsionPurgeReliefBar = 0;
    this.staleHealthPenalty = 0;
    // T2-3: the per-fault paid-penalty ledger describes the OLD vehicle's faults;
    // vehicle B must not carry it into its own first clear.
    this.faultPaidHealthPenalty.clear();
    this.recoveryTails.clear();
    // DEFECT-1: same class as the clearFault re-arm. This method rebuilds every
    // other piece of per-vehicle fault state and clears activeFaults, but the
    // RW-2 FOD window was left behind — so vehicle B inherited vehicle A's
    // partly-accumulated window and could latch `adcs_rw2_warn` immediately.
    this.rw2CurrentWarningFrames = 0;
    this.initPropagatorForModel(model);
  }

  private getInitialNominalState(model: SpacecraftModel): SatelliteState {
    // Architecture pass: the 86-line inline station array is gone. Static
    // metadata comes from data/groundStations.ts (the registry every MCC
    // surface already renders from); initial dynamics + LOS re-arm durations
    // from sim/groundStationSeed.ts. Values are byte-identical to history.
    const groundStations: GroundStation[] = buildInitialGroundStations();

    const spaceWeather: SpaceWeatherState = {
      solarXrayFlux: 'B',
      solarXrayMagnitude: 2.8e-7,
      kpIndex: 1.0,
      solarWindSpeedKmS: 418,
      protonFluxPfu: 0.18,
      isInSaaRegion: false,
      seuRiskLevel: 'NOMINAL',
      atmosphericDensityKgM3: 4.8e-13,
    };

    return {
      timestamp: Date.now(),
      missionTimeSeconds: 0,
      spacecraftModel: model,

      spaceWeather,

      altitudeKm: model.orbitAltitudeKm,
      velocityKmS: 7.61,
      latitudeDeg: 12.9716,
      longitudeDeg: 77.5946,
      inclinationDeg: model.inclinationDeg,
      inEclipse: false,
      orbitalPeriodMin: normalizeOrbitalPeriodMin(model.orbitalPeriodMin ?? DEFAULT_ORBITAL_PERIOD_MIN),
      apogeeKm: model.orbitAltitudeKm + 4.5,
      perigeeKm: model.orbitAltitudeKm - 3.8,

      groundStations,
      activeGroundStation: groundStations[0],

      attitude: {
        rollDeg: 0.08,
        pitchDeg: -0.04,
        yawDeg: 0.15,
        ratesDegS: [0.002, -0.001, 0.003],
        mode: 'NadirPointing',
        targetQuat: [0, 0, 0, 1],
        estimatedQuat: [0.001, -0.001, 0.002, 0.999],
      },

      reactionWheels: [
        { id: 1, serialNumber: 'RW-SIN-0142', speedRpm: 2450, targetSpeedRpm: 2400, currentDrawAmps: 0.42, temperatureC: 23.5, frictionCoeff: 0.012, health: 98, status: 'nominal', isActive: true },
        { id: 2, serialNumber: 'RW-SIN-0143', speedRpm: 1820, targetSpeedRpm: 1800, currentDrawAmps: 0.38, temperatureC: 24.1, frictionCoeff: 0.011, health: 99, status: 'nominal', isActive: true },
        { id: 3, serialNumber: 'RW-SIN-0144', speedRpm: 2100, targetSpeedRpm: 2150, currentDrawAmps: 0.40, temperatureC: 22.8, frictionCoeff: 0.013, health: 97, status: 'nominal', isActive: true },
        { id: 4, serialNumber: 'RW-SIN-0145', speedRpm: 0, targetSpeedRpm: 0, currentDrawAmps: 0.02, temperatureC: 19.5, frictionCoeff: 0.010, health: 100, status: 'nominal', isActive: false },
      ],

      magnetorquers: [
        { axis: 'X', dipoleMomentAm2: 0.15, currentAmps: 0.08, isActive: true },
        { axis: 'Y', dipoleMomentAm2: -0.12, currentAmps: 0.07, isActive: true },
        { axis: 'Z', dipoleMomentAm2: 0.05, currentAmps: 0.03, isActive: true },
      ],

      starTrackers: [
        { id: 1, serialNumber: 'ST-OPT-901', locked: true, trackedStars: 18, quaternion: [0.0, 0.0, 0.0, 1.0], validRate: true, status: 'nominal' },
        { id: 2, serialNumber: 'ST-OPT-902', locked: true, trackedStars: 14, quaternion: [0.0, 0.0, 0.0, 1.0], validRate: true, status: 'nominal' },
      ],

      propulsion: {
        propellantMassKg: 3.45,
        tankPressureBar: 18.2,
        chamberTempC: 21.0,
        valveState: 'Closed',
        thrustN: 0.0,
        specificImpulseS: 220,
        status: 'nominal',
      },

      // WEB-B20: per-cell draws are bus-demand shares (≈ ORBITDECK_BASE_LOAD_W / 28.12 V /
      // 4 parallel strings ≈ 0.93 A), NOT independent 1.85 A cell sums; totalCurrentAmps is
      // the bus-side current. totalVoltageV is the CELL-VOLTAGE SUM of the parallel strings
      // (≈16.5 V display telemetry) — not a series stack, and not a power operand. netPowerWatts
      // seeds the sunlight steady state (~130 W array).
      battery: {
        cells: [
          { id: 1, voltageV: 4.12, temperatureC: 21.4, stateOfChargePct: 91.2, currentDrawAmps: 0.93, status: 'nominal' },
          { id: 2, voltageV: 4.11, temperatureC: 21.8, stateOfChargePct: 91.0, currentDrawAmps: 0.92, status: 'nominal' },
          { id: 3, voltageV: 4.13, temperatureC: 21.2, stateOfChargePct: 91.5, currentDrawAmps: 0.94, status: 'nominal' },
          { id: 4, voltageV: 4.12, temperatureC: 22.0, stateOfChargePct: 91.3, currentDrawAmps: 0.93, status: 'nominal' },
        ],
        totalVoltageV: 16.48,
        busVoltageV: 28.12,
        totalCurrentAmps: 3.72,
        stateOfChargePct: 91.25,
        netPowerWatts: 25.1,
        capacityAh: 20.0,
        status: 'nominal',
      },

      solarArrays: [
        { panel: 'Port', sunAngleDeg: 14.2, voltageV: 32.4, currentAmps: 2.1, powerWatts: 68.0, isDeployed: true, temperatureC: 45.2 },
        { panel: 'Starboard', sunAngleDeg: 14.8, voltageV: 32.2, currentAmps: 2.05, powerWatts: 66.0, isDeployed: true, temperatureC: 44.8 },
      ],

      thermalNodes: [
        { id: 'OBC', name: 'On-Board Computer Core', temperatureC: 28.5, minTempLimitC: -10, maxTempLimitC: 55, heaterActive: false, status: 'nominal' },
        { id: 'BAT', name: 'Battery Module Assembly', temperatureC: 21.6, minTempLimitC: 0, maxTempLimitC: 40, heaterActive: false, status: 'nominal' },
        { id: 'PAYLOAD', name: 'Optical/SAR Payload Assembly', temperatureC: 18.2, minTempLimitC: -20, maxTempLimitC: 35, heaterActive: false, status: 'nominal' },
        { id: 'RW_BOX', name: 'ADCS Reaction Wheel Bay', temperatureC: 23.5, minTempLimitC: -15, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
        { id: 'TX_S_BAND', name: 'S-Band Transmitter Amplifier', temperatureC: 34.2, minTempLimitC: -10, maxTempLimitC: 65, heaterActive: false, status: 'nominal' },
        // AUDIT FIX: the 3D FLIR wiring looked up a 'PROPULSION' node that
        // never existed (and a 'BATTERY' node under the wrong id) — the
        // tank-in-bus thermal tint could never fire. The node is real now
        // and coupled to propulsion.chamberTempC in update().
        { id: 'PROPULSION', name: 'RCS Propellant Manifold', temperatureC: 21.0, minTempLimitC: -15, maxTempLimitC: 60, heaterActive: false, status: 'nominal' },
      ],

      rf: {
        txPowerDbm: 30.0,
        rxSignalDbm: -88.4,
        snrDb: 18.2,
        bitErrorRate: 1e-7,
        downlinkDataRateKbps: 2048,
        uplinkDataRateKbps: 64,
        carrierLock: true,
        frequencyMhz: 2245.5,
        polarization: 'RHCP',
        dopplerShiftHz: 1420.0,
      },

      globalHealth: 100,
      activeAlarmsCount: 0,
    };
  }

  public injectFault(faultType: string, intensity: number = 1.0, params: InjectParams = {}): void {
    if (faultType === 'PROPULSION_OVERPRESSURE') {
      this.propulsionPurgeReliefBar = 0;
    }
    this.activeFaults.set(faultType, {
      type: faultType,
      intensity,
      params: { ...params },
      startTime: Date.now(),
      startMissionTime: this.state.missionTimeSeconds,
    });
    // WEB-B2: a re-injected fault cancels any pending recovery tail for the same
    // subsystem so the fault ramp owns the telemetry again.
    const tailKey = SatelliteDigitalTwin.recoveryTailKeyForFault(faultType);
    if (tailKey) this.recoveryTails.delete(tailKey);
    if (!this.silent) audioManager.playCriticalAlarm();
  }

  public clearFault(faultType: string): void {
    // K1-01: clearing a fault that was never active is a no-op. Such a fault paid no
    // live health penalty, so there is no stale penalty to snapshot, and its telemetry
    // was never degraded, so there is no recovery tail to schedule. Without this guard
    // every unconditional clearFault() charged a phantom penalty — the seeded tank
    // pressure (18.2 bar) already sits under PROPULSION_PURGE_VALVE's 21.0 bar clear
    // threshold, so the first purge of a healthy spacecraft drove globalHealth 100 -> 55
    // and flipped the AAR verdict to "Mission Impaired".
    if (!this.activeFaults.has(faultType)) return;
    // T2-3: snapshot the penalty the fault was ACTUALLY contributing on the last tick —
    // its own tier's delta against the nominal baseline — not the type's maximum. The
    // old `healthPenaltyForFault` constants (RW-2 -> 50, cell-2 -> 65, …) over-charged
    // every recovery: a warn-only RW-2 run at health 85 cleared to 50 on the next tick,
    // and a two-fault clearAll floored the gauge at 5. Charging the paid amount keeps
    // the gauge continuous across a clear (the stale bucket then decays toward 100).
    this.staleHealthPenalty += this.faultPaidHealthPenalty.get(faultType) ?? 0;
    this.activeFaults.delete(faultType);
    this.faultPaidHealthPenalty.delete(faultType);
    // A4: the fault recovered — its alarms clear (retained as history, so the
    // panel goes STEADY → OFF live and history emits CLEAR). Cleared ONLY:
    // `acknowledged` is never forced. A later re-inject unshifts a FRESH
    // uncleared entry under the same stable id (the trigger dedupe guard only
    // blocks uncleared ids), coexisting with this retained cleared one.
    for (const alarm of this.alarms) {
      if (!alarm.cleared && SatelliteDigitalTwin.FAULT_ALARM_IDS[faultType]?.includes(alarm.id)) {
        alarm.cleared = true;
        // Same raise clock (state.timestamp): present only once cleared.
        alarm.clearedAt = this.state.timestamp;
      }
    }
    if (faultType === 'PROPULSION_OVERPRESSURE') {
      this.propulsionPurgeReliefBar = 0;
    }
    // DEFECT-1: re-arm the RW-2 FOD debounce window with the fault it belongs to.
    // The window measures CONSECUTIVE above-band frames of an ACTIVE bearing
    // degradation; carrying it across a clear meant the next episode started
    // with stale frames and could latch `adcs_rw2_warn` off a single frame the
    // new episode never observed. The reset on fault-clear is the load-bearing
    // one — the in-update reset below only runs while the fault is active, so
    // with the fault gone nothing else would ever clear it.
    if (faultType === 'RW2_BEARING_DEGRADATION') {
      this.rw2CurrentWarningFrames = 0;
    }
    // WEB-B2: schedule the telemetry recovery tail so degraded readings decay back to
    // nominal inside update() instead of freezing at their last faulted values (the
    // fault handlers are the only writers of e.g. rw2.frictionCoeff / cell-2 temperature).
    this.scheduleRecoveryTailForFault(faultType);
  }

  // T2-3: which health penalty a fault type is ACTUALLY paying is recorded per tick
  // in faultPaidHealthPenalty by update() — the delta between its own contribution to
  // healthPenalty and the nominal baseline. The old per-type MAXIMUM table that lived
  // here over-charged every recovery (see clearFault). A fault cleared before it ever
  // ticked contributed nothing, so there is no table: the map is the truth.

  public clearAllFaults(): void {
    // WEB-B2: every cleared fault gets the same treatment as a single clearFault —
    // stale health penalty snapshot plus a telemetry recovery tail (SCN instructor
    // "clear all" and campaign restarts previously froze degraded telemetry too).
    for (const faultType of this.activeFaults.keys()) {
      // T2-3: same truthful charge as clearFault — the paid amount, not the type max.
      this.staleHealthPenalty += this.faultPaidHealthPenalty.get(faultType) ?? 0;
      this.scheduleRecoveryTailForFault(faultType);
      // A4: same alarm clear as clearFault — every cleared fault's mapped
      // alarms are marked cleared (retained), never wiped here.
      for (const alarm of this.alarms) {
        if (!alarm.cleared && SatelliteDigitalTwin.FAULT_ALARM_IDS[faultType]?.includes(alarm.id)) {
          alarm.cleared = true;
          // Same raise clock (state.timestamp): present only once cleared.
          alarm.clearedAt = this.state.timestamp;
        }
      }
      // DEFECT-1: same re-arm as clearFault — "clear all" must not leave the
      // RW-2 window part-accumulated for the next episode.
      if (faultType === 'RW2_BEARING_DEGRADATION') {
        this.rw2CurrentWarningFrames = 0;
      }
    }
    this.faultPaidHealthPenalty.clear();
    this.propulsionPurgeReliefBar = 0;
    this.activeFaults.clear();
    // A4: NO alarm-list wipe here. clearAllFaults is ALSO the scenario-switch /
    // instructor clear-all choke point, so wiping here destroyed live history —
    // including faultless event alarms. The mapped alarms of every cleared
    // fault are marked cleared above and RETAINED (panel STEADY → OFF, history
    // CLEAR). Run boundaries still start empty because they do not route
    // through here: setSpacecraftModel (:431) and restoreCheckpoint (:1961)
    // reset `this.alarms = []` themselves, and the store clears its snapshot
    // alarms AND spoken-alarm tracking at handleSelectSpacecraft / scenario
    // switch (twinStore.ts:770, :831/:835/:838) — the retention stays scoped
    // to mid-run clears only.
  }

  // WEB-B2: which recovery-tail slot a fault type owns (null = no telemetry tail).
  private static recoveryTailKeyForFault(faultType: string): RecoveryTailKey | null {
    switch (faultType) {
      case 'RW2_BEARING_DEGRADATION': return 'rw2_recovery';
      case 'BATTERY_CELL2_THERMAL_RUNAWAY': return 'cell2_recovery';
      case 'PROPULSION_OVERPRESSURE': return 'prop_recovery';
      case 'STAR_TRACKER_LOCK_LOSS': return 'st_recovery';
      case 'COMMS_LINK_LOSS': return 'comms_recovery';
      case 'POWER_RAIL_FAILURE': return 'bus_recovery';
      case 'SENSOR_RAIL_DROPOUT': return 'sensor_recovery';
      default: return null;
    }
  }

  // WEB-B2: first-order exponential approach toward a target. Deterministic pure
  // function of (current, target, dt, tau) — no RNG, no wall clock.
  private static approach(current: number, target: number, dtSeconds: number, tauSec: number): number {
    return target + (current - target) * Math.exp(-dtSeconds / tauSec);
  }

  // WEB-B2: map a cleared fault to the telemetry it degraded and schedule a recovery
  // tail that decays those readings back to nominal over ~10s inside update().
  private scheduleRecoveryTailForFault(faultType: string): void {
    const key = SatelliteDigitalTwin.recoveryTailKeyForFault(faultType);
    if (!key) return;
    const tail = this.buildRecoveryTail(key);
    if (tail) this.recoveryTails.set(key, tail);
  }

  /**
   * T2-2: THE one recovery-tail factory. Every path that schedules a tail — the
   * clear path (`scheduleRecoveryTailForFault`), the restore path
   * (`synthesizeTailsForDegradedState`), and the RW-4 spare-switch transient
   * (`ADCS_SWITCH_WHEEL_SPARE`) — builds it here, so the tail set and their
   * decay behaviour cannot drift apart again. The restore path used to carry a
   * hand-copied second implementation (`synthesizeRecoveryTail`) covering only
   * 4 of the 7 fault tails, and a checkpoint captured mid-tail restored the
   * other three (comms tx power, bus voltage, cell-1 thermistor) and the RW-4
   * spin-up frozen at their faulted readings forever — the WEB-B2 freeze class
   * reintroduced through the restore path.
   *
   * Each tail is a deterministic pure function of (state, dt): no RNG, no wall
   * clock. Targets are the same seed nominals each fault arm degrades away
   * from. Returns null when the state object a tail would drive is absent
   * (a checkpoint from a different vehicle shape), matching the old
   * `if (!rw2) return;` guards.
   */
  private buildRecoveryTail(key: RecoveryTailKey): RecoveryTail | null {
    if (key === 'rw2_recovery') {
      const rw2 = this.state.reactionWheels.find(w => w.id === 2);
      if (!rw2) return null;
      // ADCS_SWITCH_WHEEL_SPARE deselects RW-2 BEFORE clearing the fault, so this one
      // hook covers both cases: repair-in-place (active nominals, spin holds 1800) and
      // spare-switch spin-down (0 A draw, 0 rpm, friction baseline restored).
      const targets = rw2.isActive
        ? { friction: 0.011, currentAmps: 0.38, tempC: 24.1, speedRpm: rw2.targetSpeedRpm }
        : { friction: 0.011, currentAmps: 0.0, tempC: 24.1, speedRpm: 0 };
      let elapsed = 0;
      return (dtSeconds) => {
        elapsed += dtSeconds;
        rw2.frictionCoeff = SatelliteDigitalTwin.approach(rw2.frictionCoeff, targets.friction, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        rw2.currentDrawAmps = SatelliteDigitalTwin.approach(rw2.currentDrawAmps, targets.currentAmps, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        rw2.temperatureC = SatelliteDigitalTwin.approach(rw2.temperatureC, targets.tempC, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        rw2.speedRpm = Math.max(0, SatelliteDigitalTwin.approach(rw2.speedRpm, targets.speedRpm, dtSeconds, RECOVERY_TAIL_TAU_SEC));
        if (elapsed >= RECOVERY_TAIL_DURATION_SEC) {
          rw2.frictionCoeff = targets.friction;
          rw2.currentDrawAmps = targets.currentAmps;
          rw2.temperatureC = targets.tempC;
          rw2.speedRpm = targets.speedRpm;
          rw2.status = 'nominal';
          return true;
        }
        return false;
      };
    }

    if (key === 'cell2_recovery') {
      const cell2 = this.state.battery.cells.find(c => c.id === 2);
      if (!cell2) return null;
      // SCN-EPS-02 step 4: after the SSR isolation the cell is 'offline' — only the
      // temperature quench applies; a plain clear (instructor/campaign) also restores
      // voltage/current to nominal.
      const offline = cell2.status === 'offline';
      let elapsed = 0;
      return (dtSeconds) => {
        elapsed += dtSeconds;
        cell2.temperatureC = SatelliteDigitalTwin.approach(cell2.temperatureC, 24.5, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        if (!offline) {
          cell2.voltageV = SatelliteDigitalTwin.approach(cell2.voltageV, 4.11, dtSeconds, RECOVERY_TAIL_TAU_SEC);
          // WEB-B20: nominal per-cell draw is now the bus-demand share (~0.93 A).
          cell2.currentDrawAmps = SatelliteDigitalTwin.approach(cell2.currentDrawAmps, ORBITDECK_NOMINAL_CELL_DRAW_A, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        }
        if (elapsed >= RECOVERY_TAIL_DURATION_SEC) {
          cell2.temperatureC = 24.5;
          if (!offline) {
            cell2.voltageV = 4.11;
            cell2.currentDrawAmps = ORBITDECK_NOMINAL_CELL_DRAW_A;
            cell2.status = 'nominal';
          }
          return true;
        }
        return false;
      };
    }

    if (key === 'prop_recovery') {
      const prop = this.state.propulsion;
      // W59/SCN-PROP-04: decay toward 16.5 bar (midpoint of step 3's requested
      // 15.0 to 17.5 bar range, safely inside [14.0, 18.0] nominalMaxBar).
      // Decaying to the 18.2 un-faulted seed left the pressure permanently outside
      // the nominal envelope and failed the criteria.
      const targetPressureBar = 16.5;
      let elapsed = 0;
      return (dtSeconds) => {
        elapsed += dtSeconds;
        prop.tankPressureBar = SatelliteDigitalTwin.approach(prop.tankPressureBar, targetPressureBar, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        prop.chamberTempC = SatelliteDigitalTwin.approach(prop.chamberTempC, 21.0, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        if (elapsed >= RECOVERY_TAIL_DURATION_SEC) {
          prop.tankPressureBar = targetPressureBar;
          prop.chamberTempC = 21.0;
          prop.status = 'nominal';
          return true;
        }
        return false;
      };
    }

    if (key === 'st_recovery') {
      const st1 = this.state.starTrackers.find(s => s.id === 1);
      if (!st1) return null;
      // WEB-B2: the fault handler is the ONLY writer of the tracker's lock/
      // star-rate telemetry, so without a tail a generic clear (clearFault /
      // clearAllFaults) froze it at locked=false, stars=1, status=critical
      // forever. Decay the integer star count (monotone, toward the seed) and
      // snap every field to nominal at the end of the tail.
      let elapsed = 0;
      return (dtSeconds) => {
        elapsed += dtSeconds;
        st1.trackedStars = Math.round(SatelliteDigitalTwin.approach(st1.trackedStars, STAR_TRACKER_NOMINAL_STARS, dtSeconds, RECOVERY_TAIL_TAU_SEC));
        if (elapsed >= RECOVERY_TAIL_DURATION_SEC) {
          st1.trackedStars = STAR_TRACKER_NOMINAL_STARS;
          st1.locked = true;
          st1.validRate = true;
          st1.status = 'nominal';
          return true;
        }
        return false;
      };
    }

    if (key === 'comms_recovery') {
      // G2: the arm is the only writer of txPowerDbm while active; once cleared,
      // nothing else writes it, so the tail restores the transponder's nominal
      // output and the downlink fields deterministically. TX power is the
      // observable the effect suite watches, so it MUST return to nominal.
      let elapsed = 0;
      return (dtSeconds) => {
        elapsed += dtSeconds;
        this.state.rf.txPowerDbm = SatelliteDigitalTwin.approach(this.state.rf.txPowerDbm, 30, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        this.state.rf.bitErrorRate = SatelliteDigitalTwin.approach(this.state.rf.bitErrorRate, 1e-7, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        this.state.rf.downlinkDataRateKbps = SatelliteDigitalTwin.approach(this.state.rf.downlinkDataRateKbps, 256, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        if (elapsed >= RECOVERY_TAIL_DURATION_SEC) {
          this.state.rf.txPowerDbm = 30;
          this.state.rf.bitErrorRate = 1e-7;
          this.state.rf.downlinkDataRateKbps = 256;
          return true;
        }
        return false;
      };
    }

    if (key === 'bus_recovery') {
      // G2: the arm is the only writer of busVoltageV while active, so the tail
      // must restore regulation or the bus would stay at the faulted floor after
      // a clear. eps-bus-v is the observable the effect suite watches.
      let elapsed = 0;
      return (dtSeconds) => {
        elapsed += dtSeconds;
        this.state.battery.busVoltageV = SatelliteDigitalTwin.approach(this.state.battery.busVoltageV, 28.12, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        if (elapsed >= RECOVERY_TAIL_DURATION_SEC) {
          this.state.battery.busVoltageV = 28.12;
          return true;
        }
        return false;
      };
    }

    if (key === 'sensor_recovery') {
      // G2: the arm is the only writer of cell-1 temperature while active (the
      // thermal-relaxation block below does not touch battery cells), so a clear
      // must restore the thermistor reading or it would freeze at the faulted
      // floor forever — the WEB-B2 defect class the other tails exist to prevent.
      const cell1 = this.state.battery.cells.find(c => c.id === 1);
      if (!cell1) return null;
      let elapsed = 0;
      return (dtSeconds) => {
        elapsed += dtSeconds;
        cell1.temperatureC = SatelliteDigitalTwin.approach(cell1.temperatureC, 21.4, dtSeconds, RECOVERY_TAIL_TAU_SEC);
        if (elapsed >= RECOVERY_TAIL_DURATION_SEC) {
          cell1.temperatureC = 21.4;
          return true;
        }
        return false;
      };
    }

    // rw4_spinup: the spare switch's spin-up transient. Not a fault tail — the
    // ADCS_SWITCH_WHEEL_SPARE command schedules it (it survives only if a
    // checkpoint captures it mid-spin). Same story as the fault tails: the
    // command is the only writer of rw4.speedRpm, so without a tail a restore
    // mid-spin freezes the new wheel part-way to its target. Tail-shaped
    // (deterministic approach over the same window), so it lives in this one
    // factory rather than a fourth hand-copied implementation.
    const rw4 = this.state.reactionWheels.find(w => w.id === 4);
    if (!rw4) return null;
    let spinElapsed = 0;
    return (dtSeconds) => {
      spinElapsed += dtSeconds;
      rw4.speedRpm = Math.max(0, SatelliteDigitalTwin.approach(rw4.speedRpm, rw4.targetSpeedRpm, dtSeconds, 3.0));
      rw4.currentDrawAmps = SatelliteDigitalTwin.approach(rw4.currentDrawAmps, 0.40, dtSeconds, RECOVERY_TAIL_TAU_SEC);
      // Damp angular pitch rate back toward nominal (0.001 deg/s)
      this.state.attitude.ratesDegS[1] = SatelliteDigitalTwin.approach(this.state.attitude.ratesDegS[1], 0.001, dtSeconds, 1.5);
      if (spinElapsed >= RECOVERY_TAIL_DURATION_SEC) {
        rw4.speedRpm = rw4.targetSpeedRpm;
        rw4.currentDrawAmps = 0.40;
        rw4.status = 'nominal';
        this.state.attitude.ratesDegS[1] = 0.001;
        return true;
      }
      return false;
    };
  }

  // WEB-B2: drive pending recovery tails from update(). Returns nothing; settled tails
  // retire themselves. Runs BEFORE the fault handlers so a re-injected fault's ramp
  // always wins over a stale decay job.
  private applyRecoveryTails(dtSeconds: number): void {
    if (this.recoveryTails.size === 0) return;
    for (const [key, apply] of this.recoveryTails) {
      if (apply(dtSeconds)) this.recoveryTails.delete(key);
    }
  }

  public executeCommand(commandName: string, params: Record<string, unknown> = {}): { success: boolean; message: string } {
    if (!this.silent) audioManager.playCommandAck();

    switch (commandName) {
      case 'ADCS_SWITCH_WHEEL_SPARE': {
        const rw2 = this.state.reactionWheels.find(w => w.id === 2);
        const rw4 = this.state.reactionWheels.find(w => w.id === 4);
        if (rw2 && rw4) {
          rw2.isActive = false;
          rw2.targetSpeedRpm = 0;
          rw4.isActive = true;
          rw4.targetSpeedRpm = 1800;
          rw4.status = 'nominal';
          this.clearFault('RW2_BEARING_DEGRADATION');
          // WEB-B2: RW-4 spins UP from 0 to its 1800 rpm target over the recovery tail
          // (previously the speed never left 0) and its draw rises to the nominal
          // active-wheel current; RW-2's 0 A spin-down tail was scheduled by clearFault.
          // T2-2: the transient comes from the ONE tail factory so a checkpoint taken
          // mid-spin re-synthesizes the identical closure on restore.
          const spinup = this.buildRecoveryTail('rw4_spinup');
          if (spinup) this.recoveryTails.set('rw4_spinup', spinup);
          this.addAlarm('adcs', 'Reaction Wheel #2', 'warning', 'RW-2 Deselected & Spun Down to Safe State');
          this.addAlarm('adcs', 'Reaction Wheel #4 (Spare)', 'warning', 'RW-4 Commanded Active - Speed Tracking Nominal');
          return { success: true, message: 'CMD ACK: RW2 isolated, RW4 (Spare) active. Momentum compensation running.' };
        }
        break;
      }

      case 'ADCS_ENTER_SAFE_HOLD': {
        this.state.attitude.mode = 'SafeHold';
        this.state.attitude.ratesDegS = [0.01, 0.01, 0.01];
        this.state.magnetorquers.forEach(m => { m.isActive = true; m.currentAmps = 0.15; });
        return { success: true, message: 'CMD ACK: Satellite placed in B-Dot Safe Hold Mode. Solar panel sun-tracking initiated.' };
      }

      case 'EPS_ISOLATE_BATTERY_CELL': {
        const cellId = params.cellId || 2;
        const cell = this.state.battery.cells.find(c => c.id === cellId);
        if (cell) {
          cell.status = 'offline';
          cell.currentDrawAmps = 0;
          this.clearFault('BATTERY_CELL2_THERMAL_RUNAWAY');
          return { success: true, message: `CMD ACK: Battery Cell #${cellId} bypassed via solid-state relay. Bus voltage stabilized.` };
        }
        break;
      }

      case 'EPS_ENABLE_EMERGENCY_SHEDDING':
      // BUG-04/W42: SARASWATI's rulebook tool suggests EPS_SHED_NONESSENTIAL_LOADS — it was
      // never implemented, so the copilot's suggested command drew CMD REJ. Same effect as
      // EPS_ENABLE_EMERGENCY_SHEDDING, distinct ACK so the operator log reads naturally.
      case 'EPS_SHED_NONESSENTIAL_LOADS': {
        const pl = this.state.thermalNodes.find(n => n.id === 'PAYLOAD');
        if (pl) pl.temperatureC = 12.0;
        // WEB-B20: display placeholder until the next tick recomputes the bus-side current
        // from the shed demand (105 − 30 W) / 28.12 V ≈ 2.7 A (was the old 3.2 A fudge).
        this.state.battery.totalCurrentAmps = 2.7;
        // H-2 fix: shedding must persist — latched flag consumed by the battery update so the
        // next tick doesn't overwrite totalCurrentAmps with the full cell sum (was a one-tick no-op).
        this.loadSheddingActive = true;
        this.state.battery.status = 'warning';
        return {
          success: true,
          message:
            commandName === 'EPS_SHED_NONESSENTIAL_LOADS'
              ? 'CMD ACK: Non-essential loads shed. Payload powered down to safe standby.'
              : 'CMD ACK: Non-essential load shedding active. Payload powered down.',
        };
      }

      case 'EPS_DISABLE_EMERGENCY_SHEDDING':
      case 'EPS_RESTORE_PAYLOAD_POWER': {
        this.loadSheddingActive = false;
        const pl = this.state.thermalNodes.find(n => n.id === 'PAYLOAD');
        if (pl) pl.temperatureC = 18.2;
        if (this.state.battery.cells.every(c => c.status !== 'critical')) {
          this.state.battery.status = 'nominal';
        }
        return { success: true, message: 'CMD ACK: Non-essential load shedding disabled. Payload power restored (30W).' };
      }

      // BUG-04/W42: read-only telemetry query the copilot and the RW-001 checklist reference —
      // previously unimplemented (CMD REJ). Returns a real, formatted snapshot of the requested
      // subsystem; never mutates state.
      case 'TELEMETRY_QUERY_ADCS_SUBSYSTEM': {
        const subsystem = typeof params.subsystem === 'string' ? params.subsystem.toUpperCase() : 'ADCS';
        const summary = ((): string => {
          switch (subsystem) {
            case 'ADCS':
              return this.state.reactionWheels
                .map((w) => `RW-${w.id}:${w.currentDrawAmps.toFixed(2)}A/${w.speedRpm}rpm/${w.temperatureC.toFixed(1)}C`)
                .join(' | ');
            case 'EPS':
              return `bus ${this.state.battery.busVoltageV.toFixed(1)}V, SoC ${this.state.battery.stateOfChargePct.toFixed(1)}%, cells ${this.state.battery.cells.map((c) => `${c.temperatureC.toFixed(1)}C`).join('/')}`;
            case 'PROPULSION':
              return `tank ${this.state.propulsion.tankPressureBar.toFixed(1)}bar, chamber ${this.state.propulsion.chamberTempC.toFixed(1)}C`;
            default:
              return `global health ${this.state.globalHealth.toFixed(0)}%, mission T+${this.state.missionTimeSeconds.toFixed(0)}s`;
          }
        })();
        return { success: true, message: `CMD ACK: ${subsystem} telemetry snapshot — ${summary}` };
      }

      case 'ADCS_RESET_STAR_TRACKER': {
        const stId = params.trackerId || 1;
        const st = this.state.starTrackers.find(s => s.id === stId);
        if (st) {
          st.locked = true;
          st.trackedStars = 16;
          st.validRate = true;
          st.status = 'nominal';
          this.clearFault('STAR_TRACKER_LOCK_LOSS');
          this.state.attitude.ratesDegS[2] = 0.001;
          return { success: true, message: `CMD ACK: Star Tracker #${stId} firmware watchdog reset. Attitude quaternion valid.` };
        }
        break;
      }

      case 'ADCS_SWITCH_SECONDARY_STAR_TRACKER': {
        const st2 = this.state.starTrackers.find(s => s.id === 2);
        if (st2) {
          st2.locked = true;
          st2.validRate = true;
          st2.status = 'nominal';
          this.clearFault('STAR_TRACKER_LOCK_LOSS');
          this.state.attitude.ratesDegS[2] = 0.001;
          return { success: true, message: 'CMD ACK: Primary ADCS navigation switched to Star Tracker #2. Fault cleared.' };
        }
        break;
      }

      case 'COMMS_REACQUIRE_SIGNAL': {
        // G2: the trainee's own recovery action for COMMS_LINK_LOSS. Clearing
        // the fault re-hands the RF fields to the pass model on the next tick;
        // the recovery tail restores BER/data-rate deterministically.
        this.clearFault('COMMS_LINK_LOSS');
        return { success: true, message: 'CMD ACK: S-band transponder re-acquisition commanded. Carrier lock restoring.' };
      }

      case 'EPS_RESTORE_BUS_SEGMENT': {
        // G2: recovery for POWER_RAIL_FAILURE. The bus returns to regulation via
        // the recovery tail; the command itself just clears the fault.
        this.clearFault('POWER_RAIL_FAILURE');
        return { success: true, message: 'CMD ACK: Failed 28V rail segment reconnected. Bus regulation restoring.' };
      }

      case 'EPS_CYCLE_SENSOR_RAIL': {
        // G2: recovery for SENSOR_RAIL_DROPOUT. Re-energising the sensor rail
        // clears the fault; the thermistor reading returns to nominal via the
        // recovery tail rather than snapping, so the operator sees it recover.
        this.clearFault('SENSOR_RAIL_DROPOUT');
        return { success: true, message: 'CMD ACK: Sensor supply rail power-cycled. Sensor readings restoring.' };
      }

      case 'SET_ATTITUDE_MODE': {
        const ALLOWED_MODES = ['SunPointing', 'NadirPointing', 'TargetTracking', 'Detumbling', 'SafeHold', 'Manual'] as const;
        type AttMode = typeof ALLOWED_MODES[number];
        // T2-B1 (pinned by sim/attitudeModes.test.ts): an unknown mode — or a
        // non-string mode param explicitly supplied — is REFUSED, never
        // silently mapped onto NadirPointing; the ACK must not claim a law the
        // loop does not fly. Omitting params (or the mode key) keeps the
        // documented NadirPointing default; supplying mode: 42 is a malformed
        // uplink, not an omission, and is refused the same way.
        const raw: unknown = params.mode;
        if (raw === undefined) {
          this.state.attitude.mode = 'NadirPointing';
          return { success: true, message: 'CMD ACK: Attitude control mode set to NadirPointing — nadir hold (commissioning seed + orbital disturbance).' };
        }
        if (typeof raw !== 'string' || !(ALLOWED_MODES as readonly string[]).includes(raw)) {
          return {
            success: false,
            message: `CMD REJ: Unknown attitude mode '${String(raw)}'. Supported modes: ${ALLOWED_MODES.join(', ')}. Mode unchanged.`,
          };
        }
        const mode = raw as AttMode;
        this.state.attitude.mode = mode;
        const law =
          mode === 'SunPointing'
            ? 'sun-track hold (sampled sun-fixed target)'
            : mode === 'TargetTracking'
              ? 'target-track hold (sampled target-fixed target)'
              : mode === 'Detumbling'
                ? 'rate nulling (no pointing)'
                : mode === 'SafeHold'
                  ? 'safe hold (commanded slow tumble)'
                  : mode === 'Manual'
                    ? 'manual (loop has no authority)'
                    : 'nadir hold (commissioning seed + orbital disturbance)';
        return { success: true, message: `CMD ACK: Attitude control mode set to ${mode} — ${law}.` };
      }

      case 'PROPULSION_PURGE_VALVE': {
        // K1V-02: a purge vents an ACTIVE overpressure fault. On a healthy vehicle there
        // is nothing to vent. The previous unconditional -1.5 bar drove tankPressureBar
        // monotonically down to the 12.0 bar floor with no recovery path — update() only
        // writes tank pressure inside the active-fault ramp — so a nominal vehicle that
        // was purged once reported a tank pressure that never came back, contradicting the
        // 18.2 bar nominal quoted by the model registry and the rulebook. ACK as a no-op
        // instead of mutating nominal telemetry.
        if (!this.activeFaults.has('PROPULSION_OVERPRESSURE')) {
          return { success: true, message: 'CMD ACK: RCS cold-gas thruster manifold purge skipped — no overpressure latched.' };
        }
        this.propulsionPurgeReliefBar += 1.5;
        this.state.propulsion.tankPressureBar = Math.max(12.0, this.state.propulsion.tankPressureBar - 1.5);
        // M-1 / P0-03 fix: successful purge below the warning threshold clears the overpressure fault
        if (this.state.propulsion.tankPressureBar <= 21.0) {
          this.clearFault('PROPULSION_OVERPRESSURE');
          this.state.propulsion.status = 'nominal';
          this.state.propulsion.chamberTempC = Math.max(21.0, this.state.propulsion.chamberTempC - 8.0);
          this.propulsionPurgeReliefBar = 0;
        }
        return { success: true, message: 'CMD ACK: RCS cold-gas thruster manifold purged successfully.' };
      }

      default:
        return { success: false, message: `CMD REJ: Unknown command '${commandName}'` };
    }

    return { success: false, message: 'CMD EXEC ERR' };
  }

  public update(dtSeconds: number = 0.1): SatelliteState {
    // Invalid elapsed times return the current state unchanged; finite stalls are bounded
    // to keep a single public update from applying an unbounded state jump. The worker
    // normally supplies <=1 s ticks; the 10 s ceiling also matches packFlightTest's bound.
    if (!Number.isFinite(dtSeconds) || dtSeconds < 0) return this.state;
    const stepSeconds = Math.min(dtSeconds, MAX_UPDATE_DT_SECONDS);

    const now = Date.now();
    this.state.timestamp = now;
    this.state.missionTimeSeconds += stepSeconds;
    // DETERMINISM-1: advance the replay cursor with the mission clock.
    this.tickIndex += 1;

    // I10: Removed hot-loop pollLiveExternalFeeds() — live feeds now polled on 30s interval via startLiveFeedPolling()
    // Sync cached live weather into state. LANE-4: this used to inline-copy
    // `cachedLiveKp`/`cachedLiveXray` with no age check, which is what let a
    // dead feed keep repainting forever; it now goes through the single
    // TTL-gated applicator (see applyCachedLiveWeather).
    this.applyCachedLiveWeather(now);

    // 1. Orbital Dynamics & Ground Track — I2: SGP4 primary, sine fallback
    if (this.orbitPropagator) {
      const epochMs = this.missionStartTime + this.state.missionTimeSeconds * 1000;
      const sgp4 = this.orbitPropagator.propagate(new Date(epochMs));
      if (sgp4) {
        this.state.latitudeDeg = sgp4.latitudeDeg;
        this.state.longitudeDeg = sgp4.longitudeDeg;
        this.state.altitudeKm = sgp4.altitudeKm;
        this.state.velocityKmS = sgp4.velocityKmS;
      } else {
        // fallback if propagate returns null
        const earthRotDegPerSec = 360 / 86400;
        const satOrbitalSpeedDegPerSec = 360 / (this.state.orbitalPeriodMin * 60);
        this.state.longitudeDeg = ((this.state.longitudeDeg + (satOrbitalSpeedDegPerSec - earthRotDegPerSec) * stepSeconds) % 360 + 360) % 360;
        // A06 MAJOR-2: old sin(t*0.0011)*inc model exceeded ±90° for inc > 90° (97.4° SSO).
        this.state.latitudeDeg = groundTrackLatitudeDeg(this.state.missionTimeSeconds, this.state.inclinationDeg, this.state.orbitalPeriodMin);
      }
    } else {
      const earthRotDegPerSec = 360 / 86400;
      const satOrbitalSpeedDegPerSec = 360 / (this.state.orbitalPeriodMin * 60);
        this.state.longitudeDeg = ((this.state.longitudeDeg + (satOrbitalSpeedDegPerSec - earthRotDegPerSec) * stepSeconds) % 360 + 360) % 360;
      this.state.latitudeDeg = groundTrackLatitudeDeg(this.state.missionTimeSeconds, this.state.inclinationDeg, this.state.orbitalPeriodMin);
    }

    // Check SAA Region — I2: altitude band 200-600 km. The cited spec
    // (Space Weather & SAA Environment.md) puts the inner belt at 200-500 km; this band
    // is deliberately wider because every bus in spacecraftModels.ts orbits 505-535 km,
    // and at 200-500 km the SAA exposure this feature exists to model would never fire
    // for the real fleet. isInSaaRegion() below uses the identical band.
    const altInSaaBand = this.state.altitudeKm >= 200 && this.state.altitudeKm <= 600;
    const isInSaa = altInSaaBand && this.state.latitudeDeg < 0 && this.state.latitudeDeg > -50 && (this.state.longitudeDeg > 270 || this.state.longitudeDeg < 40);
    this.state.spaceWeather.isInSaaRegion = isInSaa;
    this.state.spaceWeather.seuRiskLevel = isInSaa ? 'ELEVATED' : 'NOMINAL';
    // Proton flux modulation in SAA (for later radiationDecay)
    this.state.spaceWeather.protonFluxPfu = isInSaa ? 8.5 : 0.18;
    // AUDIT FIX: the duplicate atmosphericDensity write that used to sit
    // here read LAST TICK's inEclipse (recomputed below) and was overwritten
    // on every tick by the authoritative write — dead work plus a stale
    // window for anything observing between the two. One writer now.

    // Orbit Phase & Eclipse — I2/I9 fix: solar beta angle vs Earth shadow (JB2008/NRLMSISE density uses eclipse)
    // Compute beta ≈ inclination - solar declination (declination ~23.44*sin(2π*(doy-81)/365))
    const orbitPhase = (this.state.missionTimeSeconds % (this.state.orbitalPeriodMin * 60)) / (this.state.orbitalPeriodMin * 60);
    const epochMs = this.missionStartTime + this.state.missionTimeSeconds * 1000;
    // T2-6: day-of-year from the UTC calendar via the shared sunGeometry helper —
    // was `new Date(epochDate.getFullYear(), 0, 0)`, whose LOCAL year boundary made
    // a pinned-epoch replay host-dependent (doy 364 vs 1 for the same instant east
    // vs west of UTC; ~0.4° of declination at the equinoxes), knifing the beta/
    // eclipse edge. The scene derives declination through the SAME helper, so the
    // terminator and the eclipse gate can never disagree about the day.
    const doy = dayOfYear(epochMs);
    // W57/TD-06 fix: standard orbital beta angle (sin β = cos δ sin i sin(Ω−α) + sin δ cos i).
    // For an SSO/LEO orbit (e.g. 10:30 LTAN), (Ω−α) ≈ -22.5°.
    // "Make it real" pass: the formula moved to utils/sunGeometry.solarBetaRad
    // — the SAME function now backs the 3D scene's terminator, so physics
    // and rendering can never disagree about where the sun is.
    const betaRad = solarBetaRad(this.state.inclinationDeg, doy);
    // Eclipse threshold: beta > ~68° at 520km (Earth angular radius ~67.5°) => no eclipse
    // Eclipse half-width in phase: arccos(cos(rho)/cos(beta)) / 360 where sin(rho)=R/(R+alt)
    const R = EARTH_RADIUS_KM;
    const alt = this.state.altitudeKm;
    const sinRho = R / (R + alt);
    const rhoRad = Math.asin(sinRho);
    let inEclipse = false;
    if (Math.abs(betaRad) <= rhoRad) {
      // Shadow half-angle
      const shadowHalfRad = Math.acos(Math.cos(rhoRad) / Math.cos(betaRad));
      const eclipseFraction = shadowHalfRad / Math.PI; // fraction of orbit in shadow
      // Center eclipse at phase 0 (tune so that fixed 0.65 maps to ~0.0 for backward compat, but now beta-aware)
      // Map orbitPhase 0..1 where 0 = subsolar noon, 0.5 = midnight; eclipse centered at 0.5
      const phaseFromMidnight = Math.abs(orbitPhase - 0.5);
      inEclipse = phaseFromMidnight < (eclipseFraction / 2);
    } else {
      inEclipse = false; // beta too high, sun never shadowed
    }
    this.state.inEclipse = inEclipse;
    // Update density per eclipse (JB2008/NRLMSISE 2008 proxy): eclipse ~2.1e-13 vs sun 4.8e-13
    this.state.spaceWeather.atmosphericDensityKgM3 = inEclipse ? 2.1e-13 : 4.8e-13;

    // ── 1a. Solar geometry (AUDIT FIX: sunAngleDeg was a write-once seed —
    // the "solar array sun tracking" wing animation and the panel-power ramp
    // were frozen). The wings single-axis-track the sun, so the residual
    // body-sun incidence is beta-driven and breathes with orbit phase:
    //   cos θ = √(1 − sin²β · sin²u),  u = 2π·phase from local noon.
    // θ ranges |β|..0° — near-normal illumination the whole sunlit arc, so
    // the WEB-B20 energy steady-state (sunlight net ≈ +25 W) is preserved.
    {
      const sinB = Math.sin(betaRad);
      const sinU = Math.sin(2 * Math.PI * orbitPhase);
      const cosTrack = Math.sqrt(Math.max(0, 1 - sinB * sinB * sinU * sinU));
      const sunIncDeg = (Math.acos(Math.min(1, cosTrack)) * 180) / Math.PI;
      // ±0.3° build-out stagger between the two wings (was 14.2 vs 14.8).
      this.state.solarArrays[0].sunAngleDeg = parseFloat((sunIncDeg + 0.3).toFixed(1));
      this.state.solarArrays[1].sunAngleDeg = parseFloat((sunIncDeg - 0.3).toFixed(1));
    }

    // Ground Station Pass Calculation — H-1 fix: passes now close after duration and re-schedule
    // Before: countdown → isInPass=true forever (no LOS). After: AOS window ~580-620s, then next pass ~orbitalPeriod - duration
    this.state.groundStations.forEach((gs) => {
      if (gs.isInPass) {
        // Currently in pass — count down remaining pass duration
        gs.passDurationSeconds = Math.max(0, gs.passDurationSeconds - stepSeconds);
        if (gs.passDurationSeconds <= 0) {
          // LOS: restore pass duration and schedule next AOS. Durations come
          // from the seed table (was a second hardcoded map duplicating it).
          const nominal = NOMINAL_PASS_DURATION_S[gs.id] ?? 580;
          gs.passDurationSeconds = nominal;
          gs.isInPass = false;
          // P1-06: Deterministic jitter from missionTime (Mulberry32 seeded) to avoid Math.random / LCG drift
          const jitter = (this.seededRandom(Math.round(this.state.missionTimeSeconds * 1000) + 9301) * 60 - 30); // -30..+30s
          const orbitalPeriodS = this.state.orbitalPeriodMin * 60;
          gs.nextPassInSeconds = Math.max(300, orbitalPeriodS - nominal + jitter);
          // If active station just set LOS, switch active to next station closest to AOS
          if (this.state.activeGroundStation.id === gs.id) {
            const next = this.state.groundStations
              .filter((g) => !g.isInPass)
              .sort((a, b) => a.nextPassInSeconds - b.nextPassInSeconds)[0];
            if (next) this.state.activeGroundStation = next;
          }
        }
      } else if (gs.nextPassInSeconds > 0) {
        gs.nextPassInSeconds = Math.max(0, gs.nextPassInSeconds - stepSeconds);
        if (gs.nextPassInSeconds === 0) {
          gs.isInPass = true;
          this.state.activeGroundStation = gs;
        }
      }
    });

    // M-10 fix: recompute look angles each tick (was static 142.4°/38.6°/785km forever)
    // Before: azimuth/elevation/slantRange set only in getInitialNominalState and never updated → HUD frozen
    this.state.groundStations.forEach((gs) => {
      const out = this.computeLookAngles(
        this.state.latitudeDeg,
        this.state.longitudeDeg,
        this.state.altitudeKm,
        gs.latitude,
        gs.longitude,
        gs.elevationM,
      );
      gs.azimuthDeg = out.azimuthDeg;
      gs.elevationDeg = out.elevationDeg;
      gs.slantRangeKm = out.slantRangeKm;
      // isInPass stays countdown-driven on purpose: it is the deterministic rehearsal
      // clock the AAR verdict reads. Elevation is recomputed above for display and for
      // the RF link budget below, but never overrides the pass model.
    });
    // Keep activeGroundStation reference in sync with recomputed values
    const activeId = this.state.activeGroundStation.id;
    const freshActive = this.state.groundStations.find((g) => g.id === activeId);
    if (freshActive) this.state.activeGroundStation = freshActive;

    // ── 1b. RF link state (AUDIT FIX: carrierLock was a write-once `true`) ─
    // The TTC beacon, the dish Lissajous sway and the ttc-lock strip all
    // animate off this field — frozen at seed they claimed lock forever,
    // disagreeing with the pass model that genuinely opens/closes windows.
    // Link budget now tracks slant range (free-space path loss grows with
    // range); outside a pass the receiver reads noise floor.
    {
      const ags = this.state.activeGroundStation;
      const linkUp = ags.isInPass && ags.elevationDeg >= ags.minElevationDeg;
      this.state.rf.carrierLock = linkUp;
      this.state.rf.rxSignalDbm = linkUp
        ? -parseFloat((60 + ags.slantRangeKm / 200).toFixed(1))
        : -120;
      this.state.rf.snrDb = linkUp
        ? Math.max(0, parseFloat((28 - ags.slantRangeKm / 500).toFixed(1)))
        : 0;
    }

    // 2. Solar Arrays
    const solarIrradiance = this.state.inEclipse ? 0 : 1361;
    this.state.solarArrays.forEach((panel, idx) => {
      if (this.state.inEclipse) {
        panel.voltageV = 0.2;
        panel.currentAmps = 0;
        panel.powerWatts = 0;
        panel.temperatureC = Math.max(-40, panel.temperatureC - 0.2 * stepSeconds);
      } else {
        const sunFactor = Math.cos((panel.sunAngleDeg * Math.PI) / 180);
        // H-5 / P1-06 fix: seeded deterministic noise (integer-rounded missionTime + panel idx)
        panel.voltageV = 32.0 + (this.seededRandom(Math.round(this.state.missionTimeSeconds * 1000) + idx * 7919) * 0.4 - 0.2);
        panel.currentAmps = (solarIrradiance / 1361) * 2.1 * sunFactor;
        panel.powerWatts = panel.voltageV * panel.currentAmps;
        panel.temperatureC = Math.min(65, panel.temperatureC + 0.1 * stepSeconds);
      }
    });

    const totalSolarPower = this.state.solarArrays.reduce((sum, p) => sum + p.powerWatts, 0);

    // 3. Process Active Faults
    // WEB-B2: run pending recovery tails first (exp decay toward nominal), so a
    // re-injected fault's ramp applied below always owns the telemetry.
    this.applyRecoveryTails(stepSeconds);
    let healthPenalty = 0;
    // T2-3: per-fault ledger of what each ACTIVE fault charged this tick. Rebuilt
    // fresh every update so a fault that dropped tier (or whose condition stopped
    // firing) records its real current contribution, not a historical high-water
    // mark. clearFault/clearAllFaults read this to snapshot the paid amount.
    const paidHealthPenalty = new Map<string, number>();
    // WEB-B20: fault-driven power accounting — reset every tick, re-armed by FAULT 2 and
    // consumed by the section-4 battery balance. Locals (not state) so they stay a pure
    // function of the active fault set and the Mulberry32 replay contract holds.
    let batteryFaultLoadWatts = 0;
    let batteryCell2ExtraAmps = 0;

    // FAULT 1: RW-2 Bearing Degradation — deterministic on missionTime not wall-clock
    if (this.activeFaults.has('RW2_BEARING_DEGRADATION')) {
      const fault = this.activeFaults.get('RW2_BEARING_DEGRADATION')!;
      const elapsedSec = this.state.missionTimeSeconds - (fault.startMissionTime ?? 0);
      const rw2 = this.state.reactionWheels.find(w => w.id === 2);

      if (rw2 && rw2.isActive) {
        // G2 Slice A: authored friction curve — initial coefficient, ramp rate and
        // saturation cap are all pack parameters now (defaults are the historical
        // literals 0.011 / 0.0015 / 0.085, so a pack that declares none of them
        // flies bit-identically to before). Current/temperature offsets re-base
        // on the authored initial coefficient, not on the old literal.
        const frictionInitial = typeof fault.params.friction_coeff_initial === 'number' ? fault.params.friction_coeff_initial : 0.011;
        const frictionRate = typeof fault.params.friction_rate_per_sec === 'number' ? fault.params.friction_rate_per_sec : 0.0015;
        const frictionTerminal = typeof fault.params.friction_coeff_terminal === 'number' ? fault.params.friction_coeff_terminal : 0.085;
        rw2.frictionCoeff = Math.min(frictionTerminal, frictionInitial + elapsedSec * frictionRate * fault.intensity);
        // H-5 / P1-06 fix: deterministic noise seeded by integer-rounded missionTime
        rw2.currentDrawAmps = 0.38 + (rw2.frictionCoeff - frictionInitial) * 35.0 + (this.seededRandom(Math.round(this.state.missionTimeSeconds * 1000) + 11) * 0.08 - 0.04);
        rw2.temperatureC = Math.min(78.0, 24.1 + (rw2.frictionCoeff - frictionInitial) * 650.0);
        rw2.speedRpm = Math.max(0, 1800 - (rw2.frictionCoeff > 0.03 ? (rw2.frictionCoeff - 0.03) * 12000 : 0) + (this.seededRandom(Math.round(this.state.missionTimeSeconds * 1000) + 13) * 40 - 20));

        if (rw2.currentDrawAmps > THRESHOLDS.rw2Current.critAmps || rw2.temperatureC > THRESHOLDS.rw2Temp.critC) {
          rw2.status = 'critical';
          healthPenalty += 35;
          paidHealthPenalty.set('RW2_BEARING_DEGRADATION', 35);
          this.triggerAlarmIfNotExists('adcs_rw2_critical', 'adcs', 'Reaction Wheel #2', 'critical', 'RW-2 High Current Spike & Bearing Thermal Anomaly', 'Deselect RW-2 and activate redundant RW-4.');
        } else {
          // DETERMINISM-1: the FOD rule is "N CONSECUTIVE frames" above the warning
          // current, so the debounce counter is the gate. It is engine-private state
          // and travels in TwinCheckpoint, or a restored twin would re-accumulate the
          // window from zero and drop an already-latched warning.
          //
          // DEFECT-1 (this branch): the counter was incremented ONLY inside this
          // arm and reset NOWHERE, so a frame that fell back below the warning
          // band kept its contribution to the window forever. That silently
          // dropped the "consecutive" half of the rule: measured pre-fix, three
          // excursions at I = 0.5522 / 0.5747 / 0.5776 A separated by
          // below-band frames latched `adcs_rw2_warn` on frames = 3, when only
          // one frame of each run was ever above 0.55 A. `isFodAdcsWarning`
          // already implements the correct `current > warn && frames >= N`
          // conjunction; the defect was entirely in what the engine counted, not
          // in the shared gate.
          //
          // The reset lives on the `else` of the warn/crit test so EVERY frame
          // that is not currently in the warning band breaks the run — including
          // frames where the wheel is inactive or the fault is absent, which the
          // `if (rw2 && rw2.isActive)` guard above skips entirely. A single
          // one-line reset placed under the guard cannot see those frames.
          const aboveWarningBand = rw2.currentDrawAmps > THRESHOLDS.rw2Current.warnAmps;
          if (!aboveWarningBand) {
            this.rw2CurrentWarningFrames = 0;
          } else {
            this.rw2CurrentWarningFrames = Math.min(
              THRESHOLDS.rw2Current.warnConsecutiveFrames,
              this.rw2CurrentWarningFrames + 1,
            );
            if (isFodAdcsWarning(rw2.currentDrawAmps, this.rw2CurrentWarningFrames)) {
              rw2.status = 'warning';
              healthPenalty += 15;
              paidHealthPenalty.set('RW2_BEARING_DEGRADATION', 15);
              this.triggerAlarmIfNotExists('adcs_rw2_warn', 'adcs', 'Reaction Wheel #2', 'warning', 'RW-2 Current Deviation Exceeds Nominal Envelope');
            }
          }
        }

        if (rw2.frictionCoeff > 0.04) {
          // H-5 / P1-06 fix: deterministic pitch perturbation
          this.state.attitude.pitchDeg += (this.seededRandom(Math.round(this.state.missionTimeSeconds * 1000) + 17) * 0.4 - 0.2) * stepSeconds * 10;
          this.state.attitude.ratesDegS[1] = 0.08 * fault.intensity;
        }
      }
    }

    // FAULT 2: Battery Cell 2 Thermal Runaway — deterministic
    if (this.activeFaults.has('BATTERY_CELL2_THERMAL_RUNAWAY')) {
      const fault = this.activeFaults.get('BATTERY_CELL2_THERMAL_RUNAWAY')!;
      const elapsedSec = this.state.missionTimeSeconds - (fault.startMissionTime ?? 0);
      const cell2 = this.state.battery.cells.find(c => c.id === 2);

      if (cell2 && cell2.status !== 'offline') {
        // G2 Slice B: authored thermal-runaway curve — heating rate, terminal
        // temperature cap and voltage decay are pack parameters now (defaults
        // are the historical literals 0.8 / 88.0 / 0.03, so packs that declare
        // none fly bit-identically). internal_short_resistance_ohm descoped:
        // the extra-current ramp below stays a fixed 0.05 A/s (WEB-B20).
        const heatingRate = typeof fault.params.exothermic_heating_rate_c_per_sec === 'number' ? fault.params.exothermic_heating_rate_c_per_sec : 0.8;
        const terminalTempC = typeof fault.params.terminal_temperature_c === 'number' ? fault.params.terminal_temperature_c : 88.0;
        const voltageDecay = typeof fault.params.voltage_decay_rate_v_per_sec === 'number' ? fault.params.voltage_decay_rate_v_per_sec : 0.03;
        cell2.temperatureC = Math.min(terminalTempC, 21.8 + elapsedSec * heatingRate * fault.intensity);
        cell2.voltageV = Math.max(2.1, 4.11 - elapsedSec * voltageDecay * fault.intensity);
        // WEB-B20: the runaway cell sinks extra current (internal soft short) on top of its
        // computed per-cell share — section 4 applies this add-on. Kept the 0.05 A/s ramp.
        batteryCell2ExtraAmps = Math.min(2.0, elapsedSec * 0.05) * fault.intensity;
        // WEB-B20: fault-driven bus load — the battery-module thermal-protection bank kicks
        // in as the cell cooks, adding up to ~12 W of demand (visible in netPowerWatts).
        batteryFaultLoadWatts = Math.min(12.0, elapsedSec * 0.8) * fault.intensity;

        // FOD rule: the EPS emergency is a CONJUNCTION — temperature AND low
        // voltage. The old branch fired on a raw `> 55` literal alone, so a hot
        // cell with a healthy 3.9 V raised bat_cell2_critical with no FOD basis.
        if (isFodBatteryEmergency(cell2.temperatureC, cell2.voltageV)) {
          cell2.status = 'critical';
          healthPenalty += 45;
          paidHealthPenalty.set('BATTERY_CELL2_THERMAL_RUNAWAY', 45);
          this.triggerAlarmIfNotExists('bat_cell2_critical', 'eps', 'Battery Cell #2', 'emergency', 'BAT-CELL-2 Thermal Runaway >55°C - BURST RISK', 'Isolate Cell #2 via SSR and engage load shedding.');
        } else if (isFodBatteryWarning(cell2.temperatureC)) {
          cell2.status = 'warning';
          healthPenalty += 20;
          paidHealthPenalty.set('BATTERY_CELL2_THERMAL_RUNAWAY', 20);
          // SEVERITY FIX (audit): a WARNING branch raised a CRITICAL alarm —
          // driving the red CRIT annunciator + critical tone while the
          // subsystem status said caution. Severity now matches the branch.
          this.triggerAlarmIfNotExists('bat_cell2_warn', 'eps', 'Battery Cell #2', 'warning', 'BAT-CELL-2 Over-Temperature Warning');
        }
      }
    }

    // FAULT 3: Star Tracker Lock Loss
    if (this.activeFaults.has('STAR_TRACKER_LOCK_LOSS')) {
      const fault = this.activeFaults.get('STAR_TRACKER_LOCK_LOSS')!;
      const st1 = this.state.starTrackers.find(s => s.id === 1);
      if (st1) {
        st1.locked = false;
        // Authored star-count floor (tracked_stars_drop_to) with the historical 1 default.
        st1.trackedStars = typeof fault.params.tracked_stars_drop_to === 'number' ? fault.params.tracked_stars_drop_to : 1;
        st1.validRate = false;
        st1.status = 'critical';
        healthPenalty += 25;
        paidHealthPenalty.set('STAR_TRACKER_LOCK_LOSS', 25);
        this.triggerAlarmIfNotExists('st1_loss', 'adcs', 'Star Tracker #1', 'critical', 'ST-1 Lost Inertial Star Lock - Pattern Match Failed', 'Switch navigation to ST-2 and reset ST-1 FPGA.');
        this.state.attitude.yawDeg += 0.08 * stepSeconds;
      }
    }

    // FAULT 4: RCS Cold-Gas Manifold Overpressure — M-1 fix (was injected by SCN-PROP-04 but had no
    // handler: tankPressureBar stayed nominal forever and the scenario showed no anomaly).
    // Physics: thermal soak from solar-array driver drives pressure ramp toward burst threshold.
    if (this.activeFaults.has('PROPULSION_OVERPRESSURE')) {
      const fault = this.activeFaults.get('PROPULSION_OVERPRESSURE')!;
      const elapsed = this.state.missionTimeSeconds - (fault.startMissionTime ?? 0);
      const prop = this.state.propulsion;

      // Ramp the authored rate (pressure_ramp_rate_bar_per_sec, default 0.12 bar/s)
      // toward the authored terminal pressure (terminal_pressure_bar, default 24.5 bar)
      // minus accumulated vented pressure (P0-03).
      const rampRate = typeof fault.params.pressure_ramp_rate_bar_per_sec === 'number' ? fault.params.pressure_ramp_rate_bar_per_sec : 0.12;
      const terminalPressure = typeof fault.params.terminal_pressure_bar === 'number' ? fault.params.terminal_pressure_bar : 24.5;
      // G2 Slice C: authored burst guard (burst_threshold_bar). The default
      // (30 bar) sits above every shipped pack's terminal pressure, so packs
      // that do not author the key fly bit-identically. A pack that authors
      // it is declaring ITS burst line — the engine raising the critical tier
      // of its own alarm at that pressure is honouring a pack parameter, not
      // inventing a rulebook tier (the prohibition the warn branch below
      // records applies to engine-invented thresholds, not authored ones).
      const burstThreshold = typeof fault.params.burst_threshold_bar === 'number' ? fault.params.burst_threshold_bar : 30.0;
      const unventedPressure = 18.2 + elapsed * rampRate * fault.intensity;
      prop.tankPressureBar = Math.max(12.0, Math.min(terminalPressure, unventedPressure - this.propulsionPurgeReliefBar));
      prop.chamberTempC = Math.min(48.0, 21.0 + elapsed * 0.35 * fault.intensity);
      prop.valveState = 'Closed';

      if (prop.tankPressureBar >= burstThreshold) {
        prop.status = 'critical';
        healthPenalty += 20;
        paidHealthPenalty.set('PROPULSION_OVERPRESSURE', 20);
        this.triggerAlarmIfNotExists('prop_overpressure_warn', 'propulsion', 'RCS Propellant Manifold', 'critical', 'RCS Manifold Burst Threshold Reached - Venting Imminent', 'Uplink PROPULSION_PURGE_VALVE to vent through secondary thruster nozzle.');
      } else if (prop.tankPressureBar > THRESHOLDS.tankPressure.warnBar) {
        // FOD rulebook authors a propulsion WARNING tier only. There is no critical
        // pressure in the rulebook, so the engine declares no emergency tier and
        // raises no crit alarm — inventing one here contradicted the shared rulebook.
        prop.status = 'warning';
        healthPenalty += 20;
        paidHealthPenalty.set('PROPULSION_OVERPRESSURE', 20);
        this.triggerAlarmIfNotExists('prop_overpressure_warn', 'propulsion', 'RCS Propellant Manifold', 'warning', 'RCS Manifold Overpressure >21 Bar (Nominal <18)', 'Uplink PROPULSION_PURGE_VALVE to vent through secondary thruster nozzle.');
      }
    }

    // FAULT 5 (G2): TT&C Carrier Link Loss — the S-band transponder's power
    // amplifier fails. The on-board witness is TX POWER (comms-tx): the
    // transponder's own transmitter telemetry, generated on the spacecraft and
    // therefore visible regardless of pass geometry — unlike SNR, which is 0
    // both healthy and faulted outside a pass and so cannot distinguish a dead
    // transponder there. The downlink SNR/rate collapse is applied on top, and
    // only meaningfully differs during a pass (a dead PA in a pass is a real
    // loss of link; outside one there was no link to lose).
    if (this.activeFaults.has('COMMS_LINK_LOSS')) {
      const fault = this.activeFaults.get('COMMS_LINK_LOSS')!;
      const elapsedSec = this.state.missionTimeSeconds - (fault.startMissionTime ?? 0);
      const dropRate = typeof fault.params.drop_rate_db_per_sec === 'number' ? fault.params.drop_rate_db_per_sec : 1.5;
      const floorDb = typeof fault.params.link_down_to_db === 'number' ? fault.params.link_down_to_db : 0;

      // TX power ramps from the nominal 30 dBm toward the declared floor. This
      // is the pass-independent observable the FDIR detect step reads.
      const txNominal = 30;
      const txTarget = Math.max(floorDb, txNominal - elapsedSec * dropRate * fault.intensity);
      this.state.rf.txPowerDbm = Math.max(0, parseFloat(txTarget.toFixed(1)));

      // Downlink effects, gated to when there is a link to lose: inside a pass
      // the SNR collapses to the floor and carrier lock drops; outside one the
      // pass model already reads noise floor and the fault changes nothing here.
      const inPass = this.state.activeGroundStation?.isInPass === true;
      if (inPass) {
        this.state.rf.snrDb = Math.max(0, Math.min(this.state.rf.snrDb, parseFloat(txTarget.toFixed(1))));
        this.state.rf.carrierLock = this.state.rf.snrDb >= 3;
        if (!this.state.rf.carrierLock) {
          this.state.rf.rxSignalDbm = -120;
          this.state.rf.bitErrorRate = 1e-1;
          this.state.rf.downlinkDataRateKbps = 0;
        }
      }

      if (this.state.rf.txPowerDbm < 20) {
        healthPenalty += 30;
        paidHealthPenalty.set('COMMS_LINK_LOSS', 30);
        this.triggerAlarmIfNotExists('comms_link_critical', 'comms', 'S-Band Transponder', 'critical', 'TT&C Transponder PA Failure - TX Power Collapsed', 'Uplink COMMS_REACQUIRE_SIGNAL to re-acquire the carrier.');
      }
    }

    // FAULT 6 (G2): Power Rail Failure — a regulated bus segment loses regulation.
    // The witness is the BUS VOLTAGE channel (eps-bus-v), which is on-board
    // telemetry: it reads the same inside or outside a ground pass, so the fault
    // is visible whenever it happens (the wave-11 lesson). The arm drives the bus
    // down from the regulated 28 V toward the declared floor; below the rulebook
    // redline (24 V, the same number the eps-bus-v strip already polices) it is a
    // bus undervoltage emergency. Deterministic on missionTime; no RNG.
    if (this.activeFaults.has('POWER_RAIL_FAILURE')) {
      const fault = this.activeFaults.get('POWER_RAIL_FAILURE')!;
      const elapsedSec = this.state.missionTimeSeconds - (fault.startMissionTime ?? 0);
      const dropRate = typeof fault.params.rail_drop_rate_v_per_sec === 'number' ? fault.params.rail_drop_rate_v_per_sec : 2.0;
      const floorV = typeof fault.params.bus_voltage_floor_v === 'number' ? fault.params.bus_voltage_floor_v : 22.0;
      const nominalBusV = 28.12;
      this.state.battery.busVoltageV = Math.max(floorV, parseFloat((nominalBusV - elapsedSec * dropRate * fault.intensity).toFixed(2)));

      // 24 V is the eps-bus-v channel's published redlineLow
      // (data/channelCatalog.ts), not an invented tier: the rulebook exposes no
      // bus-undervoltage threshold object, so the alarm fires exactly where the
      // operator's own strip turns red.
      if (this.state.battery.busVoltageV < 24) {
        healthPenalty += 35;
        paidHealthPenalty.set('POWER_RAIL_FAILURE', 35);
        this.triggerAlarmIfNotExists('eps_bus_undervoltage', 'eps', 'Power Distribution Unit', 'critical', '28V Bus Undervoltage - Rail Segment Failed', 'Uplink EPS_RESTORE_BUS_SEGMENT to reconnect the failed rail.');
      }
    }

    // FAULT 7 (G2): Sensor Rail Dropout — a SENSOR's own supply rail collapses.
    // The faulted sensor is the BATTERY CELL-1 THERMOMETER: it loses its
    // excitation rail and its reading falls to an open-circuit floor, while the
    // main 28 V bus, the arrays, the pack and every other channel stay healthy.
    // That distinction is the whole point of this fault versus POWER_RAIL_FAILURE:
    // there the BUS channel moves, here ONE sensor channel dies.
    //
    // The witness is eps-batt-t (BATT CELL-1 TEMP), which extracts
    // battery.cells[id=1].temperatureC — on-board state computed everywhere in
    // update() with NO RF/pass term in its path, so the healthy-vs-faulted delta
    // is identical inside and outside a ground pass (wave-11's SNR arm failed
    // exactly here: SNR is 0 both states outside a pass). Deterministic on
    // missionTime; no RNG.
    //
    // The default ramp (1.2 °C/s) is sized so the reading reaches its -5 °C
    // redline in ~22 s of MAINTAINED dropout, which is what makes the alarm
    // reachable inside the shared 25 s registry drive. A real thermistor loses
    // excitation in well under a second; 1.2 °C/s is the decay of the reading a
    // failed sensor reports as its filter settles, not a physical cooling rate,
    // and the parameter lets a pack slow it for a longer detect drill.
    if (this.activeFaults.has('SENSOR_RAIL_DROPOUT')) {
      const fault = this.activeFaults.get('SENSOR_RAIL_DROPOUT')!;
      const elapsedSec = this.state.missionTimeSeconds - (fault.startMissionTime ?? 0);
      const dropRate = typeof fault.params.sensor_temp_drop_c_per_sec === 'number' ? fault.params.sensor_temp_drop_c_per_sec : 1.2;
      const floorC = typeof fault.params.sensor_temp_floor_c === 'number' ? fault.params.sensor_temp_floor_c : -18.0;
      const cell1 = this.state.battery.cells.find(c => c.id === 1);
      if (cell1) {
        const nominalC = 21.4;
        cell1.temperatureC = Math.max(floorC, parseFloat((nominalC - elapsedSec * dropRate * fault.intensity).toFixed(2)));

        // -5 °C is the eps-batt-t channel's OWN published redlineLow
        // (data/channelCatalog.ts:45), the same rule the operator's strip
        // already enforces — not an invented tier. The cells themselves are
        // fine; this is the instrument reporting a dead rail, so the alarm text
        // names the RAIL, not a thermal event on the battery.
        if (cell1.temperatureC < -5) {
          healthPenalty += 30;
          paidHealthPenalty.set('SENSOR_RAIL_DROPOUT', 30);
          this.triggerAlarmIfNotExists('eps_sensor_rail_dropout', 'eps', 'Battery Cell #1 Thermistor', 'critical', 'Cell-1 Thermistor Rail Dead - Reading At Open-Circuit Floor', 'Uplink EPS_CYCLE_SENSOR_RAIL to re-energise the sensor rail.');
        }
      }
    }
    // T2-3: publish the tick's per-fault ledger. A fault whose arm is active but whose
    // condition did not fire this tick charged 0 — recorded as 0 so a clear cannot
    // charge a tier the fault is no longer paying. Retired faults (no longer in
    // activeFaults) drop out here as well as on their explicit clear.
    this.faultPaidHealthPenalty = paidHealthPenalty;
    // — a 78 °C RW-2 bearing fault left the FLIR "reaction-wheel bay" node
    // at its 23.5 °C commissioning value, so the thermal view could never
    // show a fault heating its hardware). Each node relaxes toward the
    // hardware it names; τ = 20 s keeps transients smooth and the whole
    // block is a pure function of (state, dt) — replay-deterministic.
    {
      const relax = 1 - Math.exp(-stepSeconds / 20);
      const nodeTarget = (id: string, target: number): void => {
        const node = this.state.thermalNodes.find((n) => n.id === id);
        if (node) node.temperatureC = parseFloat((node.temperatureC + (target - node.temperatureC) * relax).toFixed(3));
      };
      const maxCellTemp = Math.max(...this.state.battery.cells.filter((c) => c.status !== 'offline').map((c) => c.temperatureC), 21.0);
      const maxRwTemp = Math.max(...this.state.reactionWheels.filter((w) => w.isActive).map((w) => w.temperatureC), 19.5);
      nodeTarget('BAT', maxCellTemp);
      nodeTarget('RW_BOX', maxRwTemp);
      nodeTarget('PROPULSION', this.state.propulsion.chamberTempC);
      // The S-band amplifier self-heats while the downlink carries traffic.
      nodeTarget('TX_S_BAND', this.state.rf.carrierLock ? 42.0 : 34.2);
      // Payload relaxes back after load-shedding cooled it (the shed branch
      // below still drives the fast fall; this owns the recovery).
      nodeTarget('PAYLOAD', 18.2);
    }

    // ── 3c. ADCS attitude propagation (AUDIT FIX: rates were never ─────────
    // integrated into the angles — the HUD compass, the model rotation and
    // the gnc-roll/pitch strips were frozen at their seed values, so the
    // "digital twin" never visibly moved). Small-angle Euler integration
    // with wrap, plus a first-order control loop around mode-appropriate
    // commanded rates and a gravity-gradient-style disturbance bias.
    // Fault branches above OWN ratesDegS by direct assignment every tick —
    // they re-assert against this loop, so fault excursions still dominate
    // while a fault is active, and the recovery tails still converge.
    {
      const att = this.state.attitude;
      const ang = [att.rollDeg, att.pitchDeg, att.yawDeg];
      const tauCtrl = 8;                    // control authority (s)
      const kAtt = 0.0015;                  // pointing P gain (°/s per ° error)
      const distAmp = 0.0012;               // disturbance rate bias (°/s)
      const kCtrl = 1 - Math.exp(-stepSeconds / tauCtrl);
      const th2 = 2 * Math.PI * orbitPhase;
      for (let i = 0; i < 3; i++) {
        let cmd: number;
        switch (att.mode) {
          case 'SafeHold':
            cmd = 0.01;                     // commanded slow tumble
            break;
          case 'Detumbling':
            cmd = 0;                        // rate nulling, no pointing
            break;
          case 'Manual':
            cmd = att.ratesDegS[i];         // loop has no authority
            break;
          case 'NadirPointing':
            cmd = -kAtt * (ang[i] - ATT_NOMINAL_DEG[i]) + distAmp * Math.sin(th2 + (i * 2 * Math.PI) / 3);
            break;
          case 'SunPointing':
          case 'TargetTracking': {
            // T2-B1: sampled-target hold. The target is the commissioning seed
            // plus a mode-specific fixed offset (sun/target geometry reduced to
            // its minimum honest form: a distinct hold target), so these modes
            // fly their own trajectory instead of silently riding the nadir law.
            const targetDeg = ATT_NOMINAL_DEG[i] + (att.mode === 'SunPointing' ? ATT_SUN_OFFSET_DEG[i] : ATT_TARGET_OFFSET_DEG[i]);
            cmd = -kAtt * (ang[i] - targetDeg);
            break;
          }
          default: {
            // Every advertised mode is modelled above (SafeHold / Detumbling /
            // Manual) or refused at the command face; this branch is dead for
            // any mode the command path admits. Keeping the nadir law here
            // means a future mode can never silently fly a false ACK.
            const err = ang[i] - ATT_NOMINAL_DEG[i];
            cmd = -kAtt * err + distAmp * Math.sin(th2 + (i * 2 * Math.PI) / 3);
            break;
          }
        }
        att.ratesDegS[i] = parseFloat((att.ratesDegS[i] + (cmd - att.ratesDegS[i]) * kCtrl).toFixed(5));
        ang[i] = wrap180(ang[i] + att.ratesDegS[i] * stepSeconds);
      }
      att.rollDeg = parseFloat(ang[0].toFixed(3));
      att.pitchDeg = parseFloat(ang[1].toFixed(3));
      att.yawDeg = parseFloat(ang[2].toFixed(3));
    }

    // 4. Battery State Update — WEB-B20 fix: ONE coherent power topology (replaces the M-2
    // mix that summed cell voltages (series) AND cell currents (parallel), then multiplied
    // the 7.4 A sum by the 28 V bus → ~208 W demand vs ~130 W solar → SOC drained ~25 %/h
    // with no faults).
    //
    // Topology: FOUR PARALLEL cell strings feeding a regulated 28 V bus; accounting is
    // LOAD-SIDE in watts and every equation below uses exactly ONE voltage:
    //   loadDemandWatts  = ORBITDECK_BASE_LOAD_W + fault loads (− payload when shedding) [W]
    //   totalCurrentAmps = loadDemandWatts / busVoltageV      ← 28 V BUS equation
    //   currentDrawAmps  = totalCurrentAmps / active strings  ← per-cell share (≈0.93 A)
    //   netPowerWatts    = totalSolarPower − loadDemandWatts  ← W vs W, voltage-free
    //   SOC delta integrates Wh against the NOMINAL pack voltage (14.8 V) — the only
    //   place the pack voltage appears.
    // T2-5: totalVoltageV is the ACTIVE cell-voltage SUM (≈16.5 V display telemetry).
    // The strings are in PARALLEL — each cell carries a share of the bus current at its
    // own ~4.1 V — so this sum is NOT a series stack and never enters the math: reading
    // totalVoltageV × totalCurrentAmps as pack power gives ≈61.5 W against the 105 W the
    // bus equation actually paid. The power identity is busVoltageV × totalCurrentAmps.
    // Steady-state numbers (no faults): sunlight net ≈ +25 W (SOC charges ~8.4 %/h);
    // eclipse −105 W (−35.5 %/h on the 20 Ah × 14.8 V = 296 Wh pack).
    let loadDemandWatts = ORBITDECK_BASE_LOAD_W + batteryFaultLoadWatts;
    if (this.loadSheddingActive) {
      // WEB-B20: shedding is a demand-side reduction — the payload (≈30 W of the base load)
      // is powered down; the per-cell draws below follow the reduced bus demand.
      loadDemandWatts = Math.max(0, loadDemandWatts - ORBITDECK_SHED_SAVINGS_W);
      const payloadNode = this.state.thermalNodes.find((n) => n.id === 'PAYLOAD');
      if (payloadNode) payloadNode.temperatureC = Math.max(12.0, payloadNode.temperatureC - 0.5 * stepSeconds * 10);
    }
    const activeCells = this.state.battery.cells.filter(c => c.status !== 'offline');
    // [28 V BUS equation] I = P / V on the regulated bus.
    const busCurrentAmps = loadDemandWatts / this.state.battery.busVoltageV;
    this.state.battery.totalCurrentAmps = busCurrentAmps;
    // Active cell-voltage SUM (parallel strings' display telemetry, ≈16.5 V) — deliberately
    // not used above: the strings share bus current at ~4.1 V each, they do not stack.
    this.state.battery.totalVoltageV = activeCells.reduce((sum, c) => sum + c.voltageV, 0);
    // Per-cell draw: the bus current shared across the active parallel strings, plus the
    // thermal-runaway soft-short add-on on cell 2. Offline cells draw 0 (SSR bypassed).
    const perCellShareAmps = activeCells.length > 0 ? busCurrentAmps / activeCells.length : 0;
    this.state.battery.cells.forEach((c) => {
      if (c.status === 'offline') return;
      c.currentDrawAmps = perCellShareAmps + (c.id === 2 ? batteryCell2ExtraAmps : 0);
    });

    this.state.battery.netPowerWatts = totalSolarPower - loadDemandWatts;

    // [14.8 V PACK equation] Wh capacity = capacityAh × nominal 4S pack voltage.
    const packCapacityWh = this.state.battery.capacityAh * ORBITDECK_PACK_NOMINAL_V;
    const socDeltaPct = (this.state.battery.netPowerWatts / packCapacityWh) * 100 * (stepSeconds / 3600);
    this.state.battery.stateOfChargePct = Math.max(5, Math.min(100, this.state.battery.stateOfChargePct + socDeltaPct));

    // 5. Global Health — L-7 fix: combine the live fault penalty with the stale bucket
    // (transferred by clearFault) and let it decay exponentially. dt = 0.1s, half-life ≈ 1.4s
    // gives a ~7-10s recovery tail. Health never drops below 5 (instrumentation floor).
    const totalPenalty = healthPenalty + this.staleHealthPenalty;
    this.state.globalHealth = Math.max(5, 100 - totalPenalty);
    this.staleHealthPenalty = Math.max(0, this.staleHealthPenalty * (1 - stepSeconds * 0.5));
    this.state.activeAlarmsCount = this.alarms.filter(a => !a.cleared).length;

    return this.state;
  }

  // M-5 fix: typed subsystem/severity (was any) → enforces SubsystemType and AlarmItem severity
  private triggerAlarmIfNotExists(id: string, subsystem: SubsystemType, component: string, severity: AlarmItem['severity'], title: string, suggestedAction?: string) {
    if (!this.alarms.some(a => a.id === id && !a.cleared)) {
      this.alarms.unshift({
        id,
        timestamp: this.state.timestamp,
        subsystem,
        component,
        severity,
        title,
        message: `${component}: Anomalous telemetry signature detected. Immediate verification required.`,
        acknowledged: false,
        cleared: false,
        suggestedAction,
      });
      if (!this.silent) audioManager.playCriticalAlarm();
    }
  }

  // H-5 fix: deterministic PRNG seeded by missionTime (replaces Math.random for replay determinism)
  // Mulberry32 — fast, 32-bit, deterministic for given seed; returns 0..1
  private seededRandom(seed: number): number {
    let t = (seed + 0x6d2b79f5) | 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // M-10 helper: compute azimuth/elevation/slantRange from sat to ground station.
  // Architecture pass: the spherical-Earth math moved verbatim to
  // utils/orbitalGeometry (was one of three hand-copied implementations);
  // the 0.1° / 0.1 km display rounding stays HERE so the numbers the engine
  // derives from these angles do not change. (`tests/unit/physicsGolden.test.ts`
  // pins the run's invariants, not the rounded values themselves — it would not
  // catch a rounding edit; the rounding is kept for display parity.)
  private computeLookAngles(
    satLatDeg: number,
    satLngDeg: number,
    satAltKm: number,
    gsLatDeg: number,
    gsLngDeg: number,
    gsElevM: number,
  ): { azimuthDeg: number; elevationDeg: number; slantRangeKm: number } {
    const raw = lookAngles(satLatDeg, satLngDeg, satAltKm, gsLatDeg, gsLngDeg, gsElevM);
    return {
      azimuthDeg: parseFloat(raw.azimuthDeg.toFixed(1)),
      elevationDeg: parseFloat(raw.elevationDeg.toFixed(1)),
      slantRangeKm: parseFloat(raw.slantRangeKm.toFixed(1)),
    };
  }

  // I2: test helper — altitude-aware SAA check (exposed for unit tests).
  // Altitude band 200-600 km: deliberately wider than the 200-500 km inner-belt
  // figure in Space Weather & SAA Environment.md, because every bus in
  // spacecraftModels.ts orbits 505-535 km. Kept identical to the band in update()
  // so the live flag and this helper cannot disagree.
  public isInSaaRegion(latDeg: number, lngDeg: number, altKm: number): boolean {
    const altInBand = altKm >= 200 && altKm <= 600;
    return altInBand && latDeg < 0 && latDeg > -50 && (lngDeg > 270 || lngDeg < 40);
  }

  private addAlarm(subsystem: SubsystemType, component: string, severity: AlarmItem['severity'], title: string) {
    this.alarms.unshift({
      id: `alarm_${Math.round(this.state.missionTimeSeconds * 1000)}_${++this.alarmSequenceId}`,
      timestamp: this.state.timestamp,
      subsystem,
      component,
      severity,
      title,
      message: `${component}: Status transition event logged.`,
      acknowledged: false,
      cleared: false,
    });
    if (!this.silent) audioManager.playWarningBeep();
  }

  public acknowledgeAlarm(id: string): void {
    const alarm = this.alarms.find(a => a.id === id);
    if (alarm && !alarm.acknowledged) {
      alarm.acknowledged = true;
      // Same clock as the raise stamp (state.timestamp = Date.now() in update()):
      // ack latency is only meaningful as acknowledgedAt - timestamp on ONE clock.
      alarm.acknowledgedAt = this.state.timestamp;
    }
  }

  public getAlarms(): AlarmItem[] {
    return structuredClone(this.alarms);
  }

  /** Adopt an externally supplied alarm list (failover parity, M2).
   *  restoreCheckpoint() clears the alarm list, so a transport that seeds a twin
   *  from a snapshot must feed the carried list back — otherwise the twin has no
   *  alarms and every later acknowledgeAlarm(id) is a silent no-op. Deep-cloned
   *  for the same reason getAlarms() clones: the caller's array is transport-owned
   *  and a later mutation there must not reach into twin state. */
  public setAlarms(list: AlarmItem[]): void {
    this.alarms = structuredClone(list);
  }

  /** @internal — worker transport only. postMessage structured-clones its
   *  payload once; handing it the already-cloned getAlarms() copy made the
   *  10 Hz snapshot path clone the alarm list TWICE per tick for nothing. */
  public getAlarmsRef(): readonly AlarmItem[] {
    return this.alarms;
  }

  public getState(): SatelliteState {
    return structuredClone(this.state);
  }

  // H-8 fix: single source of truth for render-safe clone (was duplicated in App.tsx:121-140 and hook)
  // Before: callers had to choose getState (deep structuredClone 1Hz) vs getStateRef (mutable) vs manual shallow copy (App)
  // → easy to pick wrong and reintroduce aliasing. After: use getStateForRender for 10Hz render path (efficient shallow+array clone),
  // getState for history/AAR deep clone, getStateRef only for tests that need mutable ref (marked @internal).
  public getStateForRender(): SatelliteState {
    const s = this.state;
    return {
      ...s,
      attitude: {
        ...s.attitude,
        ratesDegS: [...s.attitude.ratesDegS],
        targetQuat: [...s.attitude.targetQuat],
        estimatedQuat: [...s.attitude.estimatedQuat],
      },
      battery: { ...s.battery, cells: s.battery.cells.map((c) => ({ ...c })) },
      reactionWheels: s.reactionWheels.map((w) => ({ ...w })),
      magnetorquers: s.magnetorquers.map((m) => ({ ...m })),
      starTrackers: s.starTrackers.map((st) => ({ ...st, quaternion: [...st.quaternion] })),
      thermalNodes: s.thermalNodes.map((n) => ({ ...n })),
      solarArrays: s.solarArrays.map((p) => ({ ...p })),
      groundStations: s.groundStations.map((g) => ({ ...g })),
      activeGroundStation: { ...s.activeGroundStation },
      spaceWeather: { ...s.spaceWeather },
      propulsion: { ...s.propulsion },
      rf: { ...s.rf },
    } as SatelliteState;
  }

  /** @internal — mutable ref for tests/advanced consumers; do not mutate outside physicsEngine */
  public getStateRef(): SatelliteState {
    return this.state;
  }

  // Ground-track fix: expose wall-clock mission start so any consumer rendering an
  // SGP4-derived ground track can derive a single epoch that's coherent with the
  // live marker (which also uses missionStartTime + missionTimeSeconds*1000).
  // Before, OrbitGroundTrackMap mixed Date.now() with missionTimeSeconds, so the
  // polyline slid at ~2x the live marker.
  public getMissionStartMs(): number {
    return this.missionStartTime;
  }

  // ─── ADV-01: deterministic time-travel — full-state checkpoint/restore ────
  //
  // The physics is pure apart from wall-clock (proven by determinismRun.test.ts
  // + the Mulberry32 replay contract): the per-call RNG is seeded from mission
  // time (no cursor), SGP4 derives from missionStartTime + missionTimeSeconds,
  // and update()'s Date.now() write is display metadata only. A branch twin can
  // therefore be re-instantiated and fast-forwarded to a history frame with
  // bit-identical trajectory from that point on.
  //
  // recoveryTails are closures over internals (not serializable), so restore
  // DROPS them and instead synthesizes a one-shot tail per affected subsystem
  // from the checkpointed degraded values toward the nominal targets — the
  // same deterministic approach() decay the live run used. Post-clear
  // telemetry therefore recovers in the branch/baseline too, instead of
  // freezing at the fork's degraded readings for the whole horizon.

  /** Opaque full-state checkpoint (deep-cloned; safe to hold long-term). */
  public exportCheckpoint(): TwinCheckpoint {
    return this.exportCheckpointShell(structuredClone(this.state));
  }

  /** @internal — worker snapshot path only (3D-I2).
   *
   *  Identical payload to exportCheckpoint() EXCEPT `state` is the engine's
   *  live reference rather than a clone. The caller exists to hand the object
   *  straight to postMessage, which structured-clones the whole message once;
   *  because the snapshot carries this same reference in `msg.state`,
   *  structured clone's internal-reference preservation makes the wire
   *  serialise the state graph ONCE while `msg.state` and
   *  `msg.checkpoint.state` still arrive as one shared (safe) copy on the
   *  main thread. The standalone deep clone exportCheckpoint() performs was
   *  pure overhead there: it turned one wire copy into two.
   *
   *  Do NOT expose this to callers who hold the checkpoint past the next
   *  tick — it aliases the live state, which is why it is @internal and
   *  named for its one consumer. */
  public exportCheckpointForPostMessage(): TwinCheckpoint {
    return this.exportCheckpointShell(this.state);
  }

  /** The checkpoint payload both export variants share (3D-I2). `activeFaults`
   *  is shallow-copied per entry — as exportCheckpoint always did — so the
   *  variants cannot drift apart. */
  private exportCheckpointShell(state: SatelliteState): TwinCheckpoint {
    return {
      version: CHECKPOINT_VERSION,
      state,
      activeFaults: [...this.activeFaults.values()].map((f) => ({ ...f })),
      alarmSequenceId: this.alarmSequenceId,
      staleHealthPenalty: this.staleHealthPenalty,
      loadSheddingActive: this.loadSheddingActive,
      propulsionPurgeReliefBar: this.propulsionPurgeReliefBar,
      rw2CurrentWarningFrames: this.rw2CurrentWarningFrames,
      // T2-3: the per-fault paid-penalty ledger is part of the health state a
      // clear consumes. Without it, a branch fork that clears an ACTIVE fault
      // before its first tick (a clear AT the fork frame) would charge 0 —
      // snapping the gauge up instead of decaying it from what the run paid.
      faultPaidHealthPenalty: Object.fromEntries(this.faultPaidHealthPenalty),
      tickIndex: this.tickIndex,
      // 3D-I4: the epoch this state was produced under. Stamped HERE — the one
      // shell both export variants share — so exportCheckpoint and
      // exportCheckpointForPostMessage can never disagree about it.
      missionStartMs: this.missionStartTime,
    };
  }

  /**
   * Restore a checkpoint produced by exportCheckpoint. Used by the branch
   * simulator (ADV-01) to seed a what-if twin from a history frame. Not
   * intended to rewind the LIVE twin. The SGP4 propagator is re-initialized
   * from the CHECKPOINTED spacecraft model so the branch propagates the
   * vehicle the run actually flew, not whatever model the constructor seeded.
   */
  public restoreCheckpoint(cp: TwinCheckpoint): void {
    // 3D-I5: refuse a payload from a schema we do not understand. Defaulting
    // fields across a version boundary yields a wrong-but-plausible twin;
    // a loud refusal at the boundary is the honest failure. An ABSENT version
    // is accepted as v1 (checkpoints written before versioning existed are
    // the shape v1 describes) — only an explicitly different version fails.
    if (cp.version !== undefined && cp.version !== CHECKPOINT_VERSION) {
      throw new Error(
        `checkpoint version ${cp.version} is not supported (engine requires ${CHECKPOINT_VERSION}); ` +
        'this checkpoint was written by a different engine schema and cannot be restored faithfully',
      );
    }
    this.state = structuredClone(cp.state);
    this.activeFaults = new Map(cp.activeFaults.map((f) => [f.type, { ...f, params: { ...(f.params ?? {}) } }]));
    // DETERMINISM-1: a latched alarm is part of the twin's observable state, so a
    // restored twin that keeps the debounce counter must keep the alarm it latched.
    // (restoreCheckpoint still starts from an empty list — the caller that owns a
    // failover seed is responsible for feeding the list back via setAlarms.)
    this.alarms = [];
    this.alarmSequenceId = cp.alarmSequenceId;
    this.staleHealthPenalty = cp.staleHealthPenalty;
    this.loadSheddingActive = cp.loadSheddingActive;
    this.propulsionPurgeReliefBar = cp.propulsionPurgeReliefBar;
    this.rw2CurrentWarningFrames = cp.rw2CurrentWarningFrames ?? 0;
    // T2-3: restore the paid-penalty ledger so a clear immediately after a
    // restore charges what the checkpointed run was actually paying (absent in
    // payloads written before the field existed — those restore with an empty
    // ledger, and the first tick repopulates it from the active fault arms).
    this.faultPaidHealthPenalty = new Map(Object.entries(cp.faultPaidHealthPenalty ?? {}));
    this.tickIndex = cp.tickIndex ?? 0;
    // 3D-I4 (remainder): restore the mission epoch the checkpointed state was
    // produced under. SGP4 and the eclipse geometry derive from
    // `missionStartTime + missionTimeSeconds*1000` (update()), so a twin that
    // restores state but keeps its OWN construction clock re-derives the
    // ground track from the wrong instant — the failover teleport (measured:
    // ~75 deg along-track on the first tick, eclipse phase off by ~21% of an
    // orbit). Absent field -> keep current: payloads written before the field
    // existed cannot name their epoch (v1 compat; CHECKPOINT_VERSION stays 2
    // because the field is additive — see its doc).
    if (typeof cp.missionStartMs === 'number' && Number.isFinite(cp.missionStartMs)) {
      this.missionStartTime = cp.missionStartMs;
    }
    this.recoveryTails.clear();
    this.initPropagatorForModel(this.state.spacecraftModel);
    // T2-2: synthesize one-shot recovery tails when the checkpointed telemetry is
    // still degraded (fork within ~10 s of a real clear/spare-switch). The tail
    // SET and their decay behaviour come from buildRecoveryTail — the same
    // factory the clear path uses — so the two paths cannot drift apart again.
    // (The pre-fix restore path hand-copied only the rw2/cell2/prop/st tails;
    // a checkpoint captured mid-tail for comms, bus, sensor or the RW-4 spin-up
    // restored the degraded readings with no tail and no active fault to
    // re-write them — the WEB-B2 freeze class through the restore path.)
    this.synthesizeTailsForDegradedState();
  }

  /**
   * T2-2: schedule a recovery tail for every subsystem whose checkpointed
   * telemetry is still degraded and whose fault is NOT active (an active fault
   * arm re-writes its own telemetry every tick and owns it — a tail here would
   * be redundant at best and conflicting at worst). Each trigger reads the SAME
   * degraded readings the owning fault arm writes, mirroring the conditions
   * restoreCheckpoint always used for its original four tails. Deterministic
   * pure function of state — no RNG, no wall clock.
   */
  private synthesizeTailsForDegradedState(): void {
    // RW-2: friction / draw / temperature away from the seed nominals. (No
    // active-fault guard, matching the original restore behaviour: with the
    // fault live, applyRecoveryTails runs BEFORE the ramp, so the ramp wins.)
    const rw2 = this.state.reactionWheels.find(w => w.id === 2);
    if (rw2 && (
      Math.abs(rw2.frictionCoeff - 0.011) > 0.0015 ||
      Math.abs(rw2.currentDrawAmps - (rw2.isActive ? 0.38 : 0)) > 0.03 ||
      Math.abs(rw2.temperatureC - 24.1) > 0.5
    )) {
      const tail = this.buildRecoveryTail('rw2_recovery');
      if (tail) this.recoveryTails.set('rw2_recovery', tail);
    }
    // Cell-2: mid-quench reading (an offline cell only needs the temperature tail,
    // which buildRecoveryTail already models).
    const cell2 = this.state.battery.cells.find(c => c.id === 2);
    if (cell2 && cell2.status !== 'offline' && Math.abs(cell2.temperatureC - 24.5) > 0.5) {
      const tail = this.buildRecoveryTail('cell2_recovery');
      if (tail) this.recoveryTails.set('cell2_recovery', tail);
    }
    // Propulsion: pressure/chamber away from the purge-settled nominals.
    const prop = this.state.propulsion;
    if (prop && !this.activeFaults.has('PROPULSION_OVERPRESSURE') && (
      Math.abs(prop.tankPressureBar - 16.5) > 0.05 ||
      Math.abs(prop.chamberTempC - 21.0) > 0.5
    )) {
      const tail = this.buildRecoveryTail('prop_recovery');
      if (tail) this.recoveryTails.set('prop_recovery', tail);
    }
    // Star tracker: unlocked / invalid / below the seed star count.
    const st1 = this.state.starTrackers.find(s => s.id === 1);
    if (st1 && !this.activeFaults.has('STAR_TRACKER_LOCK_LOSS') && (
      !st1.locked || !st1.validRate || st1.status !== 'nominal' ||
      st1.trackedStars < STAR_TRACKER_NOMINAL_STARS
    )) {
      const tail = this.buildRecoveryTail('st_recovery');
      if (tail) this.recoveryTails.set('st_recovery', tail);
    }
    // Comms (T2-2): the COMMS_LINK_LOSS arm is the ONLY writer of txPowerDbm
    // below nominal (grep: physicsEngine.ts txPowerDbm writes are the seed, the
    // arm, and this tail), so a checkpointed tx power below 30 dBm with no
    // active fault is a captured mid-tail reading. Guard on the fault: while
    // active, the arm's ramp owns the field.
    if (!this.activeFaults.has('COMMS_LINK_LOSS') && this.state.rf.txPowerDbm < 29.5) {
      const tail = this.buildRecoveryTail('comms_recovery');
      if (tail) this.recoveryTails.set('comms_recovery', tail);
    }
    // Bus (T2-2): same argument for busVoltageV — the POWER_RAIL_FAILURE arm is
    // the only writer away from the regulated 28.12 V seed.
    if (!this.activeFaults.has('POWER_RAIL_FAILURE') && Math.abs(this.state.battery.busVoltageV - 28.12) > 0.05) {
      const tail = this.buildRecoveryTail('bus_recovery');
      if (tail) this.recoveryTails.set('bus_recovery', tail);
    }
    // Sensor (T2-2): cell-1 thermistor away from its 21.4 °C nominal.
    const cell1 = this.state.battery.cells.find(c => c.id === 1);
    if (cell1 && !this.activeFaults.has('SENSOR_RAIL_DROPOUT') && Math.abs(cell1.temperatureC - 21.4) > 0.5) {
      const tail = this.buildRecoveryTail('sensor_recovery');
      if (tail) this.recoveryTails.set('sensor_recovery', tail);
    }
    // RW-4 spin-up (T2-2): a checkpoint captured between ADCS_SWITCH_WHEEL_SPARE
    // and the end of its ~10 s transient has the spare wheel active (target
    // 1800 rpm) but not yet AT target. The switch command is the only other
    // scheduler of this transient; mid-spin it is tail-shaped (deterministic
    // approach over the same window), so it is mirrored here.
    const rw4 = this.state.reactionWheels.find(w => w.id === 4);
    if (rw4 && rw4.isActive && (
      Math.abs(rw4.speedRpm - rw4.targetSpeedRpm) > 1 ||
      Math.abs(rw4.currentDrawAmps - 0.40) > 0.02
    )) {
      const tail = this.buildRecoveryTail('rw4_spinup');
      if (tail) this.recoveryTails.set('rw4_spinup', tail);
    }
  }
}

/** ADV-01: serializable full-state checkpoint of the digital twin. */
/**
 * 3D-I5: schema version of TwinCheckpoint. Bump whenever a field is added,
 * removed, or changes meaning. restoreCheckpoint refuses a checkpoint whose
 * version it does not understand — silently defaulting fields across a schema
 * change yields a wrong-but-plausible twin, which is worse than a refusal.
 *
 * 3D-I4 (epoch): `missionStartMs` was added WITHOUT bumping this constant.
 * The field is purely additive and absent-tolerant (restoreCheckpoint keeps
 * the current epoch when it is missing), so a v2 consumer mis-reads nothing:
 * pre-field payloads restore exactly as they always did, and a new payload's
 * extra field is ignored by the version gate, not defaulted into a different
 * meaning. A bump would instead REFUSE every checkpoint and failover seed
 * written by any v2 build still in the field (e.g. a persisted room
 * checkpoint), converting a silent-continuity fix into a loud outage for
 * payloads the restore path handles correctly. The engine's own reads of the
 * field are type-guarded, so the bump buys no safety here.
 */
export const CHECKPOINT_VERSION = 2;

export interface TwinCheckpoint {
  state: SatelliteState;
  /** 3D-I5: schema version of this payload. Bumped whenever a field is added,
   *  removed or changes meaning; restoreCheckpoint refuses anything it does
   *  not understand rather than silently defaulting fields into a
   *  wrong-but-plausible twin. */
  version?: number;
  /** Active faults verbatim — including original startMissionTime so ramps
   *  continue from their real phase (a branch seeded mid-fault keeps the
   *  same ramp slope, not a restart). */
  activeFaults: Array<{ type: string; intensity: number; params: InjectParams; startTime: number; startMissionTime: number }>;
  alarmSequenceId: number;
  staleHealthPenalty: number;
  loadSheddingActive: boolean;
  propulsionPurgeReliefBar: number;
  /** DETERMINISM-1: FOD persistence window for the RW-2 current warning. Carried so
   *  a restored twin does not restart the window and drop a latched warning. */
  rw2CurrentWarningFrames?: number;
  /** T2-3: the health penalty each ACTIVE fault was contributing on the last
   *  tick, keyed by fault type. Carried so a clear immediately after a restore
   *  charges what the run was actually paying instead of the type maximum.
   *  Optional/additive (absent in v1/v2-prior payloads — the first post-restore
   *  tick repopulates it from the active fault arms); no version bump, same
   *  reasoning as `missionStartMs`. */
  faultPaidHealthPenalty?: Record<string, number>;
  /** DETERMINISM-1: the replay/noise cursor. Carried so a failover twin resumes the
   *  stream at the captured position instead of restarting it at tick 0. */
  tickIndex?: number;
  /** 3D-I4 (epoch): the mission epoch (ms) the state was produced under —
   *  `missionStartTime` at export. restoreCheckpoint adopts it so SGP4 and the
   *  eclipse geometry continue from the same instant rather than the
   *  restoring twin's construction clock. Optional for v1/v2-prior payloads;
   *  absent means "no opinion — keep the restoring twin's epoch". */
  missionStartMs?: number;
}
