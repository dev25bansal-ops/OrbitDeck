/**
 * G1 — runtime profile loader: the ONE place a profile document is FETCHED.
 *
 * `data/spacecraftProfile.ts` is the pure compiler (YAML document -> channel
 * catalog); this module owns transport, the not-found guard and the fallback
 * chain, and it is the only caller of `setActiveProfile` at boot.
 *
 * WHY THE CONTENT-TYPE GUARD IS LOAD-BEARING
 * ------------------------------------------
 * `deploy/nginx.conf:159-161` serves the SPA fallback `try_files $uri $uri/ /index.html`.
 * A missing `profiles/<name>.yaml` therefore answers **200 OK with the app's
 * index.html and `Content-Type: text/html`** — not a 404. Feeding that body to
 * the YAML parser either throws or, worse, parses to a string the compiler
 * rejects with a confusing problem list. So a text/html response is classified
 * as `profile/not-found` before the body is ever parsed, and the body sniff
 * (`<!doctype html` / `<html`) backs that up when a proxy strips the header.
 *
 * FALLBACK CHAIN (spec D3: absence of a profile IS the default)
 * ------------------------------------------------------------
 *   1. `?profile=<name>` present and SAFE   -> fetch /profiles/<name>.yaml
 *   2. name fails `^[a-z0-9-]+$`            -> diagnostic, skip step 1 entirely
 *   3. any failure in 1                      -> fetch /profiles/default.yaml
 *   4. any failure in 3                      -> setActiveProfile(null): the
 *      bundled catalog stays active, so a broken profile degrades to today's
 *      console rather than to an empty one.
 *
 * PATH TRAVERSAL: `?profile=../secrets` would otherwise fetch anything under
 * the web root through the SPA fallback. Names are validated against
 * `SAFE_PROFILE_NAME` BEFORE a URL is built; an unsafe name never reaches
 * `fetch` and is not sanitised-and-retried (a silently rewritten name is a
 * different profile than the one the operator asked for).
 *
 * This module NEVER throws: every failure path emits a `[spacecraftProfile]`
 * console.error naming the reason and resolves to a result. `main.tsx` awaits
 * it before first render so every consumer resolves the same catalog, and a
 * hung request cannot hang boot (the fetch is bounded by `timeoutMs`).
 */
import { parse } from 'yaml';

import {
  compileSpacecraftProfile,
  type ProfileProblem,
  type SpacecraftProfile,
} from './spacecraftProfile';
import { setActiveProfile } from './channelResolver';

/** Stable diagnostic prefix. Grep for this to find every profile diagnostic. */
export const PROFILE_DIAGNOSTIC_PREFIX = '[spacecraftProfile]';

/** The profile fetched when no `?profile=` is given. */
export const DEFAULT_PROFILE_NAME = 'default';

/**
 * The only profile names allowed into a URL. Deliberately the narrowest thing
 * that names a file: no dots, no slashes, no case. `URLSearchParams` decodes
 * `%2e%2e` to `..`, which this rejects, so the encoded traversal is covered by
 * the same check.
 */
export const SAFE_PROFILE_NAME = /^[a-z0-9-]+$/;

/** True when `name` may be interpolated into `/profiles/<name>.yaml`. */
export function isSafeProfileName(name: string): boolean {
  return SAFE_PROFILE_NAME.test(name);
}

/**
 * Why a load fell back. `null` on a clean load. Stable strings so tests and
 * operators can tell a missing file (html) from a broken one (compile).
 */
export type ProfileLoadFailure =
  | 'unsafe-name'
  | 'not-found'
  | 'http-status'
  | 'network-error'
  | 'timeout'
  | 'empty-body'
  | 'parse-error'
  | 'compile-problems';

export interface LoadProfileOptions {
  /** Query string to read `?profile=` from. Defaults to `window.location.search`. */
  search?: string;
  /** Fetch implementation. Defaults to `globalThis.fetch`. Tests inject a mock. */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Base URL for profile assets; must end with '/'. Defaults to Vite's BASE_URL. */
  baseUrl?: string;
  /** Bound on the request in ms; 0 disables. Default 5000 — boot must not hang. */
  timeoutMs?: number;
}

export interface LoadProfileResult {
  /** The profile now active, or null when the bundled catalog is active. */
  profile: SpacecraftProfile | null;
  /** What became active: the requested profile, the default, or bundled. */
  source: 'requested' | 'default' | 'bundled';
  /** Why the load fell back (or why the requested profile was skipped). */
  failure: ProfileLoadFailure | null;
  /** Compiler problems, when the failure was `compile-problems`. */
  problems: ProfileProblem[];
}

/** One fetch+compile attempt before any activation decision. */
type Attempt =
  | { ok: true; profile: SpacecraftProfile }
  | { ok: false; failure: ProfileLoadFailure; detail: string; problems?: ProfileProblem[] };

function defaultBaseUrl(): string {
  try {
    // vite/client types this; it is '/' for a root deploy and '/app/' for a
    // subpath deploy — the same base the index.html assets are served from.
    return import.meta.env.BASE_URL;
  } catch {
    return '/';
  }
}

function readRequestedName(search: string): string | null {
  try {
    const value = new URLSearchParams(search).get('profile');
    if (value === null) return null;
    // Validate exactly what the operator typed — never a rewritten value. An
    // empty `?profile=` is an absent request, not an unsafe name.
    return value === '' ? null : value;
  } catch {
    // A malformed query string is not a profile request; treat as absent.
    return null;
  }
}

/** Emit the visible boot diagnostic. The prefix is the stable contract. */
function diagnose(reason: string, detail?: unknown): void {
  if (detail === undefined) {
    console.error(`${PROFILE_DIAGNOSTIC_PREFIX} ${reason}`);
  } else {
    console.error(`${PROFILE_DIAGNOSTIC_PREFIX} ${reason}`, detail);
  }
}

/**
 * Fetch `/profiles/<name>.yaml` and compile it. Emits NO diagnostics — the
 * orchestrator owns the fallback narrative, so a custom-profile failure that
 * successfully falls back to default is reported once, not twice.
 */
async function fetchAndCompile(
  name: string,
  options: LoadProfileOptions,
): Promise<Attempt> {
  const baseUrl = options.baseUrl ?? defaultBaseUrl();
  const url = `${baseUrl}profiles/${name}.yaml`;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, failure: 'network-error', detail: 'no fetch implementation available' };
  }

  const timeoutMs = options.timeoutMs ?? 5000;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(), timeoutMs);
  }

  let response: Response;
  try {
    response = await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
  } catch (err) {
    const aborted = controller?.signal.aborted === true;
    return {
      ok: false,
      failure: aborted ? 'timeout' : 'network-error',
      detail: `${url}: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (!response.ok) {
    return { ok: false, failure: 'http-status', detail: `${url} answered HTTP ${response.status}` };
  }

  // THE GUARD (deploy/nginx.conf:159-161): the SPA fallback answers a missing
  // profile with the app shell, 200 + text/html. Never parse that as YAML.
  const contentType = (response.headers?.get?.('content-type') ?? '').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
    return {
      ok: false,
      failure: 'not-found',
      detail: `${url} answered Content-Type "${contentType}" — the SPA fallback, so the profile does not exist`,
    };
  }

  let text: string;
  try {
    text = await response.text();
  } catch (err) {
    return {
      ok: false,
      failure: 'network-error',
      detail: `${url}: body read failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (text.trim() === '') {
    return { ok: false, failure: 'empty-body', detail: `${url} returned an empty body` };
  }

  // Defence in depth for proxies that strip Content-Type: an HTML body is the
  // fallback even when it arrives labelled otherwise.
  const head = text.slice(0, 512).trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
    return {
      ok: false,
      failure: 'not-found',
      detail: `${url} returned an HTML document — the SPA fallback, so the profile does not exist`,
    };
  }

  let document: unknown;
  try {
    document = parse(text);
  } catch (err) {
    return {
      ok: false,
      failure: 'parse-error',
      detail: `${url}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const compiled = compileSpacecraftProfile(document);
  if (compiled.profile === null) {
    return {
      ok: false,
      failure: 'compile-problems',
      detail: `${url} did not compile`,
      problems: compiled.problems,
    };
  }
  return { ok: true, profile: compiled.profile };
}

/**
 * Load, compile and ACTIVATE the profile for this boot. Never throws.
 *
 * Called once from `main.tsx` before the first render; awaiting it is what
 * guarantees every consumer (`ConsoleLayout`, `panelSampling`) resolves the
 * same catalog from its first read.
 */
export async function loadSpacecraftProfile(
  options: LoadProfileOptions = {},
): Promise<LoadProfileResult> {
  const search =
    options.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const requested = readRequestedName(search);

  // ── ?profile= present: validate BEFORE building any URL.
  if (requested !== null) {
    if (!isSafeProfileName(requested)) {
      diagnose(
        `?profile=${JSON.stringify(requested)} rejected: profile names must match ${SAFE_PROFILE_NAME}; ` +
          'refusing to build a URL from it. Falling back to default.yaml.',
      );
      const fallback = await loadDefault(options);
      return {
        ...fallback,
        // The unsafe name is the root cause even when the default works.
        failure: fallback.failure === null ? 'unsafe-name' : fallback.failure,
        source: fallback.profile ? 'default' : 'bundled',
      };
    }

    const attempt = await fetchAndCompile(requested, options);
    if (attempt.ok) {
      setActiveProfile(attempt.profile);
      return { profile: attempt.profile, source: 'requested', failure: null, problems: [] };
    }

    diagnose(
      `profile "${requested}" failed (${attempt.failure}): ${attempt.detail}. Falling back to default.yaml.`,
      attempt.problems,
    );
    const fallback = await loadDefault(options);
    return {
      ...fallback,
      failure: fallback.failure === null ? attempt.failure : fallback.failure,
      source: fallback.profile ? 'default' : 'bundled',
      problems: fallback.problems.length > 0 ? fallback.problems : (attempt.problems ?? []),
    };
  }

  return loadDefault(options);
}

/** The default-profile half of the chain; shared by both entry paths. */
async function loadDefault(options: LoadProfileOptions): Promise<LoadProfileResult> {
  const attempt = await fetchAndCompile(DEFAULT_PROFILE_NAME, options);
  if (attempt.ok) {
    setActiveProfile(attempt.profile);
    return { profile: attempt.profile, source: 'default', failure: null, problems: [] };
  }

  // Total failure: deactivate any stale profile and say why, visibly. The
  // bundled catalog is then the active resolution (spec D3).
  setActiveProfile(null);
  diagnose(
    `default profile failed (${attempt.failure}): ${attempt.detail}. ` +
      'The bundled channel catalog stays active.',
    attempt.problems,
  );
  return {
    profile: null,
    source: 'bundled',
    failure: attempt.failure,
    problems: attempt.problems ?? [],
  };
}
