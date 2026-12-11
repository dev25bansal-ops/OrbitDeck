/**
 * xAPI statement validator — pure, offline mirror of the LRS MUST-reject list
 * (xAPI Data §2.4 + LRS Requirements). No store, transport, fetch, or DOM
 * access; the future-timestamp check never reads the wall clock (callers
 * inject `nowMs`, and the check is skipped entirely when it is absent).
 *
 * `problems[]` entries are stable, greppable path strings of the form
 * `"<path>: <expectation>"` (e.g. `"result.score.scaled: expected number"`),
 * emitted in a deterministic check order with exact duplicates removed.
 *
 * Rules enforced (every one is a spec MUST an LRS must reject):
 *  - `actor` / `verb` / `object` present; `verb.id` a non-empty IRI with scheme.
 *  - `object.objectType` ∈ Activity (default when absent) / Agent / Group /
 *    SubStatement / StatementRef; Activity `id` is an IRI; StatementRef `id`
 *    is a UUID; SubStatement is validated recursively as a statement.
 *  - Agent/Group actors carry exactly ONE IFI among
 *    mbox / mbox_sha1sum / openid / account; mbox is a `mailto:` IRI;
 *    account has `homePage` IRI with scheme + `name`.
 *  - No `null` anywhere EXCEPT inside `extensions` objects.
 *  - `result.score` fields numeric; `result.success` / `result.completion`
 *    booleans; `result.duration` an ISO-8601 duration string.
 *  - `timestamp` parses as a date and is not after the injected `nowMs`.
 *  - `id` (when present) matches the RFC-4122 variant-2 UUID string form
 *    (any version digit).
 *  - `context.revision` is a string when present.
 *  - `authority` / `context.instructor` / `context.team` (when present) are
 *    valid Agent/Group actors with exactly one IFI — no placeholder exemption.
 *  - Top-level keys are case-exact: unknown top-level keys are rejected.
 *  - Voiding shape: a verb ending `/voided` requires a StatementRef object.
 *
 * No exemption exists for OrbitDeck's solo placeholder: the emitter pairs
 * `soloActorAbsent: true` (disclosure that no real operator identity exists)
 * with an `account` IFI, so solo statements are strictly LRS-conformant and
 * a zero-IFI `{name:'solo-operator'}` agent fails exactly like any other
 * zero-IFI agent/group.
 */
export interface ValidateOptions {
  /** Epoch-ms "now" for the future-timestamp check. Injected, never read from the clock. */
  nowMs?: number;
}

export interface ValidationResult {
  ok: boolean;
  problems: string[];
}

const TOP_LEVEL_KEYS = new Set([
  'id', 'actor', 'verb', 'object', 'result', 'context',
  'timestamp', 'stored', 'authority', 'version', 'attachments',
  'objectType', // SubStatement payloads are statements carrying their own objectType
]);

const OBJECT_TYPES = new Set(['Activity', 'Agent', 'Group', 'SubStatement', 'StatementRef']);
const IFI_KEYS = ['mbox', 'mbox_sha1sum', 'openid', 'account'] as const;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
const IRI_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\S+$/;
const MAILTO_RE = /^mailto:[^@\s]+@[^@\s]+$/;
const DURATION_RE = /^P(?:(\d+(?:[.,]\d+)?)Y)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)W)?(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/;
const MAX_DEPTH = 10;
/** Cap for the generic null scan over arbitrary subtrees (e.g. Activity definitions). */
const MAX_SCAN_DEPTH = 100;

type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function joinPath(prefix: string, key: string): string {
  return prefix === '' ? key : `${prefix}.${key}`;
}

function isUuid(value: unknown): boolean {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isIriWithScheme(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && IRI_RE.test(value);
}

function isIsoDuration(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const m = DURATION_RE.exec(value);
  return m !== null && m.slice(1).some((g) => g !== undefined);
}

// ── null scan (extensions subtrees are exempt; cycle-safe + depth-capped) ────

function scanNulls(
  value: unknown,
  path: string,
  problems: string[],
  seen: Set<object>,
  depth: number,
): void {
  if (value === null) {
    problems.push(`${path}: null not allowed`);
    return;
  }
  if (depth > MAX_SCAN_DEPTH) {
    // Arbitrary subtrees (Activity definitions, unknown nested shapes) can be
    // arbitrarily deep; stop descending so the never-throws contract holds.
    problems.push(`${path}: nesting too deep`);
    return;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      problems.push(`${path}: cyclic reference`);
      return;
    }
    seen.add(value);
    // Depth counts once per container level, whatever the container kind:
    // entering an object passes depth+1 to its children, and entering an
    // array passes depth+1 to its items — but the array branch counts the
    // array itself here, so an array-valued child of an object stays at the
    // parent's depth (see the object branch) and is not charged twice.
    // Because each array charges one level, deeply nested arrays stop at the
    // MAX_SCAN_DEPTH cap instead of recursing until the stack gives out.
    // This still aligns the scanNulls ceiling with validateAgentLike's, where
    // each Group level advances depth exactly once (via its `member` array
    // index): the member array is charged by the object branch's child, the
    // Group itself by the array branch's item.
    value.forEach((item, i) => scanNulls(item, `${path}[${i}]`, problems, seen, depth + 1));
    seen.delete(value);
    return;
  }
  if (isRecord(value)) {
    if (seen.has(value)) {
      problems.push(`${path}: cyclic reference`);
      return;
    }
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      // nulls INSIDE an extensions object are allowed; extensions:null itself is not.
      if (key === 'extensions' && child !== null && typeof child === 'object') continue;
      // Scalars and nested objects are charged one level here. An
      // array-valued child is NOT charged here — the array charges itself in
      // the array branch — so a container always costs exactly one level
      // however it is reached (object key or array index).
      scanNulls(child, joinPath(path, key), problems, seen, Array.isArray(child) ? depth : depth + 1);
    }
    seen.delete(value);
  }
}

// ── Agent / Group ────────────────────────────────────────────────────────────

function validateAgentLike(
  value: unknown,
  path: string,
  problems: string[],
  opts: { expected: 'Agent' | 'Group' },
  seen: Set<object>,
  depth: number,
): void {
  if (!isRecord(value)) {
    problems.push(`${path}: expected object`);
    return;
  }
  if (depth > MAX_SCAN_DEPTH) {
    problems.push(`${path}: nesting too deep`);
    return;
  }
  // Cycle guard: a Group reachable from itself (directly or transitively)
  // terminates with a problem instead of recursing forever.
  if (seen.has(value)) {
    problems.push(`${path}: cyclic agent/group reference`);
    return;
  }
  seen.add(value);
  try {
  const found = IFI_KEYS.filter((k) => value[k] !== undefined);
  if (found.length !== 1) {
    problems.push(`${path}: expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found ${found.length}`);
  }
  if (value.mbox !== undefined && !(typeof value.mbox === 'string' && MAILTO_RE.test(value.mbox))) {
    problems.push(`${joinPath(path, 'mbox')}: expected mailto: IRI`);
  }
  if (value.mbox_sha1sum !== undefined && typeof value.mbox_sha1sum !== 'string') {
    problems.push(`${joinPath(path, 'mbox_sha1sum')}: expected string`);
  }
  if (value.openid !== undefined && !isIriWithScheme(value.openid)) {
    problems.push(`${joinPath(path, 'openid')}: expected IRI with scheme`);
  }
  if (value.account !== undefined) {
    const accountPath = joinPath(path, 'account');
    if (!isRecord(value.account)) {
      problems.push(`${accountPath}: expected object`);
    } else {
      if (value.account.homePage === undefined) {
        problems.push(`${joinPath(accountPath, 'homePage')}: required`);
      } else if (!isIriWithScheme(value.account.homePage)) {
        problems.push(`${joinPath(accountPath, 'homePage')}: expected IRI with scheme`);
      }
      if (value.account.name === undefined) {
        problems.push(`${joinPath(accountPath, 'name')}: required`);
      } else if (typeof value.account.name !== 'string' || value.account.name === '') {
        problems.push(`${joinPath(accountPath, 'name')}: expected non-empty string`);
      }
    }
  }
  if (opts.expected === 'Group' && value.member !== undefined) {
    const memberPath = joinPath(path, 'member');
    if (!Array.isArray(value.member)) {
      problems.push(`${memberPath}: expected array`);
    } else {
      value.member.forEach((member, i) => {
        // Dispatch each member by its OWN objectType: a nested Group's member
        // list must itself be inspected, never force-validated as an Agent.
        validateActor(member, `${memberPath}[${i}]`, problems, seen, depth + 1);
      });
    }
  }
  } finally {
    seen.delete(value);
  }
}

function validateActor(
  value: unknown,
  path: string,
  problems: string[],
  seen: Set<object> = new Set(),
  depth: number = 0,
): void {
  if (!isRecord(value)) {
    problems.push(`${path}: expected object`);
    return;
  }
  if (value.objectType === 'Group') {
    validateAgentLike(value, path, problems, { expected: 'Group' }, seen, depth);
    return;
  }
  if (value.objectType !== undefined && value.objectType !== 'Agent') {
    problems.push(`${joinPath(path, 'objectType')}: expected Agent or Group`);
    return;
  }
  validateAgentLike(value, path, problems, { expected: 'Agent' }, seen, depth);
}

// ── object ───────────────────────────────────────────────────────────────────

function validateObject(value: unknown, path: string, problems: string[], opts: ValidateOptions, depth: number): void {
  if (!isRecord(value)) {
    problems.push(`${path}: expected object`);
    return;
  }
  const type = value.objectType === undefined ? 'Activity' : value.objectType;
  if (typeof type !== 'string' || !OBJECT_TYPES.has(type)) {
    problems.push(`${joinPath(path, 'objectType')}: expected one of Activity, Agent, Group, SubStatement, StatementRef`);
    return;
  }
  if (type === 'Activity') {
    if (value.id === undefined) {
      problems.push(`${joinPath(path, 'id')}: required`);
    } else if (!isIriWithScheme(value.id)) {
      problems.push(`${joinPath(path, 'id')}: expected IRI with scheme`);
    }
  } else if (type === 'Agent') {
    validateActor(value, path, problems);
  } else if (type === 'Group') {
    validateActor(value, path, problems);
  } else if (type === 'StatementRef') {
    if (value.id === undefined) {
      problems.push(`${joinPath(path, 'id')}: required`);
    } else if (!isUuid(value.id)) {
      problems.push(`${joinPath(path, 'id')}: expected UUID`);
    }
  } else {
    // SubStatement: a full nested statement.
    if (depth >= MAX_DEPTH) {
      problems.push(`${path}: nesting too deep`);
      return;
    }
    validateStatementCore(value, path, problems, opts, depth + 1);
  }
}

// ── statement core ───────────────────────────────────────────────────────────

function validateStatementCore(stmt: Rec, prefix: string, problems: string[], opts: ValidateOptions, depth: number): void {
  const at = (key: string): string => joinPath(prefix, key);

  for (const key of Object.keys(stmt)) {
    if (!TOP_LEVEL_KEYS.has(key)) problems.push(`${at(key)}: unknown top-level key`);
  }

  if (stmt.id !== undefined) {
    if (typeof stmt.id !== 'string') {
      problems.push(`${at('id')}: expected string`);
    } else if (!UUID_RE.test(stmt.id)) {
      problems.push(`${at('id')}: expected RFC4122 variant-2 UUID`);
    }
  }

  // actor
  if (stmt.actor === undefined) {
    problems.push(`${at('actor')}: required`);
  } else {
    validateActor(stmt.actor, at('actor'), problems);
  }

  // authority (when present, an Agent/Group exactly like actor)
  if (stmt.authority !== undefined) {
    validateActor(stmt.authority, at('authority'), problems);
  }

  // verb
  let verbId: unknown;
  if (stmt.verb === undefined) {
    problems.push(`${at('verb')}: required`);
  } else if (!isRecord(stmt.verb)) {
    problems.push(`${at('verb')}: expected object`);
  } else {
    verbId = stmt.verb.id;
    if (verbId === undefined) {
      problems.push(`${at('verb.id')}: required`);
    } else if (typeof verbId !== 'string' || verbId === '') {
      problems.push(`${at('verb.id')}: expected non-empty IRI with scheme`);
    } else if (!IRI_RE.test(verbId)) {
      problems.push(`${at('verb.id')}: expected IRI with scheme`);
    }
  }

  // object (+ voiding shape)
  if (stmt.object === undefined) {
    problems.push(`${at('object')}: required`);
  } else {
    validateObject(stmt.object, at('object'), problems, opts, depth);
    if (typeof verbId === 'string' && verbId.endsWith('/voided')) {
      const objType = isRecord(stmt.object) ? stmt.object.objectType : undefined;
      if (objType !== 'StatementRef') {
        problems.push(`${at('object.objectType')}: voiding verb requires objectType StatementRef`);
      }
    }
  }

  // result
  if (stmt.result !== undefined) {
    if (!isRecord(stmt.result)) {
      problems.push(`${at('result')}: expected object`);
    } else {
      const result = stmt.result;
      if (result.score !== undefined) {
        if (!isRecord(result.score)) {
          problems.push(`${at('result.score')}: expected object`);
        } else {
          const fields = ['scaled', 'raw', 'min', 'max'] as const;
          let anyField = false;
          for (const field of fields) {
            const v = result.score[field];
            if (v === undefined) continue;
            anyField = true;
            if (typeof v !== 'number' || !Number.isFinite(v)) {
              problems.push(`${at(`result.score.${field}`)}: expected number`);
            }
          }
          if (!anyField) {
            problems.push(`${at('result.score')}: expected at least one of scaled, raw, min, max`);
          }
        }
      }
      if (result.success !== undefined && typeof result.success !== 'boolean') {
        problems.push(`${at('result.success')}: expected boolean`);
      }
      if (result.completion !== undefined && typeof result.completion !== 'boolean') {
        problems.push(`${at('result.completion')}: expected boolean`);
      }
      if (result.duration !== undefined && !isIsoDuration(result.duration)) {
        problems.push(`${at('result.duration')}: expected ISO-8601 duration`);
      }
    }
  }

  // context
  if (stmt.context !== undefined) {
    if (!isRecord(stmt.context)) {
      problems.push(`${at('context')}: expected object`);
    } else {
      if (stmt.context.revision !== undefined && typeof stmt.context.revision !== 'string') {
        problems.push(`${at('context.revision')}: expected string`);
      }
      if (stmt.context.instructor !== undefined) {
        validateActor(stmt.context.instructor, at('context.instructor'), problems);
      }
      if (stmt.context.team !== undefined) {
        validateActor(stmt.context.team, at('context.team'), problems);
      }
    }
  }

  // timestamp / stored
  if (stmt.timestamp !== undefined) {
    if (typeof stmt.timestamp !== 'string' || Number.isNaN(Date.parse(stmt.timestamp))) {
      problems.push(`${at('timestamp')}: expected ISO-8601 timestamp`);
    } else if (opts.nowMs !== undefined && Date.parse(stmt.timestamp) > opts.nowMs) {
      problems.push(`${at('timestamp')}: in the future`);
    }
  }
  if (stmt.stored !== undefined && (typeof stmt.stored !== 'string' || Number.isNaN(Date.parse(stmt.stored)))) {
    problems.push(`${at('stored')}: expected ISO-8601 timestamp`);
  }
}

/**
 * Validate one xAPI statement against the LRS MUST-reject list.
 * Never throws on malformed input; malformed shapes become problems.
 */
export function validateStatement(stmt: unknown, opts: ValidateOptions = {}): ValidationResult {
  // Hostile-uninspectable inputs (throwing getters, throwing Proxy traps,
  // revoked proxies) must still honour the never-throws contract above: any
  // throw during inspection is reported as a problem, never propagated, and
  // never silently converted into ok:true.
  try {
    if (!isRecord(stmt)) {
      return { ok: false, problems: ['statement: expected object'] };
    }
    const problems: string[] = [];
    scanNulls(stmt, '', problems, new Set(), 0);
    validateStatementCore(stmt, '', problems, opts, 0);
    const deduped = [...new Set(problems)];
    return { ok: deduped.length === 0, problems: deduped };
  } catch {
    return { ok: false, problems: ['statement: uninspectable input'] };
  }
}

/**
 * Validate a batch of statements: per-statement rules (problems prefixed with
 * `statement[<i>]:`) plus the batch-only rule that statement ids are unique.
 */
export function validateStatementBatch(stmts: readonly unknown[], opts: ValidateOptions = {}): ValidationResult {
  // Same never-throws contract as validateStatement: the batch array itself
  // may be hostile (revoked proxy, throwing forEach trap), and each
  // statement's id read for dedup may throw even though validateStatement
  // already reported that statement as uninspectable.
  let isArray: boolean;
  try {
    isArray = Array.isArray(stmts);
  } catch {
    return { ok: false, problems: ['batch: uninspectable input'] };
  }
  if (!isArray) {
    return { ok: false, problems: ['batch: expected array'] };
  }
  const problems: string[] = [];
  const seenIds = new Map<string, number>();
  try {
    stmts.forEach((stmt, i) => {
      const result = validateStatement(stmt, opts);
      for (const p of result.problems) problems.push(`statement[${i}]: ${p}`);
      // Dedup id-read: a hostile statement (revoked proxy, throwing id
      // getter) throws here even though validateStatement caught it above
      // and reported it uninspectable — skip dedup for that statement.
      try {
        if (isRecord(stmt) && typeof stmt.id === 'string') {
          if (seenIds.has(stmt.id)) {
            problems.push(`statement[${i}].id: duplicate id "${stmt.id}"`);
          } else {
            seenIds.set(stmt.id, i);
          }
        }
      } catch {
        // Skip dedup on throw; the uninspectable problem is already recorded.
      }
    });
  } catch {
    return { ok: false, problems: ['batch: uninspectable input'] };
  }
  return { ok: problems.length === 0, problems };
}
