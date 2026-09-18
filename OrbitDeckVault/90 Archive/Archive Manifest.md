---
tags: [archive, manifest, research]
created: 2026-09-18
---

# Archive Manifest

Inventory of the raw JSON evidence dumps in `90 Archive/` from the Aug 25–26 2026 research sweeps (North America, Europe, APAC, India, plus dataset and XR audits). These files are not indexed in [[Index]] and are cited in-place by the research notes; this manifest describes what each actually contains (verified against their keys). Nine of the ten share the schema `{ dimension, findings[], claim_impact[], gaps }`; `claim_verdicts.json` and `simtwin_scan.json` differ as noted.

## Files

| File | Contents |
|---|---|
| `apac_scan.json` | Asia-Pacific satellite-ops training/simulation landscape scan — 21 findings, per-claim impact, session gaps. |
| `claim_verdicts.json` | The five concept-note claims C1–C5 as structured verdicts: claim, verdict, confidence, evidence for/against, recommended rewording. |
| `europe_scan.json` | Country-by-country Europe scan (UK SSTL/Bright Ascension/RAL, DLR, GMV…) — 25 findings incl. SIMULUS verification caveats. |
| `groundsegment_scan.json` | Direct competitor scan of ground-segment vendors with simulation/training/rehearsal capability — 20 findings. |
| `huggingface_scan.json` | Hugging Face satellite telemetry anomaly datasets and time-series model inventory — 20 findings incl. HF API 401 limitations. |
| `india_deepdive.json` | India market deep-dive: private satellite operator counts, regulation, salary/market data — 19 findings. |
| `northamerica_gapfill.json` | North America gap-fill: Slingshot product deep-dive and US commercial operator scan — 16 findings. |
| `opssat_datasets_scan.json` | Public spacecraft telemetry/anomaly datasets and infrastructure (OPS-SAT, Telemanom, ESA archives) — 26 findings, largest dump. |
| `simtwin_scan.json` | Adversarial simulation/digital-twin audit — different schema: 6 contradictions found, 7 missed entities, overall assessment. |
| `xr_audit.json` | XR/VR training in the space domain (astronaut-facing vs ground-segment) — 22 findings. |

## Cited by

- [[Global Landscape Report]] — synthesizes all region scans.
- [[Corrected Claims v2]] — built directly on `claim_verdicts.json`.
- [[North America Scan (run 1)]] — narrative form of `northamerica_gapfill.json` + the run-1 scan.
- [[India Market Snapshot]] — narrative form of `india_deepdive.json`.
- [[Data Assets]] — narrative form of `opssat_datasets_scan.json` + `huggingface_scan.json`.
- [[Global Competitor Matrix]] — condensed from the region scans and `simtwin_scan.json`.
- Navigation: [[MOC - Market & Competitors]] · [[MOC - Anomaly Detection & ML]]
