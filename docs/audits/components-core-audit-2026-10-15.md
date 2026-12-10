# `src/web/src/components/` (Core Component Folders) — Issues, Enhancements & Verification Strategy

**Target folders:** 21 component directories under `src/web/src/components/` (`aar/`, `debrief/`, `fdir/`, `fleet/`, `ai/`, `ccsds/`, `multiplayer/`, `scenarios/`, `spaceweather/`, `theater/`, `layout/`, `instructor/`, `campaign/`, `live/`, `mathworks/`, `fod/`, `replay/`, `ml/`, `vault/`, `ui/`, `ErrorBoundary/`)
**File count & LOC:** 48 source files, 47 test files, ~26,000 LOC total.
**Audit basis:** systematic inspection of component lifecycles, modal registrations, accessibility compliance, state subscriptions, and error boundaries.
**Test suite:** 47 test files, 563 tests, 0 failures.
**Date:** 2026-10-15

---

## PART 1 — Issues & Required Fixes

### COMP-01 · Unicode character sanitization in `QualificationCertificateModal.tsx` PDF output
**Category:** Functional / export formatting
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1–2 hours | **Dependencies:** None
**Reproduction / evidence:** In `QualificationCertificateModal.tsx`, `jsPDF` creates client-side qualification certificates using standard default fonts (Helvetica). When an operator callsign or custom instructor note contains non-ASCII characters (e.g. accented Latin, Indic script symbols, or special punctuation), `doc.text()` replaces them with mojibake question marks (`???`) because standard jsPDF core fonts lack extended Unicode glyph tables.
**Expected:** PDF generator sanitizes strings to standard printable Latin characters or provides transliterated fallbacks before rendering text onto the certificate canvas.
**Actual:** Raw strings passed directly to `jsPDF.text()`.
**Fix:** Add `sanitizePdfText(text: string): string` utility that cleans diacritics and replaces non-printable glyphs with clean ASCII equivalents.

---

### COMP-02 · SSE stream reader cancellation error guard in `AICoPilotModal.tsx`
**Category:** Resilience / memory leak prevention
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1 hour | **Dependencies:** None
**Reproduction / evidence:** In `AICoPilotModal.tsx`, when streaming from `/api/ai/saraswati`, `reader.read()` processes incoming SSE chunks. If the operator dismisses the modal while a stream is actively streaming, `abortController.abort()` cancels the fetch. In certain browser engines (WebKit/Safari), `reader.cancel()` throws an unhandled `AbortError` if invoked immediately after `controller.abort()`, which can bubble outside the component cleanup hook.
**Expected:** Reader cancellation is safely guarded in a `try/catch` block during unmount.
**Actual:** Unchecked stream cancellation.
**Fix:** Wrap stream reader disposal in `try { await reader.cancel(); } catch { /* ignore abort */ }`.

---

### COMP-03 · Unvirtualized packet list rendering in `CCSDSPacketInspectorModal.tsx`
**Category:** Performance / DOM rendering
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 2 hours | **Dependencies:** None
**Reproduction / evidence:** `CCSDSPacketInspectorModal.tsx` renders synthetic telemetry frames as raw HTML rows. At 500+ generated frames, mounting 500 table rows with multiple hex/ASCII sub-spans creates ~4,000 DOM nodes, causing a slight frame hitch during packet inspection on low-tier hardware.
**Expected:** Paginated or slice-capped packet list (e.g. 50 packets per page with next/prev pagination).
**Actual:** Full array mapped directly into DOM.
**Fix:** Add pagination controls with `PAGE_SIZE = 50`.

---

### COMP-04 · Missing input debounce on `FlightOpsRulebookModal.tsx` search filter
**Category:** User experience / responsiveness
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 30 minutes | **Dependencies:** None
**Reproduction / evidence:** In `FlightOpsRulebookModal.tsx`, the search text input filters 30+ FOD malfunction rules synchronously on every keystroke (`onChange`).
**Expected:** Clean, responsive filtering with slight debouncing or memoized normalized index.
**Actual:** Direct inline re-filter per character change.
**Fix:** Memoize lowercase searchable text indices for each rule.

---

## PART 2 — Enhancements & Modifications

### ENH-COMP-01 · PDF Certificate Export Transliteration & Fallback
- **Approach:** Sanitize operator names and scenario titles before `doc.text()` calls in `QualificationCertificateModal.tsx`.
- **Benefit:** Guarantees crisp, error-free certificate generation across all international operating environments.
- **Effort:** 1–2 hours.

### ENH-COMP-02 · Paginated Packet List in CCSDS Inspector
- **Approach:** Add simple 50-item pagination with next/prev buttons and current page indicator in `CCSDSPacketInspectorModal.tsx`.
- **Benefit:** Reduces DOM node count by 90%, eliminating scroll hitching.
- **Effort:** 2 hours.

---

## PART 3 — Advanced Features

### ADV-COMP-01 · Live Telemetry Audio Sonification in `TelemetryDashboard`
- **Concept:** Map critical telemetry channels (e.g. reaction wheel vibration frequency, battery cell temperature rise) to continuous subtle acoustic pitch modulations via Web Audio API.
- **Value:** Enables flight controllers to maintain auditory peripheral awareness of spacecraft health while eyes are on other monitors.
- **Effort:** 1–2 weeks.

### ADV-COMP-02 · Automated Post-Mission AI Debriefing Report Generator
- **Concept:** Automatically synthesize a structured narrative debrief report after scenario completion, highlighting operator hesitation points, command rejections, and optimal vs actual recovery paths.
- **Value:** Comprehensive executive summaries for flight training review boards.
- **Effort:** 2 weeks.

---

## PART 4 — New Additions

### NEW-COMP-01 · Telecommand Script Authoring & Replay Tab in `CommandConsole`
- **Addition:** Ability to batch multiple telecommands into a timed macro script with sequential verification checks.
- **Value:** Simulates real-world automated pass-timeline command buffers.
- **Effort:** 3–4 days.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- 47 test files, **563 passed tests** across all 21 component folders.

### Tests to Add
| Target | Test Description | Priority |
|---|---|---|
| `QualificationCertificateModal.test.tsx` | Assert special characters in operator name render safely without throwing | P2 |
| `CCSDSPacketInspectorModal.test.tsx` | Assert pagination limits rendered row count to 50 | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | COMP-01, ENH-COMP-01 | Sanitize Unicode text in `QualificationCertificateModal.tsx` |
| **Phase 2** | COMP-02 | Guard stream reader cancellation in `AICoPilotModal.tsx` |
| **Phase 3** | COMP-03, ENH-COMP-02 | Add pagination to `CCSDSPacketInspectorModal.tsx` |
| **Phase 4** | ADV-COMP-01 | Telemetry audio sonification prototype |
