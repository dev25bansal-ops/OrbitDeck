/// <reference types="node" />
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
 * W59 (THEATER-2) — scrub markers. `eventsUpToNow` gates events on
 * `e.seq <= current.seq` (the journal's shared append counter, not wall
 * time — see MissionTheaterModal.seqOrder.test.tsx for the stepped-clock
 * hazard), and the ReferenceLine for each is clamped to the sampled
 * window. Without that clamp an event before the first sample renders
 * `x={undefined}` and vanishes. These tests assert events appear as the
 * operator scrubs, not merely that the journal loaded.
 *
 * Determinism: recharts is stubbed to a light DOM stand-in so no chart geometry is measured;
 * the mock renders each datum's channel values, which is what the assertions read.
 *
 * The journal verifier (`@shared/missionJournal`) is deliberately NOT mocked — the same
 * call the chainverdict suite makes. This suite's whole point is the verified/unverified
 * BADGE, and a stub resolving `{ok:true}` would pass even if the shipped verifier were
 * broken. So the fixture journal is sealed with the real `journalEntryCanonical` +
 * `sha256Hex` and signed with a throwaway RS256 keypair generated at runtime (its public
 * half is served as the JWKS stub; the private half never leaves the test process — no
 * secret material is committed). The round-trip block at the bottom pins the real
 * verifier's accept / tampered / forged-signature verdicts directly.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MissionTheaterModal } from './MissionTheaterModal';
// The REAL verifier — deliberately not mocked (see the header).
import {
  journalEntryCanonical, sha256Hex, verifyJournalChain, verifySignedJournal,
} from '@shared/missionJournal';
import type { JournalEvent, JournalMirrorSample } from '@shared/missionJournal';

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: () => 'room-w59',
  getRoomScopedApiToken: async () => 'seat-token',
}));

// NOTE: `@shared/missionJournal` is intentionally NOT mocked — see the header. The
// verifier the modal calls is the shipped one, over a genuinely sealed+signed fixture.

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

// ── Throwaway RS256 keypair (generated once, never committed) ─────────────────
// The gateway signs `chainHead` with RSASSA-PKCS1-v1_5/SHA-256 (Node `webcrypto`,
// the same SubtleCrypto the shipped verifier imports — jsdom's `window.crypto` has
// no `subtle`, so `globalThis.crypto.subtle` is undefined here; the verifier's
// pure-JS SHA-256 fallback covers the chain digests, and its
// `webcrypto-unavailable` branch covers signature checks in such contexts). We
// generate a throwaway pair, sign the sealed fixture's head with the private half,
// and serve the public half as the JWKS stub — exactly the shape
// `fetchJournalPublicKey` filters on (alg RS256 + use sig).
import { webcrypto } from 'node:crypto';

const subtle = webcrypto.subtle;
let testPublicJwk: JsonWebKey | null = null;
// Node's webcrypto CryptoKey — deliberately NOT the DOM `CryptoKey` type: under
// `tsconfig.tests.json` (types: [.., "node"]) the two are distinct nominal types,
// and the DOM alias fails assignment there (the strict-scratch TS2322). Runtime
// objects are identical; we only ever generate/sign with this key here.
let testPrivateKey: import('node:crypto').webcrypto.CryptoKey | null = null;

beforeAll(async () => {
  const pair = await subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  testPrivateKey = pair.privateKey;
  testPublicJwk = await subtle.exportKey('jwk', pair.publicKey);
});

/** Base64 of the raw RS256 signature over `chainHead`, using the throwaway private key. */
const signHead = async (chainHead: string): Promise<string> => {
  if (!testPrivateKey) throw new Error('throwaway test key not initialised (beforeAll)');
  const sig = await subtle.sign('RSASSA-PKCS1-v1_5', testPrivateKey, new TextEncoder().encode(chainHead));
  let bin = '';
  for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
  return btoa(bin);
};

/** The JWKS document the fetch stub serves — the REAL exported public JWK of the throwaway pair. */
const gwJwks = (): unknown => {
  if (!testPublicJwk) throw new Error('throwaway test key not initialised (beforeAll)');
  return { keys: [{ ...testPublicJwk, alg: 'RS256', use: 'sig' }] };
};

const mirror = (t: number, rw2: number, seq: number): JournalMirrorSample => ({
  seq,
  t,
  wallClockMs: 1_000 + t * 1000,
  channels: { rw2CurrentAmps: rw2, globalHealth: 96, socPct: 91 },
  alarms: 0,
});

// The real verifier requires a STRICTLY increasing shared seq across events+mirrors
// and hashes each entry as canonical JSON — mirrors must carry `seq`/`alarms` and the
// uplink event kind is the type union's `command`. Interleaved like the gateway seals.
const baseEvents: JournalEvent[] = [
  { seq: 1, ts: 1_500, actor: 'host', role: 'instructor', kind: 'session' },
  { seq: 3, ts: 3_000, actor: 'trainee', role: 'trainee', kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION' },
  { seq: 6, ts: 4_500, actor: 'host', role: 'instructor', kind: 'command', commandName: 'ADCS_SWITCH_WHEEL_SPARE' },
];
const baseMirrors: JournalMirrorSample[] = [
  mirror(0, 0.38, 2), mirror(1, 0.55, 4), mirror(2, 0.91, 5), mirror(3, 0.4, 7),
];

/** Recompute the chain head exactly as the gateway seals it (merged on seq). */
const sealChainHead = async (events: JournalEvent[], mirrors: JournalMirrorSample[]): Promise<string> => {
  const entries = [
    ...events.map((p) => ({ payload: p, kind: 'event' as const, seq: p.seq })),
    ...mirrors.map((p) => ({ payload: p, kind: 'mirror' as const, seq: p.seq })),
  ].sort((a, b) => a.seq - b.seq);
  let head = 'GENESIS';
  for (const entry of entries) head = await sha256Hex(journalEntryCanonical(entry.payload, entry.kind, head));
  return head;
};

/**
 * A journal genuinely sealed + signed by the throwaway gateway key. `events`/`mirrors`
 * overrides re-seal and re-sign, so overridable fixtures still verify ok under the REAL
 * verifier (other overrides — e.g. a fake `chainHeadSig` — are applied afterwards).
 */
const sealedJournal = async (overrides: {
  events?: JournalEvent[];
  mirrors?: JournalMirrorSample[];
  extra?: Record<string, unknown>;
} = {}) => {
  const events = overrides.events ?? baseEvents;
  const mirrors = overrides.mirrors ?? baseMirrors;
  const chainHead = await sealChainHead(events, mirrors);
  return {
    roomId: 'room-w59',
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    startedAt: 1_000,
    lastActivityAt: 5_000,
    events,
    mirrors,
    chainHead,
    chainHeadSig: await signHead(chainHead),
    chainHeadSigAlgorithm: 'RS256' as const,
    ...(overrides.extra ?? {}),
  };
};

/** Back-compatible shorthand for the default sealed journal. */
const journal = (overrides: { events?: JournalEvent[]; mirrors?: JournalMirrorSample[]; extra?: Record<string, unknown> } = {}) =>
  sealedJournal(overrides);

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const jwksResponse = () => jsonResponse(gwJwks());

/** Installs a fetch that serves the JWKS and one journal, and returns the spy. */
const stubFetch = (j: unknown, journalStatus = 200) => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/.well-known/jwks.json')) {
      return jwksResponse();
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mountTheater = async () => {
  render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
  fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
  await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());
};

const bodyText = (): string => (document.body.textContent ?? '').replace(/\s+/g, ' ');

describe('W59 · the theater loads a journal and reports what it verified', () => {
  it('renders the journal identity, event and sample counts', async () => {
    stubFetch(await journal());
    await mountTheater();

    const text = bodyText();
    expect(text).toContain('room-w59');
    expect(text).toContain('SCN-ADCS-01');
    expect(screen.getByText('Journal events', { exact: true }).nextElementSibling?.textContent).toBe('3');
    expect(screen.getByText('Mirror samples', { exact: true }).nextElementSibling?.textContent).toBe('4');
    expect(text).toContain('chain verified');
  });

  // With the REAL verifier there is no call-spy to assert on: the proof that the modal
  // took the signed path is that the badge reads "chain verified" (gatewayKeyMissing
  // false) — with the stub JWKS modulus that path could never have produced ok:true
  // (the chainverdict suite shows the same fake key yields 'bad-signature').
  it('verifies the SIGNATURE, not just the chain, when the gateway key is available', async () => {
    stubFetch(await journal());
    await mountTheater();

    expect(bodyText()).toContain('✓ chain verified');
    expect(bodyText()).not.toContain('gateway signature NOT checked');
  });

  // K6-04 (real verifier): with a signature present but no key, the chain head still
  // matches, yet the verdict FAILS CLOSED ('gateway-key-unavailable') — the panel shows
  // the "could not be checked" banner, never a verified pass and never an "altered"
  // accusation. (The pre-fix mock returned ok:true here and asserted
  // 'gateway signature NOT checked'; the real verifier no longer returns ok for an
  // unchecked signature, so that badge line is unreachable on this path.)
  it('says the signature was NOT checked when the gateway key cannot be fetched', async () => {
    const sealed = await journal();
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/.well-known/jwks.json')) return new Response('', { status: 500 });
      return jsonResponse(sealed);
    });
    void spy;
    await mountTheater();

    // The badge must not read as a pass: chain-only is not signature-verified.
    expect(bodyText()).toContain('gateway signing key was unavailable');
    expect(bodyText()).toContain('could not be checked');
    expect(bodyText()).not.toContain('✓ chain verified');
    expect(bodyText()).not.toMatch(/has been altered/i);
  });

  it('surfaces a fetch failure as an alert rather than an empty panel', async () => {
    stubFetch(await journal(), 500);
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent ?? '').toContain('journal unavailable');
  });

  it('explains a 403 in the terms an operator can act on', async () => {
    stubFetch(await journal(), 403);
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent ?? '').toMatch(/join this room/i);
  });

  it('will not issue a request for a blank room id', async () => {
    const spy = stubFetch(await journal());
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
    stubFetch(await journal());
    await mountTheater();

    expect(bodyText()).toContain('(1/4)');
    const slider = screen.getByLabelText('Scrub mission timeline') as HTMLInputElement;
    expect(slider.max).toBe('3');
    expect(slider.value).toBe('0');
  });

  it('shows the frame the operator scrubs to', async () => {
    stubFetch(await journal());
    await mountTheater();

    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '2' } });
    expect(bodyText()).toContain('(3/4)');
    expect(bodyText()).toContain('T+2 s');
  });

  // Playback is a 10x scrub over 1 Hz samples. The boundary is the part that can run away:
  // the counter must stop on the LAST sample and switch the control back to Play, rather
  // than incrementing past the end of the mirror array forever.
  //
  // The journal is loaded under REAL timers, then fake timers are installed for the
  // playback itself: sealing/signing/verifying are async WebCrypto work that must not
  // run under a frozen clock (the previous `vi.useFakeTimers()`-first shape deadlocked
  // on the real verifier's digest/sign promises).
  it('advances one frame per 100 ms and stops on the last sample', async () => {
    stubFetch(await journal());
    await mountTheater();
    vi.useFakeTimers();
    try {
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
    // Load under real timers first (see the playback test above), then freeze
    // the clock; the clearInterval spy is installed before Play so arming the
    // interval is not counted as a clear.
    stubFetch(await journal());
    const { unmount } = render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    try {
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
    stubFetch(await journal({ mirrors: [mirror(0, 0.38, 2)] }));
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());

    const play = screen.getByRole('button', { name: /Play/ }) as HTMLButtonElement;
    expect(play.disabled).toBe(true);
  });
});

describe('W59 (THEATER-2) · events and the empty-mirror state', () => {
  it('reveals events as the operator scrubs forward', async () => {
    stubFetch(await journal());
    await mountTheater();

    // At frame 0 the playhead is the FIRST sample (seq 2). The SEQ cut
    // (`ev.seq <= current.seq`) admits the session event (seq 1, appended
    // before that sample) and nothing later. NOTE — rewritten for the
    // seq-ordering fix: this test previously asserted the session marker
    // was ABSENT here because its wall `ts 1500` exceeded the sample's
    // `wallClockMs 1000`. That encoded the wall-time assumption the fix
    // removes: seq 1 WAS journaled before sample seq 2 was taken, so at
    // frame 0 it has happened. (Its marker anchors clamped to the first
    // sample's t=0.) The stepped-clock hazard itself is pinned in
    // MissionTheaterModal.seqOrder.test.tsx.
    expect(screen.getByTestId('marker-session')).toBeTruthy();
    expect(screen.queryByTestId('marker-inject')).toBeNull();
    expect(document.querySelectorAll('[data-testid^="marker-"]').length).toBe(1);

    // Frame 2 samples seq 5, which admits seq1 + seq3 (inject) but not
    // seq6 (uplink) — the event log is gated on the scrub position (in
    // seq space), not merely "the journal loaded".
    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '2' } });
    expect(screen.getByTestId('marker-session')).toBeTruthy();
    expect(screen.getByTestId('marker-inject')).toBeTruthy();
    expect(screen.queryByTestId('marker-command')).toBeNull();

    // The LAST frame samples seq 7, and the uplink IS seq 6 — journaled
    // before that sample under the shared counter, so it is in the
    // seq-prefix (anchored clamped to the last sample). The pre-fix
    // wall-time reading hid it here because its `ts 4500` exceeded the
    // newest sample's `wallClockMs 4000` — a wall-clock artifact, not
    // append order. The event is of course also listed in the log below.
    fireEvent.change(screen.getByLabelText('Scrub mission timeline'), { target: { value: '3' } });
    expect(screen.getByTestId('marker-command')).toBeTruthy();
    expect(bodyText()).toContain('ADCS_SWITCH_WHEEL_SPARE');

    // Every marker that IS rendered must have a real anchor — the clamp
    // exists so an out-of-range `x` never silently drops a marker, so a
    // rendered marker is proof of one.
    expect(document.querySelectorAll('[data-testid^="marker-"]').length).toBe(3);
  });

  it('lists every journal event in the log regardless of scrub position', async () => {
    stubFetch(await journal());
    await mountTheater();

    const log = bodyText();
    expect(log).toContain('Event journal (3)');
    expect(log).toContain('RW2_BEARING_DEGRADATION');
    expect(log).toContain('ADCS_SWITCH_WHEEL_SPARE');
    expect(log).toMatch(/\d\d:\d\d:\d\d · host \(instructor\) session/);
  });

  it('says plainly that events are still authoritative with no mirror samples', async () => {
    stubFetch(await journal({ mirrors: [] }));
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(bodyText()).toContain('No mirror samples recorded'));

    // The event log must still be there — the journal is the evidence, the mirror is a view.
    expect(bodyText()).toContain('Event journal (3)');
    expect(bodyText()).toContain('authoritative journal');
  });

  it('says so when a journal carries no events at all', async () => {
    stubFetch(await journal({ events: [] }));
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-w59" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    await waitFor(() => expect(bodyText()).toContain('No events recorded — nothing was logged for this session.'));
  });
});

describe('W59 · theater modal chrome', () => {
  it('hands ZERO dialog roles to the shared Modal host (D-43 layering contract)', async () => {
    stubFetch(await journal());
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

// ── Unmocked round-trip over the REAL verifier ────────────────────────────────
// The audit flag this suite fixes: with the verifier mocked, a broken shipped
// verifier passed unnoticed. These four verdicts call the real
// `verifySignedJournal` / `verifyJournalChain` directly over the throwaway-keypair
// fixture — no secrets, no network, no stubs. If any of them flip, the verifier
// itself regressed (not the modal's rendering of its verdict).
describe('real verifier round-trip (unmocked)', () => {
  const publicKey = (): string => {
    if (!testPublicJwk) throw new Error('throwaway test key not initialised (beforeAll)');
    return JSON.stringify({ ...testPublicJwk, ext: true });
  };

  it('accepts the genuinely sealed + signed journal', async () => {
    const sealed = await sealedJournal();
    await expect(verifySignedJournal(sealed, publicKey())).resolves.toEqual({ ok: true });
    await expect(verifyJournalChain(sealed, publicKey())).resolves.toEqual({ ok: true });
  });

  it('rejects tampered data (channel altered after sealing)', async () => {
    const sealed = await sealedJournal();
    const tampered = {
      ...sealed,
      mirrors: sealed.mirrors.map((m, i) => (i === 0 ? { ...m, channels: { ...m.channels, socPct: 12 } } : m)),
    };
    await expect(verifySignedJournal(tampered, publicKey())).resolves.toEqual({ ok: false, reason: 'tampered' });
  });

  it('rejects a forged signature over the intact head', async () => {
    const sealed = await sealedJournal();
    // A well-formed base64 signature of the wrong length/value — never produced by
    // the throwaway private key. Chain still matches; only the signature is wrong.
    const forged = { ...sealed, chainHeadSig: btoa('forged-signature-bytes') };
    await expect(verifySignedJournal(forged, publicKey())).resolves.toEqual({ ok: false, reason: 'bad-signature' });
  });

  it('fails closed when a present signature cannot be checked (no key supplied)', async () => {
    const sealed = await sealedJournal();
    await expect(verifyJournalChain(sealed)).resolves.toEqual({ ok: false, reason: 'gateway-key-unavailable' });
  });
});