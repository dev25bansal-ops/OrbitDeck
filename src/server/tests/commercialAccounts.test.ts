/**
 * COMMERCIAL ACCOUNTS — filesystem tests for the account + named-seat ledger.
 *
 * Every case runs against a TEMPORARY data directory (`ORBITDECK_DATA_DIR`),
 * so a real deployment's ledger is never opened, read or overwritten. The
 * data dir is read AT CALL TIME by `getDataDir()`, so the environment
 * variable is set per case and the module never has to be re-imported.
 *
 * The properties under test are the ones a customer would notice if they
 * broke:
 *
 *   • the password never reaches the disk in clear;
 *   • the document is written atomically, so a reader sees the old
 *     COMPLETE document or the new COMPLETE one — never half of one;
 *   • a seat that was refused is not half-created;
 *   • a plan change takes effect on the NEXT resolve. That is the whole
 *     reason the store keeps NO in-memory cache: a stale cache here means
 *     a customer keeps a plan they no longer pay for.
 *
 * One assertion is PLATFORM-DEPENDENT and says so out loud: the 0600 file
 * mode is a POSIX guarantee. Windows has no POSIX mode bits — Node reports
 * 0666 for a writable file regardless of the `mode` argument, and the
 * source's post-rename `chmod` is a documented no-op there. The test
 * therefore asserts the POSIX invariant where the platform can express it
 * and asserts the source's DECLARED mode everywhere.
 */

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  applyAccountChange,
  assertStatusTransition,
  commercialAccounts,
  countSeats,
  createAccount,
  findAccountByEmail,
  getAccount,
  getCommercialStorePath,
  hashPassword,
  listAccounts,
  listLedgerEvents,
  provisionSeat,
  resolveEntitlementsForSeat,
  setAccountExpiry,
  setAccountPlan,
  setAccountStatus,
  verifyPassword,
  verifySeatPassword,
  COMMERCIAL_STORE_FILE_MODE,
  type CommercialAccount,
} from '../src/commercial/accounts.js';

const IS_WINDOWS = process.platform === 'win32';
const PASSWORD = 'correct horse battery staple';

/** The temporary roots created for this file, removed in `afterAll`. */
const tempRoots: string[] = [];

/**
 * Point the store at a fresh empty directory and return its path.
 * A fresh directory per case means no case can see another's state.
 */
function useTempDataDir(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-commercial-'));
  tempRoots.push(root);
  process.env.ORBITDECK_DATA_DIR = root;
  return root;
}

afterAll(() => {
  for (const root of tempRoots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  delete process.env.ORBITDECK_DATA_DIR;
});

/** Read the on-disk document as raw text (not parsed). */
function readStoreText(): string {
  return fs.readFileSync(getCommercialStorePath(), 'utf8');
}

/** Read the on-disk document, parsed. */
function readStoreJson(): { version: number; accounts: unknown[]; events: unknown[] } {
  return JSON.parse(readStoreText()) as { version: number; accounts: unknown[]; events: unknown[] };
}

// ─── Round-trip and the password on disk ─────────────────────────────────────

describe('commercial/accounts — createAccount / getAccount', () => {
  beforeEach(() => {
    useTempDataDir();
  });

  it('round-trips an account through createAccount and getAccount', async () => {
    const created = await createAccount({ name: 'Aerospace Test Group' });
    expect(created.accountId).toMatch(/^acc-/);
    expect(created.name).toBe('Aerospace Test Group');
    expect(created.planId).toBe('community');
    expect(created.status).toBe('active');
    expect(created.seats).toEqual([]);

    const read = await getAccount(created.accountId);
    expect(read).not.toBeNull();
    expect(read!.accountId).toBe(created.accountId);
    expect(read!.name).toBe('Aerospace Test Group');
    expect(read!.planId).toBe('community');
    expect(read!.status).toBe('active');
    expect(read!.createdAt).toBe(created.createdAt);
  });

  it('returns null for an unknown account', async () => {
    expect(await getAccount('acc-does-not-exist')).toBeNull();
  });

  it('never writes the plaintext password to disk', async () => {
    const account = await createAccount({ name: 'Password Group' });
    await provisionSeat(account.accountId, {
      email: 'chief@example.test',
      password: PASSWORD,
    });

    const text = readStoreText();
    expect(text).not.toContain(PASSWORD);
    // The hash and the salt ARE there — they are what the login uses.
    expect(text).toContain('passwordHash');
    expect(text).toContain('passwordSalt');
    // ...and the hash is not the password in any form.
    expect(text).not.toContain('"password"');
  });

  it('finds the account that holds a named seat by email, case-insensitively', async () => {
    const account = await createAccount({ name: 'Lookup Group' });
    await provisionSeat(account.accountId, { email: 'Pilot@Example.test', password: PASSWORD });
    const found = await findAccountByEmail('pilot@example.test');
    expect(found?.accountId).toBe(account.accountId);
  });
});

// ─── Password hashing ────────────────────────────────────────────────────────

describe('commercial/accounts — password hashing', () => {
  it('produces a different salt AND hash for the SAME password twice', async () => {
    const first = await hashPassword(PASSWORD);
    const second = await hashPassword(PASSWORD);
    expect(first.salt).not.toBe(second.salt);
    expect(first.hash).not.toBe(second.hash);
    // The salt is what makes them differ — the same salt over the same
    // password would produce the same hash, and the ledger could then be
    // attacked with one precomputed table across accounts.
    expect(first.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(first.hash).toMatch(/^[0-9a-f]{128}$/);
  });

  it('accepts the right password and rejects a wrong one', async () => {
    const { hash, salt } = await hashPassword(PASSWORD);
    expect(await verifyPassword(PASSWORD, salt, hash)).toBe(true);
    expect(await verifyPassword('wrong password entirely', salt, hash)).toBe(false);
  });

  it('rejects a same-length wrong password', async () => {
    // A same-length wrong password is the case a naive length check would
    // let through; it must fail the constant-time comparison, not pass it.
    const { hash, salt } = await hashPassword(PASSWORD);
    const sameLengthWrong = 'Correct horse battery staplE';
    expect(sameLengthWrong).toHaveLength(PASSWORD.length);
    expect(await verifyPassword(sameLengthWrong, salt, hash)).toBe(false);
  });

  it('rejects a corrupt or foreign hash without throwing', async () => {
    const { salt } = await hashPassword(PASSWORD);
    expect(await verifyPassword(PASSWORD, salt, 'not-a-hex-digest')).toBe(false);
    expect(await verifyPassword(PASSWORD, salt, '')).toBe(false);
  });

  it('refuses to provision a seat with a password under 12 characters', async () => {
    const account = await createAccount({ name: 'Short Password Group' });
    await expect(
      provisionSeat(account.accountId, { email: 'short@example.test', password: 'short' }),
    ).rejects.toMatchObject({ code: 'ENTITLEMENT_DENIED', status: 400 });
  });

  it('verifies a seat password and refuses a wrong one', async () => {
    const account = await createAccount({ name: 'Login Group' });
    await provisionSeat(account.accountId, { email: 'login@example.test', password: PASSWORD });
    const ok = await verifySeatPassword('login@example.test', PASSWORD);
    expect(ok?.account.accountId).toBe(account.accountId);
    expect(await verifySeatPassword('login@example.test', 'not the password')).toBeNull();
    // A missing email and a wrong password are indistinguishable to the
    // caller, so the response cannot disclose which addresses hold seats.
    expect(await verifySeatPassword('nobody@example.test', PASSWORD)).toBeNull();
  });
});

// ─── File mode and atomicity ────────────────────────────────────────────────

describe('commercial/accounts — the document on disk', () => {
  beforeEach(() => {
    useTempDataDir();
  });

  it('writes the document with mode 0600', async () => {
    await createAccount({ name: 'Mode Group' });
    const mode = fs.statSync(getCommercialStorePath()).mode & 0o777;

    // The source's DECLARED mode — the contract the code states, and the
    // one POSIX enforces.
    expect(COMMERCIAL_STORE_FILE_MODE).toBe(0o600);

    if (IS_WINDOWS) {
      // PLATFORM LIMITATION, not a source defect: Windows has no POSIX
      // mode bits. Node synthesises 0666 for a writable file whatever
      // `mode` was passed, and `fs.chmod` on Windows only toggles the
      // read-only attribute — so the source's post-rename chmod is a
      // documented no-op there (see `writeStore`). The 0600 guarantee is
      // therefore a POSIX guarantee and can only be asserted on POSIX.
      expect(mode).toBe(0o666);
    } else {
      expect(mode).toBe(0o600);
    }
  });

  it('writes atomically: no tmp file is left behind and the target is valid JSON', async () => {
    await createAccount({ name: 'Atomic Group' });
    await provisionSeat((await listAccounts())[0]!.accountId, {
      email: 'atomic@example.test',
      password: PASSWORD,
    });

    const dir = path.dirname(getCommercialStorePath());
    const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    // A leftover tmp file means the rename never happened — the reader
    // would be looking at a stale document.
    expect(leftovers).toEqual([]);

    // The target is the complete, parseable document.
    const parsed = readStoreJson();
    expect(parsed.version).toBe(1);
    expect(parsed.accounts).toHaveLength(1);
    expect(parsed.events.length).toBeGreaterThan(0);
  });

  it('keeps the previous document intact when a read finds a corrupt file', async () => {
    const account = await createAccount({ name: 'Corrupt Group' });
    const path_ = getCommercialStorePath();
    fs.writeFileSync(path_, '{ this is not json', 'utf8');
    // The store fails CLOSED: a corrupt ledger is not silently reset,
    // because the next write would destroy real customer state.
    await expect(getAccount(account.accountId)).rejects.toMatchObject({
      code: 'ENTITLEMENT_DENIED',
      status: 500,
    });
  });
});

// ─── The seat limit ──────────────────────────────────────────────────────────

describe('commercial/accounts — the named-seat limit', () => {
  beforeEach(() => {
    useTempDataDir();
  });

  it('refuses a seat beyond the plan cap with PLAN_LIMIT_SEATS and does NOT create it', async () => {
    // The community tier publishes 2 named seats.
    const account = await createAccount({ name: 'Roster Group' });
    await provisionSeat(account.accountId, { email: 'one@example.test', password: PASSWORD });
    await provisionSeat(account.accountId, { email: 'two@example.test', password: PASSWORD });

    const refusal = await provisionSeat(account.accountId, {
      email: 'three@example.test',
      password: PASSWORD,
    }).then(
      () => null,
      (err: unknown) => err as { code: string; status: number; message: string },
    );

    expect(refusal).not.toBeNull();
    expect(refusal!.code).toBe('PLAN_LIMIT_SEATS');
    expect(refusal!.status).toBe(403);

    // The store must not half-apply: the refused seat does not exist, in
    // the returned account OR on disk.
    const after = await getAccount(account.accountId);
    expect(after!.seats).toHaveLength(2);
    expect(await countSeats(account.accountId)).toBe(2);
    expect((readStoreJson().accounts[0] as CommercialAccount).seats).toHaveLength(2);
  });

  it('refuses a duplicate email rather than creating a second seat', async () => {
    const account = await createAccount({ name: 'Duplicate Group' });
    await provisionSeat(account.accountId, { email: 'dup@example.test', password: PASSWORD });
    const refusal = await provisionSeat(account.accountId, {
      email: 'DUP@example.test',
      password: PASSWORD,
    }).then(
      () => null,
      (err: unknown) => err as { code: string; status: number },
    );
    expect(refusal!.status).toBe(409);
    expect(await countSeats(account.accountId)).toBe(1);
  });
});

// ─── No stale cache ──────────────────────────────────────────────────────────

describe('commercial/accounts — a plan change takes effect on the NEXT resolve', () => {
  beforeEach(() => {
    useTempDataDir();
  });

  it('resolves the NEW plan limits immediately after the plan changes', async () => {
    const account = await createAccount({ name: 'Downgrade Group', planId: 'university' });
    const seat = await provisionSeat(account.accountId, {
      email: 'downgrade@example.test',
      password: PASSWORD,
    });

    // BEFORE: the university tier's generous seat cap.
    const before = await resolveEntitlementsForSeat(seat.operatorId, account.accountId);
    expect(before.planId).toBe('university');
    expect(before.limits.maxNamedSeats).toBe(25);
    expect(before.features).toContain('apiAccess');

    // The customer downgrades.
    const change = await setAccountPlan(account.accountId, 'community');
    expect(change.applied).toBe(true);

    // AFTER: the very next resolve sees the new tier. The store keeps NO
    // in-memory cache precisely so that a stale one cannot hand a customer
    // a plan they no longer pay for.
    const after = await resolveEntitlementsForSeat(seat.operatorId, account.accountId);
    expect(after.planId).toBe('community');
    expect(after.limits.maxNamedSeats).toBe(2);
    expect(after.features).not.toContain('apiAccess');
    expect(after.features).toContain('scenarioAuthoring');
  });

  it('takes a suspension effect on the next resolve too', async () => {
    const account = await createAccount({ name: 'Suspension Group', planId: 'pro' });
    const seat = await provisionSeat(account.accountId, {
      email: 'suspend@example.test',
      password: PASSWORD,
    });
    expect((await resolveEntitlementsForSeat(seat.operatorId, account.accountId)).status).toBe('active');

    const change = await setAccountStatus(account.accountId, 'suspended');
    expect(change.applied).toBe(true);

    const after = await resolveEntitlementsForSeat(seat.operatorId, account.accountId);
    expect(after.status).toBe('suspended');
    // The records stay readable; only the paid capabilities are withheld.
    expect(after.features).not.toContain('apiAccess');
  });

  it('resolves a seat with no account as a TRIAL seat', async () => {
    const account = await createAccount({ name: 'Trial Group' });
    const seat = await provisionSeat(account.accountId, {
      email: 'trial@example.test',
      password: PASSWORD,
    });
    const asTrial = await resolveEntitlementsForSeat(seat.operatorId, null);
    expect(asTrial.trial).toBe(true);
    expect(asTrial.status).toBe('trial');
    // The platform defaults, not the community tier's caps.
    expect(asTrial.limits.maxRooms).toBe(8);
    expect(asTrial.limits.maxTraineesPerRoom).toBe(16);
  });
});

// ─── Status transitions ──────────────────────────────────────────────────────

describe('commercial/accounts — status transitions', () => {
  beforeEach(() => {
    useTempDataDir();
  });

  it('rejects an ILLEGAL transition (cancelled → suspended)', async () => {
    const account = await createAccount({ name: 'Closed Group' });
    expect((await setAccountStatus(account.accountId, 'cancelled')).applied).toBe(true);

    const illegal = await setAccountStatus(account.accountId, 'suspended');
    expect(illegal.applied).toBe(false);
    expect(illegal.reason).toBeTruthy();
    // The refusal did not change the state.
    expect((await getAccount(account.accountId))!.status).toBe('cancelled');
  });

  it('accepts a LEGAL transition (active → suspended)', async () => {
    const account = await createAccount({ name: 'Paused Group' });
    const legal = await setAccountStatus(account.accountId, 'suspended');
    expect(legal.applied).toBe(true);
    expect(legal.account?.status).toBe('suspended');
    expect((await getAccount(account.accountId))!.status).toBe('suspended');
  });

  it('states the legal transition set in assertStatusTransition', () => {
    expect(assertStatusTransition('active', 'suspended').allowed).toBe(true);
    expect(assertStatusTransition('active', 'cancelled').allowed).toBe(true);
    expect(assertStatusTransition('suspended', 'active').allowed).toBe(true);
    // A closed account does not drift back into suspension.
    expect(assertStatusTransition('cancelled', 'suspended').allowed).toBe(false);
    // Reactivating a cancelled account needs a paid period behind it.
    expect(assertStatusTransition('cancelled', 'active').allowed).toBe(false);
    expect(assertStatusTransition('cancelled', 'active', '2026-12-31T00:00:00.000Z').allowed).toBe(true);
  });

  it('sets and clears the expiry', async () => {
    const account = await createAccount({ name: 'Expiry Group' });
    const expiry = '2026-06-30T00:00:00.000Z';
    expect((await setAccountExpiry(account.accountId, expiry)).applied).toBe(true);
    expect((await getAccount(account.accountId))!.expiresAt).toBe(expiry);
    expect((await setAccountExpiry(account.accountId, null)).applied).toBe(true);
    expect((await getAccount(account.accountId))!.expiresAt).toBeNull();
  });
});

// ─── The ledger ──────────────────────────────────────────────────────────────

describe('commercial/accounts — the ledger', () => {
  beforeEach(() => {
    useTempDataDir();
  });

  it('records the changes in order', async () => {
    const account = await createAccount({ name: 'Ledger Group' });
    await provisionSeat(account.accountId, { email: 'ledger@example.test', password: PASSWORD });
    await setAccountPlan(account.accountId, 'university');
    await setAccountStatus(account.accountId, 'suspended');

    const events = await listLedgerEvents(account.accountId);
    expect(events.map((e) => e.kind)).toEqual([
      'account.created',
      'seat.provisioned',
      'account.plan_changed',
      'account.status_changed',
    ]);
    // Every entry names the account it belongs to and carries a detail.
    for (const event of events) {
      expect(event.accountId).toBe(account.accountId);
      expect(event.detail).toBeTypeOf('object');
    }
  });

  it('scopes the ledger to one account', async () => {
    const first = await createAccount({ name: 'First Group' });
    const second = await createAccount({ name: 'Second Group' });
    const firstEvents = await listLedgerEvents(first.accountId);
    const secondEvents = await listLedgerEvents(second.accountId);
    expect(firstEvents.length).toBeGreaterThan(0);
    expect(secondEvents.length).toBeGreaterThan(0);
    for (const event of firstEvents) {
      expect(event.accountId).toBe(first.accountId);
    }
    // The unscoped list holds both.
    expect((await listLedgerEvents()).length).toBe(firstEvents.length + secondEvents.length);
  });

  it('applies a change and its ledger entry in one write, and refuses a replay', async () => {
    const account = await createAccount({ name: 'Dedupe Group' });
    const event = {
      id: 'evt-1',
      at: new Date().toISOString(),
      kind: 'billing.invoice.paid',
      accountId: account.accountId,
      dedupeKey: 'provider-event-1',
      detail: { providerEventId: 'provider-event-1' },
    };

    const first = await applyAccountChange(
      { accountId: account.accountId, planId: 'pro' },
      event,
    );
    expect(first.applied).toBe(true);
    expect(first.duplicate).toBe(false);
    expect((await getAccount(account.accountId))!.planId).toBe('pro');

    // The SAME provider event arriving again changes the account once.
    const replay = await applyAccountChange(
      { accountId: account.accountId, planId: 'community' },
      { ...event, id: 'evt-2' },
    );
    expect(replay.duplicate).toBe(true);
    expect(replay.applied).toBe(false);
    expect((await getAccount(account.accountId))!.planId).toBe('pro');
  });
});

// ─── The serialized write queue ──────────────────────────────────────────────

describe('commercial/accounts — concurrent writes', () => {
  beforeEach(() => {
    useTempDataDir();
  });

  it('does NOT corrupt the document when five accounts are created at once', async () => {
    const created = await Promise.all(
      Array.from({ length: 5 }, (_unused, index) =>
        createAccount({ name: `Parallel Group ${index}` }),
      ),
    );

    // The document still parses.
    const parsed = readStoreJson();
    expect(parsed.version).toBe(1);
    // ...and EVERY one of the five accounts is in it. The serialized write
    // queue is what makes this true: each read-modify-write is queued, so
    // no two of them read the same document and one overwrites the other.
    expect(parsed.accounts).toHaveLength(5);
    const names = (parsed.accounts as CommercialAccount[]).map((a) => a.name).sort();
    expect(names).toEqual([
      'Parallel Group 0',
      'Parallel Group 1',
      'Parallel Group 2',
      'Parallel Group 3',
      'Parallel Group 4',
    ]);
    // The in-memory view agrees with the disk.
    const listed = await listAccounts();
    expect(listed).toHaveLength(5);
    for (const account of created) {
      expect((await getAccount(account.accountId))?.accountId).toBe(account.accountId);
    }
  });

  it('keeps every seat when seats are provisioned concurrently', async () => {
    const account = await createAccount({ name: 'Parallel Seats Group', planId: 'pro' });
    await Promise.all(
      Array.from({ length: 5 }, (_unused, index) =>
        provisionSeat(account.accountId, {
          email: `seat${index}@example.test`,
          password: PASSWORD,
        }),
      ),
    );
    expect(await countSeats(account.accountId)).toBe(5);
    expect((await getAccount(account.accountId))!.seats).toHaveLength(5);
    expect(readStoreJson().accounts).toHaveLength(1);
  });
});

// ─── The store object ────────────────────────────────────────────────────────

describe('commercial/accounts — the injected store surface', () => {
  beforeEach(() => {
    useTempDataDir();
  });

  it('exposes the same behaviour through the injected store object', async () => {
    const account = await commercialAccounts.createAccount({ name: 'Injected Group' });
    const seat = await commercialAccounts.provisionSeat(account.accountId, {
      email: 'injected@example.test',
      password: PASSWORD,
    });
    expect((await commercialAccounts.getAccount(account.accountId))?.name).toBe('Injected Group');
    expect((await commercialAccounts.findAccountByOperatorId(seat.operatorId))?.seat.email).toBe(
      'injected@example.test',
    );
    expect((await commercialAccounts.resolveEntitlementsForSeat(seat.operatorId, account.accountId)).planId).toBe(
      'community',
    );
  });
});
