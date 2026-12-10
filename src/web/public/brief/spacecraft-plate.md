# Spacecraft plate provenance

`spacecraft-plate.webp` is an original studio-style render of OrbitDeck’s checked-in `public/models/satellite/satellite.glb`. It was rendered offline in Chromium with the repository’s Three.js version, a perspective camera (27° vertical field of view), studio lighting, and illustration-only material treatments. The orbital arcs and framing guides were composited for the plate; they do not depict a trajectory or measurement.

The 1200 × 900 WebP remains a fallback still. The homepage normally shows `spacecraft-orbit.webp`, the matching first frame of `spacecraft-orbit.mp4`: an original nine-second, silent H.264 loop, 960 × 640 at 30 frames per second. The same repository model was re-rendered offline with a continuous camera move and an illustrative framing guide. It is not flight imagery or a visualization of a recorded trajectory. No Three.js, model download or third-party video host is required to play it in the hero.

The [offline renderer](../../scripts/render-spacecraft-film.mjs) uses the installed Three.js and Playwright packages, a local Chromium with WebGL, and FFmpeg with `libx264` and `libwebp`. Run from `src/web/`:

```sh
node scripts/render-spacecraft-film.mjs /tmp/orbitdeck-film study
node scripts/render-spacecraft-film.mjs /tmp/orbitdeck-film sample
node scripts/render-spacecraft-film.mjs /tmp/orbitdeck-film full
```

Use the optional `ORBITDECK_RENDER_CHROMIUM` environment variable if a local browser differs from the version Playwright expects. `study` writes five PNGs in the output folder; `sample` encodes the first 36 frames; `full` writes the matching WebP and MP4. Review the motion and verify the encode before replacing the two public files.
