---
tags: [wave-53, shared, report]
agent: A5
date: 2026-09-24
scope: mission-journal RS256 head signing
---

# Wave 53 A5 — Mission Journal Signing Report

## Forgeability proof (S1)

I independently reproduced the audit claim before changing code. Starting with
one genuine journal event whose original head was
`cb9e4c3f54a4db2639f72ea112d1a4742003c28b7a2eead7d9d0e64ff96c776f`,
I changed the event's actor/label and recomputed the canonical SHA-256 chain
using the current `journalEntryCanonical` and server `createHash('sha256')`.
The attacker-selected forged head was
`d23aee30d7cea523982042030a2d93b93184a2a2ac86f18a1fe230d110109ce2`.
The pre-fix `verifyJournalChain` returned:

```json
{"ok":true}
```

Thus a forged-but-self-consistent unsigned chain passed. An earlier proof
attempt retained the old head and returned
`{"ok":false,"reason":"tampered"}`; that demonstrated only the already-covered
lazy-tamper case, not the vulnerability. `src/shared/federatedRounds.ts` did
not expose a signing/verification helper, so it was not modified.

## Implemented

- Added optional `RoomJournal.chainHeadSig` in
  `src/shared/missionJournal.ts`, documented as a base64 RSA-SHA256 signature
  over the final chain-head string.
- Added WebCrypto-based `verifyJournalHeadSignature` and strict
  `verifySignedJournal(journal, publicKey)`.
- Extended `verifyJournalChain(journal, publicKey?)`: without a key its legacy
  chain-only behavior is unchanged; with a key, a present signature is checked
  and an invalid one is `bad-signature`. Chain divergence is always checked
  first and remains `tampered`.
- Strict mode returns `unsigned-head` for a valid but unsigned journal and
  rejects malformed/mismatched signatures as `bad-signature`.
- Added seven additive tests in `src/server/tests/journalSigning.test.ts`
  covering valid signing, unsigned compatibility/strict rejection, event,
  mirror, and head lazy tampering, invalid signatures, and the key regression:
  entries plus head recomputed while retaining the original signature. (A TDD
  sensitivity probe confirmed the chain-only verifier was `ok:true`; the
  final test covers it with signature verification enabled. This is not a
  claim that an unkeyed historical verifier can reject a recomputed fork.)

The signature input is exactly the ASCII `chainHead` value and uses
`RSASSA-PKCS1-v1_5` with SHA-256. This matches the server's existing
`createSign('RSA-SHA256')` RoundReceipt signing pattern in
`src/server/src/server.ts:1751-1754` and its test verification pattern in
`src/server/tests/federatedRounds.test.ts:176-182`.

## Lead wiring required (server.ts; not edited by A5)

At both live seal sites, compute the new head, then mirror the existing
RoundReceipt signer and set both `chainHead` and `chainHeadSig` before
persisting:

1. `D:\OrbitDeck\src\server\src\server.ts:540-543` —
   `journalRoomEvent`, event seal inside the `try` before `persistSession`.
2. `D:\OrbitDeck\src\server\src\server.ts:2925-2929` —
   sampled mirror seal before `persistSession`.

The exact RS256 operation should be:

```ts
const signer = createSign('RSA-SHA256');
signer.update(session.journal.chainHead);
session.journal.chainHeadSig = signer.sign(JWT_PRIVATE_KEY, 'base64');
session.journal.chainHeadSigAlgorithm = 'RS256';
```

This must be applied only when the existing `JWT_ALGO === 'RS256'` and
`JWT_PRIVATE_KEY` path is active. Because both paths advance the head on every
append, every newly exported RS256 journal must replace the prior signature
at the same point; retaining an old signature would intentionally fail strict
verification. Evidence consumers should call
`verifySignedJournal(journal, JWT_PUBLIC_KEY)` for new exports and may retain
`verifyJournalChain(journal)` only for explicitly legacy fixtures.

## Verification

Required commands and their real exit codes:

```text
src/web: npx tsc -b; echo "REAL-EXIT $?"
REAL-EXIT 0

src/server: npx vitest run tests/journalSigning.test.ts --no-file-parallelism; echo "REAL-EXIT $?"
Test Files  1 passed (1)
Tests       7 passed (7)
REAL-EXIT 0
```

An additional server source type check also passed:

```text
src/server: npx tsc --noEmit; echo "REAL-EXIT $?"
REAL-EXIT 0
```

No packages were installed and no commit was created.
