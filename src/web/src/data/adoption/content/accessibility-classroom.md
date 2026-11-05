# Accessibility and low-end lab hardware

## Why this matters to you

A university lab is the most hostile hardware environment OrbitDeck will meet. Machines are old, GPUs are absent or software-emulated, and some students arrive with assistive technology that turns every unlabelled control into a wall. If your module assumes a gaming rig and a mouse, half a cohort will discover the platform does not work for them in week one, in front of you.

This section is what the console actually does for accessibility, how it degrades on weak hardware, and where a lecturer has to plan around it.

## What you need

- One of: a machine with a working GPU; a machine that can fall back to software rasterisation; or a deployment path that avoids the 3D canvas entirely.
- Deep links — the console is addressable by query string, so you can send a student directly to a view without teaching navigation under pressure.
- A decision about whether the 3D twin is required for your exercise, or whether the ground track and telemetry views are enough.

## Step by step

1. **Know the deep links.** The app selects its view from the URL: `?view=groundtrack` skips the WebGL canvas entirely, `?view=mcc` opens the mission-control workspace, `?view=wall` the video wall, and `?console=eps` (with `?view=mcc`) picks the desk. A lab can standardise on a link that avoids the 3D canvas on weak machines without changing the exercise.

2. **Test on the worst machine you have, not the best.** The 3D viewer runs a GPU capability probe and degrades rather than failing, but "degrades" still means the frame rate a student sees may be low. Run a drill on the oldest lab machine before the semester, not after.

3. **Rely on what is labelled.** The header's view switch is a single-select group with `aria-pressed` on exactly one control, so a screen reader reports the current view rather than a row of identical buttons. The console has a skip link to the main content, and the record run at 2026-10-17 reports the accessibility suite passing.

4. **Prefer keyboard paths for time-critical exercises.** The console accepts commands from the keyboard, and the voice uplink path is an alternative input, not a replacement — spoken commands are matched against a closed flight-command grammar and anything outside it is discarded.

5. **Reduce the pressure on the 3D view.** A student who cannot see the twin well can still work the console: the telemetry strips, the alarm annunciator and the FDIR checklist are text and charts. Design at least one exercise that can be completed without reading the 3D model.

## Honest limits

**The 3D twin wants a GPU, and software rasterisation is a fallback, not a substitute.** On a machine without usable graphics the app still runs, but the twin is slower and the visual coupling between the model and the telemetry is weaker. A course that grades on visual diagnosis should not be run on such machines.

**Accessibility has been worked on, not certified.** The repository's audit records a passing accessibility suite and specific fixes (skip link, `aria-pressed` state, labelled controls), but there is no third-party WCAG audit and no conformance statement. If your institution requires an accessibility conformance report, this platform does not have one.

**Voice input is Chromium-first and English-only.** Speech recognition is not available everywhere, and where it is absent the microphone control degrades to a disabled state. Do not make voice the only way to complete an exercise.

**Nothing here is optimised for small screens.** The console is a dense mission-control layout; it is designed for a desktop-sized display. A student on a laptop with a small screen will spend time scrolling rather than operating.

**Screen-reader coverage of the 3D canvas is inherently limited.** A 3D model of a spacecraft is not a thing a screen reader can describe usefully; the console's text surfaces are where accessibility investment actually pays off.

## Worked example: a low-end lab session

Send the cohort a direct link that opens the MCC workspace on the power desk rather than the 3D twin:

```
http://your-host/?view=mcc&console=eps
```

Students work the `EPS-BAT-002` drill from the console, using the battery temperature and bus voltage strips as the primary evidence. The 3D view is available for anyone whose machine handles it, but no student needs it to complete the exercise or to see what happened. The after-action review afterwards is identical for everyone, which keeps the assessment fair across the hardware spread in your lab.