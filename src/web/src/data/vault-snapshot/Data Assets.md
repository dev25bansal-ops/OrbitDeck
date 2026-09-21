---
tags: [data, validation]
updated: 2026-09-21
---

# Data Assets for Twin Validation

What we can actually use to build and validate the digital twin before any customer data arrives.

## Primary: OPSSAT-AD (the C5 basis, correctly framed)

- **Zenodo DOI 10.5281/zenodo.15108715** (canonical record — see reconciliation table below) — CC-BY-4.0, 11,131 downloads (Zenodo API record fetch 2026-08-26, `research/claim_verdicts.json:32`; an earlier APAC scan read 8.5K on 2026-08-25)
- Labeled real telemetry from ESA OPS-SAT CubeSat; ground-truth anomaly annotations (rare!)
- Benchmark paper: arXiv:2407.04730 ("AI-ready" anomaly-detection benchmark); journal version: *Scientific Data*, DOI [10.1038/s41597-025-05035-3](https://doi.org/10.1038/s41597-025-05035-3)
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

## Citation reconciliation (2026-09-21)

Per [[Codebase Map — Doc Accuracy Register]] §4. Format: claim → reality → evidence.

| citation issue | claim | reality | evidence |
|---|---|---|---|
| OPSSAT-AD DOI: 15108715 vs 12588359 | Earlier scans cited Zenodo 12588359 as the dataset | One dataset, two versioned record DOIs. Canonical: **10.5281/zenodo.15108715**. 12588359 is the earlier versioned record of the same dataset ("published June 29, 2024 … newer version exists") — not a second dataset | `src/scenarios/adcs/ADCS-RW-001.yaml:84` (15108715); direct record fetch `research/claim_verdicts.json:32` (15108715, pub 2024-06-24, CC-BY-4.0, 11,131 downloads); `90 Archive/huggingface_scan.json:129–133` and `90 Archive/xr_audit.json:176,181` cite 12588359 |
| Journal DOI of the benchmark paper | Three variants existed across vault files | Canonical: **10.1038/s41597-025-05035-3** — the only variant two independent dated checks agree on. Alternates: s41597-024-03237-0 (`groundsegment_scan.json:180`) and s41597-024-03689-1 (`claim_verdicts.json:29`, self-flagged "behind an idp.nature.com redirect wall … unconfirmed") | `xr_audit.json:176,181`; `huggingface_scan.json:133` (both checked 2026-08-25/26); cross-check 2026-09-21: 05035-3 resolves via doi.org, 03237-0 returned 404 |
| Downloads 8.5K vs 11,131 | "~11k" sat in this note unsourced | Both figures are dated snapshots: 8.5K (APAC scan, 2026-08-25), 11,131 (record fetch, 2026-08-26). Use **11,131** as the current figure | `research/claim_verdicts.json:32`; `90 Archive/apac_scan.json:25` |
