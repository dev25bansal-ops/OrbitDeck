---
tags: [wave-54, mcc, report]
---

# Wave54-M2 Command Report 2026-09-24

Agent M2, Wave 54 MCC fleet at `D:\OrbitDeck`. Base HEAD `00106f4`. Task: audit finding 1.5 — "TCC near-miss numerics silently uplink as strings" (commandConsoleLogic.ts:66 + CommandConsole.tsx:295).

## What changed

### `src/web/src/components/mcc/commandConsoleLogic.ts`
- **:66 `NUMERIC_LITERAL`** — unchanged (the strict ASCII grammar stays the single source of what "numeric" means).
- **:70–151 new section** — pure classifier `describeNumericNearMiss(pair)` (+ exported `NumericNearMiss`, `NumericNearMissKind`, private `NEAR_MISS_HINT` map). Self-contained: returns `null` for accepted literals (`1e5` exponents included — never reclassifies a valid form), `null` for genuine text (`NORMAL`, `yes`, `a=b`), and a classified detail for the malformed-but-numeric-shaped classes the audit calls out:
  - `comma` — comma decimal `1,5`, thousands separator `1,000`, mixed `1.000,5` → expected form is the dot-decimal rewrite;
  - `trailing-dot` — `1.` → `1`;
  - `multiple-dots` — `1.2.3`, `25..5`, `1.5.` → collapse to one decimal point (`1.23`);
  - `sign-duplication` — `+-1`, `--3`, `++1,5` (sign run checked first).
- **:165–216 `parseCommand`** — non-literal values are now screened by `describeNumericNearMiss`; a hit rejects the WHOLE line with `Ambiguous numeric parameter "k" ("v") — <hint>. Expected form: "<expected>". Uplink NOT sent; …` — the raw string never reaches the twin and can never print OK. The existing finite check (`1e999`) is untouched; `1e5` still coerces to `100000`.
- Module header + `parseCommand` JSDoc updated to state the W54 contract.

### `src/web/src/components/mcc/CommandConsole.tsx`
- **:58–62** doc note only — no functional change needed: the parse rejection already renders as the amber `REJECT | <message>` typed warning through the existing path (CommandConsole.tsx:195–213; the near-miss string never reaches `twinStore.executeCommand` at :301), naming parameter and expected form.

### `src/web/src/components/mcc/commandConsoleLogic.test.ts` (ADD only, no existing assertion touched)
- **:142–223** `describeNumericNearMiss` suite — comma decimal, thousands separator, mixed German form, trailing dot, multiple dots, sign duplication, dot-vs-comma locale pair, `1e5` accepted, text/null passes.
- **:225–280** `parseCommand` near-miss rejection suite — `v=1,5` names the param + expected form, `cell=1,000` rejected, per-class rejections, whole-line rejection (no half uplink), `1e5→100000` acceptance, W4C string pass-through intact.
- `parseCommandSnippet` and the Wave 44 `TELEMETRY_QUERY_*` exemption are byte-identical — the A07 NIT-4 strictness contract is preserved by not touching the snippet path (the task's preservation requirement).

## Commands (run in `src/web`, real exit codes)

| Command | Exit |
|---|---|
| `npx tsc -b` | **0** |
| `npx tsc --noEmit -p tsconfig.tests.json` | **2** — 3 errors, ALL in `src/components/mcc/panelRegistry.ts:188,191` (missing `ChannelDef`/`StripSample`). NOT my file: it is concurrently mid-extraction by the finding-1.12 agent (git shows `panelRegistry.ts` modified + untracked `panelSampling.ts`). My three files report zero diagnostics in this run. |
| `npx vitest run src/components/mcc/commandConsoleLogic.test.ts --no-file-parallelism` | **0** — 101 tests passed (1 file) |

## NOT done / caveats
- `panelRegistry.ts` tests-tsconfig errors: left for its owner (mid-wave noise); flagged here so the fleet lead can retest at closeout.
- `.5`-style *leading*-dot and junk-suffixed values (`1.5x`) still pass through as strings — outside the four enumerated near-miss classes and the audit's named repros; kept out to avoid over-rejecting legit string params. Candidate follow-up if the class is widened.
- `parseCommandSnippet` intentionally untouched (preservation of A07 NIT-4 + TELEMETRY_QUERY_* exemption) — the snippet's `Number(raw)` path also passes `1,5` as a string, unchanged, as the task directed.
- No functional change in `CommandConsole.tsx`; the wording of the warning rides the existing amber REJECT channel.