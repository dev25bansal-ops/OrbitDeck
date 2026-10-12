# Scenarios Directory

The active, canonical YAML scenario files loaded at runtime by the simulator live in:
`src/web/src/scenarios/library/`

The subdirectories here (`adcs/`, `eps/`, `propulsion/`) contain historical reference templates preserved for architecture documentation and provenance. Edits to runtime scenarios should be made in `src/web/src/scenarios/library/`.

Reconciled 2026-09-30 (audit wave 7, folder H-models) and 2026-10-08: the four archived packs
in this tree and the active runtime copies under `src/web/src/scenarios/library/` are now
synchronized and internally satisfiable — each completion deadline is derived from the sum
of its own step time limits plus operational margin, ADCS-RW-001 current thresholds resolve
to the frozen `FOD_THRESHOLDS` constant (0.55 A warning level), EPS-BAT-002 timing matches
its step budget sum (240 s), ADCS-ST-003 step verification text matches its 0.05° grading bar,
and success criteria across both trees evaluate against automated machine predicates.
