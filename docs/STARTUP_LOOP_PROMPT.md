# OrbitDeck Startup Loop — Canonical Prompt

**Status: superseded, kept for provenance.** The original version of this file
described a `*/10 * * * *` cron (job `11d18e0b`) driving a named Agent Teams
roster (`ecc:react-reviewer`, `ecc:a11y-architect`, and others) across an
audit-only tick. None of that is running. Corrected 2026-11-29 so this file
does not describe a process the project does not have — a doc that lies about
how the project runs is the same defect class as a claim with no evidence.

## What actually runs

The user's standing prompt (verbatim): *"i want you to work on this project i
want you to make this project as a startup so i want you make the orbtdeck web
that way and also i want you to search online on the internet, websites, social
media, and research paper etc across all the world in all the country to make
the orbitdeck web"*.

It is driven by a session-only `*/5 * * * *` cron from the `/loop` skill. The
job ID is per-session and changes each time the loop is (re)started, so it is
*not* recorded here — read it from `CronList`. Session-only means it dies with
the session and never reaches disk.

Each tick does two things, in this order:

1. **Product work.** One change that makes the web read as a startup rather
   than a demo — a front door, a first-contact asset, a credibility statement,
   a fix to something a previous tick broke. Small, verified, committed.
2. **Research.** Direct fetches only: vendor pages, arXiv's search endpoint,
   Hacker News' Algolia API, Wikipedia for facts a marketing page will not
   state. WebSearch returns empty result blocks in this session and is not
   usable; do not report a finding as "no results in the market" when the tool
   itself is failing.

## Rules that still hold

- **Deterministic signal before source inspection.** A failing test, a gate
  output, a measured value. If no signal is available, say so explicitly and
  state what would produce one.
- **Never weaken a gate to make it pass.** A pin that breaks because the
  behaviour genuinely changed gets updated with provenance; a pin that breaks
  because the code regressed gets the code fixed.
- **Non-vacuity.** A new assertion should be shown failing against the
  pre-change code, or it is decoration.
- **Commit only on a green gate.** Full web suite is
  `npx vitest run --no-file-parallelism` from `src/web/` (serial; parallel forks
  drop files on this machine's memory).
- **Never `git push`, never `git reset --hard`, never touch `docs/audits/`.**
- **Research findings that contradict `docs/startup-strategy.md` go into that
  document as falsifiers**, not into a chat message that is lost. See
  `docs/competitive-research-2026-11-29.md` for the running evidence log.

## What was removed and why

The original Task A/Task B split assumed a subagent fleet per folder
(`ecc:*` reviewers) that this session does not have configured. The `*/10`
cadence and job `11d18e0b` no longer exist. Both are gone rather than left as
an aspiration, because a stale process doc is indistinguishable from a working
one until someone follows it and nothing happens.
