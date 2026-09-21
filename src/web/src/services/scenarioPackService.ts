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
  const headers = new Headers(init?.headers);
  headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(path, { ...init, headers });
}

/** Fetch all server-persisted packs. Network failures degrade to an empty list. */
export async function fetchScenarioPacks(): Promise<ScenarioPack[]> {
  try {
    const res = await fetch('/api/scenarios/packs');
    if (!res.ok) return [];
    const data = (await res.json()) as { packs?: ScenarioPack[] };
    return Array.isArray(data.packs) ? data.packs : [];
  } catch {
    return []; // server offline — the bundled library remains fully usable
  }
}

/**
 * Compile every fetched pack via the shared loader. Pack YAMLs that fail the
 * compile gate land in `invalid` with their error lists; valid ones become
 * FDIRScenarios with their source pack id attached for traceability.
 */
export async function loadScenarioPacks(): Promise<ScenarioPackLoadResult> {
  const packs = await fetchScenarioPacks();
  const scenarios: FDIRScenario[] = [];
  const invalid: Array<{ id: string; errors: string[] }> = [];
  for (const pack of packs) {
    // A pack whose `errors` field is absent (older/foreign payload) is treated as
    // error-free and still goes through the compile gate below — never a crash.
    const errors = Array.isArray(pack.errors) ? pack.errors : [];
    if (errors.length > 0) {
      invalid.push({ id: pack.id, errors });
      continue;
    }
    const compiled = compileScenario(pack.yaml, `pack:${pack.id}`);
    if (compiled) {
      compiled.packId = pack.id;
      scenarios.push(compiled);
    } else {
      // compileScenario pushed into loaderDiagnostics; mirror it here so the
      // caller can attribute the failure to this pack without reading the
      // module-level diagnostics array.
      invalid.push({ id: pack.id, errors: ['compile failed (unsupported fault type or schema error — see console diagnostics)'] });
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

/** Remove a pack (instructor). Returns true when the server removed it. */
export async function deleteScenarioPack(id: string): Promise<boolean> {
  try {
    const res = await authedFetch(`/api/scenarios/packs/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return res.ok;
  } catch {
    return false;
  }
}
