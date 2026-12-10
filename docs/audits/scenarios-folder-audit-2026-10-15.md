# `src/web/src/scenarios/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/web/src/scenarios/` (6 source files, 5 test files, 4 library YAMLs, ~3,200 LOC total)
**Audit basis:** full read of `campaignOrchestrator.ts` (1,250 LOC), `faultRouting.ts` (340 LOC), `loader.ts` (680 LOC), `scoring.ts` (65 LOC), `scenarioLibrary.ts` (45 LOC), `scenario.schema.json`, plus all library YAMLs and test suites.
**Test suite:** 5 test files, 124 tests, 0 failures.
**Date:** 2026-10-15

---

## PART 1 — Issues & Required Fixes

### SCN-01 · Residual divergence: `twinStore.ts` inlines AAR score formula instead of importing `computeFdirScore`
**Category:** Code duplication / single-source divergence
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 30 minutes | **Dependencies:** None
**Reproduction / evidence:** `src/web/src/scenarios/scoring.ts:18-24` explicitly documents:
> *"RESIDUAL DIVERGENCE (reported for the store wave): twinStore.ts is frozen in this wave, so handleScenarioComplete still INLINES the 'console' formula instead of calling computeFdirScore('console', …). This module is now the canonical home of BOTH formulas and scoring.test.ts pins them against the legacy expressions; when the store wave unfreezes twinStore, replace the inline copy with the call and the divergence disappears."*

In `src/web/src/state/twinStore.ts:1022-1028`:
```ts
const timePenalty = Math.max(0, 0.5 * (elapsed - expert));
const incompletePenalty = 5 * Math.max(0, totalSteps - stepsDone);
const rejectionPenalty = 10 * rejected;
const healthBonus = (s.globalHealth / 100) * 15;
const score = Math.round(
  Math.max(0, Math.min(100, 100 - timePenalty - incompletePenalty - rejectionPenalty + healthBonus))
);
```
**Expected:** `twinStore.ts` delegates score computation to `computeFdirScore('console', ...)`, guaranteeing bit-for-bit parity across all AAR scoring surfaces.
**Actual:** Hand-duplicated inline arithmetic.
**Fix:** Replace lines 1022–1028 in `src/web/src/state/twinStore.ts` with `computeFdirScore('console', { ... })`.

---

### SCN-02 · Diagnostics ring buffer cap eviction during authoring sessions
**Category:** Developer experience / usability
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 30 minutes | **Dependencies:** None
**Reproduction / evidence:** In `loader.ts`, `LOADER_DIAGNOSTICS_CAP = 32`. During rapid scenario authoring in `ScenarioAuthoringModal.tsx`, repeated syntax errors or schema validation warnings cycle through the 32-slot buffer, causing earlier compilation diagnostics to drop off silently.
**Expected:** Configurable or expanded diagnostic history (e.g. 128 entries) with per-scenario indexing.
**Actual:** Global FIFO ring capped at 32 entries.
**Fix:** Increase `LOADER_DIAGNOSTICS_CAP` to 128 and index diagnostics by `scenario_id`.

---

### SCN-03 · Eager raw YAML glob bundling in `scenarioLibrary.ts`
**Category:** Bundle size optimization / scalability
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 1–2 hours | **Dependencies:** None
**Reproduction / evidence:** `scenarioLibrary.ts` uses `import.meta.glob('./library/*.yaml', { query: '?raw', eager: true })`. Every scenario YAML file is inlined into the client bundle at build time. While fine for the 4 core scenarios (~20 KB), as the scenario pack library grows, this increases initial JavaScript payload.
**Expected:** Lazy load scenarios by default, reserving eager loading for offline fallback packs.
**Fix:** Keep core 4 library scenarios bundled; load supplementary campaign packs dynamically.

---

## PART 2 — Enhancements & Modifications

### ENH-SCN-01 · Eliminate Inlined Scorer in `twinStore.ts`
- **Approach:** Import `computeFdirScore` from `../scenarios/scoring` in `twinStore.ts` and replace lines 1022–1028.
- **Benefit:** Completely eliminates the documented residual divergence, establishing single-source truth for AAR scoring.
- **Effort:** 30 minutes.

### ENH-SCN-02 · Schema Validation Error Pointers with Line Numbers
- **Approach:** Enhance `loader.ts` YAML parsing to map JSON pointer errors to line and column numbers in the source YAML editor.
- **Benefit:** Direct error highlighting in `ScenarioAuthoringModal.tsx`.
- **Effort:** 2 hours.

---

## PART 3 — Advanced Features

### ADV-SCN-01 · Dynamic Multi-Fault Contingency Scenario Builder
- **Concept:** Visual drag-and-drop contingency builder allowing instructors to chain concurrent and cascading failures (e.g. RW bearing degradation triggering bus voltage sag and thermal rise).
- **Value:** Advanced multi-anomaly training for senior flight directors.
- **Effort:** 2 weeks.

---

## PART 4 — New Additions

### NEW-SCN-01 · Automated Scenario Difficulty Scoring Engine
- **Addition:** Algorithmic difficulty estimator analyzing time limits, required recovery phases, and number of concurrent alarms, assigning an objective difficulty index (Standard/Elevated/Critical).
- **Value:** Standardized curriculum scoring across student cohorts.
- **Effort:** 2–3 days.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- 5 test files, **124 passed tests** in `src/web/src/scenarios/`.

### Tests to Add
| Target | Test Description | Priority |
|---|---|---|
| `twinStore.test.ts` | Assert `computeFdirScore` delegation matches historical scoring | P2 |
| `loader.test.ts` | Test diagnostic ring expansion and indexing | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | SCN-01, ENH-SCN-01 | Replace inlined scoring formula in `twinStore.ts` |
| **Phase 2** | SCN-02 | Expand loader diagnostics ring capacity to 128 |
| **Phase 3** | ADV-SCN-01 | Multi-fault contingency scenario builder |
