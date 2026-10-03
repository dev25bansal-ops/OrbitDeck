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
  return fetch(path, { ...init, headers });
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
    const res = await fetch('/api/scenarios/packs');
    if (!res.ok) {
      console.warn(
        `[scenarioPackService] Scenario pack fetch failed (HTTP ${res.status}); using bundled scenario library.`,
      );
      return [];
    }
    const data = (await res.json()) as { packs?: ScenarioPack[] };
    // K1-12: this cast describes the payload, it does not verify it. Only `data.packs` is
    // array-checked here; every element is validated by `loadScenarioPacks`, the sole
    // consumer, which is why that function must never let a bad element throw.
    return Array.isArray(data.packs) ? data.packs : [];
  } catch {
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
  } catch {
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
  } catch {
    return { ok: false, reason: 'network-or-cors', message: 'Delete failed — server unreachable.' };
  }
}
