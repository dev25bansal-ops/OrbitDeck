# Read atlas 21 — web UI slice A (3d / aar / console / fdir / layout / mcc)

Scope: `src/web/src/components/{3d,aar,console,fdir,layout,mcc}` plus the four standalone
colocated tests directly under `components/` (`d43ModalChromeContract.test.tsx`,
`dialogSemantics.test.tsx`, `mccPaletteContract.test.ts`, `w59SmallFolders.test.tsx`).

Enumerated count (original snapshot, HEAD 2026-12-03): **210 files** = 204 tracked in the six
dirs + 2 untracked (`3d/viewer.css`, `aar/evidence-report.css`) + 4 standalone. Per-directory:
3d 67 (66 tracked + 1 untracked), aar 8 (7+1), console 12, fdir 4, layout 15, mcc 100.
Working tree at branch `spike/g2-fault-contribution`; `git status` then showed 64 modified files
in scope — each entry below is marked `[tracked]`, `[modified]` or `[untracked]` from that
snapshot. Read in full; working tree bytes, not HEAD. Census note (2026-12-11 remeasure): the
entries below now head **217** files on disk (3d 74, aar 8, console 12, fdir 4, layout 16,
mcc 96, ErrorBoundary 3, standalone 4; 206 tracked + 11 untracked), reconciled against disk
(`git ls-files` + `find`); the per-entry `[tracked]`/`[modified]`/`[untracked]` tags are the
original-snapshot marks and have not been re-derived.

## components/ — standalone contract tests

### src/web/src/components/d43ModalChromeContract.test.tsx (222 lines) [tracked]
- Purpose: pins the D-43 "one dialog role, host-owned" layering contract across three modals
  (MissionDebriefModal, MissionTheaterModal, MultiplayerRoomModal) rendered standalone and
  inside the shared `Modal`.
- Key exports/symbols: none; describe `D-43 modal chrome contract (one dialog role, host-owned)`;
  helpers `expectOverlayRootNoDialog` / `expectOverlayRootWithDialog`; `?raw` imports of the
  three modals' source.
- Contracts/invariants: `MissionDebriefModal`/`MissionTheaterModal` ship ZERO `role="dialog"`
  inside the shared host (exactly 1 dialog total); `MultiplayerRoomModal` (audit fix) declares
  its own role and nests (2 dialogs, host+body) inside the shared Modal — never two siblings;
  every modal owns an overlay root `.fixed.inset-0.z-50`; the old in-flow `flex-1` strip root
  is gone; content anchors ('1 · Fork frame', 'LOAD JOURNAL', '1. Choose a seat') preserved.
  W59 anti-staleness guard: the `socketService` vi.mock must cover EVERY symbol the three
  modals import, verified by regex over `?raw` source with an anti-vacuity assertion
  (`wanted.size > 0`).
- Cross-refs: `layout/Modal`, `debrief/MissionDebriefModal`, `theater/MissionTheaterModal`,
  `multiplayer/MultiplayerRoomModal`; mocks `state/twinStore`, `services/socketService`,
  `sim/branchSimulator`.
- Observations: the W59 comment block (lines 66-73, 115-127) documents that this suite was
  previously RED for an infrastructure reason — useful history, not a defect.

### src/web/src/components/dialogSemantics.test.tsx (264 lines) [tracked]
- Purpose: pins that every tool displayed as a dialog exposes exactly one named modal boundary,
  with `aria-modal` and a resolvable `aria-labelledby` target.
- Key exports/symbols: `expectDialog(container, titleFragment)`; covers SimulinkModelViewerModal,
  MLAnomalyMonitorModal, RealDataStreamingModal, SpaceWeatherHUDModal, ScenarioAuthoringModal,
  MultiplayerRoomModal, CampaignRunner (incl. `hostedByModal` variants).
- Contracts/invariants: exactly one `[role="dialog"]`, `aria-modal="true"`, `aria-labelledby`
  resolves to an element containing the title fragment; `hostedByModal` tools must NOT add a
  second dialog (the shared host remains the only boundary); MultiplayerRoomModal must own a
  named close button 'Close multiplayer training room' that invokes onClose (bare-overlay audit:
  onClose was renamed `_onClose` and never invoked).
- Cross-refs: `layout/Modal`, several sibling modal folders, `utils/telemetryRingBuffer`,
  `scenarios/campaignOrchestrator` (FakeOrch class so `new` works); mocks ml/federated/socket/
  twin/liveTelemetry/telemetryStore/groundPassPlanner.
- Observations: uses `CSS.escape` for label lookup — fine in jsdom.

### src/web/src/components/mccPaletteContract.test.ts (162 lines) [tracked]
- Purpose: `@vitest-environment node` source-text guard (F7 + N11) — the MCC surface must use
  the `mcc-*` @theme token ladder, never Tailwind raw palette classes.
- Key exports/symbols: `SCOPE` array of `?raw` imports (TelemetryReplayBar, TelemetryDashboard,
  FDIRChecklistPanel, AlarmHistoryModal, PilotReportModal, ModalLayer, WorkspaceGrid);
  `RAW_PALETTE` and widening `N11_RAW_PALETTE` regexes; CRLF normaliser.
- Contracts/invariants: no `text-rose/amber/emerald/cyan/slate-300|400`, `hover:bg-rose-*`,
  `bg-slate-900/` in code lines of the four F7 files; no any-shade raw palette in the three N11
  files; positive half asserts the replacement tokens still exist (`bg-mcc-nominal`,
  `text-mcc-critical`, `od-dialog-backdrop`, `mcc-panel`, …) so deleting the token fails loudly;
  scan self-test requires every file > 500 chars (anti-vacuity).
- Cross-refs: `src/index.css` @theme tokens (lines 55-61 cited); sibling suites that pin the
  token side behaviourally (TelemetryDashboard.test).
- Observations: comment notes `?raw` of index.css is NOT used because the Tailwind Vite plugin
  returns an empty string for CSS modules — token renames there are only caught indirectly.

### src/web/src/components/w59SmallFolders.test.tsx (855 lines) [tracked]
- Purpose: W59 regression suite for the fleet/replay/mathworks folders — behavior-only render
  assertions (deliberately no source-text scans).
- Key exports/symbols: describe blocks for `fleet — Attach Console binds the RIGHT spacecraft`,
  `replay — play timer never seeks out of range`, `scrubber clamping`, `keyboard shortcuts`,
  `bookmark markers`, `control accessibility`, `simulink — tab semantics`, `honest labeling`.
- Contracts/invariants: ConstellationFleetView must bind each row to the exact
  `SPACECRAFT_MODELS` id (GalaxEye→galaxeye-drishti-01 etc; the old positional `[1]` bug),
  disable Attach Console for a twin-less row (pixxel-firefly-03), derive summary cards from
  data (93.0% Average, '6 In-Orbit Assets'); TelemetryReplayBar timer clamps at maxIndex,
  never seeks an empty/singleton buffer, 1x vs 5x tick rates, stale out-of-range playbackIndex
  clamps, isLive flip stops the transport permanently (asserted via onSeek calls, not button
  label), window keydown ignores Ctrl+R and typing targets AND activatable elements (F2:
  button/[role=button]/[role=tab]/anchor keep Space/arrows), bookmark buttons
  'Jump to event: <label>' seek+leave live; Simulink tablist roving tabindex, Arrow/Home/End,
  aria-selected/controls/labelledby wiring, no window.alert, disabled labelled
  `SLX Bundle (unavailable…)`, banned compliance vocabulary scan across all four panels
  (anti-vacuity: scannedCharacters > 400).
- Cross-refs: `fleet/ConstellationFleetView`, `replay/TelemetryReplayBar`,
  `mathworks/SimulinkModelViewerModal`, `sim/spacecraftModels`, `types/replay`.
- Observations: line 114 references `onCloseNoop` before its function declaration at line 191 —
  legal hoisting, but the helper is declared far from use. Line 667-671: two `renderBar` calls
  in one test leave the first mounted (documented pattern elsewhere as the source of a false
  green in the certificate suite) — here assertions use `getAllByRole(...)[0]` so it is
  intentional but fragile.

## components/ErrorBoundary/ (3 files: root boundary, route boundary, test)

### src/web/src/components/ErrorBoundary.tsx (86 lines) [tracked]
- Purpose: root crash-containment boundary (H-7) — any throw from the viewer,
  propagator or FDIR steps previously white-screened the console and lost the
  AAR; this catches, shows recovery UI, preserves the session where possible.
- Key exports/symbols: `ErrorBoundary` class component (+ default); Props
  {children, fallback?}; State {hasError, error}; getDerivedStateFromError,
  componentDidCatch (console.error; comment notes production would report).
- Contracts/invariants: custom `fallback` fully replaces the default panel;
  default panel is a `role="alert"` full-viewport surface naming the failure
  ("The workspace stopped") with the error message behind a Technical details
  disclosure; Retry clears state and re-renders children IN PLACE (no reload);
  Hard Reload calls `window.location.reload()` with honest copy that the twin,
  ring buffer, replay history and AAR in JS memory are lost (BUG-10).
- Cross-refs: pinned by `ErrorBoundary/errorBoundary.test.tsx`; sibling
  `ErrorBoundary/RouteErrorBoundary`.
- Observations: `handleRetry` is misnamed — it is the hard-reload path; the
  in-place recovery is the inline Retry button's setState at line 62.

### src/web/src/components/ErrorBoundary/RouteErrorBoundary.tsx (127 lines) [modified]
- Purpose: per-route containment (Q-04) — each route tree (/ai, /replay,
  /console, dialogs) is wrapped independently so one subtree's throw (e.g.
  WebGL context loss) cannot blank the whole console.
- Key exports/symbols: `RouteErrorBoundary` class (+ default); Props
  {routeName, brief?, dialogTitle?, fallback?, onRetry?, onDismiss?};
  MAX_RETRIES=3; renders shared `ModalErrorPanel` from layout/ModalChrome.
- Contracts/invariants: fallback titled by dialogTitle ("Could not open: …")
  or "This section could not load", naming the isolated route; Retry re-renders
  children in place and fires onRetry, cap 3 then primary becomes "Reload
  console" (page reload); Dismiss clears error AND retryCount and fires
  onDismiss (the ModalChrome close path); `data-route-error={routeName}` sits
  on the role="alert" surface via surfaceProps; brief variant restores the
  light-paper treatment; dialog mode uses size xl; custom fallback replaces.
- Cross-refs: `layout/ModalChrome.ModalErrorPanel` (slot contract: children /
  surfaceProps / retryLabel / variant / size); pinned by
  `errorBoundary.test.tsx`.
- Observations: retryCount deliberately survives getDerivedStateFromError
  (Partial<State> omits it) so repeated throws accumulate toward the cap;
  dialog mode nests the panel backdrop inside Modal's trap by design (header
  comment lines 93-98).

### src/web/src/components/ErrorBoundary/errorBoundary.test.tsx (321 lines) [modified]
- Purpose: W59 coverage for both boundaries — previously neither was imported
  by any test, so defects here would only surface mid-incident as a blank
  panel or an inescapable trap.
- Key exports/symbols: `Boom` (always-throwing child), flag-controlled
  thrower (external flip — render-time mutation would be consumed by React's
  re-attempt pass and measure nothing), `withoutConsoleError` spy helper.
- Contracts/invariants: throwing child caught and unmounted, not re-thrown;
  fallback names route/subsystem + error message; announces via role="alert"
  only (no assertive aria-live spam); "Retry this section" recovers in place
  preserving the live twin and re-catches on re-throw; cap spent → "Reload
  console"; Dismiss clears + onDismiss (ModalChrome close path); onRetry
  fires when provided; NO callbacks → buttons still clear state; faulty
  route does not blank a sibling; brief treatment and dialog-xl width;
  custom fallback replaces; root Retry clears WITHOUT location.reload.
- Cross-refs: `../ErrorBoundary`, `./RouteErrorBoundary`.
- Observations: the header's 7-point pin list is the contract — item 7 exists
  because the two CTAs (in-place Retry vs destructive reload) are easy to
  confuse and only one is safe by default.

## components/aar/

### src/web/src/components/aar/AfterActionReviewModal.tsx (352 lines) [modified]
- Purpose: post-run debrief panel — score, elapsed, checklist steps, telemetry count,
  benchmark comparison bars, subsystem-integrity grid and derived evaluator observations.
- Key exports/symbols: `AfterActionReviewModal` (props: record, onClose, onRestart,
  onOpenCertificate?); `BENCHMARK_DISPLAY_SCALE_SECONDS = 180`; local `fmtSeconds`, `fmtPct`,
  `barWidth`, `hasUnreadableIntegrity`; imports `baselineQualifier`,
  `buildEvaluatorObservations` from `./aarEvaluatorObservations`.
- Contracts/invariants: ZERO `role="dialog"` (shared Modal owns it) but owns overlay root
  `.fixed.inset-0.z-50.od-dialog-backdrop`; all four controls named (close is icon-only,
  aria-label 'Close after-action review'); non-finite readings render '—' plus a
  "no usable reading" note, never NaN and never a clamped number; non-finite bar → `width: 0%`
  (valid CSS, empty track) rather than `NaN%`; status colour ladder
  Recovered→text-mcc-nominal, Mission Impaired→text-mcc-caution, else text-mcc-critical;
  synthetic runs show 'SYNTHETIC — DEMO RUN' and 'Display only — not stored'; durability line
  is measured from `twinStore.getLastAarPersist()` (null→'Saving record…', ok→'Stored run:
  <8-char id>', no-token→'Not stored (offline)', else 'Not stored (write failed)');
  certificate fallback uses `showToast` (never alert) with a truthful "no certificate is
  available" message; the baseline block states "not a measured standard"; exactly one
  `.od-control-primary` ('View Official Certificate').
- Cross-refs: `state/twinStore` (`getLastAarPersist`, `subscribeAar`), `utils/toast`,
  `services/aarPersist` type `PersistAarResult`, `./evidence-report.css`.
- Observations: `record.stepsCompleted/record.totalSteps` rendered raw at line 191 — no
  finiteness guard, unlike score/elapsed/telemetry (minor asymmetry, counts are integers in
  practice). `record.seniorBaselineComparison` assumed present (line 207) — would throw on a
  record without it, but the type requires it.

### src/web/src/components/aar/QualificationCertificateModal.tsx (531 lines) [modified]
- Purpose: the keepable qualification certificate — record-backed figures, real SHA-256
  verification hash, PDF export, print (via the same PDF), and RS256-signed bundle download.
- Key exports/symbols: `QualificationCertificateModal` (record, operatorName?, onClose);
  `integrity` memo (mean of finite readings, `pct:null` when none), `integrityText`,
  `integrityNote`, `scoreText/reactionText/recoveryText`, `unreadableFigures`, `figuresNote`,
  `buildCertificatePdf` (jsPDF dynamically imported), `exportCertificate`, `exportSignedCertificate`,
  `printCertificate`.
- Contracts/invariants: hash computed from `buildCertificateHashInput(record, certNumber)` in
  an async wrapper so a synchronous throw becomes a rejected promise → `verificationHash:null`
  → prints/signs refuse; `certNumber` prefers `record.certNumber` (stable hashes across PDF,
  stored record and signed export), else mints `OD-CERT-<6 digits>-TN26` once via lazy state;
  absent integrity → '—' + note, never '0.0%'; PDF and page share ONE string per figure;
  print requires a resolved hash (refuses otherwise); synthetic runs cannot export/print/sign;
  signed export requires `twinStore.getLastAarPersist()` ok and passes certNumber server-side;
  print hooks `.certificate-print-root/.certificate-print-body` + `print-hidden` on the three
  action buttons; zero dialog roles; exactly one `.od-control-primary`.
- Cross-refs: `./certificateHash` (re-export of `@shared/aarCanonicalization`),
  `./aarEvaluatorObservations.baselineQualifier`, `services/aarPersist.exportSignedAar`,
  `utils/toast`, `state/twinStore`, jspdf.
- Observations: page still renders `record.telemetryLogCount` raw in the PDF footer (line 244)
  — guarded on the AAR banner but not here, though the type is a number. `record.status`
  printed raw too (fine).

### src/web/src/components/aar/aarEvaluatorObservations.ts (98 lines) [tracked]
- Purpose: pure derivation of the debrief's evaluator observations and the baseline qualifier
  suffix; split out of the modal to satisfy `react/only-export-components`.
- Key exports/symbols: `BENCHMARK_DISPLAY_SCALE_SECONDS` (re-declared here as export),
  `baselineQualifier(basis)` → '(planning estimate — not measured)' | '(basis not stated)',
  `buildEvaluatorObservations(record)` → 3 strings quoting record fields only.
- Contracts/invariants: an unknown/missing basis must read as UNSTATED, never measured; no
  invented prose (W62/HONESTY-3 removed RW-2-specific friction/cold-spare/CCSDS claims);
  subsystem parsed from `SCN-<SUBSYS>-NN` id token; reaction time '—' when non-finite;
  mistakes[] quoted verbatim or the honest "no telecommands were rejected" line.
- Cross-refs: `types/satellite.AARRecord`; consumed by both aar modals.
- Observations: `BENCHMARK_DISPLAY_SCALE_SECONDS` is now exported from BOTH this file (line 33)
  and declared privately in AfterActionReviewModal.tsx (line 35) — two constants with the same
  name/value; the modal imports its helpers from this sibling but re-declares the constant
  locally, so a future edit to one could drift from the other (the exact hazard the constant
  was introduced to prevent).

### src/web/src/components/aar/certificateHash.ts (51 lines) [tracked]
- Purpose: the certificate's canonical hash input re-export + WebCrypto SHA-256 digest +
  PDF-safe name sanitizer.
- Key exports/symbols: `buildCertificateHashInput` (re-export from
  `@shared/aarCanonicalization`), `computeCertificateHash(canonicalInput) → Promise<string|null>`,
  `sanitizePdfName(name)`, alias `certificateCanonicalInput`.
- Contracts/invariants: digest returns null when `crypto.subtle` is missing — never fabricates;
  lower-case 64-hex output; `sanitizePdfName` NFKD-normalises diacritics and strips non-ASCII
  for Helvetica rendering (COMP-01). The canonicalisation module is the SAME one the server
  imports, so client/server hashes cannot drift; it throws fail-closed on non-finite fields
  (relied on by the modal's async wrapper).
- Cross-refs: `@shared/aarCanonicalization`; used by the modal and
  `tests/unit/certificateHash.test.ts` (per comment).
- Observations: `buildCertificateHashInput` is imported at line 23 solely so the local alias
  re-export at line 52 can bind — harmless, but three names for one function
  (`buildCertificateHashInput`, alias, and the shared module's own) invites confusion.

### src/web/src/components/aar/evidence-report.css (64 lines) [untracked]
- Purpose: shared reading treatments for retrospective/evidence surfaces (`.evidence-body`,
  `.evidence-heading`, `.evidence-kicker`, `.evidence-section(-title)`, `.evidence-note`,
  `.evidence-value`, `.evidence-metrics` grid, `.evidence-field`, `.evidence-range`,
  `.evidence-plot` recharts overrides, `.evidence-paper` brief-token remap).
- Key exports/symbols: CSS classes only; consumes `--color-mcc-*` and `--color-brief-*` tokens
  with `--evidence-metric-*` indirection so the paper variant re-themes the same grid.
- Contracts/invariants: dialog chrome comes from index.css (comment line 1); `.evidence-paper`
  remaps metric rule/surface/label to brief tokens for the light certificate sheet.
- Cross-refs: imported by both aar modals; token names come from `src/index.css` @theme.
- Observations: none found.

### src/web/src/components/aar/AfterActionReviewModal.test.tsx (507 lines) [modified]
- Purpose: first component suite for the debrief panel — honesty (ISS-14), NaN contract
  (NAN-2/NAN-5), a11y naming (A11Y-2), I8 palette conversion, certificate hand-off,
  record-traceability and durability claims.
- Key exports/symbols: `record()` fixture factory, `renderedText()`, `mountAar()`,
  `withPersist()` doMock helper; describes `the baseline is qualified…`,
  `an unreadable subsystem reading is reported as absent`, `every control … named and
  reachable`, `the debrief wears the cockpit palette`, `the certificate button opens the
  viewer, or says plainly that it cannot`, `durability — the panel reports what actually
  happened`.
- Contracts/invariants: baseline qualifier present on block AND both rows, no
  istrac/nasa/esa/ntrs/sfrm/ecss/ground-truth vocabulary; 'basis not stated' fallback;
  no NaN/Infinity text and ≥3 em-dashes when three readings are bad; senior-baseline bar is
  the single `.h-full.bg-mcc-info` element with a finite `width` (palette pin I8: sky→mcc-info);
  exactly 4 named controls, close is icon-only; zero dialog roles + overlay root; forbidden
  light-island classes list; status class pins; toast text must not claim 'encrypted' or
  'ready for certification'; durability states via vi.doMock + `vi.resetModules` dynamic
  re-import; synthetic sample suppresses saving/stored claims.
- Cross-refs: `data/sampleAarRecord.SAMPLE_AAR_RECORD`, `types/satellite`.
- Observations: `textOf`-style whole-body scans are used for negative claims; the file leaves
  `vi.doMock` unregistered in some branches if an assertion throws before `doUnmock` — tests
  pass today but the pattern can leak a mock across files (vitest isolates per-file, so
  contained).

### src/web/src/components/aar/QualificationCertificateModal.test.tsx (1036 lines) [modified]
- Purpose: comprehensive certificate suite — real digest equality, ISS-18 baseline-inside-hash,
  certNumber binding, PDF/page agreement, print pipeline, NAN-3/NAN-4 absence contracts,
  signed export decisions, chrome/a11y.
- Key exports/symbols: jsPDF constructor patch (`pdfCalls.texts/save/autoPrint`),
  `PINNED` clock, `mountCertificate`, `awaitPdfComposed`, `textOf`, `integrityCellValue`,
  `signedExport` hoisted mock; describes covering digest, fields, honesty, PDF, printing,
  chrome, signed export.
- Contracts/invariants: page digest === `computeCertificateHash(buildCertificateHashInput(
  record, OD-CERT-<pinned last6>-TN26))`; 95 s vs 150 s baselines must serialise to different
  canonical strings and digests; two mounts at different clocks differ; WebCrypto missing →
  'unavailable' and print refuses with zero PDF composed; `score: NaN` record renders (no throw
  from render) with '— / 100' and refuses print; PDF cells match page strings incl.
  'Verification Hash: SHA-256 <digest>' and 'Verification Hash: unavailable'; absent integrity
  written as '—' into PDF not '0.0%'; partial mean 80.0% + note; fully-readable record carries
  NO note and cell '98.5%'; operator-name default replaced not supplemented; banned compliance
  vocabulary scanned over BOTH leaf texts and whole-page text; print hooks/count pinned;
  signed export: stored→bundle downloads + toast names verify path, unstored→impl not called,
  no-token→'locally only', in-flight→disabled 'Signing…'.
- Cross-refs: `./certificateHash`, `./QualificationCertificateModal`, `state/twinStore`,
  `services/aarPersist` (both mocked/hoisted at the bottom half).
- Observations: line 151-152 `const el = document.querySelector('strong')!; void el;` — dead
  code left in `textOf` (harmless but noise). Extensive comments document previously
  FALSE-GREEN tests (two live mounts at same pinned clock), now fixed — a strong example for
  the report.

### src/web/src/components/aar/aarHonestyParity.test.tsx (275 lines) [tracked]
- Purpose: cross-surface parity — the debrief and certificate, fed the SAME record, must tell
  the SAME story (HONESTY-2); plus W62 evaluator-observation derivation.
- Key exports/symbols: `mountBoth(aar)`, `record()`; describes
  `the certificate and the debrief tell the same story` and
  `evaluator observations are derived from the record, never from its title`.
- Contracts/invariants: all-unreadable integrity → both sides '—' + 'no usable reading', no
  `\d+\.\d%`; partial → cert 80.0% and both sides carry the note; `score: 0` renders '0 / 100'
  on both (falsy-guard discriminator); zero telemetry/steps render as 0/4 and '0 vectors';
  fully readable record carries NO absence note; NaN score+elapsed → certificate '— / 100',
  debrief `— / 100` and no 'NaNs', while real 512 stays '512 vectors'; no 'friction < 0.08',
  'Successfully commanded cold spare RW-4', or 'CCSDS S-Band downlink' prose; honest lines
  ('Anomaly contained to the ADCS subsystem', '4/4 steps completed', 'no telecommands were
  rejected') survive.
- Cross-refs: both aar modals; `canvas-confetti` mocked; jsPDF real (canvas probe nulled).
- Observations: `vi.mock('jspdf')` is NOT used here (the real jsPDF composes the certificate
  PDF only if export is clicked — it isn't), so no risk; the file comments that `mountBoth`
  cannot be used for NaN score because the hash wait would time out — good documented boundary.
## components/fdir/

### src/web/src/components/fdir/FDIRChecklistPanel.tsx (419 lines) [modified]
- Purpose: the recovery checklist an operator walks step by step — current step, phase, time
  limit, consequence, action button ("Uplink Recovery CMD" for command steps, "Confirm &
  Proceed" otherwise), other steps list, acceptance criteria, scenario clock.
- Key exports/symbols: `FDIRChecklistPanel` (props: scenario, satelliteState, onExecuteCommand
  async, onCompleteScenario(timing), onRestartScenario); local `ChecklistStep` = FDIRStep &
  { healthAtCompletion? }; refs `stepTimingsRef`, `elapsedRef`, `busyStepsRef`,
  `completedScenarioRef`, `stabilityRef`, `seenSatelliteRef`.
- Contracts/invariants: only the CURRENT step offers an action button (no skipping);
  a rejected/failed/malformed uplink does NOT advance the step (CMD REJ counts into
  rejectedCommands; thrown RPC surfaces "CMD FAULT"); §3.A auto-verify scores ONE observation
  per distinct `satelliteState` object identity (a mount scores one, never two — a
  single-step verify scenario must NOT complete at mount) and never auto-completes a step
  carrying commandSnippet; scenario completion side effects fire exactly once
  (`completedScenarioRef` latch) and publish `reportCampaignFDIRTiming` with the same numbers
  as `onCompleteScenario`; ONE clock — `completedAt` stamps and graded timings both read
  `elapsedRef.current` (F10); scenario prop change resets all state; 1 Hz interval is cleared
  on unmount; timer freezes on completion; reset control is icon-only with
  `aria-label="Reset Scenario"` (title kept as tooltip); TELEMETRY_QUERY_* snippets
  auto-complete with a read-only diagnostic message.
- Cross-refs: `parseCommandSnippet` from `../mcc/commandConsoleLogic`,
  `getSubsystemHealth`/`SubsystemHealthBand` from `./subsystemHealth`,
  `reportCampaignFDIRTiming` from `scenarios/campaignOrchestrator`; pinned by
  `FDIRChecklistPanel.w59.test.tsx` + `subsystemHealth.nan.test.ts`; embedded by
  `layout/WorkspaceGrid`.
- Observations: line 301 has an `eslint-disable-next-line react-hooks/exhaustive-deps` while
  line 96 uses `oxlint-disable-next-line` — two lint stacks referenced in one file (repo may
  run both, but the disable comments sit on different tools). `progress` element uses
  Tailwind arbitrary variant selectors for webkit/moz bars (line 339) — fine. `update` copies
  `[...checklistSteps]` from a closure; the busySteps guard makes the stale-closure race
  benign, but two fast completions of different steps could still lose one update (not
  reachable — only the current step has a button).

### src/web/src/components/fdir/subsystemHealth.ts (112 lines) [tracked]
- Purpose: pure per-subsystem health band derivation ('nominal' | 'degraded' | 'faulted')
  from live SatelliteState — the signal behind §3.A auto-verify and completed-row badges.
- Key exports/symbols: `SubsystemHealthBand`, `getSubsystemHealth(subsystem, state)`.
- Contracts/invariants: null/undefined state → 'faulted'; a present-but-NON-FINITE numeric
  channel (NaN/±Inf) is UNREADABLE → 'degraded', never 'nominal' (isUnreadable guard, so
  absent telemetry never masquerades as health); adcs judges the ACTIVE wheel pool only
  (falls back to all wheels if none active; empty pool → degraded); eps from battery status
  + non-empty cells; thermal from per-node limits + finite temperature; comms from RF carrier
  lock + 3 dB SNR margin, deliberately NOT battery status; payload/obc/propulsion fall back to
  globalHealth (<60 or any alarm → faulted; <85 → degraded) unless propulsion carries its own
  status.
- Cross-refs: `types/satellite` (ComponentStatus, SatelliteState, SubsystemType); mirrored
  conventions with `useSatelliteState.ts:226-231` per the header comment; pinned by
  `subsystemHealth.nan.test.ts` and the W59 panel suite.
- Observations: header comment lines 14-17 claim "Both symbols are re-exported from
  FDIRChecklistPanel.tsx" — but the panel's own comment block (FDIRChecklistPanel.tsx:40-47)
  says the re-export was REMOVED because it re-triggered the lint rule. The two comments
  contradict each other; the panel imports the symbols directly (line 48) and does not
  re-export. Stale claim in `subsystemHealth.ts:14`.

### src/web/src/components/fdir/subsystemHealth.nan.test.ts (183 lines) [tracked]
- Purpose: pins the non-finite rollup contract — a NaN channel must never certify 'nominal'
  for any subsystem.
- Key exports/symbols: `rf()` and `state()` fixtures; describe
  `subsystemHealth — a NaN channel must not roll into "nominal"`.
- Contracts/invariants: NaN wheel health / node temperature / RF SNR / globalHealth all →
  'degraded' (RED-on-revert: comparisons against NaN are false); finite low readings still
  degrade; finite healthy states still nominal (no over-degrade); empty wheel pool / missing
  battery / no nodes → degraded; comms judged from RF not battery; final sweep over all seven
  subsystem names asserts none returns 'nominal' under NaN injection.
- Cross-refs: `./subsystemHealth`, `types/satellite`.
- Observations: the eps injection in the sweep is a no-op fn with the fixture's empty cells
  doing the work — documented inline (lines 168-170); fine but slightly indirect.

### src/web/src/components/fdir/FDIRChecklistPanel.w59.test.tsx (759 lines) [tracked]
- Purpose: the checklist panel's behavioural suite — sequential walk, uplink rejection,
  §3.A debounce counting twin ticks, double-click guard, timer freeze, A11Y-6 reset naming,
  unmount timer teardown, F10 one-clock pin, plus subsystemHealth band cases.
- Key exports/symbols: `scenario()` / `satelliteState()` / `renderPanel()` / `actionButton()` /
  `singleVerifyStep()` helpers; `campaignBridge` hoisted mock; describes
  `the checklist renders as a sequential walk`, `DEFECT — a step cannot be marked complete…`,
  `DEFECT — a scenario cannot be signed off before the twin has observed anything`,
  `DEFECT — an in-flight uplink cannot be fired twice`, `DEFECT — the elapsed clock freezes…`,
  `subsystemHealth — bands are derived…`, `FDIR-UNMOUNT`, `F10 — one clock…`.
- Contracts/invariants: one action button, labelled by phase; rejected uplink keeps the step
  open and reports CMD REJ; thrown RPC reports CMD FAULT; malformed snippet aborts without
  uplink; single verify step does NOT complete at mount but DOES on the second distinct
  satelliteState identity, and never re-fires on same identity; command steps never
  auto-verify; double-click issues one RPC; completion callback fires once; clock freezes at
  0:05 after completion (vacuous-pass-resistant assertion via queryAllByRole filter);
  reset control is the only textless button and carries aria-label; every scheduled interval
  is cleared on unmount; T+ stamp equals reported `stepCompletions[0]`.
- Cross-refs: `./FDIRChecklistPanel`, `./subsystemHealth`, `types/satellite`;
  `campaignOrchestrator` stubbed (comment cites stray NUL bytes in that module at the time —
  history, worth re-checking whether still true).
- Observations: line 36-39 comment says `campaignOrchestrator.ts` "contained five stray NUL
  bytes inside isFiniteNumber, which fails the transform for every importer" — if that has
  since been fixed, the comment is stale history; if not, it's a real repo hazard owned
  elsewhere.

## components/layout/

### src/web/src/components/layout/Modal.tsx (218 lines) [modified]
- Purpose: the single accessible dialog primitive — role/aria-modal/aria-labelledby
  (sr-only title), boundary autofocus, Tab trap, previous-focus restore, refcounted body
  scroll lock, and a document-level capture Tab recovery.
- Key exports/symbols: `ModalProps` { title, children, visibilityFilter? }, `Modal`;
  module state `dialogStack`, `scrollLockCount`, `savedBodyOverflow`; helpers
  `topmostDialog()` (DOM-order, compareDocumentPosition), `lockBodyScroll`/`unlockBodyScroll`.
- Contracts/invariants: exactly one dialog role per wrapped modal; Escape stays in
  ModalLayer; topmost = LAST in DOM order (not mount order — lazy chunk resolution can
  invert); Tab from outside is pulled into FIRST (LAST on Shift+Tab) of the topmost dialog
  only; focus restores to the element focused at mount, skipped when detached
  (`isConnected`); scroll lock releases only when the LAST stacked dialog unmounts; the
  visibility predicate is written in a LAYOUT effect (render-phase ref write was a real
  bug per the W59 comment); `visibilityFilter` exists only for jsdom (no layout).
- Cross-refs: `./modalFocusTrap` (DEFAULT_VISIBLE, queryFocusable, tabWrapTarget);
  reachable through ModalChrome.ModalSlot; pinned by `Modal.test.tsx` and
  `modalLayerRegistry.test.tsx` (sibling-stack production shape).
- Observations: `dialogStack` and `scrollLockCount` are module-level singletons — safe in
  the single-app usage, but two independent React roots would share them silently.

### src/web/src/components/layout/ModalChrome.tsx (277 lines) [modified]
- Purpose: the render components of the modal architecture — header Tools menu
  (HeaderToolMenu + ToolMenuRow), legacy single nav buttons (ModalNavButton/OpenNavButton/
  ToggleNavButton), ToolLoading status card, and ModalSlot (Suspense -> Modal ->
  RouteErrorBoundary -> registry render).
- Key exports/symbols: `HeaderToolMenu`, `ModalNavButton`, `ToolLoading`, `ModalSlot`
  ({def, ctx}); local MENU_ROW class, TOOL_LABELS map (short display names per ModalId).
- Contracts/invariants: menu opens focused on the FIRST menuitem; supports
  ArrowDown/Up/Home/End with wrap; Escape closes the menu, preventDefaults (I12
  single-dispatcher) and returns focus to the trigger; Tab exits the menu and refocuses the
  trigger; outside mousedown closes; toggle rows keep the menu open and expose aria-pressed;
  trigger has aria-haspopup="menu", aria-expanded, aria-controls; menu height measured from
  visualViewport; `variant: 'panel'` renders BARE (no Modal/overlay — instructor only);
  a render returning null renders nothing (no bare empty Modal flash); every dialog slot
  title feeds the Modal's accessible name.
- Cross-refs: `state/modalStore` (openModalId, useModalStore, ModalId), `./Modal`,
  `../ErrorBoundary/RouteErrorBoundary`, `./modalRegistry`.
- Observations: TOOL_LABELS duplicates labels that also live in each def's `nav.label`
  (e.g. 'Operations rulebook' vs nav.label 'FOD'); a new nav entry without a TOOL_LABELS
  entry silently falls back to nav.label — benign but two sources of display names.
  `nav.className` in the registry is documented "no longer used for painting" yet is still
  present on every def (dead weight; not a defect).

### src/web/src/components/layout/ModalLayer.tsx (96 lines) [modified]
- Purpose: registry-driven render loop for every overlay, the single priority-ordered
  Escape dispatcher, and the orphaned-cert-flag reclaim.
- Key exports/symbols: `ModalLayer({ctx})`, `MODAL_PAINT_ORDER` (MODAL_DEFS sorted by
  escapeOrder descending), default export.
- Contracts/invariants: M-5 — ONE Escape closes the highest-priority VISIBLE overlay
  (`findLast` over paint order where modalDefVisible), marks the event preventDefault;
  hidden higher-priority defs never steal the key; handler bound once and reads latest ctx
  via a layout-effect ref (BUG-01); when `aarRecord` transitions non-null->null, `open.cert`
  is closed (orphan reclaim) but a record-present cert open is untouched; unmount removes the
  window listener.
- Cross-refs: `./modalRegistry` (MODAL_DEFS, closeModalDef, modalDefVisible, ModalCtx),
  `./ModalChrome` (ModalSlot, ToolLoading), `state/modalStore`.
- Observations: `MODAL_PAINT_ORDER` is computed once at module load — registry edits require
  a module reload (fine, registry is static). The ignored-Escape `preventDefault` is a
  contract spread across ModalLayer, HeaderToolMenu and ColdEntryBanner with no shared
  constant.

### src/web/src/components/layout/modalFocusTrap.ts (71 lines) [tracked]
- Purpose: pure focus-trap math — focusable query and wrap decision, testable without
  layout.
- Key exports/symbols: `DEFAULT_VISIBLE` (getClientRects length > 0), `queryFocusable
  (container, isVisible?)`, `tabWrapTarget(container, focusables, active, shiftKey)`.
- Contracts/invariants: FOCUSABLE_SELECTOR excludes tabindex="-1", disabled and hidden
  inputs; wrap: nothing focusable -> null (do not fight); focus outside/on container -> first
  (or last on Shift+Tab); forward from last -> first; backward from first -> last; mid-list ->
  null.
- Cross-refs: consumed by `./Modal`; pinned by the `tabWrapTarget (pure decision)` block in
  `Modal.test.tsx`.
- Observations: none.

### src/web/src/components/layout/modalRegistry.tsx (588 lines) [modified]
- Purpose: the single declaration site for every overlay/dialog/docked panel — MODAL_DEFS
  (19 defs), lazy chunk imports, visibility/close logic, FMECA deep-link helper, and header
  nav order.
- Key exports/symbols: `ModalCtx`, `ModalNav`, `ModalDef`, `FMECA_ADOPTION_SECTION`,
  `setAdoptionSectionForFmeca()`, `MODAL_DEFS`, `closeModalDef`, `modalDefVisible`,
  `getModalDef`, `NAV_HEADER`, `NAV_GROUP_A`, `NAV_GROUP_B`.
- Contracts/invariants: ids unique; escapeOrder unique and deterministic (cert 0 -> aar 1 ->
  ... -> pilot 19); `storeId: null` only for the data-driven 'aar'; 'cert' visible only when
  flag AND record; 'aar' ignores its flag entirely (record alone); FMECA close hook writes
  `?view=adopt&section=fmeca-to-scenario` over any stale section then dispatches popstate so
  an already-mounted AdoptionWorkspace re-reads it; instructor is `variant: 'panel'`; pricing
  must NOT be a panel (shipped bug: store flag set but nothing rendered); every NAV_HEADER id
  resolves with a non-empty nav.ariaLabel; all heavy modals are React.lazy (~30 KB chunks).
- Cross-refs: `state/modalStore`, `../instructor/InstructorControlPanel` (eager import!),
  every modal folder; pinned by `modalLayerRegistry.test.tsx`, `MissionHeaderWorkspaceGrid
  .test.tsx`, `ColdEntryBanner.test.tsx` (Escape stack).
- Observations: `InstructorControlPanel` is imported EAGERLY (line 38) from this
  data+logic file — every consumer of the registry pays that module graph; everything else is
  lazy. The def `nav.className` fields still carry loud coloured pill classes
  (sky/indigo/emerald/amber/rose/cyan/violet, e.g. lines 223, 319, 337, 355, 371, 410, 458,
  486) that the redesign comments call out as the anti-pattern — dead but contradictory to
  the "colour = severity" doctrine; the N11 palette guard does not scan this file.

### src/web/src/components/layout/MissionHeader.tsx (361 lines) [modified]
- Purpose: the console header — brand/home, four view toggles (3D Twin / Ground Track / MCC
  / Wall), wall clocks + mission-clock chip + link-state, spacecraft selector, fleet button,
  audio mute, voice button, Tools menu, session-expiry chip; plus a public variant for
  landing/adopt.
- Key exports/symbols: `MissionHeader` (satelliteState, viewMode, setViewMode, isAudioMuted,
  onToggleAudio, onSelectSpacecraft); internal `MissionClockChip`, `SessionExpiryChip`,
  `MissionReadouts`, `VIEW_LINKS`; SESSION_EXPIRY_VISIBLE_MS.
- Contracts/invariants: exactly ONE view button reports aria-pressed; each view toggle has
  an accessible "Switch to ..." name; a view switch moves focus to the corresponding
  `[data-view-target]` button of the NEW header (paper<->instrument replacement); spacecraft
  select labelled "Select spacecraft model" and maps value to model; pass readout says
  "PASS Ns LEFT" (remaining time, N8) and carries textual LINK LIVE/NO LINK so colour is not
  the sole carrier; link icon is static (no animate-); wall clocks tick 1 Hz ONLY at
  >=1440px (matchMedia gate, addListener fallback); session-expiry chip renders only inside
  the final 10 min (30 s probe otherwise); the landing/adopt variant hides ALL flight-only
  controls (Tools menu absent, no menuitem reachable per I13) and shows the Adoption guide
  link.
- Cross-refs: `services/apiAuth` (getApiToken/getApiTokenExpiresInMs),
  `hooks/useMissionClock`, `state/modalStore.openModalId('fleet')`, `sim/spacecraftModels`,
  `./VoiceIOButton`, `./ModalChrome.HeaderToolMenu`; pinned by
  `MissionHeaderWorkspaceGrid.test.tsx`.
- Observations: SessionExpiryChip's fast tick calls setRemainingMs(getApiTokenExpiresInMs())
  with no equality guard (the slow probe has one) — 1 Hz re-render only inside the window,
  acceptable but asymmetric. `activeView?.[4]` (line 347) indexes the VIEW_LINKS tuple
  positionally for the subtitle — brittle against tuple reordering.

### src/web/src/components/layout/WorkspaceGrid.tsx (288 lines) [modified]
- Purpose: console workspace composition — FDIR checklist, TelemetryDashboard and the
  3D/ground-track viewport in a responsive grid; routes dashboard uplinks through the
  room-aware uplink path.
- Key exports/symbols: `WorkspaceGrid` (satelliteState, alarms?, selectedComponent (unused,
  documented), setSelectedComponent, activeScenario?, scenarioRunId?, viewMode, handlers);
  module-level `GATEWAY_UPLINK_SEQ`, `routeDashboardUplink(executeLocal, cmd, params)`;
  React.lazy TelemetryDashboard and Satellite3DViewerR3F.
- Contracts/invariants: MCC-F1 — dashboard quick-uplink + terminal commands go through
  decideUplinkRoute: follower seat -> sendTelecommand and OK ONLY after matchUplinkAck
  correlates this seat's in-flight uplink; host or solo -> local execute via the App handler;
  no-route / vanished room -> honest "FOLLOWING HOST — uplink via room console only.";
  fault -> UNKNOWN outcome message; FDIR panel re-keyed `${scenario.id}:${scenarioRunId}`
  so a restart remounts; main is focusable (#main-content, tabIndex -1) for the skip link;
  exactly three labelled section landmarks whose viewport name switches with viewMode;
  no-active-scenario placeholder text.
- Cross-refs: `state/twinStore.isHosting`, `services/socketService` (getJoinedRoomId,
  getRoomRole, isRoomConnected, onRemoteEffect, onRoomError, sendTelecommand),
  `../mcc/commandConsoleLogic` (decideUplinkRoute, matchUplinkAck, seatIdForRole,
  classifyRoomError, commandEchoDetail, emitCommandEcho, GATEWAY_ACK_WINDOW_MS); pinned by
  `WorkspaceGridUplinkRouting.test.tsx` + shell tests in `MissionHeaderWorkspaceGrid.test
  .tsx`.
- Observations: the FDIR panel receives `onExecuteCommand` UNROUTED (line 223) while the
  dashboard gets `routedExecuteCommand` (line 247) — FDIR commands from a follower seat would
  hit the local twin. Possibly intentional (checklists are solo/host drills) but an
  asymmetry worth flagging: WorkspaceGrid.tsx:223-225 vs :247.

### src/web/src/components/layout/ColdEntryBanner.tsx (189 lines) [modified]
- Purpose: first-console-entry onboarding strip — what OrbitDeck is/is not, computed
  fault/scenario counts, and six doors (MCC, adopt guide, worked AAR, pricing, pilot report,
  FMECA) plus a limits-register link and a dismiss control.
- Key exports/symbols: `ColdEntryBannerProps` (placement?, onNavigate('mcc'|'adopt'|'wall'),
  onOpenFmeca, onOpenLimits, onOpenSampleAar, onOpenPricing, onOpenPilot), `ColdEntryBanner`,
  default export; DISMISS_KEY `orbitdeck.coldEntry.dismissed`; `isColdEntry()`,
  `wasDismissed()`.
- Contracts/invariants: decides visibility ONCE on mount (deliberately non-reactive);
  `placement` prop overrides the URL heuristic (I2, App owns placement); any query param
  suppresses the legacy gate (so ?perf=1 is never covered); dismissal persists in
  localStorage and degrades to session-only hide when storage throws; Escape dismisses ONLY
  when no dialog is open (isAnyModalOpen() read per keypress) AND the event was not already
  defaultPrevented (I12/R-ESC-1/2); counts come from SUPPORTED_FAULT_TYPES.length and
  SCENARIO_LIBRARY.length (N3, never typed literals); copy states "not a mission control
  system and not connected to any real vehicle" and "Nothing here is flight data".
- Cross-refs: `@shared/faultNames`, `scenarios/scenarioLibrary`, `state/modalStore`
  (isAnyModalOpen); pinned by `ColdEntryBanner.test.tsx` PIN 1-10; Escape ordering depends
  on ModalLayer's preventDefault.
- Observations: `onNavigate` prop type includes 'wall' but no control emits it (pinned as
  intentional in PIN 5).

### src/web/src/components/layout/VoiceIOButton.tsx (321 lines) [modified]
- Purpose: header voice controls — push-to-talk mic (hold pointer, Shift+V, or Enter/Space),
  annunciation toggle for spoken alarm callouts, and the pending-confirm status chip.
- Key exports/symbols: `VoiceIOButton`; CONFIRM_TIMEOUT_MS = 15_000; internal
  `executeMatch`, `setConfirm`, `handleMatch`, `handleNoMatch`, `startSession`,
  `stopSession`, `toggleAnnunciation`.
- Contracts/invariants: voice is an input method, never an auth bypass — executeMatch
  consults `consoleAccess(getRoomRole(), isRoomConnected())` (roomConnected mandatory: the
  role-race seat used to default to full SOLO authority), checks per-seat allowedCommands,
  and refuses while following; ambiguous matches enter a confirm state bound to the
  producing burstId (number, passed explicitly because sessionRef is nulled in the callback)
  and expire after 15 s; a new grammar match replaces a pending confirm; a clear command
  while pending drops the pending and runs; unmount stops the session, clears the timer,
  clears the module-singleton pending confirm and disposes the service; the mic is keyboard
  operable (Enter/Space keydown start, keyup stop, e.repeat guarded) and declares
  aria-keyshortcuts="Shift+V"; recognition-unavailable renders an aria-disabled span with an
  accessible reason; the annunciation toggle exposes aria-pressed; the pending-confirm chip
  is role="status".
- Cross-refs: `state/twinStore` (isFollowing, executeCommand), `services/voiceIOService`
  (voiceIO, PushToTalkSession, VoiceMatch), `services/socketService`,
  `../mcc/commandConsoleLogic.consoleAccess`, `../mcc/windowUiMath.isEditableTarget`,
  `utils/toast`; pinned by `VoiceIOButton.test.tsx` and header routing suites.
- Observations: `onError`/`onEnd` do not clear the confirm timer — only unmount and the 15 s
  expiry do; a recognition error mid-confirm leaves the chip until expiry (minor). Cleanup
  calls `voiceIO.dispose()` on every unmount; whether dispose resets annunciation is
  unverified — if it does, the toggle silently resets across view switches (worth a probe).

### src/web/src/components/layout/Modal.test.tsx (427 lines) [modified]
- Purpose: pins the dialog primitive — pure tabWrapTarget decisions, K4-12 escape recovery
  via document capture, topmost-by-DOM-order in sibling stacks (incl. mount-vs-DOM
  divergence for lazy chunks), FEAT-14 focus restore (detached invoker, stacked and double
  unmount), and refcounted scroll lock.
- Key exports/symbols: `mountSingle`, `escapeToBackground`, `Host` fixtures; describes
  `tabWrapTarget (pure decision)`, `K4-12: escape recovery...`, `FEAT-14: focus restore on
  close`, `scroll-lock (dialog-semantics rollout)`.
- Contracts/invariants: forward wrap to first even with trailing tabindex=-1; escaped Tab
  pulled to FIRST, Shift+Tab to LAST; LATER-in-DOM sibling dialog owns recovery even when it
  mounted FIRST (lazy chunk order); listener removed on unmount; focus restores to invoker,
  skipped if detached; stacked close restores into the buried dialog; double unmount restores
  the ORIGINAL opener (cert's captured View-Cert button is detached -> isConnected skips it,
  aar's restore wins); body overflow auto->hidden->auto; lock survives until the last dialog
  closes.
- Cross-refs: `./Modal`, `./modalFocusTrap`.
- Observations: the suite documents an earlier FALSE premise (nested Modal wins) and its
  replacement — good history. The double-unmount restore depends on effect cleanup order,
  which the test pins via React semantics; a future StrictMode change would expose it.

### src/web/src/components/layout/modalLayerRegistry.test.tsx (693 lines) [modified]
- Purpose: the registry-layer suite — modalDefVisible gates, closeModalDef, getModalDef,
  registry integrity (unique id/escapeOrder, nav resolve + aria labels, instructor panel),
  the M-5 Escape chain, data-driven visibility across ctx updates (W64) incl. orphan cert
  flag reclaim, sibling-slot stack ordering, Tools-menu focus handoff, single Escape
  dispatcher (I12), ModalSlot chrome + error isolation, FMECA "what now" and pricing wiring.
- Key exports/symbols: `makeCtx`, `mountLayer`, `mountBothDialogs`, `stubChunk` mocks.
- Contracts/invariants: 'aar' ignores its flag; 'cert' needs flag AND record; Escape closes
  highest-priority VISIBLE only (cert beats theater when both visible; hidden cert loses);
  latest ctx via ref; listener removed on unmount; one dialog per visible slot, siblings not
  nested, each named; record cleared -> aar slot unmounts; new record re-opens (not a
  ratchet); orphaned open.cert reclaimed only on a non-null->null transition; cert paints
  above aar and owns escaped Tab; Tools-menu Escape closes menu only, second Escape closes
  the modal; ModalSlot one dialog with resolvable aria-labelledby == registry title; panel def
  renders no dialog; null render renders nothing; throwing modal fenced by
  RouteErrorBoundary with heading "Could not open: ..."; FMECA adoption step renders and
  routes with popstate-clearing close; pricing def exists, renders inside a real dialog, is
  not a panel variant.
- Cross-refs: `./ModalLayer`, `./ModalChrome`, `./modalRegistry`, `state/modalStore` (REAL
  store), lazy modal chunks stubbed; `Element.prototype.getClientRects` polyfilled for the
  DEFAULT_VISIBLE trap path.
- Observations: the getClientRects polyfill (lines 420-422) is never restored — per-file
  isolation contains it. The 5 s lazy-import budgets are documented as a thrice-red gate — a
  flake risk in full-suite runs.

### src/web/src/components/layout/MissionHeaderWorkspaceGrid.test.tsx (523 lines) [modified]
- Purpose: console-shell suite — header view toggles, spacecraft selector, registry nav
  names/menu store writes, N8 pass readout, I7 clock gating, I13 landing-view tool hiding,
  audio toggle, and WorkspaceGrid composition/landmarks/re-keying.
- Key exports/symbols: `renderHeader`, `stubMatchMediaWide`, `baseProps`.
- Contracts/invariants: exactly one aria-pressed view button; setViewMode called with the
  mode; four named toggles; selector label/value/options mapping; every NAV_HEADER ariaLabel
  present behind the Tools trigger; rulebook menuitem sets store flag; instructor toggle
  aria-pressed flips; pilot report reachable from the menu (I4); "PASS 192s LEFT" and
  textual LINK LIVE/NO LINK; static link icon; ZERO 1 Hz intervals on a narrow viewport,
  exactly one on a wide viewport, and a real UTC tick after 1 s; no Tools trigger and no
  flight menuitems on landing; aria-expanded/controls wiring; WorkspaceGrid groundtrack vs 3d
  exclusivity; telemetry + FDIR always mounted; focusable main; FDIR re-key produces a fresh
  DOM node; null scenarios/alarms tolerated; three labelled regions with a mode-dependent
  viewport name.
- Cross-refs: `./MissionHeader`, `./WorkspaceGrid`, `state/modalStore`; lazy viewers and
  VoiceIOButton mocked; SPACECRAFT_MODELS mocked to two entries; apiAuth + useMissionClock
  mocked.
- Observations: the matchMedia stub is deleted after each case and `vi.restoreAllMocks` also
  restores the setInterval spy — good hygiene. The redundant `pressed.length >= 1` assertion
  (line 120) sits beside the stricter view-group count; harmless.

### src/web/src/components/layout/WorkspaceGridUplinkRouting.test.tsx (255 lines) [modified]
- Purpose: MCC-F1 pins — the dashboard's onExecuteCommand prop must ride the SAME routed
  uplink decision as the console.
- Key exports/symbols: `mocks` hoisted bag (executeCommand, isHosting, sendTelecommand,
  getJoinedRoomId, getRoomRole, isRoomConnected, effectHandlers, errorHandlers, results),
  `emitEffect`, `renderGrid`, `clickQuickUplink`; TelemetryDashboard replaced by a probe
  button whose onClick invokes the prop.
- Contracts/invariants: follower -> sendTelecommand only, no OK before the correlated
  broadcast (exact commandName + parameters; another seat's ACK cannot settle it), then
  'true:ROOM ACK — executed by ROOM-INSTRUCTOR'; host -> local execute with 'true:ACK';
  solo -> local; follower with null room id -> 'false:FOLLOWING HOST — uplink via room
  console only.' with nothing sent anywhere.
- Cross-refs: `./WorkspaceGrid`; mocks twinStore/socketService.
- Observations: the module header cites App.tsx:98 / WorkspaceGrid.tsx:116 /
  CommandConsole.tsx:257 / voiceUplink.tsx:97 — likely stale after this branch's edits (the
  current call sites are WorkspaceGrid.tsx:202-205). Minor stale citations.

### src/web/src/components/layout/ColdEntryBanner.test.tsx (449 lines) [modified]
- Purpose: front-door suite — gate, dismissal persistence, per-callback routing, copy
  honesty, nav-target confinement, Escape layering (I3) and one-Escape-one-consumer (I12),
  placement contract (I2), computed counts (N3), FLIGHT-desk hint (N10).
- Key exports/symbols: `setUrl`, `mount`, `renderedText`, `mountLayerThenBanner`; PIN 1-10
  describes.
- Contracts/invariants: renders on empty search incl. region name "About OrbitDeck"; hidden
  when dismissed or under any query param; dismiss writes '1' and survives remount; the
  callback count matrix [navigate, fmeca, limits, sampleAar, pricing] fires exactly one each;
  copy contains is/is-not/limits statements and no '$'/'%'; only mcc+adopt are ever passed to
  onNavigate; placement overrides URL but never dismissal; Escape with pricing open leaves
  the banner and storage untouched and `defaultPrevented === true` on the consumed event;
  second Escape dismisses; Tools-menu Escape likewise; a modal opened mid-session is honoured
  (gate read per keypress); scenario count 12 comes from the mocked library, never the word
  "ten"; hint says "FLIGHT desk".
- Cross-refs: `./ColdEntryBanner`, `./ModalLayer`, `./ModalChrome`, `./modalRegistry`,
  `state/modalStore` (real), `scenarios/scenarioLibrary` mocked to 12 entries.
- Observations: mocks `../commercial/PricingModal` while the Escape case opens 'pricing'
  through the real store — ModalLayer's lazy chunk therefore resolves to the stub, consistent.

### src/web/src/components/layout/VoiceIOButton.test.tsx (97 lines) [tracked]
- Purpose: pins push-to-talk keyboard operability and discoverability.
- Key exports/symbols: voiceIOService mock with a no-op PushToTalkSession (burstId=1);
  describe `VoiceIOButton — push-to-talk keyboard operability`.
- Contracts/invariants: mic button named /hold to talk/i and exposes aria-keyshortcuts
  "Shift+V"; Enter keydown starts the burst (aria-pressed true); Space does too.
- Cross-refs: `./VoiceIOButton`; mocks twinStore/socket/commandConsoleLogic/toast.
- Observations: the commandConsoleLogic mock returns `allowedCommands: []` — any future test
  reaching executeMatch would be blocked by the empty vocabulary; no current test does.

### src/web/src/components/layout/dialogShellRatchet.test.ts (105 lines) [modified]
- Purpose: source-text ratchet so the DialogShell migration cannot regress —
  ModalChrome's DialogShell now owns the backdrop+surface two-div structure
  and the DIALOG_WIDTHS size scale (previously hand-rolled in 17+ bodies).
- Key exports/symbols: `MIGRATED_BODIES` (18 {file, size} entries);
  `ALLOWLIST` ({keySuffix, why} — mcc/AlarmHistoryModal self-trapped dialog,
  ModalChrome itself); `?raw` glob scans of component sources.
- Contracts/invariants: width tokens map to the exact Tailwind widths the
  migration preserved (a silent resize goes red); no non-allowlisted source
  reintroduces a raw `od-dialog-surface … max-w-*` surface or hand-rolled
  `od-dialog-backdrop fixed inset-0` root; every migrated body renders
  through `<DialogShell>` at its recorded size with no raw chrome of its own;
  allowlisted files must still exist (a stale exemption is drift too).
- Cross-refs: `layout/ModalChrome` (DialogShell, DIALOG_WIDTHS, DialogSize);
  bodies span aar/adoption/ai/campaign/ccsds/commercial/debrief/fleet/fod/
  live/mathworks/ml/multiplayer/pilot/scenarios/spaceweather/theater.
- Observations: header prose says "17 modal bodies" (line 4) but
  MIGRATED_BODIES lists 18 — count drift in the comment; the list is the
  guard, the prose is not.

## components/console/

### src/web/src/components/console/TelemetryDashboard.tsx (724 lines) [modified]
- Purpose: the main telemetry instrument — alarm annunciator with ACK, five subsystem
  tabs (ADCS / EPS / Thermal / RF / Propulsion), tile grids with threshold annunciation,
  a lazy reaction-wheel strip chart, and a command-uplink terminal with seat-aware gating.
- Key exports/symbols: `TelemetryDashboard` (state, alarms, onAcknowledgeAlarm, async
  onExecuteCommand); internal `readTelemetry`, `absentOr`, `TelemetryPoint`; constants
  ALARM_SAMPLE_MIN_INTERVAL_MS=250, FEED_HEALTHY_WARN_LOW=70, CMD_* FlightCommand literals;
  React.lazy ReactionWheelChart with ReactionWheelSparkline Suspense fallback.
- Contracts/invariants: every numeric tile routes through `readTelemetry` → 'NO DATA' for
  null/undefined/NaN, never a bare unit and never a throw; absent strip samples carry NaN
  (`absentOr`) so charts BREAK rather than plot 0; RW-2 resolved by wheel IDENTITY (`id===2`)
  so tiles and chart agree after a spare promotion (K4-30); history samples once per mission
  second, alarm branch bounded by the 250 ms floor (K4-19) — never the pre-M-3 10 Hz firehose;
  log rows keyed by a monotonic `nextLogIdRef` id (K4-48), never index; the terminal starts
  COLD (no fabricated seed events) and stamps mission time `formatMissionClock(...CLOCK_3H)`;
  seat gating via `consoleAccess(roomRole, roomConnected)` — quick buttons disabled and
  parseCommand rejects NOT AUTHORIZED before any RPC; double-submit blocked by cmdBusyRef
  cleared in `finally`; alarm ACK is a real named `<button>`; five tabs expose aria-pressed
  (colour is not the sole carrier); GREEN banner requires a PRESENT feed AND finite
  globalHealth >= 70; uplink input has an sr-only `<label for>`.
- Cross-refs: `@shared/commandVocabulary`, `@shared/fodThresholds`
  (ADCS_FAULT_TRIP_CURRENT_AMPS, FOD_THRESHOLDS, isFodBatteryWarning),
  `../mcc/commandConsoleLogic` (consoleAccess, notAuthorizedForSeat, parseCommand),
  `../mcc/missionClockFormat`, `services/socketService`, `utils/audioManager`,
  `./ReactionWheelSparkline`; pinned by `TelemetryDashboard.test.tsx` (~1612 lines) and
  `TelemetryDashboardA11y.test.tsx`; mounted lazily by `layout/WorkspaceGrid`.
- Observations: line 375-376 tab strip uses aria-pressed and the comment admits the fuller
  `role=tab`/roving-focus pattern is not implemented — documented gap. Cell matrix renders
  `state.battery.cells.map` without a null guard on `cells` (line 538) — a frame with
  `battery` present but `cells` undefined throws; the ABSENT-SAMPLE work guarded every numeric
  FIELD but not the array itself (contrast `(state.thermalNodes ?? [])` at 568/576). Minor:
  `state.attitude`, `state.starTrackers`, `state.solarArrays` also indexed without array
  guards (lines 415-416, 453-457, 494-495) — consistent with the type, but the "legitimate
  state, not an exception" doctrine is applied field-by-field, not container-by-container.

### src/web/src/components/console/ReactionWheelChart.tsx (140 lines) [modified]
- Purpose: the recharts strip chart for RW-1/2/3 motor current — three Line series over a
  30-sample window with a Brush scrubber, plus an sr-only data table carrying every value.
- Key exports/symbols: `ChartPoint` (time, rw1_amps, rw2_amps, rw3_amps), `ChartDatum`,
  `toChartData(history)` (non-finite → null), `ReactionWheelChart`; default export.
- Contracts/invariants: absent (non-finite) samples map to `null` and every `<Line>` sets
  `connectNulls={false}` so a dropped frame is a visible gap, never a plotted zero; a genuine
  0 stays 0; header states "30-sample window · 1 Hz nominal" (never "10 Hz"); the chart is
  NOT role="img" — the sr-only table with caption is the AT path; Brush travellers stay 8 px
  (pointer accelerator only).
- Cross-refs: `./TelemetryDashboard` (lazy), `./ReactionWheelSparkline` (fallback twin);
  pinned by `ReactionWheelChart.test.tsx` (RATE-CAPTION, ABSENT-SAMPLE via `toChartData`).
- Observations: sr-only table keys rows by index (`key={i}`) — fine for an append-only
  rolling window (no reorder/prepend), unlike the dashboard's log list.

### src/web/src/components/console/ReactionWheelSparkline.tsx (105 lines) [modified]
- Purpose: dependency-free inline-SVG fallback shown while the recharts chunk streams in —
  same box, same rolling window, same auto-extending Y domain.
- Key exports/symbols: `ReactionWheelSparkline({history})`; default export; local `line(key)`
  path builder.
- Contracts/invariants: Y domain = max(1.2, peak of the window across all three channels) —
  mirrors recharts' allowDataOverflow=false auto-extend so the fallback never flat-caps an
  RW-2 fault ramp; a non-finite sample restarts the subpath (fresh 'M') so the line BREAKS,
  never emits "NaN" into `d`; a real 0 stays on the path; annotation prints the TRUE latest
  RW-2 value; empty history shows "Acquiring telemetry…"; role="img" with an aria-label.
- Cross-refs: `./ReactionWheelChart` (ChartPoint type); pinned by
  `ReactionWheelSparkline.test.tsx` (domain, annotation, rate caption, absent-break).
- Observations: both `stroke` hex attribute AND `className="stroke-mcc-*"` are set (e.g. line
  89-92) — the hex wins in SVG presentation-attribute order unless CSS overrides; the class is
  the token path and the hex is a fallback, but the two could drift if tokens are retinted
  (the class would win only under CSS specificity rules). Cosmetic.

### src/web/src/components/console/groundTrackPolyline.ts (200 lines) [tracked]
- Purpose: pure ground-track geometry — SGP4-or-sine polyline builder, the twin-epoch
  singleton + accessor, the shared longitude→x projection, and antimeridian splitting.
- Key exports/symbols: `setOrbitGroundTrackTwinRef`, `buildGroundTrackPolylinePoints(state,
  twin)`, `getOrbitGroundTrackTwinRef`, `projectLongitudeX`, `splitPolylineAtAntimeridian`.
- Contracts/invariants: SGP4 epoch anchored on `twin.getMissionStartMs() +
  missionTimeSeconds*1000`; `Date.now()` fallback ONLY when genuinely unregistered; a state
  with no `spacecraftModel` falls back instead of throwing; a degenerate period (0/NaN/
  negative) returns '' — never the fabricated `|| 95.2` nominal track; a non-finite longitude
  returns '' (no 0°-meridian fabrication); every emitted coordinate finite; projection wraps
  ANY convention into [-180,180) → [0,100], so the same meridian lands identically from
  -70.6693 or 289.3307; antimeridian split breaks runs at >50-unit x jumps and drops
  single-point runs.
- Cross-refs: `sim/orbitPropagator`, `utils/groundTrack.groundTrackLatitudeDeg`;
  `twinStore.transport.onSnapshot` in the component; pinned by `OrbitGroundTrackMap.test.ts`,
  `groundTrackProjection.test.ts`.
- Observations: the twin-epoch singleton (`_twinRef`) is module-level mutable state — two
  mounted maps (e.g. console + wall) would share one registration and the last-mounted
  unmount clears it for both (component effect lines 101-104). Not currently reachable (one
  map per view), but a latent multi-instance hazard.

### src/web/src/components/console/OrbitGroundTrackMap.tsx (377 lines) [modified]
- Purpose: 2D equirectangular ground-track map — altitude/velocity/inclination readout, SVG
  map with grid, continent art, eclipse shadow, track polyline, station markers, live
  sub-satellite marker, coordinate badges, active-pass block and the station network table.
- Key exports/symbols: `OrbitGroundTrackMap({state})`; internal `fmtLatLon`,
  `groundTrackAriaLabel`, `hasPositionFix`, `twinEpochMs` state.
- Contracts/invariants: the SVG's aria-label is DYNAMIC (position, pass, eclipse, altitude,
  velocity with NO DATA fallbacks) so orientation changes are announced; marker AND track
  are suppressed without a complete fix (half-lost = no fix) and the honest words are
  'NO POSITION FIX'; a NaN LATITUDE alone keeps the model track (latitude is not a track
  input) but suppresses the marker; polyline split into per-run `<polyline>` at the
  antimeridian; labels prefer registry `shortCode` (GT-06 — four ISTRAC names collapsed
  before) with `name.split(' ')[0]` fallback; pass time never renders a spurious negative
  ("Pass in ~10m"); missing groundStations/activeGroundStation degrade to a status message,
  not a throw; the memo keys on `state.spacecraftModel?.id` so a model-less frame cannot
  throw out of the deps array; registration effect unsubscribes and unregisters on unmount;
  memo recomputes per 10 s window (H-3 perf), not per 0.1 s tick.
- Cross-refs: `./groundTrackPolyline` (all geometry), `state/twinStore.transport
  .onSnapshot`; pinned by `OrbitGroundTrackMap.test.tsx` (GT-06, coordinate wrapping,
  honesty cases, model-less frame) and `groundTrackProjection.test.ts` (longitude sweep).
- Observations: line 332 `<Radio ... />` icon lacks `aria-hidden="true"` (every sibling icon
  sets it) — minor a11y inconsistency. Station next-pass uses `Math.floor(nextPassInSeconds /
  60)` without a finite guard (line 367) — NaN would render "Pass in ~NaNm"; the type carries
  a number, and the pass test only covers 600 → '10m'.

### src/web/src/components/console/OrbitGroundTrackMap.test.ts (126 lines) [tracked]
- Purpose: D-42 epoch-anchoring contract for the pure polyline builder.
- Key exports/symbols: `orbitState()`, `tleModel()`, `expectedPolyline()` independent
  oracle; ISS TLE fixture; describe `buildGroundTrackPolylinePoints — D-42 twin epoch
  anchoring`.
- Contracts/invariants: registered twin epoch reproduces the independent oracle byte-for-
  byte; a +1 h epoch moves the polyline; Date.now() fallback only for the unregistered case
  and differs from an anchored run; the no-TLE model path is epoch-free (identical with or
  without a twin); a garbage TLE falls back to the model without throwing and still yields
  46 points.
- Cross-refs: `./groundTrackPolyline`, `sim/orbitPropagator`; mocks `state/twinStore`.
- Observations: the oracle comment (lines 55-62) documents the suite once pinned the same
  phantom-180° bug it was meant to catch — good history; the oracle now wraps too.

### src/web/src/components/console/OrbitGroundTrackMap.test.tsx (320 lines) [tracked]
- Purpose: component suite — GT-06 station labels, coordinate badge formatting/wrapping,
  NaN robustness and honest-marker suppression, pass-time sign, missing-station and
  model-less-frame resilience.
- Key exports/symbols: `baseState`, `rtStation()`, `nanState` fixtures.
- Contracts/invariants: four ISTRAC stations labelled by distinct shortCode (no 'ISTRAC'
  collision, exactly 4 labels); no-shortCode fallback = first name token; 77.59°E/12.97°N
  rendered; Santiago 289.3307° → 70.67°W; NaN lat/lon → NO DATA and finite circle cy; NO
  marker group and ZERO polylines for a fully-lost fix, with 'NO POSITION FIX' text; NaN
  latitude alone keeps the track but not the marker; a half-lost fix suppresses the dot;
  a finite fix paints at the projected point (71.553, 25.677); 'Pass in ~10m' not '-10m';
  missing stations/activeGroundStation and a deleted spacecraftModel do not throw.
- Cross-refs: `./OrbitGroundTrackMap`; mocks twinStore.transport.
- Observations: the marker-projection expectation (lines 282-285) restates the projection
  arithmetic rather than importing `projectLongitudeX` — deliberate independence (it would
  catch a regression in the exported helper), fine.

### src/web/src/components/console/groundTrackProjection.test.ts (327 lines) [tracked]
- Purpose: the ±180 wrap contract and antimeridian splitter, pinned against an independent
  station-projection oracle.
- Key exports/symbols: `orbitState()`, `stationX()` oracle, `xs()`, `BENGALURU_LON`,
  `SANTIAGO_LON`; describes `projectLongitudeX — ±180 wrap into the map frame`,
  `buildGroundTrackPolylinePoints — the track stays on the map`, `splitPolylineAtAntimeridian`.
- Contracts/invariants: both hemisphere samples land where their station marker sits;
  -70.6693 and 289.3307 project identically; out-of-range longitudes (±540, ±720, 3500)
  stay in [0,100]; a 0..360 sweep of start longitudes never paints outside the viewBox;
  the Santiago track brackets the station meridian; nominal/short periods sample, zero/NaN/
  negative emit '' (no fabricated track — the ORIGINAL test is documented as having pinned
  the fabrication), and every emitted coord is finite; a no-model frame falls back (46 pts);
  NaN/Infinity longitude degrades to a finite x; period=0 and NaN are not byte-identical to
  nominal 95.2; NaN longitude draws NO track while a finite control draws 46 points; 92.4 vs
  98.0 vs 95.2 periods all differ; the splitter breaks at wrap, leaves straight tracks whole,
  drops degenerate runs, and every run from a real 0..360 sweep stays in-bounds.
- Cross-refs: `./groundTrackPolyline`; mocks twinStore.
- Observations: the suite documents a previous own-goal (an assertion that pinned the
  fabricated `|| 95.2` track) — a good model of RED-on-fix discipline. No defects found.

### src/web/src/components/console/TelemetryDashboard.test.tsx (1612 lines) [modified]
- Purpose: the dashboard's falsifiable-pin suite — K4-19 alarm sampling floor, K4-30
  identity-resolved RW-2, K4-48 monotonic log keys, CELL2-UNBOUNDED guards, telemetry
  robustness, A07 MAJOR-3 terminal faults/double-submit, threshold-tier pins
  (THRESHOLD-LABEL, CELL2-WARN-TIER, RW2-TEMP-TIER, RW2-CURRENT-TIER), ABSENT-SAMPLE,
  SOLAR-ABSENT, ALARM-EMPTY, SEED-LOG and MISSION-TIME-AXIS.
- Key exports/symbols: fixture builders `wheel/cell/solar/thermalNode/station`, `BASE`,
  `OUT_OF_ORDER_WHEELS`, probe mock for ReactionWheelChart, helpers `tileValue`,
  `chartPoints`, `latestChannelRaw`, `latestAuxRaw`, `chartTimes`, `flushLazyChart`,
  `logRows`, `submitTerminal`, `openEpsTab`, `matrixRow`, `rw2ThresholdCaption`,
  `cell2LimitCaption`, `rw2TempTile`.
- Contracts/invariants: every RED-on-revert claim is stated in comments; assertions are
  driven through rendered DOM and the single-sourced @shared thresholds; the lazy chart is
  replaced by a probe that mirrors the real root element (so structural assertions are not
  disarmed) and history is read raw; absent readings arrive non-finite; real zeros stay 0;
  ALARM-EMPTY green requires a healthy finite reading; SEED-LOG terminal starts cold with
  T+ stamps via the shared formatter; the threshold captions name the tier the code checks.
- Cross-refs: `./TelemetryDashboard`, `./ReactionWheelChart` type, `@shared/fodThresholds`,
  `../mcc/missionClockFormat`; mocks socketService/audioManager.
- Observations: the probe mock at lines 256-293 reproduces the pre-2026 chart header
  classes (`bg-mcc-panel p-3 rounded-xl ...`) that the REAL chart no longer renders (real
  header is `mcc-inset min-w-0 p-3` with different span classes) — the comment claims
  byte-identical root (lines 32-36) but ReactionWheelChart.tsx:69 is `mcc-inset min-w-0 p-3`,
  so that claim is stale; no assertion currently depends on the stale classes, but a future
  one could be misled.

### src/web/src/components/console/TelemetryDashboardA11y.test.tsx (212 lines) [tracked]
- Purpose: keyboard/AT reachability — alarm ACK button semantics, tab pressed-state, and
  accessible names for every control.
- Key exports/symbols: `state`, `alarm`, `renderDashboard`; describes
  `W59: alarm acknowledge is keyboard-operable`, `subsystem tabs announce which panel is
  open`, `every control has an accessible name`.
- Contracts/invariants: ACK tile is a real `<button>` (tagName pin), no `div[onclick]`,
  named /acknowledge critical alarm on adcs/i and containing the alarm title, focusable and
  clicking invokes onAcknowledgeAlarm(id); an acknowledged alarm still exposes the control;
  exactly one of five tabs is aria-pressed and it moves on click; the whole-control sweep
  finds no unnamed interactive element with >5 controls (anti-vacuity); the uplink input is
  named by a real `<label for>`.
- Cross-refs: `./TelemetryDashboard`; mocks twinStore/socket/apiAuth/useMissionClock/
  audioManager/ReactionWheelChart.
- Observations: the mission-clock mock pairs `metSeconds: 10` with a consistent
  `T+000:00:10` metDisplay (comment documents a previous inconsistent mock) — good.

### src/web/src/components/console/ReactionWheelChart.test.tsx (72 lines) [modified]
- Purpose: RATE-CAPTION (real 1 Hz/30-sample cadence, never "10 Hz") and ABSENT-SAMPLE
  (`toChartData`: NaN/Infinity → null, 0 → 0) pins.
- Key exports/symbols: `pt()` builder; describes `RATE-CAPTION...`, `ABSENT-SAMPLE...`.
- Contracts/invariants: header text must not match /10\s*Hz/ and must state 1 Hz and 30;
  non-finite RW-2 samples become null while finite neighbours are untouched; a real zero
  stays numeric 0 (not null).
- Cross-refs: `./ReactionWheelChart` (recharts rendered for the header assertion).
- Observations: none.

### src/web/src/components/console/ReactionWheelSparkline.test.tsx (170 lines) [tracked]
- Purpose: the fallback's Y-domain auto-extend, true-value annotation, baseline
  preservation, non-finite domain immunity, RATE-CAPTION and absent-sample line breaks.
- Key exports/symbols: `pt()`, `rw2Ys()` SVG path parser; describes
  `ReactionWheelSparkline — the fallback domain auto-extends like the real chart`,
  `RATE-CAPTION...`, `ABSENT-SAMPLE — the sparkline breaks its line...`.
- Contracts/invariants: 2.97 A ≠ 1.2 A screen y (no flat-cap) and peak above the 1.2
  sample; annotation prints 'RW-2 2.97A'; a 0.4 A line stays on the 1.2 baseline (y≈78.7);
  a NaN channel does not inflate the domain; header states 1 Hz/30; a NaN sample yields two
  'M' subpaths and no 'NaN'; a real 0 keeps one subpath.
- Cross-refs: `./ReactionWheelSparkline`, `./ReactionWheelChart` (ChartPoint).
- Observations: `rw2Ys` locates the path by the literal `stroke="#dc2626"` hex — if the
  sparkline's hardcoded hex is ever tokenised away, this helper throws; acceptable coupling
  but worth noting alongside the hex/class duplication already observed.

## components/mcc/ (96 files: 46 source + 50 test)

### src/web/src/components/mcc/MccWorkspace.tsx (329 lines) [modified]
- Purpose: MCC-mode shell — console-position tab bar (six seats with live crew
  badges), docked <-> floating window toggle, ConsoleLayout for the active desk,
  flight-director rail (LaunchSequencer, GoNoGoPoll, lazy VoiceLoop) and the
  docked MissionTimeline fed a live track.
- Key exports/symbols: `MccWorkspace` ({position, onPosition, className});
  `dockedPanelId`; lazy `WindowManagerShell`, `VoiceLoop`; effect calling
  `setActiveConsolePosition`; `deriveTrackSamples` memo keyed
  `[trackMemoKey, trackState.spacecraftModel?.id]`.
- Contracts/invariants: tablist roving tabindex with ArrowLeft/Right moving BOTH
  selection and focus with wrap; aria-controls withheld in WINDOWS mode (panels
  unmounted); exactly one tabpanel visible (others `hidden`); each tab carries
  `id=console-tab-<id>` matching the panel's aria-labelledby (fixes the duplicate
  DOM id and dangling label — pinned in mccWorkspaceAria.test); crew badges (You
  / SEATED / SEAT FREE), overflow chip '+n crew standing by'; wmMode persists in
  localStorage `orbitdeck.wmMode`; the window-mode lazy chunk is fenced by
  RouteErrorBoundary with an honest offline panel; the track memo survives a
  COLD twin (undefined spacecraftModel) via `?.id`.
- Cross-refs: consolePositions, seatOccupancy/useSeatOccupancy, ConsoleLayout,
  LaunchSequencer, GoNoGoPoll, MissionTimeline, VoiceLoop, WindowManagerShell,
  panelRegistry.setActiveConsolePosition, utils/mccTrack; pinned by
  `MccWorkspace.test.tsx`, `mccWorkspaceAria.test.tsx`.
- Observations: comments cite `MccWorkspace.tsx:119` as the guarded dep — actual
  line 130. Minor line drift.

### src/web/src/components/mcc/ConsoleLayout.tsx (605 lines) [modified]
- Purpose: one docked flight console — status band (identity + mission clock) +
  the position's panel roster (strip banks, alarms, clock hero, map, telemetry,
  checklist, space-weather tiles).
- Key exports/symbols: `ConsoleLayout({position, className})`, `ConsoleLayoutProps`;
  internal StripTile, BigClockTile, SpaceWxTile/SpaceWxMount, MapTile,
  TelemetryTile, ChecklistTile, ConsoleStatus, TileFrame, TileFallback,
  NoDataStrip, `useTwinHistory`, `panelKey`.
- Contracts/invariants: unknown position -> honest `console-unknown` error tile;
  `useTwinTicker()` is owned here in docked mode (ref-counted; without it the
  twin never ticked — measured bug); one tile per roster panel in roster order;
  tile React keys are IDENTITY (kind + title, duplicate-collision suffix), never
  array index (F3); strips fold history through panelSampling.samplesForChannel
  (single source — a `?raw` structural pin forbids a local copy); channels with
  no data render qualified NO-DATA stubs whose accessible name is distinct from
  the live bank's (K3R-49); history slice keyed on length+newest timestamp so
  the 120-frame cap cannot pin a stale array; MapTile throttles to ~1 Hz, keys
  the track memo on the 10 s bucket + replay identity, and hands
  `state.altitudeKm` RAW to computePasses and GroundTrackWall (F1); the FDIR
  checklist forwards its real timing object to twinStore.handleScenarioComplete
  (dropping it fabricated full-marks AARs).
- Cross-refs: `../layout/Modal`, useMissionClock, channelResolver,
  recordingStore, twinStore/twinStoreHooks, telemetryStore.selectKp, mccTrack,
  passLut, groundStations, MasterAlarmPanel, StackedStripPanel, GroundTrackWall,
  PassLutTable, lazy TelemetryDashboard/FDIRChecklistPanel/SpaceWeatherHUDModal;
  pinned by ConsoleLayout.test.tsx, ConsoleLayoutAltitude.test.tsx,
  mccReactHygiene.test.tsx, panelSampling.test.tsx.
- Observations: three parallel console-identity carriers now exist — id
  `mcc-console-<id>` on ConsoleLayout's section, tabpanel wrapper id
  `mcc-tabpanel-<id>` from MccWorkspace, and each section's aria-label — coherent
  but tripled.

### src/web/src/components/mcc/consolePositions.ts (202 lines) [tracked]
- Purpose: pure data — the six-console roster (panels per console) plus re-exports
  of the channel catalog, console id tuple, and the W54-M8 seat<->window
  identity table.
- Key exports/symbols: types `PanelKind` (closed union of 7), `PanelRef`,
  `ConsolePosition`; `CONSOLE_POSITIONS`, `getConsolePosition`,
  `positionIdentityKey`, `POSITION_IDENTITY_KEYS` (frozen),
  `isPositionIdentityKey`, `positionIdFromIdentityKey`; re-exports
  CONSOLE_POSITION_IDS, isConsolePositionId, CHANNEL_CATALOG, getChannel.
- Contracts/invariants: ids are case-sensitive upper-case; positionIdentityKey is
  the identity function (window persistence keys `orbitdeck.wm.<id>`); the
  untrusted-input guard REJECTS lower-case and prototype keys rather than
  guessing; SCIENCE intentionally docks untelemetered payload channels so the
  NO DATA path runs on a real console; every strip panel docks >=1 channel and
  every channel id resolves in CHANNEL_CATALOG (pinned with independently
  hard-coded EXPECTED_IDS in consolePositions.test.ts).
- Cross-refs: `types/console`, `data/channelCatalog`, `types/channels`; consumed
  by MccWorkspace, ConsoleLayout, seatOccupancy, defaultPollConsoles, VideoWall.
- Observations: none found.

### src/web/src/components/mcc/panelRegistry.ts (333 lines) [tracked]
- Purpose: catalogue of dockable window panels (10 entries) with default sizes
  and lazy loaders, plus the module-singleton "active console position" the
  floating strips resolve against.
- Key exports/symbols: `PanelBodyProps`, `PanelDef`, `setActiveConsolePosition`,
  `getActiveConsolePosition`, `resetActiveConsolePosition`, `PANEL_REGISTRY`,
  `getPanelComponent` (per-id lazy cache).
- Contracts/invariants: every load() converges on `ComponentType<PanelBodyProps>`;
  compaction wrappers are created INSIDE the lazy boundary; getPanelComponent
  own-property-checks to block `constructor`/`toString` prototype collisions and
  caches so WindowFrame never re-mints lazy components; 'ground-wall' and
  'telemetry-strips' derive live data through panelSampling (D-39 class
  eliminated), resolve the active position at RENDER time via
  useSyncExternalStore, and key wall derivation on the 10 s bucket + `?.id`;
  altitude is handed RAW (F1); 'command-console' uses a plain static import()
  specifier (Vite-resolvable — the @vite-ignore form broke prod builds).
- Cross-refs: mccTrack/passLut/GroundTrackWall/PassLutTable/StackedStripPanel/
  CommandConsole/LaunchSequencer/GoNoGoPoll/VoiceLoop/MissionTimeline/
  TrendRecorder/TeletypeWindow/MasterAlarmPanel; panelSampling; twinStoreHooks;
  recordingStore; pinned by panelSampling.test.ts (lazy-contract case).
- Observations: none found.

### src/web/src/components/mcc/panelSampling.ts (161 lines) [tracked]
- Purpose: pure data derivation for the windowed panels — wall track/passes and
  per-channel strip samples, with the G3 imported-recording branch.
- Key exports/symbols: `sampleWallTrackSamples(state)`, `sampleWallPasses(track,
  altitudeKm)` (`??` WALL_DEFAULT_ALTITUDE_KM=550, never `||`), `samplesForChannel
  (def, history)`, `buildPanelChannels(posId, history)`.
- Contracts/invariants: DETERMINISTIC/TOTAL — no React, no store subscription; a
  frozen/absent source returns [] (the documented no-data face), never throws or
  fabricates; a loaded recording WINS over live history and a channel the
  recording omits stays []; null/non-finite samples are skipped; buildPanelChannels
  falls back to FLIGHT for unknown ids and keeps empty-sample channels present
  (StripChart renders '----').
- Cross-refs: `data/channelResolver` (getChannel/getPanelExtractor),
  `state/recordingStore.getRecording`, mccTrack/passLut/groundStations,
  consolePositions; pinned by panelSampling.test.ts.
- Observations: none found.

### src/web/src/components/mcc/seatOccupancy.ts (350 lines) [tracked]
- Purpose: pure seat-occupancy derivation from a room roster (instructor pins
  FLIGHT, observers take the back-row seats in reverse order, overflow tail),
  the initials/label helpers, and the W54-M8 atomic handover state machine.
- Key exports/symbols: `SEAT_ORDER`, `SeatMember`, `SeatOccupant`,
  `SeatOccupancy`, `OccupancyResult`, `occupantLabel`, `initialsOf`,
  `deriveOccupancy`, `PendingHandover`, `HandoverState`, `HandoverCompletion`,
  `idleHandover`, `beginHandover`, `cancelHandover`, `handoverVisibleSeats`,
  `swapSeats`, `completeHandover`, `findDoubleSeated`.
- Contracts/invariants: deterministic (sort by operatorId, stable), de-duped by
  operatorId BEFORE seating (W59 — a duplicate used to burn two desks and be
  reported double-seated by the module's own audit), first role wins a duplicate;
  no input mutation; handover is atomic — begin freezes `before` by reference,
  complete swaps in ONE pure call, cancel keeps the pre-swap map; swapSeats
  returns the SAME reference for identical values/unknown ids; findDoubleSeated
  keys on operatorId, never the display label; initials skip nobiliary particles.
- Cross-refs: consolePositions; pinned by seatOccupancy.test.ts (incl. dedupe and
  handover suites).
- Observations: initialsOf's particle match is case-insensitive, so 'Van Gogh'
  badges GO — pinned deliberately in tests as the shipped rule.

### src/web/src/components/mcc/CommandConsole.tsx (712 lines) [tracked]
- Purpose: NASA TCC-style telecommand terminal — scrollback log, TCC> input with
  Tab completion and arrow history, vocabulary chips, seat badge, uplink LED.
- Key exports/symbols: `CommandConsole` ({className, compact}); OUTCOME_CLASS;
  logic helpers imported from commandConsoleLogic.
- Contracts/invariants: grammar gate BEFORE any RPC; seat gating via
  consoleAccess (observer/SEAT-PENDING/unknown role fail closed with a named
  banner; trainee vocabulary = TRAINEE_ALLOWED_COMMANDS; NOT AUTHORIZED wording
  for known-but-forbidden); routing via decideUplinkRoute — follower seats go
  through sendTelecommand and print OK only on a seat-correlated ACK (in-flight
  queue + matchUplinkAck on exact params+operatorId, 5 s window); a room error is
  GATEWAY REJ only for UPLINK_REJECTION_CODES, otherwise UPLINK FAULT/UNKNOWN;
  honest MET stamp (non-finite -> 0, never "T+NaN"); log keys = monotonic id
  (ring-trim safe); combobox ARIA 1.2 (expanded/controls/activedescendant,
  options tabIndex=-1 so focus stays on the input, Tab with zero matches
  escapes, Tab cycles, ArrowUp/Down listbox then history, Escape closes but
  keeps draft, Shift+Tab never hijacked); busyRef blocks double submit and is
  cleared in finally; status line stamps the LAST command's own tMs.
- Cross-refs: twinStore, socketService, useMissionClock, commandConsoleLogic;
  pinned by CommandConsole.test.tsx.
- Observations: none beyond the suite's own documented history.

### src/web/src/components/mcc/commandConsoleLogic.ts (783 lines) [tracked]
- Purpose: the pure terminal core — parsing/near-miss numeric rejection,
  suggestions, ring log, history nav, echo formatting, seat access, uplink
  routing, ACK correlation, error classification, completion helpers, checklist
  snippet grammar, and the 3D command-echo gate.
- Key exports/symbols: `parseCommand`, `coerceParamValue` (single shared routine),
  `describeNumericNearMiss`, `suggestCommands`, `appendLog` (LOG_CAP 200),
  `historyNav`, `formatTplus`, `formatEcho`, `consoleAccess`,
  `notAuthorizedForSeat`, `decideUplinkRoute`, `GATEWAY_ACK_WINDOW_MS` (5000),
  `isCommandEffect`, `PendingUplink`, `seatIdForRole`, `matchUplinkAck`,
  `UPLINK_REJECTION_CODES`, `classifyRoomError`, `filterCompletions`,
  `cycleCompletionIndex`, `moveCompletionIndex`, `parseCommandSnippet`,
  `COMMAND_ECHO_EVENT`, `commandEchoDetail`, `emitCommandEcho`.
- Contracts/invariants: numeric literals coerced; 1e999 rejects (non-finite);
  hex rejected; numeric near-misses (comma, trailing dot, multiple dots, doubled
  sign) reject the WHOLE line naming key+expected form; terminal and checklist
  share coerceParamValue (K3-23 — the checklist used to stringify 1e999);
  consoleAccess: instructor=FULL, trainee=TRAINEE set, observer/unknown=READ-ONLY,
  null+connected=SEAT PENDING (fail closed), null+not connected=SOLO;
  decideUplinkRoute local iff not connected or hosting; gateway iff roomId +
  gatewayAvailable, else no-route; matchUplinkAck requires exact commandName,
  exact params, and (when provable) seat identity — the wire carries no nonce;
  classifyRoomError calls only listed codes a reject; parseCommandSnippet fails
  closed on malformed grammar but exempts positional args on TELEMETRY_QUERY_*;
  commandEchoDetail echoes ONLY a confirmed OK with a canonical name.
- Cross-refs: `@shared/commandVocabulary`, `./missionClockFormat`; consumed by
  CommandConsole, FDIRChecklistPanel, layout/WorkspaceGrid, layout/VoiceIOButton,
  TelemetryDashboard, MasterAlarmPanel, mcc/voiceUplink; pinned by
  commandConsoleLogic.test.ts.
- Observations: seatIdForRole hard-codes 'ROOM-INSTRUCTOR'/'ROOM-OBSERVER';
  three call sites (CommandConsole, WorkspaceGrid.routeDashboardUplink,
  voiceUplink.executeVoiceUplink) each inline their own ACK-wait promise rather
  than sharing one helper — documented as deliberate (files are separately
  owned), but it is a real triplication of the 5 s correlation contract.

### src/web/src/components/mcc/MasterAlarmPanel.tsx (533 lines) [modified]
- Purpose: NASA-style annunciator — CRITICAL/CAUTION/NOMINAL lamps with
  flash-until-ack, MASTER ALARM (ack all) + ACK-next buttons, scrolling alarm
  list with T+ stamps, bell-mute, and an sr-only G01 announcement region.
- Key exports/symbols: `MasterAlarmPanel` ({className}); internal Lamp, AlarmRow;
  imports computePanelState/formatAlarmTPlus/missionEpochFor/nextAckTarget/
  allAckTargets/sortForDisplay from alarmLogic, buildAnnouncement from alarmAnnounce.
- Contracts/invariants: feed-liveness gate = twin snapshot `version > 1`
  (FEED_COLD_SEED_VERSION), NOT the mission clock (F3); with no feed the NOMINAL
  lamp stays OFF and the list prints NO DOWNLINK — ALARM FEED UNAVAILABLE; a
  live empty board is a legitimate ALL SYSTEMS NOMINAL; lamps are role="img"
  with state-bearing names; the T+ epoch is sticky (missionEpochFor) and
  lazy-initialised so frame 1 carries the stamp; ack is seat-gated via
  consoleAccess with a visible refusal; ack targets come from the SAME rendered
  list; pendingAck set blocks double-fire until the store catches up; tone
  acquire/release use per-mount tokens (ref-counted mccTones); Ctrl+Alt+A acks
  all and is inert inside editable targets; the alarm log is a focusable
  role="log".
- Cross-refs: twinStore/twinStoreHooks, mccTones, alarmLogic, alarmAnnounce,
  SeverityChip, socketService, commandConsoleLogic.consoleAccess, windowUiMath;
  pinned by MasterAlarmPanel.test.tsx.
- Observations: the "BUG-2" case pins that the sr-only announcer node is never
  emptied after the alarm resolves — a stale assertive "Critical alarm: …"
  sentence persists on a now-quiet board, acknowledged as-is, not fixed
  (MasterAlarmPanel.test.tsx:526-540). A product decision is outstanding.

### src/web/src/components/mcc/alarmLogic.ts (296 lines) [tracked]
- Purpose: pure master-alarm state machine — severity mapping, lamp state
  derivation, ack ordering, display sorting, T+ formatting and the sticky epoch.
- Key exports/symbols: `severityRank`, `severityClass`, `UNKNOWN_SEVERITY`,
  `ALARM_SEVERITIES`, `severityOf`, `severityLabel`, `isActiveAlarm`,
  `lampStateFor`, `computePanelState`, `ackOrder`, `nextAckTarget`,
  `allAckTargets`, `sortForDisplay`, `tPlusSeconds`, `formatTPlus`,
  `formatAlarmTPlus`, `missionEpochFor`, UNKNOWN_SEVERITY_RANK.
- Contracts/invariants: an out-of-union severity is the FAIL-LOUD class — red
  lamp AND top ack rank (K3-14: rank 0 previously disagreed with class);
  severityLabel never prints "undefined"; ack order = highest severity, oldest
  first, id tiebreak; T+ epoch is sticky while alarms remain and RELEASED (null)
  when the list empties; non-finite T+ renders T+--:--:-- (CLOCK_2H); documented
  debt: alarms never reach `cleared` after live recovery (engine latch, owned
  elsewhere), so STEADY->OFF is only reachable via run reset.
- Cross-refs: `./missionClockFormat` (CLOCK_2H); consumed by MasterAlarmPanel
  and alarmAnnounce; pinned by alarmLogic.test.ts.
- Observations: the DOCUMENTED DEBT block (lines 282-296) is a real latent
  product gap — clear-leg unreachable in normal operation.

### src/web/src/components/mcc/alarmAnnounce.ts (90 lines) [tracked]
- Purpose: pure screen-reader announcement decision for the alarm board —
  raise batches (assertive iff any non-warning), return-to-nominal (polite),
  clean->active without a new id (assertive), master-lamp FLASH escalation.
- Key exports/symbols: `AlarmAnnouncement`, `AlarmAnnouncementInput`,
  `buildAnnouncement`.
- Contracts/invariants: first render with prevPanel null adopts silently (no
  replay storm); identity diffing is the caller's job (newlyRaised); severity
  labels resolve through alarmLogic.severityLabel so no "undefined alarm:" is
  ever spoken; silence on no-op commits.
- Cross-refs: alarmLogic; pinned by alarmAnnounce.test.ts; consumed by
  MasterAlarmPanel.
- Observations: none.

### src/web/src/components/mcc/AlarmHistoryModal.tsx (276 lines) [modified]
- Purpose: post-scenario alarm lifecycle timeline modal with ALL/ACTIVE/CLEARED
  filters and counts; stamped transitions render their real T+ times (and ack
  latency), unstamped ones print an honest '—'.
- Key exports/symbols: `AlarmHistoryModal` ({hostedByModal?, onClose}); internal
  TransitionsCell, `isAnotherRegistryModalOpen()`.
- Contracts/invariants: standalone render owns role="dialog"+aria-modal+label;
  hosted render ships ZERO dialog semantics (the shared Modal owns them); the
  standalone Escape handler is a document CAPTURE listener that stands down
  when any OTHER registry modal is open (R-ESC-3 — a buried instance previously
  ate the AAR's Escape); Tab trap via modalFocusTrap, focus restored on close;
  the timeline scroll region is focusable (tabIndex 0) with role="region";
  distinct empty states for no-alarms vs no-filter-matches; transition times
  print '—' only when the model has none — `AlarmItem` now carries
  `acknowledgedAt`/`clearedAt` stamps on the raise-time clock
  (`types/satellite.ts:298,300`), so stamped ACK/CLEAR transitions render
  their real T+ time plus ack latency (acknowledgedAt − raise time) in
  parentheses. *(Corrected 2026-12-11.)*
- Cross-refs: twinStoreHooks.useTwinAlarms, alarmHistory, SeverityChip,
  layout/modalFocusTrap, layout/modalRegistry, state/modalStore; pinned by
  AlarmHistoryModal.test.tsx (K3R-51 + Escape ownership), alarmHistory.test.ts.
- Observations: the R-ESC-3 helper calls `modalDefVisible(d, open, {aarRecord:null})`
  — with a record present but null-ctx passed, cert visibility is computed as
  false; only 'aar' also relies on ctx, so behaviour is correct for this check,
  but the cast hides that the ctx is a stub.

### src/web/src/components/mcc/alarmHistory.ts (199 lines) [tracked]
- Purpose: pure alarm-timeline merge — per-alarm RAISED/ACK/CLEAR lifecycles
  across observation batches, with re-raise semantics and honest null times.
- Key exports/symbols: types `AlarmTransition`, `AlarmTimelineEvent`,
  `AlarmTimelineEntry`, `AlarmHistoryFilter`; `buildAlarmTimeline`,
  `filterTimeline`, `timelineEpoch`, `formatTransitionTime`.
- Contracts/invariants: RAISED at first sighting; ACK/CLEAR emitted once per
  lifecycle (dedupe sets); a re-raise after clear appends a second RAISED and
  RELEASES BOTH the ack and clear dedupe keys (K3-16 — the second ACK used to be
  silently dropped); missing/non-finite timestamps sort to the END with atMs
  null, never fabricated; duplicate ids in one batch merge (first raise wins);
  timelineEpoch = earliest finite raise.
- Cross-refs: alarmLogic.formatTPlus/tPlusSeconds; pinned by alarmHistory.test.ts.
- Observations: none.

### src/web/src/components/mcc/LaunchSequencer.tsx (510 lines) [modified]
- Purpose: PSLV launch/LEOP sequencer — hero T-/T+ clock, phase chip, milestone
  board (DONE/ACTIVE/HOLDABLE/PENDING), auto-hold banner with RELEASE GO / KEEP
  HOLD, BEGIN COUNTDOWN / AUTO HOLD / RESET controls.
- Key exports/symbols: `LaunchSequencer` ({sequence?, className, compact?});
  MilestoneRow, PHASE_CHIP, ROW_SHELL/ROW_TEXT/ROW_SR_STATUS maps.
- Contracts/invariants: compact tiles NEVER actuate (hold effect and phase
  crossings gated on !compact) — full + compact can be mounted on one clock;
  hold bookkeeping lives in the holdCoordinator singleton, so RELEASE GO in one
  instance is visible to all; auto-hold OFF mid-hold discharges the freeze;
  phase handoffs (PHASE_CROSSINGS power-positive->NOMINAL_OPS,
  telem-nominal->LEOP) are once per MOUNT per instance, deferred while HELD,
  re-walked on remount (declared order = chronological for the PSLV sequence);
  the board is a focusable labelled region; every row carries an sr-only status
  sentence; the hero clock is aria-live=off; AUTO HOLD exposes aria-pressed;
  K3-31 read-only GO/NO-GO correlation cues (amber dot + sr sentence naming the
  NO-GO position, never actuating the poll).
- Cross-refs: missionClock/useMissionClock, usePollSequencer, launchSequence,
  launchGoNoGoCorrelation; pinned by LaunchSequencer.test.tsx and
  launchSequence.test.ts, launchGoNoGoCorrelation.test.ts.
- Observations: comments note `sequence` is an override prop no production
  caller passes; ordering of PHASE_CROSSINGS vs sequence is load-bearing only
  for the default sequence (documented caveat lines ~253-259).

### src/web/src/components/mcc/launchSequence.ts (292 lines) [tracked]
- Purpose: pure launch timeline — milestone model, PSLV default sequence,
  status/view computation, auto-hold arbiter, phase-crossing map, the shared
  holdCoordinator singleton, and T-/T+/TLO stamp formatting.
- Key exports/symbols: `Milestone`, `MilestoneStatus`, `MilestoneViewRow`,
  `SequenceView`, `CountdownControlOutput`, ACTIVE_WINDOW_S=30, HOLD_GRACE_S=30,
  DEFAULT_COUNTDOWN_S=600, `DEFAULT_PSLV_SEQUENCE` (21 nodes, strictly
  monotonic, LIFTOFF at 0), `computeSequenceView`, `countdownController`,
  `PHASE_CROSSINGS`, `holdCoordinator` (release/ack/reset, identity-stable
  snapshot), `formatOffsetLabel`.
- Contracts/invariants: a NON-FINITE tSec yields the explicitly idle board
  (all PENDING, never a fabricated all-DONE GO board — K3-33); milestones with
  non-finite tOffsetS are dropped; auto-hold fires only inside [0, HOLD_GRACE_S]
  after an unreleased HOLD_POINT crossing and lapses after; released set is
  shared; formatOffsetLabel prints TLO for any sub-second offset (NIT-10).
- Cross-refs: missionClock (type only); consumed by LaunchSequencer,
  MissionTimeline, timelineMath, voiceLoopLogic, layout/ModalLayer? no —
  voiceCallouts; pinned by launchSequence.test.ts.
- Observations: none.

### src/web/src/components/mcc/launchGoNoGoCorrelation.ts (74 lines) [tracked]
- Purpose: pure read-only correlation — sequencer rows whose milestone owner
  matches a NO-GO console (id or callsign, case-insensitive).
- Key exports/symbols: `GoNoGoConflict`, `correlateGoNoGoConflicts(rows, poll)`.
- Contracts/invariants: only while poll phase is POLLING; DONE rows excluded;
  the owner->console overlap is 4 of 21 shipped rows BY DESIGN — the docstring
  explicitly forbids "repairing" it with a lookup table; output order = board
  row order, one conflict per row.
- Cross-refs: `state/pollSequencer` types, launchSequence types; pinned by
  launchGoNoGoCorrelation.test.ts and LaunchSequencer.test.tsx (production-roster
  overlap pins).
- Observations: none.

### src/web/src/components/mcc/GoNoGoPoll.tsx (329 lines) [modified]
- Purpose: flight-director status poll — console roster with GO/NOGO/STANDBY/
  PENDING chips, seeded simulated poll driver, NOGO hold banner, manual override
  cycle, BEGIN/STOP.
- Key exports/symbols: `GoNoGoPoll` ({label, consoles, onRoundComplete, className});
  DEFAULT_POLL_CONSOLES re-export; DRIVER_INTERVAL_MS=200; CYCLE/nextCycleAnswer.
- Contracts/invariants: rehearsal disclosure — 'Rehearsal' marker in EVERY phase
  plus ALL GO / COMPLETE qualified as '· SIMULATED'; the ALL GO chip only when
  every console really answered GO (a STANDBY or empty roster is COMPLETE); the
  driver is a self-chaining setTimeout on ABSOLUTE seeded deadlines (one wake
  per answer; 200 ms re-check while parked on NOGO); onRoundComplete fires at
  most once per round keyed on `roundId:startedAtMs` (roundId alone repeats
  after resetPoll — BUG-2); aria-current=step marks the polled console;
  progress is role=status, phase chip aria-live=polite, NOGO banner role=alert;
  rows are native buttons disabled when not POLLING.
- Cross-refs: usePollSequencer, state/pollSequencer, defaultPollConsoles; pinned
  by GoNoGoPoll.test.tsx (deterministic fake timers, pinned literal script).
- Observations: none found.

### src/web/src/components/mcc/defaultPollConsoles.ts (29 lines) [tracked]
- Purpose: the default GO/NO-GO roster derived from CONSOLE_POSITIONS (id
  lower-cased, callsign/title verbatim).
- Key exports/symbols: `DEFAULT_POLL_CONSOLES`.
- Contracts/invariants: one entry per console in roster order; ids lower-case
  into the poll store key space; module-level constant with stable identity
  (consumers memoise); FLIGHT and TTC ids are the two the launch correlation
  depends on (pinned).
- Cross-refs: consolePositions, `state/pollSequencer.PollConsole`; pinned by
  defaultPollConsoles.test.ts, GoNoGoPoll.test.tsx.
- Observations: none.

### src/web/src/components/mcc/WindowFrame.tsx (648 lines) [modified]
- Purpose: one floating MCC window — title-bar drag (pointer capture, live snap
  preview, double-click maximize/un-snap), eight resize handles, SPLIT flyout,
  minimize/maximize/close, lazy panel body.
- Key exports/symbols: `WindowFrame` ({win, viewport, active}); DragSession,
  RESIZE_HANDLES, SPLIT_ZONE_CELLS, SplitThumb, resizeDeltaForKey.
- Contracts/invariants: ALL geometry through windowManager (moveWindow live,
  applySnap on pointerup inside a zone, resizeWindow, toggleMaximize/Minimize,
  focusWindow on pointerdown); a zero-movement press never commits a snap (B1
  dragMoved latch); pointercancel aborts and restores the pre-drag rect without
  consuming restoreRect (BUG-D34-1); unmount mid-drag restores too; the early
  `if (win.minimized) return null` sits AFTER every hook (a minimized window
  used to render a different hook count — hard crash); keyboard parity — title
  bar is role="slider" tabIndex 0 with arrow nudges (4/16 px) and resize
  handles are role="separator" with arrow resizing through the same pure math;
  rAF coalescing of pointermove with a synchronous flush in jsdom; SPLIT flyout
  traps Tab (nextFlyoutFocus) with capture-phase stopImmediatePropagation,
  Escape/outside-click dismiss and focus return; panel body rendered as
  `<PanelComponent/>` (a LazyExoticComponent is NOT callable — the earlier
  rename-and-call "fix" broke every window and is documented in-file).
- Cross-refs: state/windowManager, panelRegistry, flyoutFocus, windowUiMath;
  pinned by WindowFrame.test.tsx (691 lines).
- Observations: none found.

### src/web/src/components/mcc/windowUiMath.ts (387 lines) [tracked]
- Purpose: pure pointer->geometry math for the window manager plus the shared
  keystroke-exclusion predicates and the Ctrl+Alt keymap.
- Key exports/symbols: `UiRect`/`UiSize`/`UiViewport`, `ResizeEdge`, `SnapZoneName`,
  `dragRect`, `resizeRect` (min-size clamp, opposite corner pinned),
  `snapOverlayRect` (mirrors applySnap exactly), `clampDragRect` (60 px title
  visible, y in [0, h-36]), `orderWindowsByZ`, `topmostWindowId`, `dragMoved`
  (Manhattan >2 px), `titleBarDblClickAction`, `cycleTileIndex` (K3-60 integer
  coercion), `isEditableTarget` (editable-only, R-HK-4), `isEditableOrActivatable`
  (FULL exemption incl. buttons/tabs), `keymapFor`, `WmKeyAction`, `WmKeyBinding`.
- Contracts/invariants: every WM shortcut requires BOTH Ctrl and Alt, Shift
  tolerated; letters case-folded but multi-char keys never; ArrowDown is
  deliberately unbound (reserved for tablist navigation); the SPLIT of the two
  predicates is load-bearing — chords must work from a focused button, Space/
  Enter must NOT be stolen from it; snapOverlayRect must equal the store's
  committed rect (pinned against the REAL applySnap across four viewports).
- Cross-refs: state/windowManager (applySnap in tests only); consumed by
  WindowFrame, WindowManagerShell, MasterAlarmPanel? (isEditableTarget), VoiceIOButton;
  pinned by windowUiMath.test.ts.
- Observations: none.

### src/web/src/components/mcc/WindowManagerShell.tsx (897 lines) [modified]
- Purpose: the OS-like floating desktop — measured canvas of WindowFrames, per-
  position default layouts persisted to localStorage, taskbar with desk switcher
  (MAIN/REDUNDANT/BACKUP), panel menu, window chips with move-to-desk popover,
  tiling modes, and the Ctrl+Alt global keymap.
- Key exports/symbols: `WindowManagerShell` ({positionId, className}); DEFAULTS
  per console; OPEN_BUTTONS; TILE_BUTTONS; HELP_ROWS; SNAP_ACTION_ZONE;
  keyboardTargetId/liveWindowId/windowIdFromNode re-export.
- Contracts/invariants: viewport measured by ResizeObserver, degenerate 0x0
  measurements ignored so first paint snaps against sane geometry; restore-vs-
  seed per position (cold seed reset()s in-memory only, never other positions'
  persisted desks — K3-29); 500 ms debounced save with an m5 flush that persists
  the PREVIOUS position's layout when the console switches before the debounce;
  `renderPosRef` written in useLayoutEffect (BUG-01 discipline, ordering
  load-bearing); useTwinTicker owned here too (D-48); D-40 focusin listener
  records the window under DOM focus without restacking; Ctrl+Alt chords exempt
  only editable targets (R-HK-4) and target resolution = stored focus -> DOM
  ancestor -> topmost z; flyouts (START/HELP/MOVE) share one Escape/outside-click
  handler, Tab trapped via nextFlyoutFocus, zero-focusable HELP holds focus on
  its trigger (K3-30); MOVE popover re-measures its anchor on capture-phase
  scroll (K3-68); window-mode keydown marker DEV-only (K3-40).
- Cross-refs: state/windowManager, panelRegistry, flyoutFocus, keyboardFocusTarget,
  windowUiMath, twinStoreHooks, utils/toast; pinned by WindowManagerShell.test.ts,
  .focus.test.tsx, .chrome.test.tsx, mccReactHygiene.test.tsx (F4).
- Observations: `openPanel`'s `void alreadyOpen` reserve comment acknowledges a
  toast hook-up that never landed.

### src/web/src/components/mcc/keyboardFocusTarget.ts (72 lines) [tracked]
- Purpose: pure D-40 keyboard-focus resolution — liveWindowId (open, non-
  minimized gate), windowIdFromNode (data-window-id ancestor), keyboardTargetId
  (stored focus -> DOM -> topmost).
- Key exports/symbols: `liveWindowId`, `windowIdFromNode`, `keyboardTargetId`.
- Contracts/invariants: stored focus wins even while DOM focus sits inside a
  different window (deliberate ordering); a stale id naming nothing/minimized
  is ignored; DOM lookup covers focus the store was not told about; empty
  desktop -> null.
- Cross-refs: `state/windowManager.WindowState`, windowUiMath.topmostWindowId;
  pinned by WindowManagerShell.test.ts.
- Observations: none.

### src/web/src/components/mcc/flyoutFocus.ts (38 lines) [tracked]
- Purpose: pure Tab-trap helpers for SPLIT/START/HELP/MOVE flyouts.
- Key exports/symbols: `FLYOUT_FOCUSABLE`, `getFlyoutFocusables`, `nextFlyoutFocus`.
- Contracts/invariants: DOM order; disabled controls excluded; forward wraps
  last->first, backward first->last; focus outside (idx -1) enters at the
  matching end; zero focusables -> null so the caller can hold focus (K3-30);
  the union selector means a `tabindex="-1"` NATIVE button is still counted
  (documented characterization, not a bug — no flyout ships one).
- Cross-refs: WindowFrame, WindowManagerShell; pinned by flyoutFocus.test.ts.
- Observations: the selector caveat is documented but remains a live hazard if
  any future flyout nests a programmatically-focusable button.

### src/web/src/components/mcc/MissionTimeline.tsx (783 lines) [tracked]
- Purpose: mission Gantt strip — one signed-MET axis with LAUNCH/LEOP/OPS/GS
  (+opt-in REV) lanes, NOW line, AUTO/FIT/±1h window controls, click-to-seek
  into replay with a flash chip.
- Key exports/symbols: `MissionTimeline` ({className, compact, seekEnabled,
  onSeek, trackSamples}); SegmentGlyph, HoldMarkerGlyph.
- Contracts/invariants: ONE axis anchor via resolveLiftoffEpochMs; clicks map
  axis-MET -> twin-seconds via axisToTwinSec and are read LIVE from
  twinStore.getSnapshot().history at click time (A03 MAJOR-2 — render slices lag
  and empty after reset); OUT_OF_BUFFER prints the ACTUAL retained span; compact
  tiles are display-only unless seekEnabled; glyphs are keyboard-operable
  (Enter/Space) only when seekable; the SVG is role="group" (NOT img — an image
  role would erase every glyph); the axis is one tab stop with a keyboard cursor
  seeded at NOW, arrows step, Shift widens, Home/End snap; lane centers are
  computed from the RENDERED lane list; the REVS badge counts only merged revs
  (W54-A1); `?.id` guards the memo dep for a cold twin (F2).
- Cross-refs: useMissionClock, twinStoreHooks/twinStore, mccTrack, passLut,
  groundStations, launchSequence (DEFAULT_PSLV_SEQUENCE + holdCoordinator),
  pslv-c59.json, timelineMath; pinned by MissionTimeline.test.ts,
  MissionTimeline.component.test.tsx, timelineMath.test.ts,
  mccReactHygiene.test.tsx (F2).
- Observations: the module header's own residual caveat — during an OPEN hold
  the axis anchor trails the slipping liftoff until resume() (documented, ≤1 s).

### src/web/src/components/mcc/timelineMath.ts (1022 lines) [tracked]
- Purpose: pure timeline math — campaign stamp parsing, segment building
  (W69 container/entry tolerance), REV-lane derivation, hold markers, projection,
  ticks, axis<->twin conversions, nearest-frame seek, lane colour/placeholder
  tables, and extendTimeline composition.
- Key exports/symbols: `TimelineLane`, `TimelineSegment`, `Timeline`,
  `parseCampaignAt`, `buildTimeline`, `buildRevSegments`, `abbreviateHoldLabel`,
  `buildHoldMarkers`, `timeToX`/`laneY`/`tickMarks`/`formatTickLabel`,
  `resolveLiftoffEpochMs`, `twinAxisOffsetSec`, `axisToTwinSec`, `twinSecToAxis`,
  `nearestHistoryIndex`, `seekTargetFromClick`, `xToTime`, `formatMetClock`,
  `extendTimeline`, `signedNowSeconds`, `autoWindow`, `selectLanes`,
  `visibleSegments`, `seekFlashText`, LANE_ORDER(_WITH_REV), LANE_COLOR, LANE_EMPTY.
- Contracts/invariants: parseCampaignAt is TOTAL over non-strings and rejects
  out-of-range fields (minute/second < 60), unanchored stamps, 5-digit hours;
  buildTimeline tolerates non-array containers and null/primitive entries
  WITHOUT renumbering source indexes (W69 NEW-TLM-2); REV boundaries from the
  ascending equator crossing (not longitude wraps — polar/wrap noise immune),
  interpolated between samples; tick budget is pixel-aware when a width is given
  (mobile overlap fix); laneY returns -1 for non-base lanes; non-finite seek
  targets/time conversions degrade to NaN/OUT_OF_BUFFER, never a clamp-seek;
  nearestHistoryIndex verifies ascending order once and falls back to a linear
  scan for disordered input, indexes always into the ORIGINAL array;
  extendTimeline merges REV bars even when a hold widens the window.
- Cross-refs: launchSequence, passLut, pslv-c59.json (tests); pinned by
  timelineMath.test.ts and MissionTimeline.test.ts.
- Observations: the NEW-TLM-SEEK0 comment block documents four `?? 0` anchor
  sites that are unreachable today behind length guards — latent, pinned as
  guards rather than fixed.

### src/web/src/components/mcc/GroundTrackWall.tsx (516 lines) [tracked]
- Purpose: dependency-free SVG world wall — coastlines, graticule, station
  triangles lit inside the footprint, spacecraft footprint ring, ground-track
  polyline split at the antimeridian, next-pass projection, day/night
  terminator, sub-satellite crosshair, and the C09 Kp storm badge/tint.
- Key exports/symbols: `GroundTrackWall` ({trackSamples?, scLat?, scLon?,
  altitudeKm?, stations?, kpReading?, nowMs?, className, compact?}); VIEW_W/H
  360x180; sanitizeSample; segmentKey (content-hash keys).
- Contracts/invariants: fully presentational (never propagates); altitude
  contract `finite && >0` else WALL_DEFAULT_ALTITUDE_KM (550) with the header
  saying 'Reference altitude' — measured altitudes print as 'Altitude'
  (pinned F1 wall half); a NaN altitude never prints NaN; compact drops the
  header entirely; track samples accept BOTH longitude conventions via
  normalizeLonDeg (A06 T7) and reject |lat|>90/non-finite; antimeridian split
  with interpolated crossings; the SVG is role="group" with station groups
  named 'in view/out of view' in WORDS; Kp overlay: stale (>=30 min) / missing
  renders Kp · OFFLINE / NO DATA, never a stale value as live; tint opacity
  ≤0.18 sits below interactive layers; the terminator reads ONLY the injected
  nowMs (GT-03) with Date.now() as default-compatible fallback, bucketed per
  10 s.
- Cross-refs: groundStations, mccCoastlines, passLut types, groundWallMath,
  subSatPoint; pinned by GroundTrackWall.test.tsx, groundWallMath.test.ts,
  ConsoleLayoutAltitude.test.tsx.
- Observations: the `labelSize` variable is part of the stationMarkers memo dep
  list but the memo does not read it (only fontSize via labelSize in JSX? — the
  memo body uses `labelSize` nowhere; JSX text uses the outer `labelSize`). A
  stale dep, harmless.

### src/web/src/components/mcc/groundWallMath.ts (628 lines) [tracked]
- Purpose: pure math for the wall — projection, footprint circle, antimeridian
  splitting, LUT row formatting, Kp banding/overlay, subsolar point/terminator,
  next-pass extrapolation.
- Key exports/symbols: `LatLon`, `XY`, `normalizeLonDeg`, `lonLatToXY`,
  `centralAngleDeg`, `footprintCentralAngleDeg`, `greatCircleFootprintPoints`,
  `isWithinFootprint`, `splitPolylineAtAntimeridian`, `LutRow`,
  `passRowToLutRows`, `formatTPlus` (SIGNED, 2h), `formatUtcHms`,
  `formatDurationHms`, `WALL_DEFAULT_ALTITUDE_KM`, `KpBand`, `kpBand`,
  `kpTintOpacity`, `kpTintFill`, `KpReading`, `KpOverlayInfo`, `KP_STALE_MS`,
  `kpEffectiveBand`, `kpOverlayInfo`, `subsolarLatLonDeg`, `terminatorPointsDeg`,
  `extendTrackProjection`.
- Contracts/invariants: splitPolylineAtAntimeridian normalises every vertex
  first (mixed conventions accepted, -180 == +180) and splits at >=180 exactly,
  seeding the continuation from the UNWRAPPED position (K3-20 streak fix);
  terminator steps coerced to >=3 (K3-25 crash); subsolar non-finite epoch
  degrades to an equinox fallback, never NaN geometry (K3-38); extendTrackProjection
  does NOT flatten at ±72 (K3-19) but folds past the poles; kpTintFill returns
  only DECLARED @theme tokens (K3R-10); LUT rows drop non-finite AOS/LOS and
  dash a non-finite peak elevation.
- Cross-refs: passLut constants, missionClockFormat; pinned by
  groundWallMath.test.ts.
- Observations: the DECLARED_MCC_TOKENS list lives in the TEST, not read from
  index.css (documented reason: CSS ?raw is empty under Vitest) — a token rename
  in index.css would only be caught indirectly.

### src/web/src/components/mcc/PassLutTable.tsx (214 lines) [tracked]
- Purpose: the pass look-up table — STATION | AOS T+ | AOS UTC | DUR | MAX EL |
  STATUS rows sorted AOS-ascending with past/now/future rails.
- Key exports/symbols: `PassLutTable` ({passes, stations?, metEpochMs?, nowMs?,
  trackAvailable?, className}); LutLine.
- Contracts/invariants: role="table" with named columnheaders and role="cell"
  entries; NOW row carries a role="img" 'pass in progress' marker; status words
  are visible text (never colour-only); rails highlight the next three upcoming;
  rows are NON-interactive by decision (GT-09 — the dead row-activate event and
  prop were deleted); GT-07 distinguishes 'No track data' / 'No passes in
  window' / 'No passes computed'; nowMs joins the memo deps so a same-array
  clock move re-statuses (K3-35); a non-finite metEpochMs hides the T+ column.
- Cross-refs: groundStations, passLut types, groundWallMath.passRowToLutRows;
  pinned by PassLutTable.test.tsx (incl. a `?raw` dead-seam guard).
- Observations: none found.

### src/web/src/components/mcc/StripChart.tsx (696 lines) [modified]
- Purpose: canvas chart-recorder strip — sweeping write head with erase gap,
  limit bands, nominal line, digital readout, and the shared rAF scheduler.
- Key exports/symbols: `StripChart` ({title, unit, samples, range, limits,
  windowS, nominalValue?, onAnnotate?}); `STRIP_INK`, `paintStripGrid`,
  `StripSweepAxis`, `getSharedStripScheduler`, `StripAnnotationAction`;
  re-exports shouldLiftPen.
- Contracts/invariants: stable sweep epoch (advanceSweepClock pinned at first
  sample, re-pinned on empty/restart) so the head never freezes; the cached
  PAPER (size/range/limits/window all in the key) is blitted, not re-stroked;
  one shared rAF for N strips with a per-draw sample/paper-key gate; the loop
  STARTS at mount and only stops when IntersectionObserver reports off-screen
  (D-48 — waiting for a visible callback froze live charts); a non-finite
  sample paints a GAP (sampleToY -> NaN), never a fabricated mid-scale vertex;
  readout '----' for non-finite/empty, '0.0' for a real zero, decimal dropped
  at STRIP_DECIMAL_DROP_ABS (1000, shared with TrendRecorder); aria-live=off;
  canvas role="img" with the readout embedded in its label; an 'Annotate this
  strip' button is the a11y path (the pointer overlay is aria-hidden).
- Cross-refs: stripMath, stripPaperCache, StripAnnotationLayer, stripChartWrapBreak;
  pinned by StripChart.test.tsx, stripMath.test.ts, stripPaperCache.test.ts,
  stripChartLapBreak.test.ts.
- Observations: the canvas-draw tests read exact pixel args (e.g. rect
  [34,2,604,90]) — geometry constants PAD_L=34/PAD_B=4 are duplicated in tests
  and annotations; three files must move together.

### src/web/src/components/mcc/stripMath.ts (297 lines) [tracked]
- Purpose: pure strip geometry — time->x (linear and wrapping), value->y,
  limit-band rects, sweep cursor, erase-gap segments, stable sweep clock,
  downsampling, window selection, redline test, shared decimal-drop constant.
- Key exports/symbols: `timeToX`, `wrapTimeToX`, `sampleToY`, `BandRect`,
  `limitBandRects`, `nextSweepCursor`, `GapSegment`, `sweepGapSegments`,
  `SWEEP_RESTART_BACK_MS`, `SweepClock`, `advanceSweepClock`, `downsampleSamples`,
  `selectWindowSamples`, `isRedlineExceeded`, `STRIP_DECIMAL_DROP_ABS`.
- Contracts/invariants: sampleToY returns NaN for NON-FINITE values (the gap
  signal, K3-45) but centres a degenerate range; limitBandRects drops limits
  strictly outside the display range (K3-41 — a warnLow above range.max used to
  wash the whole plot); sweepGapSegments clamps the gap to the plot width
  (NIT-13); advanceSweepClock re-pins only on empty or a >5 s backward jump and
  is idempotent (rAF re-entry safe); downsampleSamples keeps the newest point
  sacred; selection is left-exclusive right-inclusive; STRIP_DECIMAL_DROP_ABS
  is the ONE precision rule for both strip panels (F8).
- Cross-refs: `types/channels`; consumed by StripChart, TrendRecorder,
  annotationPointY, ownedSweepClock; pinned by stripMath.test.ts.
- Observations: `nextSweepCursor` appears unused by shipped components (no
  grep hits outside tests) — possibly dead export.

### src/web/src/components/mcc/stripPaperCache.ts (102 lines) [tracked]
- Purpose: bounded LRU-ish cache of rendered strip "paper" canvases keyed by
  every painted input.
- Key exports/symbols: `StripPaperInputs`, `stripPaperCacheKey`, `getStripPaper`,
  `setStripPaper`, `__resetStripPaperCache`; PAPER_CACHE_SLOTS=8.
- Contracts/invariants: the KEY covers every input the paper paints — size
  (rounded), range, nominal, limits presence AND values, sweep window (W54-A1;
  the pre-fix key omitted limit values and the window, so a two-channel tile
  could blit another channel's bands/tick labels); a zero limit must not
  collide with absent; get() refreshes recency so a live channel is never the
  next eviction victim; stored canvases are never mutated after store.
- Cross-refs: StripChart, TrendRecorder; pinned by stripPaperCache.test.ts.
- Observations: none.

### src/web/src/components/mcc/stripChartWrapBreak.ts (51 lines) [tracked]
- Purpose: the pure pen-lift decision (sample advanced more than half the
  sweep window) extracted for testability/Fast Refresh.
- Key exports/symbols: `shouldLiftPen(prevTMs, currTMs, epochMs, windowMs,
  widthPx)`.
- Contracts/invariants: provably equivalent to the old pixel test (the plot
  width cancels); non-positive window/width -> never lift; non-finite stamps
  reproduce wrapTimeToX's fallback.
- Cross-refs: StripChart re-exports it; pinned by stripChartLapBreak.test.ts.
- Observations: the docstring says "re-exported from StripChart.tsx because
  stripChartLapBreak.test.ts imports it from './StripChart'" — but the test
  imports from './stripChartWrapBreak' directly (line 22); StripChart imports
  it without re-exporting (`import { shouldLiftPen }`, no `export`). Stale
  claim in both files' comments.

### src/web/src/components/mcc/StackedStripPanel.tsx (92 lines) [modified]
- Purpose: a subsystem's channel column — header (channel count + lap caption)
  + one StripChart per channel, or the honest empty-bank state.
- Key exports/symbols: `StripChannel`, `StackedStripPanelProps`,
  `StackedStripPanel`; DEFAULT_WINDOW_S=60; local lapCaption.
- Contracts/invariants: labelled region '<subsystem> engineering strips'; the
  header lap figure derives from the channels (F6 — 'Mixed sweep durations' for
  mixed banks, never a lap no chart draws); per-channel `windowS` override
  forwarded with `??` (a 0 lap is real); channel id is the React key.
- Cross-refs: StripChart; pinned by StackedStripPanel.test.tsx and
  mccReactHygiene F6.
- Observations: local lapCaption duplicates stackedStripPanelLogic.ts's
  exported lapCaption with DIFFERENT wording ('s sweep' vs 's LAP'), and the
  logic module's version has no importer anywhere (grep: zero non-self
  references) — dead module or stranded refactor.

### src/web/src/components/mcc/stackedStripPanelLogic.ts (78 lines) [tracked]
- Purpose: allegedly StackedStripPanel's pure logic — StripChannel type,
  channelStatusSummary, lapCaption.
- Key exports/symbols: `StripChannel` (duplicate of the component's),
  `channelStatusSummary`, `lapCaption`.
- Contracts/invariants: channelStatusSummary grades latest samples; lapCaption
  claims 'MIXED LAP'.
- Cross-refs: imports types from './StripChart'; NOT imported by
  StackedStripPanel.tsx or any other file (grep: zero hits).
- Observations: DEAD MODULE — the component defines its own StripChannel and
  lapCaption; this file's exports are unreferenced. Deletion candidate.

### src/web/src/components/mcc/TrendRecorder.tsx (766 lines) [modified]
- Purpose: 30-minute multi-trace trend window — channel chips (multi-select,
  last = primary), 1/5/15/30-min windows, an overlay canvas (primary trace +
  normalized secondary traces), legend with window min/max, and live stats.
- Key exports/symbols: `TrendRecorder` ({className, channelId?, windowS?});
  internal OverlayStripChart, LegendEntry, fmt/fmtValue.
- Contracts/invariants: C10 per-trace normalization (secondary traces resampled
  to primary timestamps and linearly normalized into the primary's y-range,
  badged 'Normalized'; no fake shared axis); the PRIMARY is the LAST selection
  and owns y-axis/readout; MAX_TRACES=4 with a toast on overflow; the sweep
  epoch is owned by the primary id (D-41 reseed); the legend memo depends on
  the 1 Hz recorder `version` (without it the legend froze at mount); fmtValue
  routes through STRIP_DECIMAL_DROP_ABS (F8); non-finite/empty render
  '----'/NO HISTORY; the shared rAF scheduler + paper cache are reused; the
  IntersectionObserver target ref IS attached to the observed div (the
  previously blank-canvas bug).
- Cross-refs: useTrendRecorder, state/trendRecorder, stripMath, ownedSweepClock,
  stripPaperCache, StripChart exports (paintStripGrid, STRIP_INK,
  StripSweepAxis, getSharedStripScheduler), consolePositions.getChannel,
  utils/toast; pinned by TrendRecorder.test.tsx, TrendRecorderPanel.test.tsx,
  ownedSweepClock.test.ts, trendRecorder.test.ts.
- Observations: module comments claim reseedSweepClock and OwnedSweepClock are
  "re-exported ... because tests/unit/trendRecorder.test.ts imports them" —
  the file re-exports only the TYPE; reseedSweepClock is not re-exported and
  the existing tests import from ownedSweepClock directly. Stale claims.

### src/web/src/components/mcc/ownedSweepClock.ts (43 lines) [tracked]
- Purpose: the D-41 reseed rule — sweep epoch ownership tagged by primary
  channel id.
- Key exports/symbols: `OwnedSweepClock`, `reseedSweepClock`.
- Contracts/invariants: same owner -> SAME reference (identity lets the draw
  loop skip re-pinning); new owner -> clock null (next frame re-pins from that
  channel); never seeds an epoch itself; exact id comparison.
- Cross-refs: stripMath.SweepClock; pinned by ownedSweepClock.test.ts.
- Observations: none beyond the stale re-export comment noted above.

### src/web/src/components/mcc/TeletypeWindow.tsx (211 lines) [modified]
- Purpose: NASA-style TTY hardcopy window — rolling paper of all-caps HK lines
  and alarm RAISE/CLEAR lines, pause/clear, PRINT PDF.
- Key exports/symbols: `TeletypeWindow` ({className, position?}).
- Contracts/invariants: the ONLY subscription is a 1 Hz signature on the
  newest frame (ttySignature), so the 10 Hz stream prints one HK line per
  frame; the frame-time guard makes the pump idempotent (StrictMode safe);
  PAUSE freezes printing but NOT the prev-id baseline (resume prints what
  happened); the ring is useState(() => new TeletypeRing()) — ONE handle
  shared by render, append effect and CLEAR (the W59-A dead-ringRef bug:
  effects wrote a never-assigned ref and the paper never printed); render
  reads the buffer gated by a `revision` counter; print stamps wall clock
  bridged from MET via hardcopyStampMs (D-08); the paper is a focusable
  role="region".
- Cross-refs: twinStoreHooks, teletypeLog, ttyExport, utils/toast; pinned by
  TeletypeWindow.test.tsx, teletypeLog.test.ts, ttyExport.test.ts.
- Observations: `position` defaults to 'FLIGHT' and the panel registry passes
  none, so windowed teletypes always print CONSOLE FLIGHT.

### src/web/src/components/mcc/teletypeLog.ts (195 lines) [tracked]
- Purpose: pure TTY formatting and rolling paper — HK line, alarm lines,
  TeletypeRing buffer, 1 Hz signature, and the RAISE/CLEAR delta feed.
- Key exports/symbols: `TTY_RING_CAP` (300), `formatTPlus` (3h, non-finite
  'zero' policy), `formatHkLine`, `formatEventLine`, `TeletypeRing`,
  `activeAlarmIds`, `ttySignature`, `buildFeed`.
- Contracts/invariants: RW2 looked up by ID with a '----' blank for missing/
  non-finite fields; RAISE/CLEAR deltas print in ONE chronological order
  (K3-46); a CLEAR whose alarm already left the list prints the honest
  NO RECORD line with '----' fields, never a fabricated attribution (K3-47);
  empty history prints nothing.
- Cross-refs: missionClockFormat; pinned by teletypeLog.test.ts.
- Observations: none.

### src/web/src/components/mcc/ttyExport.ts (239 lines) [tracked]
- Purpose: TTY hardcopy PDF — wrapping, pagination, ISO stamp/filename, header,
  full-page paint against an injectable doc, and the lazy jsPDF entry point.
- Key exports/symbols: `TTY_PAGE_W/H`, `TTY_MARGIN`, `TTY_COLS` (96),
  `TTY_FONT_SIZE`, `ttyLinesPerPage`, `TTY_LINES_PER_PAGE`, `TtyExportMeta`,
  `HardcopyTimeSource`, `TtyPdfDoc`, `hardcopyStampMs`, `ttyUtcStamp`,
  `ttyFileName`, `hardcopyHeader`, `wrapLine`, `wrapAll`, `paginate`,
  `renderHardcopy`, `buildPdf`.
- Contracts/invariants: hardcopyStampMs bridges MET -> true wall clock and
  REJECTS implausible stamps (pre-2000 misread-MET floor, far-future ceiling
  re-validated on the arithmetic RESULT) degrading to frame time then print
  instant; the row count derives from the layout constants (K3-54); wrapLine
  is total over non-finite widths; an empty roll still paints one header-only
  page; a blank position prints CONSOLE UNKNOWN; jsPDF lazy-imported inside
  buildPdf only.
- Cross-refs: jspdf (dynamic); pinned by ttyExport.test.ts (fake doc).
- Observations: none.

### src/web/src/components/mcc/VoiceLoop.tsx (603 lines) [modified]
- Purpose: A/G voice loop and intercom — three loop channels (radiogroup),
  TRANSMIT deck with hold-vs-latch PTT and a 30 s auto-cutoff bar, speech
  callouts scripted to launch milestones, transcript log with search, mute and
  volume.
- Key exports/symbols: `VoiceLoop` ({className, compact}); TX_TICK_MS=500,
  LATCH_PRESS_MS=250, pttNowMs (performance.now); CHANNEL_ROVING_STEP.
- Contracts/invariants: shared truth in the voiceSession singleton (transcript,
  released callouts, entry ids), so duplicate windows cannot re-fire a callout;
  scripted callouts fire as the signed clock crosses their milestone, adopting
  stale ones silently once per run (voiceSession.boot); a NON-FINITE clock
  holds the pass (nothing floods) and does not consume the boot; transcript
  stamps are finite (K3R-41 — Number.isFinite guard, not tSec ?? 0); the
  transcript search filters case-insensitively with a distinct no-match state
  and is absent in compact mode; the channel selector is a proper radiogroup
  (one tab stop, arrows/Home/End move selection+focus, inert while keyed);
  TRANSMIT latches on keyboard activation (detail===0) and holds on pointer;
  speechSynthesis.cancel is only called when THIS instance has live
  utterances; unmount cancels its own speech; the TX bar is a real
  progressbar with aria-valuetext; TTS-unavailable banner.
- Cross-refs: useMissionClock, voiceIO (voiceIOService), showToast,
  voiceLoopLogic; pinned by VoiceLoop.test.tsx, voiceLoopLogic.test.ts.
- Observations: none found.

### src/web/src/components/mcc/voiceLoopLogic.ts (570 lines) [tracked]
- Purpose: pure voice-loop core — channels/callsigns (frozen), transcript
  entries/ring/filter/stamp, scripted callouts resolved through the launch
  milestones, PTT state machine, loopback gain, boot grace window, and the
  voiceSession singleton store.
- Key exports/symbols: `LoopChannel`, `DEFAULT_LOOP_CHANNELS` (frozen),
  `TranscriptEntry`, `makeTranscriptEntry`, `TRANSCRIPT_CAP` (200),
  `appendTranscript`, `filterTranscript`, `formatMissionStamp`,
  `ScriptedCallout`, `DEFAULT_CALLSCRIPT` (frozen), `resolveCalloutTimeS`,
  `buildCalloutsFor`, `PttState`, `PTT_MAX_TX_MS` (30_000), `initialPttState`,
  `pttRequestTx`, `pttReleaseTx`, `pttTick`, `pttTxElapsedMs`, `pttTxProgress`,
  `loopbackLevel`, `CALLOUT_GRACE_WINDOW_S`, `splitCalloutRelease`,
  `voiceSession`, `VoiceSessionSnapshot`.
- Contracts/invariants: non-finite clock HOLDS (never releases the whole
  script — NEW-VLL-1) and pttTick/pttTx* return HOLD/0 on non-finite clocks so
  aria-valuenow can never be NaN (NEW-VLL-2); boot grace ±5 s with the boundary
  inclusive on the live side; PTT no-ops return the SAME reference; the
  transcript cap evicts oldest; release/ack state is shared and idempotent;
  reset is a no-op when already cold.
- Cross-refs: launchSequence (DEFAULT_PSLV_SEQUENCE); pinned by
  voiceLoopLogic.test.ts.
- Observations: none.

### src/web/src/components/mcc/voiceUplink.tsx (216 lines) [tracked]
- Purpose: the WebXR voice-command EXECUTION bridge — exports
  executeVoiceUplink (seat gate -> parse -> route -> execute) and the
  VoiceCommandExecutor component that listens for 'orbitdeck-voice-command'
  and toasts the REAL outcome.
- Key exports/symbols: `VOICE_COMMAND_EVENT`, `VoiceCommandDetail`,
  `VoiceUplinkResult`, `executeVoiceUplink`, `VoiceCommandExecutor`.
- Contracts/invariants: mirrors CommandConsole.submit exactly (consoleAccess
  fail-closed, allowedCommands parse, decideUplinkRoute, gateway ACK
  correlation, honest FOLLOWING HOST rejection); malformed events (missing/
  non-string/empty command) are ignored — no command, no toast; the toast fires
  ONLY after execution resolves (the pre-fix code toasted success in the
  manager BEFORE onCommand); deliberately NOT colocated with CommandEchoLayer
  (its pinned negative test requires the echo pool stay inert on this event).
- Cross-refs: twinStore, socketService, commandConsoleLogic, utils/toast; pinned
  indirectly (the file's contract references CommandEchoLayer.test.tsx pin).
- Observations: `uplink.seatId` compares to null for the message but always
  uses seq 1 in a single-entry queue — fine for one-shot voice commands.

### src/web/src/components/mcc/VideoWall.tsx (249 lines) [modified]
- Purpose: the control-room big screen — clock hero, ground-track wall + pass
  LUT, master alarm, compact sequencer, subsystem strip, with a rotating focus
  ring.
- Key exports/symbols: `VideoWall` ({className}); memoized WallGroundTrack,
  ClockHero, MemoMasterAlarmPanel, MemoLaunchSequencer; FOCUS_CYCLE_MS=8000.
- Contracts/invariants: rotation starts PAUSED under prefers-reduced-motion
  (WCAG 2.2.2) with a visible pause/resume control; one interval, cleared on
  unmount/pause; exactly one ringed tile at every step; the ground-track tile
  re-renders at ~1 Hz with a 10 s track memo, `?.id`-guarded (F2), altitude RAW
  (F1), and the SAME selectKp wiring as ConsoleLayout's map (W3); the fourth
  quadrant is SubsystemStrip (the station list was removed); the page is
  `<main id="main-content" tabIndex=-1>`.
- Cross-refs: useMissionClock, telemetryStore.selectKp, twinStoreHooks,
  mccTrack, passLut, groundStations, GroundTrackWall, PassLutTable,
  MasterAlarmPanel, LaunchSequencer, SubsystemStrip; pinned by
  VideoWall.test.tsx, mccReactHygiene.test.tsx (F5).
- Observations: none.

### src/web/src/components/mcc/SubsystemStrip.tsx (165 lines) [modified]
- Purpose: one surface showing every subsystem's health — witness channel
  value + worst-of grade per subsystem, with an overall grade.
- Key exports/symbols: `SubsystemStrip` ({className}); GRADE_CLASS/GRADE_TEXT.
- Contracts/invariants: HONESTY — a dark channel grades 'nodata'/'partial',
  never 'nominal'; grades resolve through the channelResolver
  getPanelExtractor seam (R-TR-2 — reading CHANNEL_EXTRACTORS directly graded
  the simulator while strips drew the recording); the memo depends on BOTH
  recording revisions (data AND clock) so a seek re-grades at the playhead;
  values format 2 decimals for V/A else 1; the worst-of grade is shown in the
  header.
- Cross-refs: data/subsystems (SUBSYSTEMS, gradeChannel, worstGrade),
  channelResolver, twinStoreHooks, recordingStore; pinned by
  SubsystemStrip.test.tsx, SubsystemStrip.recording.test.tsx, VideoWall.test.tsx.
- Observations: `labelSize`-style unused dep patterns appear here too? No —
  the memo deps are exact ([state, recRevision, clockRevision]). Clean.

### src/web/src/components/mcc/missionClockFormat.ts (152 lines) [tracked]
- Purpose: the ONE `T+HH:MM:SS` formatter, parameterised per surface (hours
  width, signed/unsigned, non-finite policy) with the anti-divergence census.
- Key exports/symbols: `NonFinitePolicy`, `MissionClockFormat`, `CLOCK_2H`,
  `CLOCK_3H`, `formatMissionClock`, `formatMissionClockMs`.
- Contracts/invariants: pure and TOTAL (NaN/±Infinity yield a string); the
  invalid placeholder is WIDTH-CORRECT (`T+--:--:--` / `T+---:--:--`) so
  monospace stamp columns do not shift (NEW-MCF-1); unsigned clocks clamp
  negatives to zero; the header documents why the CSV export's T+MM stamp is
  deliberately NOT a wrapper (total-minutes semantics, artifact-pinned).
- Cross-refs: alarmLogic (CLOCK_2H), commandConsoleLogic (CLOCK_3H),
  groundWallMath (signed contract), teletypeLog (zero policy), telemetryExport
  (deliberate non-consumer); pinned by missionClockFormat.test.ts.
- Observations: the census in the header is dated 2026-10-11 and lists 11
  out-of-contract `T+${` sites across 8 files — a maintenance snapshot that will
  drift; two of the named files (MissionDebriefModal, MissionTheaterModal) are
  outside this read slice.

### src/web/src/components/mcc/subSatPoint.ts (35 lines) [tracked]
- Purpose: normalise the live sub-satellite lat/lon into a LatLon or null.
- Key exports/symbols: `subSatPoint(scLat, scLon)`.
- Contracts/invariants: undefined/non-finite inputs -> null; longitude
  normalised through normalizeLonDeg so both conventions project on-canvas
  (A06 MAJOR-1).
- Cross-refs: groundWallMath; consumed by GroundTrackWall; pinned by
  GroundTrackWall.test.tsx.
- Observations: none.

### src/web/src/components/mcc/CommandConsole.test.tsx (813 lines) [tracked]
- Purpose: the TCC console component contract — snippet grammar fail-closed
  (HIGH-1), seat-scoped ACK correlation (HIGH-2), error classification
  (HIGH-3), honest MET stamps, seat lock, routing, timeout, ARIA combobox,
  compact mode.
- Contracts/invariants: a malformed snippet never uplinks; another seat's ACK
  (same name/params) never settles this seat's uplink; params must match
  exactly; transport faults print UPLINK FAULT/UNKNOWN, not GATEWAY REJ;
  non-finite MET stamps T+000:00:00; observer/pending seats lock the input and
  refuse scripted submits; trainee parses only TRAINEE_ALLOWED_COMMANDS with
  NOT AUTHORIZED wording; connection/session events re-read the seat; follower
  no-gateway refuses honestly; host/solo execute locally; CMD REJ never prints
  OK; thrown RPCs become ERR lines; the ACK window prints NO GATEWAY REPORT and
  disarms on ACK; subscriptions cleared on settle and unmount; Tab/arrow/
  Escape/Shift+Tab combobox rules; history recall; chips load commands; the
  tail parameter survives completion; compact drops the deck but keeps the
  lock banner.
- Cross-refs: CommandConsole, commandConsoleLogic; mocks twinStore/
  socketService/useMissionClock.
- Observations: the observer-seat case duplicates its own "Belt-and-braces"
  comment line twice (lines ~374-376) — trivial copy-paste noise.

### src/web/src/components/mcc/commandConsoleLogic.test.ts (798 lines) [tracked]
- Purpose: the pure terminal grammar/access control contract.
- Contracts/invariants: parsing (case-insensitive, k=v coercion, whitespace
  collapse), rejections (empty, unknown w/ suggestions, 1e999, malformed/empty
  key/value), numeric near-miss classifier matrix, near-miss rejects the WHOLE
  line, exponent acceptance, text passthrough; suggestCommands bounds;
  appendLog ring; historyNav clamps; formatEcho/formatTplus; consoleAccess
  matrix incl. SEAT PENDING and the trainee whitelist (exactly three commands
  incl. COMMS_REACQUIRE_SIGNAL per G2); notAuthorizedForSeat; decideUplinkRoute
  matrix; isCommandEffect + 5 s window edge; completion helpers; snippet
  grammar (hex/empty/positional-query exemption/D-55); K3-23 cross-parser
  agreement matrix; command echo gate.
- Cross-refs: commandConsoleLogic, @shared/commandVocabulary.
- Observations: the K3-23 case table contains a duplicated row
  `['CMD key=1e999', …, false]` (lines ~764-765) — harmless but untidy.

### src/web/src/components/mcc/MasterAlarmPanel.test.tsx (698 lines) [tracked]
- Purpose: the annunciator render contract — lamp faces per severity/ack state,
  the F3 feed-liveness gate (version, not clock), the G01 live region, ACK
  controls, tone token lifecycle, mute.
- Contracts/invariants: empty+unfed -> NO DOWNLINK with NOMINAL dark;
  pre-countdown with a live feed -> alarm annunciated (F3 red-first case);
  lamps role=img with state names; first committed frame carries the T+ stamp
  (SSR-rendered pin, Red-on-revert for the lazy epoch initializer); alarm log
  focusable and polite; identity-diffed announcements; "BUG-2" pins the stale
  announcer as-is; ACK-next ordering; master-alarm ack order; Ctrl+Alt+A inert
  in form fields; double-press guard; per-mount tone tokens.
- Cross-refs: MasterAlarmPanel; stubs twinStore alarm channel, mccTones,
  useMissionClock; rAF stubbed to microtask.
- Observations: none beyond the pinned BUG-2.

### src/web/src/components/mcc/alarmLogic.test.ts (271 lines) [tracked]
- Purpose: pure alarm-state suite — severity helpers (incl. out-of-union
  K3-14), computePanelState transitions, ack ordering, display sort, T+ clock
  (non-finite -> T+--:--:--), sticky/released epoch.
- Cross-refs: alarmLogic.
- Observations: none.

### src/web/src/components/mcc/alarmAnnounce.test.ts (204 lines) [tracked]
- Purpose: announcement decision table — raise batches (assertive iff red),
  silent first render, return-to-nominal, clean->active edge, FLASH
  escalation, out-of-union severity never speaks "undefined".
- Cross-refs: alarmAnnounce, alarmLogic.
- Observations: none.

### src/web/src/components/mcc/alarmHistory.test.ts (256 lines) [tracked]
- Purpose: timeline merge suite — merge basics, sorting with missing
  timestamps last, duplicate ids, re-raise (incl. re-ack K3-16), clear-before-
  ack ordering, filters, epoch and honest '—' formatting.
- Cross-refs: alarmHistory.
- Observations: none.

### src/web/src/components/mcc/AlarmHistoryModal.test.tsx (221 lines) [tracked]
- Purpose: the history modal's keyboard scroll region (K3R-51) and Escape
  ownership (a buried instance must not eat the AAR's Escape).
- Cross-refs: AlarmHistoryModal, ModalLayer, modalStore; hoisted twinStore
  alarm double.
- Observations: none.

### src/web/src/components/mcc/LaunchSequencer.test.tsx (601 lines) [tracked]
- Purpose: the sequencer component contract — BLOCKER-1 (full+compact share one
  clock; compact never actuates), singleton hold coordinator, AUTO HOLD
  discharge, MAJOR-3 deferred phase handoff, KEEP HOLD latch, RESET, a11y
  pins, W54-M6 correlation wiring, K3-31 production overlap, K3-32 remount
  convergence.
- Cross-refs: LaunchSequencer, launchSequence, pollSequencer,
  launchGoNoGoCorrelation, DEFAULT_POLL_CONSOLES.
- Observations: none.

### src/web/src/components/mcc/launchSequence.test.ts (318 lines) [tracked]
- Purpose: pure sequencer suite — timeline invariants, status windows,
  countdown controller, K3-33 non-finite guard, formatOffsetLabel TLO,
  PHASE_CROSSINGS integrity, holdCoordinator.
- Cross-refs: launchSequence.
- Observations: none.

### src/web/src/components/mcc/launchGoNoGoCorrelation.test.ts (243 lines) [tracked]
- Purpose: production-roster correlation pins — 4 cueable rows, 8 disjoint
  owners, gating rules, DONE exclusion, ACTIVE/HOLDABLE inclusivity,
  case-insensitive matching, purity, ordering.
- Cross-refs: launchGoNoGoCorrelation, defaultPollConsoles, launchSequence.
- Observations: none.

### src/web/src/components/mcc/GoNoGoPoll.test.tsx (899 lines) [tracked]
- Purpose: poll console behaviour — pinned seeded script literals, roster
  invariants, rehearsal disclosure, lifecycle, manual override, abort,
  onRoundComplete exactly-once (incl. reset reuse, BUG-1/BUG-2), shared store
  across panels, a11y.
- Cross-refs: GoNoGoPoll, pollSequencer, consolePositions.
- Observations: none.

### src/web/src/components/mcc/defaultPollConsoles.test.ts (74 lines) [tracked]
- Purpose: roster derivation pins — seat per console, lower-cased ids, verbatim
  callsign/role, unique ids, FLIGHT/TTC presence, stable identity.
- Cross-refs: defaultPollConsoles, consolePositions.
- Observations: none.

### src/web/src/components/mcc/WindowFrame.test.tsx (691 lines) [tracked]
- Purpose: the window chrome contract — root geometry/z/active state, action
  controls through windowManager (spied AND real singleton), drag/snap/clamp,
  BUG-D34-1 pointercancel restore, unmount restore, eight keyboard resize
  handles, double-click maximize/un-snap, SPLIT flyout (incl. Tab trap and
  per-window state).
- Cross-refs: WindowFrame, windowManager; panelRegistry stubbed.
- Observations: none.

### src/web/src/components/mcc/WindowManagerShell.test.ts (178 lines) [tracked]
- Purpose: keyboardTargetId resolution order (D-40) — store focus first, DOM
  ancestor second, topmost last; windowIdFromNode.
- Cross-refs: keyboardFocusTarget, windowManager.
- Observations: none.

### src/web/src/components/mcc/WindowManagerShell.focus.test.tsx (268 lines) [tracked]
- Purpose: the shell's focusin wiring (Tab into a background window retargets
  Ctrl+Alt bindings without restacking), D-48 ticker mount guard, F6/R-HK-4
  hotkey exclusion from selects vs buttons, flyout Tab/Escape focus.
- Cross-refs: WindowManagerShell; frame and registry stubbed; ResizeObserver
  stub.
- Observations: none.

### src/web/src/components/mcc/WindowManagerShell.chrome.test.tsx (357 lines) [tracked]
- Purpose: chrome contract — K3-68 MOVE popover anchor re-measure, K3-30
  zero-focusable HELP flyout claims Tab, K3-40 DEV-only keydown marker, K3-29
  cross-position desk isolation, plus W59 canvas measurement + debounced save
  (m5 flush, single-write burst).
- Cross-refs: WindowManagerShell.
- Observations: none.

### src/web/src/components/mcc/windowUiMath.test.ts (520 lines) [tracked]
- Purpose: the pure window math + keymap + predicate suite.
- Contracts/invariants: drag/resize/clamp geometry exact values; z-order;
  dragMoved threshold; dbl-click decision; cycleTileIndex integer coercion;
  keymapFor full/ unbound matrices, HELP/SNAP agreement, 12 distinct bindings;
  snapOverlayRect === real applySnap commit across viewports; the two
  keystroke-exclusion predicates and the R-HK-4 split.
- Cross-refs: windowUiMath, windowManager (applySnap), flyoutFocus indirectly.
- Observations: none.

### src/web/src/components/mcc/flyoutFocus.test.ts (245 lines) [tracked]
- Purpose: the shared flyout Tab trap — DOM-order focusables, disabled
  exclusion, the inert `[tabindex]` clause for native buttons (documented
  characterization), wrapping forward/back, outside-focus entry, zero-
  focusable null, single-item trapping, focus on a disabled/outside node.
- Cross-refs: flyoutFocus.
- Observations: none.

### src/web/src/components/mcc/MccWorkspace.test.tsx (407 lines) [tracked]
- Purpose: the workspace shell's own decisions — tab bar roster/selection,
  aria-controls, arrow-key tablist with wrap, registry handoff, BUG-COLD-TWIN,
  track memo 10 s bucket, docked/floating toggle persistence and aria-controls
  withholding, crew overlay, heading.
- Cross-refs: MccWorkspace; heavy children stubbed.
- Observations: none.

### src/web/src/components/mcc/mccWorkspaceAria.test.tsx (210 lines) [tracked]
- Purpose: the tab<->tabpanel a11y relation — aria-labelledby resolves to
  exactly one tab, per-tab aria-controls targets the live panel, hidden flags,
  unique #mcc-console-<id>, ids retained alongside data-testid.
- Cross-refs: MccWorkspace, ConsoleLayout stub, panelRegistry.
- Observations: none.

### src/web/src/components/mcc/ConsoleLayout.test.tsx (963 lines) [tracked]
- Purpose: the docked console render contract — position resolution, roster->
  tiles order for all six consoles, strip banks from 1 Hz history (channel
  order, per-channel samples, honest NO DATA / mixed banks, K3R-49 distinct
  region names), MCC F4 single-sampler structural pin, clock tiles, map tile
  F1 altitude raw + Kp overlay, space-weather mount/close, lazy dashboard/
  checklist wiring to twinStore.
- Cross-refs: ConsoleLayout, consolePositions, recordingStore; all heavy
  children stubbed.
- Observations: the F4 structural case `?raw`-imports ConsoleLayout.tsx to
  forbid a local samplesForChannel definition — a legitimate source scan with a
  positive half.

### src/web/src/components/mcc/ConsoleLayoutAltitude.test.tsx (193 lines) [tracked]
- Purpose: F1 by execution — the arithmetic proof that `|| 550` fabricates
  passes from a NaN altitude, the shipped `??` form yields none, the wall's own
  guard states its nominal orbit, and a measured altitude passes through.
- Cross-refs: ConsoleLayout via groundWallMath/passLut/mccTrack; GroundTrackWall
  real.
- Observations: the file admits the inline `||` case can only pin passLut
  geometry, not the call site — the call-site guards live in ConsoleLayout.test
  and panelSampling.test; clearly stated.

### src/web/src/components/mcc/mccReactHygiene.test.tsx (651 lines) [tracked]
- Purpose: the React-correctness SOURCE SCAN suite (F1-F8 + MCC motion
  annunciators), with anti-vacuity self-tests throughout.
- Contracts/invariants: no `state.altitudeKm || 550` at any altitude-forwarding
  site; `.spacecraftModel?.id` guarded in MissionTimeline/VideoWall/
  ConsoleLayout; no index-keyed panels (identity + collision suffix present);
  the MOVE popover state carries no unread anchor (moveMenuAnchorRef is the
  owner); VideoWall has no dead constant memo and docks SubsystemStrip; the
  StackedStripPanel header derives its lap from channels ('Mixed sweep
  durations'); VoiceLoop has no `callsigns ?? []`; both strip panels source
  the readout threshold from STRIP_DECIMAL_DROP_ABS; no `animate-pulse` in the
  five annunciator files and any other pulse has motion-reduce opt-out.
- Cross-refs: reads mcc sources via `import.meta.glob ?raw`; DEFAULT_LOOP_CHANNELS.
- Observations: the comment-stripping keeps trailing comments scannable (bias
  toward reporting) — documented. The suite's own F2 comment says ConsoleLayout
  and VideoWall "carry the same unguarded read (pinned by ... F2 scan)" but the
  assertion expects the GUARDED form (`src.includes('state.spacecraftModel?.id')`)
  — the prose is describing history, the assertion the fixed state; slightly
  confusing wording, not a defect.

### src/web/src/components/mcc/panelSampling.test.ts (637 lines) [tracked]
- Purpose: the D-39-class suite — healthy snapshot produces live data through
  every sampler, the registry factories feed the pure samplers unmodified, a
  frozen/absent source yields documented no-data, G3 recording renders through
  the floating path, lazy contract unchanged.
- Cross-refs: panelSampling, panelRegistry, recordingStore; heavy components
  stubbed, panelSampling never mocked.
- Observations: none.

### src/web/src/components/mcc/consolePositions.test.ts (266 lines) [tracked]
- Purpose: roster/catalog invariants + the W54-M8 identity-key runtime guard
  (frozen table, rejects untrusted/prototype keys, null reverse lookup).
- Cross-refs: consolePositions, seatOccupancy.
- Observations: none.

### src/web/src/components/mcc/seatOccupancy.test.ts (571 lines) [tracked]
- Purpose: seating rules (canonical order, instructor pin, observer tail, isMe,
  overflow, determinism, no mutation, displayName fallback, initials incl.
  particles), handover machine, findDoubleSeated, and the W59 duplicate-roster
  dedupe cases.
- Cross-refs: seatOccupancy, consolePositions.
- Observations: none.

### src/web/src/components/mcc/MissionTimeline.test.ts (633 lines) [tracked]
- Purpose: pure seek/REV/axis suite — nearestHistoryIndex binary search,
  seekTargetFromClick never-fake-seek, xToTime/formatMetClock, buildRevSegments,
  the A03 axis-unification helpers, laneY failure mode, padded tick labels,
  extendTimeline composition, signedNow/autoWindow/selectLanes/visibleSegments,
  seekFlashText, and the NEW-TLM-SEEK0 guard pins.
- Cross-refs: timelineMath.
- Observations: the header CLAIMS this is a component suite ("render-tests
  nothing" wording outdated) — MissionTimeline.component.test.tsx exists
  precisely because this file never imports the component; the two files
  together are coherent, but this one's header is now misleading history.

### src/web/src/components/mcc/MissionTimeline.component.test.tsx (237 lines) [tracked]
- Purpose: the actual component mount contract — F2 cold-twin regression,
  warm-twin control, ResizeObserver register/disconnect + survival without
  one, seek-flash timer cleared on unmount.
- Cross-refs: MissionTimeline; twin hooks/clock/launchSequence stubbed with an
  identity-stable hold snapshot.
- Observations: none.

### src/web/src/components/mcc/timelineMath.test.ts (836 lines) [tracked]
- Purpose: the pure timeline math suite — parseCampaignAt (K3-51 range checks,
  W68 non-string totality, end-to-end strip consequence), buildTimeline
  mapping/campaign/live passes/empty, W69 container+entry tolerance uniformity
  across builders, timeToX/laneY/tickMarks/formatTickLabel, buildHoldMarkers
  (C08, K3-48 abbreviation), TICK_STEPS/MAX_TICKS, LANE_COLOR/LANE_EMPTY
  declared-token pins, NEW-TLM-SEEK0 guards.
- Cross-refs: timelineMath, launchSequence, pslv-c59.json.
- Observations: none.

### src/web/src/components/mcc/GroundTrackWall.test.tsx (232 lines) [tracked]
- Purpose: A06 sub-satellite marker containment, 0..360 track acceptance,
  the wall's altitude header contract (F1 wall half), GT-03 terminator clock
  injection, minimum typography.
- Cross-refs: GroundTrackWall, subSatPoint, groundWallMath; renderToStaticMarkup.
- Observations: none.

### src/web/src/components/mcc/groundWallMath.test.ts (615 lines) [tracked]
- Purpose: projection corners/linearity, footprint geometry (~23 deg at 550 km),
  antimeridian splitting incl. A06 T5 normalisation, LUT formatting,
  coastline budget, Kp banding/tint/effective-band/overlay, terminator/
  projection math, K3-25/K3-38 guards.
- Cross-refs: groundWallMath, mccCoastlines, passLut.
- Observations: none.

### src/web/src/components/mcc/PassLutTable.test.tsx (612 lines) [tracked]
- Purpose: the LUT render contract — shell/header tracks, empty faces (GT-07),
  row ordering/filtering/formatting (incl. GT-04 duration column), status rails
  and NOW marker (K3-35/GT-11), station labels, table semantics + GT-09
  dead-seam `?raw` guard, end-to-end computePasses, non-finite peak elevation
  dashes.
- Cross-refs: PassLutTable, groundStations, passLut.
- Observations: none.

### src/web/src/components/mcc/StripChart.test.tsx (352 lines) [tracked]
- Purpose: the strip chart's readout contract (decimal-drop, dashes for
  non-finite/empty, zero stays 0.0, Infinity dashes, negative rendered,
  REDLINE naming), readout state classes + aria-live=off, and the real draw
  loop via a recording 2d context (paper blit/cache hit, trace clipping, erase
  gap + head, NaN gap vertex, single/empty samples, non-positive window).
- Cross-refs: StripChart, stripMath, StripPaperCache.
- Observations: none.

### src/web/src/components/mcc/StackedStripPanel.test.tsx (334 lines) [tracked]
- Purpose: the panel layout contract — labelled region, header channel/lap
  figures (incl. MIXED), per-channel props forwarding, override semantics,
  empty state, independence, module surface.
- Cross-refs: StackedStripPanel; StripChart stubbed.
- Observations: the BUG-1 test now pins the RESOLVED MIXED contract —
  consistent with StackedStripPanel.tsx, but contradicts the stale dead
  stackedStripPanelLogic.ts wording.

### src/web/src/components/mcc/stripMath.test.ts (328 lines) [tracked]
- Purpose: geometry/scale edges for the strip math (timeToX, wrapTimeToX,
  sampleToY incl. K3-45 NaN, limit bands, cursor, gap segments NIT-13,
  advanceSweepClock MAJOR-1, downsample, window selection, redline, D-48
  head-advance discriminator).
- Cross-refs: stripMath.
- Observations: covers nextSweepCursor even though no shipped component
  imports it (see stripMath observation).

### src/web/src/components/mcc/stripPaperCache.test.ts (191 lines) [tracked]
- Purpose: key completeness (every painted input changes the key; zero limit
  vs absent; null vs 0 nominal; rounded sizes), hit/miss identity, bounded
  eviction with recency refresh on get, reset.
- Cross-refs: stripPaperCache.
- Observations: none.

### src/web/src/components/mcc/stripChartLapBreak.test.ts (85 lines) [tracked]
- Purpose: exhaustive equivalence of shouldLiftPen vs the pre-fix pixel
  decision across offset pairs/widths, wrap case, non-finite inputs, and the
  1 Hz production cadence.
- Cross-refs: stripChartWrapBreak, stripMath.
- Observations: imports from './stripChartWrapBreak' directly — the module
  header's claim that the spec imports from './StripChart' is stale.

### src/web/src/components/mcc/ownedSweepClock.test.ts (169 lines) [tracked]
- Purpose: the D-41 ownership rule and its composed behaviour with
  advanceSweepClock (re-pin from a new channel's OWN oldest sample; epoch
  never creeps within a slide; restart vs jitter; empty feed).
- Cross-refs: ownedSweepClock, stripMath.
- Observations: none.

### src/web/src/components/mcc/TrendRecorder.test.tsx (1012 lines) [tracked]
- Purpose: the trend panel's honest-reading contract — non-finite dashes,
  empty NO HISTORY, primary = last selection, ×norm badges only on secondary,
  the 4-trace cap toast, window buttons, REC/STBY honesty, and the rAF loop
  (start/reschedule, visibility gate, teardown, zero-paint gating, legacy
  fallback, headless no-context).
- Cross-refs: TrendRecorder; useTrendRecorder and toast mocked; rAF/IO stubs.
- Observations: none.

### src/web/src/components/mcc/TrendRecorderPanel.test.tsx (175 lines) [tracked]
- Purpose: the panel-level rounding rule (K3R-37), stats group grammar
  (K3R-38), and the W59 legend/version dependency pin.
- Cross-refs: TrendRecorder; useTrendRecorder mocked identity-stable.
- Observations: none.

### src/web/src/components/mcc/trendRecorder.test.ts (379 lines) [tracked]
- Purpose: the recorder STORE suite — TrendRing wrap/eviction/mutation safety,
  stats (window edges, non-positive window), in-place ingest, dedupe wiring,
  version bumps, reset, rewind/clear-snapshot restart, noteMissionReset,
  mode notifications, attach/detach.
- Cross-refs: state/trendRecorder (the store, outside this slice) — imported
  as '../../state/trendRecorder'.
- Observations: the file lives in components/mcc but imports NOTHING from the
  mcc folder; it is really a state-store spec colocated here.

### src/web/src/components/mcc/teletypeLog.test.ts (273 lines) [tracked]
- Purpose: TTY formatting suite — formatTPlus/TELETYPE clock, HK/event lines,
  ring eviction, buildFeed raise/clear ordering (K3-46, ghost CLEAR), signature
  dedupe.
- Cross-refs: teletypeLog.
- Observations: none.

### src/web/src/components/mcc/ttyExport.test.ts (265 lines) [tracked]
- Purpose: the pure PDF half — wrap, pagination, filename/header,
  hardcopyStampMs D-08 bridging, renderHardcopy against a recording fake doc.
- Cross-refs: ttyExport.
- Observations: none.

### src/web/src/components/mcc/TeletypeWindow.test.tsx (387 lines) [tracked]
- Purpose: the hardcopy window's real mount contract — the W59-A dead-buffer
  regression (HK line prints), empty state, keyboard scroll, 1 Hz dedupe,
  CLEAR + PRINT re-disable, alarm RAISE/CLEAR once, PAUSE/resume backlog, PDF
  fidelity, empty-roll refusal, failure/success re-enable.
- Cross-refs: TeletypeWindow; twinStore/ttyExport/toast mocked; rAF
  microtask stub.
- Observations: none.

### src/web/src/components/mcc/VoiceLoop.test.tsx (566 lines) [tracked]
- Purpose: the voice-loop component suite — transcript search behaviour, K3R-41
  finite-stamp guard against corrupt clocks (split into the pure-core guard and
  the W67 store-refusal contract), and the K3R-40 channel radiogroup keyboard
  pattern.
- Cross-refs: VoiceLoop, missionClock pure core, voiceSession; useMissionClock
  module-boundary mock that delegates unless a case installs a view.
- Observations: the exhaustive W68 comment block (lines ~188-237) is long but
  precisely documents why the store path can no longer produce non-finite
  clocks — a model of false-green repair.

### src/web/src/components/mcc/voiceLoopLogic.test.ts (518 lines) [tracked]
- Purpose: the pure voice core suite — callscript wiring, callout scheduling,
  PTT machine incl. NEW-VLL-2 non-finite holds, transcript bookkeeping/filter/
  stamp, loopback gain, splitCalloutRelease, voiceSession singleton, NEW-VLL-1
  non-finite clock holds.
- Cross-refs: voiceLoopLogic, launchSequence.
- Observations: none.

### src/web/src/components/mcc/VideoWall.test.tsx (387 lines) [tracked]
- Purpose: wall structure, 8 s focus rotation (exactly one ring, unmount
  leak), reduced-motion + pause control, SubsystemStrip tile, Kp forwarding
  (W3), clock hero.
- Cross-refs: VideoWall; tiles stubbed.
- Observations: none.

### src/web/src/components/mcc/SubsystemStrip.test.tsx (161 lines) [tracked]
- Purpose: legibility (W2 type sizes) and honest roll-up (W7 PARTIAL state)
  with stubbed resolver/catalog.
- Cross-refs: SubsystemStrip, data/subsystems.
- Observations: none.

### src/web/src/components/mcc/SubsystemStrip.recording.test.tsx (157 lines) [tracked]
- Purpose: R-TR-2 — with a recording loaded, the wall grades the RECORDED value
  at the playhead through the real resolver seam, falls to NO DATA where the
  recording has no sample, and re-grades on seek (clock revision is a memo
  input).
- Cross-refs: SubsystemStrip, recordingStore, telemetryRecording, channelResolver
  (ALL real except the twin slice).
- Observations: none.

### src/web/src/components/mcc/missionClockFormat.test.ts (95 lines) [tracked]
- Purpose: the width-correct invalid placeholder (NEW-MCF-1), finite contract
  unchanged, and the CSV export's deliberate shorter shape (NEW-TCLK-1).
- Cross-refs: missionClockFormat, services/telemetryExport.
- Observations: none.

## components/3d/ (74 files: 63 tracked + 11 untracked)

### src/web/src/components/3d/README.md (287 lines) [tracked]
- Purpose: folder charter — architecture split (Q-01), W104 glTF node-name contract, PERF-03 asset budget (283 KB shipped GLB vs 300 KiB CI cap), tier-2 VRAM pinning, NaN-safety rationale.
- Contracts/invariants: W104 node names drive SatelliteModelGLTF lookups; the four copies of the node list must agree (scene-contract-worker charter); tier 2 = full IBL/normal maps only.
- Cross-refs: satellite-gltf pipeline, `src/web/scripts/export-satellite-lod1-glb.mjs`, asset-release gates.
- Observations: prose cites specific byte counts that drift with each asset rebuild — DOC-01 class; no runtime effect.

### src/web/src/components/3d/viewer.css (150 lines) [untracked]
- Purpose: layout/styling for `.od-imaging*` classes used only by Satellite3DViewerR3F (plate, canvas, toolbar, popover, summary).
- Contracts/invariants: `.od-imaging-canvas` establishes the sized box the R3F Canvas fills; popover positioning for the Camera keys & XR `<details>`.
- Cross-refs: Satellite3DViewerR3F.tsx class names.
- Observations: untracked — not yet committed; if the branch is ever shared without it the viewer loses its layout.

### src/web/src/components/3d/CommandEchoLayer.tsx (118 lines) [tracked]
- Purpose: flashes a mint pulse on the satellite when a confirmed-OK telecommand is uplinked, driven by the `COMMAND_ECHO_EVENT` DOM event.
- Key exports/symbols: default memo component; MAX_ECHOS=4 pooled rings + one pointLight; `ECHO_LIGHT_PREWARM_INTENSITY`.
- Contracts/invariants: pool is `useMemo(() => createEchoPool(), [])`; one `<pointLight>` total; event handler touches only the pool, never React state; two-frame lit-shader prewarm (D-35); listener removed on unmount; pool disposed on unmount.
- Cross-refs: commandEchoPool.ts, mcc/commandConsoleLogic (event name + detail), satelliteModelFrameContract.test.ts, CommandEchoLayer.test.tsx.
- Observations: none.

### src/web/src/components/3d/FrameBudgetOverlay.tsx (193 lines) [tracked]
- Purpose: dev/perf overlay that measures frame times into a ring window and publishes p50/p95/max to `window.__orbitdeckPerf` and the external frameStatsStore.
- Key exports/symbols: FrameBudgetProbe (mounted in CanvasStage under ?perf=1), `FrameBudgetChip`; uses createFrameWindow.
- Contracts/invariants: frame body uses `windowRef.current.push` (never push+shift); sort scratch is a ref; publishes via `publishFrameStats`, never React state (D-34).
- Cross-refs: frameStatsStore.ts, frameStatsWindow.test.ts, satelliteModelFrameContract.test.ts, tests/e2e/perf.spec.ts.
- Observations: none.

### src/web/src/components/3d/GroundStationBeams.tsx (242 lines) [tracked]
- Purpose: draws uplink beams from ground stations to the satellite while the sub-satellite point is inside each station's horizon footprint.
- Key exports/symbols: `GroundStationBeams`; props stateRef, satelliteWorldPosRef, altitudeKm, quality; MOUNT CONTRACT documented in header (lines 11-29).
- Contracts/invariants: must sit inside the earthSpinRef group (earth-local frame); reads live stateRef imperatively; per-station inclusion via isSubPointInStationFootprint per frame; static 550 km fallback.
- Cross-refs: groundStationFootprint.ts, groundStationConeGeometry.ts, groundStations registry; groundStationFootprint.test.ts.
- Observations: none.

### src/web/src/components/3d/GroundStationCones.tsx (188 lines) [tracked]
- Purpose: draws one translucent horizon-footprint disc per ground station, lying flat on the spinning globe.
- Key exports/symbols: `GroundStationCones`; DSN indigo 0.22 vs other sky-blue 0.16; renderOrder 1; tier 1 halves segments (48→24).
- Contracts/invariants: static — zero useFrame; one shared CircleGeometry, disposed on unmount and on every rebuild; non-finite/non-positive altitude falls back to documented 550 km; guard below hooks; depthWrite false / DoubleSide.
- Cross-refs: groundStationConeGeometry.ts, tuning colors, GROUND_STATIONS; GroundStationCones.test.tsx.
- Observations: none.

### src/web/src/components/3d/GuidanceVectors.tsx (226 lines) [tracked]
- Purpose: draws sun / nadir / velocity guidance arrows plus always-visible X/Y/Z body axes on the satellite.
- Key exports/symbols: `GuidanceVectors`; six ArrowHelpers (3 guidance under `OrbitalVectors`, 3 under `BodyAxes`); showVectors toggles visibility only.
- Contracts/invariants: sun arrow = inverse of the model attitude via `sunArrowWorldToLocal`; fallback via `sunDirectionFromMissionTime` with a once-per-remount epoch; velocity scale via `velocityArrowScale`/`applyVelocityArrowPose` (NaN → min scale); zero per-frame allocation (scratch refs); all six helpers disposed on unmount; never aliases `sceneSunState.dir`.
- Cross-refs: guidanceVectorMath.ts, sceneSunState.ts, tuning.ts; GuidanceVectors.test.tsx, GuidanceVectorsSun.test.ts, satelliteModelFrameContract.test.ts.
- Observations: none.

### src/web/src/components/3d/neighbourhoodBackdrop.tsx (194 lines) [untracked]
- Purpose: THREE.Points renderer for the estimated CelesTrak neighbourhood
  (Eye-of-Horus-style pilot) — soft round points propagated off-thread,
  context scenery only, never twin data.
- Key exports/symbols: `NeighbourhoodBackdrop`; HIDDEN_POSITION=1e6; inline
  vertex/fragment ShaderMaterial (uSize/uPixelRatio, point size clamp 1–9,
  additive, depthWrite false, opacity 0.55).
- Contracts/invariants: mounts as sibling under the Earth group at
  EARTH_GROUP_POSITION (Points at origin, group carries offset — ECI is
  inertial, not earth-local); ECI→scene via the rig's axes
  (scene=(x,z,y)/kmPerUnit, earthFrameMath.applyBackdropTick); preallocated
  BACKDROP_MAX_OBJECTS buffer, frustumCulled=false; NaN triples hidden in JS
  at 1e6 (shader never discards — GLSL NaN comparisons are false); renders
  null unless loader reports `live`; fail-closed while GPU probe unresolved
  (tier ?? 0 — the old ?? 2 spawned fetch/worker on tier-0 rasterisers);
  loader effect keyed on boolean tier>0 crossing (1↔2 never restarts the
  machine); dt clamped ≤2.0 s in JS (background-tab return steps, never
  lurches); geometry/material disposed on unmount.
- Cross-refs: neighbourhoodBackdropLoader (ensure/subscribe/dispose),
  earthFrameMath.applyBackdropTick, tuning, viewerContexts.useQuality;
  pinned by neighbourhoodBackdrop.component.test.tsx,
  neighbourhoodBackdrop.test.ts.
- Observations: two eslint-disable exhaustive-deps sites (lines 161-163,
  183-185) deliberately exclude tier/snapshot.count — correct today, fragile
  if the tick handler's inputs change.

### src/web/src/components/3d/neighbourhoodBackdropBadge.tsx (16 lines) [untracked]
- Purpose: viewer-header badge (next to the render-quality line) announcing
  backdrop state honestly.
- Key exports/symbols: `NeighbourhoodBackdropBadge` (memo).
- Contracts/invariants: reads the loader store via useSyncExternalStore
  (BusIntegrityBadge pattern); renders NOTHING while off-by-flag (the
  default); otherwise renders the snapshot badge text — live states always
  carry "estimated backdrop — not twin truth".
- Cross-refs: neighbourhoodBackdropLoader (subscribeBackdrop,
  getBackdropSnapshot); badge strings pinned via backdropBadgeText in
  neighbourhoodBackdropLoader.test.ts.
- Observations: none.

### src/web/src/components/3d/OrbitalMotionRig.tsx (212 lines) [tracked]
- Purpose: positions the satellite group on its circular orbit — pinned at the origin in LVLH, sweeping ECI with inclination, publishing a world position every frame.
- Key exports/symbols: `OrbitalMotionRig`; props frameMode, orbitalPeriodMin, altitudeKm, inclinationDeg, timeCompression, worldPosRef, children.
- Contracts/invariants: phase accumulator bounded both directions and NaN-recovering; LVLH branch still publishes world position (W101/4.2) via memoised scratch; LVLH→ECI edge re-seeds phase from live sub-satellite point and skips the seed on non-finite telemetry; period via safeOrbitalPeriodSec, radius via orbitRadiusUnits, inclination finite-gated.
- Cross-refs: earthFrameMath.ts, orbitalMotionPhase.ts, tuning.ts, twinStore; OrbitalMotionRig.frame.test.tsx, earthFrameLoopContract.test.ts.
- Observations: none.

### src/web/src/components/3d/RealisticSpaceEnvironment.tsx (1023 lines) [tracked]
- Purpose: renders the Earth (albedo/roughness/night lights/clouds), atmosphere, starfield, sun light, orbit ring, and the earthSpinSync group the station cones/beams ride on.
- Key exports/symbols: default `RealisticSpaceEnvironment`; module-private `computeGlobeQuaternion`; frame writes `sceneSunState.dir`/`live`; globeQuatValidRef latch; solarDeclDegRef one-time declination; lonAnchorRef.
- Contracts/invariants: every direction routed through null-returning earthFrameMath helpers (no inline normalize); all three orientation targets (earth, clouds, spin-sync) written behind ONE latch; umbra via finite-clamped umbraCos and hoisted earthCenterTuple; `live` reset on unmount (D-32); ring tilt finite for any inclination; zero per-frame allocation.
- Cross-refs: earthFrameMath.ts, sceneSunState.ts, proceduralTextures (earth), tuning.ts; RealisticSpaceEnvironment.lvlhRoll.test.tsx, .ringTilt.test.tsx, earthFrameLoopContract.test.ts.
- Observations: none.

### src/web/src/components/3d/Satellite3DViewerR3F.tsx (1351 lines) [modified]
- Purpose: the single entry point of the 3D digital twin — header, toolbar (camera presets, LVLH/ECI, speed, follow, overlays, flyover, AR/VR), the R3F canvas, HUD strip, and the honest context-loss fallback.
- Key exports/symbols: `Satellite3DViewerR3F`; internal CanvasStage (memo), FollowCamRig (priority -2), FrameClampRig (animated ECI→LVLH re-clamp), CinematicRig (~20 s dolly + lens flare), AttitudeCompass, HotspotPins, RwStatusBar, BusIntegrityBadge, ViewerUnavailable, ViewerErrorBoundary; document-level keydown dispatch through viewerKeyAction; xrStore (createXRStore, offerSession/emulate off); POSE_RESTORE_MAX_FRAMES=8.
- Contracts/invariants: subscriptions split (orbit-static hook + live stateRef; HUD leaves self-subscribe); stable callbacks keep memoized CanvasStage from re-rendering; keyboard listener bound on document with typing-target guards; `?quality=`/localStorage tier override; XR gating via useXrGatedQuality; context loss ends XR session, restore bumps canvasGeneration to re-apply pose; CommandEchoLayer and GroundStationCones/Beams mounted inside the correct rigs (beams inside earthSpinRef group).
- Cross-refs: ViewerContext/ViewerContexts, OrbitalMotionRig, SatelliteModelGLTF/SatelliteModel, RealisticSpaceEnvironment, GroundStation*, CommandEchoLayer, viewerKeymap, tuning, qualityTiers, webxrManager, VoiceCommandExecutor (mcc), WorkspaceGrid (layout) mounts it.
- Observations: `controlsRef = useRef<any>(null)` (loose typing) at line ~833; Follow button has no aria-label beyond title (screen readers get "Follow" text only) line ~1175-1183.

### src/web/src/components/3d/SatelliteModel.tsx (1081 lines) [tracked]
- Purpose: procedural (non-GLB) spacecraft mesh assembly — bus, MLI, solar wings, radiators, reaction wheels, star trackers — animated entirely from live telemetry in one useFrame.
- Key exports/symbols: `SatelliteModel` (memo component); frame helpers imported from satelliteModelMath (applyAttitude, wheelSpinRadDelta, wrapAngle, advancePulsePhase, thermalNodeTempOrNull, computePanelEmissive, blinkIntensity, pulseIntensity).
- Contracts/invariants: zero per-frame allocation (no new THREE.*/clone/inline arrow closures in frame body); async gold-MLI texture `.catch()`ed so a texture failure degrades shading, never the app; thermal tint reads guarded temperatures (NaN never reaches the FLIR ramp); click targets call onSelect with component ids.
- Cross-refs: satelliteModelMath.ts, proceduralTextures.ts, tuning.ts, satellite frame contract + seam suites.
- Observations: none.

### src/web/src/components/3d/SatelliteModelGLTF.tsx (727 lines) [tracked]
- Purpose: the glTF-backed twin — loads the shipped satellite.glb via useGLTF, applies the same telemetry-driven animation (wheels, panels, thermal) and the LOD0/LOD1 swap.
- Key exports/symbols: `SatelliteModelGLTF`; prepared.rw1Mesh etc. from the W104 node contract; showLod0At/showLod1At LOD visibility helpers; applyWingPower.
- Contracts/invariants: zero per-frame allocation (showLod0At/showLod1At instead of allocating lodSwapDecision); one shared attitude chain via applyAttitude; material arrays iterated by for-loop not .map(); LOD agreement with satelliteGltfPipeline.
- Cross-refs: satelliteGltfPipeline.ts, satelliteModelMath.ts, README W104 contract; satelliteModelFrameContract.test.ts.
- Observations: none.

### src/web/src/components/3d/ViewerContext.tsx (17 lines) [tracked]
- Purpose: the GPU probe component mounted inside the Canvas — calls onProbe with GpuCapabilities once.
- Key exports/symbols: `GpuProbe`.
- Contracts/invariants: layout-effect probe keyed by a stable onProbe callback (Satellite3DViewerR3F's handleProbe); no rendering.
- Cross-refs: gpuCapabilities.ts, Satellite3DViewerR3F.
- Observations: none.

### src/web/src/components/3d/commandEchoPool.ts (119 lines) [tracked]
- Purpose: builds the fixed 4-ring + shared-geometry echo pool with the (1-p)^2 energy envelope, oldest-slot recycling and camera billboarding.
- Key exports/symbols: `createEchoPool`, `ECHO_COLOR` ('#34d399'), `ECHO_LIGHT_POSITION` ([0.4,0.5,0.6]); ECHO_LIFE_MS=1600, RING_OPACITY_START=0.9, scale envelope 0.35→2.0.
- Contracts/invariants: spawn anchors at the FIRST tick (startMs=-1); expiry exactly at 1600 ms; idle slot preferred over recycling; tick is pure in (nowMs, cameraQuat) and allocates no Vector3; dispose frees the one shared geometry; depthWrite false, renderOrder 10.
- Cross-refs: CommandEchoLayer.tsx; commandEchoPool.test.ts (source scan with MAX_SLICE_LINES anti-truncation bound).
- Observations: none.

### src/web/src/components/3d/csvToOmm.ts (226 lines) [untracked]
- Purpose: CelesTrak GP CSV → plain OMM adapter, split into its own module so
  the mapping (header drift, missing fields, object cap) is unit-testable
  without fetch/IndexedDB machinery.
- Key exports/symbols: `csvToOmm(csv, maxObjects?)` → CsvToOmmResult
  {elements, skippedMissing, skippedCap, totalRows};
  BACKDROP_MAX_OBJECTS=3500; BACKDROP_REQUIRED_FIELDS (the 11 fields
  satellite.js json2satrec reads); internal char-by-char parseCsvRows.
- Contracts/invariants: mapped BY HEADER NAME, never position (GP column
  order is not a contract); a row missing/empty/non-numeric in any required
  field is SKIPPED and counted, never defaulted (fabricated elements would
  propagate to fabricated positions); range gate on top (parseable EPOCH,
  MEAN_MOTION>0, 0≤ECCENTRICITY<1); quoted fields with embedded commas/
  newlines/doubled quotes handled (whole-payload parse, not line-split);
  first-N deterministic cap; empty/garbage input returns an empty result,
  never throws.
- Cross-refs: neighbourhoodBackdrop.worker.PlainOmmObject; consumed only by
  neighbourhoodBackdropLoader; pinned by csvToOmm.test.ts.
- Observations: header citations to satellite.js io.js:165-185 and the debris
  3500 ceiling (RealisticSpaceEnvironment.tsx:98) are external-line anchors
  that can drift on dependency upgrades.

### src/web/src/components/3d/earthFrameMath.ts (296 lines) [tracked]
- Purpose: the three-free per-frame geometry primitives the Earth layer runs — safe normalize, shortest-arc quaternion, rotate/multiply, umbra test, anchor key, NaN-safe radius/period.
- Key exports/symbols: safeNormalize, shortestArcQuaternion, rotateVectorByQuaternion, multiplyQuaternions, finiteTriple, tripleDot/tripleCross/tripleLength, earthFacingDir, sunDirFromSubsolar, isInEarthUmbra, orbitRadiusUnits, safeOrbitalPeriodSec, anchorKey.
- Contracts/invariants: degenerate/non-finite directions return null (never identity quaternion / zero vector); orbitRadiusUnits falls back to 550 km; safeOrbitalPeriodSec maps NaN→floor; anchorKey null for malformed ids/compression.
- Cross-refs: RealisticSpaceEnvironment.tsx, OrbitalMotionRig.tsx; earthFrameMath.test.ts compares every primitive against real three.js.
- Observations: none.

### src/web/src/components/3d/frameStatsStore.ts (208 lines) [tracked]
- Purpose: O(1) ring-buffer frame-time window + stats (p50/p95/max) + a small external store the perf chip subscribes to.
- Key exports/symbols: createFrameWindow, frameTimeQuantile, fpsFromP50, WINDOW_SIZE, publishFrameStats / subscribe + snapshot hooks.
- Contracts/invariants: non-finite deltas dropped; bad capacity degrades to 1; computeStats reuses caller scratch and one sort; fpsFromP50 maps 0/NaN/negative → 0 (JSON-safe).
- Cross-refs: FrameBudgetOverlay.tsx; frameStatsWindow.test.ts; tests/e2e/perf.spec.ts reads window.__orbitdeckPerf.
- Observations: none.

### src/web/src/components/3d/gpuCapabilities.ts (143 lines) [tracked]
- Purpose: single probe deciding software-rasteriser detection, IBL/normal-map support and maxTextureSize from a WebGL context.
- Key exports/symbols: getGpuCapabilities, `__resetGpuCapabilities`.
- Contracts/invariants: A16-M2 — a context-less probe is NEVER cached and warns once; real probes cached per module (one expensive read); software markers case-insensitive; maxTextureSize falls back to 2048 on throw/0/NaN; debug-extension fallback to VENDOR/RENDERER.
- Cross-refs: ViewerContext.tsx, qualityTiers.ts, viewerContexts (useGpu); gpuCapabilities.test.ts.
- Observations: none.

### src/web/src/components/3d/groundStationConeGeometry.ts (93 lines) [tracked]
- Purpose: the folder's single horizon law and lat/lon→scene conversion for cones, beams, and footprint tests.
- Key exports/symbols: horizonCentralAngleRad(h, Re?), footprintConeRadiusUnits(h, Re?, sceneR?), latLonToSceneVec3, DEFAULT_CONE_ALTITUDE_KM=550.
- Contracts/invariants: psi = acos(Re/(Re+max(0,h))) clamped to finite for NaN/±Infinity/−h; radius = psi·SCENE_EARTH_RADIUS with no second law; texture convention latLonToSceneVec3: lat0,lon0→+X, north→+Y, 90E→−Z (the 2026-09-21 90° fix).
- Cross-refs: GroundStationCones/Beams; groundStationFootprint.test.ts.
- Observations: none.

### src/web/src/components/3d/groundStationFootprint.ts (38 lines) [tracked]
- Purpose: the per-frame inclusion predicate — is the sub-satellite point inside a station's horizon disc?
- Key exports/symbols: `isSubPointInStationFootprint(stationUnit, latDeg, lonDeg, psiRad)`.
- Contracts/invariants: cos(angle) >= cos(psi) with no acos (valid because psi<=π/2 and cos decreasing); dot clamped to [-1,1]; NaN inputs → false, never true/throw.
- Cross-refs: GroundStationBeams.tsx; groundStationFootprint.test.ts (bisection boundary + naive-acos cross-check).
- Observations: none.

### src/web/src/components/3d/guidanceVectorMath.ts (138 lines) [tracked]
- Purpose: three-free maths for the guidance arrows — the D-32 sun inverse transform, mission-time fallback sun, and NaN-safe velocity arrow pose.
- Key exports/symbols: sunArrowWorldToLocal, sunDirectionFromMissionTime, velocityArrowScale, applyVelocityArrowPose.
- Contracts/invariants: sun inverse = quaternion inverse of the model Euler (NOT per-axis negation); fallback folds non-finite lon/time to (0,0); velocityArrowScale folds NaN/±Infinity/zero-ref to MIN; pose sets +Y with head ratios 0.35/0.18 of 2.0 and reuses caller scratch.
- Cross-refs: GuidanceVectors.tsx; GuidanceVectorsSun.test.ts.
- Observations: none.

### src/web/src/components/3d/neighbourhoodBackdrop.worker.ts (253 lines) [untracked]
- Purpose: backdrop propagation worker — the ONLY backdrop module importing
  satellite.js, via named imports so the library lands in the worker chunk
  alone; pure core exported so tests drive propagation without a Worker.
- Key exports/symbols: `PlainOmmObject`; BackdropWorkerRequest/Response;
  BACKDROP_TICK_MS=1000; `parseElements`, `propagateEpoch`,
  `validateBackdropRequest`.
- Contracts/invariants: protocol load/start/stop → ready/tick/error; tick
  carries one transferred Float32Array triple per LOADED record in load
  order (KM ECI/TEME; scene mapping is main-thread); failed/non-finite
  propagations emitted as NaN triples (main thread hides them — never a
  (0,0,0) fabrication at Earth centre); ready.skipped counts json2satrec
  rejects; tick nanCount counts per-frame failures.
- Cross-refs: csvToOmm.ts (PlainOmmObject producer); spawned by
  neighbourhoodBackdropLoader; core pinned in csvToOmm.test.ts.
- Observations: `gstime`/`eciToGeodetic` are imported and `void`ed unused
  (lines 43-44) to keep the spec's named-import surface explicit — deliberate
  dead references; a satellite.js export removal would fail the worker
  build, which is the pin working as intended but brittle by design.

### src/web/src/components/3d/neighbourhoodBackdropLoader.ts (838 lines) [untracked]
- Purpose: loader state machine + external store for the backdrop — gates,
  cache/fetch discipline, worker lifecycle; importing this module neither
  fetches nor spawns (lazy `ensureBackdrop()`).
- Key exports/symbols: BACKDROP_LABEL ("estimated backdrop — not twin
  truth"), BACKDROP_GROUP='active', BACKDROP_CACHE_TTL_MS=2h,
  BACKDROP_HALT_MS=15min, BACKDROP_STORAGE_KEY; BackdropSnapshot/Status/
  OffReason/CacheEntry/BackdropIdb + defaultBackdropIdb; isBackdropFlagOn /
  persistBackdropFlag; backdropBadgeText; subscribeBackdrop /
  subscribeBackdropTicks / getBackdropSnapshot / getBackdropElements;
  ensureBackdrop({tier}), disposeBackdrop.
- Contracts/invariants: runtime fetch ONLY (no committed snapshot/TLE/element
  file; sole persistence is runtime IndexedDB cache); default OFF — needs
  flag (?backdrop=1 or sticky localStorage token) AND tier>0, no fetch/spawn
  while either gate closed; ONE fetch per group per update, fresh (<2h)
  cache used without fetching; failure+stale cache → live BADGED stale;
  failure+no cache → off-error, zero fabricated points, NO retry loop; 5xx
  halt persisted in IDB meta ≥15 min across reloads; no Worker global =
  permanent off; worker crash terminates + latches OFF, never respawns;
  generation guard (dispose during fetch/idb.put never goes live); snapshot
  count from worker ready reply; zero-survivor sets never live/cached.
- Cross-refs: csvToOmm.ts, neighbourhoodBackdrop.worker.ts,
  neighbourhoodBackdrop.tsx/.Badge; pinned end-to-end (fake fetch/IDB/
  Worker) by neighbourhoodBackdropLoader.test.ts.
- Observations: `persistBackdropFlag` has no caller today (header-documented
  future-toggle API) — dead-ish surface until a toggle ships; live badge
  freshness tracks snapshot revision/ticks, not a clock timer (finding-7 pin).

### src/web/src/components/3d/orbitalMotionPhase.ts (44 lines) [tracked]
- Purpose: projects the live sub-satellite point onto the rig's circular-orbit phase for the LVLH→ECI edge.
- Key exports/symbols: `subSatellitePointToOrbitPhaseRad(latDeg, lonDeg, incDeg)`.
- Contracts/invariants: exact on the rig's Ω=0 ground track; result in (−π, π]; deterministic; NaN only for non-finite inputs (caller's isFinite guard does real work); longitude wraps.
- Cross-refs: OrbitalMotionRig.tsx; orbitalMotionPhase.test.ts.
- Observations: none.

### src/web/src/components/3d/proceduralTextures.ts (1181 lines) [tracked]
- Purpose: procedural PBR satellite/space materials — gold/silver MLI, solar cells, carbon fibre, normal maps, PMREM space IBL, sun glare/lens flare, Kapton brushed albedo (worker + sync fallback).
- Key exports/symbols: getGoldMLITexture, getSilverMLITexture, getSolarCellTexture, getCarbonFiberTexture, getMLINormalMap, getSpaceEnvironmentMap, disposeSpaceEnvironmentMap (D-33/D-?), getSunGlareTexture, getSunLensFlare, getKaptonBrushedAnisotropic (async, dimension-keyed, in-flight dedupe), getSolarCellAntiReflective, getAntireflectiveSolarGlassNormalMap, getAnisotropicNormalMap; re-exports Earth generators + thermal palette (Wave-52 facade).
- Contracts/invariants: K4-31 seeded mulberry32 gold-MLI noise (fixed seed, byte-stable); NEW-PTX-2 seeded 500-star starfield; PMREM cache WeakMap-keyed by RENDERER with ownership-guarded dispose; dimension-keyed cache keys for parameterised generators; NoColorSpace on all normal/data maps; worker path gated only on feature support (no COI requirement, T3D-3).
- Cross-refs: proceduralTextures.earth.ts, proceduralTexturesWorker.ts, thermalPalette.ts; proceduralTextures.test.ts, earthNoiseSeedParity.test.ts.
- Observations: none.

### src/web/src/components/3d/proceduralTextures.earth.ts (668 lines) [tracked]
- Purpose: Earth surface textures — roughness/specular-roughness maps, 1024×512 albedo from the shared COASTLINE_GROUPS registry, W105 color grade (worker/sync dual path), night lights, cloud map; owns the shared textureCache and the off-thread capability gate.
- Key exports/symbols: textureCache, disposeTextureCache, isOffThreadCanvasAvailable, getEarthRoughnessMap, getEarthSpecularRoughness, applyEarthGradeSync, getEarthTexture, getEarthNightLights, getEarthClouds.
- Contracts/invariants: albedo geography = the SAME COASTLINE_GROUPS the 2D map draws; grade uses sealed EARTH_NOISE_SEED 0x2545f491 byte-identical to the worker copy (earthNoiseSeedParity.test.ts); jsdom pixel-op probe skips both grade paths; NoColorSpace on data maps; ClampToEdge on V.
- Cross-refs: data/mccCoastlines.ts, proceduralTextures.worker.ts, proceduralTexturesWorker.ts; earthNoiseSeedParity.test.ts, proceduralTextures.test.ts.
- Observations: getEarthClouds still draws its polar wisps and convective cells from `Math.random()` (proceduralTextures.earth.ts:639-657) — the same non-determinism class K4-31/D-33 fixed everywhere else; the cloud texture re-rolls each cold load and has no worker/fallback parity to break, so it is cosmetic, but it is an inconsistency with the folder's stated determinism rule.

### src/web/src/components/3d/proceduralTextures.worker.ts (269 lines) [tracked]
- Purpose: the module worker body for the Kapton brushed albedo and the Earth albedo grade; posts ImageBitmap/ImageData back zero-copy.
- Key exports/symbols: handleEarthAlbedoGrade (exported for tests), message listener, paintBrushedStreaks, EARTH_NOISE_SEED 0x2545f491.
- Contracts/invariants: same actionable "OffscreenCanvas unavailable" message on BOTH handlers (W59); grade mirrors applyEarthGradeSync except the final composite step (see observation); listener try/catch turns any throw into `{ok:false,error}` so the client fails fast; transfer list selects bitmap vs graded buffer exactly.
- Cross-refs: proceduralTexturesWorker.ts, proceduralTextures.earth.ts; proceduralTexturesWorker.test.ts, proceduralTexturesWorkerHarness.test.ts, earthNoiseSeedParity.test.ts.
- Observations: the worker's grade path (step 3, proceduralTextures.worker.ts:214-225) composites the 2×2 noise tiles directly onto the SAME canvas that holds the graded image, while applyEarthGradeSync draws into a separate `graded` canvas then clearRect+drawImage back (proceduralTextures.earth.ts:270-286). Both claim to be byte-identical; the multiply over already-noised quadrants only differs where the destination is pre-filled, so the parity test (which compares the noise TILE bytes, not the composited output) cannot see any divergence. Claim in comment slightly stronger than what is tested.

### src/web/src/components/3d/proceduralTexturesWorker.ts (266 lines) [tracked]
- Purpose: main-thread client for the texture worker — worker lifecycle, in-flight map, 5 s watchdog, size-keyed promise cache, ImageBitmap tracking.
- Key exports/symbols: getKaptonBrushedAnisotropicInWorker, requestEarthAlbedoGrade, `__resetKaptonWorkerCache`; REQUEST_TIMEOUT_MS=5000.
- Contracts/invariants: a failed worker is torn down so a later call rebuilds it (Wave-52 1.1); a hung worker rejects into the caller's sync fallback (Wave-52 1.2); cache keyed `${w}x${h}` (K4-07); wrapBitmap never assigns read-only ImageBitmap width/height (A16-H1); bitmaps `.close()`d on reset.
- Cross-refs: proceduralTextures.ts, proceduralTextures.worker.ts; proceduralTexturesWorker tests.
- Observations: none.

### src/web/src/components/3d/qualityTiers.ts (150 lines) [tracked]
- Purpose: resolves the render quality tier (0 safe / 1 reduced / 2 full) from GPU caps or a user override, and applies XR gating.
- Key exports/symbols: resolveQualityTier, tierToQuality, qualityLabels, applyXrGating, ResolvedQuality.
- Contracts/invariants: software rasteriser → tier 0; `?quality=` / localStorage override honoured with honest source label; applyXrGating pins dpr and disables IBL/clouds inside a VR session while leaving the object reference-identical outside (handled by useXrGatedQuality).
- Cross-refs: gpuCapabilities.ts, viewerContexts.ts, Satellite3DViewerR3F; all tier-aware 3d components; viewerContexts.test.tsx.
- Observations: none.

### src/web/src/components/3d/satelliteGltfPipeline.ts (476 lines) [tracked]
- Purpose: pure pipeline for the glTF path — W104 node lookup/cloning prep, material arrays, LOD swap decision, LOD1 export naming.
- Key exports/symbols: GLTF_LOD_SWAP_DISTANCE=25, lodSwapDecision, showLod0At, showLod1At, prepareGltfScene and helpers.
- Contracts/invariants: showLod0At/showLod1At are the allocation-free frame-loop forms and must agree with lodSwapDecision at every distance (pinned in satelliteModelFrameContract.test.ts); NaN distance shows neither layer.
- Cross-refs: SatelliteModelGLTF.tsx, README W104 contract; satelliteModelFrameContract.test.ts.
- Observations: none.

### src/web/src/components/3d/satelliteModelMath.ts (453 lines) [tracked]
- Purpose: the shared, three-free frame maths both satellite model paths call — attitude conversion, wheel spin, ramps, panel emissive, pulses, thermal lookup.
- Key exports/symbols: isFiniteNumber, clamp01, safeAttitudeRad, applyAttitude, wheelSpinRadDelta, wrapAngle, rotorColorRampT, rotorEmissiveRampT, solarArrayYawRad, computePanelEmissive, advancePulsePhase, pulseIntensity, blinkIntensity, thermalNodeTempC, thermalNodeTempOrNull.
- Contracts/invariants: non-finite folds to level/cool/0 (never NaN, Infinity not pinned at red-line); attitude tuple order (pitch, yaw, roll) is the exact inverse the guidance arrows rely on; wrapAngle keeps accumulators small; thermalNodeTempOrNull nulls non-finite readings so the FLIR ramp never paints white-hot; the module imports NOTHING (no three, no siblings) — pinned by source scan.
- Cross-refs: SatelliteModel.tsx, SatelliteModelGLTF.tsx, GuidanceVectors; satelliteModelMath.test.ts.
- Observations: none.

### src/web/src/components/3d/sceneSunState.ts (34 lines) [tracked]
- Purpose: the SINGLETON the whole scene shares for the current sun direction — environment writes, guidance/fleet/viewer read.
- Key exports/symbols: `sceneSunState` = { dir: THREE.Vector3, live: boolean }.
- Contracts/invariants: dir is a unit vector seeded from shared sunGeometry helpers (solarDeclinationDeg + texUnitVector), never a second literal; live starts false; mutation in place so captured references see updates; not frozen.
- Cross-refs: RealisticSpaceEnvironment (writer), GuidanceVectors, ConstellationFleetView, Satellite3DViewerR3F cinematic flare; sceneSunState.test.ts, lvlhRoll.test.tsx D-32 block.
- Observations: none.

### src/web/src/components/3d/spatialSeatModel.ts (58 lines) [tracked]
- Purpose: display-only standpoint table for the four SRD room seats (host/instructor/trainee/observer) + allocation-free world projection.
- Key exports/symbols: SPATIAL_SEATS, seatStandpointFor, seatWorldPosition, isWithinVolume, SeatRole.
- Contracts/invariants: unknown/missing role falls back to observer (fail-closed); seatWorldPosition writes into caller tuple and returns it; positions inside the SRD volume envelope.
- Cross-refs: spatialSeatModel.test.ts; SRD/Unity viewpoint parity.
- Observations: none.

### src/web/src/components/3d/thermalPalette.ts (136 lines) [tracked]
- Purpose: the FLIR/ironbow thermal palette — six stops over [-20, 100] °C, interpolation, subsystem-state mapping.
- Key exports/symbols: getThermalColorInto (alloc-free), getThermalColor, getThermalColorFromString; THERMAL_STOPS.
- Contracts/invariants: NaN falls through to the WHITE-HOT (1,1,1) tail — the documented hazard the model guards exist for; -Infinity clamps black; +Infinity white; stops at 34/52/76 °C (NOT the old 35/60/85 prose); offline → '#666666' string; unknown state → nominal; nominal renders in the red zone (K4-39).
- Cross-refs: SatelliteModel/SatelliteModelGLTF, proceduralTextures facade re-export; thermalPalette.test.ts, satelliteModelMath.test.ts.
- Observations: none.

### src/web/src/components/3d/tuning.ts (295 lines) [tracked]
- Purpose: single source of scene constants — Earth radius, camera presets/keyframes, distance envelopes, compression options, velocity arrow envelope, ramp RPMs, colors.
- Key exports/symbols: EARTH_GROUP_POSITION, SCENE_EARTH_RADIUS, EARTH_RADIUS_KM, ORBITAL_PERIOD_FLOOR_S, CAMERA_PRESET_POSITIONS, CAMERA_CONTROLS, CAMERA_ECI_OVERVIEW_POSITION, ECI_MAX_DISTANCE, LVLH_MAX_DISTANCE, ORBIT_TIME_COMPRESSION_*, VELOCITY_REF_KMS/MIN/MAX, RW_RAMP_*, COLOR_NAVY_INDIGO, COLOR_SKY_BLUE, VECTOR_LEGEND, etc.
- Contracts/invariants: constants re-derived by tests rather than hard-coded (orbital rig geometry, arrow envelopes); preset vectors reused as cinematic keyframes.
- Cross-refs: essentially every 3d component and many suites.
- Observations: none.

### src/web/src/components/3d/viewerContexts.ts (89 lines) [tracked]
- Purpose: Fast-Refresh-safe home for the viewer's six context/hook exports (GpuContext, QualityContext, useGpu, useQuality, useQualityFeature, useXrGatedQuality).
- Key exports/symbols: the six above.
- Contracts/invariants: useGpu outside a provider degrades to the raw probe; useQuality degrades to null; useQualityFeature resolves per-field with `??` (never `||`); useXrGatedQuality returns the input by reference when XR is off and delegates to applyXrGating when on.
- Cross-refs: ViewerContext.tsx, gpuCapabilities.ts, qualityTiers.ts; viewerContexts.test.tsx.
- Observations: none.

### src/web/src/components/3d/viewerKeymap.ts (174 lines) [tracked]
- Purpose: the viewer's keyboard grammar — preset digits 1-4, toggles T/W/F/C, typing-target and modifier guards, and shading transition rules.
- Key exports/symbols: viewerKeyAction, isTypingTarget, shadingAfterAction, VIEWER_SHORTCUTS (8 entries), ViewerKeyEvent.
- Contracts/invariants: bare digits only (Ctrl/Cmd/Alt never claimed); INPUT/TEXTAREA/SELECT/contenteditable never claimed (case-insensitive); every advertised shortcut resolves; a preset drops wireframe but keeps thermal; overlays never stack; frame/cinematic leave shading alone.
- Cross-refs: Satellite3DViewerR3F.tsx keydown effect; viewerKeymap.test.ts, Satellite3DViewerR3F.keymap.test.tsx.
- Observations: none.

### src/web/src/components/3d/CommandEchoLayer.test.tsx (454 lines) [tracked]
- Purpose: drives the REAL CommandEchoLayer through the r3fHarness — pool bound, prewarm frames, event filtering, billboarding, disposal.
- Contracts/invariants: mount contract (1 frame cb, 4 rings, 1 pointLight idle at 0); D-35 prewarm exactly two frames (0.0001 → restored); 50 echoes bounded, no new geometry/material; malformed events ignored; rings billboard to a sentinel camera quaternion; decay to zero by 1600 ms; window listener add/remove balanced; pool geometry+materials disposed; remount builds a fresh pool.
- Cross-refs: CommandEchoLayer.tsx, commandEchoPool.ts, tests/helpers/r3fHarness, mcc/commandConsoleLogic COMMAND_ECHO_EVENT.
- Observations: the "default export is a memo-wrapped component" test (line 174-177) asserts only `el.type` truthiness — vacuous as written; memo-ness is not actually pinned.

### src/web/src/components/3d/GroundStationCones.test.tsx (519 lines) [tracked]
- Purpose: behavioural suite — one disc per station, shared CircleGeometry, horizon-law radius, radial orientation, role encoding, 550 km fallback, tier behaviour and disposal.
- Contracts/invariants: every invalid altitude collapses to ONE identical fallback radius; tier 1 segments 48→24; tier-0 render allocates nothing yet still runs the disposal effect (guard-below-hooks crash fix, measured against React 19 behaviour); altitude change disposes the superseded geometry; same-value rebuild does not churn; 20 changes leave no accumulation; centre vertex excluded from rim-radius assertions (CircleGeometry construction fact).
- Cross-refs: GroundStationCones.tsx, groundStationConeGeometry.ts, tuning colors, GROUND_STATIONS.
- Observations: the "20 altitude changes dispose 19 superseded geometries" test (line 480-501) does not actually assert that — it attaches dispose listeners AFTER replacement (`fired` is all zeros and is `void`ed at line 496); only the final `live === 0` is meaningful. Title overstates what is checked.

### src/web/src/components/3d/GuidanceVectors.test.tsx (723 lines) [tracked]
- Purpose: behavioural suite over a partially-mocked three module (recording ArrowHelper subclass) — six helpers, frame-loop posing, NaN guards, aliasing, disposal.
- Contracts/invariants: sun arrow = inverse of model Euler (re-apply == world sun); mission-time fallback depends on the clock; nadir body −Z / velocity body +Y at every attitude; velocity scale tracks and clamps; NaN velocity/attitude/longitude never poisons a quaternion (W59/W63 pins); zero-length published sun cannot NaN; no aliasing between arrows; showVectors is a visibility write not a remount; 6 disposed on unmount, throwing dispose absorbed; 200 frames construct nothing.
- Cross-refs: GuidanceVectors.tsx, guidanceVectorMath.ts, sceneSunState, tuning.
- Observations: none.

### src/web/src/components/3d/GuidanceVectorsSun.test.ts (305 lines) [tracked]
- Purpose: D-32/W59 pure-math pins for the sun transform, mission-time fallback, velocity scale/pose, plus a source contract that the component routes through the guarded maths.
- Contracts/invariants: true quaternion inverse beats the old per-axis negation (measured disagreement); fallback folds NaN lon/time to the nominal (0,0) vector; velocityArrowScale MIN on NaN/±Infinity/zero ref; pose proportions 0.35/0.18 of 2.0; inline `THREE.MathUtils.clamp(s.velocityKmS…)` absent from component source (anti-vacuity sentinel included).
- Cross-refs: guidanceVectorMath.ts, GuidanceVectors.tsx?raw, tuning.
- Observations: `advancePulsePhase` etc. untouched here; none.

### src/web/src/components/3d/OrbitalMotionRig.frame.test.tsx (787 lines) [tracked]
- Purpose: the folder's deepest behavioural suite — mounts the rig through the real reconciler (createSceneRoot) and drives real frames.
- Contracts/invariants: LVLH pins origin AND publishes world position through the same scratch; ECI step = delta·compression/period·2π on the orbit radius around EARTH_GROUP_POSITION; inclination reaches position (T3D-2); finite for NaN/negative/zero altitude and NaN/zero/sub-floor period; NaN/Infinity inclination gated; accumulator bounded ±900×, NaN compression does not move, remount recovers; LVLH→ECI re-seeds from live sub-satellite point (signed, within 2π) and skips on NaN telemetry; no re-seed without a mode edge; single mesh child; unmount detaches.
- Cross-refs: OrbitalMotionRig.tsx, r3fHostConfig, twinStore.overrideState, orbitalMotionPhase, tuning.
- Observations: none.

### src/web/src/components/3d/RealisticSpaceEnvironment.groundTrack.test.tsx (962 lines) [untracked]
- Purpose: behavioural pin for the ground-track TRAIL — the fading THREE.Line
  of past sub-satellite points beside the single live dot, mounted through
  the real reconciler with real frames and real geometry read-back.
- Contracts/invariants: sampled into skin-frame vertices every 10 s of
  mission time (world-frame sampling would fail unit-length×skin-radius);
  ring holds capacity and rewrites chronologically after wrap; cleared when
  the anchor re-arms on spacecraft-model swap (including on the NaN swap
  frame itself, before finite telemetry returns); NaN telemetry/longitude
  never poisons buffer, anchor or dot (anchor arms from first FINITE lon;
  dot re-places from new anchor latitude after finite-lon/NaN-lat swap);
  live sun seeded from the −93.7° anchor on first finite frame with
  CONTINUITY across swaps (no re-seed); mission-time-backwards clears.
- Cross-refs: RealisticSpaceEnvironment.tsx, tuning, utils/sunGeometry;
  same behavioural idiom as .lvlhRoll/.ringTilt suites.
- Observations: drei Stars and proceduralTextures are stubbed (host-config /
  jsdom-canvas limits) — trail geometry assertions are on the real Line.

### src/web/src/components/3d/RealisticSpaceEnvironment.lvlhRoll.test.tsx (278 lines) [tracked]
- Purpose: W60 behavioural pin that the LVLH globe roll correction is about world +Y (sub-satellite texture point lands on +Y) and the D-32 sceneSunState.live lifecycle across unmount/remount.
- Contracts/invariants: quaternion carries texUnitVector(lat,lon) onto +Y within 1e-3 at three sub-points; `live` turns true on first frame write, false on unmount, false again on remount until the new env writes.
- Cross-refs: RealisticSpaceEnvironment.tsx, sceneSunState, proceduralTextures (mocked), r3fHostConfig.
- Observations: none.

### src/web/src/components/3d/RealisticSpaceEnvironment.ringTilt.test.tsx (197 lines) [tracked]
- Purpose: W59-followup behavioural pin that the ECI orbit-ring tilt is finite for NaN/Infinity inclination and still real for finite ones.
- Contracts/invariants: NaN/Infinity → π/2 equatorial; 53° → π/2 − 53°; omitted inclination keeps legacy π/2.
- Cross-refs: RealisticSpaceEnvironment.tsx, r3fHostConfig, tuning.
- Observations: none.

### src/web/src/components/3d/Satellite3DViewerR3F.keymap.test.tsx (366 lines) [tracked]
- Purpose: proves the viewer actually BINDS its keydown listener and dispatches into state, via real DOM events against the harness-mounted toolbar.
- Contracts/invariants: T/t thermal toggle; W then T replaces (not stacks); F flips the frame label; digits in an input / Ctrl+digit not claimed; unbound keys no-op; 4 camera preset buttons, overlay/shading group, hotspot pins docked in the plate and removable; guidance legend only while vectors shown; AR/VR buttons disabled with "Unavailable in this browser" when probes fail.
- Cross-refs: Satellite3DViewerR3F.tsx, viewerKeymap, r3fHarness, drei/xr/webxrManager mocks, Canvas2D stub.
- Observations: none.

### src/web/src/components/3d/SatelliteModel.seam.test.tsx (184 lines) [tracked]
- Purpose: W60 real-reconciler mount of the procedural SatelliteModel — pins that cone/circle geometries are registered in r3fHostConfig and the async MLI texture rejection is contained.
- Contracts/invariants: commit does not throw "no geometry registered"; no `unhandledrejection` after the texture promise rejects; component stays mounted and can re-commit.
- Cross-refs: SatelliteModel.tsx, r3fHostConfig GEOMETRY_TYPES, proceduralTextures (partially mocked).
- Observations: none.

### src/web/src/components/3d/SatelliteModelGLTF.test.ts (501 lines) [untracked]
- Purpose: subpath-portable GLB URLs (vite base './') plus component-wiring
  pins for SatelliteModelGLTF's HEAD probes and useGLTF calls.
- Contracts/invariants: default BASE_URL='/' byte-identical to the old
  root-absolute URLs; under a subpath base no probe refetches a
  root-absolute /models/ URL; exported checkAssetAvailable sends HEAD and
  maps ok:false→unavailable with GLB_URL/GLB_LOD1_URL proven to be the actual
  fetch inputs (vi.stubEnv + resetModules per case); component probes both
  URLs, preloads both on success, calls useGLTF with the same URLs; hero
  ok:false swaps to the procedural tree; LOD1 ok:false never preloads or
  calls useGLTF for LOD1; pending LOD1 parse renders the procedural proxy as
  Suspense fallback (never a blank satellite at distance ≥25); failed LOD1
  load logs at warn, not info.
- Cross-refs: SatelliteModelGLTF.tsx, satelliteGltfPipeline.ts (showLod0At/
  showLod1At), r3fHarness/r3fHostConfig; drei useGLTF is a recording mock.
- Observations: header-stated unpinned remainder — the frame-loop LOD swap
  itself (pinned numerically in satelliteModelFrameContract.test.ts) and
  real drei loader/cache semantics; only the component's calls are pinned.

### src/web/src/components/3d/commandEchoPool.test.ts (359 lines) [tracked]
- Purpose: pool lifetime/cap/recycling pins plus the D-35 allocation contract via a brace-matched source slice with a 40-line plausibility bound.
- Contracts/invariants: slot arming at first tick (energy 1 at p=0); exact 1600 ms expiry; ≥3 simultaneous energies sum; oldest-slot recycling pinned by MESH IDENTITY (documented vacuity failures of two earlier shapes); idle-slot preference; tick pure and Vector3-free (spy on three is impossible — ESM non-configurable, so a source scan is the honest form); billboard angleTo < 1e-6; ECHO_COLOR/lPosition single-sourced; shared geometry.
- Cross-refs: commandEchoPool.ts?raw, CommandEchoLayer.
- Observations: `const ECHO_LIFE_MS = 1_600` is restated locally (line 38) rather than read from the module — if the pool's lifetime changed, the two "expiry" tests would fail for the right reason, but the constant is a second source of truth.

### src/web/src/components/3d/csvToOmm.test.ts (217 lines) [untracked]
- Purpose: header-by-name mapping, missing-field skip and object-cap pins for
  csvToOmm, plus the worker pure core (parseElements, validateBackdropRequest).
- Contracts/invariants: full row maps to typed OMM; permuted header maps
  identically; empty/non-numeric required fields and absent columns skip the
  row; quoted OBJECT_NAME with comma and with embedded newline survives;
  out-of-range elements (ECCENTRICITY ≥1/<0, MEAN_MOTION ≤0) and unparseable
  EPOCH skipped; cap is first-N deterministic; empty/garbage → empty result
  not a throw; parseElements skips NaN-propagating/out-of-range records
  (never emits them); validateBackdropRequest drops malformed payloads and
  accepts well-formed load/start/stop.
- Cross-refs: csvToOmm.ts, neighbourhoodBackdrop.worker.ts.
- Observations: all fixtures synthetic round-number rows — no catalogued
  element set is committed anywhere in this feature (header-stated honesty
  contract).

### src/web/src/components/3d/earthFrameLoopContract.test.ts (366 lines) [tracked]
- Purpose: the source contract for the rig/environment frame loops — allocation, NaN routing, latch wiring, once-only declination, anchor guard, umbra clamp.
- Contracts/invariants: rig frame contains no `new THREE.*` outside the two documented lazy-scratch sites (count pinned at 2), no clone, routes safeOrbitalPeriodSec/orbitRadiusUnits, accumulator recovery lines present, two getWorldPosition sites; env frame routes computeGlobeQuaternion + the globeQuatValidRef latch guarding all three orientation copies; no inline `.normalize()`; declination latched in a ref; lonFinite anchor guard; anchorKey sentinel 'invalid-anchor'; sun rig skipped when unusable; umbraCos clamped both ends; no literals/array re-boxing in the frame body.
- Cross-refs: OrbitalMotionRig.tsx?raw, RealisticSpaceEnvironment.tsx?raw, earthFrameMath.
- Observations: the LVLH roll axis VALUES are not pinned here — the comment at line 19 of lvlhRoll.test.tsx explains the source contract only pins variable names feeding multiplyQuaternions, so the +X-vs-+Y axis typo was invisible to this file (the behavioural suite is the real guard).

### src/web/src/components/3d/earthFrameMath.test.ts (322 lines) [tracked]
- Purpose: equivalence of every extracted primitive against real three.js + the four hazard classes + the clamps.
- Contracts/invariants: shortestArc matches setFromUnitVectors on 800 case pairs incl. antiparallel/near branches; zero vector → normalize (0,0,0) → identity (documented hazard); near-zero floor 1e-9; earthFacingDir null on centre/NaN; umbra true/false and finite umbraCos; safeOrbitalPeriodSec/orbitRadiusUnits fallbacks; anchorKey nulls.
- Cross-refs: earthFrameMath.ts.
- Observations: none.

### src/web/src/components/3d/earthNoiseSeedParity.test.ts (245 lines) [tracked]
- Purpose: executes BOTH copies of the Earth grade and requires byte-identical 128×128 noise tiles (the D-33 promise), plus grey-range/alpha and a Math.random call-count of zero.
- Contracts/invariants: worker and sync tiles deep-equal (65,536 bytes); stable across calls; every pixel R=G=B in 200..255 with alpha 255; not a constant fill; neither path touches Math.random (executable invariant).
- Cross-refs: proceduralTextures.worker.ts, proceduralTextures.earth.ts; ImageData/OffscreenCanvas stubs.
- Observations: none.

### src/web/src/components/3d/frameStatsWindow.test.ts (260 lines) [tracked]
- Purpose: W59 equivalence of the ring window with the pre-W59 three-sort composition, the O(1) discard scaling detector, and fpsFromP50 JSON honesty.
- Contracts/invariants: stats match naive composition across caps and wrap-around; eviction oldest; reset empties; scratch reused; non-finite deltas dropped; zero delta recorded and fps 0; bad capacity → 1-sample window; push cost flat in capacity with a companion "still discards" guard so a never-evicting ring cannot fake it; 0 ms → 0 fps because Infinity serialises to null (pinned explicitly).
- Cross-refs: frameStatsStore.ts.
- Observations: the scaling case is a timing test (min of 5 runs, ratio < 4). It is much better than the old wall-clock shape, but it remains the only timing-sensitive assertion in the folder; a pathological CI host is still theoretically able to flake it.

### src/web/src/components/3d/gpuCapabilities.test.ts (248 lines) [tracked]
- Purpose: software-rasteriser detection, case-insensitivity, warn-once, debug-extension fallbacks, and the A16-M2 cache contract.
- Contracts/invariants: all six documented markers degrade BOTH features; hardware reads maxTextureSize; context-less probe never cached and warns once per reset; real probe cached (extension read once); reset re-arms the warn; null-ish renderer treated as context-less.
- Cross-refs: gpuCapabilities.ts.
- Observations: none.

### src/web/src/components/3d/groundStationFootprint.test.ts (290 lines) [tracked]
- Purpose: pins the inclusion predicate, the single horizon law, the scene-radius law and the folder's one lat/lon conversion site.
- Contracts/invariants: psi monotonic 0→π/2, 0 for h≤0, finite for NaN/±Infinity; station in / antipode out for every registry station; bisection flip exactly at psi; no-acos fast path equals naive acos over a lat/lon grid at 4 altitudes (>1000 checks each); monotone in psi; zero-footprint exact-coincidence only; dot clamp tolerates 1+1e-15; NaN coords → false; texture convention 90° fix pinned.
- Cross-refs: groundStationFootprint.ts, groundStationConeGeometry.ts, GROUND_STATIONS, sunGeometry.
- Observations: none.

### src/web/src/components/3d/neighbourhoodBackdrop.component.test.tsx (152 lines) [untracked]
- Purpose: tier-gating pins for NeighbourhoodBackdrop (Findings 2 + 5 of the
  602adb fix) via the r3fHarness, with the loader module mocked.
- Contracts/invariants: quality unresolved (null) → loader NOT started
  (fail-closed; the old `?? 2` default spawned fetch/worker on software
  rasterisers before the probe landed); tier 0 → not started; tier 1 →
  started once; 1↔2 toggle does NOT dispose/re-run (effect depends on the
  boolean tier>0, not the raw tier); 0→2 crossing starts, 2→0
  unmount-crossing disposes; unmount while enabled disposes exactly once.
- Cross-refs: neighbourhoodBackdrop.tsx, neighbourhoodBackdropLoader
  (mocked ensure/dispose), viewerContexts QualityContext, r3fHarness.
- Observations: none.

### src/web/src/components/3d/neighbourhoodBackdrop.test.ts (61 lines) [untracked]
- Purpose: pure-helper pins for the component-side tick contract
  (applyBackdropTick) — the part verifiable without WebGL or a worker.
- Contracts/invariants: ECI km map to scene units on the rig axes
  (scene=(x, z, y)/kmPerUnit); NaN and partially-finite triples hidden far
  off-screen (1e6) — never (0,0,0), and a triple hides as a whole; mixed
  ticks place finite points and hide failed ones; huge and NaN dt both stay
  finite (JS clamp ≤2.0 s — no lurch, no NaN vertex).
- Cross-refs: earthFrameMath.applyBackdropTick, tuning constants.
- Observations: none.

### src/web/src/components/3d/neighbourhoodBackdropLoader.test.ts (877 lines) [untracked]
- Purpose: loader state-machine suite with fake fetch, fake IndexedDB and a
  fake Worker — the CelesTrak discipline contract end-to-end in miniature.
- Contracts/invariants: gates spawn/fetch nothing while flag or tier off;
  fresh cache (<2h) → live from cache, fetch NOT called; stale+ok → live
  from fetch, cache rewritten; 5xx → halt persisted ≥15 min and a reload
  inside the window refuses to fetch; fetch failure + stale cache → live
  BADGED stale; failure + no cache → off-error, zero points, no spawn;
  all-rows-skipped fetch → off, never live; worker crash latches OFF for the
  session (never respawn); generation guard — dispose during fetch/idb.get/
  idb.put never spawns or goes live, dispose while live resets to off;
  snapshot count is the worker ready reply's truth; zero-survivor sets are
  never cached/live and remount refetches; badge age/stale tag track the
  clock while live; worker-error races inside goLive pinned (pin1/pin2).
- Cross-refs: neighbourhoodBackdropLoader.ts, csvToOmm GP_CSV fixture,
  neighbourhoodBackdrop.worker PlainOmmObject.
- Observations: every test re-imports a fresh loader module (crash/ensured
  latches are module state with no production reset) — harness idiom, not a
  product defect.

### src/web/src/components/3d/orbitalMotionPhase.test.ts (199 lines) [tracked]
- Purpose: exactness of the sub-satellite→phase projection on the rig track, continuity at ±π, pole behaviour, finiteness/determinism, longitude wrap, inc=0 reduction.
- Contracts/invariants: recovers θ to 1e-9 for 5 inclinations × 10 thetas; continuous through π; only non-finite inputs produce NaN; -190 ≡ 170; negative inclination gives a bounded but genuinely different residual (documented non-oddness).
- Cross-refs: orbitalMotionPhase.ts.
- Observations: none.

### src/web/src/components/3d/proceduralTextures.test.ts (281 lines) [tracked]
- Purpose: K4-31 determinism of the gold-MLI albedo (byte-identical cold generations, zero Math.random draws inside the pixel loop) and NEW-PTX-2 determinism of the 500-star starfield.
- Contracts/invariants: two cold generations byte-identical with the noise genuinely present; Math.random spy scoped to getImageData→putImageData reports 0 (pre-fix measured 262,144); star sequence identical across generations and exactly 500 stars.
- Cross-refs: proceduralTextures.ts, textureCache.
- Observations: none.

### src/web/src/components/3d/proceduralTexturesWorker.test.ts (329 lines) [tracked]
- Purpose: executes handleEarthAlbedoGrade — capability-guard message parity, grade arithmetic against an independent reimplementation, clamp, multiply pass, and noise determinism.
- Contracts/invariants: same 'OffscreenCanvas unavailable' string on refusal and caller buffer untouched; grade matches spec within ±1 (clamped rounding), alpha untouched; in-place put back before the 2×2 multiply (4 drawImage); composite state restored; stubbing Math.random does not change graded pixels; non-128 destinations still build one 128 tile.
- Cross-refs: proceduralTextures.worker.ts.
- Observations: the "is deterministic — Math.random only feeds the NOISE tile" test (line 286-303) still describes the OLD behaviour: the noise tile is now seeded (mulberry32) and draws no Math.random at all. The assertions (stub → same output) still pass, but the comment is stale relative to the K4-31-followup fix.

### src/web/src/components/3d/proceduralTexturesWorkerHarness.test.ts (402 lines) [tracked]
- Purpose: drives the worker's message listener end-to-end through tests/helpers/workerHarness — both request types, unknown type, error containment, transfer lists, Kapton handler internals, seeded-noise pins.
- Contracts/invariants: bitmap/ImageData round-trips with exactly one transfer; grid/pin/streak op counts; alpha untouched; byte clamp; diagonal streak asymmetry; both capability errors exact; unknown type diagnostic; non-Error throw stringified ('boom'); two sequential requests independent; noise tile byte-stable and Math.random-free.
- Cross-refs: proceduralTextures.worker.ts, workerHarness.
- Observations: none.

### src/web/src/components/3d/r3fHostConfig.test.ts (95 lines) [tracked]
- Purpose: the test seam itself — real React reconciler over real three objects: refs, prop copying (no aliasing), hooks, unmount detach, geometry/material construction, updates, container parenting.
- Contracts/invariants: vector props are copied, not aliased; refs detach to null on unmount; rootObject children appear/disappear across mount/unmount.
- Cross-refs: tests/helpers/r3fHostConfig.
- Observations: none.

### src/web/src/components/3d/r3fHostConfigPlacement.test.tsx (100 lines) [tracked]
- Purpose: W60 placement coverage on a SECOND commit — appendChild/insertBefore/removal of conditional children, and `created` tracking.
- Contracts/invariants: appended child keeps scene order and parent; inserted child precedes its sibling; removed child disappears; `created` is populated exactly once per host instance (creation order is React's, not document order — asserted by presence+uniqueness).
- Cross-refs: tests/helpers/r3fHostConfig.
- Observations: none.

### src/web/src/components/3d/satelliteModelFrameContract.test.ts (459 lines) [tracked]
- Purpose: per-frame allocation + LOD-agreement source contracts for SatelliteModel, SatelliteModelGLTF, GuidanceVectors, CommandEchoLayer and FrameBudgetOverlay.
- Contracts/invariants: no new THREE/clone/inline arrow closures/map chains in any frame body (each with an anti-vacuity sentinel); GuidanceVectors scratch refs + explicit dispose effect; no Date.now() in the fallback frame branch and a `useMemo(() => Date.now(), [])` epoch exists; echo layer single point light, pool in useMemo, dispose effect, event handler never setState, prewarm marker; FrameBudget uses push not shift, sort scratch ref, publishes through the store; showLod0At/showLod1At agree with lodSwapDecision at and around the threshold (NaN neither); end-to-end proof that the guarded velocity scale keeps ArrowHelper line+cone matrixWorld NaN-free while the unguarded clamp poisons both.
- Cross-refs: 5 component sources via ?raw, satelliteGltfPipeline, tuning.
- Observations: none.

### src/web/src/components/3d/satelliteModelMath.test.ts (490 lines) [tracked]
- Purpose: pins the shared model maths numerically + a source contract that BOTH model paths route through it.
- Contracts/invariants: isFiniteNumber/clamp01 folds all non-finite to 0 (three's clamp returns NaN); safeAttitudeRad tuple order and level fallback proven to keep matrixWorld finite; wheelSpinRadDelta 0 for non-finite rpm/delta; wrapAngle no-op mod 2π and small after an hour at 3000 rpm; rotor ramps distinct HIGH vs PEAK; solarArrayYawRad null for bad input; computePanelEmissive null on missing telemetry and boost degradation; pulse phase/rate-independence; thermalNodeTempOrNull nulls non-finite readings (white-hot proof); source contract: both .tsx files import satelliteModelMath, call applyAttitude, no hand-rolled rotation/inline RPM/find; the maths module imports nothing at all.
- Cross-refs: satelliteModelMath.ts, SatelliteModel.tsx?raw, SatelliteModelGLTF.tsx?raw, tuning.
- Observations: none.

### src/web/src/components/3d/sceneSunState.test.ts (117 lines) [tracked]
- Purpose: pins the singleton's unit seed, live=false seed, shared-helper derivation, cross-import identity and in-place mutation visibility.
- Contracts/invariants: dir unit within 1e-12 and within 0.05 of the recomputed helper value; live false; two dynamic imports yield the identical object; a captured dir reference sees writes; not frozen.
- Cross-refs: sceneSunState.ts, sunGeometry.
- Observations: none.

### src/web/src/components/3d/spatialSeatModel.test.ts (60 lines) [tracked]
- Purpose: P3 display-only seat table pins — four roles, observer fallback, allocation-free projection, envelope sanity.
- Contracts/invariants: exact role key set; unknown/empty/undefined → observer; seatWorldPosition identity-writes the out tuple; trainee behind the volume.
- Cross-refs: spatialSeatModel.ts.
- Observations: none.

### src/web/src/components/3d/thermalPalette.test.ts (256 lines) [tracked]
- Purpose: the FLIR ramp's stops, interpolation, envelope saturation, NaN white-hot hazard, alloc contracts and subsystem-state mapping.
- Contracts/invariants: stops at −20/10/34/52/76/100; 35/60/85 are NOT stops (header correction pinned); luma monotone over the whole envelope; target returned by identity; NaN → white (hazard); −Infinity → black; getThermalColor gives distinct instances and agrees with Into; state luma order nominal<warning<critical<emergency; offline '#666666'; unknown → nominal; K4-39 nominal is red-dominant.
- Cross-refs: thermalPalette.ts, satelliteModelMath.
- Observations: none.

### src/web/src/components/3d/viewerContexts.test.tsx (285 lines) [tracked]
- Purpose: renders the six context/hook exports — provider binding, degrades, per-field `??` resolution, XR gate identity and delegation.
- Contracts/invariants: useGpu falls back to the raw probe outside a provider; useQuality → null; useQualityFeature per-field fallback and tier override (a `false` pin must not fall back — `??` not `||`); useXrGatedQuality reference-equal when XR off, delegates to applyXrGating when on, stable across re-renders.
- Cross-refs: viewerContexts.ts, qualityTiers (tierToQuality fixtures), gpuCapabilities (mocked).
- Observations: none.

### src/web/src/components/3d/viewerKeymap.test.ts (212 lines) [tracked]
- Purpose: the keyboard grammar — presets, toggles, modifier/typing guards, truthful shortcut list, and shadingAfterAction rules.
- Contracts/invariants: 1-4 → presets; digits with Ctrl/Cmd/Alt null; T/W/F/C case-insensitive with Shift allowed; INPUT/TEXTAREA/SELECT/contenteditable suppressed (K3-61 class); null target resolves; all 8 advertised shortcuts resolve and the list has exactly 8; preset drops wireframe keeps thermal; toggles 3-way; overlays never stack; frame/cinematic leave shading.
- Cross-refs: viewerKeymap.ts.
- Observations: none.

## Findings

Ranked across the whole slice. Each item was verified against the working tree before listing.

1. `src/web/src/components/layout/WorkspaceGrid.tsx:223` — the FDIR checklist panel receives the
   RAW `onExecuteCommand` while the telemetry dashboard at line 247 receives
   `routedExecuteCommand` (the MCC-F1 routed path through `routeDashboardUplink`). A follower
   seat's recovery-checklist command therefore executes against the local twin instead of the
   gateway — the one uplink path in the shell that bypasses the shared routing decision. Highest
   correctness risk in this slice; possibly intentional for host-only drills, but nothing in the
   file says so.

2. `src/web/src/components/mcc/MasterAlarmPanel.test.tsx:526-540` — the BUG-2 case pins the
   sr-only announcer as NEVER emptied after the alarm resolves: a stale assertive "Critical
   alarm: …" sentence persists on a quiet board indefinitely. Pinned as-is, so the suite records
   the a11y defect rather than preventing it; a product decision is outstanding.

3. `src/web/src/components/aar/AfterActionReviewModal.tsx:35` and
   `src/web/src/components/aar/aarEvaluatorObservations.ts:33` — `BENCHMARK_DISPLAY_SCALE_SECONDS
   = 180` is declared twice under the same name; the modal's local copy feeds the operator bar
   and the observations export feeds the certificate path. Nothing asserts they agree, so a
   change to one silently makes the AAR bar and the certificate disagree about the same run.

4. `src/web/src/components/3d/proceduralTextures.earth.ts:639-657` — `getEarthClouds` still
   draws its polar wisps and tropical cells from `Math.random()`; every other procedural
   generator was migrated to seeded determinism (K4-31, NEW-PTX-2, D-33). Cloud cover re-rolls
   on every cold load and no parity test can see it (no fallback copy exists).

5. `src/web/src/components/3d/GroundStationCones.test.tsx:480-501` — the "20 altitude changes
   dispose 19 superseded geometries (no accumulation)" test does not check that: dispose
   listeners are attached after each geometry was already replaced, `fired` is all zeros and
   discarded via `void fired` (line 496). The defect named in the title would pass this test.

6. `src/web/src/components/mcc/stackedStripPanelLogic.ts` (78 lines) — dead module: zero
   importers anywhere in `src/web` (grep verified), while `StackedStripPanel.tsx` keeps its own
   `StripChannel` type and a DIFFERENT `lapCaption` wording ('s sweep' vs 's LAP'). A stranded
   refactor that now only risks drift; deletion candidate.
