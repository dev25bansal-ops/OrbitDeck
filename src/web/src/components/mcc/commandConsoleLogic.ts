/**
 * W4C (2026-09-19): commandConsoleLogic — PURE core behind the TCC-style
 * telecommand console (terminal window for direct command uplink). No React,
 * no window, no twin: parsing, suggestion search, log bookkeeping, history
 * recall and echo formatting are all plain functions so the whole terminal
 * grammar is unit-testable (same discipline as voiceLoopLogic.ts).
 *
 * Semantics:
 *  - A command line is `COMMAND [k=v ...]`: the first whitespace-delimited
 *    token is the command name, matched case-insensitively against the
 *    closed flight vocabulary (UNDERSCORE names, single-sourced from
 *    @shared/commandVocabulary by the caller — this module never hardcodes
 *    a vocabulary of its own, so the keyboard, voice and terminal surfaces
 *    cannot drift apart).
 *  - Unknown commands are REJECTED with up to 3 suggestions ranked by
 *    Levenshtein distance (ties broken alphabetically), with prefix matches
 *    folded in — a typo'd uplink should teach the operator the right name,
 *    not just say "no".
 *  - Parameters are `k=v` tokens. A value that is a numeric literal is
 *    coerced to a number and must be finite (1e999 → Infinity → reject);
 *    a numeric NEAR-MISS (comma decimal, trailing dot, multiple dots,
 *    duplicated leading sign) is REJECTED naming the parameter and the
 *    expected form — it never silently uplinks as a string with an OK ACK
 *    (W54, audit 1.5); anything else passes through as a string. A token
 *    without '=' is a malformed parameter and rejects the whole line —
 *    silently dropping half of a flight command is exactly what a real
 *    TCC must not do.
 *  - The log is a fixed-capacity ring buffer (appendLog): oldest entries
 *    fall off past the cap, arrays stay immutable so React state updates
 *    are cheap identity checks.
 */

// ── parsing ─────────────────────────────────────────────────────────────────

export interface ParsedCommand {
  ok: boolean;
  /** Canonical vocabulary name (as provided) when ok. */
  command?: string;
  /** Parsed k=v parameters (numeric-coerced) when ok. */
  params?: Record<string, unknown>;
  /** Human-readable rejection reason when !ok. */
  error?: string;
  /** Up to 3 closest vocabulary names for an unknown command token. */
  suggestions?: string[];
}

/**
 * Edit-distance sentinel for a pair the caller bailed out of measuring.
 *
 * The pre-fix code returned a bare `99`, a magic number that then fed BOTH the
 * `d <= 3` acceptance test in suggestCommands AND the `a.d - b.d` sort. 99 is
 * not a distance any real string pair can have for these short command names,
 * so the sort behaved correctly by luck rather than by construction — and any
 * future change that widened the vocabulary past ~99 characters of mutual
 * distance would have silently started ranking unmeasured pairs as "closest".
 * An explicit infinity is self-evidently safe for both comparisons and sorts.
 */
const UNREACHABLE_DISTANCE = Number.POSITIVE_INFINITY;

/** Levenshtein edit distance (small strings; same DP shape voiceIOService uses). */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  // Cheap early-out: a pair this far apart can never be within the suggestion
  // threshold, so measuring it exactly would only cost time.
  if (Math.abs(m - n) > 8) return UNREACHABLE_DISTANCE;
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(
        dp[j] + 1,
        dp[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return dp[n];
}

/** A value is coerced to a number ONLY when it is a plain numeric literal. */
const NUMERIC_LITERAL = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

// ── numeric near-miss detection (W54, audit 1.5) ────────────────────────────

/** Malformation class of a value that is numeric-shaped but not a literal. */
export type NumericNearMissKind = 'comma' | 'trailing-dot' | 'multiple-dots' | 'sign-duplication';

/**
 * A k=v value that FAILED `NUMERIC_LITERAL` but is still shaped like a number
 * someone typed under a different locale convention (or with a malformed
 * literal). The caller MUST reject such a pair: silently uplinking `v=1,5` as
 * the STRING "1,5" with an OK ACK is a type-safety hole, not locale tolerance.
 */
export interface NumericNearMiss {
  /** The parameter name from the k=v token, exactly as typed. */
  key: string;
  /** The raw value, exactly as typed. */
  value: string;
  kind: NumericNearMissKind;
  /** A concrete valid literal to show the operator instead of the raw value. */
  expected: string;
}

/** Human phrasing per malformation class, embedded in the rejection line. */
const NEAR_MISS_HINT: Record<NumericNearMissKind, string> = {
  comma: 'ambiguous numeric — commas are locale separators; use dot decimal',
  'trailing-dot': 'a trailing decimal point needs a fraction digit',
  'multiple-dots': 'exactly one decimal point is allowed',
  'sign-duplication': 'one leading sign or none',
};

/** How a `name=value` pair was interpreted. */
export type CoercedValue =
  | { kind: 'number'; value: number }
  | { kind: 'text'; value: string }
  | { kind: 'error'; error: string };

/**
 * THE single value-coercion routine for both command parsers (K3-23).
 *
 * `parseCommand` (the terminal) and `parseCommandSnippet` (the launch-checklist
 * step) used to coerce the same `name=value` pair two different ways, so the
 * two surfaces disagreed about what a given command means. Four measured cases
 * from the pre-fix code:
 *
 *   value     parseCommand (terminal)        parseCommandSnippet (checklist)
 *   ────────  ─────────────────────────────  ──────────────────────────────────
 *   0xFF      OK, sends the TEXT "0xFF"      ERR (hex rejected)
 *   1e999     ERR (not finite)               OK, sends the TEXT "1e999"   ← worst
 *   25.       ERR (trailing dot)             OK, sends the NUMBER 25
 *   1.2.3     ERR (multiple dots)            OK, sends the TEXT "1.2.3"
 *
 * The `1e999` row is the one that could bite a spacecraft: an operator typing an
 * overflowing exponent into the checklist got a silently STRINGIFIED value
 * uplinked to the twin, where the terminal would have refused the same input.
 *
 * The terminal is authoritative: it has the stricter grammar (it rejects
 * near-miss numerics outright and never uplinks them as text). This routine
 * implements that grammar, and the checklist now defers to it, so the checklist
 * cannot accept a command the terminal would refuse — or vice versa.
 */
export function coerceParamValue(key: string, value: string): CoercedValue {
  if (value === '') return { kind: 'error', error: `Parameter "${key}" has no value.` };

  // Hex is rejected by BOTH surfaces: the command vocabulary is decimal/text
  // only, and a hex literal that reaches the twin as a string is a silent type
  // change rather than a parse failure.
  if (/^0x[0-9a-f]+$/i.test(value)) {
    return { kind: 'error', error: `Parameter "${key}" has a hex value ("${value}") — decimal or text only.` };
  }

  if (NUMERIC_LITERAL.test(value)) {
    const num = Number(value);
    // Overflowing literals ("1e999") match the grammar but evaluate to Infinity.
    // Rejecting here is what the terminal already did and the checklist did not.
    if (!Number.isFinite(num)) {
      return { kind: 'error', error: `Parameter "${key}" is not finite (${value}).` };
    }
    return { kind: 'number', value: num };
  }

  // A numeric near-miss must not silently wire up as text — reject the whole
  // line naming the parameter and the expected form.
  const nearMiss = describeNumericNearMiss({ key, value });
  if (nearMiss) {
    return {
      kind: 'error',
      error:
        `Ambiguous numeric parameter "${nearMiss.key}" ("${nearMiss.value}") — ` +
        `${NEAR_MISS_HINT[nearMiss.kind]}. Expected form: "${nearMiss.expected}". ` +
        `Uplink NOT sent; re-enter as a dot-decimal literal or quoted text.`,
    };
  }

  return { kind: 'text', value };
}

/**
 * W54 (audit 1.5): classify a k=v pair whose value FAILED `NUMERIC_LITERAL`.
 * Returns null when the value is a valid literal (including exponents such as
 * "1e5" — never reclassify an accepted form) and null when the value is
 * unambiguously TEXTUAL ("NORMAL", "yes", "a=b"), so genuine string parameters
 * keep passing through untouched. Only numeric-shaped malformations are
 * flagged: comma decimals ("1,5"), thousands separators ("1,000"), trailing
 * dots ("1."), multiple dots ("1.2.3", "25..5") and duplicated leading signs
 * ("+-1", "--3"). Pure: no locale APIs, no Number() coercion — the regex
 * grammar stays the single source of what "numeric" means here.
 */
export function describeNumericNearMiss(pair: { key: string; value: string }): NumericNearMiss | null {
  const { key, value } = pair;
  if (NUMERIC_LITERAL.test(value)) return null; // accepted form, never a near miss
  if (!/[0-9]/.test(value)) return null; // no digit → not numeric-shaped at all
  // Duplicated leading signs come first: the sign run eats the start, then
  // only number-shape characters may follow us to the end.
  if (/^[+-]{2,}[0-9.,]+$/.test(value)) {
    return { key, value, kind: 'sign-duplication', expected: value.replace(/^[+-]+/, '') };
  }
  if (value.includes(',')) {
    // Digits/dots/commas with at most ONE leading sign and a comma anywhere:
    // "1,5" (European decimal), "1,000" (thousands), "1.000,5" (mixed) — all
    // ambiguous here because the literal grammar is strictly ASCII dot-based.
    if (/^[+-]?[0-9.,]+$/.test(value)) {
      return { key, value, kind: 'comma', expected: value.replace(/,/g, '.') };
    }
    return null;
  }
  if (/^[+-]?[0-9.]+$/.test(value)) {
    const dots = value.split('.').length - 1;
    if (dots > 1) {
      // Collapse to ONE decimal point: keep everything before the first dot,
      // drop the rest of the dots, re-join the remaining digits ("1.2.3" →
      // "1.23", "25..5" → "25.5", "1.5." → "1.5").
      const sign = /^[+-]/.test(value) ? value[0] : '';
      const parts = value.slice(sign.length).split('.');
      const head = parts[0] || '0';
      return { key, value, kind: 'multiple-dots', expected: `${sign}${head}.${parts.slice(1).join('')}` };
    }
    if (value.endsWith('.')) {
      return { key, value, kind: 'trailing-dot', expected: value.replace(/\.+$/, '') };
    }
  }
  return null;
}

/** Rank vocabulary names against an unknown token: distance ≤ 3 or prefix. */
export function suggestCommands(token: string, vocabulary: readonly string[]): string[] {
  const t = token.toLowerCase();
  const scored = vocabulary
    .map((name) => ({ name, d: editDistance(name.toLowerCase(), t) }))
    .filter((s) => s.d <= 3 || s.name.toLowerCase().startsWith(t))
    .sort((a, b) => (a.d - b.d) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return scored.slice(0, 3).map((s) => s.name);
}

/**
 * Parse a raw terminal line against the closed flight vocabulary.
 * Pure: never throws, never mutates, always returns a discriminated result.
 * W54 (audit 1.5): numeric near-miss values (comma decimal, trailing dot,
 * multiple dots, duplicated leading sign) are REJECTED with the parameter
 * and expected form named — they never silently uplink as strings.
 */
export function parseCommand(raw: string, vocabulary: readonly string[]): ParsedCommand {
  // Trim + collapse interior whitespace so "RW  STOP" tokenizes like "RW STOP".
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (!collapsed) return { ok: false, error: 'Empty command line.' };

  const [token, ...paramTokens] = collapsed.split(' ');
  const upper = token!.toUpperCase();
  const match = vocabulary.find((v) => v.toUpperCase() === upper);
  if (!match) {
    return {
      ok: false,
      error: `Unknown command "${token}".`,
      suggestions: suggestCommands(token, vocabulary),
    };
  }

  const params: Record<string, unknown> = {};
  for (const pt of paramTokens) {
    const eq = pt.indexOf('=');
    if (eq <= 0) {
      return { ok: false, error: `Malformed parameter "${pt}" — expected name=value.` };
    }
    const key = pt.slice(0, eq);
    const value = pt.slice(eq + 1);
    // Single shared coercion (K3-23): this is the AUTHORITATIVE grammar. The
    // launch-checklist parser defers to it, so the terminal and the checklist
    // can no longer accept and reject different literals for the same command.
    const coerced = coerceParamValue(key, value);
    if (coerced.kind === 'error') return { ok: false, error: coerced.error };
    params[key] = coerced.value;
  }

  return { ok: true, command: match, params };
}

// ── command log (ring buffer) ───────────────────────────────────────────────

export type CommandOutcome = 'OK' | 'REJECT' | 'ERR';

export interface CommandLogEntry {
  /** Monotonic id minted at pushEntry — stable React key across ring trims. */
  id?: number;
  /** Mission-elapsed milliseconds at submit (T+ stamp source). */
  tMs: number;
  /** The raw line the operator typed. */
  raw: string;
  outcome: CommandOutcome;
  /** ACK text from the twin, or the parse/exec rejection reason. */
  message: string;
}

/** Default ring capacity — a console shift of uplinks, no unbounded growth. */
export const LOG_CAP = 200;

/**
 * Immutable ring append: returns a NEW array capped at `cap`, oldest first.
 * Past the cap the oldest entry falls off (real console scrollback).
 */
export function appendLog(
  entries: readonly CommandLogEntry[],
  entry: CommandLogEntry,
  cap: number = LOG_CAP,
): CommandLogEntry[] {
  const next = [...entries, entry];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

// ── history recall (arrow keys) ─────────────────────────────────────────────

export interface HistoryNavResult {
  /** -1 = live (editing fresh input); 0..len-1 = index into entries. */
  cursor: number;
  /** Draft text to place in the input ('' when live). */
  value: string;
}

/**
 * Pure ↑/↓ history walk over chronological raw-command entries.
 * 'up' from live (-1) lands on the newest entry; 'down' past the newest
 * returns to live with an empty draft. Out-of-range cursors clamp — the
 * terminal never gets stuck off the ends of its own history.
 */
export function historyNav(entries: readonly string[], cursor: number, dir: 'up' | 'down'): HistoryNavResult {
  if (entries.length === 0) return { cursor: -1, value: '' };
  // A cursor outside the list (below -1 or past the newest) is not trusted:
  // treat it as live, so the next keypress re-enters the walk cleanly.
  const c = cursor < -1 || cursor >= entries.length ? -1 : cursor;
  if (dir === 'up') {
    const next = c === -1 ? entries.length - 1 : Math.max(0, c - 1);
    return { cursor: next, value: entries[next] ?? '' };
  }
  if (c === -1) return { cursor: -1, value: '' };
  const next = c + 1;
  return next >= entries.length ? { cursor: -1, value: '' } : { cursor: next, value: entries[next] ?? '' };
}

// ── echo formatting ─────────────────────────────────────────────────────────

/** T+HHH:MM:SS mission stamp from mission-elapsed ms (negative clamps to 0). */
export function formatTplus(tMs: number): string {
  return formatMissionClockMs(tMs, CLOCK_3H);
}

/** One mono console line: `[T+000:01:02] > RAW | OUTCOME | message`. */
export function formatEcho(entry: CommandLogEntry): string {
  return `[${formatTplus(entry.tMs)}] > ${entry.raw} | ${entry.outcome} | ${entry.message}`;
}

// ── seat-aware console access (W6C, A07 MINOR-1; B06 A07 MAJOR-1) ─────────

import { FLIGHT_COMMANDS, TRAINEE_ALLOWED_COMMANDS } from '@shared/commandVocabulary';
import { CLOCK_3H, formatMissionClockMs } from './missionClockFormat';

export type ConsoleAccessLabel = 'FLIGHT OPS' | 'TRAINEE OPS' | 'READ-ONLY' | 'SOLO' | 'SEAT PENDING';

/**
 * D-38 (a) support: the locked-seat command set is ONE shared frozen array
 * instead of a fresh `[]` literal per call. `access.allowedCommands` is the
 * vocabulary the console memoizes `submit`/`handleTab` on, so an unstable
 * identity would rebuild those callbacks on every render — which both defeats
 * the memo and hides a missing dependency (a stale submit looks harmless when
 * it is silently recreated every frame anyway).
 */
const NO_COMMANDS: readonly string[] = Object.freeze<string[]>([]);

export interface ConsoleAccess {
  /** Whether the console may uplink commands to the twin at all. */
  canUplink: boolean;
  /** Seat label rendered in the console chrome. */
  label: ConsoleAccessLabel;
  /**
   * B06 (A07 MAJOR-1): the commands THIS seat may actually uplink — the
   * same TRAINEE_ALLOWED_COMMANDS the server gate enforces, so the console
   * can never offer a command the gateway would reject. Locked seats
   * (READ-ONLY / SEAT PENDING) get the empty set: no authority, no
   * affordance.
   */
  allowedCommands: readonly string[];
}

/**
 * Pure seat → permission mapping for the telecommand console.
 *
 * `role` is the multiplayer room role of the local seat ('instructor' |
 * 'trainee' | 'observer', anything else treated as unknown), or null when
 * the socket has not asserted a role yet. `roomConnected` is the socket's
 * connection truth (A07 MINOR-1: the two inputs are independent because
 * the 'connect' event lands BEFORE the role is assigned — the connect
 * race).
 *
 * Decisions (documented, mirrored by the test suite):
 *  - instructor → FLIGHT OPS, uplink allowed, FULL flight vocabulary.
 *  - trainee    → TRAINEE OPS, uplink allowed, TRAINEE vocabulary only
 *    (B06/A07 MAJOR-1: the server permits exactly TRAINEE_ALLOWED_COMMANDS
 *    from this seat — chips, completions and parse must match that truth).
 *    D-38 (b): the label is deliberately DISTINCT from the instructor's —
 *    two seats with different authority must not render the same chrome, or a
 *    promotion/demotion leaves the operator with no visible cue (and, because
 *    the console's memoized `submit` lists `access.label` as a dependency, no
 *    invalidation signal either).
 *  - observer   → READ-ONLY, uplink locked, empty set (mirrors the
 *    gateway's RBAC, which rejects observer telecommands server-side).
 *  - null role + connected → SEAT PENDING, FAIL CLOSED: the room socket is
 *    up but this seat's role has not been asserted yet (connect race). The
 *    console must not render SOLO (or any uplink affordance) for a seat it
 *    cannot yet identify.
 *  - null role + NOT connected → SOLO, uplink allowed with the FULL
 *    vocabulary — the single-operator console keeps its W4C behavior
 *    untouched.
 *  - UNKNOWN role string → READ-ONLY, FAIL CLOSED, empty set: a seat the
 *    client can not interpret gets the most restrictive known treatment.
 *    SOLO is reserved strictly for "not in a room at all", never for "in a
 *    room with a role we don't recognize" or "connected but role pending".
 *
 * This is UX honesty, NOT security: the server's RBAC is authoritative and
 * will refuse an out-of-authority uplink regardless of what this console
 * renders. The filter exists so the operator is never shown a live affordance
 * the gateway would silently reject.
 */
export function consoleAccess(role: string | null, roomConnected = false): ConsoleAccess {
  if (role === null) {
    // A07 MINOR-1: connected-but-role-unasserted is a PENDING seat, not SOLO.
    return roomConnected
      ? { canUplink: false, label: 'SEAT PENDING', allowedCommands: NO_COMMANDS }
      : { canUplink: true, label: 'SOLO', allowedCommands: FLIGHT_COMMANDS };
  }
  if (role === 'instructor') return { canUplink: true, label: 'FLIGHT OPS', allowedCommands: FLIGHT_COMMANDS };
  if (role === 'trainee') return { canUplink: true, label: 'TRAINEE OPS', allowedCommands: TRAINEE_ALLOWED_COMMANDS };
  // 'observer' and any unrecognized role string land here: fail closed.
  return { canUplink: false, label: 'READ-ONLY', allowedCommands: NO_COMMANDS };
}

/**
 * B06 (A07 MAJOR-1): honesty probe for a parse rejection on a seat-filtered
 * vocabulary. When a line's command token IS a real flight command but is
 * outside this seat's allowed set, the console must say "NOT AUTHORIZED for
 * this seat" — not "Unknown command", which would lie about the grammar to
 * an operator who typed a genuine telecommand. Returns the canonical name
 * when the token is known-but-forbidden, null otherwise.
 */
export function notAuthorizedForSeat(
  token: string,
  allowed: readonly string[],
  full: readonly string[] = FLIGHT_COMMANDS,
): string | null {
  const upper = token.trim().toUpperCase();
  if (!upper) return null;
  const known = full.find((c) => c.toUpperCase() === upper);
  if (!known) return null;
  return allowed.some((c) => c.toUpperCase() === upper) ? null : known;
}

// ── uplink routing: host/follower truth (A07 BLOCKER-1) ────────────────────

/**
 * Where a parsed command must physically go for its ACK to be HONEST.
 *
 * The bug this fixes: on a FOLLOWER seat (room connected, this console is
 * NOT the physics host) `twinStore.executeCommand` mutates the private
 * bystander twin while the room's real mission — the host's twin — never
 * sees the command. Printing "OK | ACK" there is a lie: the operator
 * believes the uplink flew when nothing on the mission moved.
 *
 * Host/follower detection (documented for the audit): twinStore exposes
 * public `isHosting()` / `isFollowing()` flags (twinStore.ts, ENH-07 room
 * block) maintained by the room modal's start/stop calls. `isHosting()` is
 * the single gate we need: a seat that is NOT hosting while connected is
 * either following a mirror or has no local physics authority over the
 * room mission — in both cases the local twin is a bystander and the only
 * honest path is the gateway's RBAC telecommand uplink
 * (socketService.sendTelecommand → host applies it → telecommand_executed
 * broadcast). SOLO (not connected) keeps the direct local path.
 */
export type UplinkRoute = 'local' | 'gateway' | 'no-route';

export interface UplinkRouteInputs {
  /** socketService.isRoomConnected() at submit time. */
  roomConnected: boolean;
  /** twinStore.isHosting(): true only when THIS seat streams the room's physics. */
  isHost: boolean;
  /** socketService.getJoinedRoomId(): the room to address, or null. */
  roomId: string | null;
  /** socketService.sendTelecommand is callable (defensive: mocked/absent surfaces). */
  gatewayAvailable: boolean;
}

/**
 * Pure routing decision. 'gateway' = uplink via the room gateway;
 * 'no-route' = follower seat without a usable gateway path → the console
 * must REJECT honestly, never fake a local ACK.
 */
export function decideUplinkRoute(inputs: UplinkRouteInputs): UplinkRoute {
  if (!inputs.roomConnected || inputs.isHost) return 'local';
  return inputs.roomId && inputs.gatewayAvailable ? 'gateway' : 'no-route';
}

/**
 * Correlation window for the gateway's execution report (A07 BLOCKER-1).
 *
 * AUDIT HIGH-2 correction: the gateway's telecommand_executed frame carries
 * NO nonce (src/shared/roomEvents.ts RemoteEffect — commandName, parameters,
 * by/executedBy, role; server.ts:3093 emits exactly those plus a timestamp),
 * so commandName-only matching let two seats uplinking the same command
 * cross-satisfy each other and print a false OK. The frame DOES carry the
 * seat identity (`by` = the uplinker's operatorId) and the exact parameters
 * that were sent, and this module now correlates on all three against an
 * explicit in-flight queue (PendingUplink / matchUplinkAck) instead of on
 * commandName alone. No new protocol field is invented.
 *
 * Residual (needs a server-side nonce, out of scope here): a TRAINEE seat's
 * operatorId is minted server-side (SEC-01 — the client never sees it), so
 * seatIdForRole returns null for it and such a seat cannot PROVE an ACK is
 * its own; it still requires an exact parameter match. See the audit note.
 */
export const GATEWAY_ACK_WINDOW_MS = 5_000;

/** Structural match against socketService's RemoteEffect union (kept import-free). */
export function isCommandEffect(
  effect: { type: string; commandName?: string },
  commandName: string,
): boolean {
  return effect.type === 'command' && effect.commandName === commandName;
}

// ── AUDIT HIGH-2: in-flight uplink queue + seat-scoped ACK correlation ──────

/** One uplink this seat has emitted and is still waiting on. */
export interface PendingUplink {
  /** Monotonic local sequence; FIFO tiebreak when two names collide. */
  seq: number;
  /** The exact command name handed to sendTelecommand. */
  commandName: string;
  /** The exact parameters object handed to sendTelecommand. */
  parameters: Record<string, unknown>;
  /**
   * The gateway operatorId this seat can PROVE it owns, i.e. the name this
   * client itself asked the gateway to mint the room token for
   * (socketService.ts:168). null when the gateway minted a server-side
   * identity the client never receives (every trainee seat, SEC-01).
   */
  seatId: string | null;
}

/**
 * The operatorId a seat's own room token carries, or null when the identity
 * is server-minted and therefore unknowable client-side. Only instructor and
 * observer seats choose their own name; a trainee token sends no operatorId.
 */
export function seatIdForRole(role: string | null): string | null {
  if (role === 'instructor') return 'ROOM-INSTRUCTOR';
  if (role === 'observer') return 'ROOM-OBSERVER';
  return null;
}

/** Shallow structural equality over the flat string/number param maps uplinks carry. */
function sameUplinkParams(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
}

/**
 * Match one gateway `command` effect against this seat's in-flight uplinks.
 *
 * AUDIT HIGH-2: correlation is no longer commandName-only. The effect must be
 * a command effect, must echo the EXACT parameters we sent (the gateway
 * returns the parsed payload verbatim), and — whenever this seat can prove its
 * own operatorId — must be attributed to that seat. A different seat's ACK
 * for the same command name returns null, so it can no longer print a false
 * OK for our uplink. Oldest matching entry wins (FIFO).
 */
export function matchUplinkAck(
  queue: readonly PendingUplink[],
  effect: { type: string; commandName?: string; parameters?: Record<string, unknown>; by?: string },
): PendingUplink | null {
  if (effect.type !== 'command' || typeof effect.commandName !== 'string') return null;
  for (const entry of queue) {
    if (entry.commandName !== effect.commandName) continue;
    if (!sameUplinkParams(entry.parameters, effect.parameters ?? {})) continue;
    if (entry.seatId !== null && effect.by !== entry.seatId) continue;
    return entry;
  }
  return null;
}

// ── AUDIT HIGH-3: a gateway REJECT is not a transport FAULT ────────────────

/**
 * Gateway error codes the telecommand_uplink handler actually emits
 * (server.ts telecommand_uplink: RBAC authorizeCommandAction, the command
 * rate limiter, TelecommandSchema, room lookup, seat membership, live host).
 * Anything OUTSIDE this set (AUTH / CONNECT from socketService's transport
 * handlers, or a code belonging to another domain) is NOT evidence that the
 * gateway refused THIS uplink.
 */
export const UPLINK_REJECTION_CODES: ReadonlySet<string> = new Set([
  'FORBIDDEN',
  'NOT_AUTHORIZED',
  // GAP-4: the gateway's per-event session revalidation refuses a stale
  // (expired/revoked) token with UNAUTHORIZED before the handler runs — the
  // command provably never reached the gateway, so this is a REJECT, not a
  // transport fault with an UNKNOWN outcome.
  'UNAUTHORIZED',
  'RATE_LIMITED',
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'NOT_IN_ROOM',
  'NO_HOST',
]);

export interface RoomFaultVerdict {
  /** 'reject' = the gateway refused the uplink; 'fault' = anything else. */
  kind: 'reject' | 'fault';
  outcome: CommandOutcome;
  /** Operator-facing line for the console scrollback. */
  message: string;
}

/**
 * AUDIT HIGH-3: classify a room error frame before blaming it on the
 * in-flight command. Previously EVERY error became `GATEWAY REJECT …`, so a
 * dropped socket (AUTH/CONNECT) or another surface's rate-limit warning was
 * indistinguishable from the gateway refusing THIS telecommand. A non-reject
 * is reported as a fault whose outcome is UNKNOWN — the uplink may still have
 * reached the gateway, and saying so is the honest line.
 */
export function classifyRoomError(err: { code?: string; message?: string }): RoomFaultVerdict {
  const code = err.code ?? '';
  const detail = err.message ?? code ?? 'uplink rejected';
  if (code !== '' && UPLINK_REJECTION_CODES.has(code)) {
    return { kind: 'reject', outcome: 'REJECT', message: `GATEWAY REJ — ${detail}` };
  }
  return {
    kind: 'fault',
    outcome: 'ERR',
    message: `UPLINK FAULT (${code || 'no code'}) — ${detail}. Uplink outcome UNKNOWN: it may or may not have reached the gateway.`,
  };
}

// ── Tab-completion helpers (A07 MAJOR-5 / NIT-1) ───────────────────────────

/** Prefix-filter the vocabulary for the current token (case-insensitive input). */
export function filterCompletions(token: string, vocabulary: readonly string[]): string[] {
  const t = token.toUpperCase();
  return vocabulary.filter((c) => c.startsWith(t));
}

/**
 * NIT-1: Tab rotates through the completion list instead of always picking
 * the first entry. -1 (or out of range) starts at 0; otherwise advance
 * modulo count so Tab cycles. Returns -1 for an empty list (Tab escapes).
 */
export function cycleCompletionIndex(count: number, current: number): number {
  if (count <= 0) return -1;
  return current < 0 || current >= count ? 0 : (current + 1) % count;
}

/** Arrow-key listbox navigation with wrap-around. Returns -1 for an empty list. */
export function moveCompletionIndex(count: number, current: number, dir: 'up' | 'down'): number {
  if (count <= 0) return -1;
  const c = current < 0 || current >= count ? 0 : current;
  return dir === 'up' ? (c - 1 + count) % count : (c + 1) % count;
}

// ── FDIR checklist snippet parsing (A07 NIT-4, moved from FDIRChecklistPanel) ─

export interface ParsedSnippet {
  name: string;
  params: Record<string, unknown>;
  isQueryOnly: boolean;
  /** Set when the snippet grammar is violated — the caller MUST abort the uplink. */
  error?: string;
}

/**
 * Parse a decorated checklist snippet "NAME(key=val,...)" into the bare
 * command name + params the twin's executeCommand accepts.
 *
 * A07 NIT-4 hardening over the old inline copy:
 *  - Malformed k=v tokens (no '=', empty key, empty value) now REJECT the
 *    whole snippet via `error` instead of being silently dropped — half a
 *    flight command executing is exactly what a TCC must never do. Read-only
 *    `TELEMETRY_QUERY_*` steps are exempt: they uplink nothing, their params
 *    are unused, and strictness there aborted a bundled recovery procedure.
 *  - Hex literals ("0x1F") are rejected: Number() would silently coerce
 *    them to 31, which is not what the procedure author wrote.
 *  - Values containing '=' keep their remainder ("sig=a=b" → "a=b") via a
 *    first-'=' split, instead of the old `split('=')` length===2 filter
 *    that dropped such pairs entirely.
 */
export function parseCommandSnippet(snippet: string): ParsedSnippet {
  const match = snippet.match(/^([A-Z0-9_]+)\s*(?:\((.*)\))?$/);
  if (!match) {
    // AUDIT HIGH-1: this was the ONE failure path in the function that
    // returned a name with no `error`, so a snippet outside the grammar
    // ("eps_isolate(cell=2)", "CMD x=1", "CMD(", "") sailed through as a
    // COMMAND NAME with empty params. Both callers abort the uplink on
    // `error` (ParsedSnippet's documented contract); without it a malformed
    // snippet was still NAMED as a command and uplinked as-is. Fail closed
    // exactly like every sibling path below.
    return {
      name: snippet.trim(),
      params: {},
      isQueryOnly: false,
      error: `Malformed snippet "${snippet.trim()}" — expected NAME or NAME(key=value).`,
    };
  }
  const name = match[1]!;
  const isQueryOnly = name.startsWith('TELEMETRY_QUERY_');
  const params: Record<string, unknown> = {};
  if (match[2]) {
    for (const pair of match[2].split(',')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) {
        // A07 NIT-4 exists so a flight command can never execute half its
        // parameters. A `TELEMETRY_QUERY_*` step uplinks nothing at all — the
        // checklist's query branch reports a snapshot and ignores `params` — so
        // rejecting one aborted a bundled procedure over a token that could not
        // have hurt anything (D-55: `TELEMETRY_QUERY_ADCS_SUBSYSTEM(RW_BAY)`
        // froze the RW-2 recovery walk). Positional diagnostic arguments are
        // dropped, and still never become a fabricated parameter.
        if (isQueryOnly) continue;
        return { name, params: {}, isQueryOnly, error: `Malformed parameter "${pair.trim()}" — expected name=value.` };
      }
      const key = pair.slice(0, eq).trim();
      // First '=' splits key/value; the remainder (which may itself contain
      // '=') is the value verbatim — mirrors "split('=', 2) + join" intent.
      const raw = pair.slice(eq + 1).trim();
      if (key === '') {
        return { name, params: {}, isQueryOnly, error: 'Parameter name is empty.' };
      }
      // Single shared coercion (K3-23): the checklist now applies the terminal's
      // authoritative grammar, so an overflowing exponent can no longer be
      // stringified and uplinked from here while the terminal refuses it.
      const coerced = coerceParamValue(key, raw);
      if (coerced.kind === 'error') {
        return { name, params: {}, isQueryOnly, error: coerced.error };
      }
      params[key] = coerced.value;
    }
  }
  return { name, params, isQueryOnly };
}

// ── C07: command echo on the 3D twin (visual TC confirmation) ──────────────

/**
 * DOM bridge event name — the same CustomEvent pattern the viewer already
 * uses for 'orbitdeck-voice-command'. The telecommand console dispatches
 * this when an uplink is CONFIRMED executed; the 3D twin's CommandEchoLayer
 * listens and flashes a visual confirmation on the spacecraft model.
 */
export const COMMAND_ECHO_EVENT = 'orbitdeck-command-echo';

/** Event payload: which command flew, when (mission ms) and the ACK text. */
export interface CommandEchoDetail {
  command: string;
  tMs: number;
  message: string;
}

/**
 * Pure gate: ONLY a confirmed-OK uplink with a canonical command name
 * echoes on the twin. REJECT/ERR lines (or a missing command) return null —
 * the model must never celebrate a command that did not go.
 */
export function commandEchoDetail(
  outcome: CommandOutcome,
  command: string | undefined,
  tMs: number,
  message: string,
): CommandEchoDetail | null {
  if (outcome !== 'OK' || !command) return null;
  return { command, tMs, message };
}

/** Dispatch the echo event; no-op outside a DOM environment or on null. */
export function emitCommandEcho(detail: CommandEchoDetail | null): void {
  if (!detail) return;
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent<CommandEchoDetail>(COMMAND_ECHO_EVENT, { detail }));
}
