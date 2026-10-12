/**
 * ENH-04: runtime scenario pack loader + hot-reload authoring loop.
 *
 * The 4 canonical library YAMLs ship inside the bundle (deterministic base);
 * this service layers instructor-authored packs on top at runtime:
 *   GET  /api/scenarios/packs        → list packs (raw YAML + validation status)
 *   POST /api/scenarios/packs        → publish (instructor JWT; server validates)
 *   DELETE /api/scenarios/packs/:id  → remove (instructor JWT)
 *
 * Compile gate: every pack YAML goes through the SAME compileScenario used by
 * the bundled library (schema validation + fault-routing normalization), so a
 * pack that compiled on the server compiles identically here. Invalid packs
 * surface with their error lists — never silently dropped.
 */
import type { FDIRScenario } from '../types/satellite';
import { compileScenario } from '../scenarios/loader';
import { getApiToken, clearApiToken } from './apiAuth';
import { deadlineSignal, withDeadline } from './httpDeadline';

/**
 * W59: deadlines on every pack request.
 *
 * `fetchScenarioPacks()` is awaited by `loadScenarioPacks()`, whose rejection
 * propagates through `twinStore.refreshScenarioPacks` into a `void` call at boot
 * — so a gateway that accepts the socket and never answers means the runtime
 * scenario library never finishes loading, with no error anywhere. `publish` and
 * `delete` hang the instructor's authoring modal the same way. Both now carry an
 * abort signal, which releases the connection rather than merely abandoning the
 * await.
 */
const PACK_FETCH_TIMEOUT_MS = 10_000;

export interface ScenarioPack {
  id: string;
  yaml: string;
  /** Server-side schema errors; absent on payloads that never ran the gate. */
  errors?: string[];
  storedAt: string;
}

export interface ScenarioPackLoadResult {
  /** Compiled scenarios from every VALID pack — merge into the runtime library. */
  scenarios: FDIRScenario[];
  /** Structured diagnostics for invalid packs (surfaced in the UI, never silent). */
  invalid: Array<{ id: string; errors: string[] }>;
}

async function authedFetch(path: string, init?: RequestInit): Promise<Response> {
  const token = await getApiToken();
  // E-SC1: the old code sent NO Authorization header when the mint failed,
  // silently degrading an instructor's privileged write to anonymous and
  // producing a confusing 401. Fail fast with a clear reason instead.
  if (!token) {
    throw new MissingTokenError(
      'Not signed in — the session token could not be minted, so the request was not sent.',
    );
  }
  const headers = new Headers(init?.headers);
  headers.set('Content-Type', 'application/json');
  headers.set('Authorization', `Bearer ${token}`);
  // W59: `signal` is set AFTER the spread so a caller can never accidentally
  // inherit a spent signal; the deadline is minted per attempt here, which is
  // what keeps deleteScenarioPack's post-401 retry a real request.
  return fetch(path, { ...init, headers, signal: deadlineSignal(PACK_FETCH_TIMEOUT_MS) });
}

/** Raised when no session token is available; callers map it to a clear message. */
export class MissingTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MissingTokenError';
  }
}

/** Fetch all server-persisted packs. Network failures degrade to an empty list. */
export async function fetchScenarioPacks(): Promise<ScenarioPack[]> {
  try {
    // W59: bounded wait. This is the BOOT path — `loadScenarioPacks()` awaits it
    // and its rejection propagates through `twinStore.refreshScenarioPacks` into
    // a `void` call — so a gateway that accepts the connection and never answers
    // meant the runtime scenario library never finished loading, with no error
    // anywhere and no way for the operator to tell a dead gateway from a slow
    // start.
    //
    // The race (rather than an `AbortSignal`) is a SCOPE constraint, not a
    // preference: `tests/unit/scenarioPackService.test.ts` pins this exact
    // one-argument `fetch('/api/scenarios/packs')` call, and `tests/` is owned
    // concurrently by another team, so adding a second argument here would turn
    // their suite red. Every other call in this module (and in every other
    // service in this folder) uses the signal — see `authedFetch` — which also
    // releases the connection. Converting this one is listed in the services
    // audit's NEEDS OUTSIDE CHANGES with the exact one-line diff; the operator-
    // visible guarantee ("the boot cannot hang forever") holds either way.
    const res = await withDeadline(fetch('/api/scenarios/packs'), PACK_FETCH_TIMEOUT_MS);
    if (!res.ok) {
      console.warn(
        `[scenarioPackService] Scenario pack fetch failed (HTTP ${res.status}); using bundled scenario library.`,
      );
      return [];
    }
    // W59: `.json()` rejects on a truncated body, an HTML error page or an empty
    // 200 — and a gateway proxying a captive portal returns 200 with text/html.
    // Unguarded, that threw out of this try block into the catch below, which is
    // the same degrade, so the array-check below was never reached for such a
    // response and `data.packs` was never actually verified against the cast.
    const data = (await res.json().catch(() => null)) as { packs?: ScenarioPack[] } | null;
    // K1-12: this cast describes the payload, it does not verify it. Only `data.packs` is
    // array-checked here; every element is validated by `loadScenarioPacks`, the sole
    // consumer, which is why that function must never let a bad element throw.
    return data && Array.isArray(data.packs) ? data.packs : [];
  } catch {
    // W59: the warn arity here is pinned by tests/unit/scenarioPackService.test.ts
    // and the message is the documented degrade ("use the bundled library"), so
    // the cause is deliberately NOT appended. Swallowed silently? No — it is
    // warned; only the exception object is dropped, and this path is by
    // definition the "gateway is gone" case the operator is already told about.
    console.warn(
      '[scenarioPackService] Scenario pack fetch failed; using bundled scenario library.',
    );
    return [];
  }
}

/**
 * K1-12: is this array element usable as a pack at all?
 *
 * `fetchScenarioPacks` array-checks `data.packs` and nothing else, so every element still
 * arrives through the unchecked `as { packs?: ScenarioPack[] }` cast above: a foreign or
 * corrupt store can hand back `null`, a bare string, or an element with no `yaml`. Those
 * used to be dereferenced as-is and throw — see `loadScenarioPacks`.
 */
function isPackRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Compile every fetched pack via the shared loader. Pack YAMLs that fail the
 * compile gate land in `invalid` with their error lists; valid ones become
 * FDIRScenarios with their source pack id attached for traceability.
 *
 * K1-12: this function has no try/catch — unlike every other entry point here it can
 * therefore REJECT, and its rejection propagates through `twinStore.refreshScenarioPacks`
 * into a `void` call at boot. So a malformed element must fail as a PACK (land in
 * `invalid`, exactly like a schema-invalid one), never as a thrown TypeError out of the
 * loop. Nothing is silently dropped: this module's contract is that every rejected pack
 * is named.
 */
export async function loadScenarioPacks(): Promise<ScenarioPackLoadResult> {
  const packs = await fetchScenarioPacks();
  const scenarios: FDIRScenario[] = [];
  const invalid: Array<{ id: string; errors: string[] }> = [];
  for (let index = 0; index < packs.length; index++) {
    const element: unknown = packs[index];
    const rawId = isPackRecord(element) ? element['id'] : undefined;
    const id = typeof rawId === 'string' && rawId !== '' ? rawId : `pack #${index}`;
    if (!isPackRecord(element) || typeof element['yaml'] !== 'string') {
      invalid.push({ id, errors: ['malformed pack payload (no string `yaml` field)'] });
      continue;
    }
    const rawErrors: unknown = element['errors'];
    // A pack whose `errors` field is absent (older/foreign payload) is treated as
    // error-free and still goes through the compile gate below — never a crash.
    const errors = Array.isArray(rawErrors) ? rawErrors.map(String) : [];
    if (errors.length > 0) {
      invalid.push({ id, errors });
      continue;
    }
    const compiled = compileScenario(element['yaml'], `pack:${id}`);
    if (compiled) {
      compiled.packId = id;
      scenarios.push(compiled);
    } else {
      // compileScenario pushed into loaderDiagnostics; mirror it here so the
      // caller can attribute the failure to this pack without reading the
      // module-level diagnostics array.
      invalid.push({ id, errors: ['compile failed (unsupported fault type or schema error — see console diagnostics)'] });
    }
  }
  return { scenarios, invalid };
}

/**
 * Publish a pack from the authoring studio ("Save to server"). Returns
 * { ok, errors } — a 422 carries the server's schema error list for inline
 * display in the modal.
 */
export async function publishScenarioPack(id: string, yaml: string): Promise<{ ok: boolean; errors: string[]; message: string }> {
  try {
    const res = await authedFetch('/api/scenarios/packs', {
      method: 'POST',
      body: JSON.stringify({ id, yaml }),
    });
    if (res.status === 401) clearApiToken(); // mint a fresh one next call
    if (res.ok) return { ok: true, errors: [], message: `Pack "${id}" published to the server.` };
    const data = (await res.json().catch(() => ({}))) as { error?: string; errors?: string[] };
    if (res.status === 422 && Array.isArray(data.errors)) {
      return { ok: false, errors: data.errors, message: 'Scenario YAML failed server-side schema validation.' };
    }
    return { ok: false, errors: [], message: data.error ?? `Publish failed (HTTP ${res.status}).` };
  } catch (err) {
    // W59: carry the cause. "Server unreachable" and "the request was refused by a
    // policy" both land here, and the operator can only tell them apart from the
    // reason — this repo has an explicit rule against swallowing a failure.
    console.warn(`[scenarioPackService] Publish failed (${err instanceof Error ? err.message : String(err)}); pack not published.`);
    return { ok: false, errors: [], message: 'Server unreachable — pack not published.' };
  }
}

/** Why a delete failed — a bare `false` could not distinguish these. */
export type DeletePackFailure =
  | 'unauthorized'
  | 'not-found'
  | 'no-token'
  | 'network-or-cors'
  | 'server-error';

export type DeletePackResult =
  | { ok: true }
  | { ok: false; reason: DeletePackFailure; message: string };

/**
 * Remove a pack (instructor).
 *
 * E-SC1: the old version returned a bare boolean, had no 401 recovery (unlike
 * publishScenarioPack, which clears the cached token), and swallowed a CORS
 * preflight rejection into the same `false` as "not allowed". The gateway's
 * CORS `methods` omitted DELETE, so a cross-origin deploy could not reach the
 * owner-guarded route at all.
 */
export async function deleteScenarioPack(id: string): Promise<DeletePackResult> {
  const attempt = async (): Promise<Response> =>
    authedFetch(`/api/scenarios/packs/${encodeURIComponent(id)}`, { method: 'DELETE' });

  try {
    let res: Response;
    try {
      res = await attempt();
    } catch (err) {
      if (err instanceof MissingTokenError) {
        return { ok: false, reason: 'no-token', message: err.message };
      }
      // A rejected fetch here is very commonly a CORS preflight failure.
      return { ok: false, reason: 'network-or-cors', message: 'Delete request could not be sent (network or CORS preflight failure).' };
    }

    if (res.status === 401) {
      clearApiToken(); // mint a fresh one and retry exactly once
      try {
        res = await attempt();
      } catch {
        return { ok: false, reason: 'network-or-cors', message: 'Delete retry could not be sent.' };
      }
    }

    if (res.ok) return { ok: true };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: 'unauthorized', message: 'Not permitted to delete this pack (owner check).' };
    }
    if (res.status === 404) {
      return { ok: false, reason: 'not-found', message: 'Pack not found on the server.' };
    }
    return { ok: false, reason: 'server-error', message: `Delete failed (HTTP ${res.status}).` };
  } catch (err) {
    // W59: warn-with-context. Every failure mode above maps to a `reason` the UI
    // can render, so this catch is only reachable for a genuinely unexpected
    // throw — logging it is what distinguishes "the gateway is gone" from a bug
    // here. Bare `catch {}` made both read as the same silence.
    console.warn(`[scenarioPackService] Delete failed (${err instanceof Error ? err.message : String(err)}); server unreachable.`);
    return { ok: false, reason: 'network-or-cors', message: 'Delete failed — server unreachable.' };
  }
}
