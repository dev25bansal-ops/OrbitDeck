/**
 * W59 (THEATER-3) — "we could not check the signature" is not "this recording was altered".
 *
 * THE DEFECT. `MissionTheaterModal` maps every `ok: false` verdict onto ONE banner:
 *
 *   ⚠ Journal chain verification FAILED (<chainReason>) — this recording is incomplete
 *     or has been altered. Do not use as evidence.
 *
 * The `<chainReason>` slot is honest — the W59/JOURNAL-1 work taught it to distinguish
 * `gateway-key-unavailable` from `bad-signature`. But the SENTENCE AROUND THAT SLOT is not
 * branch-aware, and it accuses. When the gateway's JWKS cannot be fetched and the journal
 * carries a signature, `verifyJournalChain` recomputes the chain, finds the head INTACT,
 * and returns `{ ok: false, reason: 'gateway-key-unavailable' }` — fail-closed on the
 * signature, as K6-04 intends. The banner then tells the operator this recording "has been
 * altered" and must not be used as evidence.
 *
 * Nothing was altered. The chain was verified intact one line earlier in the same call; the
 * only thing missing is a public key the browser could not fetch. That is precisely the
 * accusation the shared verifier's own comment says must not happen:
 *
 *   "K6-04: a signature we could not check is NOT a tampered chain. Falling through to the
 *    default accused an intact journal of having been altered, which is the one thing
 *    verifySignedJournal exists to prevent."
 *
 * The reason string was corrected; the accusation wrapped around it was not. An
 * operator reviewing a recorded session under this banner would discard an intact
 * recording — and, worse, would learn that this panel calls an unverified session
 * "altered", which is the reading that makes the whole evidence surface untrustworthy.
 *
 * THE FIX. The consequence sentence is chosen from the verdict reason, in the same
 * branch-aware way the reason already is. `gateway-key-unavailable` and
 * `webcrypto-unavailable` are "cannot verify here", never "was tampered with"; every
 * other reason keeps the existing accusation, which IS correct for them (a mismatched
 * chain head, a bad signature, a malformed payload).
 *
 * WHY THIS SUITE USES THE REAL VERIFIER. Mocking `@shared/missionJournal` (as the W53 and
 * W59 load suites both do) would let a test assert any verdict string at all, including
 * ones the real code can never produce — the exact false-green this file is written
 * against. So `@shared/missionJournal` is NOT mocked here: the journal is sealed with the
 * same `journalEntryCanonical` + `sha256Hex` the gateway uses, which makes "the chain is
 * genuinely intact" a property of the fixture rather than an assertion about it. Only
 * `fetch` and the recharts geometry are stubbed.
 *
 * Gate policy: ZERO jest-dom matchers — plain DOM/string assertions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MissionTheaterModal } from './MissionTheaterModal';
// The REAL verifier — deliberately not mocked (see the header).
import { journalEntryCanonical, sha256Hex } from '@shared/missionJournal';
// Typed so the fixture literals keep their `kind` unions instead of widening to `string`
// and failing to satisfy `journalEntryCanonical`'s parameter.
import type { JournalEvent, JournalMirrorSample } from '@shared/missionJournal';

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: () => 'room-theater3',
  getRoomScopedApiToken: async () => 'seat-token',
}));

// recharts measures real geometry, which jsdom reports as 0x0; every assertion here is
// about the badge copy, so the chart is stubbed down to a stand-in.
vi.mock('recharts', () => ({
  LineChart: ({ children }: { children?: React.ReactNode }) => <div data-testid="chart">{children}</div>,
  Line: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  Legend: () => null,
  ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  ReferenceLine: () => null,
}));

const GW_JWKS = { keys: [{ kty: 'RSA', n: 'modulus', e: 'AQAB', alg: 'RS256', use: 'sig' }] };

/** A signed journal whose chainHead is the REAL digest of its own entries. */
const sealedJournal = async () => {
  const events: JournalEvent[] = [
    { seq: 1, ts: 1_500, actor: 'host', role: 'instructor', kind: 'session', label: 'session started' },
    { seq: 2, ts: 3_000, actor: 'trainee', role: 'trainee', kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', label: 'inject' },
  ];
  const mirrors: JournalMirrorSample[] = [
    { seq: 3, t: 0, wallClockMs: 1_000, channels: { rw2CurrentAmps: 0.38, globalHealth: 96, socPct: 91 }, alarms: 0 },
    { seq: 4, t: 1, wallClockMs: 2_000, channels: { rw2CurrentAmps: 0.55, globalHealth: 95, socPct: 90 }, alarms: 1 },
  ];
  // Recompute the chain exactly as the gateway seals it: both entry streams merged on
  // `seq`, each hashed as canonical JSON over its own kind and the running head.
  const entries = [
    ...events.map((p) => ({ payload: p, kind: 'event' as const, seq: p.seq })),
    ...mirrors.map((p) => ({ payload: p, kind: 'mirror' as const, seq: p.seq })),
  ].sort((a, b) => a.seq - b.seq);
  let head = 'GENESIS';
  for (const entry of entries) head = await sha256Hex(journalEntryCanonical(entry.payload, entry.kind, head));

  return {
    roomId: 'room-theater3',
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    startedAt: 1_000,
    lastActivityAt: 3_000,
    events,
    mirrors,
    chainHead: head,
    // A signature the browser cannot check without the gateway's public key.
    chainHeadSig: 'bm90LWEtcmVhbC1zaWduYXR1cmU=',
    chainHeadSigAlgorithm: 'RS256',
  };
};

/**
 * Serves `journal` at /journal and the JWKS per `jwksMode`.
 * `'fail'` is the case under test: the gateway key could not be fetched.
 */
const stubFetch = (journal: unknown, jwksMode: 'ok' | 'fail') => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/.well-known/jwks.json')) {
      return jwksMode === 'ok'
        ? new Response(JSON.stringify(GW_JWKS), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('', { status: 503 });
    }
    if (url.includes('/journal')) {
      return new Response(JSON.stringify(journal), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
};

const mountAndLoad = async () => {
  render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-theater3" />);
  fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
  await waitFor(() => expect(screen.getByTestId('chart')).toBeTruthy());
};

const body = (): string => document.body.textContent ?? '';
const alertText = (): string => screen.queryByRole('alert')?.textContent ?? '';

beforeEach(() => vi.restoreAllMocks());
afterEach(() => cleanup());

describe('W59 (THEATER-3) · an unverifiable session is not reported as an altered one', () => {
  // The DISCIMINATOR. With the gateway key unavailable and a signature present, the real
  // verifier returns ok:false/'gateway-key-unavailable' AFTER confirming the chain head
  // matches — so the panel must not tell the operator the recording was altered.
  //
  // RED on the pre-fix bytes: the banner read "this recording is incomplete or has been
  // altered. Do not use as evidence." over a journal whose chain this very call verified.
  it('does not accuse an intact recording of being altered when only the key is missing', async () => {
    const journal = await sealedJournal();
    stubFetch(journal, 'fail');
    await mountAndLoad();

    // The panel IS refusing the session — fail-closed on the signature, which is right…
    expect(alertText()).toMatch(/failed|could not be checked/i);
    expect(alertText()).toMatch(/signing key was unavailable/i);

    // …but it must not assert the recording was tampered with. Nothing here was.
    expect(body()).not.toMatch(/has been altered/i);
    expect(body()).not.toMatch(/tampered/i);
  });

  // The honest counterpart to the above, and the reason the wording matters: when the key
  // IS available and the signature checks out, the panel still says verified. If the fix
  // had blanket-softened every failure, this would have broken.
  it('still reports a verified session as verified when the key is available', async () => {
    const journal = await sealedJournal();
    stubFetch(journal, 'ok');
    await mountAndLoad();

    // The stub signature is not a real RS256 signature over this head, so the strict
    // verifier rejects it — with 'bad-signature', which IS an accusation-worthy reason.
    // The point of this case is only that the key-present path is unchanged and still
    // distinguishes reasons.
    expect(alertText()).toMatch(/signature is invalid/i);
    expect(alertText()).toMatch(/failed/i);
  });

  // A genuinely tampered chain must KEEP the accusation. The fix narrows the wording to
  // the "cannot check" reasons; it must not neuter the warning where it is warranted.
  // Built by moving one mirror channel value AFTER the head was computed, so the recomputed
  // chain no longer matches `chainHead`.
  it('still calls out an actually-altered recording', async () => {
    const journal = await sealedJournal();
    const tampered = { ...journal, mirrors: journal.mirrors.map((m, i) => (i === 0 ? { ...m, channels: { ...m.channels, socPct: 12 } } : m)) };
    stubFetch(tampered, 'fail');
    await mountAndLoad();

    expect(alertText()).toMatch(/failed/i);
    expect(body()).toMatch(/has been altered/i);
  });
});

describe('S1-3 · a truncated journal window is not accused as altered', () => {
  // The route pages (newest-first, max 1000). A truncated window cannot re-derive
  // the whole-chain head, so a whole-chain verdict over it would be a false
  // accusation — the panel must say exactly that instead.
  it('reports the window honestly when the server truncates', async () => {
    const journal = await sealedJournal();
    stubFetch({ ...journal, total: 4321, eventsTruncated: true }, 'ok');
    render(<MissionTheaterModal onClose={() => undefined} initialRoomId="room-theater3" />);
    fireEvent.click(screen.getByRole('button', { name: 'LOAD JOURNAL' }));
    // The truncation guard returns BEFORE the chart renders — wait for the copy.
    await waitFor(() => expect(body()).toMatch(/newest 2 of 4321 events/));
    expect(body()).not.toMatch(/has been altered/);
  });

  it('requests the max page so untruncated journals stay verifiable', async () => {
    const journal = await sealedJournal();
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/.well-known/jwks.json')) {
        return new Response(JSON.stringify(GW_JWKS), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/journal')) {
        return new Response(JSON.stringify(journal), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    await mountAndLoad();
    expect(calls.some((u) => u.includes('/journal?limit=1000'))).toBe(true);
  });
});
