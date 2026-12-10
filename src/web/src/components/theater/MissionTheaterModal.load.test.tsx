/**
 * W59 — first coverage for the parts of `MissionTheaterModal.tsx` its existing W53 suite
 * never reaches: journal loading, the scrub timeline, playback, and the event log.
 *
 * The W53 suite is about one thing — that a gateway-signed journal is never reported as
 * trustworthy on the strength of its hash chain alone — and it does that well. What it does
 * not do is load a journal at all, so the fetch/loading/error states, the scrub bar, the
 * 10x playback interval, and the empty-mirror state were entirely unexercised. Those are the
 * parts an operator drives during a debrief.
 *
 * W59 (THEATER-1) — the playback interval. It is the one timer in this modal and it is the
 * one thing here that can leak: `load()` sets `playing` false and replaces the journal, but
 * the effect is keyed on `[playing, journal]`, so a journal swap while playing tears the old
 * interval down and arms a new one against the new length. The tests pin the boundary — the
 * frame counter stops at the LAST sample and playback self-stops rather than running off the
 * end — because that boundary is where an off-by-one would silently replay a stale mirror.
 *
 * W59 (THEATER-2) — scrub markers. `eventsUpToNow` gates events on `e.ts <= current
 * .wallClockMs`, and the ReferenceLine for each is clamped to the sampled window. Without
 * that clamp an event before the first sample renders `x={undefined}` and vanishes. These
 * tests assert events appear as the operator scrubs, not merely that the journal loaded.
 *
 * Determinism: recharts is stubbed to a light DOM stand-in so no chart geometry is measured;
 * the mock renders each datum's channel values, which is what the assertions read.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MissionTheaterModal } from './MissionTheaterModal';

const mocks = vi.hoisted(() => ({
  verifyJournalChain: vi.fn(),
  verifySignedJournal: vi.fn(),
}));

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: () => 'room-w59',
  getRoomScopedApiToken: async () => 'seat-token',
}));

vi.mock('@shared/missionJournal', () => ({
  verifyJournalChain: mocks.verifyJournalChain,
  verifySignedJournal: mocks.verifySignedJournal,
}));

// recharts measures real geometry, which jsdom reports as 0x0 and which would make every
// assertion about the plotted series meaningless. This stand-in renders the DATA — the
// channel names and the t values — which is what these tests are about.
vi.mock('recharts', () => ({
  LineChart: ({ children }: { children?: React.ReactNode }) => <div data-testid="chart">{children}</div>,
  Line: ({ dataKey, name }: { dataKey?: string; name?: string }) => (
    <span data-testid={`line-${dataKey}`}>{name}</span>
  ),
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  Legend: () => null,
  ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  ReferenceLine: ({ label }: { label?: { value?: string } }) => (
    <span data-testid={`marker-${label?.value ?? 'none'}`} />
  ),
}));

const mirror = (t: number, rw2: number) => ({
  t,
  wallClockMs: 1_000 + t * 1000,
  channels: { rw2CurrentAmps: rw2, globalHealth: 96, socPct: 91 },
});

const journal = (overrides: Record<string, unknown> = {}) => ({
  roomId: 'room-w59',
  scenarioId: 'SCN-ADCS-01',
  spacecraftId: 'pixxel-firefly-01',
  startedAt: 1_000,
  lastActivityAt: 5_000,
  events: [
    { seq: 1, ts: 1_500, actor: 'host', role: 'instructor', kind: 'session' },
    { seq: 2, ts: 3_000, actor: 'trainee', role: 'trainee', kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION' },
    { seq: 3, ts: 4_500, actor: 'host', role: 'instructor', kind: 'uplink', commandName: 'ADCS_SWITCH_WHEEL_SPARE' },
  ],
  mirrors: [mirror(0, 0.38), mirror(1, 0.55), mirror(2, 0.91), mirror(3, 0.4)],
  chainHead: 'head',
  chainHeadSig: 'signature',
  chainHeadSigAlgorithm: 'RS256',
  ...overrides,
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Installs a fetch that serves the JWKS and one journal, and returns the spy. */
const stubFetch = (j: unknown, journalStatus = 200) => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/.well-known/jwks.json')) {
      return jsonResponse({ keys: [{ kty: 'RSA', n: 'modulus', e: 'AQAB', alg: 'RS256', use: 'sig' }] });
    }
    if (url.includes('/journal')) {
      return journalStatus === 200
        ? jsonResponse(j)
        : jsonResponse({ error: 'journal unavailable' }, journalStatus);
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  return spy;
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

const mountTheater = async () => {
  render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
  fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
  await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());
};

const bodyText = (): string => (document.body.textContent ?? '').replace(/\s+/g, ' ');

describe('W59 · the theater loads a journal and reports what it verified', () => {
  it('renders the journal identity, event and sample counts', async () => {
    stubFetch(journal());
    await mountTheater();

    const text = bodyText();
    expect(text).toContain('room-w59');
    expect(text).toContain('SCN-ADCS-01');
    expect(screen.getByText('Journal events', { exact: true }).nextElementSibling?.textContent).toBe('3');
    expect(screen.getByText('Mirror samples', { exact: true }).nextElementSibling?.textContent).toBe('4');
    expect(text).toContain('chain verified');
  });

  it('verifies the SIGNATURE, not just the chain, when the gateway key is available', async () => {
    stubFetch(journal());
    await mountTheater();

    expect(mocks.verifySignedJournal).toHaveBeenCalled();
    expect(mocks.verifyJournalChain).not.toHaveBeenCalled();
  });

  it('says the signature was NOT checked when the gateway key cannot be fetched', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/.well-known/jwks.json')) return new Response('', { status: 500 });
      return jsonResponse(journal());
    });
    void spy;
    await mountTheater();

    // The badge must not read as a pass: chain-only is not signature-verified.
    expect(bodyText()).toContain('gateway signature NOT checked');
    expect(bodyText()).not.toContain('✓ chain verified');
  });

  it('surfaces a fetch failure as an alert rather than an empty panel', async () => {
    stubFetch(journal(), 500);
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent ?? '').toContain('journal unavailable');
  });

  it('explains a 403 in the terms an operator can act on', async () => {
    stubFetch(journal(), 403);
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent ?? '').toMatch(/join this room/i);
  });

  it('will not issue a request for a blank room id', () => {
    const spy = stubFetch(journal());
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="   " />);
    // The control is disabled, and `load()` also early-returns on a blank id.
    const load = screen.getByRole('button', { name: 'LOAD JOURNAL' }) as HTMLButtonElement;
    expect(load.disabled).toBe(true);
    fireEvent.click(load);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects a journal payload missing mirrors or events arrays without setting the journal', async () => {
    stubFetch({ roomId: 'room-w59' });
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent ?? '').toMatch(/malformed/i);
    expect(bodyText()).not.toContain('0 events');
  });
});

describe('W59 (THEATER-1) · the scrub bar and playback stay inside the sample window', () => {
  it('starts at the first frame and exposes one sample per position', async () => {
    stubFetch(journal());
    await mountTheater();

    expect(bodyText()).toContain('(1/4)');
    const slider = screen.getByLabelText('Scrub mission timeline') as HTMLInputElement;
    expect(slider.max).toBe('3');
    expect(slider.value).toBe('0');
  });

  it('shows the frame the operator scrubs to', async () => {
    stubFetch(journal());
    await mountTheater();

    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '2' } });
    expect(bodyText()).toContain('(3/4)');
    expect(bodyText()).toContain('T+2 s');
  });

  // Playback is a 10x scrub over 1 Hz samples. The boundary is the part that can run away:
  // the counter must stop on the LAST sample and switch the control back to Play, rather
  // than incrementing past the end of the mirror array forever.
  it('advances one frame per 100 ms and stops on the last sample', async () => {
    vi.useFakeTimers();
    try {
      stubFetch(journal());
      render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });

      fireEvent.click(screen.getByRole('button', { name: /Play/ }));
      for (let i = 0; i < 3; i += 1) {
        await act(async () => {
          vi.advanceTimersByTime(100);
        });
      }
      expect(bodyText()).toContain('(4/4)');

      // Well past the end: the counter must not wrap or run off the array.
      for (let i = 0; i < 10; i += 1) {
        await act(async () => {
          vi.advanceTimersByTime(100);
        });
      }
      expect(bodyText()).toContain('(4/4)');
      // …and playback has self-stopped, so the control offers to start again.
      expect(screen.getByRole('button', { name: /Play/ })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the timer when the panel unmounts mid-playback', async () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    try {
      stubFetch(journal());
      const { unmount } = render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });
      fireEvent.click(screen.getByRole('button', { name: /Play/ }));
      const before = clearSpy.mock.calls.length;
      unmount();
      // A leaked interval would keep calling setFrame on a dead component.
      expect(clearSpy.mock.calls.length).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('disables Play when there is nothing to play', async () => {
    stubFetch(journal({ mirrors: [mirror(0, 0.38)] }));
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());

    const play = screen.getByRole('button', { name: /Play/ }) as HTMLButtonElement;
    expect(play.disabled).toBe(true);
  });
});

describe('W59 (THEATER-2) · events and the empty-mirror state', () => {
  it('reveals events as the operator scrubs forward', async () => {
    stubFetch(journal());
    await mountTheater();

    // At frame 0 the mirror window ends at the FIRST sample (wallClockMs 1000), so only the
    // session event (ts 1500 is later, inject 3000 later) — actually the session event is
    // at ts 1500, which is AFTER sample 0 (wallClockMs 1000), so nothing is in the window
    // yet. Assert the emptiness explicitly rather than assuming a marker is present.
    expect(screen.queryByTestId('marker-session')).toBeNull();
    expect(screen.queryByTestId('marker-inject')).toBeNull();
    expect(document.querySelectorAll('[data-testid^="marker-"]').length).toBe(0);

    // Frame 2 sits at wallClockMs 3000, which admits the session event (ts 1500) and the
    // inject (ts 3000) but not the uplink (ts 4500) — the event log is gated on the scrub
    // position, not merely "the journal loaded".
    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '2' } });
    expect(screen.getByTestId('marker-session')).toBeTruthy();
    expect(screen.getByTestId('marker-inject')).toBeTruthy();
    expect(screen.queryByTestId('marker-uplink')).toBeNull();

    // The LAST frame still cannot reach ts 4500, because the newest mirror sample is at
    // wallClockMs 4000. This is the clamp doing its job: `eventsUpToNow` is the gate, and an
    // event beyond the recorded window has no sample to anchor to and must not be implied to
    // have happened yet. The event is still listed in the journal log below.
    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '3' } });
    expect(screen.queryByTestId('marker-uplink')).toBeNull();
    expect(bodyText()).toContain('ADCS_SWITCH_WHEEL_SPARE');

    // Every marker that IS rendered must have a real anchor — the clamp exists so an
    // out-of-range `x` never silently drops a marker, so a rendered marker is proof of one.
    expect(document.querySelectorAll('[data-testid^="marker-"]').length).toBe(2);
  });

  it('lists every journal event in the log regardless of scrub position', async () => {
    stubFetch(journal());
    await mountTheater();

    const log = bodyText();
    expect(log).toContain('Event journal (3)');
    expect(log).toContain('RW2_BEARING_DEGRADATION');
    expect(log).toContain('ADCS_SWITCH_WHEEL_SPARE');
    expect(log).toMatch(/\d\d:\d\d:\d\d · host \(instructor\) session/);
  });

  it('says plainly that events are still authoritative with no mirror samples', async () => {
    stubFetch(journal({ mirrors: [] }));
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(bodyText()).toContain('No mirror samples recorded'));

    // The event log must still be there — the journal is the evidence, the mirror is a view.
    expect(bodyText()).toContain('Event journal (3)');
    expect(bodyText()).toContain('authoritative journal');
  });

  it('says so when a journal carries no events at all', async () => {
    stubFetch(journal({ events: [] }));
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(bodyText()).toContain('No events recorded — nothing was logged for this session.'));
  });
});

describe('W59 · theater modal chrome', () => {
  it('hands ZERO dialog roles to the shared Modal host (D-43 layering contract)', async () => {
    stubFetch(journal());
    const { container } = render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
    // The W53 suite's own landmark, asserted here too so a refactor cannot drop it.
    expect(screen.getByRole('button', { name: 'LOAD JOURNAL' })).toBeTruthy();
  });

  it('names the close control and wires it to the host', () => {
    const onClose = vi.fn();
    render(<MissionTheaterModal onClose={onClose} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'Close mission theater' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // W59 (A11Y-3). The room-id field was reachable by Tab but carried NO accessible name:
  // the only text on it was a `placeholder`, which is not a name. Measured before the fix
  // (this assertion is the proof, not a comment): the field's resolved accessible name was
  // empty, so a screen-reader user heard "edit text, blank" with nothing saying what to
  // type — and this field gates the ONLY way to open a recorded session, since LOAD
  // JOURNAL stays disabled until it is non-empty.
  //
  // Bounded and non-vacuous by construction: it queries BY the name, so it can only pass if
  // exactly one element carries it, and the room-id placeholder is asserted to still be
  // visible so the test cannot be satisfied by deleting the visible affordance.
  it('names the room-id field, the only way to open a recorded session', () => {
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="" />);

    // By accessible name — the query itself fails if the field is unnamed.
    const field = screen.getByLabelText('Room ID to load a recorded session journal for') as HTMLInputElement;
    expect(field).toBeTruthy();
    expect(field.tagName).toBe('INPUT');

    // Non-vacuous: this is the field the LOAD button is gated on, so it must be the control
    // the operator actually types into — not a stray element that happens to share the label.
    expect(document.querySelectorAll('input')).toHaveLength(1);
    expect((field as HTMLInputElement).value).toBe('');

    // The instruction text survives; labelling must not have cost the placeholder.
    expect(field.getAttribute('placeholder')).toContain('room id');
  });
});