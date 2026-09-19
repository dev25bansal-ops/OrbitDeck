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
 *    anything else passes through as a string. A token without '=' is a
 *    malformed parameter and rejects the whole line — silently dropping
 *    half of a flight command is exactly what a real TCC must not do.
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

/** Levenshtein edit distance (small strings; same DP shape voiceIOService uses). */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 8) return 99; // cheap early-out for hopeless pairs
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
    if (value === '') {
      return { ok: false, error: `Parameter "${key}" has no value.` };
    }
    if (NUMERIC_LITERAL.test(value)) {
      const num = Number(value);
      if (!Number.isFinite(num)) {
        return { ok: false, error: `Parameter "${key}" is not finite (${value}).` };
      }
      params[key] = num;
    } else {
      params[key] = value;
    }
  }

  return { ok: true, command: match, params };
}

// ── command log (ring buffer) ───────────────────────────────────────────────

export type CommandOutcome = 'OK' | 'REJECT' | 'ERR';

export interface CommandLogEntry {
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
  const totalS = Math.max(0, Math.floor(tMs / 1000));
  const h = Math.floor(totalS / 3600);
  const m = Math.floor((totalS % 3600) / 60);
  const s = totalS % 60;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `T+${pad(h, 3)}:${pad(m)}:${pad(s)}`;
}

/** One mono console line: `[T+000:01:02] > RAW | OUTCOME | message`. */
export function formatEcho(entry: CommandLogEntry): string {
  return `[${formatTplus(entry.tMs)}] > ${entry.raw} | ${entry.outcome} | ${entry.message}`;
}

// ── seat-aware console access (W6C) ─────────────────────────────────────────

export type ConsoleAccessLabel = 'FLIGHT OPS' | 'READ-ONLY' | 'SOLO';

export interface ConsoleAccess {
  /** Whether the console may uplink commands to the twin at all. */
  canUplink: boolean;
  /** Seat label rendered in the console chrome. */
  label: ConsoleAccessLabel;
}

/**
 * Pure seat → permission mapping for the telecommand console.
 *
 * `role` is the multiplayer room role of the local seat ('instructor' |
 * 'trainee' | 'observer', anything else treated as unknown), or null when
 * this console is not in a room at all.
 *
 * Decisions (documented, mirrored by the test suite):
 *  - instructor / trainee → FLIGHT OPS, uplink allowed.
 *  - observer             → READ-ONLY, uplink locked (mirrors the gateway's
 *    RBAC, which rejects observer telecommands server-side).
 *  - null (no room)       → SOLO, uplink allowed — the single-operator
 *    console keeps its W4C behavior untouched.
 *  - UNKNOWN role string  → READ-ONLY, FAIL CLOSED: a seat the client can
 *    not interpret gets the most restrictive known treatment. SOLO is
 *    reserved strictly for "no room" (null), never for "in a room with a
 *    role we don't recognize".
 *
 * This is UX honesty, NOT security: the server's RBAC is authoritative and
 * will refuse an observer uplink regardless of what this console renders.
 * The lock exists so the operator is never shown a live input that the
 * gateway would silently reject.
 */
export function consoleAccess(role: string | null): ConsoleAccess {
  if (role === null) return { canUplink: true, label: 'SOLO' };
  if (role === 'instructor' || role === 'trainee') return { canUplink: true, label: 'FLIGHT OPS' };
  // 'observer' and any unrecognized role string land here: fail closed.
  return { canUplink: false, label: 'READ-ONLY' };
}
