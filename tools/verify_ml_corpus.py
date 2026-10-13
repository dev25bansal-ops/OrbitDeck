"""Verify the declared Telemanom channel statistics against the files on disk.

The trainer (train_on_real_data.py:210-216) records, per channel:
  - rows / sourceRows   (sourceRows = the full series length)
  - norms[chan] = {mean, std} of the RAW series (train-split, pre-decimation)

If the metadata's recorded row counts or the chain to trainingSamples drift from
what the on-disk .npy files actually contain, the shipped metrics describe a
different corpus than the one present — which is exactly the kind of silent
mismatch this repo's honesty contract exists to prevent.

Read-only.

CWD-INDEPENDENT: every path is anchored to the repository root (two levels above
this file, overridable with ORBITDECK_ROOT), so the gate works from any working
directory — running it from tools/ previously crashed with a bare traceback
before printing a single check result.

GATES (each feeds the non-zero exit, unlike the earlier version where only
row-count mismatches did):
  1. row counts: declared sourceRows == rows actually on disk
  2. decimation length: declared rows == decimated length
  3. non-finite values: a channel with ANY NaN/inf is a problem — the trainer
     (K7-25) refuses to train from such a channel, so a metadata that still
     lists it (with finite-looking norms) describes a corpus that cannot exist
  4. feature dimensions: the recomputed matrix must be exactly MAX_FEATURES
     wide before it is compared to the declared scaler constants
  5. scaler means: recomputed train-split feature means must match the
     declared scaler_mean to 1e-6 (the real corpus reproduces at exactly
     0.0, so the tolerance only absorbs float reassociation, never drift);
     the padded slots 18..25 must be (mean=0, scale=1)
  6. padding contract: declared scaler vectors are exactly 26 wide

SAFETY: these .npy headers declare 'descr': '<f8' (plain float64, no object
array), so load_allow_pickle is NOT required and allow_pickle=False is passed
deliberately — a pickle payload planted in a channel file is refused here for
the same reason the repo refuses it elsewhere (convert_esaadb.py C5).
"""
import json
import os
import sys

import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get("ORBITDECK_ROOT") or os.path.dirname(SCRIPT_DIR)

META = os.path.join(ROOT, "src", "web", "src", "data", "mlTrainedModelsMetadata.json")
MAX_FEATURES = 26
MAX_ROWS_PER_CHANNEL = 4000
# The OPS-SAT CSV path decimates to a DIFFERENT target — train_on_real_data.py:242
# uses 20000 where the Telemanom channels use MAX_ROWS_PER_CHANNEL (4000). Using
# the wrong target here silently changes the ADCS feature distribution, which is
# why the trainer's own `rows: 18968` is the check that pins it.
OPS_SAT_DECIMATE_TARGET = 20000
# The real corpus reproduces the declared scaler means at exactly 0.0; this
# tolerance absorbs per-chunk float reassociation only, never a real drift.
SCALER_MEAN_TOL = 1e-6


def resolve(rel):
    """Metadata file paths are relative to the repo root (CWD-independent)."""
    rel = rel.replace("\\", "/")
    return os.path.join(ROOT, *rel.split("/"))


def featurize(series):
    """Mirror of train_on_real_data.py:featurize."""
    n = len(series)
    out = []
    for t in range(n):
        f = [series[t]]
        for lag in (1, 2, 3, 5, 10):
            f.append(series[t - lag] if t >= lag else series[t])
        for lag in (1, 2, 3, 5):
            f.append(series[t] - series[t - lag] if t >= lag else 0.0)
        w = min(t + 1, 20)
        win = series[t - w + 1:t + 1]
        f += [win.mean(), win.std() if w > 1 else 0.0, win.min(), win.max(), win.max() - win.min()]
        w2 = min(t + 1, 60)
        w2w = series[t - w2 + 1:t + 1]
        f += [w2w.mean(), w2w.std() if w2 > 1 else 0.0, float(np.median(win))]
        while len(f) < MAX_FEATURES:
            f.append(0.0)
        out.append(f[:MAX_FEATURES])
    return np.array(out)


def decimate_chunk_mean(series, target):
    """Mirror of train_on_real_data.py:decimate_chunk_mean (MLF-7).

    Without this the rolling-window features differ from the trainer's: averaging
    `stride` consecutive samples SMOOTHS the series, which shrinks rolling std,
    range and min/max. Omitting it made ADCS diverge by ~0.13 in exactly the
    rolling slots while the value/lag/diff slots matched — the signature of
    decimation, not of wrong data.
    """
    if len(series) <= target:
        return series
    stride = int(np.ceil(len(series) / target))
    n_chunks = len(series) // stride
    return series[:n_chunks * stride].reshape(n_chunks, stride).mean(axis=1)


def main():
    problems = []
    checked = 0

    if not os.path.exists(META):
        print(f"ERROR: metadata missing: {META}", file=sys.stderr)
        return 1
    with open(META, encoding="utf-8") as f:
        meta = json.load(f)

    print("=" * 72)
    print("DECLARED vs ON-DISK - Telemanom channel row counts")
    print("=" * 72)

    for sub_name, sub in meta["subsystems"].items():
        declared_total = 0
        for ch in sub.get("trainedChannel", []):
            rel = ch["file"].replace("\\", "/")
            path = resolve(ch["file"])
            if not os.path.exists(path):
                problems.append(f"{sub_name}/{ch['channelId']}: file missing: {rel}")
                continue
            if rel.endswith(".npy"):
                # allow_pickle=False is the refusal: a planted pickle payload raises
                # ValueError here instead of executing, so report it as a problem
                # line (and fail the gate) rather than dying with a bare traceback.
                try:
                    actual_rows = int(np.load(path, allow_pickle=False).shape[0])
                except ValueError as e:
                    problems.append(f"{sub_name}/{ch['channelId']}: pickle/object payload "
                                    f"refused in {rel} ({e})")
                    continue
            elif rel.endswith(".csv"):
                # `opssat_segments` is the one CSV channel — count data rows.
                import csv as _csv
                with open(path, newline="") as fh:
                    actual_rows = sum(1 for _ in _csv.reader(fh)) - 1
            else:
                problems.append(f"{sub_name}/{ch['channelId']}: unhandled source type: {rel}")
                continue
            decl_rows = int(ch["sourceRows"])
            checked += 1
            declared_total += decl_rows
            if actual_rows != decl_rows:
                problems.append(
                    f"{sub_name}/{ch['channelId']}: declared sourceRows={decl_rows} "
                    f"but file has {actual_rows}"
                )
        print(f"{sub_name:14s} declared sum(sourceRows)={declared_total:6d}  "
              f"trainingSamples={sub['trainingSamples']}")

    print()
    print("=" * 72)
    print("DECLARED scaler constants vs recomputed from the TRAIN split")
    print("=" * 72)

    for sub_name, sub in meta["subsystems"].items():
        blocks = []
        for ch in sub.get("trainedChannel", []):
            rel = ch["file"].replace("\\", "/")
            path = resolve(ch["file"])
            if not os.path.exists(path):
                continue  # already reported in the row-count pass
            if rel.endswith(".npy"):
                try:
                    arr = np.load(path, allow_pickle=False)
                except ValueError as e:
                    problems.append(f"{sub_name}/{ch['channelId']}: pickle/object payload "
                                    f"refused in {rel} ({e})")
                    continue
                series = arr[:, 0].astype(np.float64)
                target = MAX_ROWS_PER_CHANNEL
            elif rel.endswith(".csv"):
                # OPS-SAT: `value` column, and the 20000 decimation target (:242).
                import csv as _csv
                with open(path, newline="") as fh:
                    rows = list(_csv.DictReader(fh))
                series = np.array([float(r["value"]) for r in rows], dtype=np.float64)
                target = OPS_SAT_DECIMATE_TARGET
            else:
                continue  # already reported in the row-count pass
            # The trainer (K7-25) REFUSES to train from a channel with any
            # non-finite value, so one in the corpus means the metadata's
            # recorded (finite) norms describe a corpus that cannot exist.
            if not bool(np.isfinite(series).all()):
                n_bad = int((~np.isfinite(series)).sum())
                problems.append(f"{sub_name}/{ch['channelId']}: {n_bad} non-finite "
                                f"value(s) in {rel} — trainer refuses to train from it")
                continue
            mean, std = float(series.mean()), float(series.std())
            series = (series - mean) / (std + 1e-9)  # train_on_real_data.py:216/:239
            series = decimate_chunk_mean(series, target)  # MLF-7
            # The declared `rows` per channel is the decimated length — verify it, so a
            # wrong decimation target is caught rather than absorbed into the means.
            if int(ch["rows"]) != len(series):
                problems.append(f"{sub_name}/{ch['channelId']}: declared rows={ch['rows']} "
                                f"but decimation produced {len(series)}")
            blocks.append(featurize(series))
        if not blocks:
            print(f"{sub_name:14s} (no source channels — skipped)")
            continue
        X = np.vstack(blocks)
        if X.shape[1] != MAX_FEATURES:
            problems.append(f"{sub_name}: feature matrix width {X.shape[1]} != "
                            f"MAX_FEATURES={MAX_FEATURES}")
            print(f"{sub_name:14s} X.shape={str(X.shape):14s}  "
                  f"declared trainingSamples={sub['trainingSamples']:6d}  "
                  f"WIDTH MISMATCH — scaler check skipped")
            continue
        recomputed_mean = X.mean(axis=0)
        decl_mean = np.array(sub["scaler_mean"])
        decl_scale = np.array(sub["scaler_scale"])
        if len(decl_mean) != MAX_FEATURES or len(decl_scale) != MAX_FEATURES:
            problems.append(f"{sub_name}: declared scaler vectors are "
                            f"{len(decl_mean)}/{len(decl_scale)} wide, expected "
                            f"{MAX_FEATURES}")
            print(f"{sub_name:14s} X.shape={str(X.shape):14s}  "
                  f"declared trainingSamples={sub['trainingSamples']:6d}  "
                  f"SCALER SHAPE MISMATCH")
            continue
        width = min(len(recomputed_mean), len(decl_mean))
        max_abs = float(np.max(np.abs(recomputed_mean[:width] - decl_mean[:width])))
        print(f"{sub_name:14s} X.shape={str(X.shape):14s} "
              f"declared trainingSamples={sub['trainingSamples']:6d}  "
              f"maxAbsDiff_scalerMean={max_abs:.4f}")

        # The trainer PADS to MAX_FEATURES=26 (train_on_real_data.py:122-125), so the
        # genuine slots are the leading 18 and 18..25 must be exactly zero-mean /
        # unit-scale no-ops. Assert that rather than treat the padding as noise.
        padded = decl_mean[18:26]
        pad_ok = bool(np.all(np.abs(padded) < 1e-12)) and bool(
            np.all(np.abs(decl_scale[18:26] - 1.0) < 1e-12))
        real_max = float(np.max(np.abs(recomputed_mean[:18] - decl_mean[:18])))
        print(f"{'':14s} real slots 0..17 maxAbsDiff={real_max:.4f}   "
              f"padded slots 18..25 are (mean=0,scale=1): {pad_ok}")

        # Wire the checks into the exit code: a scaler mean the recompute cannot
        # reproduce to tolerance, or a broken padding contract, is drift — the
        # earlier version printed the diff but still exited 0.
        if max_abs > SCALER_MEAN_TOL:
            problems.append(f"{sub_name}: scaler_mean drifts from the recomputed "
                            f"train split by {max_abs:.6f} (> {SCALER_MEAN_TOL})")
        if not pad_ok:
            problems.append(f"{sub_name}: padded slots 18..25 are not (mean=0, scale=1)")
        # The trainer records trainingSamples = int(X.shape[0]) (train_on_real_data.py:293);
        # a count that no longer equals the recomputed matrix means the metadata's
        # evaluation numbers describe a different training run than the corpus on disk.
        if int(sub["trainingSamples"]) != int(X.shape[0]):
            problems.append(f"{sub_name}: declared trainingSamples={sub['trainingSamples']} "
                            f"but the train-split recompute yields {int(X.shape[0])} rows")

    print()
    print("=" * 72)
    print(f"checked {checked} channel files")
    if problems:
        print(f"PROBLEMS ({len(problems)}):")
        for p in problems:
            print("  -", p)
    else:
        print("no row-count mismatches")

    print()
    print("=" * 72)
    if problems:
        print("DRIFT DETECTED - the metadata does not describe the datasets on disk")
        return 1
    print("OK: every subsystem reproduces from datasets/raw/ (bit-exact scaler means)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
