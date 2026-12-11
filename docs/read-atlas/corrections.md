# Cross-checked corrections to reader findings

Claims from the slice readers that I verified against the tree myself, with the
result. The synthesis uses the corrected version, not the reader's original.

| # | Reader claim | Verified result | Evidence |
|---|---|---|---|
| 1 | server-tests: "aarIndex suites hard-require node:sqlite and would FAIL on the Dockerfile's Node 20" | **Stale** — Dockerfile and CI are both `node:22-alpine`; only the suite's comment may reference Node 20. | `Dockerfile:36,53,62,72` `FROM node:22-alpine`; `.github/workflows/ci.yml:33-34` matches |
| 2 | web-ui-b: "SpacecraftFilm has zero test coverage; no landing suite even queries data-testid=spacecraft-film" | **Partly wrong** — unit coverage is absent, but an untracked e2e spec queries the testid three times (autoplay gating, hidden under reduced motion). | `src/web/tests/e2e/spacecraft-film.spec.ts:4,60,87` |
| 3 | web-tests-config: "`tsconfig.json` solution omits tsconfig.tests.json; no script runs it" | **Confirmed** — solution references only app+node; scripts contain no tests-tsc target (design-coverage.md claims otherwise). | `src/web/tsconfig.json` (full read), `src/web/package.json` scripts |
| 4 | web-tests-config: "`__t2b1Capture.test.ts` is a zero-assertion capture script shipping in every vitest run" | **Confirmed** — header says "TEMPORARY pre-fix capture — deleted after the golden is recorded"; it only `console.log`s and `it()` has no assertion. | `src/web/tests/unit/__t2b1Capture.test.ts:1,21-42` |

New corrections get appended below as remaining readers finish.
## Addendum (batch 2)

| # | Reader claim | Verified result | Evidence |
|---|---|---|---|
| 5 | web-logic: "T2-B1 half-landed — untracked attitudeModes.test.ts requires rejection of unknown SET_ATTITUDE_MODE modes while physicsEngine.ts:1065-1072 silently ACKs" | **Confirmed** — engine ACKs unknown modes; the untracked red-first test exists but was never finished (its author was stopped mid-fix). | `src/web/src/sim/physicsEngine.ts:1065-1072`; `src/web/src/sim/attitudeModes.test.ts` (untracked) |
| 5a | Row 5 above (batch 2) | **Superseded — T2-B1 landed (`17e0904d`) and the engine now REFUSES unknown modes.** The `SET_ATTITUDE_MODE` case (`physicsEngine.ts:1119-1154`) returns `success:false` for any non-string or unsupported mode (`:1133-1137`); omission still defaults to NadirPointing (`:1129-1132`). `attitudeModes.test.ts` is tracked (landed in `17e0904d`), and `physicsEngine.test.ts:56-64` pins the refusal. Row 5 is kept as the record of the earlier verification. | `src/web/src/sim/physicsEngine.ts:1119-1154` (refusal `:1133-1137`, default-on-omission `:1129-1132`); `src/web/src/sim/attitudeModes.test.ts` (tracked, `17e0904d`); `src/web/src/sim/physicsEngine.test.ts:56-64` |
| 6 | web-logic: "WebXR confirm bypass — `/^confirm|…$/i` so 'confirm no' executes a command" | **Confirmed** — alternation is not grouped; `^` binds only to the first branch. "confirm no…" matches `^confirm` and is treated as affirmed. | `src/web/src/utils/webxrManager.ts:228-237` |

## Addendum (batch 3)

| # | Reader claim | Verified result | Evidence |
|---|---|---|---|
| 7 | unity-tools: "`srd-protocol.yml:190` runs Node 20 while its comment claims it matches ci.yml's Node 22" | **Confirmed** — comment at :113-114 says "matches ci.yml EXACTLY … deliberately do NOT introduce [a different version]" but both files now disagree. | `.github/workflows/srd-protocol.yml:113-114,190` vs `.github/workflows/ci.yml:37,117,464,515,753` |
| 8 | unity-tools: "`SrdBuild.cs` logs build failure but never exits non-zero" | **Confirmed** — failure branch only calls `Debug.LogError`; no `EditorApplication.Exit(1)`. CI invoked with `-quit` will report success. | `unity-srd-viewer/Assets/Editor/SrdBuild.cs:46-53` |

## Addendum (batch 4)

| # | Reader claim | Verified result | Evidence |
|---|---|---|---|
| 9 | docs-research: "`369edbd5274d6fe2` was the committed TS golden in the 2026-10-17 audit but the senior review calls it nonexistent and the goldens hold `d9fc6b24cd4adac0`" | **Confirmed, and worse than stated** — the audit doc and the *current* agent definition disagree: parity-worker.md cites TS `d9fc6b24cd4adac0` + C++ `8834ee2acbb4375e`, while the audit and (per models-shared reader) README/verify_twin carry yet other values (`00fff8b8c443fbd3`, 61/62). Four hash generations coexist across live docs. | `docs/twin-srd-audit-2026-10-17.md:16-18`; `docs/senior-engineer-review-2026-12-01.md:94`; `.claude/agents/parity-worker.md:12`; `src/models/twin/README.md:122,138`; `src/models/twin/parity_golden.txt:12,25,36` |
| 10 | docs-research: "Licence conflict — LICENSE/README claim ESA-ADB CC BY 3.0 IGO; datasets/LICENSE_NOTE declares NO licence, and OPSSAT-AD MIT vs Zenodo CC BY 4.0" | **Confirmed** — all three records verified side by side; `datasets/` is gitignored so the conflicting evidence isn't version-controlled at all. | `datasets/LICENSE_NOTE.md:15-21`; `LICENSE:31`; `README.md:395` |

## Addendum (batch 5)

| # | Reader claim | Verified result | Evidence |
|---|---|---|---|
| 11 | web-ui-a: "WorkspaceGrid passes RAW onExecuteCommand to the FDIR checklist but the routed one to the dashboard" | **Confirmed** — `routedExecuteCommand` is defined at :202-204 and used only for the dashboard (:247); the FDIR panel gets the raw handler (:223). Whether follower seats are actually affected depends on routeDashboardUplink's scope; the asymmetry is real. | `src/web/src/components/layout/WorkspaceGrid.tsx:202-204,223,247` |
| 12 | web-ui-a: "`stackedStripPanelLogic.ts` is dead — zero importers" | **Confirmed** — grep across src/web/src finds no importer outside the file itself. | `grep -rn stackedStripPanelLogic` returns only the definition |

## Addendum (batch 6) — 2026-12-11

| # | Reader claim | Verified result | Evidence |
|---|---|---|---|
| 13 | web-tests-config (correction #3 above): "`tsconfig.json` solution omits tsconfig.tests.json; no script runs it" | **Partly wrong, and superseded by CI wiring** — the solution half still holds (`tsconfig.json` references only app+node, and no npm script in `src/web/package.json` runs `tsc -p tsconfig.tests.json`), but CI DOES run it: the "Typecheck tests" step executes `npx tsc --noEmit -p tsconfig.tests.json` with the D-12 comment explaining why (the test tree was outside every tsconfig project until 2026-09-21). So the "web-test TypeScript checks passed" claim in design-coverage.md:31 is backed in CI; a local build/test still never type-checks tests. The 23/SYNTHESIS unwired-gate claims were rewritten accordingly; this row is kept as the record of the earlier verification. | `.github/workflows/ci.yml:143-149` (D-12 comment + step); `src/web/tsconfig.json` (solution refs app+node only); `src/web/package.json` scripts (no tests-tsc target) |
