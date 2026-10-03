---
title: "Wave53-A3-mirror-report"
date: 2026-09-24
tags: [wave-53, state, report]
---

# Wave 53 — A3 FOLLOW mirror tear

## Scope and verification of the audit claim

The audit note `OrbitDeckVault/50 Analysis/State Folder Audit 2026-09-23.md`
identifies issue 1.1 as HIGH: the follower's live local transport callback
unconditionally ingested local physics while `onMirrorState` ingested the host
on the same state path. The existing room suite drove only the mirror handler
and never started the ticker, so the competing writer was untested. This was
re-verified in the current source before the fix.

## Changes

- `src/web/src/state/twinStore.ts:168-179` — the local transport remains
  running, but its snapshot callback now returns immediately when
  `this.following` is true. It therefore cannot update `lastState`, ring data,
  presentation history, alarms, mission epoch, or the render snapshot. The
  existing `!this.following` fourth argument remains on the non-follower
  ingest call, preserving the prior audio-announcement behavior there.
  `stopFollowing()` leaves the transport live, so the next local snapshot is
  ingested and local state resumes.
- `src/web/tests/unit/twinStoreRoom.test.ts:103-158` — additive regression test
  starts the real ticker under fake timers, seeds a host mirror, advances one
  local tick, and proves both `getLastState()` and the shared snapshot remain
  unchanged. It then proves a subsequent host mirror still updates state while
  the ticker runs, and stops FOLLOW before pushing a local snapshot to prove
  ingestion resumes. Existing assertions were not changed or weakened.

## Verification commands and real exit codes

Run from `D:\OrbitDeck\src\web`; the required final commands were run in order.

1. `npx tsc -b; echo "REAL-EXIT $?"` → **REAL-EXIT 2**.
   It first completed with REAL-EXIT 0 before concurrent changes appeared, but
   the final run failed in the out-of-scope shared file
   `../shared/missionJournal.ts:201` because its `Uint8Array<ArrayBufferLike>`
   was not assignable to Web Crypto `BufferSource`.
2. `npx tsc --noEmit -p tsconfig.tests.json; echo "REAL-EXIT $?"`
   → **REAL-EXIT 2**. The only diagnostics were in the concurrently added
   out-of-scope `tests/unit/spacecraftTleIntegrity.test.ts:44-45` (`string |
   undefined` passed where `string` is required).
3. `npx vitest run tests/unit/twinStoreRoom.test.ts --no-file-parallelism;
   echo "REAL-EXIT $?"` → **REAL-EXIT 0**; 1 file passed, 7/7 tests passed.

A pre-fix run of the same room suite also passed 6/6, confirming it did not
exercise the live local writer. `git diff --check` for the two scoped code/test
files found no whitespace errors (only the repository's LF-to-CRLF notices).

## Not done

- No dependencies were installed and no commit was created.
- No out-of-scope concurrent TypeScript failures were modified.
- Paused-follower semantics and a longer multi-tick stress assertion were not
  added; this wave's required local-tick, mirror, and resume paths are covered.
