# Wave 4 — G4: named, durable identities for TRAINEE seats

Branch: `feat/g4-named-trainee-seats` (already checked out). Division: platform.
Date: 2026-11-25.

## Outcome

A trainee seat provisioned through the commercial layer can now sign in on the
live gateway and receive **its provisioned `operatorId`** — stable across
re-mints, with AAR history following it. The anonymous `op-<uuid>` trial path is
unchanged.

## Root cause (the defect was one layer below the brief)

The brief located the gap at `src/server/src/server.ts:2638-2731` — the
trusted-name path entered only for privileged roles. That code is real, but it
was **not** the binding constraint for G4.

The commercial layer already mints account-scoped tokens on
`POST /api/commercial/session` (`src/server/src/routes/commercial.ts:390-430`)
carrying `{ operatorId, role, callsign, accountId }`, with `operatorId` taken
from `store.provisionSeat` (`src/server/src/commercial/accounts.ts:689-745`,
which mints `seat-<uuid>` per seat — stable for the seat's lifetime).

**But `registerCommercialRoutes` was never called from `server.ts`.** The
registrar existed, was fully unit-tested against a hand-built Express app, and
was imported by nothing in the live gateway. `/api/commercial/*` answered 404 on
the shipped server. So a named trainee seat could be *provisioned* in the ledger
and could never *sign in*: the capability existed in modules, not in the build.

`docs/pricing.md` §8.4 claims registration "in `src/server/src/server.ts:4287`",
and `.adoption-drafts/facts/F10.json` records the same claim as `verified` at
`:4218-4241`. Neither line exists — `server.ts` was 3851 lines at HEAD and the
call was absent. The claim was stale, not merely imprecise.

## Deterministic signal (before the fix)

Test: `a trainee seat provisioned through the commercial layer keeps its named operatorId across a re-mint, and its AAR follows it (1)(2)(3)`

```
FAIL tests/g4NamedTraineeSeats.test.ts
AssertionError: {"error":"Not found"}: expected 404 to be 201
 ❯ tests/g4NamedTraineeSeats.test.ts:121  (POST /api/commercial/account)
Test Files  1 failed (1) | Tests  1 failed | 1 passed (2)
```

The 404 is the gateway itself — not a fixture, not a mock. The suite boots the
real `__test__.server` handle, the same one `sec01OperatorIdSpoofing.test.ts`
drives.

## The fix

`src/server/src/server.ts` only (+45 lines, no deletions):

1. Imports `registerCommercialRoutes`, `commercialAccounts`,
   `createBillingEventSink`.
2. **Mounts the route group** after the body parsers and before the JSON 404
   catch-all, with production dependencies (real store, real billing sink,
   `verifyAuthHeader`, `signMissionToken`, `BILLING_WEBHOOK_SECRET` from env,
   and `countAccountSeats` from the store).
3. **Pre-mounts `express.raw()` on `/api/commercial/billing/webhook`** *before*
   the global `express.json()`. Without this, once mounted, body-parser would
   set `req._body`, the route's own `express.raw()` would skip, and the HMAC
   would be computed over zero bytes. The existing suite documents that exact
   failure as "DOCUMENTS A BUG"; the new test proves it now works.

`countAccountRooms` is deliberately omitted: `RoomSession` has `createdBy` (an
operator) and no account dimension, so there is no honest per-account room
count. Omitting it makes the usage report say "unavailable" instead of a wrong
zero.

### Why nothing was needed in the mint path

`POST /api/auth/token` was left untouched. A trainee should *not* be able to
name itself there — that is SEC-01, and `sec01OperatorIdSpoofing.test.ts`
correctly pins the server-override. The organisation-scoped named identity
belongs on the authenticated commercial sign-in, which is where it already was.
The brief's item 1 is satisfied by reaching that path, not by widening the
anonymous mint.

## Test added

`src/server/tests/g4NamedTraineeSeats.test.ts` — 3 tests:

1. `a trainee seat provisioned through the commercial layer keeps its named
   operatorId across a re-mint, and its AAR follows it (1)(2)(3)` — **the
   failing-then-passing test**. Provisions an org + named trainee via
   `/api/commercial/account`, signs in, asserts the JWT's `operatorId` equals
   the provisioned `seat-*` id (not `op-*`), asserts `accountId` pointer and
   role, asserts entitlements resolve per request with `named: true` /
   `trial: false` / `planId: 'community'`, files an AAR, signs in a second time,
   and asserts the second token carries the same `operatorId` and that the AAR
   is visible with `ownerOperatorId` equal to it.
2. `the anonymous op-<uuid> trial path still mints a fresh server identity (4)`
   — unchanged-behaviour guard; passes before and after.
3. `the billing webhook verifies its HMAC over the raw bytes under the real
   gateway` — proves the pre-parser capture works, which the shipped wiring
   could not previously do.

## Gate evidence (server only; this wave touched no web file)

Sequential, `D:\OrbitDeck\src\server`:

| Gate | Command | Exit | Result |
|---|---|---|---|
| Typecheck | `npx tsc --noEmit` | 0 | clean |
| Tests | `npx vitest run --no-file-parallelism` | 0 | 79 files passed, **865 tests passed**, 0 failed |

Baseline was 862 (wave-1). Wave 4 adds 3 → 865. No test weakened or deleted.

## What a named trainee seat can now do that it could not before

Before: a trainee provisioned as a named seat in the commercial ledger had no
reachable sign-in route on the live server — `/api/commercial/session` returned
404. The only seeded identities were the anonymous `op-<uuid>` per mint, so a
reload produced a new operator with an empty AAR history.

After: that seat POSTs its email/password to `/api/commercial/session`, receives
a mission token whose `operatorId` is the seat's provisioning-time id and whose
`accountId` pointer resolves its organisation's plan/status/seat limits on every
request, and every AAR it files is stamped with that same id. Reload, sign in
again, same identity, same history — organisation-scoped, and the ownership
gates at the AAR routes (`record.ownerOperatorId === claims.operatorId`) match
unchanged because the named id flows through the existing claim.

## Not verified / risks

- **Web gates not run.** Only `src/server/**` changed; no web file touched. I
  did not run `tsc -b`, web vitest, or `npm run build`. The commander should run
  the full sequence before committing.
- **`docs/pricing.md` §8.4 is now stale in the other direction** — it cites
  `server.ts:4287` for the registration that, as of this wave, actually exists
  at ~`:3622`. I did not edit the doc (docs truth is not this division's file
  set and `F10.json` is an adoption draft). A docs-truth pass should update both.
- **Billing webhook has no secret configured in any checked-in env.** The mount
  passes `process.env.BILLING_WEBHOOK_SECRET || ''`; with an empty secret the
  route refuses 503 by design. That is correct fail-closed behaviour, but no
  deployment currently sets it — worth confirming with ops before claiming
  billing is live.
- **`GET /api/commercial/usage` reports `liveRooms: null`** because
  `countAccountRooms` is omitted (no account dimension on rooms). Intended, but
  it means the usage report is partial for now.
- **Pre-existing, not introduced here:** the billing webhook is registered with
  its raw parser pre-mounted, but nothing rate-limits it separately from the
  global limiter. Out of scope for G4.
- **`vitest --coverage` not run**, so the floors were not re-checked. The
  default `test` script runs without coverage.
- No `git commit` / `push` / `reset` performed, per fleet rules. Candidate diff:
  `src/server/src/server.ts` (+45), plus the new test file.

## Files changed

| Path | Change |
|---|---|
| `D:\OrbitDeck\src\server\src\server.ts` | +45: import + mount the commercial route group; pre-mount raw body parser for the billing webhook |
| `D:\OrbitDeck\src\server\tests\g4NamedTraineeSeats.test.ts` | new: 3 tests proving named trainee durability, anonymous-path preservation, webhook raw-body fix |
