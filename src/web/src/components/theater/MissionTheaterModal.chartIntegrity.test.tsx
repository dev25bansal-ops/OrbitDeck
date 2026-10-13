/**
 * MISSION-COMP audit (chart + stamp integrity) — MissionTheaterModal.
 *
 * Same audit class as the debrief modal, on a separate recharts LineChart the mcc wave
 * never touched. The theater's `chartData` was built with `?? null`, which maps ABSENT
 * (undefined) channels to a gap but leaves a PRESENT NaN AS NaN (`NaN ?? null === NaN`) —
 * recharts would plot that sample as a spike. (The gateway's own JSON transport
 * sanitizes NaN→null, but this component's contract must hold for ANY source it renders.)
 *
 * The scrub readout, the chart XAxis tick, and the Tooltip label all format the sampled
 * `t` with a raw `Number(v).toFixed`; a non-finite `t` prints the malformed "T+NaN".
 *
 * (b) ZERO-data run (`mirrors.length === 0`): walked and found CLEAN — the "No mirror
 * samples recorded" branch replaces the chart entirely, so no chart/tick/readout can
 * render NaN. Pinned below against a plausible regression (a chart that mounts on an
 * empty mirror set).
 *
 * THE FIX. `finiteOrGap` (a present non-finite → null gap), and `fmtScrubSec`/
 * `fmtTPlusSec` (unsigned clamp + non-finite placeholder) — see the component.
 *
 * Method note: reuses the existing seams (fetch + socketService + the recharts stand-in
 * from MissionTheaterModal.load.test.tsx). The stand-in is extended to render each datum's
 * channel values (so a NaN sample is visible as the text "NaN" vs a gap as "null") and to
 * drive the REAL tick/tooltip formatters over the data (so the stamp assertions land on
 * rendered labels). The NaN mirror fixture rides on a fetch stub whose `.json()` returns
 * the raw object — a real gateway response would JSON-sanitize it, but this is the only
 * deterministic way to drive a PRESENT source NaN through the JSON-typed boundary and
 * prove the component's own contract.
 *
 * Gate policy (house rule): ZERO jest-dom matchers — plain DOM/string assertions, scoped
 * to the specific element (existence asserted before a negative text claim).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MissionTheaterModal } from './MissionTheaterModal';

const mocks = vi.hoisted(() => ({
  verifyJournalChain: vi.fn(),
  verifySignedJournal: vi.fn(),
}));

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: () => 'room-mc',
  getRoomScopedApiToken: async () => 'seat-token',
}));

vi.mock('@shared/missionJournal', () => ({
  verifyJournalChain: mocks.verifyJournalChain,
  verifySignedJournal: mocks.verifySignedJournal,
}));

// recharts stand-in: render each datum's channel values + drive the real formatters.
vi.mock('recharts', async () => {
  const React = await import('react');
  const Ctx = React.createContext<Record<string, unknown>[]>([]);
  const val = (v: unknown): string => (v === null ? 'null' : String(v));
  return {
    LineChart: ({ data, children }: { data?: Record<string, unknown>[]; children?: React.ReactNode }) => (
      <div data-testid="chart">
        <Ctx.Provider value={data ?? []}>
          <div data-testid="chart-values">
            {(data ?? []).map((r, i) => (
              <span key={i} data-testid="datum">{val(r.rw2CurrentAmps)}|{val(r.globalHealth)}|{val(r.socPct)}</span>
            ))}
          </div>
          {children}
        </Ctx.Provider>
      </div>
    ),
    XAxis: ({ dataKey, tickFormatter }: { dataKey?: string; tickFormatter?: (v: unknown) => string }) => {
      const data = React.useContext(Ctx);
      return (
        <div data-testid="xaxis">
          {data.map((r, i) => <span key={i}>{tickFormatter ? tickFormatter(r[dataKey ?? 't']) : String(r[dataKey ?? 't'])}</span>)}
        </div>
      );
    },
    Tooltip: ({ labelFormatter }: { labelFormatter?: (v: unknown) => string }) => {
      const data = React.useContext(Ctx);
      return (
        <div data-testid="tooltip-labels">
          {data.map((r, i) => <span key={i}>{labelFormatter ? labelFormatter(r.t) : String(r.t)}</span>)}
        </div>
      );
    },
    Line: ({ name }: { name?: string }) => <span data-testid="line">{name}</span>,
    YAxis: () => null,
    CartesianGrid: () => null,
    Legend: () => null,
    ReferenceLine: ({ label }: { label?: { value?: string } }) => <span data-testid={`marker-${label?.value ?? 'none'}`} />,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  };
});

const mirror = (t: number, channels: Record<string, number | null>, seq: number) => ({
  seq,
  t,
  wallClockMs: 1_000 + t * 1000,
  channels,
  alarms: 0,
});

const journal = (over: { mirrors?: unknown[]; events?: unknown[] } = {}) => ({
  roomId: 'room-mc',
  scenarioId: 'SCN-ADCS-01',
  spacecraftId: 'pixxel-firefly-01',
  startedAt: 1_000,
  lastActivityAt: 5_000,
  events: over.events ?? [],
  mirrors: over.mirrors ?? [
    mirror(0, { rw2CurrentAmps: 0.38, globalHealth: 96, socPct: 91 }, 1),
    mirror(1, { rw2CurrentAmps: 0.55, globalHealth: 95, socPct: 90 }, 2),
    mirror(2, { rw2CurrentAmps: 0.91, globalHealth: 94, socPct: 89 }, 3),
  ],
  chainHead: 'head',
  chainHeadSig: 'signature',
  chainHeadSigAlgorithm: 'RS256',
});

/**
 * A fetch that serves the JWKS and a journal whose `.json()` returns the RAW body —
 * `Response.json()` would JSON-sanitize a NaN, but this is the only deterministic way to
 * drive a PRESENT source NaN through the JSON-typed boundary and test the component
 * (not the transport) contract.
 */
const stubFetchRaw = (body: unknown) => {
  const jsonResponse = (b: unknown) =>
    new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  // A response whose `.json()` returns the RAW body: `Response.json()` would
  // JSON-sanitize a NaN, but the component (not the transport) is under test.
  const rawResponse = (b: unknown) => ({
    ok: true,
    status: 200,
    json: async () => b,
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/.well-known/jwks.json')) {
      return jsonResponse({ keys: [{ kty: 'RSA', n: 'modulus', e: 'AQAB', alg: 'RS256', use: 'sig' }] });
    }
    return rawResponse(body) as unknown as Response;
  });
};

const datumTexts = (): string[] =>
  Array.from(document.querySelectorAll('[data-testid="datum"]')).map((d) => d.textContent ?? '');

beforeEach(() => {
  mocks.verifyJournalChain.mockResolvedValue({ ok: true });
  mocks.verifySignedJournal.mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mocks.verifyJournalChain.mockReset();
  mocks.verifySignedJournal.mockReset();
});

const mountTheater = async () => {
  render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-mc" />);
  fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
  await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());
};

describe('MISSION-COMP (a) · a non-finite mirror sample is a gap, the scrub stamp is non-finite-safe', () => {
  it('hands a NaN channel to the chart as a GAP (null), not a spike', async () => {
    // Poison the MIDDLE sample's rw2 (a present NaN, not an absent key). Pre-fix
    // `NaN ?? null` === NaN, so the datum recharts received carried a NaN and the stand-in
    // renders it as the text "NaN" (a plotted spike). Post-fix `finiteOrGap` nulls it (gap).
    const j = journal({ mirrors: [
      mirror(0, { rw2CurrentAmps: 0.38, globalHealth: 96, socPct: 91 }, 1),
      mirror(1, { rw2CurrentAmps: Number.NaN, globalHealth: 95, socPct: 90 }, 2),
      mirror(2, { rw2CurrentAmps: 0.91, globalHealth: 94, socPct: 89 }, 3),
    ] });
    stubFetchRaw(j);
    await mountTheater();
    // Scrub to the last frame so all three samples are in the plotted window.
    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '2' } });

    const rows = datumTexts();
    expect(rows).toHaveLength(3);
    // Non-vacuous: a clean datum rendered its numbers.
    expect(rows[0]).toBe('0.38|96|91');
    // RED on revert: the poisoned row would read "NaN|95|90" (a spike); the fix nulls the
    // NaN channel (a gap) and the finite neighbours are untouched.
    expect(rows[1]).toBe('null|95|90');
    expect(rows[2]).toBe('0.91|94|89');
    expect(datumTexts().join(' ')).not.toContain('NaN');
    expect(datumTexts().join(' ')).toContain('null');
  });

  it('an absent channel key is also a gap (the ?? null case the component already handled)', async () => {
    // Anti-regression for the OTHER half of the contract: a key that is genuinely ABSENT
    // (undefined) — not a present NaN — must also read as a gap. Proves the fix did not
    // break the missing-value path it was built on top of.
    const j = journal({ mirrors: [
      mirror(0, { rw2CurrentAmps: 0.38, globalHealth: 96, socPct: 91 }, 1),
      mirror(1, { globalHealth: 95, socPct: 90 }, 2), // rw2CurrentAmps ABSENT
    ] });
    stubFetchRaw(j);
    await mountTheater();
    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '1' } });

    const rows = datumTexts();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe('0.38|96|91');
    expect(rows[1]).toBe('null|95|90');
    expect(rows.join(' ')).not.toContain('NaN');
  });

  it('a non-finite sampled t stamps the scrub readout, tick, and tooltip as a placeholder, not "T+NaN"', async () => {
    // A non-finite `t` on a mirror sample (the scrub readout, the XAxis tick, and the
    // Tooltip label all format it with a raw Number(v).toFixed). Pre-fix → "T+NaN".
    const j = journal({ mirrors: [
      mirror(0, { rw2CurrentAmps: 0.38, globalHealth: 96, socPct: 91 }, 1),
      { seq: 2, t: Number.NaN, wallClockMs: 2_000, channels: { rw2CurrentAmps: 0.55, globalHealth: 95, socPct: 90 }, alarms: 0 },
    ] });
    stubFetchRaw(j);
    const { container } = render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-mc" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());
    // Scrub to the NaN-t frame (index 1) so the readout formats that t.
    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '1' } });

    const xaxis = document.querySelector('[data-testid="xaxis"]');
    const tooltip = document.querySelector('[data-testid="tooltip-labels"]');
    expect(xaxis, 'x-axis rendered').toBeTruthy();
    expect(tooltip, 'tooltip rendered').toBeTruthy();
    // RED on revert: the tick/tooltip would contain the literal "T+NaN".
    expect(xaxis!.textContent).not.toContain('T+NaN');
    expect(tooltip!.textContent).not.toContain('T+NaN');
    // The scrub readout is the span that carries the "(n/total)" counter.
    const scrubReadout = Array.from(container.querySelectorAll('span'))
      .find((s) => (s.textContent ?? '').includes('/2'));
    expect(scrubReadout, 'scrub readout must render').toBeTruthy();
    expect(scrubReadout!.textContent).not.toContain('T+NaN');
    // Non-vacuity: a finite neighbour t still stamps normally ("T+0").
    expect(xaxis!.textContent).toContain('T+0');
    // The placeholder is present on the poisoned t.
    expect(xaxis!.textContent).toContain('T+—');
    expect(tooltip!.textContent).toContain('T+— s');
  });
});

describe('MISSION-COMP (b) · zero-data run (mirrors.length === 0)', () => {
  it('no mirror samples: the "No mirror samples" branch replaces the chart — no NaN tick', async () => {
    const j = journal({
      mirrors: [],
      events: [{ seq: 1, ts: 1_500, actor: 'host', role: 'instructor', kind: 'session' }],
    });
    stubFetchRaw(j);
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-mc" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() =>
      expect(document.body.textContent ?? '').toContain('No mirror samples recorded'));

    // The chart (and its ticks/tooltip) must NOT mount on an empty mirror set.
    expect(document.querySelector('[data-testid="chart"]')).toBeNull();
    expect(document.querySelector('[data-testid="xaxis"]')).toBeNull();
    expect(document.querySelector('[data-testid="tooltip-labels"]')).toBeNull();
    // And no NaN stamp anywhere on the panel.
    expect(document.body.textContent ?? '').not.toContain('NaN');
    // The event log is still there — the journal is the evidence, the mirror is a view.
    expect(document.body.textContent ?? '').toContain('Event journal (1)');
  });
});
