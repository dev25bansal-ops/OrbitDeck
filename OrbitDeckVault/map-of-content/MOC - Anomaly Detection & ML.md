---
tags: [moc, anomaly-detection, ml, telemetry]
created: 2026-09-18
---

# MOC - Anomaly Detection & ML

Cross-cutting hub for everything behind fault/anomaly detection and FDIR validation: the open telemetry datasets used to build and prove the digital twin, the space-environment fault triggers modeled in it, and the ML components whose detection quality is (still) unmeasured. This theme spans folders — its sources live in 10 Research, 40 Build, and 50 Analysis.

## Core concepts

- [[Data Assets]] — the primary hub: OPSSAT-AD (Zenodo 15108715), NASA Telemanom (SMAP/MSL), ESA corpora, Hugging Face inventories, and time-series foundation models (Chronos, TimesFM, MOMENT, Lag-Llama, Moirai).
- [[Space Weather & SAA Environment]] — environmental fault triggers modeled in the twin: solar X-ray flux, Kp index, proton flux, SAA intercept protocol (SEU flags, sensor protect modes).
- [[Constellation Fleet Specifications]] — the fleet whose subsystems generate the telemetry: bus/orbit parameter sets and SSA conjunction screening thresholds.

## Resources

- [[FOD Malfunction Rulebook]] — the thresholds and mandatory FDIR procedures that detection must trigger against (home: [[MOC - Operations Docs]]).
- [[Build Plan]] — Phase-0 validation gate: the twin must reproduce the OPSSAT-AD wheel-anomaly signature.
- [[OrbitDeck Implementation Specification]] — anomaly-injection engine and scenario DSL (Layers 2–4).
- [[OrbitDeck — Comprehensive System Analysis, Technical Remediation & Strategic Roadmap]] — Layer 2's IsolationForest detector trained on SMAP/MSL.
- [[Verification & Testing Strategy 2026-09-05]] — the audit finding that ML detection quality is unmeasured and train/serve is skewed.
- [[Archive Manifest]] — raw dataset scans behind these notes (`opssat_datasets_scan.json`, `huggingface_scan.json`).

## Related MOCs

- [[MOC - Mission Control Product]] — where anomaly detection surfaces in the product (strip charts, alarms, scenario runner).
- [[MOC - Operations Docs]] — procedures and environment models the detectors encode.
- [[MOC - Analysis & Issues]] — ML-related findings and remediation waves.
- [[MOC - Market & Competitors]] — claim C5 (OPS-SAT validation suitability) lives here.
