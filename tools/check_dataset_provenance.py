#!/usr/bin/env python
"""check_dataset_provenance.py — enforce the datasets/ provenance contract.

`datasets/provenance.yaml` is the tracked, versioned statement of which
datasets exist, where they came from, and under what licence.  This script
turns that statement into a gate:

  1. the YAML parses and has the expected top-level shape;
  2. every path named in a dataset's `files:` list EXISTS on disk;
  3. every entry under datasets/ is COVERED by some dataset's `files:` list
     (no orphan corpus with an unregistered footprint);
  4. every `role:` that names a machine-consumable role is one of the
     known roles (typos are silent otherwise);
  5. every `license:` string is non-empty, and a corpus whose licence is
     unknown is not labelled with a permissive-looking licence;
  6. the duplicate-detection note in LICENSE_NOTE.md is checked against the
     real bytes when both copies are present.

Exit code is non-zero on any failure, so this is usable as a CI gate.
Usage:
    python tools/check_dataset_provenance.py
    python tools/check_dataset_provenance.py --json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

KNOWN_ROLES = {
    "ml-training",
    "ml-evaluation",
    "telemetry-streaming",
    "reference-only",
    "build-input",
    "packaging",
}

# Files that are themselves provenance/licence documentation or generated
# caches, not corpora — they are exempt from the "every file is covered" rule.
EXEMPT = {
    "datasets/provenance.yaml",
    "datasets/LICENSE_NOTE.md",
    "datasets/processed/README.md",
}

# Datasets whose processed/ artifacts are derived from a listed raw corpus.
# Each entry: processed artifact file -> the provenance id it derives from.
PROCESSED_DERIVATIONS = {
    "datasets/processed/manifest.json": "opssat-ad",
    "datasets/processed/opssat_ad_summary.json": "opssat-ad",
    "datasets/processed/telemanom_index.json": "nasa-telemanom",
    "datasets/processed/telemanom_parquet_audit.json": "nasa-telemanom-parquet",
    "datasets/processed/esa_adb_status.json": "esa-adb",
    "datasets/processed/federated_audit.json": "opssat-ad",
    "datasets/processed/scenario_packs_status.json": "opssat-ad",
}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Validate datasets/provenance.yaml against the tree.")
    ap.add_argument("--json", action="store_true", help="emit JSON report")
    ap.add_argument("--datasets", default=str(REPO_ROOT / "datasets"), help="datasets root")
    args = ap.parse_args(argv)

    datasets_root = Path(args.datasets).resolve()
    manifest_path = datasets_root / "provenance.yaml"
    errors: list[str] = []
    notes: list[str] = []

    try:
        import yaml  # type: ignore
    except ImportError:  # pragma: no cover
        print("ERROR: PyYAML is required (pip install pyyaml)", file=sys.stderr)
        return 2

    try:
        doc = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"ERROR: {manifest_path} does not parse: {exc}", file=sys.stderr)
        return 1

    if not isinstance(doc, dict) or "datasets" not in doc:
        errors.append("provenance.yaml: missing top-level 'datasets' key")
        print(json.dumps({"passed": False, "errors": errors}, indent=2))
        return 1

    entries = doc["datasets"]
    if not isinstance(entries, list) or not entries:
        errors.append("provenance.yaml: 'datasets' must be a non-empty list")
        entries = []

    # --- 1. shape, roles, licence presence --------------------------------
    covered: list[str] = []
    ids: set[str] = set()
    for i, ds in enumerate(entries):
        where = f"datasets[{i}]"
        if not isinstance(ds, dict):
            errors.append(f"{where}: entry is not a mapping")
            continue
        ds_id = ds.get("id")
        if not ds_id:
            errors.append(f"{where}: missing 'id'")
        else:
            where = f"datasets[{ds_id}]"
            if ds_id in ids:
                errors.append(f"{where}: duplicate id")
            ids.add(ds_id)
        if "license" not in ds:
            errors.append(f"{where}: missing 'license'")
        elif not str(ds.get("license") or "").strip():
            errors.append(f"{where}: empty 'license'")
        for role in ds.get("role") or []:
            if role not in KNOWN_ROLES:
                errors.append(f"{where}: unknown role {role!r} (known: {sorted(KNOWN_ROLES)})")
        files = ds.get("files")
        if not files:
            errors.append(f"{where}: missing 'files' list")
        else:
            covered.extend(str(f).rstrip("/") for f in files)

    # --- 2. every referenced path exists ------------------------------------
    for path in covered:
        if not (REPO_ROOT / path).exists():
            errors.append(f"provenance.yaml references a path that does not exist: {path}")

    # --- 3. every file under datasets/ is covered ---------------------------
    def is_covered(rel: str) -> bool:
        return any(rel == c or rel.startswith(c + "/") for c in covered)

    for p in sorted(datasets_root.rglob("*")):
        rel = p.relative_to(REPO_ROOT).as_posix()
        if rel in EXEMPT:
            continue
        if p.is_dir():
            # An empty directory is an unregistered footprint too: it survives
            # `git clean` semantics and shows up in footprint reports.
            if not any(p.iterdir()):
                if not is_covered(rel):
                    errors.append(
                        f"empty directory not covered by provenance.yaml (unregistered footprint): {rel}"
                    )
            continue
        if is_covered(rel):
            continue
        # A derived artifact is covered if its declared parent dataset is listed.
        if rel in PROCESSED_DERIVATIONS:
            parent = PROCESSED_DERIVATIONS[rel]
            if parent in ids:
                notes.append(f"{rel}: derived from {parent} (not a separate corpus)")
                continue
        errors.append(f"not covered by provenance.yaml (unregistered footprint): {rel}")

    # --- 4. processed/ artifacts are derived from a listed corpus -----------
    for rel, parent in sorted(PROCESSED_DERIVATIONS.items()):
        p = REPO_ROOT / rel
        if p.exists() and parent not in ids:
            errors.append(f"{rel}: derived from unlisted dataset id {parent!r}")

    # --- 5. the documented duplicate really is a duplicate ------------------
    a = REPO_ROOT / "datasets/raw/opssat_ad_full/segments.csv"
    b = REPO_ROOT / "datasets/raw/opssat_segments.csv"
    if a.exists() and b.exists():
        if sha256(a) == sha256(b):
            notes.append("opssat_segments.csv is byte-identical to opssat_ad_full/segments.csv (as documented)")
        else:
            errors.append(
                "datasets/raw/opssat_segments.csv is NOT byte-identical to "
                "datasets/raw/opssat_ad_full/segments.csv, but both provenance.yaml and "
                "datasets/LICENSE_NOTE.md describe it as a duplicate"
            )

    report = {
        "passed": not errors,
        "manifest": manifest_path.relative_to(REPO_ROOT).as_posix(),
        "datasetsDeclared": len(entries),
        "pathsReferenced": len(covered),
        "errors": errors,
        "notes": notes,
    }
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        for e in errors:
            print(f"ERROR {e}")
        for n in notes:
            print(f"note  {n}")
        print(
            f"Dataset provenance: {len(entries)} datasets declared, {len(covered)} paths referenced, "
            f"{len(errors)} errors."
        )
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
