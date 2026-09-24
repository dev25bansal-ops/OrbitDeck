---
tags: [wave-54, mcc, report]
---

# Wave54-M6 timeline report 2026-09-24

Agent M6 (MissionTimeline size reduction + LaunchSequencer GO/NO-GO correlation). Base HEAD `00106f4`. Files touched: only the five assigned (MissionTimeline.tsx, LaunchSequencer.tsx, timelineMath.ts, MissionTimeline.test.ts, LaunchSequencer.test.tsx — additive only in tests). GoNoGoPoll.tsx untouched.

## 1. MissionTimeline extraction (audit 1.2, P2) — DONE

- `MissionTimeline.tsx`: **773 → 684 lines** (under the 700-line target; `wc -l` verified).
- Derivation logic moved to the existing pure module `timelineMath.ts` (§ marker at `timelineMath.ts:645`, "W54-M6: composited derivation"), all exported and unit-pinned:
  - `extendTimeline()` (`timelineMath.ts:687`) — the C08 hold-marker + W6C REV-segment composition previously inlined in the `tl` memo (`MissionTimeline.tsx:326–340` now one `extendTimeline(base, holdMarkers, revSegs)` call). The original early-return quirk (hold extension widens the window WITHOUT merging REV bars) is preserved verbatim and documented.
  - `signedNowSeconds()` / `autoWindow()` — NOW-line signed time and the AUTO T-15m…T+2h window (previously literals 900/7200; now reuses `DEFAULT_T_MIN_S`/`DEFAULT_T_MAX_S`).
  - `selectLanes()` / `visibleSegments()` — lane-stack selection and window/lane segment filter.
  - `seekFlashText()` — the seek-flash chip text incl. the NIT-14 honest retained-span message.
  - `LANE_COLOR` / `LANE_EMPTY` maps + `TimelineWindow` type moved out of the component.
- Behavior-neutral: zero changes to milestone/event rendering, seek wiring, testids, or props. The MissionTimeline.test.ts suite (62 tests) passes unchanged; 12 NEW additive cases pin the extracted helpers (`MissionTimeline.test.ts`, "W54-M6" describes at tail).
- Header/seekTo doc comments condensed (content preserved, no behavior); module header still carries the A03 MAJOR-2/3 + NIT-14 trail.

## 2. GO/NO-GO correlation highlights (audit 2.4 enhancement) — DONE

- New exported pure helper `correlateGoNoGoConflicts(rows, poll)` in `LaunchSequencer.tsx:127` — returns `{milestoneId, position}` for every not-yet-DONE milestone whose `owner` matches (case-insensitively) the id OR callsign of a NO-GO console while the poll is POLLING. Never actuates the poll.
- `LaunchSequencer.tsx:225–235`: read-only `usePollSequencer()` wiring; conflicts memoized and passed to `MilestoneRow` in both the full board and the compact next-3 list.
- Row UI (`LaunchSequencer.tsx:176–185`): amber pulse dot `data-testid="milestone-conflict-{id}"` with tooltip `GO/NO-GO conflict — {CALLSIGN} ({role}) is NO-GO`, plus an sr-only sentence (`milestone-conflict-sr-{id}`) for assistive tech.
- 12 additive tests in `LaunchSequencer.test.tsx` ("correlateGoNoGoConflicts (W54-M6 pure derivation)" + "W54-M6 render wiring"): IDLE/COMPLETE/ABORTED → no cues; id vs callsign matching; DONE-row exclusion; multi-NO-GO; override-to-GO clears the cue; compact tile shows it; poll store never actuated by the sequencer (read-only guarantee).

## 3. Gates (run in `src/web`, real exit codes)

| Command | Exit |
|---|---|
| `npx tsc -b` | 0 |
| `npx tsc --noEmit -p tsconfig.tests.json` | 0 |
| `npx vitest run src/components/mcc/MissionTimeline.test.ts src/components/mcc/LaunchSequencer.test.ts --no-file-parallelism` | 0 — 2 files, 88 tests passed |

Mid-wave note: an early `npx tsc -b` run (09:52) failed on `src/components/mcc/flyoutFocus.ts:31` and `WindowManagerShell.focus.test.tsx:189` — files owned by the concurrent 1.7-focus-trap agent, not M6. Re-run at closeout: exit 0. Grep-verified my five files carry no type errors in either tsc graph.

## 4. NOT done / residual notes

- `timelineMath.ts` is now **790 lines** (was 643) — under the 800-line absolute ceiling but with no headroom; a future wave should stop adding there.
- `LaunchSequencer.tsx` grew 445 → 536 lines (enhancement UI + helper; above the 400 "recommended" but below the absolute max).
- MissionTimeline.tsx remains at 684 — no remaining extraction candidates left in flight; documented condensation is the only other lever.
- Correlated cue shows on ALL not-yet-DONE rows owned by a NO-GO station (not only the active/hold window); the poll panel's own NO-GO banner already covers the live hold state.