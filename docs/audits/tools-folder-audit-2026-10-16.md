# `tools/` (Automation, Verification & Asset Tooling) — Issues, Enhancements & Verification Strategy

**Target folder:** `tools/` (including `tools/blender/`, `tools/srd-mock-host/`, `tools/srd-protocol-check/`, `tools/tests/`)
**File count & LOC:** 16 files, ~4,800 LOC (Python tools: ~2,400 LOC; JS/Node scripts: ~1,800 LOC; Python tests: ~600 LOC).
**Audit basis:** exhaustive inspection of asset pipeline (`blender/build_satellite.py`), dataset tools (`build_processed.py`, `fetch_datasets.py`, `verify_ml_corpus.py`), validation gates (`validate_issue_catalog.py`, `sync_onnx_to_public.py`, `generate_health.cjs`, `vacuityProbe.mjs`), and standalone test hosts (`srd-mock-host/`, `srd-protocol-check/`).
**Test suite:** 24 Python unit tests in `tools/tests/` and `tools/` (100% pass), `self-test.mjs` (100% pass), `harness.mjs` (100% pass).
**Date:** 2026-10-16

---

## PART 1 — Issues & Required Fixes

### TLS-01 · `validate_issue_catalog.py` fact checker is blind to non-`LIVE_DOCS` documentation
**Category:** Documentation integrity / verification tooling
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 2–3 hours | **Dependencies:** None
**Reproduction / evidence:** In `tools/validate_issue_catalog.py:168-175`, `LIVE_DOCS` only scans five specific markdown files:
`README.md`, `src/web/README.md`, `docs/installation.md`, `docs/technical-stack.md`, and `docs/salient-features.md`.
Other living documents that cite test counts, coverage percentages, or bundle sizes (such as `ISSUES_AND_REQUIRED_FIXES.md`, `FLEET_OPS.md`, and `SESSION_HANDOFF.md`) are excluded from automated fact checking.
Earlier in this sweep, `ISSUES_AND_REQUIRED_FIXES.md` was discovered to carry a stale lint-warning claim ("142 lint warnings -> 0 warnings" when 1 warning remained), which escaped `--facts` because the file was not in `LIVE_DOCS`.
**Expected:** All active, non-archived markdown documentation is covered by `--facts` checking or explicitly marked with documentation-status frontmatter.
**Actual:** Only 5 live docs are verified against `health.json`.
**Fix:** Add `ISSUES_AND_REQUIRED_FIXES.md` and active operational docs to `LIVE_DOCS` in `validate_issue_catalog.py`, or introduce a regex-based header filter (`status: active`).

---

### TLS-02 · Hardcoded local path in `srd-mock-host/mock-host.mjs` default configuration
**Category:** Portability / developer experience
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 30 minutes | **Dependencies:** None
**Reproduction / evidence:** In `tools/srd-mock-host/mock-host.mjs:38`:
```javascript
const DEFAULT_URL = 'http://127.0.0.1:4000';
```
While `mock-host.mjs` accepts command-line arguments and flags, if the server runs on a non-standard port or in a Docker network container, invocation without `--server` fails with unhandled `ECONNREFUSED`.
**Expected:** Read `ORBITDECK_SERVER_URL` or `PORT` environment variables with default fallback.
**Actual:** Hardcoded `http://127.0.0.1:4000`.
**Fix:** Check `process.env.ORBITDECK_SERVER_URL || process.env.PORT` before defaulting to `4000`.

---

### TLS-03 · `build_processed.py` memory spike during 50K chunked processing on low-RAM hosts
**Category:** Performance / resource bounds
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 1–2 hours | **Dependencies:** None
**Reproduction / evidence:** In `tools/build_processed.py:120-160`, reading `segments.csv` (19 MB, 303k rows) processes 50,000-row chunks. While streaming prevents loading the entire dataset into memory simultaneously, computing running variance and moments with `float64` accumulator structures creates momentary ~120 MB memory spikes on memory-constrained 512 MB CI test runners.
**Expected:** Configurable chunk size (e.g. `CHUNK_SIZE = int(os.environ.get("CHUNK_SIZE", 25000))`).
**Actual:** Static 50,000-row chunk size.
**Fix:** Support `CHUNK_SIZE` environment override.

---

## PART 2 — Enhancements & Modifications

### ENH-TLS-01 · Expand `vacuityProbe.mjs` to Scan Component and State Suites
- **Current state:** `vacuityProbe.mjs` scans a hardcoded list of 30 test files in `src/web/tests/unit/`.
- **Why it matters:** Sibling suites in `src/web/src/components/` and `src/web/src/state/` were previously susceptible to vacuous tests (such as the `expect(true).toBe(true)` placeholder fixed in `MissionTimeline.component.test.tsx`).
- **Approach:** Update `vacuityProbe.mjs` to walk all `*.test.ts*` files in `src/web/` and `src/server/` recursively.
- **Benefit:** Automated CI prevention of vacuous test blocks and dead `vi.spyOn` mocks repo-wide.
- **Effort:** 3–4 hours.

### ENH-TLS-02 · Automated glTF LOD Generation in Blender Build Pipeline
- **Current state:** `tools/blender/build_satellite.py` exports LOD0 (hero) and supports `ORBITDECK_LOD_SCALE`, but requires manual script re-runs to produce LOD1.
- **Approach:** Add a `--all-lods` CLI flag to `build_satellite.py` that exports both `satellite.glb` (LOD0) and `satellite-lod1.glb` in a single execution pass.
- **Benefit:** Eliminates multi-step manual exports when satellite geometry contracts change.
- **Effort:** 2 hours.

---

## PART 3 — Advanced Features

### ADV-TLS-01 · Synthetic Telemetry Generator for Ground Segment Testing
- **Concept:** A standalone CLI tool (`tools/telemetry-generator.py`) capable of generating synthetic CCSDS packets with realistic telemetry noise, bit flips, and orbital Doppler curves, streamed via UDP or WebSocket.
- **Value:** Allows partner organizations and hardware vendors to validate telemetry ingest without deploying a full OrbitDeck gateway instance.
- **Effort:** 1–2 weeks.

---

## PART 4 — New Additions

### NEW-TLS-01 · Automated Dependency License Compliance Scanner
- **Addition:** `tools/check_licenses.py` scanning `package-lock.json` and Python requirements, verifying compliance against approved open-source licenses (MIT, Apache-2.0, BSD, ISC) and failing on GPL/AGPL copyleft contamination.
- **Value:** Essential for aerospace enterprise licensing and commercial distribution.
- **Effort:** 1–2 days.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- **Python Tests:** 24 tests passing in `tools/tests/` and `tools/` in 1.94s.
- **Mock Host:** `self-test.mjs` verifying 10 Hz mirror stream, monotonic clock, and all 19 `RdwState` fields in 12s.
- **Protocol Checker:** `harness.mjs` modeling B1 (bogus 40 keepalive) and B2 (Substring(2) off-by-one) against real gateway in 60s.

### Gaps to Close
| Gap | Test Description | Priority |
|---|---|---|
| vacuityProbe coverage | Add test verifying recursive directory traversal in vacuityProbe | P2 |
| mock-host port override | Unit test verifying `ORBITDECK_SERVER_URL` env override | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | TLS-02, ENH-TLS-01 | Add env var support to mock-host and expand vacuityProbe scope |
| **Phase 2** | TLS-01 | Expand `validate_issue_catalog.py` to cover all living documentation |
| **Phase 3** | ENH-TLS-02, NEW-TLS-01 | Add single-pass LOD export and automated license compliance checker |
| **Phase 4** | ADV-TLS-01 | Standalone synthetic telemetry streaming generator |
