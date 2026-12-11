/**
 * Evidence pack step 3 — the mission-journal snapshot that rides on an AAR.
 *
 * `twinStore.missionEvents` is the chronological record of every fault/command
 * mutation on the console (ADV-01). The AAR is the durable evidence of a run;
 * without the journal it says WHEN a run ended but not what the operator did
 * during it. This helper projects that journal onto the persisted record.
 *
 * PROJECTION (lossless). Each event is copied field-by-field — never retained
 * by reference and never mutated (the store's `getMissionEventJournal()` copy
 * is shallow: twinStore.ts:812) — with two redundancy drops that recover no
 * information because the dropped value is derivable from a surviving field:
 *   - `label` when it merely repeats `faultType` (inject), `commandName`
 *     (command), or the literal `'Clear all faults'` (clear) — which is what
 *     `twinStore.journalEvent` stamps by default. A label carrying MORE than
 *     that (an actor name, a free-text note) is kept verbatim.
 *   - empty `parameters` / `injectParams` objects.
 *
 * PER-VALUE CAPS (mirror of the server room journal). The server's
 * `journalSafeParameters` (server.ts:422) keeps only small finite scalars,
 * drops any string longer than 2048 chars, and caps an object at 64 keys.
 * The same caps are applied HERE, at projection time, so an oversized value
 * that would be dropped server-side is dropped identically client-side
 * instead of inflating (then truncating) the snapshot:
 *   - parameters: finite numbers and booleans pass verbatim; strings pass
 *     only when ≤ 2048 chars; non-scalars (objects, arrays, undefined,
 *     non-finite numbers) are dropped; at most 64 keys, in insertion order.
 *     An object left empty by the caps is omitted, not persisted as `{}`.
 *   - injectParams: `InjectParams` is already `Record<string, number |
 *     boolean>` (types/satellite.ts:3), so the same scalar rule applies
 *     (non-finite values dropped).
 *   - label: kept only when it differs from the derivable value above, and
 *     truncated to 256 chars when longer — a label is evidence of WHO/WHAT,
 *     not a payload, and an unbounded one would eat the byte budget.
 *   - faultType / commandName: closed-vocabulary tokens at the producer,
 *     bounded here to the server's 128-char cap — a token longer than that is
 *     DROPPED (the key is omitted), never truncated, because a truncated
 *     token is a different fault/command than the one that ran.
 *   - intensity: kept only when finite and ≥ 0 (the server schema is
 *     `z.number().min(0)`); a non-finite or negative value is DROPPED (the
 *     key is omitted), never clamped — clamping would fabricate a severity.
 *     One bad value must never 400 the whole signed record.
 * The caps are per-VALUE shaping only; they never count as omission. A
 * projected event is always present iff its source event is; only the
 * byte-budget trim below removes whole events.
 *
 * BYTE-BUDGET TRIM. The snapshot's serialized form must fit `maxBytes`
 * (default 12,288) so the whole persisted AAR body stays under the server's
 * 16 kb POST limit (`express.json({ limit: '16kb' })`, server.ts:268 — 12,288
 * of journal + the fixed remainder of the record leaves headroom).
 *   - If the full projection fits: `truncated: false`, `omittedCount: 0`.
 *   - Else every inject/clear event is kept IN FULL and the remaining budget
 *     is filled with commands NEWEST first; `truncated: true` and
 *     `omittedCount` counts exactly the events the trim excluded.
 *   - If inject/clear events alone exceed the budget, the OLDEST of them are
 *     dropped too (newest kept) and are counted in `omittedCount` the same
 *     way — the budget is a hard bound, never exceeded.
 * Kept events stay in chronological order with their original `seq` values,
 * so a reader can see the gaps the trim left. The trim is deterministic:
 * same input, same output, byte for byte. No clock is read inside.
 *
 * Absent ⇒ key omitted. An empty journal (or a journal that is empty after
 * projection) yields `undefined`, so a run with no mutations carries no
 * `journalSnapshot` key at all — byte-identical to a pre-step-3 record.
 */
import type { MissionEvent } from '../sim/branchSimulator';
import type { AARRecord, MissionEventSnapshot } from '../types/satellite';

/** Default serialized budget for the snapshot — see the module doc. */
export const JOURNAL_SNAPSHOT_MAX_BYTES = 12_288;

/** Per-value caps mirrored from the server room journal (see module doc). */
const MAX_PARAM_STRING_CHARS = 2048;
const MAX_PARAM_KEYS = 64;
const MAX_LABEL_CHARS = 256;

/** The derivable default label `twinStore.journalEvent` stamps per kind. */
function derivableLabel(event: MissionEvent): string | undefined {
  if (event.kind === 'inject') return event.faultType;
  if (event.kind === 'command') return event.commandName;
  return 'Clear all faults';
}

/**
 * Project `parameters` onto its evidence-safe subset: finite numbers and
 * booleans verbatim, strings up to 2048 chars, at most 64 keys (insertion
 * order), everything else dropped. Returns `undefined` when nothing survives
 * (including an absent/empty source), so the key is omitted rather than
 * persisted empty.
 */
function projectParameters(
  parameters: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!parameters) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (Object.keys(out).length >= MAX_PARAM_KEYS) break;
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === 'boolean') {
      out[key] = value;
    } else if (typeof value === 'string' && value.length <= MAX_PARAM_STRING_CHARS) {
      out[key] = value;
    }
    // Non-scalars, non-finite numbers, and oversized strings are dropped:
    // they cannot be evidence anyway (server journalSafeParameters doctrine).
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Project `injectParams` (already `Record<string, number | boolean>`) onto
 * finite scalars only, capped at 64 keys. Returns `undefined` when nothing
 * survives, so an all-`{}` source omits the key.
 */
function projectInjectParams(
  injectParams: MissionEvent['injectParams'],
): MissionEventSnapshot['injectParams'] {
  if (!injectParams) return undefined;
  const out: NonNullable<MissionEventSnapshot['injectParams']> = {};
  for (const [key, value] of Object.entries(injectParams)) {
    if (Object.keys(out).length >= MAX_PARAM_KEYS) break;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Server-mirror bound for faultType/commandName tokens (server.ts journal
 *  schema: `.max(128)`). Longer tokens are dropped, not truncated. */
const MAX_TOKEN_CHARS = 128;

/** Project one journal event onto its persisted shape (a fresh object). */
function projectEvent(event: MissionEvent): MissionEventSnapshot {
  const projected: MissionEventSnapshot = {
    seq: event.seq,
    kind: event.kind,
    atMissionTimeSeconds: event.atMissionTimeSeconds,
    wallClockMs: event.wallClockMs,
  };
  // Label: drop the derivable default (lossless — a reader recomputes it from
  // kind/faultType/commandName); keep anything carrying more information,
  // bounded so one unbounded label cannot eat the byte budget.
  if (event.label !== derivableLabel(event)) {
    projected.label = event.label.slice(0, MAX_LABEL_CHARS);
  }
  if (event.faultType !== undefined && event.faultType.length <= MAX_TOKEN_CHARS) {
    projected.faultType = event.faultType;
  }
  if (
    event.intensity !== undefined &&
    Number.isFinite(event.intensity) &&
    event.intensity >= 0
  ) {
    projected.intensity = event.intensity;
  }
  const injectParams = projectInjectParams(event.injectParams);
  if (injectParams !== undefined) projected.injectParams = injectParams;
  if (event.commandName !== undefined && event.commandName.length <= MAX_TOKEN_CHARS) {
    projected.commandName = event.commandName;
  }
  const parameters = projectParameters(event.parameters);
  if (parameters !== undefined) projected.parameters = parameters;
  return projected;
}

type JournalSnapshot = NonNullable<AARRecord['journalSnapshot']>;

/** Byte length of `text` in UTF-8 — the unit the server's 16 kb limit and
 *  this budget are both denominated in. `String.length` counts UTF-16 code
 *  units, so an all-`é` payload measured "fits" while its wire bytes bust
 *  the server limit and the whole AAR POST 400s. */
const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/** Serialized size of a candidate snapshot, wrapper included. */
function serializedBytes(events: MissionEventSnapshot[], truncated: boolean, omittedCount: number): number {
  const candidate: JournalSnapshot = { version: 1, truncated, omittedCount, events };
  return utf8Bytes(JSON.stringify(candidate));
}

/**
 * Project `events` (oldest-first, as `getMissionEventJournal()` returns them)
 * into an `AARRecord['journalSnapshot']`, or `undefined` when the projection
 * is empty. See the module doc for the projection, caps, and trim contract.
 */
export function snapshotMissionJournal(
  events: readonly MissionEvent[],
  opts: { maxBytes?: number } = {},
): JournalSnapshot | undefined {
  const maxBytes = opts.maxBytes ?? JOURNAL_SNAPSHOT_MAX_BYTES;
  if (events.length === 0) return undefined;

  const projected = events.map(projectEvent);
  if (serializedBytes(projected, false, 0) <= maxBytes) {
    return { version: 1, truncated: false, omittedCount: 0, events: projected };
  }

  // Over budget. Inject/clear events are the run's fault history — kept in
  // full first; commands fill what is left, newest first. `omittedCount` in
  // the final wrapper is wider than the provisional `0` used while measuring,
  // so the measurement reserves digits for the largest possible count
  // (the full event count) — the kept set can then never grow past the
  // budget when the true count is written in.
  const reserveCount = projected.length;
  const kept = new Set<number>();
  let keptBytes = serializedBytes([], true, reserveCount);
  const encoder = new TextEncoder();
  const fits = (event: MissionEventSnapshot): boolean =>
    keptBytes + encoder.encode(JSON.stringify(event)).length + 1 <= maxBytes; // +1: the array comma
  const take = (index: number): void => {
    kept.add(index);
    keptBytes += encoder.encode(JSON.stringify(projected[index])).length + 1;
  };

  // Pass 1 — every inject/clear, oldest-first so the kept set is a prefix of
  // them; if they alone bust the budget the tail (oldest) is what was not
  // taken... except the newest must survive: take oldest-first but stop,
  // then the unkept oldest are dropped. To keep the NEWEST inject/clear when
  // even they bust the budget, walk them newest-first here and let the sort
  // below restore chronology; the dropped ones are then the oldest, as
  // specified. (When they fit, order of taking is irrelevant.)
  const priorityIndexes: number[] = [];
  const commandIndexes: number[] = [];
  projected.forEach((event, index) => {
    if (event.kind === 'command') commandIndexes.push(index);
    else priorityIndexes.push(index);
  });
  for (let i = priorityIndexes.length - 1; i >= 0; i--) {
    const index = priorityIndexes[i]!;
    if (fits(projected[index]!)) take(index);
  }
  // Pass 2 — commands newest-first into the remaining budget.
  for (let i = commandIndexes.length - 1; i >= 0; i--) {
    const index = commandIndexes[i]!;
    if (fits(projected[index]!)) take(index);
  }

  const keptEvents = projected.filter((_, index) => kept.has(index));
  const omittedCount = projected.length - keptEvents.length;
  // The reserve assumption bounds the final wrapper at or below the measured
  // size, so this holds by construction; the fallback to an empty event list
  // only guards a degenerate maxBytes smaller than the wrapper itself.
  if (serializedBytes(keptEvents, true, omittedCount) > maxBytes) {
    return { version: 1, truncated: true, omittedCount: projected.length, events: [] };
  }
  return { version: 1, truncated: true, omittedCount, events: keptEvents };
}
