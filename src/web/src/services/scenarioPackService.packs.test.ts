/**
 * K1-12 (audit 2026-09-30, shard K1): the runtime pack catalogue is an UNTRUSTED
 * external input read on a boot path. `fetchScenarioPacks` array-checks `data.packs`
 * and nothing else, so every element reaches `loadScenarioPacks` through an unchecked
 * cast — and `loadScenarioPacks` is the only function in this module with no try/catch,
 * which means a single malformed element used to throw a TypeError out of the loop and
 * reject all the way into `void this.refreshScenarioPacks()` at
 * `src/state/twinStore.ts:229` as an unhandled rejection.
 *
 * Contract pinned here: a malformed element FAILS AS A PACK — it lands in `invalid`
 * exactly like a schema-invalid one ("never silently dropped"), it never rejects the
 * call, and it never costs a valid pack in the same payload.
 *
 * The spec is colocated and named `.packs.test.ts` because `tests/unit/
 * scenarioPackService.test.ts` already owns that basename (fleet collision rule).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

/** Serve one catalog response whose `packs` element list is arbitrary (untrusted). */
function stubPackPayload(packs: unknown[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ packs }) })),
  );
}

const VALID_YAML = `scenario_id: SCN-ADCS-09
code: ADCS-RW-009
title: "K1-12 fixture — RW tach jitter"
subsystem: adcs
difficulty: Elevated
summary: "One valid pack beside a corrupt one."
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
  - "RW bounded"
`;

/** The module is imported per test so `vi.resetModules()` keeps the loader's
 *  module-level diagnostics ring from bleeding between cases. */
async function loadPacks(packs: unknown[]) {
  stubPackPayload(packs);
  const { loadScenarioPacks } = await import('../services/scenarioPackService');
  return loadScenarioPacks();
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

it('falls back at the catalog deadline even when headers arrive but the body stalls', async () => {
  const { loadScenarioPacks } = await import('./scenarioPackService');
  vi.useFakeTimers();
  const readBody = vi.fn(() => new Promise<unknown>(() => {}));
  vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
    setTimeout(() => resolve({ ok: true, status: 200, json: readBody }), 9_000);
  })));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const onLoaded = vi.fn();
  const refresh = loadScenarioPacks().then(onLoaded);

  await vi.advanceTimersByTimeAsync(9_999);
  expect(readBody).toHaveBeenCalledOnce();
  expect(onLoaded).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);

  expect(onLoaded).toHaveBeenCalledWith({ scenarios: [], invalid: [] });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('using bundled scenario library'));
  await refresh;
});

describe('K1-12: loadScenarioPacks tolerates a malformed pack element', () => {
  it('names a null element in `invalid` instead of rejecting the refresh', async () => {
    // RED pre-fix: `Array.isArray(pack.errors)` threw TypeError: Cannot read
    // properties of null, so this await rejected and the boot `void` went unhandled.
    const result = await loadPacks([null]);
    expect(result.invalid).toEqual([
      { id: 'pack #0', errors: ['malformed pack payload (no string `yaml` field)'] },
    ]);
    expect(result.scenarios).toEqual([]);
  });

  it('keeps the valid pack in the same payload (one bad element ≠ a lost refresh)', async () => {
    const result = await loadPacks([
      null,
      { id: 'good-pack', yaml: VALID_YAML, errors: [], storedAt: '2026-10-02T00:00:00Z' },
      'not-an-object',
      {},
    ]);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0].id).toBe('SCN-ADCS-09');
    expect(result.scenarios[0].packId).toBe('good-pack');
    expect(result.invalid.map((p) => p.id)).toEqual(['pack #0', 'pack #2', 'pack #3']);
  });

  it('keeps a usable id even when only `yaml` is missing', async () => {
    const result = await loadPacks([{ id: 'no-yaml' }]);
    expect(result.invalid).toEqual([
      { id: 'no-yaml', errors: ['malformed pack payload (no string `yaml` field)'] },
    ]);
  });

  it('stringifies a non-string entry in a server `errors` list rather than throwing', async () => {
    const result = await loadPacks([
      { id: 'weird-errors', yaml: VALID_YAML, errors: ['schema error', 7], storedAt: '' },
    ]);
    expect(result.invalid).toEqual([{ id: 'weird-errors', errors: ['schema error', '7'] }]);
    expect(result.scenarios).toEqual([]);
  });

  it('CONTROL: an all-valid payload still compiles and attaches packId', async () => {
    // Without this, every expectation above could pass on a stub that dropped
    // the happy path — the guard must not have disarmed the loader.
    const result = await loadPacks([
      { id: 'good-pack', yaml: VALID_YAML, errors: [], storedAt: '2026-10-02T00:00:00Z' },
    ]);
    expect(result.invalid).toEqual([]);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0].packId).toBe('good-pack');
  });
});
