/**
 * The two NASA public-domain media sources the landing page renders, split
 * from LandingView.tsx for `react/only-export-components`.
 *
 * Upgraded 2026-12-01 from 4:3 1970 archival transfers (which carried baked-in
 * black pillarbox bars inside 800x450 JPEGs) to native 16:9 HD/4K NASA media
 * verified via NASA's Images & Video API (`collection.json` + `metadata.json`
 * + `curl -sI` HTTP 200 checks):
 *   - Act 1 (`GSFC_20170802_m12602_Dellingr_deploymentphotoseq`, 1920x1080 16:9):
 *       poster `~large.jpg`   200 OK ·     43,512 B (800x450, zero pillarboxes)
 *       video  `~medium.mp4`  200 OK ·  3,008,489 B (~2.9 MB)
 *   - Act 2 (`jsc2025m000832` Orion Mission Evaluation Room, 3840x2160 16:9):
 *       poster `~large.jpg`   200 OK ·     29,058 B (800x450, zero pillarboxes)
 *       video  `~medium.mp4`  200 OK · 17,827,731 B (~17.0 MB)
 *
 * PERF-01 CONTRACT: Act 1 ships NO `src` attribute on `<video>` until the
 * visitor clicks "Play NASA footage" (`preload="none"` alone does not stop
 * buffering on a `src`-bearing video). Only the 43 KB poster loads on first
 * paint. Act 2 may autoplay when `prefers-reduced-motion: reduce` is false,
 * behind an always-reachable pause control (WCAG 2.2.2).
 */
export const ACT_ONE_MEDIA = {
  src: 'https://images-assets.nasa.gov/video/GSFC_20170802_m12602_Dellingr_deploymentphotoseq/GSFC_20170802_m12602_Dellingr_deploymentphotoseq~medium.mp4',
  poster: 'https://images-assets.nasa.gov/video/GSFC_20170802_m12602_Dellingr_deploymentphotoseq/GSFC_20170802_m12602_Dellingr_deploymentphotoseq~large.jpg',
  credit: 'NASA GSFC — Dellingr CubeSat deployment in low Earth orbit (2017)',
} as const;

export const ACT_TWO_MEDIA = {
  src: 'https://images-assets.nasa.gov/video/jsc2025m000832/jsc2025m000832~medium.mp4',
  poster: 'https://images-assets.nasa.gov/video/jsc2025m000832/jsc2025m000832~large.jpg',
  credit: 'NASA JSC — Orion Mission Evaluation Room B-roll (2025)',
} as const;

export type NasaMedia = { src: string; poster: string; credit: string };
