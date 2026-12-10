# Tools & Workspaces — Read-Only Audit (2026-12-07)

Branch: `spike/g2-fault-contribution`. Wave 1, read-only: no product code was changed;
tests were only run.

## How this was read (evidence basis)

- Every source file in scope was read end to end, plus the shared modal infrastructure
  that decides whether a tool dialog is accessible (`layout/Modal.tsx`, `ModalLayer.tsx`,
  `ModalChrome.tsx`, `modalRegistry.tsx`, `modalFocusTrap.ts`).
- Every colocated test was read. Test comments were treated as claims, not proof; each
  claim below is traced to the product source line, not the test that asserts it.
- The brief asked for parser edge cases (truncated frames, unknown APID, endianness).
  The inspector is a synthetic frame **generator**, and the adoption corpus says so plainly
  (`data/adoption/content/ccsds-integration.md:22` "No CCSDS parser", `:150` "The name
  'packet inspector' oversells what ships"). Those parser facets are therefore evaluated
  as *product-scope* gaps, not as latent bugs in unexercised code.

### Gates (run, not fixed)

| Command (from `src/web`) | Result |
|---|---|
| `npx vitest run src/components/ccsds src/components/adoption src/components/ai src/components/commercial` (cold, first run) | **1 failed / 123** — `adoptionProgramme.test.tsx:253` (`findByRole('link', {name:/licensing and cost/i})` timed out) |
| same command, immediate re-run | **11 files / 123 tests, all green** |
| `adoptionProgramme.test.tsx` in isolation | **21/21 green** |
| `npx tsc -b` | **exit 0, no diagnostics** |

The single cold-run failure is a **non-deterministic gate** (see finding 6), not a code
defect: it reproduces only under cold module-graph load and clears on re-run and in
isolation.

---

## Findings (ranked)

### 1. P2 — CCSDS frame metadata contradicts the frame's own bytes
`src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx:275` stamps every generated
packet with `parsedValues: { ...buildParsedValues(state, rw2), subsystem: chosen.sub }`,
and the detail panel renders those live-state values under a heading that asserts they came
from the frame (`:434-474`, "Calibrated engineering units"). But the payload octets are
independently random (`:232-239`) and only the first byte is touched when a fault is active
(`:237-239`). So a `THERMAL_NODAL_STATUS` (0x301) packet renders RW-2 current, bus voltage,
battery SoC and tank pressure it never carried, and a decoder of the 28 octets recovers none
of them. **Failure scenario:** an engineer takes "the frame apart" (the doc's own exercise,
`ccsds-integration.md:160`) and finds the displayed engineering values are not in the hex
dump; the one honesty disclaimer is a subtitle at `:325`. **Injection/safety:** none — this
is a truth gap, not a parser bug.

### 2. P2 — The plan-gated features are sold but have no consumer in the console
`PricingModal.tsx:155-165` renders `FEATURE_ENFORCEMENT_SITES` verbatim, so each tier card
claims `apiAccess` → `GET /api/commercial/usage` and `auditExport` → `GET /api/commercial/audit`
are "gated on the plan". Both server routes and their `requireFeature` guards exist
(`src/server/src/routes/commercial.ts:457-500`), but in the web app **nothing calls
`fetchUsage` or `fetchAudit`** — the only references are their definitions in
`services/commercialService.ts:567,578`. **Failure scenario:** a customer buys Pro for "Usage
API access", opens the console, and finds no usage or audit surface anywhere; the capability
exists only as an HTTP endpoint and a line on the price card.

### 3. P2 — FMECA keyword inference over-matches on generic business prose
`data/fmecaMapping.ts:52` (`RW2_BEARING_DEGRADATION` keywords include `momentum`) and `:72`
(`COMMS_LINK_LOSS` keywords include `rf`) run as plain substring tests (`:137`), so a line
like *"maintain momentum on supplier onboarding"* maps to a reaction-wheel bearing fault and
*"confirm the RF of the requirement"* maps to a comms link loss. **Failure scenario:** an
honest gap list (the module's stated purpose, `:1-13`) is inflated with confident-looking
candidate matches the twin does not cover; against the brief's "FMECA mapping data integrity"
this is the integrity gap — the match is labelled `keyword` but the rationale reads like a
coverage claim. Fix direction: word-boundary match plus a stop-list, and/or require ≥2 hits.

### 4. P2 — CCSDS inspector: 7-of-7 APIDs but only 2 carry a health verdict
`APIDS` (`CCSDSPacketInspectorModal.tsx:32-40`) defines seven channels; `hasAnomaly` is
computed only for ADCS (0x101/0x102) and EPS (0x201/0x202) — every other APID yields
`hasAnomaly: null` → "UNVERIFIED" (`:159-165`). No rule classifies THERMAL/COMMS/PROP/
PAYLOAD frames. **Failure scenario:** an operator filtering to 0x301/0x401/0x501 sees a
permanently "UNVERIFIED" stream and may read the silence as "no health signal exists" rather
than "this tool does not check that subsystem". The "unknown APID" case of the brief: an
APID not in the table can never be produced, so the unknown-APID path is untested by
construction.

### 5. P2 — Detail-panel verdicts grade only ADCS/EPS; the other rows never carry a status
Adjacent to #4 but a distinct surface: the panel's RW-2 Current/Temp rows colour
red/green/caution off `ADCS_FAULT_TRIP_CURRENT_AMPS` and `THRESHOLDS.rw2Temp.critC`
(`CCSDSPacketInspectorModal.tsx:438-457`), while bus voltage / SoC / tank pressure rows
(`:458-469`) are always neutral. **Failure scenario:** a `THERMAL` or `COMMS` packet opened in
the detail panel shows four ungraded numbers and two graded ADCS numbers — the panel implies
the ungraded ones have no limit, and there is no `UNVERIFIED` affordance for them the way
there is for the table status.

### 6. P2 — The scoped test gate is non-deterministic under cold load
`adoptionProgramme.test.tsx:253` awaits `findByRole('link', {name:/licensing and cost/i})`
after rendering `<AdoptionWorkspace />`. The default `findBy*` timeout is elapsed wall-clock;
the suite's first test file in a cold `vitest run` pays the module-graph transform on the
larger scoped run (~28 s transform in the failing run) and the assertion times out; the suite
in isolation takes 9.5 s and passes, and a warm re-run passes 123/123. **Failure scenario:**
CI on a cold runner intermittently reds the adoption suite with no code change — a gate that
does not deterministically separate green from red is the most dangerous kind of evidence.
Direction: raise that assertion's timeout or lazy-load the body under an explicit wait, not a
wall-clock race. (Do not weaken: widen the wait, do not delete the assertion.)

### 7. P3 — PricingModal hard-casts `fetch` to `Response` in its own tests only
`pricingSurface.test.tsx:49-68` stubs `fetch` with the WHATWG `Response` global and the stub
takes `RequestInfo | URL`; the production `commercialService.ts` calls the same `fetch`
without that signature, but the test's stub shape is what the component consumes. **Failure
scenario:** none in production — this is a note that the pricing tests exercise a *mock
transport shape*, so the real `/api/commercial/plans` wire contract (headers, abort signal,
non-JSON body) is not covered by them. The service's own degrade-to-local path is what
guarantees a catalogue, and it is covered only indirectly.

### 8. P3 — FmecaMappingModal accepts unbounded input without a length guard
`FmecaMappingModal.tsx:33-36` holds raw textarea input with no max length; `mapFmeca`
(`data/fmecaMapping.ts:164-173`) splits on `\n` and maps every non-blank line synchronously in
the click handler. **Failure scenario:** a pasted 100k-line FMECA freezes the tab while
`matchLine` runs per line synchronously. Low severity (pilot-scoping surface, not the
console), but it is a data-integrity/robustness edge the audit was asked to cover.

---

## What is confirmed sound (so the Top 5 is not misread as "everything else is broken")

- **Focus trap / Escape / restore for the in-scope dialog tools is centralised and correct.**
  `Modal.tsx:142-199` owns autofocus, the document-level Tab capture (K4-12), refcounted
  scroll lock and restore-focus; `ModalLayer.tsx:65-85` owns the single Escape dispatcher,
  and its paint/Escape ordering is self-consistent (§10 sorts descending; `findLast` closes the
  lowest `escapeOrder`, which paints topmost). All in-scope dialogs (CCSDS, FMECA, AI co-pilot,
  Pricing) ship **zero** dialog roles of their own and are wrapped exactly once — pinned by
  `pricingSurface.test.tsx:292`, `CCSDSPacketInspectorModal.frame.test.tsx:402`,
  `d43ModalChromeContract.test.tsx`. Lazy-chunk load failures are caught: `RouteErrorBoundary`
  is a child of `Suspense` in `ModalChrome.tsx:269-275`, which is the nesting React requires
  for a boundary to see a lazy load rejection.
- **AI co-pilot failure/offline states are genuine, not swallowed.** Every gateway loss
  (no token / rejected fetch / non-2xx / non-SSE / mid-stream throw) is surfaced in a
  dismissable `role="status"` banner (`AICoPilotModal.tsx:385-413, 582-597`), and unmount
  cancels the reader via `abortRef`/`readerRef` (`:178-187`). The engine badge never claims
  "LLM" on a path the client cannot verify (`:83-91`). This is one of the strongest surfaces
  in the repo.
- **CCSDS time/length/CRC framing is correct and decodable.** BCD time (`:224-231`),
  §4.1.4 length (`:176-198`) and the M-1 transmitted-vs-recomputed CRC check (`:249-254`) are
  all pinned by decoding the rendered hex back (`frame.test.tsx`, `crcfail.test.tsx`). The
  endianness the brief asks about is byte-order-correct big-endian by construction.
- **FMECA mapping is honest by design.** `mapped:false` is first-class (`fmecaMapping.ts:11-14,
  148`), exact matches route through the real `normalizeFaultType` rather than a copy (`:122-131`),
  and the coverage export repeats the "not verified coverage" caveat (`:180`).
- **PlanBadge is passive and honest.** "Trial" is never a downgrade word, never shows a seat
  count, and follows the server-resolved `EntitlementSet` rather than re-deriving
  (`PlanBadge.tsx:61-70, 85-95`). `maxNamedSeats` **is** enforced server-side
  (`src/server/src/commercial/accounts.ts:717`); `orgAarVisibilityDays` is the one limit
  rendered but not enforced, and `__limits__.md:242-244` says so explicitly — the pricing
  surface honestly labels it "planned — not enforced today" (`PricingModal.tsx:258`).
- **Markdown rendering is not an injection vector.** `markdown.tsx` builds React elements
  only — no `dangerouslySetInnerHTML`; raw HTML is escaped (`:6-9`), hrefs are whitelisted
  (`:17`, `:78-114`), and `javascript:`/protocol-relative targets stay plain text (pinned at
  `adoptionProgramme.test.tsx:215-230`). There is no report-text → HTML path because report
  text is never rendered as HTML.
- **Strict-mode correctness.** `stateRef` is written in `useLayoutEffect`, never during
  render (`CCSDSPacketInspectorModal.tsx:131-134`); the interval depends only on `isPaused`
  so a 10 Hz parent cannot tear it down (`:137-290`).

---

## Top 5

1. **#1 CCSDS detail panel shows live-state values as if they were in the frame**
   (`CCSDSPacketInspectorModal.tsx:275, 434-474`). Highest-value truth fix: either decode
   the payload into the panel or label the panel "live state, not decoded from these bytes".
2. **#2 Plan-gated `apiAccess`/`auditExport` are sold with no console consumer**
   (`PricingModal.tsx:155-165` vs `commercialService.ts:567,578`). Either build the usage/
   audit surface or downgrade the price-card wording to "API endpoint, not yet surfaced".
3. **#3 FMECA keyword over-match** (`fmecaMapping.ts:52,72,137`). Generic words (`momentum`,
   `rf`) turn unrelated prose into confident coverage claims on the honesty-focused surface.
4. **#4 CCSDS verdict/panel coverage gap** (`CCSDSPacketInspectorModal.tsx:159-165, 458-469`).
   Five of seven APIDs never receive a health verdict and three detail rows are never graded
   — an operator can read tool silence as system health.
5. **#6 Non-deterministic scoped gate** (`adoptionProgramme.test.tsx:253`). A green/red test
   that depends on cold-load timing is worse than no test; widen the wait without weakening
   the assertion.

## Deliberately left out

- **CCSDS parser edge cases (truncated frames, unknown APID, endianness rejection).** No
  parser exists; the inspector is a generator, and the adoption corpus already states that
  gap explicitly (`ccsds-integration.md:22,150`). Writing them up as defects would be
  restating a documented non-feature as a bug.
- **`docs/audits/` and `src/models/twin/shared/`.** Excluded by the brief.
- **The instructor docked panel, AAR, certificate, campaign, ML, live-ingest, space-weather,
  scenario-authoring, multiplayer, theater, debrief, pilot and alarm-history modals.** These
  are other sessions' areas; they were read only as far as needed to establish the shared
  `Modal` contract and the role-count facts, and are not audited here.
- **Commit / push / branch operations, and any new npm dependency.** Out of scope by the
  brief; nothing was committed or pushed, and the checkout's existing uncommitted files were
  untouched.
- **Server-side commercial enforcement beyond the pricing claim.** The audit confirms
  `maxNamedSeats` is enforced and `orgAarVisibilityDays` is documented-unenforced; a full
  server commercial audit belongs to the server area, not this tools pass.

## Fleet

This pass ran without child agents: the scope (four directories plus the shared chrome) was
read end to end inline, which per the harness rules is cheaper than re-sending context to
scouts when one reader can hold it. `od-reviewer` was not dispatched because the deliverable
is findings-only (no diff to review) and a second reader of the same files would add tokens
without new evidence.