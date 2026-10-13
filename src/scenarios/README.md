# Scenarios Directory

The active, canonical YAML scenario files loaded at runtime by the simulator live in:
`src/web/src/scenarios/library/`

The subdirectories here (`adcs/`, `eps/`, `propulsion/`) contain historical reference templates preserved for architecture documentation and provenance. Edits to runtime scenarios should be made in `src/web/src/scenarios/library/`.

Reconciled 2026-09-30 (audit wave 7, folder H-models) and 2026-10-08: the four archived packs
in this tree and the active runtime copies under `src/web/src/scenarios/library/` are
synchronized on recovery time budgets — each completion deadline is derived from the sum
of its own step time limits plus operational margin, ADCS-RW-001 current thresholds resolve
to the frozen `FOD_THRESHOLDS` constant (0.55 A warning level), EPS-BAT-002 timing matches
its step budget sum (240 s), and the success criteria evaluate against automated machine
predicates.

Reconciled 2026-10-13 (campaigns + root archival audit): the PROP-VALVE-004 archival
pack's criteria set is now EXACTLY aligned with its runtime twin (library/
04_PROP-VALVE-004.yaml) — both carry "Tank pressure stabilized under 18 Bar" and
"Tank pressure back inside the nominal envelope [14.0, 18.0] Bar" and nothing else.
The archival pack's two former replacements, "PROP_VALVE_STATE reports the purge valve
Open" and "Pressure remains below the 21.0 Bar warning level with no re-excursion",
were measured unsatisfiable on the compiled twin (the engine never sets valveState to
'Open', and the scripted run necessarily exceeds the 21.0 Bar warning level before the
corrective purge) and were removed to match the runtime pack. Note that "synchronized"
is claimed here per pack on the criteria that actually grade; the ADCS-ST-003 and
EPS-BAT-002 archival copies still carry two display-grade criteria with no machine
predicate ("Attitude errors bounded < 0.02 deg", "Payload safely de-powered without
bus surge") — the same class being reconciled in the runtime packs under
src/web/src/scenarios/library/02 and 03; until that lands, do not read this README as
claiming every archival criterion is machine-evaluable.
