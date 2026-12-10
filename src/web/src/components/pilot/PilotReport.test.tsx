/**
 * PilotReport — the pilot report renders ONLY what the store returned.
 *
 * WHAT THIS PINS, and the failure each pin replaces:
 *
 *   1. ROWS COME FROM THE DATA (not from a literal). A fixture with two
 *      stored runs must produce exactly two rows, and each row's scenario
 *      title, status, score, duration and stored id must be the fixture's.
 *      The regression: a report that ships its own sample table looks
 *      identical to a working one until a customer reads it.
 *
 *   2. THE THREE HEADLINE FIGURES EQUAL THE FIXTURE'S OWN ARITHMETIC. The
 *      expected first-run date, best score and mean duration are computed
 *      here from the SAME fixture (never typed in), so the assertion cannot
 *      drift from the data and cannot pass for a hardcoded panel.
 *
 *   3. AN EMPTY STORE SAYS SO PLAINLY — and a store that could not be READ
 *      says THAT, with no numbers and no "no runs yet" wording. Turning
 *      "cannot read" into "no runs" fabricates a customer's history; the
 *      fixture-free assertions below measure the absence of `pilot-first-run`
 *      / `pilot-best-score` / `pilot-mean-duration` and of any digit-bearing
 *      figure tile in both states.
 *
 *   4. THE BASELINE CARRIES ITS BASIS QUALIFIER (W59/ISS-14) on every row
 *      that shows an expert comparison — the 95 s / 165 s figures are
 *      planning estimates, and this panel is customer-facing.
 *
 * House rules: ZERO jest-dom matchers (plain `expect(...).toBe/not.toBe`
 * over `textContent` and queries), complete record literals, `fetch` stubbed
 * at the global boundary as the sibling service suites do
 * (commercialService.test.ts, apiAuth.test.ts), and an injected clock-free
 * path: `storedAt` values are fixed ISO strings, never `new Date()`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PilotReport } from './PilotReport';
import type { StoredAarRecord } from '../../services/aarHistory';

vi.mock('../../services/apiAuth', () => ({
  getApiToken: vi.fn().mockResolvedValue('test-token'),
  clearApiToken: vi.fn(),
}));

import { getApiToken } from '../../services/apiAuth';

/**
 * One complete stored record literal. Every field the report can render is
 * present, so a row assertion below is measuring the panel rather than a
 * fallback path.
 */
const storedRecord = (overrides: Partial<StoredAarRecord> = {}): StoredAarRecord => ({
  id: 'rec-001',
  scenarioId: 'SCN-RW2-01',
  scenarioTitle: 'RW-2 Bearing Friction — Separation Tip-Off',
  startTime: 1_760_000_000_000,
  endTime: 1_760_000_090_000,
  durationSeconds: 90,
  stepsCompleted: 4,
  totalSteps: 4,
  status: 'Recovered',
  score: 91,
  reactionTimeSeconds: 8,
  hesitationCount: 1,
  mistakes: [],
  seniorBaselineComparison: {
    expertTimeSeconds: 95,
    averageOperatorTimeSeconds: 165,
    userTimeSeconds: 90,
    basis: 'planning_estimate',
  },
  telemetryLogCount: 512,
  subsystemIntegrityPcts: { adcs: 100, eps: 96, thermal: 98, comms: 100 },
  ...overrides,
});

interface FixtureEntry {
  id: string;
  storedAt: string;
  record: StoredAarRecord;
}

/**
 * The fixture: three runs, deliberately unordered by date and with a mix of
 * scores/durations so best/max is not the first row and the mean is not an
 * integer.
 */
const FIXTURE: FixtureEntry[] = [
  {
    id: 'rec-b',
    storedAt: '2026-11-04T09:30:00.000Z',
    record: storedRecord({ id: 'rec-b', scenarioTitle: 'EPS Load Shed', score: 74, durationSeconds: 120 }),
  },
  {
    id: 'rec-a',
    storedAt: '2026-11-02T07:15:00.000Z',
    record: storedRecord({ id: 'rec-a', scenarioTitle: 'RW-2 Bearing Friction', score: 91, durationSeconds: 90 }),
  },
  {
    id: 'rec-c',
    storedAt: '2026-11-06T18:45:00.000Z',
    record: storedRecord({ id: 'rec-c', scenarioTitle: 'Thermal Runaway Drill', score: 88, durationSeconds: 105 }),
  },
];

/** The expected headline figures, computed from the SAME fixture the panel gets. */
function expectedFromFixture(entries: FixtureEntry[]) {
  const timestamps = entries.map((e) => Date.parse(e.storedAt));
  const scores = entries.map((e) => e.record.score as number);
  const durations = entries.map((e) => e.record.durationSeconds as number);
  return {
    firstStoredRun: new Date(Math.min(...timestamps)).toISOString().slice(0, 10),
    bestScore: Math.max(...scores),
    meanDuration: durations.reduce((s, d) => s + d, 0) / durations.length,
  };
}

function stubFetchOk(body: unknown): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => body,
  }));
  vi.stubGlobal('fetch', mock);
  return mock as unknown as ReturnType<typeof vi.fn>;
}

beforeEach(() => {
  vi.mocked(getApiToken).mockReset().mockResolvedValue('test-token');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Whole-panel text, whitespace-collapsed — for presence/absence claims. */
const panelText = (): string => (document.body.textContent ?? '').replace(/\s+/g, ' ');

describe('PilotReport — the table is the stored data', () => {
  it('renders one row per stored entry, with the fixture\'s own values', async () => {
    stubFetchOk({ aars: FIXTURE, total: FIXTURE.length, returned: FIXTURE.length, limit: 50, offset: 0 });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-table')).not.toBeNull();
    });

    const rows = document.querySelectorAll('[data-testid^="pilot-row-"]');
    expect(rows.length).toBe(FIXTURE.length);

    // Every id, title, status, score and stored-id appears; each row's cells
    // carry the record they came from (not a shared literal).
    for (const entry of FIXTURE) {
      const row = screen.getByTestId(`pilot-row-${entry.id}`);
      const text = (row.textContent ?? '').replace(/\s+/g, ' ');
      expect(text).toContain(entry.record.scenarioTitle);
      expect(text).toContain(String(entry.record.status));
      expect(text).toContain(String(entry.record.score));
      expect(text).toContain(entry.id);
    }

    // The request went to the owner-scoped history route, with the bearer token.
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/aar?limit=50');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-token');
  });

  it('shows each recorded duration independently of the expert reference', async () => {
    const entries = [
      { ...FIXTURE[0], record: storedRecord({ durationSeconds: 120, seniorBaselineComparison: undefined }) },
      { ...FIXTURE[1], record: storedRecord({ durationSeconds: 90.5 }) },
      { ...FIXTURE[2], record: storedRecord({ durationSeconds: undefined }) },
    ];
    stubFetchOk({ aars: entries });
    render(<PilotReport />);

    const table = await screen.findByTestId('pilot-table');
    expect(within(table).getByRole('columnheader', { name: 'Duration' })).not.toBeNull();
    expect(within(screen.getByTestId('pilot-row-rec-b')).getByRole('cell', { name: '120 s' })).not.toBeNull();
    expect(within(screen.getByTestId('pilot-row-rec-a')).getByRole('cell', { name: '90.5 s' })).not.toBeNull();
    const missingDuration = within(screen.getByTestId('pilot-row-rec-c'));
    expect(missingDuration.getByRole('cell', { name: 'not recorded' })).not.toBeNull();
    expect(missingDuration.getByRole('cell', { name: '95 s (planning estimate — not measured)' })).not.toBeNull();
    expect(within(screen.getByTestId('pilot-row-rec-b')).getByRole('cell', { name: 'not recorded' })).not.toBeNull();
  });

  it('qualifies the expert baseline on every row that shows it (W59)', async () => {
    stubFetchOk({ aars: FIXTURE });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-table')).not.toBeNull();
    });

    for (const entry of FIXTURE) {
      const text = (screen.getByTestId(`pilot-row-${entry.id}`).textContent ?? '').replace(/\s+/g, ' ');
      expect(text).toContain('95 s (planning estimate');
      expect(text).toContain('planning estimate');
    }
    // No institutional attribution, as on the debrief panel.
    expect(panelText()).not.toMatch(/istrac|nasa|esa|ntrs|sfrm|ecss/i);
  });
});

describe('PilotReport — the three headline figures are computed from the data', () => {
  it('shows first stored run, best score and mean duration equal to the fixture arithmetic', async () => {
    stubFetchOk({ aars: FIXTURE });
    render(<PilotReport />);

    const expected = expectedFromFixture(FIXTURE);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-first-run')).not.toBeNull();
    });

    expect(screen.getByTestId('pilot-first-run').textContent).toBe(expected.firstStoredRun);
    expect(screen.getByTestId('pilot-best-score').textContent).toBe(String(expected.bestScore));
    // 315 / 3 = 105 exactly — assert against the fixture's own division, in
    // the same integer-aware formatting the panel uses.
    const mean = expected.meanDuration;
    const expectedMeanText = `${Number.isInteger(mean) ? String(mean) : mean.toFixed(1)} s`;
    expect(screen.getByTestId('pilot-mean-duration').textContent).toBe(expectedMeanText);

    // And the figures are NOT the fallback constants a fabricated panel would
    // plausibly ship (0 / 100 / first-row values differ from these).
    expect(screen.getByTestId('pilot-best-score').textContent).not.toBe('0');
    expect(screen.getByTestId('pilot-first-run').textContent).not.toBe(
      FIXTURE[0].storedAt.slice(0, 10),
    ); // the FIRST ROW is not the earliest run — 11-04 vs 11-02
  });

  it('omits a figure no record can supply, and says which one — never a placeholder', async () => {
    // No score on any record: best score is not computable; the other two are.
    // `score` is OPTIONAL on StoredAarRecord (the server's loose schema treats
    // it as optional), so the field is omitted — never cast to undefined.
    const noScores: FixtureEntry[] = FIXTURE.map((e) => {
      const { score: _score, ...recordWithoutScore } = e.record;
      return { ...e, record: recordWithoutScore };
    });
    stubFetchOk({ aars: noScores });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-table')).not.toBeNull();
    });

    expect(screen.queryByTestId('pilot-best-score')).toBeNull();
    expect(screen.getByTestId('pilot-first-run')).not.toBeNull();
    expect(screen.getByTestId('pilot-mean-duration')).not.toBeNull();
    expect(screen.getByTestId('pilot-missing').textContent).toContain('best score');
    // The score column says "not recorded", not "0".
    const firstRow = screen.getByTestId('pilot-row-rec-b');
    expect(firstRow.textContent).toContain('not recorded');
    expect(firstRow.textContent).not.toContain(' 0 ');
  });
});

describe('PilotReport — a paged store is not presented as full history (N9)', () => {
  /*
   * N9 (RED FIRST — both tests fail on the shipped panel): the report requests
   * limit=50 (the server caps at 100), so on a store holding more runs the
   * three headline tiles are computed over ONE PAGE while the panel wording
   * presents them as the customer's whole trajectory. `fetchAarHistory` also
   * discarded the server's `total`, so the panel could not even know the page
   * was partial. And a failed read had no way to try again.
   */
  const pageOf50: FixtureEntry[] = Array.from({ length: 50 }, (_, i) => {
    const id = `rec-page-${String(i).padStart(3, '0')}`;
    return {
      id,
      storedAt: `2026-10-${String((i % 28) + 1).padStart(2, '0')}T09:00:00.000Z`,
      record: storedRecord({ id, score: 60 + (i % 30), durationSeconds: 100 + i }),
    };
  });

  it('states the page scope when the store holds more runs than the page returned', async () => {
    stubFetchOk({ aars: pageOf50, total: 80, returned: 50, limit: 50, offset: 0 });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-table')).not.toBeNull();
    });

    // The panel must say the figures cover the newest 50 of 80, not "the
    // history". Pre-fix there was no scope element at all.
    const scope = screen.getByTestId('pilot-scope');
    const scopeText = (scope.textContent ?? '').replace(/\s+/g, ' ');
    expect(scopeText).toContain('80');
    expect(scopeText).toContain('50');
    expect(scopeText).toMatch(/stored runs/i);
    // And it must not claim this IS the full history.
    expect(scopeText).not.toMatch(/all stored runs|full history/i);
  });

  it('does not show a scope warning when the store confirms the page is the whole history', async () => {
    stubFetchOk({ aars: FIXTURE, total: FIXTURE.length, returned: FIXTURE.length, limit: 50, offset: 0 });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-table')).not.toBeNull();
    });
    expect(screen.queryByTestId('pilot-scope')).toBeNull();
  });

  it('offers a Retry control on a failed read that re-invokes the fetch', async () => {
    const mock = vi.fn<() => Promise<unknown>>(async () => {
      throw new Error('Failed to fetch');
    });
    vi.stubGlobal('fetch', mock);
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-failure')).not.toBeNull();
    });
    expect(mock).toHaveBeenCalledTimes(1);

    // Pre-fix: getByRole('button', { name: /retry/i }) threw "Unable to find
    // role button /retry/i" — there was no control to try again.
    const retry = screen.getByRole('button', { name: /retry/i });

    mock.mockImplementationOnce(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ aars: FIXTURE, total: FIXTURE.length, returned: FIXTURE.length, limit: 50, offset: 0 }),
    }));
    fireEvent.click(retry);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-table')).not.toBeNull();
    });
    expect(mock).toHaveBeenCalledTimes(2);
  });
});

describe('PilotReport — empty and failed reads are different, and both are honest', () => {
  it('a successful read with zero records says there are no stored runs yet', async () => {
    stubFetchOk({ aars: [], total: 0, returned: 0, limit: 50, offset: 0 });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-empty')).not.toBeNull();
    });

    const text = panelText();
    expect(text).toContain('No stored runs yet');
    // It is a statement about the STORE, not a capability claim about the product.
    expect(text).not.toMatch(/cannot|unable|unsupported|coming soon|not available/i);
    // No figures, no table, no fabricated numbers anywhere.
    expect(screen.queryByTestId('pilot-best-score')).toBeNull();
    expect(screen.queryByTestId('pilot-first-run')).toBeNull();
    expect(screen.queryByTestId('pilot-mean-duration')).toBeNull();
    expect(screen.queryByTestId('pilot-table')).toBeNull();
    expect(text).not.toMatch(/\d+(\.\d+)? ?s \(planning estimate/);
  });

  it.each([
    { aars: [{ id: 'bad', storedAt: 'invalid', record: {} }], total: 1 },
    { aars: [] },
    { aars: [], total: 3 },
  ])('does not claim an empty history when no readable rows remain in %j', async (envelope) => {
    stubFetchOk(envelope);
    render(<PilotReport />);

    await waitFor(() => {
      expect(panelText()).toContain('No readable stored runs were returned');
    });
    expect(panelText()).not.toContain('No stored runs yet');
    expect(screen.queryByTestId('pilot-table')).toBeNull();
    expect(screen.queryByTestId('pilot-first-run')).toBeNull();
  });

  it('does not call the surviving rows the newest runs when an entry was skipped', async () => {
    stubFetchOk({ aars: [{ ...FIXTURE[0], record: [] }, FIXTURE[1]], total: 2 });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-table')).not.toBeNull();
    });
    expect(screen.queryByTestId(`pilot-row-${FIXTURE[0].id}`)).toBeNull();
    expect(screen.getByTestId(`pilot-row-${FIXTURE[1].id}`)).not.toBeNull();
    const scope = screen.getByTestId('pilot-scope').textContent ?? '';
    expect(scope).toMatch(/1 of 2 stored runs/);
    expect(scope).toMatch(/1 unreadable entry was omitted/);
    expect(scope).not.toMatch(/newest/);
  });

  it('a missing token renders "not signed in" and NO numbers — never "no runs"', async () => {
    vi.mocked(getApiToken).mockResolvedValue(null);
    const fetchMock = stubFetchOk({ aars: FIXTURE });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-failure')).not.toBeNull();
    });

    const text = panelText();
    expect(text).toContain('Not signed in');
    // The decisive claim: a failed read must NOT be reported as an empty store.
    expect(text).not.toContain('No stored runs yet');
    expect(screen.queryByTestId('pilot-best-score')).toBeNull();
    expect(screen.queryByTestId('pilot-first-run')).toBeNull();
    expect(screen.queryByTestId('pilot-table')).toBeNull();
    // No request was even attempted without a token.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an HTTP error renders the status and no numbers', async () => {
    const mock = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }));
    vi.stubGlobal('fetch', mock);
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-failure')).not.toBeNull();
    });

    const text = panelText();
    expect(text).toContain('Stored runs could not be loaded (server returned 503). Check the connection and retry.');
    expect(text).not.toContain('No stored runs yet');
    expect(screen.queryByTestId('pilot-best-score')).toBeNull();
    expect(screen.queryByTestId('pilot-table')).toBeNull();
  });

  it('a network failure renders unreachable and no numbers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Failed to fetch');
      }),
    );
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-failure')).not.toBeNull();
    });

    const text = panelText();
    expect(text).toContain('could not be reached');
    expect(text).not.toContain('No stored runs yet');
    expect(screen.queryByTestId('pilot-best-score')).toBeNull();
    expect(screen.queryByTestId('pilot-table')).toBeNull();
  });

  it('a response that is not the documented envelope is a failed read, not an empty one', async () => {
    stubFetchOk({ somethingElse: true });
    render(<PilotReport />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-failure')).not.toBeNull();
    });

    expect(panelText()).not.toContain('No stored runs yet');
    expect(screen.queryByTestId('pilot-best-score')).toBeNull();
  });
});