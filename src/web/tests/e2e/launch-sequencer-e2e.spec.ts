import { test, expect } from './_fixtures';

// A15/D01: launch-sequencer end-to-end spec — canvas-free via ?view=mcc.
//
// Selectors verified against the live components (2026-09-19):
//  - LaunchSequencer.tsx (docked rail, full instance): data-testid
//    "begin-countdown-btn", "hero-clock" (aria-live="off"), "auto-hold-banner"
//    (role="alert"), "release-go-btn". Only the FULL instance mounts in the
//    MCC rail and only it actuates the clock (A05 BLOCKER-1a), so every
//    testid here is unique in this view.
//
// TIMING ADAPTATION vs the A15 plan ("~65 s real wait"): BEGIN COUNTDOWN arms
// a 600 s terminal count (DEFAULT_COUNTDOWN_S) and the only HOLD_POINT sits
// at T-60 → the real-time crossing is 540 s away, far beyond the 90 s budget.
// The spec therefore installs a CONSTANT-RATE clock with a test-controlled
// offset (Date.now() = real + __d01ShiftMs). After the countdown is armed the
// test jumps the offset by +541 s, so the very next 1 Hz missionClock driver
// tick computes tSec ≈ −59 → the T-60 crossing raises the auto-hold banner
// within ~2 s of real time. Rate stays 1× everywhere (hold/resume
// bookkeeping reads the same patched clock and stays consistent).
//
// ROUND-TRIP DISCIPLINE (app finding, 2026-09-19, d01): arming the countdown
// in the DEV-mode MCC tree triggers a render-backlog pathology — React DEV
// createElement dominates the CPU profile (~7.7 s of 10 s sampled) and the
// main thread starves its own timers within ~20 s (measured page.evaluate
// RTT 2 s → 17 s → 52 s; reproduces with NO test-side time patching at all —
// this is a genuine app bug, filed separately to team-lead). Everything after
// the banner appears is therefore done in TWO evaluate round-trips: one to
// dispatch RELEASE GO on the DOM directly, one to read the final state.
test.setTimeout(90_000);

// 600 s armed count − 59 s remaining = 541 s past the T-60 node (inside the
// 30 s HOLD_GRACE_S window, long before the T-0 rollover).
const JUMP_PAST_HOLD_MS = 541_000;

test('sequencer: begin countdown → auto-hold at T-60 → RELEASE GO resumes the clock', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.addInitScript(() => {
    const w = window as unknown as { __d01ShiftMs?: number };
    w.__d01ShiftMs = 0;
    const originalNow = Date.now.bind(Date);
    Date.now = () => originalNow() + (w.__d01ShiftMs ?? 0);
  });

  await page.goto('/?view=mcc');
  const beginBtn = page.getByTestId('begin-countdown-btn');
  await expect(beginBtn).toBeVisible({ timeout: 15000 });
  await expect(beginBtn).toBeEnabled();

  // Arm the terminal count: hero leaves the cold "T- --:--" stamp.
  await beginBtn.click();
  const hero = page.getByTestId('hero-clock').first();
  await expect(hero).toHaveText(/^T-\d{2}:\d{2}$/, { timeout: 5000 });
  // A05 NIT-12: a 1 Hz readout must never be an aria-live region.
  await expect(hero).toHaveAttribute('aria-live', 'off');

  // Jump the shared clock past the T-60 STAGE 1 PRESSURE NORMAL node; the
  // next driver tick (≤1 s real time) crosses it inside the 30 s grace.
  await page.evaluate((jumpMs: number) => {
    (window as unknown as { __d01ShiftMs: number }).__d01ShiftMs += jumpMs;
  }, JUMP_PAST_HOLD_MS);

  const banner = page.getByTestId('auto-hold-banner');
  await expect(banner).toBeVisible({ timeout: 20000 });
  await expect(banner).toContainText('STAGE 1 PRESSURE NORMAL');

  // Single round-trip: snapshot the frozen hero, discharge the hold via a
  // direct DOM click (locator .click() would stack multiple actionability
  // round-trips into the render backlog and time out — see header comment).
  const frozen = await page.evaluate(() => {
    const h = document.querySelector('[data-testid="hero-clock"]');
    const btn = document.querySelector('[data-testid="release-go-btn"]') as HTMLButtonElement | null;
    const text = h ? (h.textContent ?? '') : 'MISSING';
    if (btn) btn.click();
    return { frozen: text, hadButton: btn !== null };
  });
  expect(frozen.hadButton, 'RELEASE GO button must be on the DOM while held').toBe(true);
  expect(frozen.frozen).toMatch(/^T-\d{2}:\d{2}$/);

  // Give the resumed clock one 1 Hz publish, then read the end state — again
  // in ONE round-trip.
  // K5-13: the fixed 2500 ms sleep was a guess at the 1 Hz publish, and the
  // 'clock resumed' check only asserted the text CHANGED — a clock that jumped
  // the wrong way passed. Parse the hero clock and assert it DECREASED, polled
  // with a bounded timeout instead of a blind wait.
  const heroSeconds = (text: string): number => {
    const m = /^T-(\d{2}):(\d{2})$/.exec(text.trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
  };
  const frozenSeconds = heroSeconds(frozen.frozen);
  expect(
    Number.isFinite(frozenSeconds),
    `frozen hero clock must read T-MM:SS, got "${frozen.frozen}"`,
  ).toBe(true);

  await expect
    .poll(
      async () =>
        heroSeconds(
          await page.evaluate(() =>
            document.querySelector('[data-testid="hero-clock"]')?.textContent ?? 'MISSING',
          ),
        ),
      { timeout: 10000, intervals: [250] },
    )
    .toBeLessThan(frozenSeconds);

  const after = await page.evaluate(() => ({
    banners: document.querySelectorAll('[data-testid="auto-hold-banner"]').length,
    hero: document.querySelector('[data-testid="hero-clock"]')?.textContent ?? 'MISSING',
  }));
  expect(after.banners, 'banner unmounts once the hold point is released').toBe(0);
  expect(after.hero).toMatch(/^T-\d{2}:\d{2}$/);

  expect(errors, `unexpected page errors: ${errors.join('\n')}`).toHaveLength(0);
});
