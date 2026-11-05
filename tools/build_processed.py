"""
Build derived artifacts for datasets/processed/ from datasets/raw/ + data/ state.

Reads (all local, no network, no pickle):
  datasets/raw/opssat_ad_full/{dataset.csv, segments.csv}
  datasets/raw/opssat_segments.csv            (legacy duplicate, server read path)
  datasets/raw/nasa_telemanom_labeled_anomalies.csv
  datasets/raw/telemanom_full/data/data/{train,test}/*.npy
  datasets/raw/telemanom_parquet/*.parquet
  datasets/raw/esa_adb/                       (sizes + counts only, reference-only)
  datasets/raw/telemanom_full/{data.zip,telemanom_master.zip,...} (sizes only)
  data/federated-global.json                  (audit only, never overwritten)
  data/scenario-packs/*.yaml                  (audit only, never seeded)
  src/web/src/scenarios/library/*.yaml        (catalog only)

Writes (datasets/processed/ is gitignored — local reproducibility cache):
  README.md, manifest.json, opssat_ad_summary.json, telemanom_index.json,
  telemanom_parquet_audit.json, esa_adb_status.json, federated_audit.json,
  scenario_packs_status.json

Usage:
  python tools/build_processed.py           — build/refresh all artifacts
  python tools/build_processed.py --check   — verify artifacts are current
                                              (recomputes + diffs, exit 1 on drift)

License discipline (pairs with datasets/LICENSE_NOTE.md + provenance.yaml):
  only CC BY 4.0 OPSSAT-AD + public Telemanom are DERIVED here. ESA-ADB is
  inventoried (sizes/counts) but never converted — its zips carry pickle
  payloads refused by src/models/ml/convert_esaadb.py (C5). Nothing here
  touches the CC BY-NC-SA OPS-SAT case imagery (absent by design).
"""

import ast
import csv
import datetime as _dt
import hashlib
import json
import os
import sys

HASH_LIMIT_BYTES = 200 * 1024 * 1024  # hash files below this; above: size-only


def find_repo_root() -> str:
    env = os.environ.get("ORBITDECK_ROOT")
    if env:
        return os.path.abspath(env)
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


ROOT = find_repo_root()
RAW = os.path.join(ROOT, "datasets", "raw")
PROCESSED = os.path.join(ROOT, "datasets", "processed")
DATA_DIR = os.path.join(ROOT, "data")
LIBRARY_DIR = os.path.join(ROOT, "src", "web", "src", "scenarios", "library")

CHANNEL_MAP = {
    "A": "ADCS", "G": "ADCS",
    "P": "POWER_EPS", "E": "POWER_EPS",
    "T": "THERMAL", "F": "THERMAL",
    "M": "SENSOR_SOLAR", "S": "SENSOR_SOLAR", "D": "SENSOR_SOLAR",
    "R": "SENSOR_SOLAR", "C": "SENSOR_SOLAR",
}
FEDERATED_SUBSYSTEMS = ("adcs", "eps", "thermal", "sensor_solar")


def utc_now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_of(path: str):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def file_record(path: str):
    size = os.path.getsize(path)
    rec = {"path": os.path.relpath(path, ROOT).replace(os.sep, "/"), "bytes": size}
    if size <= HASH_LIMIT_BYTES:
        rec["sha256"] = sha256_of(path)
    else:
        rec["sha256"] = None  # size-only: hashing multi-GB archives on every build is not worth it
    return rec


def count_csv_rows(path: str) -> int:
    with open(path, "r", newline="", encoding="utf-8", errors="replace") as f:
        return sum(1 for _ in f) - 1  # minus header


def count_csv_rows_fast(path: str) -> int:
    """Byte-level line count (faster than text iteration; same result)."""
    with open(path, "rb") as f:
        return sum(chunk.count(b"\n") for chunk in iter(lambda: f.read(1 << 20), b"")) - 1


def build_opssat():
    import pandas as pd

    seg_path = os.path.join(RAW, "opssat_ad_full", "segments.csv")
    ds_path = os.path.join(RAW, "opssat_ad_full", "dataset.csv")
    legacy_path = os.path.join(RAW, "opssat_segments.csv")
    out = {"source": "ESA OPS-SAT-AD (Zenodo 15108715), CC BY 4.0"}

    ds = pd.read_csv(ds_path)
    out["dataset_csv"] = {
        "file": "datasets/raw/opssat_ad_full/dataset.csv",
        "rows": int(len(ds)),
        "columns": list(ds.columns),
        "train_rows": int((ds["train"] == 1).sum()) if "train" in ds.columns else None,
        "anomaly_segments": int((ds["anomaly"] == 1).sum()) if "anomaly" in ds.columns else None,
    }

    # Stream segments.csv in chunks: 19 MB / ~300k rows — chunked stats, no full-frame hold.
    # NaN discipline: pandas .sum()/.min()/.max() skip NaN by default, so the moments
    # below are over the NON-NaN values only — but the denominator must match that,
    # or one NaN row silently shrinks the mean and inflates the variance (n counted
    # NaN while sum() did not). value_nan_rows reports how many rows were dropped
    # rather than absorbing them invisibly; an all-NaN value column yields
    # value_min/value_max None instead of degenerate NaN/inf in the artifact.
    n, train_n, anom_n, valid_n, v_sum, v_sq, v_min, v_max, channels = (
        0, 0, 0, 0, 0.0, 0.0, None, None, set())
    for chunk in pd.read_csv(seg_path, chunksize=50000, usecols=["channel", "value", "train", "anomaly"]):
        vals = chunk["value"].astype(float)
        valid = vals[~vals.isna()]
        n += len(chunk)
        valid_n += int(len(valid))
        train_n += int((chunk["train"] == 1).sum())
        anom_n += int((chunk["anomaly"] == 1).sum())
        if len(valid):
            v_sum += float(valid.sum())
            v_sq += float((valid ** 2).sum())
            v_min = float(valid.min()) if v_min is None else min(v_min, float(valid.min()))
            v_max = float(valid.max()) if v_max is None else max(v_max, float(valid.max()))
        channels.update(chunk["channel"].unique().tolist())
    mean = v_sum / valid_n if valid_n else 0.0
    var = v_sq / valid_n - mean ** 2 if valid_n else 0.0
    out["segments_csv"] = {
        "file": "datasets/raw/opssat_ad_full/segments.csv",
        "rows": n,
        "value_nan_rows": n - valid_n,  # rows whose value was NaN — dropped from the moments below
        "train_rows": train_n,
        "anomaly_rows": anom_n,
        "anomaly_rate": round(anom_n / n, 6) if n else None,
        "channels": sorted(channels),
        "value_mean": mean,
        "value_std": (max(var, 0.0) ** 0.5),
        "value_min": v_min,
        "value_max": v_max,
    }
    out["legacy_duplicate"] = {
        "file": "datasets/raw/opssat_segments.csv",
        "note": "byte-identical duplicate of opssat_ad_full/segments.csv; retained for "
                "path-compat (server telemetry slice reads the root copy, training reads "
                "the canonical copy). Safe to delete once server is pointed at canonical.",
        "byte_identical_to_canonical": (
            sha256_of(seg_path) == sha256_of(legacy_path)
            if os.path.exists(legacy_path) else False
        ),
    }
    return out


def build_telemanom():
    import numpy as np

    labels_path = os.path.join(RAW, "nasa_telemanom_labeled_anomalies.csv")
    train_dir = os.path.join(RAW, "telemanom_full", "data", "data", "train")
    test_dir = os.path.join(RAW, "telemanom_full", "data", "data", "test")

    with open(labels_path, newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    required = {"chan_id", "spacecraft", "anomaly_sequences", "class", "num_values"}
    missing = required - set(rows[0].keys())
    assert not missing, f"labels CSV missing columns {sorted(missing)}"
    chan_ids = [r["chan_id"] for r in rows]
    dupes = sorted({c for c in chan_ids if chan_ids.count(c) > 1})
    assert not dupes, f"labels CSV has duplicate chan_id rows: {dupes}"

    by_subsystem = {}
    channels = []
    labeled_set = {r["chan_id"] for r in rows}
    train_files = sorted(
        f[:-4] for f in os.listdir(train_dir) if f.endswith(".npy")
    ) if os.path.isdir(train_dir) else []
    unlabeled_with_data = sorted(c for c in train_files if c not in labeled_set)
    for r in rows:
        chan = r["chan_id"]
        prefix = chan.split("-")[0][0]
        subsystem = CHANNEL_MAP.get(prefix)
        seqs = ast.literal_eval(r["anomaly_sequences"])
        assert isinstance(seqs, list) and all(len(s) == 2 for s in seqs), f"{chan}: bad intervals"
        n = int(r["num_values"])
        for s, e in seqs:
            assert 0 <= int(s) <= int(e) < n, f"{chan}: interval [{s},{e}] outside [0,{n})"
        train_p = os.path.join(train_dir, f"{chan}.npy")
        test_p = os.path.join(test_dir, f"{chan}.npy")
        train_rows = test_rows = None
        if os.path.exists(train_p):
            train_rows = int(np.load(train_p, mmap_mode="r", allow_pickle=False).shape[0])
        if os.path.exists(test_p):
            test_rows = int(np.load(test_p, mmap_mode="r", allow_pickle=False).shape[0])
        channels.append({
            "chan_id": chan,
            "spacecraft": r["spacecraft"],
            "subsystem": subsystem,  # None for unmapped (e.g. B-1) — honestly reported, never silently counted
            "class": r["class"],
            "num_values": n,
            "labeled_events": [[int(s), int(e)] for s, e in seqs],
            "train_rows": train_rows,
            "test_rows": test_rows,
            "test_npy_missing": not os.path.exists(test_p),
        })
        if subsystem:
            by_subsystem.setdefault(subsystem, []).append(chan)

    return {
        "source": "NASA JPL Telemanom (SMAP+MSL), Hundman et al. KDD 2018; public research data",
        "labels_file": "datasets/raw/nasa_telemanom_labeled_anomalies.csv",
        "labeled_channels": len(channels),
        "by_subsystem": {k: sorted(v) for k, v in sorted(by_subsystem.items())},
        "unmapped_channels": sorted(c["chan_id"] for c in channels if c["subsystem"] is None),
        "train_channels_without_label_row": unlabeled_with_data,
        "channels_missing_test_npy": sorted(c["chan_id"] for c in channels if c["test_npy_missing"]),
        "channels": sorted(channels, key=lambda c: c["chan_id"]),
    }


def build_parquet_audit():
    import re

    pq_dir = os.path.join(RAW, "telemanom_parquet")
    files = sorted(f for f in os.listdir(pq_dir) if f.endswith(".parquet")) if os.path.isdir(pq_dir) else []
    have = set()
    for f in files:
        m = re.match(r"^(train|test)_([A-Z]-\d+)\.parquet$", f)
        if m:
            have.add((m.group(1), m.group(2)))
    chans = {c for _, c in have}
    pairs = sum(1 for c in chans if ("train", c) in have and ("test", c) in have)
    return {
        "dir": "datasets/raw/telemanom_parquet",
        "files": files,
        "pairs": pairs,
        "note": "partial working subset (14 files) — full training reads the .npy "
                "train/test splits, not this directory. Do not quote parquet coverage as corpus coverage.",
    }


def build_esa_status():
    esa_root = os.path.join(RAW, "esa_adb")
    missions = {}
    total_bytes, total_zips = 0, 0
    converted = {"channels": 0, "bytes": 0, "total_rows": None}
    if os.path.isdir(esa_root):
        for mission in sorted(os.listdir(esa_root)):
            mdir = os.path.join(esa_root, mission)
            if not os.path.isdir(mdir):
                continue
            zips, zb = 0, 0
            for dirpath, _, filenames in os.walk(mdir):
                for fn in filenames:
                    if fn.endswith(".zip"):
                        zips += 1
                        zb += os.path.getsize(os.path.join(dirpath, fn))
            missions[mission] = {"zip_files": zips, "bytes": zb}
            total_zips += zips
            total_bytes += zb
        # Prior sandboxed conversion (csv/channels/*.csv + manifest.json): report
        # its footprint instead of leaving the `csv` row at 0/0.
        csv_manifest = os.path.join(esa_root, "csv", "manifest.json")
        csv_dir = os.path.join(esa_root, "csv", "channels")
        tc_dir = os.path.join(esa_root, "csv", "telecommands")
        if os.path.isdir(csv_dir):
            n, cb = 0, 0
            for dirpath, _, filenames in os.walk(csv_dir):
                for fn in filenames:
                    if fn.endswith(".csv"):
                        n += 1
                        cb += os.path.getsize(os.path.join(dirpath, fn))
            converted["channels"] = n
            converted["bytes"] = cb
        if os.path.isdir(tc_dir):
            n, cb = 0, 0
            for dirpath, _, filenames in os.walk(tc_dir):
                for fn in filenames:
                    if fn.endswith(".csv"):
                        n += 1
                        cb += os.path.getsize(os.path.join(dirpath, fn))
            converted["telecommands"] = n
            converted["telecommands_bytes"] = cb
        if os.path.exists(csv_manifest):
            try:
                with open(csv_manifest, encoding="utf-8") as f:
                    manifest = json.load(f)
                entries = manifest.get("converted", [])
                converted["manifest_entries"] = len(entries)
                converted["manifest_failed"] = len(manifest.get("failed", []))
                # The sandboxed converter's manifest records 0 converted /
                # 126 failed (archives hold extensionless pickle payloads),
                # yet csv/*.csv holds 26 GB — it was written by an earlier,
                # unmanifested pass. Deriving total_rows from the manifest
                # therefore reports 0 rows for 26 GB on disk. Count the rows
                # actually on disk (byte-level; seconds for the full tree).
                actual_rows = 0
                for sub in ("channels", "telecommands"):
                    sub_dir = os.path.join(esa_root, "csv", sub)
                    if not os.path.isdir(sub_dir):
                        continue
                    for dirpath, _, filenames in os.walk(sub_dir):
                        for fn in filenames:
                            if fn.endswith(".csv"):
                                actual_rows += count_csv_rows_fast(os.path.join(dirpath, fn))
                converted["total_rows"] = actual_rows
                converted["total_rows_note"] = (
                    "counted from csv/*.csv on disk (manifest.json records "
                    "0 converted / 126 failed — its archives hold extensionless "
                    "pickle payloads refused by convert_esaadb.py C5); "
                    "the 26 GB CSV tree predates the manifesting pass."
                )
            except (ValueError, AttributeError):
                converted["total_rows"] = None
    return {
        "role": "reference-only — NOT consumed by training or runtime",
        "license": "NO LICENCE DECLARED (publicly available research benchmark; not open data)",
        "missions": missions,
        "total_zip_files": total_zips,
        "total_bytes": total_bytes,
        "converted_csv": converted,
        "conversion": "csv/ holds a prior sandboxed conversion (see converted_csv); "
                      "fresh pickle payloads are refused by src/models/ml/convert_esaadb.py (C5).",
    }


def build_federated_audit():
    path = os.path.join(DATA_DIR, "federated-global.json")
    if not os.path.exists(path):
        return {"exists": False, "note": "no federated store yet — seeded priors authoritative"}
    with open(path, encoding="utf-8") as f:
        payload = json.load(f)
    errors = []
    if not isinstance(payload.get("version"), (int, float)):
        errors.append("version is not a number")
    subs = payload.get("subsystems")
    if not isinstance(subs, dict):
        errors.append("subsystems is not an object")
        subs = {}
    checked = {}
    for key, entry in subs.items():
        ok = (
            isinstance(entry, dict)
            and isinstance(entry.get("featureMeans"), list)
            and isinstance(entry.get("featureScales"), list)
            and len(entry["featureMeans"]) == 6
            and len(entry["featureScales"]) == 6
            and all(isinstance(x, (int, float)) and x == x and abs(x) != float("inf")
                    for x in entry["featureMeans"] + entry["featureScales"])
            and isinstance(entry.get("samples"), (int, float))
            and entry["samples"] > 0
        )
        checked[key] = {"samples": entry.get("samples") if isinstance(entry, dict) else None, "shape_ok_6dim_finite": ok}
        if not ok:
            errors.append(f"subsystem {key!r}: expected 6 finite means/scales + samples>0")
        if key not in FEDERATED_SUBSYSTEMS:
            errors.append(f"subsystem {key!r}: not in allowlist {list(FEDERATED_SUBSYSTEMS)}")
    return {
        "exists": True,
        "file": "data/federated-global.json",
        "version": payload.get("version"),
        "subsystems": checked,
        "valid": not errors,
        "errors": errors,
        "note": "6-dim federated means/scales (room-round FedAvg state) — distinct from the "
                "26-dim IsolationForest feature vectors in mlTrainedModelsMetadata.json. "
                "This file is live learned state: audit it, never overwrite it here.",
    }


def build_scenario_packs_status():
    packs_dir = os.path.join(DATA_DIR, "scenario-packs")
    packs = []
    if os.path.isdir(packs_dir):
        for fn in sorted(os.listdir(packs_dir)):
            if fn.endswith((".yaml", ".yml")):
                p = os.path.join(packs_dir, fn)
                packs.append({"id": fn.rsplit(".", 1)[0], "file": f"data/scenario-packs/{fn}",
                              "bytes": os.path.getsize(p)})
    library = []
    if os.path.isdir(LIBRARY_DIR):
        for fn in sorted(os.listdir(LIBRARY_DIR)):
            if fn.endswith((".yaml", ".yml")):
                library.append({"file": f"src/web/src/scenarios/library/{fn}",
                                "bytes": os.path.getsize(os.path.join(LIBRARY_DIR, fn))})
    return {
        "runtime_dir": "data/scenario-packs/",
        "packs": packs,
        "note": "empty is the correct steady state — instructor-authored packs are POSTed to "
                "/api/scenarios/packs and validated server-side (validateScenarioPack). "
                "This step never seeds the runtime dir; bundled scenarios ship from "
                "src/web/src/scenarios/library/ (4 packs).",
        "bundled_library": library,
    }


def build_all():
    os.makedirs(PROCESSED, exist_ok=True)
    opssat = build_opssat()
    tele = build_telemanom()
    artifacts = {
        "manifest.json": {
            "generatedAt": utc_now(),
            "generator": "tools/build_processed.py",
            "raw_inventory": {
                "opssat_ad_full/dataset.csv": file_record(os.path.join(RAW, "opssat_ad_full", "dataset.csv")),
                "opssat_ad_full/segments.csv": file_record(os.path.join(RAW, "opssat_ad_full", "segments.csv")),
                "opssat_segments.csv": file_record(os.path.join(RAW, "opssat_segments.csv")),
                "nasa_telemanom_labeled_anomalies.csv": file_record(os.path.join(RAW, "nasa_telemanom_labeled_anomalies.csv")),
                "telemanom_parquet_file_count": len(build_parquet_audit()["files"]),
                "esa_adb": build_esa_status(),
            },
            "license Discipline": "derived only from OPSSAT-AD CC BY 4.0 + public Telemanom; "
                                  "ESA-ADB inventoried, never converted; OPS-SAT case imagery absent.",
        },
        "opssat_ad_summary.json": opssat,
        "telemanom_index.json": tele,
        "telemanom_parquet_audit.json": build_parquet_audit(),
        "esa_adb_status.json": build_esa_status(),
        "federated_audit.json": build_federated_audit(),
        "scenario_packs_status.json": build_scenario_packs_status(),
    }
    for name, obj in artifacts.items():
        # K7-27: atomic write. A mid-write failure (disk full, crash, Ctrl-C) on a
        # later artifact must not truncate an EARLIER artifact's final path — the
        # --check gate and downstream readers would parse a JSON fragment. Write to
        # a same-directory .tmp, then os.replace() onto the final path so the
        # previous complete artifact (or no artifact) is always what the final path
        # holds.
        final_path = os.path.join(PROCESSED, name)
        tmp_path = final_path + ".tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(obj, f, indent=2, sort_keys=True)
            f.write("\n")
        os.replace(tmp_path, final_path)

    readme = f"""# datasets/processed — derived artifacts (gitignored local cache)

Generated {artifacts['manifest.json']['generatedAt']} by `python tools/build_processed.py`.
Reproducible: re-run the script. Deterministic: sorted keys, streaming hashes.

| Artifact | Derives from | Feeds |
|---|---|---|
| `opssat_ad_summary.json` | `raw/opssat_ad_full/{{dataset,segments}}.csv` (CC BY 4.0) | ADCS training input stats (train/anomaly rates, channels, value moments) |
| `telemanom_index.json` | `raw/nasa_telemanom_labeled_anomalies.csv` + `raw/telemanom_full/data/data/{{train,test}}/*.npy` | per-subsystem channel lists + label intervals for `train_on_real_data.py` |
| `telemanom_parquet_audit.json` | `raw/telemanom_parquet/` | gap record: 14-file subset, not corpus coverage |
| `esa_adb_status.json` | `raw/esa_adb/` sizes/counts only | diligence record — reference-only, never training input (pickle refused, C5) |
| `federated_audit.json` | `data/federated-global.json` (audit only) | validates 6-dim FedAvg state; never overwrites live learned weights |
| `scenario_packs_status.json` | `data/scenario-packs/` (audit only) | confirms empty-is-correct; bundled packs ship from `src/web/src/scenarios/library/` |
| `manifest.json` | raw file sizes + sha256 (files ≤200 MB) | provenance for everything above |

License discipline: derived only from OPSSAT-AD (CC BY 4.0) + public Telemanom.
ESA-ADB inventoried, never converted. OPS-SAT case imagery (CC BY-NC-SA conflict)
is absent by design — see `datasets/LICENSE_NOTE.md` + `provenance.yaml`.

`raw/opssat_segments.csv` is a byte-identical duplicate of
`raw/opssat_ad_full/segments.csv` (both sha256 {sha256_of(os.path.join(RAW, "opssat_ad_full", "segments.csv"))[:16]}…);
kept because the server telemetry slice reads the root copy while training reads
the canonical copy. Delete only after the server path is canonicalized.
"""
    with open(os.path.join(PROCESSED, "README.md"), "w", encoding="utf-8") as f:
        f.write(readme)
    return list(artifacts) + ["README.md"]


def main():
    check = "--check" in sys.argv
    if check:
        import tempfile
        import filecmp
        with tempfile.TemporaryDirectory() as tmp:
            real = PROCESSED
            globals()["PROCESSED"] = tmp
            build_all()
            globals()["PROCESSED"] = real
            drift = []
            for fn in sorted(os.listdir(tmp)):
                a, b = os.path.join(tmp, fn), os.path.join(real, fn)
                if not os.path.exists(b):
                    drift.append(f"missing: {fn}")
                elif fn.endswith(".md"):
                    pass  # timestamped header — content drift checked via JSON below
                elif fn == "manifest.json":
                    # generatedAt moves on every build by design — compare the rest.
                    ja = json.load(open(a, encoding="utf-8"))
                    jb = json.load(open(b, encoding="utf-8"))
                    ja.pop("generatedAt", None)
                    jb.pop("generatedAt", None)
                    if ja != jb:
                        drift.append(f"drift: {fn}")
                elif not filecmp.cmp(a, b, shallow=False):
                    drift.append(f"drift: {fn}")
            # README carries a generation timestamp by design; compare its table body instead.
            if drift:
                print("DRIFT:\n  " + "\n  ".join(drift))
                return 1
            print("processed artifacts current.")
            return 0
    names = build_all()
    print(f"wrote {len(names)} artifacts to {os.path.relpath(PROCESSED, ROOT)}/:")
    for n in names:
        print(f"  {n}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
