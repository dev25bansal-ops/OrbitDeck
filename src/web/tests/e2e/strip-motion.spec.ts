import { test, expect } from '@playwright/test';

// D-36 / D-53: does the strip pen actually travel in a real browser, and at what
// rate? The live pass that started this measured *pixel hashes* and could not
// answer it: a sweep chart with an idle vehicle hashes identically while its
// head creeps, and a chart with no samples at all ('----') hashes identically
// too, so a frozen renderer and an empty data path were indistinguishable.
//
// This spec instruments the drawing calls instead — the same recorder the jsdom
// suite uses (tests/unit/stripChartMotion.test.tsx), installed via an init script
// so it is in place before the components mount. Two things it can say that a
// pixel hash cannot:
//   * travel — the newest pen x climbs over the observation window;
//   * cadence — how many frames were painted versus how many distinct head
//     positions appeared, which is the "~60 Hz repaint of 1 Hz data" claim
//     measured rather than assumed.
//
// Canvas-free page (?view=mcc) for the shared-runner reason in mcc-view.spec.ts;
// the strips are 2D canvases, so the 3D scene is not needed.

interface PenPoint { x: number; y: number }

/** Mirrors StripChart's pen: everything stroked between clip() and restore(). */
const installPenRecorder = (): void => {
  const w = window as unknown as { __penRecorderInstalled?: boolean; __penRafKilled?: boolean };
  if (w.__penRecorderInstalled) return;
  w.__penRecorderInstalled = true;

  // A switch the test can throw mid-run. D-36's held claim is about this rAF
  // loop, so the same observation has to be able to report "no travel" on the
  // same page — otherwise the detector's "yes" proves nothing.
  const nativeRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb: FrameRequestCallback): number =>
    w.__penRafKilled ? 0 : nativeRaf(cb);

  type CanvasWithFrames = HTMLCanvasElement & {
    __penFrames?: PenPoint[][];
    __penPainted?: number;
  };
  // getContext has four overloads; the recorder only ever cares about the 2D one,
  // so it is reached through a single loose signature instead of a union of them.
  type PatchableCtx = {
    __penRecording?: boolean;
    __penBuf?: PenPoint[];
    moveTo: (x: number, y: number) => void;
    lineTo: (x: number, y: number) => void;
    clip: (...args: unknown[]) => void;
    restore: () => void;
  };
  const nativeGetContext = HTMLCanvasElement.prototype.getContext as unknown as (
    this: HTMLCanvasElement,
    kind: unknown,
    options?: unknown,
  ) => unknown;
  const MAX_FRAMES = 2000;

  HTMLCanvasElement.prototype.getContext = function (
    this: CanvasWithFrames,
    kind: unknown,
    options?: unknown,
  ) {
    const ctx = nativeGetContext.call(this, kind, options);
    if (kind !== '2d' || ctx === null || typeof ctx !== 'object') return ctx;
    const canvas = (ctx as { canvas: CanvasWithFrames }).canvas;
    canvas.__penFrames = canvas.__penFrames ?? [];
    const c = ctx as PatchableCtx;
    if (c.__penRecording !== undefined) return ctx as never; // already wrapped

    c.__penRecording = false;
    const nativeMoveTo = c.moveTo.bind(c);
    const nativeLineTo = c.lineTo.bind(c);
    const nativeClip = c.clip.bind(c);
    const nativeRestore = c.restore.bind(c);

    c.moveTo = (x: number, y: number) => {
      if (c.__penRecording) c.__penBuf!.push({ x, y });
      nativeMoveTo(x, y);
    };
    c.lineTo = (x: number, y: number) => {
      if (c.__penRecording) c.__penBuf!.push({ x, y });
      nativeLineTo(x, y);
    };
    c.clip = (...a: unknown[]) => {
      nativeClip(...a);
      c.__penRecording = true;
      c.__penBuf = [];
    };
    c.restore = () => {
      if (c.__penRecording) {
        const buf = c.__penBuf ?? [];
        if (buf.length > 1 && canvas.__penFrames!.length < MAX_FRAMES) {
          canvas.__penFrames!.push(buf);
          canvas.__penPainted = (canvas.__penPainted ?? 0) + 1;
        }
        c.__penRecording = false;
        c.__penBuf = [];
      }
      nativeRestore();
    };
    return ctx as never;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext;
};

interface CanvasReport {
  frames: number;
  painted: number;
  newestX: number[];
  /** False when this canvas never asked for a 2D context, i.e. the recorder saw nothing. */
  recorded: boolean;
}

/** Per-canvas summary: frame count plus the write-head x of each painted frame. */
const readPenReport = (): CanvasReport[] =>
  Array.from(document.querySelectorAll('canvas')).map((el) => {
    const c = el as HTMLCanvasElement & { __penFrames?: PenPoint[][]; __penPainted?: number };
    const frames = c.__penFrames ?? [];
    return {
      frames: frames.length,
      painted: c.__penPainted ?? 0,
      newestX: frames.map((f) => f[f.length - 1]!.x),
      recorded: Array.isArray(c.__penFrames),
    };
  });

/**
 * Travel predicate, written for a 1 Hz sample stream painted at frame rate: the
 * head must never step backwards and must end further right than it started, with
 * at least two distinct positions. (The jsdom suite can demand "increases EVERY
 * frame" because it pumps one frame per arriving sample; a browser paints ~60
 * frames per sample, so most frames legitimately hold the head still.)
 */
const headTravels = (xs: number[]): boolean => {
  if (xs.length < 3) return false;
  for (let i = 1; i < xs.length; i++) if (xs[i]! < xs[i - 1]!) return false;
  return new Set(xs).size >= 2 && xs[xs.length - 1]! > xs[0]!;
};

const distinctHeadPositions = (xs: number[]): number => new Set(xs.map((x) => Math.round(x * 100))).size;

const collectStrips = async (page: import('@playwright/test').Page, ms: number): Promise<CanvasReport[]> => {
  await page.waitForTimeout(ms);
  return page.evaluate(readPenReport);
};

/**
 * The paint loop is gated on the panel being on screen (MINOR-5 / D-36's shipped
 * half), and at the default 1280x720 MCC desk the strips window sits below the
 * fold — measured: panel rect y=501 in a 720-high viewport, four observers
 * reporting `isIntersecting:false, ratio:0`, and the canvases taking ~12 strokes
 * between two samples 2.5 s apart. Scrolling it into view started the loop
 * (~700 strokes in the next 2.5 s). So "the strips never repaint" is a
 * precondition, not a defect: an off-screen strip has no head to move.
 */
const bringStripsIntoView = async (page: import('@playwright/test').Page): Promise<void> => {
  // Polled rather than one-shot: the panel is a dynamic import and React can
  // remount it, which detaches a resolved locator mid-action.
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const el = document.querySelector('[aria-label$="engineering strips"]');
          if (!el) return false;
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return r.top < window.innerHeight && r.bottom > 0;
        }),
      { message: 'the strips panel never came on screen' },
    )
    .toBe(true);
};

test.describe('D-36 — strip pen travel in a real browser (instrumented draw calls)', () => {
  test('the write-head advances on the live data path, and paint cadence outruns sample cadence', async ({ page }, testInfo) => {
    await page.addInitScript(installPenRecorder);
    await page.goto('/?view=mcc');
    await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });

    // A sweep lap is 60 s of window; ~4.5 s of observation spans several 1 Hz
    // samples without wrapping the head to a new lap.
    await bringStripsIntoView(page);
    const baseline = await page.evaluate(readPenReport);
    const started = Date.now();
    const reports = await collectStrips(page, 4500);
    const elapsedS = (Date.now() - started) / 1000;

    const painting = reports
      .map((r, i) => ({ ...r, framesDuring: r.painted - (baseline[i]?.painted ?? 0) }))
      .filter((r) => r.frames > 0);
    // A failure has two very different causes, so the message separates them:
    // instrumented === 0 means the recorder never saw a 2D context (the test is
    // blind), while noDataFaces > 0 means the twin history is empty (the app has
    // no data path to judge — the D-48/D-39 signature).
    const diag = {
      canvases: reports.length,
      instrumented: reports.filter((r) => r.recorded).length,
      painting: painting.length,
      noDataFaces: await page.evaluate(() => (document.body.innerText.match(/-{4}/g) ?? []).length),
    };
    expect(painting.length, `no strip canvas painted a trace — ${JSON.stringify(diag)}`).toBeGreaterThan(0);

    const travelling = painting.filter((r) => headTravels(r.newestX));
    expect(
      travelling.length,
      `write-head x never advanced on any of ${painting.length} painting strip(s) — the twin ticker is not feeding the windowed view`,
    ).toBeGreaterThan(0);

    // Cadence evidence for the held half of D-36 (frame-loop removal), reported
    // rather than asserted: frames painted during the window versus distinct head
    // positions in it. A ratio near 60 means the loop repaints ~60x for each 1 Hz
    // reading, which is the cost the proposed patch would remove.
    const paintedDuringWindow = Math.max(...travelling.map((r) => r.framesDuring));
    const positions = Math.max(...travelling.map((r) => distinctHeadPositions(r.newestX)));
    await testInfo.attach('strip-cadence', {
      body: JSON.stringify({ elapsedS, framesPainted: paintedDuringWindow, distinctHeadPositions: positions }),
      contentType: 'application/json',
    });
    expect(paintedDuringWindow, 'expected more than one painted frame in the window').toBeGreaterThan(1);
  });

  test('control: freezing the loop mid-run stops the frames, so "no travel" is a measurement', async ({ page }) => {
    // A detector that only ever says "yes" is decorative. This kills the loop on
    // the same page after first proving it was running, so the zero below cannot
    // be the off-screen / no-data / blind-recorder case.
    await page.addInitScript(installPenRecorder);
    await page.goto('/?view=mcc');
    await expect(page.getByTestId('mcc-workspace')).toBeVisible({ timeout: 10000 });
    await bringStripsIntoView(page);

    const live = await collectStrips(page, 4500);
    expect(
      live.some((r) => r.frames > 0 && headTravels(r.newestX)),
      'the control needs a travelling baseline before it can prove the loop can stop',
    ).toBe(true);

    await page.evaluate(() => {
      (window as unknown as { __penRafKilled?: boolean }).__penRafKilled = true;
    });
    // One frame per chart can still land after the flag is set (each was already
    // inside its callback), so baseline after they drain rather than at the flag.
    await page.waitForTimeout(400);
    const atKill = await page.evaluate(readPenReport);
    const after = await collectStrips(page, 2500);

    const framesAfterKill = after.reduce((s, r, i) => s + (r.painted - (atKill[i]?.painted ?? 0)), 0);
    const headsAfterKill = after.reduce((m, r, i) => Math.max(m, r.newestX.length - (atKill[i]?.newestX.length ?? 0)), 0);
    expect(framesAfterKill, 'a frozen frame loop must paint nothing for 2.5 s').toBe(0);
    expect(headsAfterKill, 'a frozen frame loop must advance no write-head').toBe(0);
  });
});
