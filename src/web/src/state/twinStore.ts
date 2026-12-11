/**
 * ENH-01 (2026-09-09): twinStore — module-singleton owner of the digital-twin
 * tick pipeline, replacing the 10 Hz context-wide setState in
 * useSatelliteState (which re-rendered every mounted component ten times per
 * second, defeating React.memo via fresh object identity).
 *
 * ENH-03 (2026-09-09): the twin + ticker no longer live here. They moved into
 * the twin transport (`../sim/twinTransport.ts`): a physics Web Worker on
 * real browsers (mission clock off the main thread; tab throttling and GC no
 * longer distort dt) or the identical main-thread SatelliteDigitalTwin when
 * workers are unavailable (jsdom/vitest, legacy) — the determinism suites
 * keep running against the class directly. This store now:
 *   - consumes 10 Hz snapshot pushes from the transport (tick, ring buffer,
 *     1 Hz history sampling all happen here off the raw stream),
 *   - forwards mutations (faults, commands, acks) via the transport,
 *   - keeps the exact same subscription/version/signature surface for the
 *     slice hooks — components notice nothing except a smoother clock.
 *
 * Design (unchanged from ENH-01):
 *  - `version` bumps on every tick/mutation; selectors compare cached
 *    *signatures* (string fingerprints of the fields they render) so a
 *    component only re-renders when its visible data actually changed.
 *  - Throttled tiers (`subscribeThrottled`) serve coarse DOM surfaces at 4 Hz.
 *  - The interval is ref-counted (start/stop) so StrictMode double-mount
 *    leaves exactly one ticker (now: one worker ticker).
 *  - The public surface of useSatelliteState (20+ fields) is preserved by the
 *    adapter hook.
 */
import { SCENARIO_LIBRARY } from '../scenarios/scenarioLibrary';
import { FDIRScenario, SatelliteState, AlarmItem, AARRecord, SpacecraftModel, DEFAULT_AAR_BASELINE, InjectParams } from '../types/satellite';
import type { MissionEvent } from '../sim/branchSimulator';
import { TelemetrySnapshot } from '../types/replay';
import { TelemetryRingBuffer } from '../utils/telemetryRingBuffer';
import { faultSelectionProblem, resolveScenarioFault } from '../scenarios/faultRouting';
// Hardening iter-3 (2026-12-10): the 'console' AAR formula is single-sourced in
// scenarios/scoring.ts (A11 MINOR-8). This store previously inlined a copy that
// was arithmetically identical EXCEPT it lacked scoring.ts's non-finite guard:
// `Math.max(0, Math.min(100, NaN))` is NaN, which would put an un-signable
// score into the certificate hash input. Delegating keeps every finite-input
// score byte-identical and maps non-finite to the honest floor (0).
import { computeFdirScore } from '../scenarios/scoring';
import { showToast } from '../utils/toast';
import { audioManager } from '../utils/audioManager';
import { getTwinTransport, TwinTransport } from '../sim/twinTransport';
import { SatelliteDigitalTwin, type TwinCheckpoint } from '../sim/physicsEngine';
import { loadScenarioPacks, type ScenarioPackLoadResult } from '../services/scenarioPackService';
import { persistAar, type PersistAarResult } from '../services/aarPersist';
// S1 (W56): the mission-success assessment. Until this import existed the whole
// evaluator stack (`successCriteria.ts` + `successCriteriaWiring.ts`) had ZERO
// production consumers — a "Qualification Certificate of FDIR Operational
// Competency" was issued with no machine evaluation of any stated pass condition,
// and `success_criteria` was carried from the scenario pack to nowhere.
import { assessMissionSuccess, canonicalAssessment } from '@shared/successCriteriaWiring';
// ENH-07: multiplayer room integration. Mirrors and remote effects land in the
// SAME store render path as local telemetry (single render path for local and
// remote truth); the host relay streams this store's snapshots to the room.
import {
  onMirrorState,
  onHostCommand,
  onRemoteEffect,
  onRoomError,
  onRoomConnectionChange,
  sendHostState,
  sendHostRelease,
  getJoinedRoomId,
} from '../services/socketService';
import { normalizeFaultType } from '@shared/faultNames';
// S1 B-1: the client-side mirror of the server's trainee whitelist (the
// single source of truth lives in the shared vocabulary — server and client
// gate against the SAME list so they cannot drift).
import { TRAINEE_ALLOWED_COMMANDS } from '@shared/commandVocabulary';
// S1 M-5: the room modal needs the disconnect signal to mark this seat stale
// (stopHosting/stopFollowing) — route it through the connection change event
// bound below rather than a direct socketService dependency beyond the
// existing surface.
// ADV-03: spoken alarm callouts — the watcher diffs fresh alarm lists; the
// service owns capability/mute/once-only semantics.
import { voiceIO } from '../services/voiceIOService';
import {
  getActiveProfile,
  getActiveSpacecraftModel,
  subscribeProfileChanged,
} from '../data/channelResolver';
import { sha256HexOfSource } from '../services/scenarioSourceHash';
import { snapshotMissionJournal } from '../services/journalSnapshot';
import { SPACECRAFT_MODELS } from '../sim/spacecraftModels';

const HISTORY_SAMPLE_EVERY_N_TICKS = 10; // 1 Hz presentation history
const HISTORY_CAP = 120; // H-2 fix: bounded presentation history
/** ADV-01: journal cap — 5k events ≈ a multi-hour session of fault drills.
 *  Oldest events fall off; branching accuracy degrades only for forks older
 *  than the retained window. */
const MISSION_EVENTS_CAP = 5000;

export interface TwinSnapshot {
  /** Monotonic counter bumped on every tick or store mutation. */
  version: number;
  /** Latest render snapshot from the twin (fresh identity per tick). */
  state: SatelliteState;
  /** Latest alarm list (fresh from the twin each tick). */
  alarms: AlarmItem[];
  /** 1 Hz presentation history for the replay bar. */
  history: TelemetrySnapshot[];
  /** Live/replay mode; when false, tick-driven render updates pause. */
  isLive: boolean;
  /** Replay seek index into `history`. */
  playbackIndex: number;
  /**
   * Run generation (MCC clock/strip review, item 1): bumped at the seams
   * that start a NEW RUN — `handleSelectSpacecraft` and
   * `handleSelectScenario` (and `handleRestartScenario`, which routes
   * through the latter) — the same seams that commit `{ history: [] }` and
   * reset the mission journal. A same-vehicle scenario restart keeps the
   * spacecraft id AND does not rewind `missionTimeSeconds`, so neither the
   * dashboard strip's rewind rule nor its identity rule can see it; this
   * counter is the dedicated, unambiguous signal consumers (the telemetry
   * strip) key their run-local state on. Carried over `commit`'s spread
   * like every other snapshot field; replay seeks (`overrideHistory`) do
   * NOT bump it — a seek is not a new run.
   */
  runGeneration: number;
}

type Listener = (snap: TwinSnapshot) => void;

/**
 * D-29 (same class as A05 MINOR-6, already fixed in missionClock,
 * pollSequencer, trendRecorder and windowManager): subscriptions are wrapped in
 * a unique token instead of being stored raw in a Set. Two subscribers handing
 * in the SAME function identity — a module-level callback, or one arrow passed
 * to two components — collapsed into a single Set entry, and the first
 * unsubscribe silently killed the other subscriber's 10 Hz feed.
 */
interface Subscription {
  readonly fn: Listener;
}

class TwinStore {
  readonly ringBuffer: TelemetryRingBuffer;
  /** Underlying transport (worker or main-thread twin). */
  transport: TwinTransport;
  /** Compatibility handle (instructor panel, campaign, tests): the
   *  transport-backed mutation surface in SatelliteDigitalTwin's call shapes.
   *  NOT a general state access — read state from snapshots (getLastState /
   *  useSyncExternalStore slices). `executeCommand` is async (worker RPC). */
  readonly twin: {
    injectFault: (f: string, i: number, params?: InjectParams) => void;
    clearAllFaults: () => void;
    executeCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }>;
    acknowledgeAlarm: (id: string) => void;
    setSpacecraftModel: (m: SpacecraftModel) => void;
    /** Last pushed alarm list (snapshot-sourced). */
    getAlarms: () => AlarmItem[];
    /**
     * The fault list the twin is actually holding.
     *
     * `activeFaults` lives on the physics engine as a private Map and is NOT
     * part of `SatelliteState`, so the store previously exposed NO read path for
     * it. Room-RBAC tests asserting "a trainee's inject left the list empty"
     * had to reach for a `getStateRef()` on the store, which does not exist
     * (it exists on the engine, and does not carry faults) — so those
     * assertions never compiled and the RBAC claim was untested.
     */
    getActiveFaults: () => ReadonlyArray<{ type: string; intensity: number }>;
    /**
     * Evidence pack step 3: the console's mission-event journal (ADV-01),
     * oldest-first — a shallow copy (`getMissionEventJournal()`). The campaign
     * orchestrator slices it by `seq` baseline per scenario; consumers must
     * treat the events as read-only (the copy is shallow).
     */
    getMissionEventJournal: () => readonly MissionEvent[];
    /**
     * Evidence pack step 3 gate (a1925c02 #1/#2): room-mode probes for the
     * campaign producer. The orchestrator stamps `[]` while hosting/following
     * so `[Room]` actor labels never reach a signed standalone AAR.
     */
    isHosting: () => boolean;
    isFollowing: () => boolean;
    /**
     * Journal generation (a1925c02 #3): bumps on every journal reset (the
     * `‏missionEvents = []` sites). The campaign slice compares it against the
     * generation its baseline was taken under; a mismatch slices the WHOLE
     * journal instead of a stale `seq > baseline` subset.
     */
    getMissionEventJournalGeneration: () => number;
    /**
     * Epoch-aligned journal slice (a1925c02 #2): only events journaled in the
     * CURRENT mode epoch — mode transitions (start/stop hosting/following)
     * bump the epoch, and events from a prior epoch are never stamped.
     * Used by the console producer; the campaign producer slices this view
     * conjoined with its seq baseline when the injector exposes it
     * (journal-snapshot residuals F1 — the proxy above already delegates
     * here, so no wiring change was needed), falling back to the full
     * journal through `getMissionEventJournal()` for bare injectors.
     */
    getMissionEventsForCurrentEpoch: () => readonly MissionEvent[];
  };

  private snap: TwinSnapshot;
  /**
   * Mirror of the engine's private `activeFaults` map, maintained here at the
   * exact points where authority is enforced.
   *
   * The engine keeps faults in a private Map and never surfaces them on
   * `SatelliteState`, so neither the UI nor any test could read the current
   * fault list. Because every mutation funnels through `injectFault` /
   * `clearAllFaults` — the same functions the room-RBAC gate calls AFTER it has
   * authorised the intent — this ledger is an exact record of authorised
   * faults and cannot drift from what was actually applied.
   */
  private activeFaultLedger = new Map<string, number>();
  private listeners = new Set<Subscription>();
  private tickerCount = 0;
  private lastState: SatelliteState;
  private tickCounter = 0;
  private scenarioList: FDIRScenario[] = SCENARIO_LIBRARY;
  /**
   * M5: scenarios added via `handleAddCustomScenario` that are NOT in the
   * bundled library or a server pack. `refreshScenarioPacks` rebuilds the list
   * from library + packs; without this set a just-added custom scenario was
   * silently dropped when that fire-and-forget refresh resolved (the boot-time
   * call races any user add). Custom scenarios are re-prepended on every
   * rebuild.
   */
  private customScenarios: FDIRScenario[] = [];
  private activeScenario: FDIRScenario = SCENARIO_LIBRARY[0];
  private scenarioRunId = 0;
  private aarRecord: AARRecord | null = null;
  /** Outcome of persisting the most recent AAR to the server's durable store.
   *  Null while a persist is in flight or before any record exists. */
  private lastAarPersist: PersistAarResult | null = null;
  /** Bumped every time a new AAR record is set. A persist remembers the
   *  generation it was started under, so a slower earlier POST cannot overwrite
   *  the outcome shown for a newer run (see `handleScenarioComplete`). */
  private aarGeneration = 0;
  private missionEventSeq = 0;
  private aarListeners = new Set<Subscription>();
  private scenarioListeners = new Set<Subscription>();
  private startupFaultTimer: ReturnType<typeof setTimeout> | null = null;
  private scenarioFaultTimer: ReturnType<typeof setTimeout> | null = null;
  // Assigned by bindSnapshotStream() in the constructor; TS cannot trace
  // through the arrow-field indirection, so the definite-assignment marker
  // records what is already true at runtime.
  private unsubscribeSnapshots!: () => void;
  // ── ADV-01: mission-event journal (deterministic branching) ─────────────
  /** Chronological record of every fault/command mutation on THIS console.
   *  Replayable as a timeline — the counterfactual engine reconstructs the
   *  twin's fault state at any history frame from it. Bounded to avoid
   *  unbounded growth over multi-hour sessions. */
  private missionEvents: MissionEvent[] = [];
  /**
   * a1925c02 #2: parallel mode-epoch tag per journal event (index-aligned with
   * `missionEvents`; sliced together on cap eviction/reset). The epoch bumps on
   * every hosting/following transition (start/stop), so events journaled under
   * a prior room mode are identifiable and excludable at stamp time — no
   * MissionEvent type change. Element `i` is the epoch `missionEvents[i]` was
   * journaled under.
   */
  private missionEventEpochs: number[] = [];
  /** Current mode epoch; bumped by every hosting/following transition. */
  private missionEpoch = 0;
  /**
   * a1925c02 #3: journal generation — bumped on every journal RESET (the
   * `missionEvents = []` sites), never on append. A consumer holding a `seq`
   * baseline from an older generation (the campaign slice) detects a
   * reset-and-regrow by generation mismatch instead of guessing from seqs.
   */
  private missionEventGeneration = 0;
  // ── ENH-07: multiplayer room state ───────────────────────────────────────
  /** True while THIS console streams mirrors to the room (host seat). */
  private hosting = false;
  /** True while THIS console renders mirrored state from a host. */
  private following = false;
  private lastMirrorTimestampMs = -Infinity;
  /** Teardown for the room listeners (single room connection per tab). */
  private unsubscribeRoom: (() => void) | null = null;

  // ── G1 profile spacecraft model (BOOT-SETTLE policy) ─────────────────────
  /**
   * True once the OPERATOR has explicitly chosen a vehicle through
   * `handleSelectSpacecraft` (the header picker, the sample drill, or the
   * `twin.setSpacecraftModel` compat proxy — all route through that one
   * function). From then on a profile activation must NEVER swap the vehicle
   * under them: the profile settles the spacecraft at boot only, before the
   * user has expressed a choice. Set exclusively on the manual path; the
   * profile-driven swap below calls `transport.setSpacecraftModel` DIRECTLY
   * (not `handleSelectSpacecraft`) so it does not trip this flag and a later
   * profile change before any manual pick can still settle the vehicle.
   */
  private userSelectedModel = false;
  /** Teardown for the profile-change subscription bound in the constructor. */
  private unsubscribeProfile: (() => void) | null = null;
  /**
   * The id of the profile model this store has already settled onto (or the
   * bundled default it seeded with). Guards against re-swapping when the
   * profile re-publishes or `setActiveProfile` fires for an unrelated reason.
   */
  private settledProfileModelId: string | null = SPACECRAFT_MODELS[0]!.id;

  /**
   * BOOT-SETTLE: adopt the active profile's spacecraft model — but only until
   * the operator picks a vehicle themselves, and only once per distinct
   * profile model. The swap goes through `transport.setSpacecraftModel`
   * DIRECTLY (the plain-data model is the only thing that crosses the worker
   * boundary; the profile holding closures never does) rather than
   * `handleSelectSpacecraft`, so the manual-pick flag stays clear and the
   * store's journal/AAR reset semantics for an OPERATOR switch are not
   * replayed for a boot-time settle. The snapshot stream delivers the fresh
   * nominal state within a tick (main-thread transports synchronously).
   */
  private settleProfileSpacecraft = (): void => {
    if (this.userSelectedModel) return;
    const model = getActiveSpacecraftModel();
    if (!model) return;
    if (model.id === this.settledProfileModelId) return;
    if (model.id === this.lastState.spacecraftModel.id) {
      this.settledProfileModelId = model.id;
      return;
    }
    this.settledProfileModelId = model.id;
    this.transport.setSpacecraftModel(model);
  };

  private bindSnapshotStream = (): void => {
    this.unsubscribeSnapshots = this.transport.onSnapshot(({ state, alarms, missionStartMs }) => {
      // A follower has two writers: this local transport and the host mirror.
      // Keep the local twin ticking as the instant fallback when FOLLOW ends,
      // but skip every side effect here so mirrored host state remains the
      // single authority for the render state, ring/history buffers, and clock.
      if (this.following) return;
      this.ingestSnapshot(state, alarms, missionStartMs, !this.following);
    });
  };

  constructor() {
    this.ringBuffer = new TelemetryRingBuffer(600, 32);
    this.transport = getTwinTransport();

    // Seed the store with the twin's initial nominal state so consumers never
    // see undefined before the first snapshot (≤100 ms after ticker start).
    // enableLiveFeeds:false — this instance is ONLY a shape seed; the live
    // feed poller belongs to the transport's twin.
    this.snap = {
      version: 1,
      state: new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false }).getState(),
      alarms: [],
      history: [],
      isLive: true,
      playbackIndex: 0,
      runGeneration: 0,
    };
    this.lastState = this.snap.state;

    // ENH-03: the snapshot stream IS the tick pipeline now.
    this.bindSnapshotStream();

    // Compatibility proxy (instructor panel, campaign orchestrator, tests):
    // same call shapes as SatelliteDigitalTwin for the mutation surface.
    this.twin = {
      injectFault: (f, i, params) => this.injectFault(f, i, params),
      clearAllFaults: () => this.clearAllFaults(),
      executeCommand: (cmd, params) => this.executeCommand(cmd, params),
      acknowledgeAlarm: (id) => this.acknowledgeAlarm(id),
      setSpacecraftModel: (m) => this.handleSelectSpacecraft(m),
      getAlarms: () => this.snap.alarms,
      getActiveFaults: () => [...this.activeFaultLedger].map(([type, intensity]) => ({ type, intensity })),
      getMissionEventJournal: () => this.getMissionEventJournal(),
      isHosting: () => this.isHosting(),
      isFollowing: () => this.isFollowing(),
      getMissionEventJournalGeneration: () => this.getMissionEventJournalGeneration(),
      getMissionEventsForCurrentEpoch: () => this.getMissionEventsForCurrentEpoch(),
    };

    // ENH-04: layer instructor-authored server packs over the bundled library at
    // boot. Fire-and-forget — the bundled library renders immediately and packs
    // hot-merge when the fetch resolves (server offline = no-op, never blocks).
    // K1-12: fire-and-forget is not the same as nothing-to-do-on-failure. Unlike every
    // other entry point in scenarioPackService (fetch/publish/delete all try/catch and
    // resolve with an error-shaped result), `loadScenarioPacks` has no guard, so a corrupt
    // pack payload rejected right through `refreshScenarioPacks` into this bare `void` — an
    // unhandled rejection, and the library silently stayed bundled-only with nothing in the
    // log to say why. Same rule as `notify()` below: report the throw, never swallow it, and
    // never let it block boot.
    void this.refreshScenarioPacks().catch((err: unknown) => {
      console.error(
        '[twinStore] Scenario pack refresh failed at boot; using bundled scenario library.',
        err,
      );
    });

    // ENH-07: room listeners are subscribed ONCE at boot (fire-and-forget —
    // nothing touches the socket until a room modal connects/joins).
    this.unsubscribeRoom = this.bindRoomListeners();

    // G1 boot-settle: the profile fetch settles AFTER first paint (main.tsx
    // ProfileGate), so the twin boots on the bundled default vehicle. When a
    // profile carrying a `spacecraft:` block activates, adopt its model —
    // ONCE, and only while the operator has not picked a vehicle themselves
    // (see `userSelectedModel`). A failed load activates no profile (null),
    // so `settleProfileSpacecraft` no-ops and the bundled vehicle stays.
    this.unsubscribeProfile = subscribeProfileChanged(this.settleProfileSpacecraft);
    // A profile may already be active before this singleton was constructed
    // (HMR / a test activating one first): settle immediately rather than
    // waiting for the next publish.
    this.settleProfileSpacecraft();
  }

  /**
   * Wire the store's snapshot handler onto the CURRENT transport.
   *
   * Extracted from the constructor so `dispose()` can re-establish it. A
   * disposed transport drops its listeners, and React StrictMode disposes the
   * singleton immediately after the first mount — so without rebinding, the
   * store stays subscribed to a dead transport and the console remains dark.
   * That was the last layer of the "reports LIVE, shows nothing" defect: the
   * worker WAS delivering snapshots (`sawFirstSnapshot: true`), but no handler
   * was attached to receive them.
   */

  // ── ENH-07: multiplayer room integration ─────────────────────────────────
  /** Subscribe the store to the room event surface (mirror stream, host
   *  commands, remote effects, room errors). No-ops until a socket exists. */
  private bindRoomListeners(): () => void {
    const unsubs = [
      // Follower ingest: the SAME ingestSnapshot path as local physics, so
      // alarms/history/ring buffer stay consistent and every slice hook
      // re-renders identically. Single-writer rule: this runs ONLY when not
      // hosting (a host ignores its own echoed mirrors by construction — the
      // gateway never sends mirror_state back to the host seat).
      onMirrorState(({ state, alarms, ts }) => {
        if (!this.following || this.hosting) return;
        if (!Number.isFinite(ts) || ts < this.lastMirrorTimestampMs) return;
        this.lastMirrorTimestampMs = ts;
        try {
          this.ingestSnapshot(state as SatelliteState, alarms as AlarmItem[]);
        } catch {
          // A malformed/foreign snapshot must never wedge the follower UI.
        }
      }),
      // Host applies intents from other seats. Vocabulary is normalized via
      // the shared fault table (unknown names fall back — the twin no-ops
      // unsupported strings); commands go through the same async execute path
      // as the local terminal.
      //
      // S1 B-1 fix (audit A09 B1 + A10 B-1): DEFENSE-IN-DEPTH RBAC. The
      // server now enforces the same matrix (inject/clear → instructor;
      // command → instructor or trainee-whitelisted), but a compromised or
      // stale relay must never mutate the twin either — this client-side
      // gate fail-closes: 'instructor' passes all, 'trainee' passes only
      // whitelisted commands, ANY other role (observer, forged, missing) is
      // rejected outright.
      // S1 M-3 (audit A10 M-3): `if (!this.hosting) return` — a seat that is
      // no longer hosting (seat released, race with stopHosting) must never
      // apply intents.
      onHostCommand((cmd) => {
        if (!this.hosting) return;
        if (cmd.role === 'instructor') {
          // full authority
        } else if (cmd.role === 'trainee') {
          if (cmd.kind !== 'command' || !TRAINEE_ALLOWED_COMMANDS.includes(cmd.commandName as never)) {
            showToast(`[Room] Rejected ${cmd.kind} intent from trainee seat (RBAC)`, 'warning');
            return;
          }
        } else {
          // observer / unknown / missing role → fail closed
          showToast(`[Room] Rejected ${cmd.kind} intent from ${cmd.role || 'unknown'} seat (read-only)`, 'warning');
          return;
        }
        if (cmd.kind === 'inject') {
          const fault = normalizeFaultType(cmd.faultType) ?? 'RW2_BEARING_DEGRADATION';
          this.injectFault(fault, cmd.intensity ?? 1);
        } else if (cmd.kind === 'clear') {
          this.clearAllFaults();
        } else if (cmd.kind === 'command') {
          if (!cmd.commandName) return;
          // W59 (K1-12, third site): this callback used to be `async (cmd) =>
          // { ... await this.executeCommand(...) }`. socketService fans out
          // through `notify()`, whose try/catch catches only SYNCHRONOUS
          // throws — an `async` callback converts every rejection after the
          // first `await` into an unhandled rejection, and the console.error
          // the RBAC/fault branches rely on never runs.
          //
          // `executeCommand` is a worker RPC: WorkerClient keeps a `reject`
          // per pending call and rejects them all from `die()` (worker death,
          // RPC timeout, dispose). So a host seat applying a peer's telecommand
          // during a worker failover got a bare unhandled rejection and NO log
          // line — the same failure K1-12 fixed at the boot and remote-effect
          // sites, left open on the one path a live multi-seat session takes.
          // Keep the handler SYNCHRONOUS (so `notify`'s try/catch still covers
          // a synchronous throw) and own the promise explicitly.
          void this.executeCommand(cmd.commandName, cmd.parameters).catch((err: unknown) => {
            console.error(`[twinStore] Host command '${cmd.commandName}' failed to execute`, err);
          });
        }
      }),
      // Server RBAC events (instructor seated at a second console): the
      // gateway relays after role checks; the HOST applies them against its
      // twin. Non-host seats toast — and ADV-01 journals the room-level
      // mutation so a follower's debrief reconstructs the room's real fault
      // timeline (mirror snapshots alone carry no event record).
      onRemoteEffect((effect) => {
        if (!this.hosting) {
          showToast(
            effect.type === 'anomaly'
              ? `[Room] ${effect.by} injected ${effect.faultType}`
              : `[Room] ${effect.by} uplinked ${effect.commandName}`,
            'info'
          );
          if (effect.type === 'anomaly') {
            this.journalEvent('inject', {
              faultType: normalizeFaultType(effect.faultType) ?? effect.faultType,
              intensity: effect.intensity ?? 1,
              label: `[Room] ${effect.by}: ${effect.faultType}`,
            });
          } else {
            this.journalEvent('command', {
              commandName: effect.commandName,
              parameters: effect.parameters,
              label: `[Room] ${effect.by}: ${effect.commandName}`,
            });
          }
          return;
        }
        if (effect.type === 'anomaly') {
          const fault = normalizeFaultType(effect.faultType) ?? 'RW2_BEARING_DEGRADATION';
          this.injectFault(fault, effect.intensity);
        } else {
          // K1-12 (identical class to the boot site above, so it is fixed in the same
          // pass rather than left as the third site): `executeCommand` is a worker RPC and
          // WorkerClient keeps a `reject` for every pending call — a worker death/timeout
          // rejects it — so this host-side fire-and-forget could also land unhandled.
          void this.executeCommand(effect.commandName, effect.parameters).catch((err: unknown) => {
            console.error(`[twinStore] Remote command '${effect.commandName}' failed to execute`, err);
          });
        }
      }),
      onRoomError((err) => {
        if (err.code === 'RATE_LIMITED' || err.code === 'VALIDATION_ERROR') return; // noisy; logged by the service
        showToast(`[Room] ${err.message ?? err.code ?? 'room error'}`, 'warning');
      }),
      // S1 M-5 (audit A10 M-5): a transport disconnect amputates this seat's
      // room authority — the socket's server-side id is gone, so hosting and
      // following flags are stale. Mark the seat stale immediately; the
      // socketService 'connect' handler re-joins the room, and the room modal
      // re-arms hosting/following from its own state afterwards.
      onRoomConnectionChange((connected) => {
        if (!connected && (this.hosting || this.following)) {
          this.stopHosting();
          this.stopFollowing();
        }
      }),
    ];
    return () => unsubs.forEach((u) => u());
  }

  /** Enable HOST mode: this console's 10 Hz snapshots stream to the room. */
  startHosting = (): void => {
    if (this.hosting) return;
    this.hosting = true;
    this.following = false;
    // a1925c02 #2: mode transition bumps the epoch — solo events journaled
    // before entering the room are a different epoch and are never stamped.
    this.bumpMissionEpoch();
    // Session-state listener is registered by the room modal; mirrors use the
    // subscription core so each push also carries the current snapshot.
    const mirrorPush: Listener = (snap: TwinSnapshot): void => {
      if (!this.hosting) return;
      sendHostState({
        state: snap.state as unknown,
        alarms: snap.alarms as unknown,
        missionTimeSeconds: snap.state.missionTimeSeconds,
        from: 'host',
        ts: Date.now(),
      });
    };
    this.mirrorUnsub = this.subscribe(mirrorPush);
  };
  private mirrorUnsub: (() => void) | null = null;

  /** Retire the host mirror subscription. Held as a teardown handle rather than
   *  deleted by function identity (D-29): a raw `listeners.delete(fn)` also
   *  dropped any *other* subscriber registered with the same function. */
  private clearMirror = (): void => {
    this.mirrorUnsub?.();
    this.mirrorUnsub = null;
  };

  /** Disable HOST mode. S1 M-3: emits host_release so the gateway frees the
   *  seat immediately (the old disconnect-only release left a stale seat
   *  blocking every other claimant with HOST_TAKEN). */
  stopHosting = (): void => {
    const wasHosting = this.hosting;
    this.hosting = false;
    // a1925c02 #2: leaving host mode is a mode transition — room-epoch events
    // journaled while hosting must not be stamped by a later solo completion.
    if (wasHosting) this.bumpMissionEpoch();
    this.clearMirror();
    if (wasHosting) {
      const roomId = getJoinedRoomId();
      if (roomId) sendHostRelease(roomId);
    }
  };
  isHosting = (): boolean => this.hosting;

  /** Enable FOLLOW mode: render mirrored snapshots from the room's host. */
  startFollowing = (): void => {
    if (this.following) return;
    this.stopHosting();
    this.lastMirrorTimestampMs = -Infinity;
    this.following = true;
    // a1925c02 #2: mode transition bumps the epoch (startHosting's implicit
    // stop already bumped once if we were hosting; this tags the follow epoch).
    this.bumpMissionEpoch();
  };

  /** Disable FOLLOW mode: back to local physics. */
  stopFollowing = (): void => {
    const wasFollowing = this.following;
    this.following = false;
    // a1925c02 #2: leaving follow mode is a mode transition — `[Room]`-labelled
    // events from the follow epoch must not reach a later solo AAR.
    if (wasFollowing) this.bumpMissionEpoch();
    this.lastMirrorTimestampMs = -Infinity;
  };
  isFollowing = (): boolean => this.following;

  // ── snapshot ingest (the old tick body, fed by the transport) ─────────────
  /** ADV-01: the twin's pinned epoch from the transport's snapshot stream.
   *  Mirrors (follower seats) do not carry it; the last locally-seen epoch is
   *  kept so history frames stay self-describing for the debrief. */
  private missionEpochMs: number | null = null;
  private ingestSnapshot = (state: SatelliteState, alarms: AlarmItem[], missionStartMs?: number, announceAlarms = true): void => {
    this.lastState = state;
    if (typeof missionStartMs === 'number' && Number.isFinite(missionStartMs)) {
      this.missionEpochMs = missionStartMs;
    }
    // ADV-03: spoken alarm annunciation (diffing + mute/once-only inside the
    // service; a no-op while annunciation is off). announceAlarms=false
    // suppresses the LOCAL twin's alarms on follower seats (bystander twin).
    if (announceAlarms) voiceIO.observeAlarms(alarms);

    // M-6 fix carried over: RW1/RW2 currents recorded, not hardcoded.
    //
    // W59 (honesty contract, same rule as the useTwinRw2Telemetry NO-DATA fix
    // and the `buildHistoryCsvRow` A-05e fix): a wheel that is ABSENT from the
    // snapshot is missing data, and this push used to record a plausible
    // looking seed for it — `0.42` / `0.38` / `24.1`, which are the NOMINAL
    // RW-1/RW-2 currents and temperature, not measurements. The twin always
    // carries both wheels, so the fallback only fired on a FOREIGN snapshot —
    // which is exactly the mirror path: `onMirrorState` feeds this same
    // `ingestSnapshot`, so a host seat broadcasting a partial state wrote
    // nominal numbers into this console's ring buffer as if telemetered.
    //
    // OPERATOR IMPACT: every ring-buffer consumer then reported a healthy RW-2
    // while the telemetry said nothing — the CSV export
    // (telemetryExport.buildRingCsvRow) emitted real-looking rows for a channel
    // that was never received, and the federated-learning weight delta
    // (federatedLearningService.trainLocal) averaged a seeded nominal into a
    // model contribution sent to the room.
    //
    // `NaN` is the buffer's existing "no data" encoding and every reader
    // already handles it: buildRingCsvRow emits an empty cell, and
    // federatedLearningService's WEB-B16 guard skips non-finite values rather
    // than averaging them in as 0. Only the genuinely-absent case changes
    // here; a present wheel with a real reading still records that reading,
    // and a present-but-NaN reading was already written through unchanged.
    const rw1 = state.reactionWheels.find((w) => w.id === 1);
    const rw2 = state.reactionWheels.find((w) => w.id === 2);
    this.ringBuffer.push(state.missionTimeSeconds, [
      state.altitudeKm,
      state.latitudeDeg,
      state.longitudeDeg,
      state.attitude.ratesDegS[0],
      state.attitude.ratesDegS[1],
      state.attitude.ratesDegS[2],
      rw1 ? rw1.currentDrawAmps : NaN,
      rw2 ? rw2.currentDrawAmps : NaN,
      rw2 ? rw2.temperatureC : NaN,
      state.battery.busVoltageV,
      state.battery.stateOfChargePct,
      state.propulsion.tankPressureBar,
    ]);

    this.tickCounter += 1;
    let history = this.snap.history;
    if (this.snap.isLive && this.tickCounter % HISTORY_SAMPLE_EVERY_N_TICKS === 0) {
      const snapshot: TelemetrySnapshot = {
        timeSec: state.missionTimeSeconds,
        timestamp: new Date().toTimeString().split(' ')[0],
        missionStartMs: this.missionEpochMs ?? undefined,
        state,
        isAlarmActive: state.activeAlarmsCount > 0,
      };
      history = [...history, snapshot];
      if (history.length > HISTORY_CAP) history = history.slice(history.length - HISTORY_CAP);
    }

    if (this.snap.isLive) {
      this.commit({ state, alarms, history });
}
      // Paused: this tick is presentation-only — the render state and history both
      // stay frozen at their last committed values. (The old `else if (history !==
      // this.snap.history)` branch was unreachable: `history` is only ever reassigned
      // inside the isLive branch above, so here it is always `this.snap.history`.)
  };

  // ── subscription core ─────────────────────────────────────────────────────
  /** Register `fn` in `set` as a private token and return its independent,
   *  idempotent teardown. */
  private addSubscription(set: Set<Subscription>, fn: Listener): () => void {
    const sub: Subscription = { fn };
    set.add(sub);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      set.delete(sub);
    };
  }

  subscribe = (listener: Listener): (() => void) =>
    this.addSubscription(this.listeners, listener);

  /** Coarse surfaces (viewer HUD): notify at most every `minIntervalMs`. */
  subscribeThrottled = (listener: Listener, minIntervalMs: number): (() => void) => {
    let lastSent = 0;
    let pending: number | null = null;
    const wrapped: Listener = (snap) => {
      const now = Date.now();
      if (now - lastSent >= minIntervalMs) {
        lastSent = now;
        listener(snap);
      } else if (pending === null) {
        pending = window.setTimeout(() => {
          pending = null;
          lastSent = Date.now();
          listener(this.snap);
        }, minIntervalMs - (now - lastSent));
      }
    };
    const detach = this.addSubscription(this.listeners, wrapped);
    return () => {
      if (pending !== null) {
        window.clearTimeout(pending);
        pending = null;
      }
      detach();
    };
  };

  getSnapshot = (): TwinSnapshot => this.snap;

  /** Immutably replace the snapshot and notify every subscriber.
   *  N2 (audit A08): per-listener error isolation — one throwing subscriber
   *  (e.g. a host mirror-push over a half-open socket) must not abort the
   *  fan-out and silently freeze every downstream slice hook. */
  private commit(patch: Partial<TwinSnapshot>): void {
    this.snap = { ...this.snap, ...patch, version: this.snap.version + 1 };
    this.notify(this.listeners, 'snapshot');
  }

  /** D-50: the A08 isolation rule belongs to every fan-out, not just `commit`.
   *  One throwing scenario or AAR subscriber used to abort the rest of its set,
   *  leaving the remaining hooks on stale data with nothing logged. */
  private notify(set: Set<Subscription>, surface: string): void {
    for (const sub of [...set]) {
      try {
        sub.fn(this.snap);
      } catch (e) {
        console.error(`[twinStore] ${surface} listener failed`, e);
      }
    }
  }

  // ── ticker lifecycle (ref-counted; StrictMode-safe) ───────────────────────
  startTicker = (): void => {
    this.tickerCount += 1;
    if (this.tickerCount === 1) this.transport.startTicker();
  };

  stopTicker = (): void => {
    this.tickerCount = Math.max(0, this.tickerCount - 1);
    if (this.tickerCount === 0) this.transport.stopTicker();
  };

  /** Startup scenario fault (the old hook's 1500 ms mount effect).
   *  Idempotent: re-arming cancels the previous timer. */
  armStartupFault = (): void => {
    this.disarmStartupFault();
    this.startupFaultTimer = setTimeout(() => {
      this.startupFaultTimer = null;
      this.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    }, 1500);
  };

  disarmStartupFault = (): void => {
    if (this.startupFaultTimer) {
      clearTimeout(this.startupFaultTimer);
      this.startupFaultTimer = null;
    }
  };

  disarmScenarioFault = (): void => {
    if (this.scenarioFaultTimer) {
      clearTimeout(this.scenarioFaultTimer);
      this.scenarioFaultTimer = null;
    }
  };

  /** Teardown: stop the ticker, unsubscribe, cancel timers, dispose the
   *  worker transport. Idempotent — safe for StrictMode double-mount /
   *  HMR remounts; the exported `twinStore` singleton is only dead until
   *  the next `getTwinTransport()` call, which rebuilds it. */
  dispose = (): void => {
    this.tickerCount = 0;
    this.transport.stopTicker();
    this.unsubscribeSnapshots();
    this.unsubscribeRoom?.();
    this.unsubscribeProfile?.();
    this.disarmStartupFault();
    this.disarmScenarioFault();
    this.transport.dispose();
    // RE-ACQUIRE AFTER DISPOSAL.
    //
    // `transport` is captured once in the constructor, and `dispose()` above
    // kills whatever it points at. With React StrictMode — where App's teardown
    // effect runs its cleanup immediately after the first mount — the store is
    // left holding a disposed transport for the rest of the session, so every
    // subsequent `startTicker()` posts into `if (!this.dead)` and silently
    // drops. That is the dead console: "CONSOLE LIVE — DATA 1 HZ" with zero
    // readings.
    //
    // `getTwinTransport()` now returns a FRESH instance after disposal (the
    // singleton nulls itself), so re-acquiring here restores a working ticker
    // on the next mount. Without this line the singleton fix alone would not
    // help, because the store would still be pointing at the corpse.
    this.transport = getTwinTransport();
    // Rebind: dispose() above unsubscribed us, and the new transport needs a
    // handler or the store stays dark. See bindSnapshotStream's header.
    this.bindSnapshotStream();
    // Same StrictMode hole for the room surface: bindRoomListeners ran only
    // in the constructor, so the unsubscribe above left multiplayer mirrors,
    // host commands and remote effects silently dead after a remount.
    this.unsubscribeRoom = this.bindRoomListeners();
    // Same StrictMode hole for the G1 profile surface: rebind the boot-settle
    // subscription (dispose unsubscribed it above), then settle against
    // whatever profile is active now.
    this.unsubscribeProfile = subscribeProfileChanged(this.settleProfileSpacecraft);
    this.settleProfileSpacecraft();
  };

  // ── ADV-01: mission-event journal ───────────────────────────────────────
  /** Journal one mutation stamped with the LIVE twin's mission clock
   *  (this.lastState — updated by every transport snapshot even while the
   *  replay view is paused, so a mutation applied during replay is never
   *  back-dated to the replayed frame). Remote commands and scenario faults
   *  flow through these journaling wrappers too. */
  private journalEvent(kind: MissionEvent['kind'], detail: Partial<MissionEvent>): void {
    const partial = {
      seq: ++this.missionEventSeq,
      kind,
      atMissionTimeSeconds: this.lastState.missionTimeSeconds,
      wallClockMs: Date.now(),
      ...detail,
    };
    const ev: MissionEvent = {
      ...partial,
      label:
        detail.label ??
        (kind === 'command'
          ? partial.commandName ?? 'command'
          : partial.faultType ?? kind),
    };
    this.missionEvents.push(ev);
    this.missionEventEpochs.push(this.missionEpoch);
    if (this.missionEvents.length > MISSION_EVENTS_CAP) {
      const excess = this.missionEvents.length - MISSION_EVENTS_CAP;
      this.missionEvents = this.missionEvents.slice(excess);
      this.missionEventEpochs = this.missionEventEpochs.slice(excess);
    }
  }

  /**
   * ADV-01: journal access for the debrief — chronological mutation record.
   *
   * W59-E (state audit, boundary contract): this used to hand out the PRIVATE
   * `this.missionEvents` array directly — the `readonly` in the return type is
   * type-only (a cosmetic read-only), so a consumer could (a) mutate the store's
   * live buffer through its "readonly" reference, and (b) hold a reference that
   * `journalEvent` then `push()`es into in place (no new-reference signal for any
   * equality/memo keyed on the array) and that REASSIGNS on cap eviction
   * (`this.missionEvents = this.missionEvents.slice(...)`, twinStore.ts), silently
   * freezing the holder on a pre-eviction array. There is no CURRENT production
   * victim (MissionDebriefModal both `.slice()`s into local state), so this is the
   * getter becoming what its `readonly` type already claimed to be — an immutable
   * hand-out — not a fix for a live misbehaving UI. The cost is O(n) per read (n ≤
   * MISSION_EVENTS_CAP = 5000), on a path only the debrief polls at 1 Hz.
   */
  getMissionEventJournal = (): readonly MissionEvent[] => [...this.missionEvents];

  /**
   * a1925c02 #3: current journal generation. Bumps on every journal reset;
   * a changed generation means any `seq` baseline from before the reset is
   * meaningless (the counter restarted at 0 and may have regrown past it).
   */
  getMissionEventJournalGeneration = (): number => this.missionEventGeneration;

  /**
   * a1925c02 #2: journal events journaled in the CURRENT mode epoch only.
   * The console producer stamps this slice, so a run that followed a room and
   * then completed solo (or vice versa) never stamps cross-mode events.
   */
  getMissionEventsForCurrentEpoch = (): readonly MissionEvent[] =>
    this.missionEvents.filter((_, i) => this.missionEventEpochs[i] === this.missionEpoch);

  /** a1925c02 #2: bump the mode epoch — subsequent events tag the new epoch. */
  private bumpMissionEpoch = (): void => {
    this.missionEpoch++;
  };

  /**
   * a1925c02 #2/#3: the single journal-reset seam. Clears events + epoch tags
   * together (they are index-aligned) and bumps the generation so a baseline
   * taken under the old generation is detectably stale.
   */
  private resetMissionJournal = (): void => {
    this.missionEvents = [];
    this.missionEventEpochs = [];
    this.missionEventSeq = 0;
    this.missionEventGeneration++;
  };
  /** ADV-01: fork-frame picker source (1 Hz presentation history). */
  getHistory = (): TelemetrySnapshot[] => this.snap.history;

  /**
   * Run generation (see `TwinSnapshot.runGeneration`): the current new-run
   * counter. Bumps only at `handleSelectSpacecraft` /
   * `handleSelectScenario` — the seams that reset `history`/journal. The
   * bump lives in `commit`'s patch (see the call sites) so the incremented
   * value rides the SAME snapshot the history-clear rides: a subscriber
   * can never observe a cleared history under the old generation, nor a
   * new generation over the old run's history.
   */
  getRunGeneration = (): number => this.snap.runGeneration;

  // ── scenario / lifecycle actions ──────────────────────────────────────────
  handleSelectSpacecraft = (model: SpacecraftModel): void => {
    // G1 boot-settle seam: EVERY manual vehicle choice (header picker, the
    // sample drill in App.tsx, and the `twin.setSpacecraftModel` compat
    // proxy — all funnel through here) retires the profile's boot-time
    // authority. After this line, a profile change can never swap the
    // vehicle under the operator.
    this.userSelectedModel = true;
    this.disarmScenarioFault();
    this.transport.setSpacecraftModel(model);
    // setSpacecraftModel resets the engine to fresh nominals, so every fault it held
    // is gone — the mirror has to go with it or getActiveFaults() reports phantoms.
    this.activeFaultLedger.clear();
    this.ringBuffer.clear();
    // ADV-01: new spacecraft = new mission context; the journal is the old
    // run's timeline and must not seed the new run's counterfactuals.
    this.resetMissionJournal();
    // W59-D: new mission context, too — the AAR record. The debrief and the
    // Qualification Certificate are BOTH data-driven on `aarRecord !== null`
    // (layout/modalRegistry.tsx), so without this a spacecraft swap — the
    // store's OTHER "new run" boundary, which already clears the journal,
    // ring buffer and fault ledger above — left the PREVIOUS vehicle's signed
    // certificate and debrief on screen reading the new vehicle's telemetry.
    // Same fix as W59-1 in handleSelectScenario. Deliberately NOT guarded by
    // "model actually changed": a same-vehicle reselect still resets the
    // engine to fresh nominals (this function's contract on every call), so
    // it is a fresh run that retires the record too.
    this.setAarRecord(null);
    // ADV-03: new mission context — re-enable spoken alarms for the new run
    // (fault alarm ids are stable strings, so once-only tracking must reset).
    voiceIO.resetSpokenAlarms();
    // The reset snapshot (fresh nominal state) arrives within one tick; until
    // then keep the last known state rather than fabricating fields.
    this.tickCounter = 0;
    // Run generation: a spacecraft pick is a new run (see the snapshot
    // field doc) — bumped in the same commit that clears history, and
    // deliberately NOT guarded by "model actually changed": a
    // same-vehicle reselect resets the engine to fresh nominals (this
    // function's contract on every call), so it is a fresh run too.
    this.commit({ alarms: [], history: [], runGeneration: this.snap.runGeneration + 1 });
    this.notifyScenario();
  };

  handleSelectScenario = (sc: FDIRScenario): void => {
    const previousScenarioId = this.activeScenario.id;
    this.activeScenario = sc;
    this.scenarioRunId += 1;
    this.disarmScenarioFault();
    // W59-B: also retire the STARTUP fault timer. `armStartupFault` fires a
    // hardcoded `RW2_BEARING_DEGRADATION` 1500 ms after `useSatelliteState`
    // mounts, and `handleSelectScenario` cleared only the SCENARIO timer. So an
    // operator who picked a scenario inside that 1.5 s window — which is the
    // NORMAL path: the console mounts, the picker is the first thing they
    // touch — had the boot fault injected into the run they had just started,
    // up to a second after `handleSelectScenario` had already cleared
    // `activeFaultLedger` and the mission journal.
    //
    // This is the stale-reference resurrection class, exactly: the timer holds a
    // closure over a fault decision made before the run existed, and nothing
    // in the new run's lifecycle had standing to cancel it.
    //
    // OPERATOR IMPACT: the run the operator just selected starts CLEAN on
    // screen, then a second later RW-2 degrades and an alarm fires. The
    // scenario's own checklist has no step for it, so the debrief scores a
    // fault nobody injected on purpose, and `activeFaultLedger` reports a fault
    // the selected scenario never declared.
    //
    // Symmetric with `disarmScenarioFault()` above, and with
    // `handleSelectSpacecraft` — which already calls the scenario disarm for
    // the same "new run, old timers" reason.
    this.disarmStartupFault();
    // W59: a scenario switch STARTS A NEW RUN, so the previous run's record
    // must not outlive it. `setAarRecord` is the ONLY writer of `aarRecord`
    // (twinStore.handleScenarioComplete, the campaign orchestrator via
    // App.setAarRecord, handleRestartScenario) and nothing cleared it here —
    // only `handleRestartScenario` did, and only because it happens to call
    // setAarRecord(null) on the next line.
    //
    // OPERATOR IMPACT: the AAR debrief and the Qualification Certificate
    // modals are both DATA-DRIVEN on `aarRecord !== null`
    // (layout/modalRegistry.tsx `isOpen`). Selecting a different scenario
    // left the PREVIOUS run's signed certificate and debrief on screen,
    // reading the new run's scenario list and telemetry — a certificate
    // whose scenarioId/scenarioTitle belong to the run before the one the
    // operator just started. The stale record also survives into
    // `handleScenarioComplete` only by luck of ordering, so the failure mode
    // is a wrong-record-on-screen, not a lost record.
    //
    // Scoped to a REAL id change: `handleSelectScenario(sameScenario)` is a
    // legitimate RESTART (ConsoleLayout's restart button routes through
    // `handleRestartScenario`, which re-selects the same object) and must
    // keep its existing behaviour — it clears explicitly on the next line.
    if (previousScenarioId !== sc.id) this.setAarRecord(null);
    // ADV-01: a scenario restart is a new run — reset BOTH halves of the
    // branch-source state together (journal AND history). The old asymmetry
    // (journal cleared, history kept) let the debrief offer stale frames from
    // the previous run against the new run's journal — silently wrong forks.
      // Clear the mirror too, not just the engine: this class doc promises the ledger
      // cannot drift from what was actually applied, and twin.getActiveFaults() reads
      // this mirror — a scenario switch used to leave phantom faults behind.
      this.transport.clearAllFaults();
      this.activeFaultLedger.clear();
    this.resetMissionJournal();
    // Ring too (re-review MEDIUM): the journal+history clears above retire the
    // branch-source state, but the 10 Hz ring — the evidence bundle's source
    // when it wins the span pick (`pickTelemetryCsvSource`) — survived, and
    // the bundle bound is upper-only (`time <= endMissionTimeSec`), so the
    // PREVIOUS run's frames passed it as the new run's evidence with no
    // manifest signal. Mirrors `handleSelectSpacecraft`'s ring clear.
    this.ringBuffer.clear();
    // Run generation: a scenario (re)select starts a new run — including
    // the same-vehicle restart, which keeps the id and does not rewind
    // missionTimeSeconds, so consumers need this counter to see it (see
    // the snapshot field doc). Same commit as the history clear above.
    this.commit({ history: [], runGeneration: this.snap.runGeneration + 1 });
    // ADV-03: scenario restart = new run; re-enable spoken alarms (stable
    // fault-alarm ids would otherwise suppress the restarted run entirely).
    voiceIO.resetSpokenAlarms();
    const resolved = resolveScenarioFault(sc);
    // G2 D1-enforcement (docs/g2-fault-contribution-spec.md §2): the ACTIVE
    // PROFILE's faults.enabled decides which faults this spacecraft admits.
    // When it excludes the scenario's fault, the run still STARTS (the operator
    // selected it and its checklist is scored) but NO fault is injected, and the
    // refusal is NAMED on screen. Silently substituting DEFAULT_FALLBACK_FAULT
    // would train a fault the operator never chose; silently dropping it would
    // look like a broken pack. The refusal is deliberately NOT journaled as an
    // 'inject': MissionEvent.kind is a closed mutation union ('inject'|'clear'|
    // 'command') and this run performed no mutation — recording a phantom one is
    // the defect class that union exists to prevent.
    if (resolved.problem) {
      showToast(`${resolved.problem.message} No fault injected for this run.`, 'warning');
    } else if (resolved.declaredFaultType) {
      showToast(
        `Scenario fault type '${resolved.declaredFaultType}' is not supported — injecting ${resolved.fault} instead.`,
        'warning'
      );
    }
    const runId = this.scenarioRunId;
    const onsetMs = Math.max(0, Number(sc.triggerTimeSeconds) || 0) * 1000;
    const inject = (): void => {
      if (runId !== this.scenarioRunId) return;
      this.scenarioFaultTimer = null;
      if (resolved.problem) return;
      this.injectFault(resolved.fault, resolved.intensity, resolved.injectParams);
    };
    if (onsetMs === 0) {
      inject();
    } else {
      this.scenarioFaultTimer = setTimeout(inject, onsetMs);
    }
    this.notifyScenario();
  };

  handleAddCustomScenario = (newSc: FDIRScenario): void => {
    // M5: remember it separately so a later refreshScenarioPacks() rebuild
    // (which sources only library + packs) cannot silently drop it.
    this.customScenarios = [newSc, ...this.customScenarios.filter((s) => s.id !== newSc.id)];
    this.scenarioList = [newSc, ...this.scenarioList];
    this.handleSelectScenario(newSc);
  };

  handleRestartScenario = (): void => {
    this.handleSelectScenario(this.activeScenario);
    this.setAarRecord(null);
  };

  /** ENH-03: command execution is async (worker RPC). The transport pushes a
   *  fresh snapshot right after applying the command, so alarms refresh
   *  immediately after the promise resolves. */
  executeCommand = async (cmd: string, params?: Record<string, unknown>): Promise<{ success: boolean; message: string }> => {
    const result = await this.transport.executeCommand(cmd, params);
    if (result.success) {
      this.journalEvent('command', { commandName: cmd, parameters: params ?? {}, label: cmd });
    }
    return result;
  };

  acknowledgeAlarm = (id: string): void => {
    this.transport.acknowledgeAlarm(id);
  };

  injectFault = (fault: string, intensity: number, params?: InjectParams): void => {
    // G2 D1-enforcement (docs/g2-fault-contribution-spec.md:176-180): consult the
    // ACTIVE PROFILE's selection before ANY mutation — every non-scenario entry
    // point (instructor deck, boot fault, multiplayer host receiver, campaign
    // orchestrator) funnels through here, so this is the single chokepoint. A
    // refusal is not a mutation: no transport call, no ledger write, no journal
    // event (same doctrine as the scenario-path refusal at handleSelectScenario).
    const problem = faultSelectionProblem(fault);
    if (problem) {
      showToast(problem.message, 'warning');
      return;
    }
    // faultSelectionProblem normalized (via normalizeFaultType) to decide
    // admission, but the engine keys its fault state — and matches effects,
    // alarm ids and recovery tails — by CANONICAL name only (no
    // normalizeFaultType anywhere under src/web/src/sim), so forwarding the
    // raw alias here would record an admitted injection the engine silently
    // no-ops. Canonicalize at this chokepoint exactly as the scenario path
    // does (faultRouting.ts resolveScenarioFault: authored =
    // normalizeFaultType(...)). Unknown faults normalize to null and forward
    // raw, preserving the unknown-passthrough semantics byte-for-byte.
    const effectiveFault = normalizeFaultType(fault) ?? fault;
    this.transport.injectFault(effectiveFault, intensity, params ?? {});
    this.activeFaultLedger.set(effectiveFault, intensity);
    this.journalEvent('inject', { faultType: effectiveFault, intensity, injectParams: params ?? {}, label: effectiveFault });
  };

  clearAllFaults = (): void => {
    this.disarmScenarioFault();
    this.transport.clearAllFaults();
    this.activeFaultLedger.clear();
    this.journalEvent('clear', { label: 'Clear all faults' });
  };

  /** S4 (W56+1): export full mission state for server-side persistence. */
  async exportCheckpoint(): Promise<TwinCheckpoint> {
    return this.transport.exportCheckpoint();
  }

  // ── escape hatches (API compatibility; the old hook exposed raw setters) ─
  /** Write-through state override (paused/replay tooling; no live caller). */
  overrideState = (state: SatelliteState): void => {
    this.commit({ state });
  };

  overrideAlarms = (alarms: AlarmItem[]): void => {
    this.commit({ alarms });
  };

  overrideHistory = (history: TelemetrySnapshot[]): void => {
    this.commit({ history });
  };

  setScenarioList = (next: FDIRScenario[]): void => {
    this.scenarioList = next;
    // W59: replacing the list REPLACES the objects in it, and `activeScenario`
    // is a captured reference to one of those objects, not an id. The pack
    // loader dedupes BY ID (`byId.set(...)`), so re-publishing an edited pack
    // under its existing id swaps the object while the id — and therefore the
    // whole signature — is unchanged. Without this re-point, the console kept
    // rendering the SUPERSEDED scenario object: the checklist steps, the
    // success criteria and the fault type an operator executes against were
    // the previous revision's, while the scenario PICKER beside them listed
    // the new one. Only the ACTIVE scenario is re-pointed; selecting a
    // different scenario is `handleSelectScenario`'s job.
    const activeId = this.activeScenario.id;
    const replacement = next.find((s) => s.id === activeId);
    if (replacement) this.activeScenario = replacement;
    this.notifyScenario();
  };

  /**
   * ENH-04: hot-reload server-persisted instructor packs on top of the bundled
   * library. Called at boot and after every authoring-studio publish. Pack
   * scenarios are appended (never replacing the deterministic base), and invalid
   * packs toast their errors instead of being silently dropped.
   */
  refreshScenarioPacks = (): Promise<void> => {
    return loadScenarioPacks().then((result) => {
      // K1-13: `loadScenarioPacks()` is an ASYNC BOUNDARY and its resolver may be any
      // implementation (a degraded provider, a stale mock, a future API change) — the
      // declared return type does not verify the payload. Destructuring
      // `({ scenarios, invalid })` directly threw out of the boot path when the result
      // was null or omitted a key; the boot `.catch(...)` swallowed it, so the failure
      // was visible only as a console error. Normalise here so the boundary can never
      // throw, and the "invalid pack" toast still fires when packs genuinely were bad.
      const packResult =
        result && typeof result === 'object'
          ? (result as Partial<ScenarioPackLoadResult>)
          : {};
      const scenarios = Array.isArray(packResult.scenarios) ? packResult.scenarios : [];
      const invalid = Array.isArray(packResult.invalid) ? packResult.invalid : [];
      // Deterministic base + every valid pack scenario (deduped by scenario id
      // so a re-published pack replaces its earlier compile, not duplicates it).
      const byId = new Map<string, FDIRScenario>(SCENARIO_LIBRARY.map((s) => [s.id, s]));
      for (const packScenario of scenarios) byId.set(packScenario.id, packScenario);
      // M5: re-prepend custom scenarios. A custom id that collides with a
      // library/pack id still wins here (added later), matching the pre-refresh
      // list order where the custom entry sat at the head.
      for (const custom of this.customScenarios) byId.set(custom.id, custom);
      const next = [...byId.values()];
      // W59: route through `setScenarioList` rather than assigning the field,
      // because that is the site that re-points `activeScenario` at the
      // replacement object for a re-published pack id (see its note). An
      // instructor who edits the ACTIVE scenario's pack must see the new
      // steps/criteria on the console, not the superseded revision. The
      // notifyScenario() inside is this method's existing final notification.
      this.setScenarioList(next);
      if (invalid.length) {
        // K1-13: an invalid-pack entry may itself be malformed (no `errors` array),
        // so the detail line cannot index `p.errors[0]` unguarded.
        const detail = invalid
          .map((p) => `${p?.id ?? 'unknown'}: ${Array.isArray(p?.errors) && p.errors.length ? p.errors[0] : 'no error detail'}`)
          .join('; ');
        showToast(`Scenario packs loaded with ${invalid.length} invalid pack(s) — ${detail}`, 'warning');
      } else if (scenarios.length) {
        showToast(`${scenarios.length} instructor scenario pack(s) hot-loaded into the library.`, 'success');
      }
    });
  };

  /** Sets the active scenario WITHOUT the restart semantics (no runId bump,
   *  no fault injection) — use handleSelectScenario for the full action. */
  setActiveScenario = (sc: FDIRScenario): void => {
    this.activeScenario = sc;
    this.notifyScenario();
  };

  // ── replay / live mode ────────────────────────────────────────────────────
  setIsLive = (live: boolean): void => {
    if (this.snap.isLive === live) return;
    if (live) {
      // Returning to live: request a fresh push from the twin NOW (both
      // transports respond synchronously or within one task) so the render
      // state re-syncs immediately, as the old in-store implementation did.
      this.commit({ isLive: true });
      this.transport.requestSnapshot();
    } else {
      this.commit({ isLive: false });
    }
  };

  handleSeek = (index: number): void => {
    const h = this.snap.history;
    if (!this.snap.isLive && h[index]) {
      this.commit({ playbackIndex: index, state: h[index].state });
    } else {
      this.commit({ playbackIndex: index });
    }
  };

  // ── scenario/selector surfaces (stable identity between mutations) ───────
  getScenarioList = (): FDIRScenario[] => this.scenarioList;
  getActiveScenario = (): FDIRScenario => this.activeScenario;
  getScenarioRunId = (): number => this.scenarioRunId;
  /** Latest twin state (last snapshot). For imperative readers. */
  getLastState = (): SatelliteState => this.lastState;

  subscribeScenario = (listener: Listener): (() => void) =>
    this.addSubscription(this.scenarioListeners, listener);
  private notifyScenario(): void {
    this.notify(this.scenarioListeners, 'scenario');
  }

  // ── AAR record (rare mutation, own listener set) ─────────────────────────
  /**
   * W59: mean ADCS health over the ACTIVE reaction wheels, or NaN when there is
   * nothing to average.
   *
   * The expression this replaces was
   *
   *   wheels.reduce((acc, w) => acc + (w.isActive ? w.health : 0), 0)
   *     / Math.max(1, wheels.filter(w => w.isActive).length)
   *
   * whose denominator guard bought a divide-by-zero at the price of a LIE. With
   * no active wheel the numerator is 0 and `Math.max(1, 0)` turns the
   * divide-by-zero into `0 / 1` — a confident **0% ADCS integrity** printed on a
   * training record for a subsystem that was never read. `0` is a real health
   * score and means "this subsystem is destroyed"; "no reading" means the
   * opposite, and an operator reading an after-action review cannot tell them
   * apart. This is the same honesty rule the rest of this file already follows
   * (the `?? 24.1` RW-2 read, `buildRingCsvRow`'s A-05e empty-cell guard).
   *
   * NaN is the correct "unreadable" sentinel here rather than null because
   * `AARRecord.subsystemIntegrityPcts.adcs` is typed `number` (src/types/
   * satellite.ts:349) and BOTH renderers already treat a non-finite value as
   * unreadable: `AfterActionReviewModal.fmtPct` renders '—' and
   * `hasUnreadableIntegrity` raises the "partial readings" banner.
   * `QualificationCertificateModal` likewise filters non-finite values out of
   * its mean rather than letting them poison it. Coercing to a finite
   * placeholder instead would re-introduce exactly the fabrication being fixed.
   *
   * SCOPE NOTE: this field is NOT part of `CertificateHashRecord`
   * (src/shared/aarCanonicalization.ts:21-33), so a NaN here does not make the
   * certificate un-signable — `normalizeHashField` never sees it. The sibling
   * producer in campaignOrchestrator.ts:1073-1087 reaches the same NaN case by a
   * different route and guards it with `finiteOrFallback`; the difference in
   * blast radius is exactly the hash-field membership above.
   */
  private meanActiveWheelHealth(s: { reactionWheels: Array<{ isActive: boolean; health: number }> }): number {
    const active = s.reactionWheels.filter((w) => w.isActive);
    if (active.length === 0) return Number.NaN; // no reading — NOT a 0% health score
    const sum = active.reduce((acc, w) => acc + w.health, 0);
    return sum / active.length;
  }

  /** H-3/C-4 fix carried over verbatim: build the AAR from REAL run metrics.
   *  Scoring model (documented in the AAR UI):
   *  100 base − 0.5×(elapsed − expert, clamped ≥0) − 10×rejectedCommands
   *  − 5×incompleteSteps + health bonus scaled from live globalHealth (0–15). */
  handleScenarioComplete = (timing?: {
    elapsedSeconds: number;
    stepCompletions: number[];
    rejectedCommands: number;
  }): void => {
    audioManager.playRecoverySuccess();

    const s = this.lastState;
    const elapsed = Math.max(1, Math.round(timing?.elapsedSeconds ?? 0));
    const stepsDone = timing?.stepCompletions.length ?? this.activeScenario.steps.length;
    const totalSteps = this.activeScenario.steps.length;
    const rejected = timing?.rejectedCommands ?? 0;
    // W59 (ISS-14): the baseline used to be read as a bare pair of numbers, so the
    // record carried no statement of WHAT KIND of numbers they were and every
    // renderer was free to present them as a standard. `basis` rides along into the
    // record so the qualifier reaches every surface — including the certificate,
    // where `aarCanonicalization.ts` now hashes this whole object (ISS-18).
    // `DEFAULT_AAR_BASELINE` carries the same marker as the campaign's
    // `aar_baseline.basis`, which is the source of truth for these figures.
    const expert = DEFAULT_AAR_BASELINE.expert_time_seconds;
    const avgOperator = DEFAULT_AAR_BASELINE.average_operator_time_seconds;
    const baselineBasis = DEFAULT_AAR_BASELINE.basis;

    const rawScore = computeFdirScore('console', {
      elapsedSeconds: elapsed,
      expertSeconds: expert,
      missedSteps: totalSteps - stepsDone,
      rejectedCommands: rejected,
      globalHealth: s.globalHealth,
    });

    const status: AARRecord['status'] =
      stepsDone < totalSteps ? 'Mission Impaired'
      : s.globalHealth < 60 ? 'Mission Impaired'
      : 'Recovered';

    // A RUN LABELLED "MISSION IMPAIRED" MUST NOT DISPLAY A PERFECT SCORE.
    //
    // Measured 2026-11-30 on a real free-play run: elapsed 58s against a 95s
    // expert baseline, 4/4 steps, 0 rejected — so every penalty term was zero —
    // with globalHealth 55. The +15 health bonus still applied IN FULL because it
    // is additive and unconditional, giving 100 + 8.25 → clamped to 100. The
    // status, meanwhile, hard-gates on `globalHealth < 60` and read
    // "Mission Impaired". The debrief therefore showed "100 / 100" beside
    // "Mission Impaired" — the worst pairing on the artifact an operator keeps.
    //
    // The score was not inflated; it was EARNED on speed and completeness. The
    // inconsistency is that health is a hard gate for status and a small reward
    // for score. Rather than rewrite the formula (which would change the score of
    // every historical run and invalidate every issued certificate hash, since
    // `score` is part of the canonical input), this caps only the IMPAIRED case
    // at the top of the non-recovered band. Any recovered run keeps the exact
    // score it computed before; no past certificate changes.
    const score = status === 'Mission Impaired' ? Math.min(rawScore, 99) : rawScore;

    // S1 (W56): machine-assess the mission's own stated pass conditions. This is
    // the first and only production consumer of the criteria evaluator — before it
    // existed, `success_criteria` travelled from the scenario pack into the AAR's
    // absence, and the certificate was signed over a record that said nothing about
    // whether the run actually met the conditions the scenario author wrote down.
    //
    // The evidence is the run's own telemetry: the final state plus the 1 Hz
    // presentation history oldest-first, which is what the "maintained throughout"
    // rules read. `elapsedSeconds` is the same value the score already uses, so the
    // assessment and the score cannot disagree about how long the run took.
    //
    // A criteria-free pack yields `not-assessed`. That is an HONEST verdict (an
    // empty list verifies nothing) but it is NOT evidence about the mission, and
    // writing it into the record would change the canonical input — and therefore
    // the certificate hash — of every criteria-free run, invalidating hashes that
    // were issued over records whose bytes did not change. So the field is
    // omitted, not set: `undefined` is dropped by JSON.stringify, which is exactly
    // what `aarCanonicalization.ts` documents as load-bearing. A certificate then
    // makes no success claim it cannot back, and pre-existing hashes verify.
    const criteria = this.activeScenario.successCriteria;
    const assessment =
      criteria.length > 0
        ? assessMissionSuccess(
            { scenarioId: this.activeScenario.id, successCriteria: criteria },
            {
              state: s,
              history: this.snap.history.map((h) => h.state),
              elapsedSeconds: elapsed,
            },
          )
        : null;

    const record: AARRecord = {
      scenarioId: this.activeScenario.id,
      scenarioTitle: this.activeScenario.title,
      // Evidence pack step 2 (store-only, never hashed): stamp the profile and
      // scenario-pack identity that produced this run. `undefined` keeps the
      // key out entirely — the bundled default profile nulls `getActiveProfile()`
      // and a bundled-library scenario carries no packId/source, so a default
      // run's record is byte-identical to a pre-step-2 one. The flown model is
      // the one on the state this record was built from (`s`), not a fresh read.
      profileId: getActiveProfile()?.id,
      profileSchemaVersion: getActiveProfile()?.schemaVersion,
      spacecraftModelId: s.spacecraftModel.id,
      scenarioPackId: this.activeScenario.packId,
      scenarioSourceHash: this.activeScenario.customYamlSource
        ? sha256HexOfSource(this.activeScenario.customYamlSource)
        : undefined,
      startTime: Date.now() - elapsed * 1000,
      endTime: Date.now(),
      durationSeconds: elapsed,
      // Mission-clock stamp at completion (see AARRecord.endMissionTimeSec):
      // the evidence bundle bounds its CSV — keyed by missionTimeSeconds —
      // by THIS value, never by the wall-clock `elapsed` above. Same `s`
      // the rest of the record is built from; ALWAYS present on this path
      // (lastState is a live engine state), `undefined` only if it were
      // ever non-finite, in which case the modal bundles unbounded and the
      // manifest says so. Store-only: outside the certificate hash.
      endMissionTimeSec: Number.isFinite(s.missionTimeSeconds) ? s.missionTimeSeconds : undefined,
      status,
      score,
      reactionTimeSeconds: timing?.stepCompletions[0] ?? elapsed,
      stepsCompleted: stepsDone,
      totalSteps,
      // Evidence pack step 4 (store-only, never hashed): per-step measured
      // seconds with their scenario ids, reconstructed from the numeric
      // timing array by position. The `step-N` fallback keeps an id-bearing
      // entry for a scenario whose steps carry no ids; the array is
      // `undefined` only when the caller supplied no timings at all, which
      // keeps the key out of the stored bytes entirely.
      stepCompletions: timing?.stepCompletions ? timing.stepCompletions.map((seconds, i) => ({
        id: this.activeScenario.steps[i]?.id ?? `step-${i + 1}`,
        seconds,
      })) : undefined,
      // Machine-unmeasured: hesitation is a human-panel measurement and this
      // path has no human panel, so it carries 0 — NOT the rejected-command
      // count it previously held. The real count rides on `rejectedCommands`.
      hesitationCount: 0,
      rejectedCommands: rejected,
      mistakes: rejected > 0 ? [`${rejected} telecommand${rejected > 1 ? 's' : ''} rejected during procedure`] : [],
      // The certificate number is minted HERE, at completion, and carried on the
      // record that is persisted — the same format the modal renders
      // (`OD-CERT-<last 6 digits of now>-TN26`). The modal prefers this value over
      // minting its own, so the PDF, the signed export and the stored record all
      // hash the SAME number instead of three different inputs.
      certNumber: `OD-CERT-${String(Date.now()).slice(-6)}-TN26`,
      seniorBaselineComparison: {
        expertTimeSeconds: expert,
        averageOperatorTimeSeconds: avgOperator,
        userTimeSeconds: elapsed,
        // W59 (ISS-14): propagate the basis qualifier into the record itself so it
        // cannot be dropped on the way to the screen (see the note above).
        basis: baselineBasis,
      },
      telemetryLogCount: this.ringBuffer.getCount(),
      subsystemIntegrityPcts: {
        adcs: this.meanActiveWheelHealth(s),
        eps: s.battery.status === 'critical' ? 55 : s.battery.cells.some(c => c.status === 'offline') ? 80 : 96,
        thermal: s.thermalNodes.some(n => n.temperatureC > n.maxTempLimitC) ? 70 : 98,
        comms: s.rf.carrierLock ? 100 : 60,
      },
      // Present only when the pack stated criteria we could evaluate; `undefined`
      // keeps the key out of the canonical JSON entirely (see the note above).
      successAssessment: assessment ? canonicalAssessment(assessment) : undefined,
      // Evidence pack step 3 (store-only, never hashed): this run's mission
      // journal as a persisted snapshot. The journal is cleared per run
      // (handleSelectScenario / handleSelectSpacecraft), so the whole buffer
      // IS this run's slice. HOSTING/FOLLOWING gate: in a multiplayer room the
      // server's RoomJournal is the authoritative record — a local copy would
      // diverge from it, and a follower's local labels leak other seats' actor
      // names — so no local snapshot is stamped there (`undefined` omits the
      // key, byte-identical to a pre-step-3 record).
      // a1925c02 #2: the completion-time gate alone is not enough — follow,
      // leave, then complete solo used to stamp the mixed journal. The stamp
      // now reads only CURRENT-EPOCH events (mode transitions bump the epoch),
      // so a prior room epoch's `[Room]` events are excluded even solo.
      journalSnapshot:
        !this.hosting && !this.following
          ? snapshotMissionJournal(this.getMissionEventsForCurrentEpoch())
          : undefined,
      // Evidence pack step 7: opt NEW records into the marker-gated extended
      // signing set (step-2 identity + step-4 timings + redacted journal).
      // Historical records never gain the marker, so their issued digests are
      // preserved forever — the marker is minted here, at completion, only.
      certificateHashV2: true,
    };
    this.setAarRecord(record);
    // Persist to the server's durable store. Before this, the record lived only
    // in `aarRecord` and vanished on reload — so the durable AAR store, the
    // certificate hash a reviewer verifies, and the signed export (the three
    // artefacts `docs/startup-strategy.md` §2 sells) had nothing to act on for
    // any run produced by this client. Fire-and-forget and never fatal: a demo
    // deployment with no gateway still completes the rehearsal, it just records
    // the truth that nothing durable was written. The result is kept so the AAR
    // surfaces can tell a reviewer which stored record to look up.
    //
    // Run-scoped: `scenarioRunId` bumps only on scenario SELECTION, so two
    // completions of the same scenario share it. The real hazard is a slower
    // POST from run N landing after run N+1 has already set its record, and
    // being shown against N+1. `setAarRecord` above bumped `aarGeneration`; this
    // persist remembers that generation and drops its result if a newer record
    // has since been set (which bumps again).
    const persistGeneration = this.aarGeneration;
    void persistAar(record).then((result) => {
      if (persistGeneration !== this.aarGeneration) return;
      this.lastAarPersist = result;
      this.notify(this.aarListeners, 'AAR');
    });
  };

  subscribeAar = (listener: Listener): (() => void) =>
    this.addSubscription(this.aarListeners, listener);

  setAarRecord = (record: AARRecord | null): void => {
    this.aarRecord = record;
    // A new (or cleared) record invalidates the previous run's persistence
    // outcome AND any persist still in flight for it: bump the generation so a
    // late result for the old record is dropped (see `handleScenarioComplete`),
    // and clear the shown outcome so a reader cannot attribute an old stored id
    // to a new run.
    this.aarGeneration += 1;
    this.lastAarPersist = null;
    this.notify(this.aarListeners, 'AAR');
  };
  getAarRecord = () => this.aarRecord;

  /** The durable-store outcome of the most recent AAR, or null while a persist
   *  is in flight or when no record has been produced. Read by the AAR and
   *  certificate surfaces so a reviewer can cite the stored record's id. */
  getLastAarPersist = (): PersistAarResult | null => this.lastAarPersist;

  /** The current AAR-record generation (bumped by every `setAarRecord`). A
   *  persist path that runs outside `handleScenarioComplete` (the campaign
   *  runner) reads it AFTER its record is set and hands it to
   *  `recordLastAarPersist` on resolution, so a late result for a superseded
   *  record is dropped instead of shown against the newer run. */
  getAarGeneration = (): number => this.aarGeneration;

  /** Record an EXTERNALLY-produced persist outcome (the campaign runner's
   *  `persistAar(aar)`), so `getLastAarPersist()` reflects campaign records in
   *  the SAME shape the console path writes above: the runner's POST is the
   *  only durable write, and discarding its result left the certificate's
   *  signed-export gate refusing campaign records as "not stored". Generation-
   *  guarded like the console path — a result landing after a newer record was
   *  set (which bumps `aarGeneration`) is dropped, never shown against the new
   *  run; `setAarRecord` also cleared the shown outcome, so this sets it fresh.
   *  Returns whether the outcome was recorded (`true`) or dropped as stale
   *  (`false`), so the caller can attribute its log line honestly — an
   *  unconditional "[AAR] stored <id>" would name run N's id against run N+1. */
  recordLastAarPersist = (result: PersistAarResult, generation: number): boolean => {
    if (generation !== this.aarGeneration) return false;
    this.lastAarPersist = result;
    this.notify(this.aarListeners, 'AAR');
    return true;
  };
}

export const twinStore = new TwinStore();
export type { TwinStore };
