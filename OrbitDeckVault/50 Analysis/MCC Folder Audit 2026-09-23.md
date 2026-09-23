---
tags: [audit, codebase-map, mcc]
---

# MCC Folder Audit 2026-09-23

Folder-owner audit of `src/web/src/components/mcc/` (57 files: 23 components/modules, 26 colocated test files, 16 pure math/logic modules). Verified against current HEAD `52824ac` ("feat(w50): fix the five demo-blockers…"). Read-only audit — no edits. All file:line references verified at this commit.

## Folder profile

| Metric | Value |
|---|---|
| Total lines (source + tests) | 20,395 (`wc -l *.ts *.tsx`) |
| Largest source file | WindowManagerShell.tsx — 832 lines |
| Files >400 lines (house limit) | 9 source files: WindowManagerShell (832), MissionTimeline (773), TrendRecorder (678), CommandConsole (641), timelineMath (643), MissionTimeline.test (486), VoiceLoop (514), ConsoleLayout (484), WindowFrame (421), MasterAlarmPanel (359 ok) |
| Test files | 26 colocated + e2e specs (mcc-view, wm-toggle, strip-motion, trend-recorder, mission-timeline, video-wall, launch-sequencer-e2e) |
| Prior audits re-verified | A01–A07-era fixes confirmed still present in HEAD (e.g. panelRegistry.ts:291 hasOwnProperty guard, WindowFrame.tsx:122 BUG-D34-1 pointercancel undo, WindowManagerShell.tsx:416–430 D-40 focusin wiring) |

**Wave 50 accounting (commit 52824ac):** touched `GroundTrackWall.tsx` (lines 168–176 Kp status rewording `Kp · OFFLINE — last fix {ageLabel} ago`, lines 370–385 availability dot: red=no-data, amber=stale, green+pulse=live) and `groundWallMath.ts` (ageLabel in kpOverlayInfo, groundWallMath.ts:428). Both are display-layer changes; no geometry, projection or pass-math was touched. `GroundTrackWall.test.tsx` (95 lines) still passes and the Kp wording is asserted via `kp-band-label`/`kp-status-line` testids. No regression risk found from W50 in this folder.

---

## 1. ISSUES & REQUIRED FIXES

### 1.1 WindowManagerShell.tsx exceeds hard file ceiling (quality/architecture)
- **Evidence:** WindowManagerShell.tsx is 832 lines (global rules: 400 recommended, 800 absolute max). It mixes: default layout table (lines 72–105), menu tables (108–162), focus resolver (167–206), shell component with 8 effects and 2 global listeners.
- **Severity:** Medium · **Priority:** P2 · **Effort:** 0.5–1 day
- **Fix:** Extract `wmDefaults.ts` (DEFAULTS + OPEN_BUTTONS + TILE_BUTTONS + HELP_ROWS, all pure data) and `keyboardTargetId`/`liveWindowId` into windowUiMath.ts (already the tested pure module). Dependencies: none. Timeline: next windowing wave.

### 1.2 MissionTimeline (773) and CommandConsole (641) over ceiling (quality)
- **Evidence:** MissionTimeline.tsx:1–773 (Gantt + seek + 5 lanes + hover in one file); CommandConsole.tsx:1–641 (gateway uplink Promise machinery at 256–293 is ~40 lines of imperative socket plumbing inside a component).
- **Severity:** Medium · **Priority:** P2 · **Effort:** 0.5 day each
- **Fix:** Extract gateway uplink exchange into `gatewayUplink.ts` (pure-ish, promise + subscriptions, unit-testable without rendering); extract MissionTimeline's axis-window controls into a child. Timeline: next MCC wave.

### 1.3 StripChart redraws full paper every rAF frame (performance)
- **Evidence:** StripChart.tsx:106–239 — `draw()` clears the whole canvas (line 131 `fillRect(0,0,cssW,cssH)`) and re-draws limit bands, 8 grid lines, axis text, nominal line, full trace polyline and erase gap on **every animation frame (~60 fps)**, despite telemetry arriving at only 1 Hz (ConsoleLayout.tsx:72–81). The canvas is `h-24` (~96 px × tile width ≈ 300–400 px) so cost is low per chart, but ConsoleLayout can mount 6–10 StripCharts per console and WindowManagerShell tiles add more; off-screen ones correctly stop (IntersectionObserver, lines 270–283), on-screen ones do not. During window drag, all on-screen charts repaint per frame, competing with WindowFrame drag writes (windowManager.moveWindow per pointermove, WindowFrame.tsx:217) — this is the likeliest source of window-dragging jank on low-end hardware.
- **Severity:** Low-Medium (device-dependent) · **Priority:** P3 · **Effort:** 1–2 days
- **Fix (incremental):** (a) draw static paper (bands/grid/labels/nominal) to an offscreen canvas and `drawImage` it each frame, invalidating only on size/range/limits change; (b) cap redraw to ~15 Hz via rAF time-gate (sweep head moves ≤ visible px per 66 ms). Trade-off: none visible to operator; keeps pixel-accurate sweep look.
- **Dependency:** stripMath API unchanged.

### 1.4 Canvas memory: bounded, but sweep-clock refs accumulate per StripChart instance (performance)
- **Evidence:** Twin presentation history is capped at 120 frames (twinStore.ts:68 `HISTORY_CAP = 120`), trend rings at 1800 (state/trendRecorder.ts:54) — so no unbounded data array. **However** the canvas backing store itself is the 8-hour-session risk: each StripChart holds a DPR-2 backing store (`MAX_DPR = 2`, StripChart.tsx:80; ~400×96×4 px² ≈ 1.2 MB per chart on HiDPI). Minimized WindowManager windows keep components alive (WindowFrame.tsx:182 returns null but windowManager keeps the record; the shell only renders non-minimized — actually unmounting the body, which is fine) — verified: minimized frames unmount (WindowManagerShell.tsx:569 `.filter((w) => !w.minimized)`), so memory is released. The residual leak vector is `sweepClockRef`/`dataRef` per instance — released on unmount. **Verdict: no 8-hour unbounded growth found**; memory profile is bounded. Documented here as an audit conclusion, not a defect. One real risk: `trendRecorder` allocates "~7.8 MB/min of fresh 1800-element object arrays through the GC" per its own doc (state/trendRecorder.ts:22) — GC churn, not a leak; amortizing into a pre-allocated ring of Float64Arrays would cut GC pauses in long sessions.
- **Severity:** Low · **Priority:** P3 · **Effort:** 1 day (Float64 ring refactor)

### 1.5 Command console parser: locale/decimal robustness — SAFE for `.` locale, ambiguous for `,` locales (security/correctness)
- **Evidence:** commandConsoleLogic.ts:66 `NUMERIC_LITERAL = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/` — strict ASCII grammar; `parseCommand` (lines 82–121) coerces via `Number()` only when the literal matches. A European decimal input `"EPS_LIMIT cell=1,5"` does NOT match the regex → passes through as the **string** `"1,5"` and is silently forwarded to `twinStore.executeCommand` (CommandConsole.tsx:295) with no type check downstream (twinStore.ts:606 forwards raw params to the worker transport). Expected: a rejection or an explicit "value treated as text" echo; actual: string silently uplinked. This is not locale-confusion of the parser itself (it is locale-strict by design — good), but the **silent string-pass-through of a near-miss numeric** is the confusion vector. Repro: `TCC> EPS_SET_BATTERY_LIMIT v=1,5` → `OK | ACK` (params `{v: "1,5"}`) if the engine accepts it, instead of rejecting `1,5`.
- **Also:** `parseCommandSnippet` (line 454) uses a looser `Number(raw)` + `Number.isFinite` — `"1,5"` → `NaN` → stays string; consistent, but the two grammars disagree on what is numeric (`"1e3"` numeric in parseCommand, also numeric in snippet; `"0x1F"` rejected only in snippet path — parseCommand accepts `0x1F`? No: regex rejects it, stays string. Fine.)
- **Severity:** Medium · **Priority:** P2 · **Effort:** 0.5 day
- **Fix:** When a value fails NUMERIC_LITERAL but matches `/^-?\d+,\d+$/` or `/^-?\d+\.\d*[^\deE]$/`, reject with "ambiguous numeric — use dot decimal". Alternatively echo param types in the echo line (`v=1,5 (string)`). Dependencies: none; server RBAC unaffected.

### 1.6 Command console gateway ACK correlation can cross-match concurrent identical commands (correctness, documented in-code)
- **Evidence:** commandConsoleLogic.ts:341–360 — the gateway `telecommand_executed` frame carries no nonce; acceptance is first matching `commandName` within `GATEWAY_ACK_WINDOW_MS` (5 s). Another seat uplinking the same command in that window satisfies the match (CommandConsole.tsx:270–274). In-code caveat is honest but the operator sees "ROOM ACK — executed by {by}" with the OTHER seat's name — actually that does surface the true executor, which mitigates. Remaining risk: `busyRef` (CommandConsole.tsx:239) serializes only THIS console; two TCC windows on two desks of the same client could race.
- **Severity:** Low · **Priority:** P3 · **Effort:** server change (add nonce to RemoteEffect) — flagged as cross-folder dependency (src/shared/roomEvents.ts is read-only in this folder).

### 1.7 WindowManagerShell: no DOM focus trap in flyouts; focus can fall behind (a11y)
- **Evidence:** The START menu (WindowManagerShell.tsx:627–674), HELP flyout (799–815) and MOVE popover (740–769) close on Escape (lines 364–392) but Escape returns focus nowhere (`onKey` sets state only; contrast WindowFrame's SPLIT flyout which refocuses the trigger — WindowFrame.tsx:155–161, `splitBtnRef.current?.focus()`). Keyboard operators: opening START, Tab-ing through, pressing Escape leaves focus on the START button itself (it still has focus since no element was moved), so impact is mild; but the MOVE popover opened via `▸` then closed with Escape keeps focus on the chip's ▸ button — acceptable. The real gap: **no focus containment** — Tab from the last START-menu item escapes into the canvas windows behind the menu, which remains open and visually stacked. Keyboard-only operation of the WM is possible (Ctrl+Alt shortcuts + tested focusin wiring, WindowManagerShell.focus.test.tsx:106–145) but menu traversal leaks.
- **Severity:** Medium (WCAG 2.1.2) · **Priority:** P2 · **Effort:** 0.5 day
- **Fix:** On menu open, focus first item; on Tab from last item, wrap; on Escape close, refocus trigger. Mirror the SPLIT-flyout pattern already in WindowFrame.

### 1.8 ConsoleLayout 5-seat switching cost — cheap, but windowed strips rebuild full channel pipeline per position (architecture/perf)
- **Evidence (assessment as requested):** Seat switch = `onPosition(p.id)` → `setActiveConsolePosition` (MccWorkspace.tsx:98–100) + ConsoleLayout re-render. Docked mode: panels re-mount (no per-position memo of tiles), so a switch re-runs `samplesForChannel` for every strip channel over 120 history frames — trivial (≤ a few ms). In WINDOWS mode, `LiveStrips` re-reads `getActiveConsolePosition()` at render (panelRegistry.ts:226) and rebuilds all channels on history change (panelRegistry.ts:229–237) — fine — **but the position switch itself does not trigger a rebuild** (no subscription to activeConsolePosition), so a windowed STRIPS panel can render the PREVIOUS position's channels until the next 1 Hz history frame arrives. B08 comment claims this is covered (MccWorkspace.tsx:96–100); it is covered one frame late, not immediately.
- **Cost verdict:** switching is O(roster) ≈ tens of ms; acceptable. The one-frame stale roster in windowed strips is the defect.
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.5 day — make `activeConsolePosition` an observable (subscribe via useSyncExternalStore) or bump a version counter the slice signature includes.

### 1.9 panelRegistry lazy-loading: module-level singleton position + factory wrappers re-created inside load (architecture)
- **Evidence:** panelRegistry.ts:48 module-scope `let activeConsolePosition = 'FLIGHT'` — a mutable singleton read at render time by windowed panels. The 'ground-wall' and 'telemetry-strips' `load()` bodies build closure components (lines 118–157, 225–243); `getPanelComponent` caches the lazy wrapper per id (lazyCache, lines 277–300) so component identity is stable — good. The singleton is the weak point (same as 1.8) and the two `Live*` closure components duplicate the ConsoleLayout MapTile/StripTile logic (duplication with ConsoleLayout.tsx:143–168, 262–297 — three copies of the 1 Hz slice + 10 s track memo + pass-LUT pattern).
- **Severity:** Low · **Priority:** P3 · **Effort:** 1 day — extract a `useLiveTrackState()` / `useStripChannels(positionId)` hook shared by ConsoleLayout + panelRegistry.

### 1.10 WindowManagerShell `snap` dependency on the save effect runs a 500 ms timer on EVERY snapshot change (perf, minor)
- **Evidence:** WindowManagerShell.tsx:340–356 — the effect depends on `[snap, positionId]`; `snap` changes on every pointermove during a drag (moveWindow publishes), so a `setTimeout` is cleared/re-armed per move. Cost is negligible (a timer clear + set), but the cleanup flush path (lines 348–355) evaluates `renderPosRef.current !== captured` per move — dead work. Debounce should key on a mutation counter, not the whole snapshot.
- **Severity:** Low · **Priority:** P4 · **Effort:** 0.25 day

### 1.11 CommandConsole input handling — XSS/injection surface: none found (security verification)
- **Evidence:** All log rendering is React-escaped text interpolation (CommandConsole.tsx:501–507); `formatEcho` (commandConsoleLogic.ts:195–197) is used for TTY export; the raw line never becomes HTML. Input is trimmed/collapsed (line 84) and tokenized; unknown commands rejected with Levenshtein suggestions capped at 3 (lines 69–76). Socket telecommand path requires room-connected + gateway RBAC (server authoritative, CommandConsole.tsx:28, 223–237). `suggestCommands` is O(vocab × n·m) with a cheap early-out (line 47) — vocab is closed (~30 names), no DoS. **Verdict: no security finding.** The seat lock (consoleAccess, lines 269–280) fails closed for unknown roles and SEAT PENDING — verified.

### 1.12 Test gap: ConsoleLayout.test.tsx stubs strip sampling; window-mode sampling path untested at unit level (verification debt)
- **Evidence:** The duplicated `samplesForChannel` inside panelRegistry.ts:189–198 has no colocated test (it lives inside a lazy factory, untestable by current imports). A regression there re-creates the D-39 "NO DATA forever" bug with no failing test. Related: the duplicated `LiveGroundWall` (panelRegistry.ts:118–157) is untested.
- **Severity:** Medium (regression risk on a previously-shipped bug class) · **Priority:** P2 · **Effort:** 1 day — extract shared hook + test it.

---

## 2. ENHANCEMENTS & MODIFICATIONS

### 2.1 GroundTrackWall (post-W50)
- **Now:** SVG wall with coastlines, footprint ring, station lighting, Kp badge (GroundTrackWall.tsx:259–269 tint, 357–386 badge).
- **Enhancement:** Day/night terminator overlay (subsolar longitude from a pure helper in groundWallMath — ~20 lines + one polygon with blur).
- **Benefit:** Operations-realistic pass planning (stations lit at night vs day differ visually). Trade-off: none; pure-math, testable, dep-free.
- **Also:** pass-lines from the LUT could render on the wall (feed `computePasses` output back as forward-track highlights).

### 2.2 StripChart
- **Enhancement:** paper time ticks per lap (currently only 5 vertical divisions, StripChart.tsx:158–162) — label gridlines with relative seconds.
- **Also:** preserve-on-off-screen — the sweep clock survives (SweepClock ref) but a minimized→restored window loses elapsed sweep visual continuity; an offscreen canvas (1.3a) fixes this too.

### 2.3 MasterAlarmPanel
- **Enhancement (verified a11y foundation exists):** the announce path (alarmAnnounce.ts:54+, MasterAlarmPanel.tsx:189–258) is already correct; add a visible **ack-all** affordance with keyboard shortcut (Ctrl+Alt+A) mirroring the WM shortcut contract, plus per-alarm notes persisted to alarmHistory.
- **Trade-off:** none; alarmHistory.ts already stores entries (177 lines).

### 2.4 LaunchSequencer (445 lines)
- **Enhancement:** inline GO/NO-GO poll correlation — highlight the poll item each sequence step gates on (GoNoGoPoll.tsx already exposes poll state; wiring is read-only).
- **Benefit:** single-glance launch readiness during the demo-critical countdown.

### 2.5 VoiceLoop (514 lines)
- **Enhancement:** transcript search/filter in compact mode; the loop already renders transcripts — a pure filter (like commandConsole's `filterCompletions`) is trivial.
- **Trade-off:** compact tiles are space-constrained; put search in the full-size variant only.

### 2.6 PassLutTable (121 lines)
- **Enhancement:** highlight the currently-active pass row (AOS≤now≤LOS) — pure derivation, one class toggle; the wall already lights the station, the table should agree.

---

## 3. ADVANCED FEATURES

### 3.1 Operator-seat handover UX
- **Approach:** extend seatOccupancy.ts (149 lines, deterministic, testable) with a `handover` event on the room gateway: a seat member "requests" an occupied console; occupant gets an assertive `role="alert"` (reuse the alarmAnnounce live-region pattern, alarmAnnounce.ts) and one-click accept/decline. On accept, `setActiveConsolePosition` + persisted window layout follows the seat (windowManager already persists per-position — WindowManagerShell.tsx:328).
- **Benefit:** realistic shift-change between instructor/trainee without both manually re-docking.
- **Trade-off:** needs a shared/roomEvents schema change (cross-folder dependency, same as 1.6).

### 3.2 Instructor annotation overlays on strips
- **Approach:** windowManager-level overlay layer keyed by `(desk, panelId)` storing {tMs, text, color}; rendered as absolutely-positioned SVG markers over StripChart canvases (canvas keeps zero React re-renders — annotations live in a sibling overlay div, StripChart's performance contract at StripChart.tsx:17–27 is untouched). Instructor-only writes via existing room RBAC; sync via session_state_update.
- **Benefit:** training value — instructors mark "excursion here" on a student's strip bank.
- **Trade-off:** overlay hit-testing during window drag (suppress while dragRef active).

### 3.3 Drag-drop console layout editor
- **Approach:** windowed mode already has full drag/snap (WindowFrame). Add an "EDIT" mode: taskbar toggles a layout grid + per-window lock; drag from a palette of registry panels (panelRegistry titles) onto the canvas. Persist through the existing `saveToStorage` v2 envelope.
- **Effort:** 2–3 days. **Dependency:** none — all primitives exist.

---

## 4. NEW ADDITIONS (practical new console panels/windows)

1. **EVENTS / JOURNAL panel** — read the twinStore journal (`journalEvent`, twinStore.ts:609) as a scrolled TTY (reuses TeletypeWindow patterns). Cheap, high operator value.
2. **STATION CONTACT schedule window** — PassLutTable exists; a dedicated per-station AOS/LOS countdown strip (pure math in passLut, no new deps).
3. **BATTERY / EPS dedicated console tile** — the strips show voltage; a tile with cell-balance bar graph from existing `battery.cells` state (ConsoleLayout.test.tsx fake shape shows the field exists, lines 43–50).
4. **CMD MACRO palette** — save a sequence of parsed commands as a named macro (pure: array of parseCommand outputs + sequential submit); fits the existing TCC vocabulary discipline.

---

## 5. VERIFICATION & TESTING

### 5.1 What the 26 colocated test files cover (verified)
- **Pure modules:** commandConsoleLogic (574-line test: parse/suggest/log/history/snippet/access/route/echo), alarmLogic (205), alarmHistory (210), alarmAnnounce (146), stripMath (326), windowUiMath (192), groundWallMath (428), launchSequence (284), timelineMath (361), voiceLoopLogic (360), teletypeLog (243), ttyExport (265), seatOccupancy (207), consolePositions (132), trendRecorder (379).
- **Components (house style: zero jest-dom, plain DOM assertions):** ConsoleLayout (784 — roster→DOM, strip banking, NO DATA rules, lazy tiles stubbed), WindowFrame (614 — drag/snap/split/pointercancel), WindowManagerShell (178 — pure resolver) + .focus.test.tsx (158 — D-40 focusin wiring, no-restack guarantee), MasterAlarmPanel (521), GoNoGoPoll (783), LaunchSequencer (279), StackedStripPanel (288), GroundTrackWall (95), PassLutTable (394), MissionTimeline (486).
- **e2e:** mcc-view (deep link, tab persist, header toggle), wm-toggle (mode switch persistence), strip-motion (18 s pixel-hash motion check, cited in WindowManagerShell.tsx:254), trend-recorder, mission-timeline, launch-sequencer-e2e, perf gate (W46-confirmed skip discipline).

### 5.2 What they miss (gaps)
1. **Visual regression:** none. Canvas strip charts (StripChart), the SVG wall (GroundTrackWall) and the Gantt (MissionTimeline) are asserted only via DOM attributes/testids — a palette, contrast or clipping regression like the W49 retint / W50 map-contrast fix would not fail any MCC test. Fix: Playwright screenshot baselines for `wm-shell`, the wall tile, and one strip bank (masked-timestamp).
2. **Keyboard-only end-to-end operation:** unit-level Tab/keydown flows are covered (CommandConsole combobox, WM focus), but no e2e drives the console **keyboard-only** (operate a window, open a panel, snap, and uplink a command without any pointer event). WM shortcut help (HELP_ROWS) has no verification that every documented binding actually dispatches (`wm-keydown` marker exists at WindowManagerShell.tsx:820–826 specifically to enable this — untested).
3. **Interaction flows across mode switch:** docked→windows→docked with an in-flight command (busy state) or open flyout — the unmount path of CommandConsole mid-gateway-await (timer + subscriptions) has no test; a leaked `onRemoteEffect` subscription would double-ACK future uplinks.
4. **Long-session behavior:** 8-hour canvases / trend ring wrap-around only tested at boundaries (trendRecorder.test at cap edges, good) — no soak test that N strip charts under a moving window hold steady memory. Cheap proxy: e2e that opens/closes 10 windows × 5 cycles and asserts heap delta via CDP.
5. **Locale inputs on the TCC:** the 574-line commandConsoleLogic.test has no `,`-decimal or thousands-separator case (finding 1.5's repro is untested — the test file would pass while the ambiguity ships).
6. **a11y automation:** alarm announce logic is pure-tested, but no axe/keyboard audit runs against the workspace or the WM shell.

### 5.3 W50-specific verification
- groundWallMath.test (428 lines) + GroundTrackWall.test (95 lines) cover `kpOverlayInfo` staleness bands and the badge markup; W50's reworded status line and availability dot are asserted through `kp-status-line` text content. No new coverage needed beyond the general visual-regression gap above.

---

## Priority summary

| # | Finding | Severity | Priority | Effort |
|---|---|---|---|---|
| 1.7 | WM flyout focus containment (WCAG 2.1.2) | Medium | P2 | 0.5 d |
| 1.5 | TCC near-miss numeric silently uplinked as string | Medium | P2 | 0.5 d |
| 1.12 | panelRegistry duplicated sampling untested (D-39 regression risk) | Medium | P2 | 1 d |
| 1.1–1.2 | File-size ceiling violations (832/773/641 lines) | Medium | P2 | 2 d |
| 1.3 | StripChart full redraw at 60 fps; drag jank vector | Low-Med | P3 | 1–2 d |
| 1.8 | Windowed strips one-frame-stale after seat switch | Low | P3 | 0.5 d |
