# `src/web/src/components/mcc/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/web/src/components/mcc/` (45 source files, 49 test files, ~35,000 LOC total)
**Audit basis:** full read of major MCC components: `MccWorkspace.tsx`, `WindowManagerShell.tsx`, `WindowFrame.tsx`, `CommandConsole.tsx` + `commandConsoleLogic.ts`, `MasterAlarmPanel.tsx` + `alarmLogic.ts` + `alarmAnnounce.ts`, `StripChart.tsx` + `stripMath.ts`, `StackedStripPanel.tsx` + `stackedStripPanelLogic.ts`, `GroundTrackWall.tsx` + `groundWallMath.ts`, `LaunchSequencer.tsx` + `launchSequence.ts`, `VoiceLoop.tsx` + `voiceLoopLogic.ts` + `voiceUplink.tsx`, `MissionTimeline.tsx` + `timelineMath.ts`, `TrendRecorder.tsx`, `TeletypeWindow.tsx`, `VideoWall.tsx`, `GoNoGoPoll.tsx`, `PassLutTable.tsx`.
**Test suite:** 49 test files, 1,655 tests, 0 failures.
**Date:** 2026-10-15

---

## PART 1 — Issues & Required Fixes

### MCC-01 · Inverted comment in `TrendRecorder.test.tsx:382-383`
**Category:** Code quality / documentation accuracy
**Severity:** Low
**Priority:** P3
**Effort:** 15 minutes
**Dependencies:** none
**Reproduction / evidence:** `src/web/src/components/mcc/TrendRecorder.test.tsx:382-383`:
```ts
// This test fails when the fix is applied (legend updates) and passes when
// the fix is reverted (legend stays stale).
const { rerender } = render(<TrendRecorder channelId={ALT} />);
...
expect(legendRow(ALT)).toContain('800.0..900.0');
```
Line 398 expects the updated values (`800.0..900.0`). When the fix is applied, the legend updates and the test **passes**. When the fix is reverted, the legend stays stale (`550.5..550.5`) and the test **fails**. The comment describes the exact opposite of what the code asserts.
**Expected:** Comment correctly describes: *"This test passes when the fix is applied (legend updates) and fails when the fix is reverted (legend stays stale at 550.5..550.5)."*
**Actual:** Comment states the test fails when the fix is applied.
**Fix:** Correct the comment in `TrendRecorder.test.tsx`.

---

### MCC-02 · Zero/negative dimension guard missing in `StripChart.tsx` canvas render loop
**Category:** Reliability / edge case
**Severity:** Medium
**Priority:** P2
**Effort:** 1 hour
**Dependencies:** none
**Reproduction / evidence:** In `StripChart.tsx:180-220`, the `useLayoutEffect` measures `canvas.parentElement.getBoundingClientRect()`. When a window is minimized or collapsed in `WindowManagerShell`, `width` or `height` can momentarily measure `0` or negative. Calling `ctx.clearRect(0, 0, width, height)` or calculating `wrapTimeToX` with `width <= 0` can result in invalid coordinate math or canvas warning errors.
**Expected:** The draw routine short-circuits cleanly when dimensions are non-positive.
**Actual:** Unchecked dimension calculations pass into canvas drawing commands.
**Fix:** Add `if (w <= 0 || h <= 0) return;` at the entry point of the canvas render callback.

---

### MCC-03 · `CommandConsole.tsx` pending uplinks memory accumulation under network stall
**Category:** Performance / memory leak
**Severity:** Medium
**Priority:** P2
**Effort:** 2 hours
**Dependencies:** none
**Reproduction / evidence:** `CommandConsole.tsx` tracks in-flight telecommands in `pendingUplinksRef`. Entries are checked against `GATEWAY_ACK_WINDOW_MS = 5000` when a new command is issued or when a server event arrives. However, if the network drops and no further commands are typed, timed-out pending entries remain in memory indefinitely until the next command event.
**Expected:** Timed-out entries are pruned proactively via interval or upon timeout expiration.
**Actual:** Passive cleanup only when new events arrive.
**Fix:** Add a periodic cleanup check or prune expired entries when checking pending queue state.

---

### MCC-04 · `PassLutTable.tsx` sort buttons lack `aria-sort` accessibility attributes
**Category:** Accessibility / WCAG compliance
**Severity:** Low
**Priority:** P3
**Effort:** 30 minutes
**Dependencies:** none
**Reproduction / evidence:** In `PassLutTable.tsx`, clicking column headers sorts by AOS time, LOS time, peak elevation, or station name. While visual chevron icons indicate sort direction, the `<button>` and `<th>` elements lack `aria-sort="ascending" | "descending"`.
**Expected:** Screen readers announce current table sort order.
**Actual:** Visual indicator only.
**Fix:** Add `aria-sort={sortCol === col ? (sortAsc ? 'ascending' : 'descending') : 'none'}` to column header cells.

---

## PART 2 — Enhancements & Modifications

### ENH-MCC-01 · Correct Inverted Comment in `TrendRecorder.test.tsx`
- **Approach:** Edit `TrendRecorder.test.tsx` lines 382-383 to explain the true red-on-revert behavior.
- **Benefit:** Prevents confusion during test maintenance and audits.
- **Effort:** 15 minutes.

### ENH-MCC-02 · Defensive Dimension Guard in `StripChart.tsx`
- **Approach:** Guard `w <= 0 || h <= 0` before any 2D canvas drawing.
- **Benefit:** Immune to resizing glitches and window collapse exceptions.
- **Effort:** 1 hour.

### ENH-MCC-03 · Add `aria-sort` Attributes to `PassLutTable.tsx`
- **Approach:** Map sort state to standard `aria-sort` attributes on table header elements.
- **Benefit:** Full WCAG 2.1 compliance for data tables.
- **Effort:** 30 minutes.

---

## PART 3 — Advanced Features

### ADV-MCC-01 · Multi-Monitor Physical Console Pop-Out Architecture
- **Concept:** Allow any floating window frame in `WindowManagerShell` to pop out into an independent native browser window via `window.open()`, synchronized in real-time via `BroadcastChannel`.
- **Value:** Essential for professional aerospace training facilities with physical dual/triple-monitor consoles.
- **Effort:** 1–2 weeks.

### ADV-MCC-02 · Automated Scripted Procedure Runner (SOP Engine)
- **Concept:** An interactive flight-procedure checklist lane that steps through emergency procedures, auto-evaluating telemetry gates and staging telecommands with operator confirm buttons.
- **Value:** Bridges the gap between passive checklist reading and automated mission execution.
- **Effort:** 2 weeks.

---

## PART 4 — New Additions

### NEW-MCC-01 · Flight Control Audio Klaxon & Sound Themes
- **Addition:** Customizable annunciator sound profiles: ISRO SHAR launch siren, NASA JSC Master Caution, ESA ESOC acoustic tone.
- **Value:** Immersion and realistic acoustic environment for mission controllers.
- **Effort:** 1–2 days.

### NEW-MCC-02 · High-Contrast Mission Control OLED Theme
- **Addition:** Pure black (`#000000`) color profile optimized for high-end control-room OLED video walls.
- **Value:** Reduced visual fatigue for 24/7 mission monitoring.
- **Effort:** 1 day.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- 49 test files, 1,655 tests, 0 failures.

### Tests to Add
| Target | Test Description | Priority |
|---|---|---|
| `StripChart.test.tsx` | Assert no error when rendered inside 0x0 container | P2 |
| `PassLutTable.test.tsx` | Assert `aria-sort` attribute changes on column click | P3 |
| `TrendRecorder.test.tsx` | Ensure comment is accurate and passes | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | MCC-01, ENH-MCC-01 | Fix inverted comment in `TrendRecorder.test.tsx` |
| **Phase 2** | MCC-02, ENH-MCC-02 | Add zero-dimension guard to `StripChart.tsx` |
| **Phase 3** | MCC-04, ENH-MCC-04 | Add `aria-sort` accessibility attributes to `PassLutTable.tsx` |
| **Phase 4** | ADV-MCC-01 | Multi-monitor pop-out console architecture |
