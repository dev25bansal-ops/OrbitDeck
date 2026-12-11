/**
 * xAPI statement emitter — pure projection of OrbitDeck run evidence into
 * Experience API statements. No store, transport, fetch, or DOM access; no
 * `Date.now()` (every timestamp comes from the source record); inputs are
 * never mutated. Statement `id`s are deterministic hashes derived from
 * (source, seq | alarmId+transition, timestamp) so re-emission is idempotent:
 * the same evidence always yields byte-identical statements.
 *
 * HONESTY RULES (load-bearing — do not weaken):
 *
 *  - Solo-mode rows carry no operator identity. Their actor is the explicit
 *    placeholder `{"objectType":"Agent","name":"solo-operator","account":
 *    {"homePage":"https://orbitdeck.dev","name":"solo-operator-anonymous"}}`
 *    PAIRED with the extension flag `soloActorAbsent: true`. The account IFI
 *    makes every statement strictly LRS-conformant (exactly one IFI); the
 *    flag discloses that no real operator identity stands behind it. The
 *    placeholder without the flag would fabricate an identity; the flag
 *    without the placeholder would leave a statement actorless. Never emit
 *    one without the other. The account name lives in a reserved
 *    sub-namespace (`solo-operator-anonymous`): a room actor literally named
 *    `solo-operator` (or even `solo-operator-anonymous`) can never mint the
 *    placeholder IFI — `skillsAgent` refuses that exact reserved name.
 *  - `facilitator-intervened` is emitted ONLY from room-journal events whose
 *    gateway-stamped `role` is `instructor` (inject/clear/command). A solo
 *    facilitator is indistinguishable from the operator in solo evidence, so
 *    solo rows never guess it.
 *  - `result.success` for `command-executed` is `true` when the command is
 *    present in a (success-only) journal. Absence never becomes `false`.
 *  - `context.platform` is OMITTED. No app/build version constant exists in
 *    the tree (package version is `0.0.0`), and this module never invents one.
 *
 * DECISIONS (scout spec — pinned by xapiStatements.test.ts):
 *
 *  - Scenario completion success mapping from AAR status: `Recovered` → true;
 *    `Mission Impaired` / `Loss of Vehicle` → false. The record's
 *    `successAssessment` text (when present) is joined into extensions.
 *  - Score: `result.score.scaled = clamp(score / 100, 0, 1)`. The AAR score
 *    is 0–100 based (`clampScore` in scenarios/scoring.ts clamps to [0,100];
 *    twinStore caps Mission-Impaired runs at 99). Non-finite scores omit
 *    `result.score` entirely rather than emitting NaN/Infinity.
 *  - Duration: ISO-8601 duration string computed from seconds
 *    (`PT#.#S` form, with H/M decomposition when needed) — never approximated.
 */
import type { JournalEvent, RoomJournal } from './missionJournal.js';

// ── xAPI statement shape (the subset this emitter produces) ──────────────────

export interface XapiAgent {
  objectType: 'Agent';
  name: string;
  account?: { homePage: string; name: string };
}

export interface XapiVerb {
  id: string;
  display: { 'en-US': string };
}

export interface XapiActivity {
  objectType: 'Activity';
  id: string;
  definition?: { name: { 'en-US': string } };
}

export interface XapiResult {
  success?: boolean;
  score?: { scaled: number };
  duration?: string;
  extensions?: Record<string, unknown>;
}

export interface XapiContext {
  revision?: string;
  platform?: string;
  extensions?: Record<string, unknown>;
}

export interface XapiStatement {
  id: string;
  actor: XapiAgent;
  verb: XapiVerb;
  object: XapiActivity;
  result?: XapiResult;
  context?: XapiContext;
  /** ISO-8601 timestamp copied verbatim from the source evidence. */
  timestamp: string;
  stored?: string;
}

// ── Extension IRIs (every extension key below is one of these) ───────────────

export const XAPI_VERB_NS = 'https://orbitdeck.dev/xapi/verbs/';
export const XAPI_ACTIVITY_NS = 'https://orbitdeck.dev/xapi/activities/';
export const XAPI_EXT_NS = 'https://orbitdeck.dev/xapi/extensions/';
export const XAPI_ACCOUNT_HOME = 'https://orbitdeck.dev';
const SOLO_ACTOR_NAME = 'solo-operator';
/**
 * Reserved account name for the anonymous solo placeholder — a sub-namespace
 * `skillsAgent` can never mint from a gateway actor string (see soloActor).
 */
const SOLO_ACCOUNT_NAME = 'solo-operator-anonymous';

const EXT = {
  soloActorAbsent: `${XAPI_EXT_NS}soloActorAbsent`,
  role: `${XAPI_EXT_NS}role`,
  journalSeq: `${XAPI_EXT_NS}journalSeq`,
  roomId: `${XAPI_EXT_NS}roomId`,
  intensity: `${XAPI_EXT_NS}intensity`,
  label: `${XAPI_EXT_NS}label`,
  successAssessment: `${XAPI_EXT_NS}successAssessment`,
  status: `${XAPI_EXT_NS}status`,
  certNumber: `${XAPI_EXT_NS}certNumber`,
  steps: `${XAPI_EXT_NS}steps`,
  subsystem: `${XAPI_EXT_NS}subsystem`,
  component: `${XAPI_EXT_NS}component`,
  severity: `${XAPI_EXT_NS}severity`,
  title: `${XAPI_EXT_NS}title`,
  profileId: `${XAPI_EXT_NS}profileId`,
  profileSchemaVersion: `${XAPI_EXT_NS}profileSchemaVersion`,
  scenarioSourceHash: `${XAPI_EXT_NS}scenarioSourceHash`,
  scenarioPackId: `${XAPI_EXT_NS}scenarioPackId`,
  spacecraftModelId: `${XAPI_EXT_NS}spacecraftModelId`,
} as const;

// ── Structural input types ───────────────────────────────────────────────────
// Deliberately structural (not imports of web-only modules): satellite.ts and
// branchSimulator.ts live under src/web, which src/shared must not depend on.
// The web-side producers satisfy these shapes field-for-field.

/** One solo mission-journal event (twinStore MissionEvent, structurally). */
export interface MissionEventLike {
  seq: number;
  /** Wall-clock ms (twinStore stamps Date.now() at record time). */
  wallClockMs: number;
  kind: 'inject' | 'clear' | 'command';
  faultType?: string;
  intensity?: number;
  commandName?: string;
  /** Human-readable actor/source label stamped by the store. */
  label: string;
}

/** One active alarm (satellite.ts AlarmItem, structurally). */
export interface AlarmItemLike {
  id: string;
  /** Wall-clock epoch-ms when the alarm raised. */
  timestamp: number;
  /** Same clock; present only once acknowledged. */
  acknowledgedAt?: number;
  /** Same clock; present only once cleared. */
  clearedAt?: number;
  subsystem: string;
  component: string;
  severity: string;
  title: string;
  message: string;
  acknowledged: boolean;
  cleared: boolean;
}

/** The after-action record (satellite.ts AARRecord, structurally). */
export interface AarRecordLike {
  scenarioId: string;
  scenarioTitle: string;
  startTime: number;
  endTime: number;
  durationSeconds: number;
  status: string;
  score: number;
  stepsCompleted: number;
  totalSteps: number;
  certNumber?: string;
  successAssessment?: string;
  profileId?: string;
  profileSchemaVersion?: number;
  spacecraftModelId?: string;
  scenarioPackId?: string;
  scenarioSourceHash?: string;
}

/** Run-scoped facts the solo/alarm emitters need but a single row lacks. */
export interface XapiRunContext {
  scenarioId: string;
  /** Scenario-pack revision pin; lands in `context.revision`. */
  revision?: string;
}

// ── Deterministic ids + small pure helpers ───────────────────────────────────

/** FNV-1a (32-bit) over the canonical key — dependency-free, stable across runtimes. */
function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, '0')}`;
}

/** RFC-4122-shaped deterministic UUID derived from the canonical key. */
export function deterministicStatementId(canonicalKey: string): string {
  const hexOf = (input: string): string => fnv1aHex(input).replace(/^fnv1a-/, '');
  const hex = (hexOf(canonicalKey) + hexOf(`${canonicalKey}::b`) + hexOf(`${canonicalKey}::c`) + hexOf(`${canonicalKey}::d`)).slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Epoch-ms → ISO-8601. Throws on non-finite input rather than emitting "Invalid Date". */
function isoFromMs(ms: number): string {
  if (!Number.isFinite(ms)) throw new TypeError(`xapiStatements: non-finite timestamp ${ms}`);
  return new Date(ms).toISOString();
}

/**
 * ISO-8601 duration from seconds, computed (never approximated):
 * 0 → "PT0S", 12.5 → "PT12.5S", 90 → "PT1M30S", 3661.25 → "PT1H1M1.25S".
 * Non-finite or negative input yields undefined (caller omits the field).
 */
export function isoDurationFromSeconds(seconds: number): string | undefined {
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  const totalMs = Math.round(seconds * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  const frac = ms === 0 ? '' : `.${String(ms).padStart(3, '0').replace(/0+$/, '')}`;
  const time =
    `${hours > 0 ? `${hours}H` : ''}` +
    `${min > 0 ? `${min}M` : ''}` +
    `${sec > 0 || ms > 0 || totalMs === 0 ? `${sec}${frac}S` : ''}`;
  return `PT${time === '' ? '0S' : time}`;
}

/** 0–100 AAR score → clamped scaled score; non-finite omits (undefined). */
function scaledScore(score100: number): number | undefined {
  if (!Number.isFinite(score100)) return undefined;
  return Math.max(0, Math.min(1, score100 / 100));
}

function soloActor(): XapiAgent {
  return {
    objectType: 'Agent',
    name: SOLO_ACTOR_NAME,
    // Reserved sub-namespace: no gateway actor string can mint this account
    // name (skillsAgent refuses it), so the placeholder IFI can never collide
    // with a real room actor's IFI. Always paired with soloActorAbsent: true.
    account: { homePage: XAPI_ACCOUNT_HOME, name: SOLO_ACCOUNT_NAME },
  };
}

function skillsAgent(actor: string): XapiAgent {
  // Suffix EVERY gateway actor with '-room'. Appending a fixed suffix is
  // injective (strip exactly one trailing '-room' to invert) and keeps the
  // result inside the room sub-namespace, so this can never mint the reserved
  // solo placeholder account name ('solo-operator-anonymous', no '-room'
  // suffix) from any gateway actor string. Suffixing only the reserved name —
  // the earlier shape — was non-injective: 'solo-operator-anonymous' and
  // 'solo-operator-anonymous-room' collided on one LRS identity.
  const name = `${actor}-room`;
  return {
    objectType: 'Agent',
    name,
    account: { homePage: XAPI_ACCOUNT_HOME, name },
  };
}

function verb(slug: string, display: string): XapiVerb {
  return { id: `${XAPI_VERB_NS}${slug}`, display: { 'en-US': display } };
}

function activity(kind: 'scenario' | 'fault' | 'alarm' | 'command', idPart: string, name?: string): XapiActivity {
  const act: XapiActivity = { objectType: 'Activity', id: `${XAPI_ACTIVITY_NS}${kind}/${idPart}` };
  if (name !== undefined) act.definition = { name: { 'en-US': name } };
  return act;
}

/** Scenario-pack revision context, from the step-2 AAR fields (+ optional ctx revision). */
function revisionContext(revision: string | undefined, ext: Record<string, unknown>): XapiContext {
  const ctx: XapiContext = {};
  if (revision !== undefined) ctx.revision = revision;
  if (Object.keys(ext).length > 0) ctx.extensions = ext;
  return ctx;
}

function aarRevisionEvidence(record: AarRecordLike): { revision: string | undefined; ext: Record<string, unknown> } {
  const ext: Record<string, unknown> = {};
  if (record.profileId !== undefined) ext[EXT.profileId] = record.profileId;
  if (record.profileSchemaVersion !== undefined) ext[EXT.profileSchemaVersion] = record.profileSchemaVersion;
  if (record.scenarioSourceHash !== undefined) ext[EXT.scenarioSourceHash] = record.scenarioSourceHash;
  if (record.scenarioPackId !== undefined) ext[EXT.scenarioPackId] = record.scenarioPackId;
  if (record.spacecraftModelId !== undefined) ext[EXT.spacecraftModelId] = record.spacecraftModelId;
  const revision = record.scenarioSourceHash ?? record.scenarioPackId;
  return { revision, ext };
}

// ── Room journal (multiplayer) ───────────────────────────────────────────────

function roomEventVerb(event: JournalEvent): { slug: string; display: string } | null {
  switch (event.kind) {
    case 'inject':
      return { slug: 'fault-injected', display: 'injected fault' };
    case 'clear':
      return { slug: 'alarm-cleared', display: 'cleared fault' };
    case 'command':
      return { slug: 'command-executed', display: 'executed command' };
    case 'session':
      return null;
    default:
      return null;
  }
}

/**
 * MP room journal → statements. Actor/role/timestamp are copied verbatim from
 * the gateway-stamped JournalEvent. `session` rows emit nothing (no verb maps
 * to them); instructor inject/clear/command rows ALSO emit a
 * `facilitator-intervened` statement — the only place that verb is minted.
 */
export function roomJournalToStatements(journal: RoomJournal): XapiStatement[] {
  const statements: XapiStatement[] = [];
  for (const event of journal.events) {
    const mapped = roomEventVerb(event);
    if (mapped === null) continue;
    const ts = isoFromMs(event.ts);
    const actor = skillsAgent(event.actor);
    const baseExt: Record<string, unknown> = {
      [EXT.role]: event.role,
      [EXT.journalSeq]: event.seq,
      [EXT.roomId]: journal.roomId,
    };
    const object = event.kind === 'command'
      ? activity('command', event.commandName ?? 'unknown', event.commandName)
      : activity('fault', event.faultType ?? 'unknown', event.faultType);

    statements.push({
      id: deterministicStatementId(`room-journal:${journal.roomId}:${event.seq}:${ts}:${mapped.slug}`),
      actor,
      verb: verb(mapped.slug, mapped.display),
      object,
      ...(event.kind === 'command' ? { result: { success: true } } : {}),
      context: { extensions: { ...baseExt } },
      timestamp: ts,
    });

    if (event.role === 'instructor') {
      statements.push({
        id: deterministicStatementId(`room-journal-facilitator:${journal.roomId}:${event.seq}:${ts}`),
        actor,
        verb: verb('facilitator-intervened', 'intervened as facilitator'),
        object,
        context: { extensions: { ...baseExt } },
        timestamp: ts,
      });
    }
  }
  return statements;
}

// ── Solo mission journal ─────────────────────────────────────────────────────

/**
 * Solo mission events → statements. The solo journal stamps no operator
 * identity (only a human-readable `label`), so every statement carries the
 * flagged solo placeholder actor. Commands present in the journal succeeded
 * (the journal records applied mutations only) → `success: true`; absence of
 * a command never emits `false`. `facilitator-intervened` is never minted
 * here — solo rows cannot distinguish a facilitator from the operator.
 */
export function missionEventsToStatements(events: readonly MissionEventLike[], runCtx: XapiRunContext): XapiStatement[] {
  const statements: XapiStatement[] = [];
  for (const event of events) {
    const ts = isoFromMs(event.wallClockMs);
    const ext: Record<string, unknown> = {
      [EXT.soloActorAbsent]: true,
      [EXT.journalSeq]: event.seq,
      [EXT.label]: event.label,
    };
    if (event.kind === 'inject' && event.intensity !== undefined) ext[EXT.intensity] = event.intensity;
    const ctx = revisionContext(runCtx.revision, ext);

    if (event.kind === 'command') {
      statements.push({
        id: deterministicStatementId(`mission-event:${event.seq}:${ts}:command-executed`),
        actor: soloActor(),
        verb: verb('command-executed', 'executed command'),
        object: activity('command', event.commandName ?? 'unknown', event.commandName),
        result: { success: true },
        context: ctx,
        timestamp: ts,
      });
    } else {
      const slug = event.kind === 'inject' ? 'fault-injected' : 'alarm-cleared';
      statements.push({
        id: deterministicStatementId(`mission-event:${event.seq}:${ts}:${slug}`),
        actor: soloActor(),
        verb: verb(slug, event.kind === 'inject' ? 'injected fault' : 'cleared fault'),
        object: activity('fault', event.faultType ?? 'unknown', event.faultType),
        context: ctx,
        timestamp: ts,
      });
    }
  }
  return statements;
}

// ── Alarms (from AlarmItem directly — never the lossy history projection) ────

/**
 * AlarmItems → raised / acknowledged / cleared statements, one per transition
 * present on the item. Acknowledgement latency (raised → acknowledged) lands
 * in `result.duration` (ISO-8601) on the acknowledged statement when both
 * stamps exist; it is omitted when the acknowledgement stamp is absent.
 * Alarm rows carry no operator identity → flagged solo placeholder actor.
 */
export function alarmItemsToStatements(items: readonly AlarmItemLike[], runCtx: XapiRunContext): XapiStatement[] {
  const statements: XapiStatement[] = [];
  for (const item of items) {
    const object = activity('alarm', item.id, item.title);
    const baseExt: Record<string, unknown> = {
      [EXT.soloActorAbsent]: true,
      [EXT.subsystem]: item.subsystem,
      [EXT.component]: item.component,
      [EXT.severity]: item.severity,
      [EXT.title]: item.title,
    };
    const ctx = revisionContext(runCtx.revision, baseExt);

    const raisedTs = isoFromMs(item.timestamp);
    statements.push({
      id: deterministicStatementId(`alarm:${item.id}:raised:${raisedTs}`),
      actor: soloActor(),
      verb: verb('alarm-raised', 'alarm raised'),
      object,
      context: ctx,
      timestamp: raisedTs,
    });

    if (item.acknowledgedAt !== undefined) {
      const ackTs = isoFromMs(item.acknowledgedAt);
      const latency = isoDurationFromSeconds((item.acknowledgedAt - item.timestamp) / 1000);
      statements.push({
        id: deterministicStatementId(`alarm:${item.id}:acknowledged:${ackTs}`),
        actor: soloActor(),
        verb: verb('alarm-acknowledged', 'acknowledged alarm'),
        object,
        ...(latency !== undefined ? { result: { duration: latency } } : {}),
        context: ctx,
        timestamp: ackTs,
      });
    }

    if (item.clearedAt !== undefined) {
      const clearedTs = isoFromMs(item.clearedAt);
      statements.push({
        id: deterministicStatementId(`alarm:${item.id}:cleared:${clearedTs}`),
        actor: soloActor(),
        verb: verb('alarm-cleared', 'cleared alarm'),
        object,
        context: ctx,
        timestamp: clearedTs,
      });
    }
  }
  return statements;
}

// ── AAR record ───────────────────────────────────────────────────────────────

/**
 * AAR record → scenario-started (at `startTime`) + scenario-completed (at
 * `endTime`). The record carries no operator identity, so both statements use
 * the flagged solo placeholder actor. Completion carries the decided success
 * mapping (Recovered → true; Mission Impaired / Loss of Vehicle → false),
 * the clamped scaled score, and the computed ISO-8601 duration from
 * `durationSeconds`. `scenarioSourceHash` (else `scenarioPackId`) becomes
 * `context.revision`; the remaining step-2 identity fields ride in extensions.
 */
export function aarRecordToStatements(record: AarRecordLike): XapiStatement[] {
  const { revision, ext } = aarRevisionEvidence(record);
  const ctx = revisionContext(revision, ext);
  const object = activity('scenario', record.scenarioId, record.scenarioTitle);

  const startedTs = isoFromMs(record.startTime);
  const completedTs = isoFromMs(record.endTime);

  const started: XapiStatement = {
    id: deterministicStatementId(`aar:${record.scenarioId}:started:${startedTs}`),
    actor: soloActor(),
    verb: verb('scenario-started', 'started scenario'),
    object,
    context: { ...ctx, extensions: { ...(ctx.extensions ?? {}), [EXT.soloActorAbsent]: true } },
    timestamp: startedTs,
  };

  const duration = isoDurationFromSeconds(record.durationSeconds);
  const scaled = scaledScore(record.score);
  const resultExt: Record<string, unknown> = {};
  if (record.successAssessment !== undefined) resultExt[EXT.successAssessment] = record.successAssessment;
  resultExt[EXT.status] = record.status;
  if (record.certNumber !== undefined) resultExt[EXT.certNumber] = record.certNumber;
  resultExt[EXT.steps] = { completed: record.stepsCompleted, total: record.totalSteps };

  const completedResult: XapiResult = {
    success: record.status === 'Recovered',
    extensions: resultExt,
  };
  if (scaled !== undefined) completedResult.score = { scaled };
  if (duration !== undefined) completedResult.duration = duration;

  const completed: XapiStatement = {
    id: deterministicStatementId(`aar:${record.scenarioId}:${record.certNumber ?? record.endTime}:completed:${completedTs}`),
    actor: soloActor(),
    verb: verb('scenario-completed', 'completed scenario'),
    object,
    result: completedResult,
    context: { ...ctx, extensions: { ...(ctx.extensions ?? {}), [EXT.soloActorAbsent]: true } },
    timestamp: completedTs,
  };

  return [started, completed];
}
