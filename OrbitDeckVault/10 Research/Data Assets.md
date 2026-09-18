---
tags: [data, validation]
updated: 2026-08-26
---

# Data Assets for Twin Validation

What we can actually use to build and validate the digital twin before any customer data arrives.

## Primary: OPSSAT-AD (the C5 basis, correctly framed)

- **Zenodo DOI 10.5281/zenodo.15108715** — CC-BY-4.0, ~11k downloads
- Labeled real telemetry from ESA OPS-SAT CubeSat; ground-truth anomaly annotations (rare!)
- Benchmark paper: arXiv:2407.04730 ("AI-ready" anomaly-detection benchmark)
- ⚠️ Caveats for the pitch: mission **deorbited May 22 2024** (archived, not live); extracted/labeled features, not raw streams; one research CubeSat; validates *methods* (detection/FDIR logic), not an end-to-end commercial-bus twin

## Supporting open corpus

| Dataset | What | Where |
|---|---|---|
| The OPS-SAT case (Kelvins) | ESA competition corpus, closed Oct 2022 | Zenodo 6524750 + test set 10301862 |
| Zenodo OPS-SAT community | 12 records, ALL open CC-BY-4.0 | zenodo.org/communities/ops-sat |
| NASA SMAP + MSL Telemanom | Hundman et al. 2018 anomaly-labeled telemetry | github.com/khundman/telemanom |
| Mars Express Power Challenge | Real power-subsystem telemetry competition | ESA/Kelvins archives |
| esa/anomaly-dataset | ESA Anomaly Dataset (ESA-ADB) | GitHub → Zenodo |

## Hugging Face inventory (verified)

- `appleparan/telemanom` · `THUgewu/SMAP` · `NCass/esa-adb-mission1` · `patrickfleith/GOCE-satellite-telemtry` · `juliensimon/esa-mars-express-observations` · `alerterra/satellite_anomaly` · `Daemons-Q/qsh-satellite-telemanom-esa`
- Foundation models ready to fine-tune: Chronos (Amazon) · TimesFM (Google) · MOMENT (CMU/AutonLab) · Lag-Llama · Moirai/Moirai-MoE (Salesforce)
- Active third-party reuse proof: GitHub OPSSAT-Hybrid-FDIR ("Hybrid Anomaly...FDIR") etc.

## Open-source mission-software stack (build-blocks, not competitors)

- **NASA Open MCT** (Apache-2.0) — browser telemetry UI framework
- **Yamcs** — open-source mission control, real ops heritage
- **ESA SCOS-2000 / EGS-CC / NMF** — reference architectures
- **NASA NOS3 + cFS** — operational simulator + flight software, both open source
- **CesiumJS** (Apache-2.0) — 3D geospatial; Space-Track/CelesTrak for NORAD debris context

## Positioning line for the note

> "We validate our twin's detection and FDIR logic on OPSSAT-AD — one of the only public satellite-telemetry datasets with ground-truth anomaly labels — then port to customer buses via parameterized configuration."
