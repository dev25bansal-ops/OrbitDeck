/**
 * The two NASA media sources the landing page renders, split from
 * LandingView.tsx for `react/only-export-components` — the same reason
 * aarEvaluatorObservations.ts sits beside AfterActionReviewModal.tsx.
 *
 * Every URL below was verified to return HTTP 200 on 2026-12-01, with the
 * size measured from the response Content-Length:
 *   - Apollo 13 poster      200
 *   - B-roll poster         200
 *   - Apollo 13 `~mobile`   200 · 158,621,377 B (~159 MB)
 *   - B-roll `~mobile`      200 · 13,020,418 B (~13 MB)
 *
 * The Apollo 13 FILM is a 62-minute documentary. Even the smaller `~mobile`
 * rendition is ~159 MB, so the video element ships NO `src` at all until the
 * visitor presses the visible "Play NASA footage" control in LandingView —
 * `preload="none"` alone is NOT a download guard: an autoplaying (or even
 * merely `src`-bearing) element ignores it and starts buffering. Only the
 * poster is fetched on page load.
 *
 * Act 2 is short B-roll (~13 MB mobile rendition). It may autoplay when the
 * visitor has not asked for reduced motion, behind a visible pause control
 * (WCAG 2.2.2); it also carries `preload="none"` + poster.
 *
 * The `~mobile.mp4` renditions were chosen over `~preview.mp4` after measuring
 * both (2026-12-01): Apollo 13 preview 296,892,596 B vs mobile 158,621,377 B;
 * B-roll preview 24,447,315 B vs mobile 13,020,418 B. Same film, less wire.
 */
export const ACT_ONE_MEDIA = {
  src: 'https://images-assets.nasa.gov/video/KSC-19700417-MH-NAS01-0001-Apollo_13_Splashdown_and_Recovery_B_1373/KSC-19700417-MH-NAS01-0001-Apollo_13_Splashdown_and_Recovery_B_1373~mobile.mp4',
  poster: 'https://images-assets.nasa.gov/video/KSC-19700417-MH-NAS01-0001-Apollo_13_Splashdown_and_Recovery_B_1373/KSC-19700417-MH-NAS01-0001-Apollo_13_Splashdown_and_Recovery_B_1373~large.jpg',
  credit: 'NASA — Apollo 13 splashdown and recovery (1970)',
} as const;

export const ACT_TWO_MEDIA = {
  src: 'https://images-assets.nasa.gov/video/jsc2019m000563_Apollo_MissionControl_Media_B_roll/jsc2019m000563_Apollo_MissionControl_Media_B_roll~mobile.mp4',
  poster: 'https://images-assets.nasa.gov/video/jsc2019m000563_Apollo_MissionControl_Media_B_roll/jsc2019m000563_Apollo_MissionControl_Media_B_roll~large.jpg',
  credit: 'NASA — Apollo Mission Control media B-roll (2019)',
} as const;

export type NasaMedia = { src: string; poster: string; credit: string };
