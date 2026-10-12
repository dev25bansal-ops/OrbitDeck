/**
 * ADVERSARIAL VERIFICATION of the mission journal's tamper-evidence.
 *
 * `missionJournal.ts` claims its recomputed chain head matches the published
 * `chainHead` "if and only if no entry was inserted, dropped, or altered". The
 * other journal suites test the machinery; this one attacks the CLAIM, building a
 * genuine signed chain and then mutating exactly one thing per case.
 *
 * Two cases in the first run of this file failed for reasons that had nothing to
 * do with tampering, and both looked exactly like success:
 *   - the chain seed was `'genesis'` instead of the server's `'GENESIS'`, so an
 *     INTACT journal reported `tampered`;
 *   - `mirrors` was omitted, so `verifyJournalHead`'s array check returned
 *     `malformed` for every case — five "rejections" that proved nothing.
 * Hence the rule this file follows: every assertion names the REASON, not just
 * `ok === false`. A rejection for the wrong reason is not evidence.
 */
import { describe, it, expect } from 'vitest';
import {
  journalEntryCanonical,
  sha256Hex,
  verifyJournalChain,
  signJournalHeadSignature,
  type JournalEvent,
} from '../../src/shared/missionJournal';

const ev = (seq: number, over: Partial<JournalEvent> = {}): JournalEvent => ({
  seq,
  ts: 1_700_000_000_000 + seq * 1000,
  kind: 'inject',
  actor: 'op-1',
  role: 'instructor',
  faultType: 'battery_thermal',
  ...over,
});

/**
 * `mirrors` is REQUIRED alongside `events` — `verifyJournalHead` returns
 * `malformed` when either is not an array. A probe that omits it makes every
 * tamper case fail for the wrong reason, which looks identical to "tampering is
 * detected" while proving nothing. This is the vacuous-test shape again.
 */
/**
 * Seal a chain EXACTLY as the server does (src/server/src/server.ts:598):
 *
 *     chainHead = sha256(journalEntryCanonical(entry, 'event', chainHead))
 *
 * seeded with the literal `'GENESIS'` (server.ts:2854). Two things bite if you
 * get this wrong: the canonical form is `JSON.stringify({kind, prevHead,
 * payload})` — NOT string concatenation — and the seed is upper-case `GENESIS`.
 * Build it any other way and an intact journal reports `tampered`, which is
 * indistinguishable from real tampering.
 */
const buildChain = async (events: JournalEvent[]) => {
  const { generateKeyPairSync } = await import('node:crypto');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  let prev = 'GENESIS';
  for (const e of events) {
    prev = await sha256Hex(journalEntryCanonical(e, 'event', prev));
  }
  const chainHead = prev;
  const chainHeadSig =
    (await signJournalHeadSignature(chainHead, privateKey as string)) ?? undefined;
  return { events, mirrors: [], chainHead, chainHeadSig, __pub: publicKey as string };
};

describe('journal tamper evidence', () => {
  it('an intact signed chain verifies', async () => {
    const j = await buildChain([ev(1), ev(2), ev(3)]);
    const v = await verifyJournalChain({ ...j, mirrors: [] }, j.__pub);
    expect(v).toEqual({ ok: true });
  });

  it('an ALTERED payload is rejected as tampered', async () => {
    const j = await buildChain([ev(1), ev(2), ev(3)]);
    const tampered = { ...j, events: [ev(1), ev(2, { intensity: 99 }), ev(3)] };
    const v = await verifyJournalChain({ ...tampered, mirrors: [] }, j.__pub);
    expect(v).toEqual({ ok: false, reason: 'tampered' });
  });

  it('a DROPPED entry is rejected as tampered', async () => {
    const j = await buildChain([ev(1), ev(2), ev(3)]);
    const tampered = { ...j, events: [ev(1), ev(3)] };
    const v = await verifyJournalChain({ ...tampered, mirrors: [] }, j.__pub);
    expect(v).toEqual({ ok: false, reason: 'tampered' });
  });

  it('an INSERTED entry is rejected as tampered', async () => {
    const j = await buildChain([ev(1), ev(2), ev(3)]);
    const tampered = { ...j, events: [ev(1), ev(2), ev(3), ev(4)] };
    const v = await verifyJournalChain({ ...tampered, mirrors: [] }, j.__pub);
    expect(v).toEqual({ ok: false, reason: 'tampered' });
  });

  it('a REORDERED chain is rejected as malformed (structural, not hash)', async () => {
    // The verdict is `malformed`, not `tampered`, and that is the correct design
    // rather than a gap: `verifyJournalHead` first requires `seq` to be a strictly
    // increasing safe integer per array (missionJournal.ts:353-363), so a
    // reorder is caught structurally before the hash is ever recomputed. The
    // claim being tested is "a reorder does not verify", not which reason it
    // carries. Asserting `tampered` here would be asserting a reason the verifier
    // deliberately does not reach.
    const j = await buildChain([ev(1), ev(2), ev(3)]);
    const tampered = { ...j, events: [ev(3), ev(1), ev(2)] };
    const v = await verifyJournalChain({ ...tampered, mirrors: [] }, j.__pub);
    expect(v.ok).toBe(false);
    expect(v.reason).toBe('malformed');
  });

  it('a forged chainHead is rejected', async () => {
    const j = await buildChain([ev(1), ev(2), ev(3)]);
    const tampered = { ...j, chainHead: await sha256Hex('forged') };
    const v = await verifyJournalChain({ ...tampered, mirrors: [] }, j.__pub);
    expect(v.ok).toBe(false);
    expect(v.reason).not.toBe('malformed');
  });

  it('a signature presented WITHOUT a public key is refused, not rendered verified', async () => {
    const j = await buildChain([ev(1)]);
    const v = await verifyJournalChain({ ...j, mirrors: [] });
    expect(v.ok).toBe(false);
    expect(v.reason).toBe('gateway-key-unavailable');
  });
});