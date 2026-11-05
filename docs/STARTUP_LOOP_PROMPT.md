# OrbitDeck Startup Loop — Canonical Prompt

Run this every 10 minutes (recurring cron `*/10 * * * *`, job `11d18e0b`).

## Task A — Website (`src/web/`)
Spawn a team of agents/subagents with all skills/commands:
- `ecc:react-reviewer`, `ecc:a11y-architect`, `ecc:seo-specialist`, `ecc:frontend-patterns`, `ecc:typescript-reviewer`, `ecc:silent-failure-hunter`, `ecc:performance-optimizer`.

Signal first: `npx tsc -b --noEmit` + `npm run build` in `src/web/`. Then audit/fix per subfolder (components/, services/, sim/, state/, hooks/, utils/).

## Task B — Rest of project (per folder/subfolder)
Spawn a team of agents/subagents with all skills/commands:
- `src/server/` + `src/shared/` → `ecc:typescript-reviewer`, `ecc:security-reviewer`, `ecc:silent-failure-hunter`
- `src/models/` + `tools/` + `datasets/` → `ecc:python-reviewer`, `ecc:mle-reviewer`
- `docs/` + `unity-srd-viewer/` + root → `ecc:doc-updater`, `ecc:marketing-agent`

Signal first: `npx tsc --noEmit` in `src/server/`, `npx vitest run` in `src/server/`, `pytest` in `src/models/ml` + `tools/`. Then fix/improve/enhance/upgrade per folder.

## Rules
- Deterministic signal before inspection; no signal → state what would produce one.
- Audit-only ticks; fixes land next tick. Never edit `OrbitDeckVault/` unless asked.
