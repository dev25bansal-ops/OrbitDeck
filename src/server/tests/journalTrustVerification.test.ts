/**
 * K6-04: mission-journal verification trust boundary.
 *
 * A journal that CARRIES a gateway signature but is verified with no public
 * key used to return `{ ok: true }`. "Cannot check the signature" therefore
 * rendered exactly like "the signature is correct", and MissionTheaterModal
 * reaches that path whenever /.well-known/jwks.json is unreachable.
 *
 * The rule these tests pin: an UNCHECKED signature is not a VERIFIED one.
 * A legacy journal with no signature at all keeps its chain-only verdict.
 */
import { createSign, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  journalEntryCanonical,
  sha256Hex,
  verifyJournalChain,
  verifySignedJournal,
  type JournalEvent,
  type JournalMirrorSample,
  type RoomJournal,
  signJournalHeadSignature,
  signJournalHeadSignatureOutcome,
  resetJournalHeadSignWarningsForTest,
} from '../../shared/missionJournal.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const events: JournalEvent[] = [
  { seq: 1, ts: 1_000, kind: 'session', actor: 'K6-04-INSTR', role: 'instructor' },
  { seq: 2, ts: 2_000, kind: 'command', actor: 'K6-04-INSTR', role: 'instructor', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM' },
];

const mirrors: JournalMirrorSample[] = [
  { seq: 3, t: 12, wallClockMs: 3_000, channels: { globalHealth: 97 }, alarms: 0 },
];

async function computeHead(): Promise<string> {
  const entries = [
    ...events.map((event) => ({ seq: event.seq, kind: 'event' as const, payload: event })),
    ...mirrors.map((mirror) => ({ seq: mirror.seq, kind: 'mirror' as const, payload: mirror })),
  ].sort((left, right) => left.seq - right.seq);
  let head = 'GENESIS';
  for (const entry of entries) head = await sha256Hex(journalEntryCanonical(entry.payload, entry.kind, head));
  return head;
}

function sign(head: string): string {
  const signer = createSign('RSA-SHA256');
  signer.update(head);
  return signer.sign(privateKey, 'base64');
}

/** An INTACT chain — the recomputed head matches, so only the signature can fail. */
async function signedJournal(): Promise<RoomJournal> {
  const chainHead = await computeHead();
  return {
    roomId: 'k6-04',
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    startedAt: 1_000,
    lastActivityAt: 3_000,
    events,
    mirrors,
    chainHead,
    chainHeadSig: sign(chainHead),
    chainHeadSigAlgorithm: 'RS256',
  };
}

/** Intact chain, but the signature is garbage over the same head. */
async function forgedSignatureJournal(): Promise<RoomJournal> {
  const journal = await signedJournal();
  const bytes = Buffer.from(journal.chainHeadSig!, 'base64');
  bytes[0] ^= 0x01;
  return { ...journal, chainHeadSig: bytes.toString('base64') };
}

describe('K6-04: a signature that was never checked is never reported as verified', () => {
  it('refuses to verify a signed journal when no public key is supplied', async () => {
    const journal = await signedJournal();

    // Pre-fix this returned { ok: true }: chain intact, signature never looked at.
    expect(await verifyJournalChain(journal)).toEqual({
      ok: false,
      reason: 'gateway-key-unavailable',
    });
  });

  it('a FORGED signature over an intact chain is not ok:true without a key', async () => {
    const forged = await forgedSignatureJournal();

    // The decisive case: pre-fix this was indistinguishable from a good signature.
    expect(await verifyJournalChain(forged)).not.toEqual({ ok: true });
    expect(await verifyJournalChain(forged)).toEqual({
      ok: false,
      reason: 'gateway-key-unavailable',
    });
    // Supplying the key is what separates the two, and it still reports the forgery.
    expect(await verifyJournalChain(forged, publicKey)).toEqual({
      ok: false,
      reason: 'bad-signature',
    });
  });

  it('still verifies a genuinely signed journal once the key IS supplied', async () => {
    const journal = await signedJournal();

    expect(await verifyJournalChain(journal, publicKey)).toEqual({ ok: true });
    expect(await verifySignedJournal(journal, publicKey)).toEqual({ ok: true });
  });

  it('keeps the legacy chain-only verdict for a journal with NO signature at all', async () => {
    const signed = await signedJournal();
    const { chainHeadSig: _sig, chainHeadSigAlgorithm: _algo, ...unsigned } = signed;

    // Nothing is claimed about a signature here, so nothing can be bypassed.
    expect(await verifyJournalChain(unsigned)).toEqual({ ok: true });
    expect(await verifySignedJournal(unsigned, publicKey)).toEqual({
      ok: false,
      reason: 'unsigned-head',
    });
  });
});

// ---------------------------------------------------------------------------
// K6-05: a signing failure must be distinguishable from 'no crypto available'.
// ---------------------------------------------------------------------------
describe('K6-05: a head-signing failure is not silently indistinguishable from success', () => {
  const HEAD = 'a'.repeat(64);

  it('returns a TYPED failure (not undefined) when the RS256 key cannot be used', async () => {
    const outcome = await signJournalHeadSignatureOutcome(HEAD, 'not-a-pem-private-key');

    // Pre-fix the whole try/catch collapsed to `undefined`, the same value the
    // HS256 dev deployment returns when crypto.subtle is absent. server.ts:2492
    // then silently served an UNSIGNED journal with a 200.
    expect(outcome.status).toBe('failed');
    expect(outcome.reason.length).toBeGreaterThan(0);
  });

  it('keeps `undefined` reserved for genuinely-unavailable crypto', async () => {
    const realSubtle = globalThis.crypto.subtle;
    Object.defineProperty(globalThis.crypto, 'subtle', {
      value: undefined,
      configurable: true,
    });
    try {
      const outcome = await signJournalHeadSignatureOutcome(HEAD, 'any-key');
      expect(outcome.status).toBe('no-crypto');
      // The legacy wrapper keeps its historical string|undefined contract.
      expect(await signJournalHeadSignature(HEAD, 'any-key')).toBeUndefined();
    } finally {
      Object.defineProperty(globalThis.crypto, 'subtle', { value: realSubtle, configurable: true });
    }
  });

  it('still signs a valid key, and the legacy wrapper still returns the base64 signature', async () => {
    const outcome = await signJournalHeadSignatureOutcome(HEAD, privateKey);
    expect(outcome.status).toBe('signed');
    const signature = await signJournalHeadSignature(HEAD, privateKey);
    expect(signature).toBe(outcome.status === 'signed' ? outcome.signature : null);
    expect(typeof signature).toBe('string');
  });

  it('warns ONCE per distinct failure reason instead of failing in silence', async () => {
    // The warn-once set is process-global; clear it so this case observes the warning.
    resetJournalHeadSignWarningsForTest();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await signJournalHeadSignatureOutcome(HEAD, 'K6-05-not-a-pem');
      await signJournalHeadSignatureOutcome(HEAD, 'K6-05-not-a-pem');
      await signJournalHeadSignatureOutcome(HEAD, 'K6-05-not-a-pem');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('RS256');
    } finally {
      warn.mockRestore();
    }
  });

  it('a signing failure is LOUD through the legacy string|undefined entry point too', async () => {
    resetJournalHeadSignWarningsForTest();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Uses only the PRE-EXISTING export, so this is a behavioural red, not a
      // missing-symbol red: pre-fix the catch returned undefined and said nothing.
      expect(await signJournalHeadSignature(HEAD, 'K6-05-legacy-bad-key')).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('UNSIGNED');
    } finally {
      warn.mockRestore();
    }
  });
});
