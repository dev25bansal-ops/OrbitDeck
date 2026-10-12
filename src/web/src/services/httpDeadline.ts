/**
 * W59: one deadline for every network call made from `src/services/`.
 *
 * WHY THIS EXISTS (the bug it fixes)
 * ─────────────────────────────────
 * `liveTelemetryService.ts` was the only module in this folder that bounded its
 * upstream calls — every one of its fetches carried
 * `AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)` (D-51, pinned by
 * tests/unit/liveTelemetryService.test.ts). The other six services did not:
 * `apiAuth.mintToken`, `scenarioPackService`'s two calls, all four `socketService`
 * REST calls and all four `federatedLearningService` calls were bare `fetch()`.
 *
 * A hung TCP connection leaves the `await` pending FOREVER, and in this folder
 * that is not a background leak — these promises are load-bearing for the UI:
 *
 *   - `getApiToken()` is awaited by `authedFetch` (scenario packs), by
 *     `createRoom`, by `saveCheckpoint`/`restoreCheckpoint`, by
 *     `federatedLearningService.sendUpdate`, and by `getRoomConnection()` (the
 *     whole room handshake). A token endpoint that accepts the socket and then
 *     never answers wedges every privileged surface in the console at once, and
 *     `socketService.getRoomConnection`'s own 10 s connect guard does NOT cover
 *     it, because the hang is BEFORE `io()` is ever called.
 *   - `fetchScenarioPacks()` is awaited by `loadScenarioPacks()`, whose rejection
 *     propagates into `twinStore.refreshScenarioPacks` at boot. A hung gateway
 *     here means the scenario library never finishes loading.
 *
 * The deadline is applied to the SIGNAL, not to a surrounding `Promise.race`, so
 * the request is actually ABORTED — the connection, its buffers and its slot in
 * the browser's per-host connection pool are released rather than left dangling
 * for a browser-chosen timeout.
 *
 * A FRESH SIGNAL PER ATTEMPT
 * ──────────────────────────
 * `AbortSignal.timeout` produces a one-shot signal that fires once and can never
 * be reused. `federatedLearningService.sendUpdate` re-POSTs the identical body
 * after a 401/403 (`clearApiToken()` → `getApiToken()` → `post()` again), so
 * hoisting the signal out of `post()` and reusing it would hand the retry an
 * already-live-or-spent abort signal and the retry would fail for a reason that
 * has nothing to do with auth. Every call site therefore mints its deadline
 * INSIDE the function that issues the request, per attempt.
 *
 * NOT a timeout ON THE CACHE. This module knows nothing about any particular
 * caller's retry budget; it only refuses to let a socket hang forever.
 */

/**
 * Default wall-clock ceiling for a first-party `/api/...` call.
 *
 * Sized against the slowest real endpoint in this folder, not against a round
 * trip: `POST /api/ml/federated/weightUpdate` and
 * `POST /api/ml/federated/roundContribution` each do a room lookup plus a signed
 * FedAvg receipt, and `closeRound` runs the aggregate and an RS256/HS256 sign.
 * 10 s is comfortably above their measured cost on a loaded dev box and far
 * below "the operator thinks the console has hung", which is the failure this
 * replaces.
 */
export const SERVICE_FETCH_TIMEOUT_MS = 10_000;

/**
 * A fresh, un-fired `AbortSignal` that aborts in `timeoutMs`.
 *
 * `AbortSignal.timeout` is the right primitive and is what `liveTelemetryService`
 * already used (so this is the established house pattern, not a new dependency),
 * but the browser baseline is worth naming explicitly rather than discovering at
 * runtime: it needs Chrome/Edge 103+, Firefox 100+, Safari 16+.
 *
 * Degradation path: where the primitive is missing (an old embedded WebView) we
 * return a plain never-aborting controller rather than throwing. A service that
 * DEGRADES to the pre-D-51 behaviour is strictly better than a service that
 * throws on every call because one static method is missing — and the console
 * still works, just without the deadline.
 */
export function deadlineSignal(timeoutMs: number = SERVICE_FETCH_TIMEOUT_MS): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  // Best-effort degrade (see docstring). Never fires — this is the OLD behaviour,
  // which is a hang rather than a crash.
  return new AbortController().signal;
}

/**
 * Bound an already-issued promise by wall clock, without touching its request.
 *
 * Use this ONLY where the caller cannot pass a signal — today that is exactly one
 * call site, `scenarioPackService.fetchScenarioPacks`, whose one-argument
 * `fetch('/api/scenarios/packs')` shape is pinned by an out-of-scope test
 * (`tests/unit/scenarioPackService.test.ts`).
 *
 * The weaker property is real and worth stating: this stops the CALLER hanging,
 * but it does not abort the request, so the socket outlives the timeout. That is
 * why `deadlineSignal` is the default everywhere else — it releases the
 * connection, this only releases the wait. Prefer it.
 *
 * A rejection from the losing side of the race is swallowed here rather than
 * surfaced: it is the abort the caller already stopped waiting for, and letting
 * it go would make this a source of unhandled rejections rather than a guard.
 */
export function withDeadline<T>(work: Promise<T>, timeoutMs: number = SERVICE_FETCH_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`request timed out after ${timeoutMs}ms`)), timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}