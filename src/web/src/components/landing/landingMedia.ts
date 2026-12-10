/**
 * The two NASA public-domain media sources the landing page renders, split
 * from LandingView.tsx for `react/only-export-components`.
 *
 * Upgraded 2026-12-01 from 4:3 1970 archival transfers (which carried baked-in
 * black pillarbox bars inside 800x450 JPEGs) to native 16:9 HD/4K NASA media
 * verified via NASA's Images & Video API (`collection.json` + `metadata.json`
 * + `curl -sI` HTTP 200 checks):
 * Stills in `public/brief/` are the `~large.jpg` variants of the same NASA assets.
 * Keeping them local avoids relying on an external CDN to display the archive.
 * Act 1 has no video src until explicitly played. Act 2 stays lazy until it
 * intersects or is explicitly played, and never autoplays under reduced motion.
 */
export const ACT_ONE_MEDIA = {
  src: 'https://images-assets.nasa.gov/video/GSFC_20170802_m12602_Dellingr_deploymentphotoseq/GSFC_20170802_m12602_Dellingr_deploymentphotoseq~medium.mp4',
  poster: `${import.meta.env.BASE_URL}brief/archive-dellingr.jpg`,
  credit: 'NASA GSFC — Dellingr CubeSat deployment in low Earth orbit (2017)',
} as const;

export const ACT_TWO_MEDIA = {
  src: 'https://images-assets.nasa.gov/video/jsc2025m000832/jsc2025m000832~medium.mp4',
  poster: `${import.meta.env.BASE_URL}brief/archive-orion.jpg`,
  credit: 'NASA JSC — Orion Mission Evaluation Room B-roll (2025)',
} as const;

export type NasaMedia = { src: string; poster: string; credit: string };
