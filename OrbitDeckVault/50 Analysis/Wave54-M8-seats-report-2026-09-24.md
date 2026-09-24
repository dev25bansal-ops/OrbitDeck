---
tags: [wave-54, mcc, report]
---

# Wave 54 M8 — operator-seat handover (seats) — completion report 2026-09-24

Agent: implementation agent M8 (Wave 54 MCC fleet). Base HEAD `00106f4`. Source catalog: `MCC Folder Audit 2026-09-23.md` advanced feature 3.1. Files edited: only the four assigned (source + additive test cases).

## What was done

### 1. seatOccupancy.ts — deterministic handover state machine (additive, pure)
- `HandoverState` / `PendingHandover` / `HandoverCompletion` types + `idleHandover()` — `src/web/src/components/mcc/seatOccupancy.ts:202`.
- `beginHandover(state, before, fromSeat, toSeat)` — arms a pending swap, freezing the PRE-swap `SeatOccupancy` snapshot by reference; guards: unknown seat id, same-seat (`from === to`) → same-reference no-op; begin-while-pending REPLACES the armed handover atomically (the replaced swap never applied) — `:220`.
- `cancelHandover(state)` — pending → idle; seats never changed — `:236`.
- `handoverVisibleSeats(state)` — while pending the observer sees EXACTLY the pre-swap map (no half-state exists) — `:243`.
- `swapSeats(before, fromSeat, toSeat)` — THE atomic swap: exchanges the two seat values in one pure call, all other seats identical, unknown ids / identical values → same reference — `:253`.
- `completeHandover(state)` — applies the swap and returns `{ state: idle, after }`; idle → null — `:272`.
- `findDoubleSeated(seats)` — invariant audit: occupant labels appearing in >1 seat (sorted); a swap only permutes, so post-swap always `[]` — `:287`.

Invariants honored (pinned by tests): exactly one occupant record per seat (by the `SeatOccupancy` type); an identity is never double-seated; a seat is empty only pre-swap or post-swap, never midway (the only visible states are `before` and `after`).

### 2. consolePositions.ts — per-position identity keys (additive, pure)
- `positionIdentityKey(positionId)` — canonical identity key = the canonical position id (the exact string the window-manager persistence stores under) — `src/web/src/components/mcc/consolePositions.ts:174`.
- `POSITION_IDENTITY_KEYS` — frozen seat ↔ window-position table derived from `CONSOLE_POSITION_IDS` (grows with the roster automatically) — `:183`.
- `isPositionIdentityKey(key)` runtime guard + `positionIdFromIdentityKey(key)` reverse lookup (unknown → null, never guessed) — `:191`, `:199`.

### 3. state/windowManager.ts — per-position persistence (additive, backward-compatible)
- `WM_STORAGE_GLOBAL_KEY` = `'orbitdeck.wm'` (bare, position-less) — `src/web/src/state/windowManager.ts:144`.
- Pure `wmStorageKey(positionId?)` — position key → `orbitdeck.wm.<key>`; omitted → the bare global key — `:154`.
- `saveToStorage` / `loadFromStorage` / `clearStorage` widened to OPTIONAL position (string still accepted; same key bytes for every existing caller — behaviour-neutral) — `:1052`-`1120`.
- Typed position-scoped API consuming the `ConsolePositionId` from `types/console.ts` (state layer never imports a component module — no layering inversion): `savePositionLayout` `:1144`, `loadPositionLayout` `:1154`, `clearPositionLayout` `:1159`. Keyed under the consolePositions identity key, so the persisted LAYOUT BELONGS TO THE SEAT — after a handover re-seats operators, loading the position restores the seat's desktop.

### 4. Additive test cases (no existing assertion touched)
- `src/web/src/components/mcc/seatOccupancy.test.ts` — W54-M8 suites at `:241` (begin lifecycle/guards/replace-while-pending), `:279` (atomic swap, empty-target move, cancel, idle no-ops, involution round-trip, purity, determinism), `:362` (swapSeats exact-two-seat change + same-reference no-ops), `:382` (findDoubleSeated audit). Existing describes and assertions unchanged.
- `src/web/src/state/windowManager.test.ts` — W54-M8 suites at `:1638` (pure keying + consolePositions identity-key ↔ store-key contract) and `:1658` (per-position round-trip "layout follows the seat", identity keys verbatim, global fallback path, global-vs-position isolation, clear, garbage → false + state untouched). All pre-existing tests unchanged.

## Commands and REAL exit codes (run in src/web)

| Command | Exit code |
|---|---|
| `npx tsc -b` | 0 |
| `npx tsc --noEmit -p tsconfig.tests.json` | 0 |
| `npx vitest run src/components/mcc/seatOccupancy.test.ts src/state/windowManager.test.ts --no-file-parallelism` | 0 — 2 files, 182 tests passed |

Extra regression runs (not required, performed to prove API backward-compat):
- `WindowManagerShell.test.ts` (16 tests), `WindowManagerShell.focus.test.tsx` (5), `consolePositions.test.ts` (13) — all passed, exit 0. Pre-existing act() stderr warnings in the focus suite are unchanged baseline noise.

## NOT done (out of scope / noted)
- No UI wiring: the handover machine is pure and exported, but nothing calls `beginHandover`/`completeHandover` from a hook or component yet (a `handover` room event + accept/decline flow needs `shared/roomEvents.ts`, which is read-only cross-folder per the catalog).
- `WindowManagerShell.tsx` still calls the legacy `saveToStorage(positionId)`/`loadFromStorage(positionId)` trio; those calls now route through `wmStorageKey` with identical key bytes, so persistence is already per-position — no shell edit was permitted or needed. The new typed `savePositionLayout`/`loadPositionLayout`/`clearPositionLayout` API is available for the handover wiring.
- No migration of existing stored payloads was required: the key shape `orbitdeck.wm.<positionId>` is unchanged.
- No npm installs performed.