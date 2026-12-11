/**
 * WALL-CLOCK ORDERING hazard — Mission Theater must cut and anchor by SEQ,
 * never by wall time.
 *
 * The room journal's ordering authority is the gateway `seq` counter: the
 * verifier (missionJournal.ts) merges events + mirrors on `seq` and nothing
 * else. `ts` / `wallClockMs` are hashed payload fields with NO monotonicity
 * guarantee — a gateway clock step-back (NTP correction, manual set) makes
 * later entries carry SMALLER wall times than earlier ones. The modal used
 * to binary-search wall time at two sites, assuming monotonicity:
 *
 *   1. `eventsUpToNow` — upper-bound `ev.ts <= current.wallClockMs`. On a
 *      stepped-back clock the binary search over a non-monotonic `ts` array
 *      returns a wrong count: future-seq events appear early, and scrubbing
 *      forward can make already-shown markers DISAPPEAR.
 *   2. `anchorIndex` — binary search over mirrors' `wallClockMs` for the
 *      first sample >= `e.ts`. Same broken assumption ("time-ordered by
 *      construction"): after a step, the event marker lands at the wrong
 *      mission-time anchor even though the chain verifies fine.
 *
 * THE FIX. Both sites key on `seq`, which is monotonic in both arrays (one
 * shared per-room counter): "up to now" = events with `seq <= current.seq`
 * (a true prefix), and an event's anchor = the `t` of the first mirror with
 * `seq >= event.seq` (clamped to first/last sample outside the window).
 * Wall time remains display-only (the event log's clock stamp).
 *
 * Fixture: a journal whose gateway clock steps back 1600 ms between seq 6
 * and seq 7. Mission time `t` (host-reported) keeps increasing — only the
 * WALL readings go backwards, exactly as a real clock step produces. The
 * mono-clock control at the bottom proves these pins discriminate the
 * hazard rather than a broken harness: they pass pre-fix on a monotonic
 * fixture and fail pre-fix only where the step breaks wall ordering.
 *
 * Verifier is mocked ok:true (chartIntegrity pattern) — verification is not
 * under test here; scrub gating and marker anchoring are, via the REAL
 * component over a fetch stub. The recharts stand-in renders each
 * ReferenceLine's kind label and x anchor as data attributes.
 *
 * Gate policy (house rule): ZERO jest-dom matchers — plain DOM/string
 * assertions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MissionTheaterModal } from './MissionTheaterModal';

const mocks = vi.hoisted(() => ({
  verifyJournalChain: vi.fn(),
  verifySignedJournal: vi.fn(),
}));

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: () => 'room-seq',
  getRoomScopedApiToken: async () => 'seat-token',
}));

vi.mock('@shared/missionJournal', () => ({
  verifyJournalChain: mocks.verifyJournalChain,
  verifySignedJournal: mocks.verifySignedJournal,
}));

// recharts stand-in: ReferenceLine exposes its kind label + x anchor so the
// pin can assert WHERE each marker landed, not just that it rendered.
vi.mock('recharts', () => ({
  LineChart: ({ children }: { children?: React.ReactNode }) => <div data-testid="chart">{children}</div>,
  Line: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  Legend: () => null,
  ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  ReferenceLine: ({ label, x }: { label?: { value?: string }; x?: number }) => (
    <span data-testid="marker" data-kind={label?.value ?? 'none'} data-x={String(x)} />
  ),
}));

type Ev = { seq: number; ts: number; kind: string; faultType?: string; commandName?: string };
const ev = (seq: number, ts: number, kind: Ev['kind'], extra: Partial<Ev> = {}): Ev => ({
  seq, ts, kind, ...extra,
});

const mirror = (seq: number, t: number, wallClockMs: number) => ({
  seq,
  t,
  wallClockMs,
  channels: { rw2CurrentAmps: 0.5, globalHealth: 95, socPct: 90 },
  alarms: 0,
});

/**
 * Stepped-back clock. Seq order is the append order; wall readings step
 * BACK by 1600 ms after seq 6 (mirror seq8 wallClockMs 1500 < seq6's 3000),
 * so event seq7 (ts 1400) and seq9 (ts 1700) both read EARLIER than events
 * the gateway accepted before them.
 */
const steppedJournal = () => ({
  roomId: 'room-seq',
  scenarioId: 'SCN-ADCS-01',
  spacecraftId: 'pixxel-firefly-01',
  startedAt: 900,
  lastActivityAt: 1_700,
  events: [
    ev(1, 900, 'session'),
    ev(3, 1_900, 'inject', { faultType: 'RW2_BEARING_DEGRADATION' }),
    ev(5, 2_400, 'clear'),
    ev(7, 1_400, 'inject', { faultType: 'RW4_BEARING_DEGRADATION' }),
    ev(9, 1_700, 'command', { commandName: 'ADCS_SWITCH_WHEEL_SPARE' }),
  ],
  mirrors: [
    mirror(2, 0, 1_000),
    mirror(4, 1, 2_000),
    mirror(6, 2, 3_000),
    mirror(8, 3, 1_500), // ← clock stepped back: later seq, smaller wall time
  ],
  chainHead: 'head',
  chainHeadSig: 'signature',
  chainHeadSigAlgorithm: 'RS256',
});

/** Same shape, monotonic wall clock — the control that must not change. */
const monoJournal = () => ({
  roomId: 'room-seq',
  scenarioId: 'SCN-ADCS-01',
  spacecraftId: 'pixxel-firefly-01',
  startedAt: 900,
  lastActivityAt: 4_000,
  events: [
    ev(1, 900, 'session'),
    ev(3, 1_900, 'inject', { faultType: 'RW2_BEARING_DEGRADATION' }),
    ev(5, 2_400, 'clear'),
  ],
  mirrors: [
    mirror(2, 0, 1_000),
    mirror(4, 1, 2_000),
    mirror(6, 2, 3_000),
    mirror(8, 3, 4_000),
  ],
  chainHead: 'head',
  chainHeadSig: 'signature',
  chainHeadSigAlgorithm: 'RS256',
});

const stubFetch = (body: unknown) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/.well-known/jwks.json')) {
      return new Response(
        JSON.stringify({ keys: [{ kty: 'RSA', n: 'modulus', e: 'AQAB', alg: 'RS256', use: 'sig' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
};

/** Rendered markers as `kind@x` strings, in chart (seq) order. */
const markers = (): string[] =>
  Array.from(document.querySelectorAll('[data-testid="marker"]')).map(
    (m) => `${m.getAttribute('data-kind')}@${m.getAttribute('data-x')}`,
  );

const scrubTo = (frame: number) =>
  fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: String(frame) } });

const mountTheater = async () => {
  render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-seq" />);
  fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
  await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());
};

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

describe('stepped-back gateway clock · "up to now" is the seq prefix', () => {
  it('(a) scrubbing to a pre-step mirror shows exactly the events with seq <= that mirror — no future-seq event leaks in', async () => {
    stubFetch(steppedJournal());
    await mountTheater();

    // Frame 2 = mirror seq6 (wallClockMs 3000). Events with seq <= 6 are
    // seq1/3/5. The wall-time cut `ts <= 3000` ALSO admits seq7 (ts 1400)
    // and seq9 (ts 1700) — both accepted AFTER this mirror was sampled.
    scrubTo(2);
    expect(markers()).toEqual(['session@0', 'inject@1', 'clear@2']);
  });

  it('(a) scrubbing past the step keeps every seq-prefix event — markers never vanish while scrubbing forward', async () => {
    stubFetch(steppedJournal());
    await mountTheater();

    // Frame 3 = mirror seq8, whose wallClockMs STEPPED BACK to 1500. The
    // wall-time cut `ts <= 1500` drops seq3/5/7 here (they were visible a
    // frame earlier) — markers disappearing while scrubbing FORWARD. The
    // seq cut `seq <= 8` keeps seq1/3/5/7 and still excludes seq9.
    scrubTo(3);
    expect(markers()).toEqual(['session@0', 'inject@1', 'clear@2', 'inject@3']);
    expect(markers()).not.toContain('command@1');

    // Scrubbing back and forth across the step is monotonic in seq space:
    // the pre-step frame again shows exactly its own prefix.
    scrubTo(2);
    expect(markers()).toEqual(['session@0', 'inject@1', 'clear@2']);
    scrubTo(3);
    expect(markers()).toEqual(['session@0', 'inject@1', 'clear@2', 'inject@3']);
  });
});

describe('stepped-back gateway clock · marker anchors follow seq, not wall time', () => {
  it('(b) an event appended after the step anchors at the first mirror with seq >= its own', async () => {
    stubFetch(steppedJournal());
    await mountTheater();
    scrubTo(3);

    // Event seq7 (ts 1400, accepted after the step) first becomes visible
    // at mirror seq8 → anchor x = that mirror's mission t (3). The
    // wall-time search over [1000, 2000, 3000, 1500] lands on mirror seq4
    // (t=1) instead — a valid chain with the marker in the wrong place.
    // The full list also pins the pre-step anchors: seq3 → mirror seq4
    // (t=1), seq5 → mirror seq6 (t=2), session seq1 → clamped to the
    // first sample (t=0).
    expect(markers()).toEqual(['session@0', 'inject@1', 'clear@2', 'inject@3']);
    expect(markers()[3]).toBe('inject@3');
  });
});

describe('mono-clock control · seq gating reproduces the previous behaviour', () => {
  it('(c) on a monotonic journal every frame shows the same markers the wall-time cut showed', async () => {
    stubFetch(monoJournal());
    await mountTheater();

    // Frame 0 (mirror seq2): only the session event (seq1) has happened.
    expect(markers()).toEqual(['session@0']);
    scrubTo(1);
    expect(markers()).toEqual(['session@0', 'inject@1']);
    scrubTo(2);
    expect(markers()).toEqual(['session@0', 'inject@1', 'clear@2']);
    scrubTo(3);
    expect(markers()).toEqual(['session@0', 'inject@1', 'clear@2']);
  });
});
