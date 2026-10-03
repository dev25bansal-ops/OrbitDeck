/**
 * WAVE-3 worker test harness.
 *
 * No worker handler body was executed by any test before this: every suite
 * stubbed the global `Worker`, so the modules that actually do the work —
 * `physics.worker.ts`, `mlInference.worker.ts` — were never loaded. The handlers
 * are the last unexercised boundary in the app.
 *
 * This helper installs a fake `self` BEFORE importing the worker module (physics
 * and ml both capture `const ctx = self` at module-evaluation time, so the stub
 * must exist first), imports the module for its side effect, and hands back the
 * registered handler plus a postMessage spy.
 *
 * `vi.resetModules()` is required: without it a second `loadWorker` in the same
 * file returns the cached module and never re-runs the top-level
 * `ctx.onmessage = ...` assignment against the new fake.
 */
import { vi } from 'vitest';

export interface CapturedPost {
  payload: unknown;
  transfer: Transferable[];
}

export interface LoadedWorker {
  /** Everything the worker posted, in order. */
  posted: CapturedPost[];
  /** Invoke the handler synchronously (await the result for async handlers). */
  send(data: unknown): unknown;
  /**
   * Invoke the handler and wait for any response it produces.
   *
   * Both workers dispatch asynchronously — `mlInference.worker.ts` ends with
   * `void handleRequest(ev.data).then(resp => ctx.postMessage(resp))` — so
   * awaiting the handler's own return value is NOT enough: the post happens a
   * microtask later. This drains the microtask queue until the worker posts, or
   * the budget is exhausted, so a test can assert on the response.
   */
  sendAsync(data: unknown): Promise<void>;
  /** The most recent posted payload. */
  last<T = unknown>(): T;
  /** Payloads of a given response type. */
  ofType<T = unknown>(type: string): T[];
}

/**
 * Build a module specifier that is valid from THIS helper's location
 * (`src/web/tests/helpers/`), regardless of which test file is calling.
 *
 * The dynamic `import()` below executes inside this helper, NOT at the call
 * site, so a bare relative path from the test file resolves against the wrong
 * base. `workerUrl()` removes that footgun.
 *
 * @param srcPath path relative to `src/web/src`, e.g. 'sim/physics.worker'
 */
export function workerUrl(srcPath: string): string {
  return `../../src/${srcPath}`;
}

/**
 * @param moduleUrl specifier produced by `workerUrl()`, or otherwise resolvable
 *   from this helper's directory.
 */
export async function loadWorker(moduleUrl: string): Promise<LoadedWorker> {
  const posted: CapturedPost[] = [];
  const listeners: Array<(ev: { data: unknown }) => unknown> = [];

  const fakeSelf = {
    onmessage: null as null | ((ev: { data: unknown }) => unknown),
    addEventListener(type: string, fn: (ev: { data: unknown }) => unknown) {
      if (type === 'message') listeners.push(fn);
    },
    removeEventListener(type: string, fn: (ev: { data: unknown }) => unknown) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    postMessage(payload: unknown, transfer: Transferable[] = []) {
      posted.push({ payload, transfer });
    },
  };

  // `self` is an accessor on Window in jsdom, so it must be stubbed, not assigned.
  vi.stubGlobal('self', fakeSelf);
  vi.resetModules();
  await import(/* @vite-ignore */ moduleUrl);

  const handler = fakeSelf.onmessage ?? listeners[0];
  if (!handler) {
    throw new Error(
      `worker ${moduleUrl} registered no message handler ` +
        `(onmessage=${typeof fakeSelf.onmessage}, listeners=${listeners.length})`,
    );
  }

  return {
    posted,
    send: (data: unknown) => handler({ data }),
    sendAsync: async (data: unknown) => {
      const before = posted.length;
      handler({ data });
      // The handler may return a promise (physics) or schedule one (ml). Drain
      // microtasks + one macrotask turn until the worker posts, bounded so a
      // handler that never responds fails the assertion instead of hanging.
      for (let i = 0; i < 50 && posted.length === before; i++) {
        await new Promise((r) => setTimeout(r, 0));
      }
    },
    last: <T,>(): T => posted[posted.length - 1]!.payload as T,
    ofType: <T,>(type: string): T[] =>
      posted
        .map((p) => p.payload as { type?: string })
        .filter((p) => p?.type === type) as T[],
  };
}
