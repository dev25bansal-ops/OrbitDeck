---
tags: [wave-54, mcc, report]
---

# Wave 54 — M5 e2e report (MCC visual + keyboard specs) 2026-09-24

Agent M5, Wave 54 MCC fleet. Base HEAD `00106f4`. New files only (no existing file touched):

- `src/web/tests/e2e/mcc-visual-regression.spec.ts`
- `src/web/tests/e2e/mcc-keyboard.spec.ts`

Covers MCC Folder Audit 2026-09-23 gaps §5.2.1 (no visual regression: canvas/SVG asserted only by DOM attrs), §5.2.2 (no keyboard-only e2e; the `wm-keydown` dispatch marker — WindowManagerShell.tsx:820–826 — was untested), and the reachable-without-server shape of §5.2.3 (docked⇄windows unmount).

## Commands and REAL exit codes

```
npx tsc --noEmit -p tsconfig.tests.json        → exit 0 (final; see noise note)
npx playwright test tests/e2e/mcc-visual-regression.spec.ts tests/e2e/mcc-keyboard.spec.ts
                                               → exit 0 — 3 passed (38.4 s, 1 worker)
```

Dev server on :5173 was reachable (`curl` → 200) before every run; `reuseExistingServer: true`, config workers untouched.

Run history during the session (honest log):
- Playwright exit 1 (x3, transient): my own first-cut bugs — Kp badge scoped inside the svg + present only with a Kp reading; `getByText('REV')` strict-mode collision with tooltip titles; `timeline-now-line` hard-counted at a stopped-clock boot; `scrollIntoViewIfNeeded` "Element is not attached to the DOM" under the 1 Hz re-render. All fixed (exact-text match, conditional-degrade annotations, plain `scrollIntoView` inside `toPass` instead of the stability wait).
- One Playwright exit 1 **not caused by this spec**: while agent M1 was mid-edit on the WM, my `pageerror` listener legitimately caught five `ReferenceError: nextFlyoutFocus is not defined`. The journey steps themselves passed; after M1's `flyoutFocus.ts` landed, the same run is green. My specs produced zero tsc errors in every tsc invocation.
- tsc noise: between runs, tsc temporarily exited 2 on files other agents were mid-editing (`seatOccupancy.test.ts`, `windowManager.test.ts`, `WindowManagerShell.tsx`, `flyoutFocus.ts`, `LaunchSequencer.test.tsx`) — never on M5 files; final tsc exit 0 on the full tests project.

## mcc-visual-regression.spec.ts — what it asserts

Single test, `test.setTimeout(90_000)`, measured 33.7 s. Wave 52 lesson honored: **no `toHaveScreenshot`** — one `locator.screenshot()` capture + in-page pixel statistics (data-URL decode, no new deps).

StripChart canvas (`canvas[aria-label*="strip chart"]`, scrolled into view first — the rAF loop is IntersectionObserver-gated): hard floors `pctNonBlack ≥ 5 %`, `meanLum ≥ 5`, `lumSpread ≥ 4`, `maxLum ≥ 120` (axis text/trace must rasterize; paper+bands alone cap ≈ 99). Measured healthy at this HEAD: `568×97, pctNonBlack 100 %, meanLum 28.9, lumSpread 15.2, maxLum 170` — ≥ 6× headroom on every floor; a blank canvas reads ~0 on all four.

Structural SVG DOM-shape checks (the retint-class catches, live-measured at this HEAD):
- GroundTrackWall: coastline polygons ≥ 2 (measured 37), station markers ≥ 4 each with `data-visible` 0/1 (measured 15), Kp band label conditional on a reading (unconditionally-hidden quiet default → annotation, measured 0 labels without the SWPC feed).
- MissionTimeline gantt: `LAUNCH`/`REV` lane labels exact-matched, `(AUTO)` window label + AUTO/FIT buttons, NOW line conditional on the mission clock running (stopped-clock boot → annotation; measured 0 at boot), and "content or honest emptiness" — segment bars + hold glyphs + empty-lane markers ≥ 1 (measured 25 gantt bars: REV/GS/LEOP segments live).

Captures + stats for strip/wall/gantt attached to the run as JSON + PNG.

## mcc-keyboard.spec.ts — what it asserts

- Test 1 (1.4 s): keyboard-only journey — Enter on the `wm-mode-toggle` enters WINDOWS, Enter on START opens the menu, Tab provably reaches the menu items, Escape closes it (hard), and the untested `wm-keydown` marker flips `data-handled=1` / `data-action=tile-grid` after `Ctrl+Alt+G` (HELP_ROWS binding). M1 contract written per §1.7: Escape refocus of the trigger is asserted **strictly only when the build exhibits it** (feature-detected) — otherwise recorded as an annotation for the lead to reconcile with M1's landing state. Tab-containment counts attached as evidence either way.
- Test 2 (2.3 s): docked⇄windows unmount — TCC window opened from the keyboard-driven START menu; MOVE popover left open; both yanked by a keyboard docked⇄windows round trip; desktop restores, marker still dispatches after double unmount, and the `pageerror` listener requires zero uncaught errors (it caught M1's mid-edit ReferenceError once, proving it is not decorative). The in-flight-draft variant degrades honestly to an annotation when the uplink path is unavailable (no server state — `cmd-input` is disabled without it).

## Honest limitations

- Visual gate is a loose perceptual envelope, not golden-diff baselines — by design (Wave 52 closeout); it catches blank/wash/no-text/trace regressions, not 2 % palette drift.
- Kp badge, NOW line and the typed-TCC-draft steps are data-presence-conditional; absent server state they record annotations, not failures.
- Suite runtime 38.4 s total, within the 90 s budget. Workers 1; not run in any other project/browser.