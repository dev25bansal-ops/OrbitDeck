# Scenarios Directory

The active, canonical YAML scenario files loaded at runtime by the simulator live in:
`src/web/src/scenarios/library/`

The subdirectories here (`adcs/`, `eps/`, `propulsion/`) contain historical reference templates preserved for architecture documentation and provenance. Edits to runtime scenarios should be made in `src/web/src/scenarios/library/`.

Reconciled 2026-09-30 (audit wave 7, folder H-models): the four archived packs in this tree
were made internally satisfiable — each completion deadline is now derived from the sum of its
own `fdir_checklist` time limits, the ADCS-RW-001 acceptance criteria match what the compiled
twin actually computes, the stray free-text current threshold now resolves to the frozen
`FOD_THRESHOLDS` constant, and every pack carries an `ARCHIVAL REFERENCE TEMPLATE` header.

**The same defects still exist in the RUNTIME copies** under `src/web/src/scenarios/library/`:
ADCS-RW-001 still quotes ">0.60A" and "under 180 seconds" against a 255 s step sum; EPS-BAT-002
still says "within 150 seconds" against a 195 s sum; ADCS-ST-003 still carries both the 0.02/0.05
attitude contradiction and the 12/14 tracked-star ambiguity; PROP-VALVE-004 still lists two
criteria no engine can measure. Those files are owned by another folder and were not edited
here, so **fixing this tree alone does not make the shipped scenario data correct.**
