/**
 * ENH-04 + ENH-06 client tests:
 *   - scenarioPackService: fetch/compile round-trip, invalid-pack surfacing,
 *     publish error propagation (422 → structured errors), offline degrade.
 *   - apiAuth ENH-06: expiresInSeconds recording, proactive re-mint inside the
 *     5-minute margin, retry cap after 3 failed refreshes, clearApiToken reset.
 *
 * global.fetch is stubbed throughout — the network is never hit. Each test
 * restores the stub and calls clearApiToken() so module state never leaks
 * between cases. The heavy pack-service module graph is warmed once at file
 * scope (see `packServiceGraphReady`) so no timed test pays for it.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import type { FDIRScenario, SatelliteState } from '../../src/types/satellite';

const realFetch = global.fetch;

/**
 * FLAKE FIX (Wave 41, timing-heavy-trio ticket): ONE-TIME MODULE-GRAPH WARM-UP.
 *
 * What drifts under parallel scheduling: this suite pulls `scenarioPackService`
 * in with a *dynamic* import inside each test (so `vi.resetModules()` can hand
 * every case a fresh instance), and the first such import also pays the whole
 * transform/source-fetch cost of the graph it drags in — `yaml`,
 * `scenarios/loader`, `@shared/scenarioSchema`, `faultRouting`, `apiAuth`.
 * Measured on an idle 28-core box that is 139 ms; with 10 vitest workers sharing
 * the cores it is 1.6–2.5 s, with 20 workers 2.9–5.1 s, because every worker's
 * module requests funnel through the single main-process Vite server. It used to
 * be paid INSIDE `loadScenarioPacks` — i.e. a machine-scheduling-dependent
 * quantity was being measured against vitest's 5 s default per-test timeout, and
 * under 20-way contention that test really did fail with
 * `Error: Test timed out in 5000ms.` while the assertions themselves never did.
 *
 * The import below starts that one-time work at FILE scope, which is outside
 * every per-test and per-hook clock; `beforeAll` only waits for work already in
 * flight. It is deliberately NOT a raised timeout: the per-test budget stays at
 * the 5 s default, and each test's own `await import()` now costs only what its
 * sibling cases already cost (4–60 ms under load — re-evaluating an
 * already-transformed graph is cheap, which is exactly why only the first test
 * ever flaked). If wall-clock work is ever put back into a timed path here the
 * unchanged 5 s budget fails loudly instead of flaking.
 */
const packServiceGraphReady: Promise<void> =
  import('../../src/services/scenarioPackService').then(() => undefined);

beforeAll(async () => {
  // Warms the transform cache only. `vi.resetModules()` in each describe's
  // beforeEach still runs afterwards, so module-level state (apiAuth's cached
  // token and mint-failure counter, the loader's diagnostics array) is still
  // discarded between cases — isolation is unchanged.
  await packServiceGraphReady;
});

// The pack service imports apiAuth (which mints on demand); stub fetch for both.
function stubFetch(handler: (url: string, init?: RequestInit) => { status: number; body: unknown }): void {
  global.fetch = (async (url: unknown, init?: RequestInit) => {
    const res = handler(String(url), init);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    } as unknown as Response;
  }) as typeof fetch;
}

const VALID_YAML = `scenario_id: SCN-ADCS-05
code: ADCS-RW-005
title: "RW-3 Tach Jitter"
subsystem: adcs
difficulty: Elevated
summary: "Hall sensor noise."
historical_analog: "Kepler RW"
trigger_time_s: 5
inject:
  fault_type: RW2_BEARING_DEGRADATION
  intensity: 1.0
steps:
  - id: step_detect
    phase: detect
    label: "1. Ack alarm"
    description: "Inspect telemetry."
    action_required: "Confirm condition."
    consequences_if_skipped: "Pass aborted."
    time_limit_s: 40
success_criteria:
  - "RW-3 bounded"
`;

describe('ENH-04: scenarioPackService', () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('loadScenarioPacks compiles valid packs and surfaces invalid ones with errors', async () => {
    stubFetch(() => ({
      status: 200,
      body: {
        packs: [
          { id: 'good-pack', yaml: VALID_YAML, errors: [], storedAt: '2026-09-07T00:00:00Z' },
          { id: 'bad-pack', yaml: 'title: broken', errors: ['/code: required field missing'], storedAt: '2026-09-07T00:00:00Z' },
        ],
      },
    }));
    const { loadScenarioPacks } = await import('../../src/services/scenarioPackService');
    const result = await loadScenarioPacks();
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0].id).toBe('SCN-ADCS-05');
    expect(result.scenarios[0].packId).toBe('good-pack');
    expect(result.scenarios[0].steps).toHaveLength(1);
    expect(result.invalid).toEqual([{ id: 'bad-pack', errors: ['/code: required field missing'] }]);
  });

  it('degrades to an empty result when the server is unreachable', async () => {
    stubFetch(() => ({ status: 503, body: {} }));
    const { loadScenarioPacks } = await import('../../src/services/scenarioPackService');
    const result = await loadScenarioPacks();
    expect(result.scenarios).toEqual([]);
    expect(result.invalid).toEqual([]);
  });

  it('publishScenarioPack returns the structured error list on 422', async () => {
    stubFetch((_url, init) => {
      // Only intercept the pack POST; the token mint inside authedFetch is
      // served by the same stub (200 with a token).
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (typeof body === 'object' && body !== null && 'yaml' in (body as Record<string, unknown>)) {
        return { status: 422, body: { error: 'validation failed', errors: ['/steps: must be a non-empty array'] } };
      }
      return { status: 200, body: { token: 'test-token', expiresInSeconds: 5400 } };
    });
    const { publishScenarioPack } = await import('../../src/services/scenarioPackService');
    const result = await publishScenarioPack('my-pack', VALID_YAML);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(['/steps: must be a non-empty array']);
  });

  it('publishScenarioPack reports success on 201', async () => {
    stubFetch((_url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (typeof body === 'object' && body !== null && 'yaml' in (body as Record<string, unknown>)) {
        return { status: 201, body: { id: 'my-pack', storedAt: 'now', errors: [] } };
      }
      return { status: 200, body: { token: 'test-token', expiresInSeconds: 5400 } };
    });
    const { publishScenarioPack } = await import('../../src/services/scenarioPackService');
    const result = await publishScenarioPack('my-pack', VALID_YAML);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });
});

describe('ENH-06: apiAuth proactive refresh', () => {
  let mintCalls = 0;
  beforeEach(() => {
    vi.resetModules();
    mintCalls = 0;
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  function stubMint(expiresInSeconds: number | undefined): void {
    stubFetch(() => {
      mintCalls += 1;
      const body: Record<string, unknown> = { token: `token-${mintCalls}` };
      if (expiresInSeconds !== undefined) body.expiresInSeconds = expiresInSeconds;
      return { status: 200, body };
    });
  }

  it('records the reported expiresInSeconds from the mint response', async () => {
    stubMint(5400); // 90 minutes
    const apiAuth = await import('../../src/services/apiAuth');
    const token = await apiAuth.getApiToken();
    expect(token).toBe('token-1');
    // ~90 minutes remain — well outside the 5-minute margin.
    const expiresIn = apiAuth.getApiTokenExpiresInMs();
    expect(expiresIn).not.toBeNull();
    expect(expiresIn!).toBeGreaterThan(89 * 60 * 1000);
    apiAuth.clearApiToken();
  });

  it('re-mints transparently when < 5 minutes remain', async () => {
    stubMint(240); // 4 minutes — inside the refresh margin
    const apiAuth = await import('../../src/services/apiAuth');
    const first = await apiAuth.getApiToken();
    expect(first).toBe('token-1');
    expect(mintCalls).toBe(1);
    // The very next getApiToken sees the token inside the margin → re-mints.
    const second = await apiAuth.getApiToken();
    expect(second).toBe('token-2');
    expect(mintCalls).toBe(2);
    apiAuth.clearApiToken();
  });

  it('serves the cached token while expiry is comfortably in the future', async () => {
    stubMint(3600); // 60 minutes
    const apiAuth = await import('../../src/services/apiAuth');
    await apiAuth.getApiToken();
    await apiAuth.getApiToken();
    await apiAuth.getApiToken();
    expect(mintCalls).toBe(1); // one mint, two cache hits
    apiAuth.clearApiToken();
  });

  it('caps silent re-mint attempts after 3 consecutive mint failures', async () => {
    let attempts = 0;
    stubFetch(() => {
      attempts += 1;
      return { status: 500, body: {} }; // mint always fails
    });
    const apiAuth = await import('../../src/services/apiAuth');
    const a = await apiAuth.getApiToken();
    const b = await apiAuth.getApiToken();
    const c = await apiAuth.getApiToken();
    const d = await apiAuth.getApiToken();
    expect([a, b, c, d]).toEqual([null, null, null, null]);
    // 4 calls → exactly 4 mint attempts (one per call, never an internal retry
    // loop). After 3 consecutive failures the counter caps and later calls
    // short-circuit on the null cache without an extra fetch.
    expect(attempts).toBe(4);
    apiAuth.clearApiToken();
  });
});

// Referenced so the type import is exercised (pack scenarios compile against it).
describe('ENH-04: type contract', () => {
  it('FDIRScenario carries the optional packId field', async () => {
    const scenario: FDIRScenario = {
      id: 'SCN-TEST-01', code: 'T-01', title: 'T', subsystem: 'adcs' as never,
      difficulty: 'Standard', summary: 's', historicalAnalog: 'a', triggerTimeSeconds: 0,
      steps: [], successCriteria: [], recommendedTelemetryLookups: [],
      packId: 'my-pack',
    };
    expect(scenario.packId).toBe('my-pack');
    // SatelliteState import keeps the shared stub typing honest: the type is
    // referencable and structurally used by the scenario/pack compile above.
    const _stateShape: Pick<
      SatelliteState,
      'missionTimeSeconds' | 'globalHealth' | 'timestamp'
    > = { missionTimeSeconds: 0, globalHealth: 100, timestamp: 0 };
    expect(typeof _stateShape.missionTimeSeconds).toBe('number');
  });
});
