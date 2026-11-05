# I14: Dataset License Triage

## OPSSAT Case Imagery — CONFLICT
- **Kelvins page** `https://kelvins.esa.int/opssat/data/` says **CC BY-NC-SA 4.0** (non-commercial, share-alike) — blocks commercial use.
- **Zenodo mirrors** `6524750`, `10301862` metadata say **CC BY 4.0** — commercial allowed.

**Action:** Do NOT use `The OPS-SAT case` imagery tiles in commercial product until resolved with ESA. Prefer `OPSSAT-AD` telemetry.

## OPSSAT-AD Telemetry — SAFE
- **DOI 10.5281/zenodo.15108715** (latest version) + concept DOI `10.5281/zenodo.12588358` — **CC BY 4.0** clean for commercial with attribution. Verified `OrbitDeckVault/10 Research/Data Assets.md:11`. NOTE: the shipped folder's local LICENSE file claims MIT (KP Labs) — discrepancy vs. Zenodo record, flagged for coordinator.
- **CONFLICT (MIT vs Zenodo CC BY 4.0).** The local folder LICENSE claims **MIT** (KP Labs attribution), but the Zenodo record for DOI 10.5281/zenodo.15108715 (concept DOI 10.5281/zenodo.12588358) declares **CC BY 4.0**. These licenses differ: CC BY 4.0 requires attribution of the Zenodo creators and does not grant the MIT permission text, while MIT would permit use without the CC BY attribution chain. Until the KP Labs / Zenodo record is reconciled by the coordinator, **attribute per the Zenodo CC BY 4.0 record** (the more restrictive attribution obligation) and do not represent the data as MIT-licensed. Neither license conflicts with commercial use; the conflict is attribution wording, not a commercial-use block.
- Files `dataset.csv` 507kB + `segments.csv` 18MB + notebooks — use for twin validation.

## ESA-ADB (Large) — NO LICENCE DECLARED
- **Zenodo 12528696 / 15237121** — declares **no licence** (no licence field on either Zenodo version, none in the GitHub README). Accurate phrasing: "publicly available research benchmark", never "open data". (Supersedes earlier "CC BY 3.0 IGO" claim — that is wrong.)

## NASA SMAP/MSL Telemanom — SAFE
- Code Apache-2.0 `github.com/khundman/telemanom` (Caltech/JPL). Data anonymized, public since 2018, no explicit commercial restriction. Mirrors `HuggingFace appleparan/telemanom BSD-3-Clause` are third-party tags — cite upstream.

## Hugging Face Models — AVOID Moirai
- **Chronos (Amazon) = Apache-2.0 (OK); MOMENT (CMU) = MIT (OK)** `90 Archive/huggingface_scan.json:133`
- **TimesFM (Google): weights ≤2.5 = Apache-2.0; 3.0 weights = custom non-commercial licence** — self-hosted 3.0 weights are non-commercial only; commercial use requires Google Cloud services.
- **Granite-TTM R2 = not verified here — UNVERIFIED, do not assert licence.**
- **Moirai/Salesforce = research-use-only, NO licence grant at all** ("research purposes only in support of an academic paper") — it is NOT CC-BY-NC (that claim was wrong); commercial use is a hard blocker.

## Recommendation
- Link only `OPSSAT-AD CC BY 4.0` in pitch (§C5). ESA-ADB must NOT be linked/licensed as open data (no licence declared) — "publicly available research benchmark" only.
- Archive note: OPS-SAT deorbited 2024-05-22 (archived). The prior pointer here cited
  `orbitdeck_extracted.txt:592` as claiming "OPS-SAT still flying", but that line is now
  Meta Quest 3/WebXR copy and no "still flying" claim remains in the archive (verified
  2026-10-17); the archive's live OPS-SAT framing is the neutral "Experimental micro-satellite
  with public telemetry and anomaly datasets" at `orbitdeck_extracted.txt:323`. No archive
  edit needed — the cited claim no longer exists.
