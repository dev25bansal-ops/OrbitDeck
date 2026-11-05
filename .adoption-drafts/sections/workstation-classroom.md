# A classroom with no server at all

## Why this matters to you

Many university labs have no server, no ability to run Docker, and no GPU. That sounds like it rules out a browser-based rehearsal platform, and it does not. The web app builds to static files that any simple file server can host, and the console has deep links that avoid the 3D canvas entirely. A lecturer with a lab machine and a USB stick can run a full session.

This section is that path, and exactly what it costs you.

## What you need

- Node.js and npm on one machine to build the bundle, once.
- Any static file server on the lab machine, or the ability to open the built bundle from a local server — `vite preview` is enough for a single-machine session.
- No Docker, no database, no TLS certificate, no server process beyond the one that serves files.

## Step by step

1. **Build the app.**

```bash
npm --prefix src/web install
npm --prefix src/web run build
```

The build runs a prebuild step that snapshots the vault documents and compiles the adoption content into the bundle, then produces static files under `src/web/dist`.

2. **Serve the built files.**

```bash
npm --prefix src/web run preview
```

`vite preview` serves the production build on a local port. For a shared lab machine, any static server that can fall back to `index.html` for unknown paths will do — that fallback is what makes the deep links work.

3. **Use a deep link to skip the 3D canvas on weak machines.** `?view=mcc` opens the mission-control workspace; `?view=groundtrack` opens the map. Both avoid the WebGL viewer entirely.

4. **Run the drill exactly as you would with a server.** Scenarios load from the bundle, the physics engine runs in the browser, the instructor panel injects faults, and the after-action review appears at the end of the run.

5. **Export what you want to keep, at the end of each session.** There is no server to hold it.

## What you lose

**Multiplayer rooms.** Instructor and trainee seats in the same room need the gateway service. Without a server there is one console, which is fine for a demo or a single-student exercise and not fine for a multi-seat classroom session.

**Persisted after-action records and scenario packs.** The AAR is still produced — it is computed in the browser — but nothing stores it beyond the session. Export or screenshot each one.

**Account seats and durable identity.** There is no account store to mint them. Every session is anonymous.

**The server-side API surface.** Anything that needs the gateway — rooms, imported scenario packs, federated rounds, the qualified certificate path — is unavailable.

**Cross-machine consistency.** Each lab machine is its own universe; two students cannot share a run.

## Honest limits

**Software rasterisation is slower, not equal.** The 3D viewer degrades gracefully on a machine without a usable GPU, but frame rate suffers and the visual coupling between the model and the telemetry is weaker. Prefer the `?view=mcc` path for those machines rather than pretending the twin is fine.

**There is no authentication, so there is no access control.** Anyone who can reach the served files gets the console. This is fine on an isolated lab machine and not fine on a network.

**The browser build has no memory limit you control.** A long session's telemetry ring buffer lives in browser memory. Very long runs on a low-RAM machine may be slow or unstable; restart the browser between long exercises.

**This path is for teaching, not for evidence.** If your team needs an audit trail a review board would accept, use the server deployment — the hash-chained journal and durable records need a gateway.

## Worked example: one lab machine, twenty students, two hours

Build once on the lab machine and serve the production bundle on the local network port. Students rotate through in pairs; each pair runs the same library drill and writes down their AAR score on paper as they finish. Because there is no server, each pair is anonymous and no history accumulates — which is precisely why the paper record matters. The lecturer sees every pair work the same fault on the same machine and grades from the paper records afterward. No Docker, no certificate, no server administration, and a full session delivered.