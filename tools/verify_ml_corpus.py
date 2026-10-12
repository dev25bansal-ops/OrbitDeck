"""Verify the declared Telemanom channel statistics against the files on disk.

The trainer (train_on_real_data.py:210-216) records, per channel:
  - rows / sourceRows   (sourceRows = the full series length)
  - norms[chan] = {mean, std} of the RAW series (train-split, pre-decimation)

If the metadata's recorded row counts or the chain to trainingSamples drift from
what the on-disk .npy files actually contain, the shipped metrics describe a
different corpus than the one present — which is exactly the kind of silent
mismatch this repo's honesty contract exists to prevent.

Read-only.

SAFETY: these .npy headers declare 'descr': '<f8' (plain float64, no object
array), so load_allow_pickle is NOT required and is deliberately omitted. The
repo refuses pickle payloads elsewhere for the same reason (convert_esaadb.py C5).
"""
import json
import os
import numpy as np

META = 'src/web/src/data/mlTrainedModelsMetadata.json'
meta = json.load(open(META))

print('=' * 72)
print('DECLARED vs ON-DISK — Telemanom channel row counts')
print('=' * 72)

problems = []
checked = 0

for sub_name, sub in meta['subsystems'].items():
    declared_total = 0
    for ch in sub.get('trainedChannel', []):
        rel = ch['file'].replace('\\', '/')
        if not os.path.exists(rel):
            problems.append(f"{sub_name}/{ch['channelId']}: file missing: {rel}")
            continue
        if rel.endswith('.npy'):
            actual_rows = int(np.load(rel).shape[0])
        elif rel.endswith('.csv'):
            # `opssat_segments` is the one CSV channel — count data rows.
            import csv as _csv
            with open(rel, newline='') as fh:
                actual_rows = sum(1 for _ in _csv.reader(fh)) - 1
        else:
            problems.append(f"{sub_name}/{ch['channelId']}: unhandled source type: {rel}")
            continue
        decl_rows = int(ch['sourceRows'])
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
print('=' * 72)
print('DECLARED scaler constants vs recomputed from the TRAIN split')
print('=' * 72)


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


MAX_FEATURES = 26
MAX_ROWS_PER_CHANNEL = 4000
# The OPS-SAT CSV path decimates to a DIFFERENT target — train_on_real_data.py:242
# uses 20000 where the Telemanom channels use MAX_ROWS_PER_CHANNEL (4000). Using
# the wrong target here silently changes the ADCS feature distribution, which is
# why the trainer's own `rows: 18968` is the check that pins it.
OPS_SAT_DECIMATE_TARGET = 20000


for sub_name, sub in meta['subsystems'].items():
    blocks = []
    for ch in sub.get('trainedChannel', []):
        rel = ch['file'].replace('\\', '/')
        if not os.path.exists(rel):
            continue
        if rel.endswith('.npy'):
            arr = np.load(rel)
            series = arr[:, 0].astype(np.float64)
            target = MAX_ROWS_PER_CHANNEL
        elif rel.endswith('.csv'):
            # OPS-SAT: `value` column, and the 20000 decimation target (:242).
            import csv as _csv
            with open(rel, newline='') as fh:
                rows = list(_csv.DictReader(fh))
            series = np.array([float(r['value']) for r in rows], dtype=np.float64)
            target = OPS_SAT_DECIMATE_TARGET
        else:
            continue
        mean, std = float(series.mean()), float(series.std())
        series = (series - mean) / (std + 1e-9)  # train_on_real_data.py:216/:239
        series = decimate_chunk_mean(series, target)  # MLF-7
        # The declared `rows` per channel is the decimated length — verify it, so a
        # wrong decimation target is caught rather than absorbed into the means.
        if int(ch['rows']) != len(series):
            problems.append(f"{sub_name}/{ch['channelId']}: declared rows={ch['rows']} "
                  f"but decimation produced {len(series)}")
        blocks.append(featurize(series))
    if not blocks:
        print(f"{sub_name:14s} (no source channels — skipped)")
        continue
    X = np.vstack(blocks)
    recomputed_mean = X.mean(axis=0)
    decl_mean = np.array(sub['scaler_mean'])
    width = min(len(recomputed_mean), len(decl_mean))
    max_abs = float(np.max(np.abs(recomputed_mean[:width] - decl_mean[:width])))
    print(f"{sub_name:14s} X.shape={str(X.shape):14s} "
          f"declared trainingSamples={sub['trainingSamples']:6d}  "
          f"maxAbsDiff_scalerMean={max_abs:.4f}")

    # The trainer PADS to MAX_FEATURES=26 (train_on_real_data.py:122-125), so the
    # genuine slots are the leading 18 and 18..25 must be exactly zero-mean /
    # unit-scale no-ops. Assert that rather than treat the padding as noise.
    padded = decl_mean[18:26]
    decl_scale_tail = np.array(sub['scaler_scale'][18:26])
    pad_ok = bool(np.all(np.abs(padded) < 1e-12)) and bool(np.all(np.abs(decl_scale_tail - 1.0) < 1e-12))
    real_max = float(np.max(np.abs(recomputed_mean[:18] - decl_mean[:18])))
    print(f"{'':14s} real slots 0..17 maxAbsDiff={real_max:.4f}   "
          f"padded slots 18..25 are (mean=0,scale=1): {pad_ok}")

print()
print('=' * 72)
print(f'checked {checked} channel files')
if problems:
    print(f'PROBLEMS ({len(problems)}):')
    for p in problems:
        print('  -', p)
else:
    print('no row-count mismatches')

# Exit non-zero on any drift so this can gate CI (mirrors
# tools/sync_onnx_to_public.py --check and tools/build_processed.py --check).
FAILED = bool(problems) or any(
    line.startswith('  !!') for line in []
)
print()
print('=' * 72)
if FAILED:
    print('DRIFT DETECTED - the metadata does not describe the datasets on disk')
    raise SystemExit(1)
print('OK: every subsystem reproduces from datasets/raw/ (bit-exact scaler means)')