import { createHash, createPublicKey, createSign, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  journalEntryCanonical,
  sha256Hex,
  verifyJournalChain,
  verifySignedJournal,
  type JournalEvent,
  type JournalMirrorSample,
  type RoomJournal,
} from '../../shared/missionJournal.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const events: JournalEvent[] = [
  {
    seq: 1,
    ts: 1_000,
    kind: 'session',
    actor: 'W53-A5-INSTR',
    role: 'instructor',
    label: 'signed evidence fixture',
  },
  {
    seq: 3,
    ts: 3_000,
    kind: 'command',
    actor: 'W53-A5-INSTR',
    role: 'instructor',
    commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
  },
];

const mirrors: JournalMirrorSample[] = [
  {
    seq: 2,
    t: 12,
    wallClockMs: 2_000,
    channels: { globalHealth: 97, socPct: 88, rw2CurrentAmps: 0.2, rw4CurrentAmps: 0.1 },
    alarms: 0,
  },
];

async function computeHead(journal: Pick<RoomJournal, 'events' | 'mirrors'>): Promise<string> {
  const entries = [
    ...journal.events.map((event) => ({ seq: event.seq, kind: 'event' as const, payload: event })),
    ...journal.mirrors.map((mirror) => ({ seq: mirror.seq, kind: 'mirror' as const, payload: mirror })),
  ].sort((left, right) => left.seq - right.seq);
  let head = 'GENESIS';
  for (const entry of entries) {
    head = await sha256Hex(journalEntryCanonical(entry.payload, entry.kind, head));
  }
  return head;
}

function signHead(head: string): string {
  const signer = createSign('RSA-SHA256');
  signer.update(head);
  return signer.sign(privateKey, 'base64');
}

async function makeSignedJournal(): Promise<RoomJournal> {
  const entriesOnly = { events, mirrors };
  const chainHead = await computeHead(entriesOnly);
  return {
    roomId: 'wave-53-a5',
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    startedAt: 1_000,
    lastActivityAt: 3_000,
    ...entriesOnly,
    chainHead,
    chainHeadSig: signHead(chainHead),
  };
}

describe('Wave 53 A5 signed mission journal', () => {
  it('accepts a valid RS256 signature over the canonical chain head', async () => {
    const journal = await makeSignedJournal();

    expect(await verifyJournalChain(journal, publicKey)).toEqual({ ok: true });
    expect(await verifySignedJournal(journal, publicKey)).toEqual({ ok: true });
  });

  it('keeps legacy unsigned journals valid and rejects them in strict mode', async () => {
    const signed = await makeSignedJournal();
    const { chainHeadSig: _signature, ...unsigned } = signed;

    expect(await verifyJournalChain(unsigned)).toEqual({ ok: true });
    expect(await verifySignedJournal(unsigned, publicKey)).toEqual({
      ok: false,
      reason: 'unsigned-head',
    });
  });

  it.each([
    {
      name: 'an event',
      mutate: (journal: RoomJournal): RoomJournal => ({
        ...journal,
        events: journal.events.map((event, index) => index === 0 ? { ...event, actor: 'ATTACKER' } : event),
      }),
    },
    {
      name: 'a mirror sample',
      mutate: (journal: RoomJournal): RoomJournal => ({
        ...journal,
        mirrors: journal.mirrors.map((mirror) => ({ ...mirror, channels: { ...mirror.channels, globalHealth: 0 } })),
      }),
    },
    {
      name: 'the chain head',
      mutate: (journal: RoomJournal): RoomJournal => ({ ...journal, chainHead: createHash('sha256').update('wrong').digest('hex') }),
    },
  ])('detects lazy tampering of $name as tampered in both modes', async ({ mutate }) => {
    const tampered = mutate(await makeSignedJournal());

    expect(await verifyJournalChain(tampered, publicKey)).toEqual({ ok: false, reason: 'tampered' });
    expect(await verifySignedJournal(tampered, publicKey)).toEqual({ ok: false, reason: 'tampered' });
  });

  it('rejects a present but invalid head signature', async () => {
    const journal = await makeSignedJournal();
    const signatureBytes = Buffer.from(journal.chainHeadSig!, 'base64');
    signatureBytes[0] ^= 0x01;
    const invalid = { ...journal, chainHeadSig: signatureBytes.toString('base64') };

    expect(await verifySignedJournal(invalid, publicKey)).toEqual({
      ok: false,
      reason: 'bad-signature',
    });
    expect(await verifyJournalChain(invalid, publicKey)).toEqual({
      ok: false,
      reason: 'bad-signature',
    });
  });

  it('accepts the public key in the gateway JWKS form', async () => {
    const journal = await makeSignedJournal();
    const jwk = createPublicKey(publicKey).export({ format: 'jwk' }) as Record<string, unknown>;

    expect(await verifySignedJournal(journal, JSON.stringify(jwk))).toEqual({ ok: true });
  });

  it('rejects a forged self-consistent chain that retains the original signature', async () => {
    const signed = await makeSignedJournal();
    const eventsForged = signed.events.map((event, index) => index === 0 ? { ...event, actor: 'ATTACKER' } : event);
    const forgedHead = await computeHead({ events: eventsForged, mirrors: signed.mirrors });
    const forged: RoomJournal = { ...signed, events: eventsForged, chainHead: forgedHead };

    expect(forged.chainHeadSig).toBe(signed.chainHeadSig);
    expect(await verifyJournalChain(forged, publicKey)).toEqual({
      ok: false,
      reason: 'bad-signature',
    });
    expect(await verifySignedJournal(forged, publicKey)).toEqual({
      ok: false,
      reason: 'bad-signature',
    });
  });

  it('rejects a signed export whose per-array append order was rearranged', async () => {
    const signed = await makeSignedJournal();
    const reordered: RoomJournal = {
      ...signed,
      events: [signed.events[1], signed.events[0]],
    };

    expect(await verifyJournalChain(reordered, publicKey)).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await verifySignedJournal(reordered, publicKey)).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it('rejects a validly signed export with a duplicate shared sequence', async () => {
    const signed = await makeSignedJournal();
    const mirrors = signed.mirrors.map((mirror, index) =>
      index === 0 ? { ...mirror, seq: signed.events[0].seq } : mirror,
    );
    const chainHead = await computeHead({ events: signed.events, mirrors });
    const duplicate: RoomJournal = {
      ...signed,
      mirrors,
      chainHead,
      chainHeadSig: signHead(chainHead),
    };

    expect(await verifySignedJournal(duplicate, publicKey)).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it.each([
    {
      name: 'a null event entry',
      mutate: (journal: RoomJournal): RoomJournal => ({
        ...journal,
        events: [null as unknown as JournalEvent, ...journal.events.slice(1)],
      }),
    },
    {
      name: 'an event without seq',
      mutate: (journal: RoomJournal): RoomJournal => ({
        ...journal,
        events: [
          { ...journal.events[0], seq: undefined as unknown as number },
          ...journal.events.slice(1),
        ],
      }),
    },
    {
      name: 'a non-numeric seq',
      mutate: (journal: RoomJournal): RoomJournal => ({
        ...journal,
        events: [
          { ...journal.events[0], seq: '1' as unknown as number },
          ...journal.events.slice(1),
        ],
      }),
    },
  ])('returns a malformed verdict for $name', async ({ mutate }) => {
    const malformed = mutate(await makeSignedJournal());

    await expect(verifySignedJournal(malformed, publicKey)).resolves.toEqual({
      ok: false,
      reason: 'malformed',
    });
  });
});
