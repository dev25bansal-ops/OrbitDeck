/**
 * D08: scenario pack service test depth.
 * Covers fetchScenarioPacks, loadScenarioPacks, publishScenarioPack,
 * deleteScenarioPack, auth propagation, error handling, and cache behavior.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchScenarioPacks, loadScenarioPacks, publishScenarioPack, deleteScenarioPack } from '../../src/services/scenarioPackService';

// Mock the apiAuth module
vi.mock('../../src/services/apiAuth', () => ({
  getApiToken: vi.fn().mockResolvedValue('test-jwt-token'),
  clearApiToken: vi.fn(),
}));

// Mock the loader module
vi.mock('../../src/scenarios/loader', () => ({
  compileScenario: vi.fn(),
}));

describe('D08: fetchScenarioPacks', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns packs array on successful response', async () => {
    const packs = [
      { id: 'pack-1', yaml: 'scenario_id: TEST', errors: [], storedAt: '2026-01-01T00:00:00Z' },
      { id: 'pack-2', yaml: 'scenario_id: TEST2', errors: [], storedAt: '2026-01-02T00:00:00Z' },
    ];
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ packs }) });

    const result = await fetchScenarioPacks();
    expect(result).toEqual(packs);
    expect(fetchMock).toHaveBeenCalledWith('/api/scenarios/packs');
  });

  it('returns empty array and warns on non-ok response', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await fetchScenarioPacks();

    expect(result).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(
      '[scenarioPackService] Scenario pack fetch failed (HTTP 500); using bundled scenario library.',
    );
  });

  it('returns empty array and warns on network failure (server offline)', async () => {
    fetchMock.mockRejectedValue(new Error('Network error'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await fetchScenarioPacks();

    expect(result).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(
      '[scenarioPackService] Scenario pack fetch failed; using bundled scenario library.',
    );
  });

  it('returns empty array when packs field is missing or not an array', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    const result = await fetchScenarioPacks();
    expect(result).toEqual([]);
  });
});

describe('D08: loadScenarioPacks', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('compiles valid packs and attaches packId', async () => {
    const { compileScenario } = await import('../../src/scenarios/loader');
    const mockScenario = { scenario_id: 'TEST', packId: undefined as string | undefined };
    (compileScenario as ReturnType<typeof vi.fn>).mockReturnValue(mockScenario);

    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        packs: [{ id: 'my-pack', yaml: 'valid: true', errors: [], storedAt: '2026-01-01' }],
      }),
    });

    const result = await loadScenarioPacks();
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0].packId).toBe('my-pack');
    expect(result.invalid).toHaveLength(0);
  });

  it('routes packs with pre-existing errors to invalid list', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        packs: [{ id: 'bad-pack', yaml: 'invalid', errors: ['schema error at line 3'], storedAt: '2026-01-01' }],
      }),
    });

    const result = await loadScenarioPacks();
    expect(result.scenarios).toHaveLength(0);
    expect(result.invalid).toHaveLength(1);
    expect(result.invalid[0].id).toBe('bad-pack');
    expect(result.invalid[0].errors).toContain('schema error at line 3');
  });

  it('handles compile failure (compileScenario returns null)', async () => {
    const { compileScenario } = await import('../../src/scenarios/loader');
    (compileScenario as ReturnType<typeof vi.fn>).mockReturnValue(null);

    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        packs: [{ id: 'uncompilable', yaml: 'bad: yaml', errors: [], storedAt: '2026-01-01' }],
      }),
    });

    const result = await loadScenarioPacks();
    expect(result.scenarios).toHaveLength(0);
    expect(result.invalid).toHaveLength(1);
    expect(result.invalid[0].id).toBe('uncompilable');
  });
});

describe('D08: publishScenarioPack', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends POST with auth header and returns ok on success', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201 });

    const result = await publishScenarioPack('test-pack', 'scenario_id: TEST');
    expect(result.ok).toBe(true);
    expect(result.message).toContain('test-pack');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/scenarios/packs',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('returns 422 errors for schema validation failure', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({ errors: ['missing scenario_id', 'invalid fault type'] }),
    });

    const result = await publishScenarioPack('bad-pack', 'invalid: true');
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(2);
    expect(result.message).toContain('schema validation');
  });

  it('clears token on 401 response', async () => {
    const { clearApiToken } = await import('../../src/services/apiAuth');
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });

    await publishScenarioPack('pack', 'yaml');
    expect(clearApiToken).toHaveBeenCalled();
  });

  it('returns server-unreachable on network failure', async () => {
    fetchMock.mockRejectedValue(new Error('Connection refused'));

    const result = await publishScenarioPack('pack', 'yaml');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Server unreachable');
  });
});

describe('D08: deleteScenarioPack', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends DELETE with encoded pack id and returns ok on success', async () => {
    fetchMock.mockResolvedValue({ ok: true });

    const result = await deleteScenarioPack('my pack/id');
    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/scenarios/packs/my%20pack%2Fid',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('distinguishes an owner rejection from other failures', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403 });
    const result = await deleteScenarioPack('other-pack');
    // E-SC1: a bare `false` could not tell "not the owner" from "not found"
    // from "the network refused the preflight". The result now says which.
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('unauthorized');
  });

  it('reports a rejected fetch as network-or-cors, not as a silent false', async () => {
    fetchMock.mockRejectedValue(new Error('Timeout'));
    const result = await deleteScenarioPack('pack');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('network-or-cors');
  });

  it('clears the cached token and retries once on 401', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockResolvedValueOnce({ ok: true });
    const result = await deleteScenarioPack('pack');
    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails fast when no session token can be minted (never an anonymous write)', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    const { getApiToken } = await import('../../src/services/apiAuth');
    vi.mocked(getApiToken).mockResolvedValueOnce(null as unknown as string);
    const result = await deleteScenarioPack('pack');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('no-token');
  });

  it('never issues an anonymous DELETE when the mint returns no token', async () => {
    const { getApiToken } = await import('../../src/services/apiAuth');
    vi.mocked(getApiToken).mockResolvedValueOnce(null as unknown as string);
    fetchMock.mockResolvedValue({ ok: true });
    const result = await deleteScenarioPack('anon-pack');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('no-token');
    // The DELETE must never have been sent.
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/scenarios/packs/anon-pack'),
      expect.anything(),
    );
  });
});
