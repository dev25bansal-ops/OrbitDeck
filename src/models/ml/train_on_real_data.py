"""
OrbitDeck Model Retraining Pipeline — Real Data Edition
=========================================================
Trains 4 subsystem IsolationForest detectors on REAL downloaded agency data,
then exports:
  1. joblib bundles (scaler + model)   -> src/models/ml/*.joblib
  2. ONNX graphs for browser inference -> src/models/ml/onnx/*.onnx
  3. Feature metadata for the frontend -> src/web/src/data/mlTrainedModelsMetadata.json
     (includes per-detector trainedChannel, train-time normalization constants,
     labeled-test evaluation metrics, and ONNX/sklearn parity results)
  4. A12/H1 evidence chain: after writing the metadata, the deployed browser copies
     (src/web/public/models/onnx/) are synced byte-identically from src/models/ml/onnx
     and {file, bytes, sha256} digests are recorded under onnx.deployedDigests — via
     tools/sync_onnx_to_public.py (CI gate: `python tools/sync_onnx_to_public.py --check`).

Data sources (all real, downloaded):
  - NASA Telemanom: datasets/raw/telemanom_full/data/data/train/*.npy (82 channels, SMAP+MSL)
  - NASA Telemanom labels: datasets/raw/nasa_telemanom_labeled_anomalies.csv (test-split anomaly_sequences)
  - ESA OPS-SAT-AD: datasets/raw/opssat_ad_full/segments.csv (303,493 rows)

Subsystem mapping (channel prefix -> subsystem):
  A-*  (SMAP Attitude)      -> ADCS
  P-*  (SMAP Power)         -> POWER_EPS
  E-*  (SMAP Electrical)    -> POWER_EPS
  T-*  (SMAP Thermal)       -> THERMAL
  M-*  (MSL Mobility/other) -> SENSOR_SOLAR
  S-*  (SMAP SOH)           -> SENSOR_SOLAR
  D-*  (SMAP Data)          -> SENSOR_SOLAR
  R-*  (SMAP RF)            -> SENSOR_SOLAR
  G-*  (SMAP GNC)           -> ADCS
  F-*  (MSL FDIR)           -> THERMAL
  C-*  (MSL Comms)          -> SENSOR_SOLAR
"""
import argparse
import ast
import datetime as _dt
import json
import os

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score, f1_score, precision_score, recall_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

# --- MLF-1: repo-root anchoring -------------------------------------------------
# The repo restructure moved this script to src/models/ml/ while datasets live at
# <root>/datasets and the web app at <root>/src/web. The old ROOT (3x dirname from
# __file__) resolved to src/ and pointed TELEMANOM_TRAIN / META_OUT at paths that
# no longer exist. Anchor ROOT by a bounded walk-up to the directory containing
# 'datasets' (ORBITDECK_ROOT env var overrides), then derive every path from it.
def find_repo_root() -> str:
    env = os.environ.get("ORBITDECK_ROOT")
    if env:
        return os.path.abspath(env)
    here = os.path.dirname(os.path.abspath(__file__))
    d = here
    for _ in range(6):  # bounded: src/models/ml -> src/models -> src -> <root>
        if os.path.isdir(os.path.join(d, "datasets")):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    raise FileNotFoundError(
        "Could not locate the OrbitDeck repo root (no 'datasets' dir found walking up "
        f"from {here}). Set the ORBITDECK_ROOT environment variable explicitly."
    )


ROOT = find_repo_root()
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
TELEMANOM_TRAIN = os.path.join(ROOT, "datasets", "raw", "telemanom_full", "data", "data", "train")
TELEMANOM_TEST = os.path.join(ROOT, "datasets", "raw", "telemanom_full", "data", "data", "test")  # MLF-2 eval split
LABELS_CSV = os.path.join(ROOT, "datasets", "raw", "nasa_telemanom_labeled_anomalies.csv")        # MLF-2 ground truth
OPSSAT_SEGMENTS = os.path.join(ROOT, "datasets", "raw", "opssat_ad_full", "segments.csv")
MODELS_OUT = SCRIPT_DIR  # joblib bundles live next to this script: src/models/ml/
ONNX_OUT = os.path.join(MODELS_OUT, "onnx")
META_OUT = os.path.join(ROOT, "src", "web", "src", "data", "mlTrainedModelsMetadata.json")

os.makedirs(ONNX_OUT, exist_ok=True)

CHANNEL_MAP = {
    'A': 'ADCS', 'G': 'ADCS',
    'P': 'POWER_EPS', 'E': 'POWER_EPS',
    'T': 'THERMAL', 'F': 'THERMAL',
    'M': 'SENSOR_SOLAR', 'S': 'SENSOR_SOLAR', 'D': 'SENSOR_SOLAR',
    'R': 'SENSOR_SOLAR', 'C': 'SENSOR_SOLAR',
}

MAX_FEATURES = 26  # pad/truncate each channel to 26 dims (channel value + lags + diffs + rolling stats)
MAX_ROWS_PER_CHANNEL = 4000

def featurize(series: np.ndarray) -> np.ndarray:
    """Build a 26-dim feature vector per timestep: value, lags, diffs, rolling stats."""
    n = len(series)
    feats = np.zeros((n, MAX_FEATURES), dtype=np.float64)
    for t in range(n):
        # K7-26: the previous `v = series[:t + 1]` was dead -- nothing below reads it,
        # yet it re-sliced the whole prefix on every timestep. Deleted outright so
        # this loop is O(n) and the rolling windows below are the only allocation.
        f = []
        f.append(series[t])                                   # current value
        for lag in (1, 2, 3, 5, 10):                          # lags
            f.append(series[t - lag] if t >= lag else series[t])
        for lag in (1, 2, 3, 5):                              # diffs
            f.append(series[t] - series[t - lag] if t >= lag else 0.0)
        w = min(t + 1, 20)
        window = series[t - w + 1:t + 1]
        f.append(window.mean())                               # rolling mean
        f.append(window.std() if w > 1 else 0.0)              # rolling std
        f.append(window.min())
        f.append(window.max())
        f.append((window.max() - window.min()))               # range
        w2 = min(t + 1, 60)
        w2win = series[t - w2 + 1:t + 1]
        f.append(w2win.mean())
        f.append(w2win.std() if w2 > 1 else 0.0)
        f.append(np.median(window))
        # pad to 26
        while len(f) < MAX_FEATURES:
            f.append(0.0)
        feats[t] = f[:MAX_FEATURES]
    return feats

def decimate_chunk_mean(series: np.ndarray, target: int) -> np.ndarray:
    """MLF-7: fixed-stride chunk-mean decimation (replaces np.linspace index picking).

    np.linspace picked scattered individual samples, so consecutive retained points
    spanned an irregular number of original timesteps — which corrupts the lag and
    rolling-window features (they assume a consistent time step between rows).
    Chunk-mean decimation keeps a constant stride: every output row is the mean of
    `stride` consecutive input samples, so the effective time step stays uniform.
    """
    if len(series) <= target:
        return series
    stride = int(np.ceil(len(series) / target))
    n_chunks = len(series) // stride
    return series[:n_chunks * stride].reshape(n_chunks, stride).mean(axis=1)

def label_sequences(row) -> list:
    """Parse one labels-CSV row's `anomaly_sequences` into (start, end) pairs.

    D-07: the labels file previously carried two conflicting P-2 rows; malformed
    or out-of-range intervals now fail fast instead of silently skewing the
    published evaluation numbers.
    """
    chan = row["chan_id"]
    try:
        seqs = ast.literal_eval(str(row["anomaly_sequences"]))
        out = [(int(s), int(e)) for s, e in seqs]
    except (ValueError, SyntaxError, TypeError) as exc:
        raise ValueError(
            f"labels CSV row {chan}: unparseable anomaly_sequences "
            f"{row['anomaly_sequences']!r}"
        ) from exc
    n = int(row["num_values"])
    for s, e in out:
        if not (0 <= s <= e < n):
            raise ValueError(
                f"labels CSV row {chan}: interval [{s}, {e}] outside [0, {n})"
            )
    return out

def load_labels() -> pd.DataFrame:
    """Load and validate the Telemanom labels CSV (D-07 remediation).

    Fail-fast checks: file present, required columns exist, exactly ONE row per
    channel, and every anomaly interval parses and lies inside the channel's
    [0, num_values) range. This matters because `evaluate_subsystem` aggregates
    point-level metrics by concatenating per-row predictions while `per_channel`
    is keyed by chan_id — a duplicate row silently makes the two disagree (the
    exact D-07 defect: two P-2 rows produced per-channel sums of 4,596 TP /
    16,182 FP against a 5,822 / 17,952 point-level total).
    """
    if not os.path.exists(LABELS_CSV):
        raise FileNotFoundError(f"Telemanom labels file missing: {LABELS_CSV}")
    df = pd.read_csv(LABELS_CSV)
    required = {"chan_id", "spacecraft", "anomaly_sequences", "class", "num_values"}
    missing = required - set(df.columns)
    if missing:
        raise ValueError(f"labels CSV {LABELS_CSV} is missing columns {sorted(missing)}")
    dupes = sorted(df.loc[df.duplicated(subset=["chan_id"], keep=False), "chan_id"].unique())
    if dupes:
        raise ValueError(
            f"labels CSV {LABELS_CSV} has more than one row for channels {dupes} — "
            "keep exactly one row per channel"
        )
    for _, row in df.iterrows():
        label_sequences(row)
    return df

def load_telemanom(subsystem: str):
    """Load all Telemanom train channels mapped to a subsystem.

    Returns (feature_matrix, per-channel train-time norms, per-channel records).
    The norms {chan_id: {mean, std}} are the MLF-3 constants persisted to metadata
    so serve-side / evaluation can normalize with exactly the train-time statistics.
    """
    if not os.path.isdir(TELEMANOM_TRAIN):
        print(f"  WARN: {TELEMANOM_TRAIN} missing — skipping Telemanom")
        return np.zeros((0, MAX_FEATURES)), {}, []
    blocks, norms, records = [], {}, []
    for fn in sorted(os.listdir(TELEMANOM_TRAIN)):
        if not fn.endswith('.npy'):
            continue
        chan_id = fn[:-len('.npy')]
        prefix = chan_id.split('-')[0][0]
        if CHANNEL_MAP.get(prefix) != subsystem:
            continue
        arr = np.load(os.path.join(TELEMANOM_TRAIN, fn))
        series = arr[:, 0].astype(np.float64)  # first channel is the predicted value per Telemanom spec
        # K7-25: a channel with ANY non-finite value (a partial/undecodable read) would
        # make series.mean()/std() == nan, zero out its whole normalized series, and
        # publish nan normalization constants to the metadata while still contributing
        # NaN rows to X. Skip it loudly instead of silently poisoning the detector.
        if not bool(np.isfinite(series).all()):
            print(f"  SKIP telemanom {fn}: {int((~np.isfinite(series)).sum())} non-finite value(s) "
                  "— channel excluded from training (would poison z-score + feature matrix)")
            continue
        mean, std = float(series.mean()), float(series.std())
        series = (series - mean) / (std + 1e-9)  # normalize per-channel scale
        norms[chan_id] = {"mean": mean, "std": std}  # MLF-3: train-time constants (full series, pre-decimation)
        n_source = len(series)
        series = decimate_chunk_mean(series, MAX_ROWS_PER_CHANNEL)  # MLF-7
        blocks.append(featurize(series))
        records.append({
            "channelId": chan_id,
            "file": os.path.relpath(os.path.join(TELEMANOM_TRAIN, fn), ROOT),
            "rows": int(len(series)),
            "sourceRows": int(n_source),
        })
        print(f"  telemanom {fn}: {series.shape[0]} rows")
    if not blocks:
        return np.zeros((0, MAX_FEATURES)), norms, records
    return np.vstack(blocks), norms, records

def load_opssat(subsystem: str):
    """Load OPS-SAT segments.csv — single ADCS-focused corpus, mapped to ADCS only."""
    if subsystem != 'ADCS' or not os.path.exists(OPSSAT_SEGMENTS):
        return np.zeros((0, MAX_FEATURES)), {}, []
    df = pd.read_csv(OPSSAT_SEGMENTS)
    vals = df['value'].astype(float).values
    # K7-25 (W60, OPS-SAT analog): the Telemanom path skips channels with any
    # non-finite value, but this single 303,493-row corpus had no guard at all —
    # one NaN row would make vals.mean()/std() == nan, zero out every normalized
    # value, and publish nan "opssat_segments" constants to the metadata while
    # still feeding NaN rows into the ADCS detector. Fail loudly instead: the
    # corpus is a committed artifact, so a non-finite value means a corrupted
    # download, and a poisoned detector must not be trained from it.
    if not bool(np.isfinite(vals).all()):
        n_bad = int((~np.isfinite(vals)).sum())
        raise ValueError(
            f"OPS-SAT segments {OPSSAT_SEGMENTS} carries {n_bad} non-finite value(s) — "
            "refusing to train: nan mean/std would zero the corpus and publish nan "
            "normalization constants (re-export the CSV from the verified source)."
        )
    mean, std = float(vals.mean()), float(vals.std())
    vals = (vals - mean) / (std + 1e-9)
    norms = {"opssat_segments": {"mean": mean, "std": std}}  # MLF-3
    n_source = len(vals)
    vals = decimate_chunk_mean(vals, 20000)  # MLF-7 (same scheme as Telemanom channels)
    records = [{
        "channelId": "opssat_segments",
        "file": os.path.relpath(OPSSAT_SEGMENTS, ROOT),
        "rows": int(len(vals)),
        "sourceRows": int(n_source),
    }]
    print(f"  opssat segments: {len(vals)} rows")
    return featurize(vals), norms, records

def train_subsystem(name: str, X: np.ndarray, norms: dict, records: list):
    scaler = StandardScaler()
    Xs = scaler.fit_transform(X)
    model = IsolationForest(n_estimators=100, contamination=0.03, random_state=42, n_jobs=-1)
    model.fit(Xs)
    bundle = {"scaler": scaler, "model": model}
    joblib.dump(bundle, os.path.join(MODELS_OUT, f"detector_{name.lower()}.joblib"))
    # Threshold = (1 - contamination) quantile of TRAIN anomaly scores. This is only a
    # calibration prior; MLF-2 adds a real labeled-test evaluation pass below which
    # records `thresholdUsed` alongside measured precision/recall/F1/PR-AUC.
    scores = -model.score_samples(Xs)  # higher = more anomalous
    threshold = float(np.percentile(scores, 100 * (1 - model.contamination)))
    print(f"  trained {name}: {X.shape[0]} samples x {X.shape[1]} features, threshold={threshold:.4f}")
    info = {
        "scaler_mean": scaler.mean_.tolist(),
        "scaler_scale": scaler.scale_.tolist(),
        "featureMeans": scaler.mean_.tolist(),      # frontend z-score fallback
        "featureScales": scaler.scale_.tolist(),    # frontend z-score fallback
        "onnxPath": f"/models/onnx/detector_{name.lower()}.onnx",
        "trainingSamples": int(X.shape[0]),
        "featuresCount": int(X.shape[1]),
        "threshold": threshold,
        "modelType": "IsolationForest(100 Trees) + StandardScaler — retrained on real agency data",
        # MLF-5: exact training inputs per detector
        "trainedChannel": records,
        # MLF-3: train-time per-channel normalization constants for serve-side use
        "normalization": {
            "scheme": "per-channel z-score (x - mean) / (std + 1e-9) applied to the raw channel value BEFORE featurization; constants are train-split statistics",
            "channels": norms,
        },
        # Score semantics so downstream consumers don't mix incompatible scales
        "thresholdDefinition": "anomalyScore = -IsolationForest.score_samples(StandardScaler-scaled features); threshold = percentile(100*(1-contamination)) of train scores. NOTE: the ONNX 'scores' output is decision_function (= score_samples - offset_), a different scale — see onnx.parityScoreTransform.",
    }
    return info, bundle

def export_onnx(bundle, name: str, X_sample: np.ndarray):
    try:
        from skl2onnx import to_onnx
        from skl2onnx.common.data_types import FloatTensorType
        import onnxruntime as ort
        model = bundle["model"]
        scaler = bundle["scaler"]
        # Wrap scaler+IF into a pipeline-like predict via onnx of Pipeline
        from sklearn.pipeline import Pipeline
        pipe = Pipeline([("scaler", scaler), ("if", model)])
        initial = [("input", FloatTensorType([None, MAX_FEATURES]))]
        # MLF-8: the score_samples option must be keyed by the IsolationForest's id
        # (keying it by the pipeline id silently drops the output on skl2onnx 1.20).
        onx = to_onnx(pipe, initial_types=initial,
                      options={id(model): {"score_samples": True}},
                      target_opset={"": 17, "ai.onnx.ml": 3})
        out_path = os.path.join(ONNX_OUT, f"detector_{name.lower()}.onnx")
        with open(out_path, "wb") as f:
            f.write(onx.SerializeToString())
        sess = ort.InferenceSession(out_path, providers=["CPUExecutionProvider"])
        out_names = [o.name for o in sess.get_outputs()]

        # --- MLF-8: parity check on 100 REAL feature rows (raw, pre-scaler — exactly
        # what the browser feeds the ONNX model), not a random tensor.
        x100 = np.ascontiguousarray(X_sample[:100], dtype=np.float32)
        onnx_out = sess.run(out_names, {"input": x100})
        onnx_map = {n: np.asarray(o).ravel().astype(np.float64) for n, o in zip(out_names, onnx_out)}
        xs100 = scaler.transform(X_sample[:100].astype(np.float64))
        # Documented score transform (validated on skl2onnx 1.20 / scikit-learn 1.8):
        #   onnx 'score_samples' == sklearn IsolationForest.score_samples(scaled X)
        #   onnx 'scores'        == sklearn decision_function == score_samples - offset_
        #   app anomaly score    == -score_samples == -(onnx 'scores' + offset_)
        diffs = []
        if "score_samples" in onnx_map:
            diffs.append(float(np.max(np.abs(model.score_samples(xs100) - onnx_map["score_samples"]))))
        if "scores" in onnx_map:
            diffs.append(float(np.max(np.abs(model.decision_function(xs100) - onnx_map["scores"]))))
        parity_max = float(max(diffs)) if diffs else float("nan")
        parity_pass = bool(diffs) and parity_max < 1e-5
        size_kb = os.path.getsize(out_path) / 1024
        print(f"  ONNX OK {name}: {size_kb:.0f} KB, outputs={out_names}, "
              f"parity max|diff|={parity_max:.2e} ({'PASS' if parity_pass else 'FAIL'})")
        if not parity_pass:
            print(f"  ONNX PARITY FAIL {name}: max|diff|={parity_max:.3e} >= 1e-5 — investigate skl2onnx version mapping")
        return {
            "path": os.path.relpath(out_path, ROOT),
            "sizeKb": round(size_kb),
            "outputs": out_names,
            "parityMaxAbsDiff": parity_max,
            "parityPass": parity_pass,
            "paritySamples": 100,
            "parityTolerance": 1e-5,
            "parityScoreTransform": "onnx 'score_samples' == sklearn score_samples(Xs); onnx 'scores' == sklearn decision_function(Xs) = score_samples - offset_; app anomaly score = -score_samples = -(onnx scores + offset_). Compared on 100 real featurized rows.",
        }
    except Exception as e:
        print(f"  ONNX FAIL {name}: {e}")
        return None

def _merge_runs(preds: np.ndarray, gap: int = 3):
    """Group predicted anomaly points into event runs, merging gaps <= `gap` points."""
    idx = np.flatnonzero(preds)
    if idx.size == 0:
        return []
    runs, start, prev = [], idx[0], idx[0]
    for i in idx[1:]:
        if i - prev > 1 + gap:
            runs.append((int(start), int(prev)))
            start = i
        prev = i
    runs.append((int(start), int(prev)))
    return runs

def evaluate_subsystem(name: str, bundle, threshold: float, norms: dict):
    """MLF-2/C4: score the labeled TEST split with the trained detector.

    Point-level precision/recall/F1/PR-AUC at original test resolution (no
    decimation here — the anomaly_sequences indices in the labels CSV map 1:1 onto
    test npy rows). Test channels are z-normalized with the TRAIN-time constants
    recorded under `normalization` (MLF-3) so evaluation matches serve-time.
    Event-level: a labeled [start, end] event counts as detected when any predicted
    point falls inside it (tolerance 0); predicted events are contiguous runs with
    gaps <= 3 points merged, and count as true positives when they overlap any
    labeled event. Never fabricates: subsystems without labeled channels get
    status 'no-labeled-data'.

    D-07: labels are loaded via `load_labels` (validated, one row per channel) and
    the per-channel sums are asserted against the point/event-level aggregates
    before anything is returned, so an inconsistent evaluation aborts the run
    instead of shipping self-contradicting numbers.
    """
    labels = load_labels()
    rows = labels[labels["chan_id"].map(lambda c: CHANNEL_MAP.get(c.split("-")[0][0]) == name)]
    if rows.empty:
        return {"status": "no-labeled-data"}
    scaler, model = bundle["scaler"], bundle["model"]
    y_true_all, y_score_all = [], []
    # K7-10: a second, parallel aggregate restricted to channels whose z-scoring used
    # the TRAIN-split constants. Channels missing from `norms` fall back to their own
    # test-split statistics, which is test data leaking into the feature pipeline;
    # their contribution is tracked in `excluded_channels` and reported separately.
    y_true_train, y_score_train = [], []
    excluded_channels = []
    per_channel = {}
    labeled_total = labeled_hit = pred_total = pred_tp = 0
    for _, row in rows.iterrows():
        chan = row["chan_id"]
        test_path = os.path.join(TELEMANOM_TEST, f"{chan}.npy")
        if not os.path.exists(test_path):
            per_channel[chan] = {"error": "test npy missing"}
            continue
        seqs = label_sequences(row)
        arr = np.load(test_path)
        series = arr[:, 0].astype(np.float64)
        # K7-25 (W60, evaluation-side analog): a corrupted test npy must not be
        # SILENTLY SCORED. A NaN row flows through featurize into NaN feature rows;
        # sklearn's IsolationForest tolerates NaN inputs and emits finite-but-meaningless
        # scores, and the test-split fallback norm (series.mean()/std()) becomes nan —
        # so the published point/event metrics would be shaped by corrupted rows with
        # no signal. Record the channel as an error (same contract as "test npy
        # missing", which the D-07 per-channel assertions already exclude) instead.
        if not bool(np.isfinite(series).all()):
            n_bad = int((~np.isfinite(series)).sum())
            per_channel[chan] = {
                "error": f"test npy contains {n_bad} non-finite value(s) — channel not "
                         "scored (published metrics must not be shaped by corrupted rows)"
            }
            continue
        if chan in norms:
            mu, sd = norms[chan]["mean"], norms[chan]["std"]
            norm_src = "train-split constants"
        else:  # defensive: channel never seen in training
            mu, sd = float(series.mean()), float(series.std())
            norm_src = "test-channel stats (channel absent from train split)"
        series_n = (series - mu) / (sd + 1e-9)
        feats = featurize(series_n)
        xs = scaler.transform(feats)
        scores = -model.score_samples(xs)  # same definition as `threshold`
        preds = scores >= threshold
        y_true = np.zeros(len(series), dtype=bool)
        for s, e in seqs:
            y_true[s:e + 1] = True
        y_true_all.append(y_true)
        y_score_all.append(scores)
        # K7-10: the train-normalized subset of the same points, for the second
        # aggregate. A channel missing from `norms` was z-scored with its OWN
        # test-split statistics, so its features were shaped by data the model
        # never trained on; it is excluded from this pair and named in metadata.
        if norm_src == "train-split constants":
            y_true_train.append(y_true)
            y_score_train.append(scores)
        else:
            excluded_channels.append(chan)

        tp = int(np.sum(preds & y_true))
        fp = int(np.sum(preds & ~y_true))
        fn = int(np.sum(~preds & y_true))
        prec = precision_score(y_true, preds, zero_division=0)
        rec = recall_score(y_true, preds, zero_division=0)
        f1 = f1_score(y_true, preds, zero_division=0)
        prauc = float(average_precision_score(y_true, scores)) if y_true.any() and (~y_true).any() else None
        ev_hit = sum(1 for s, e in seqs if bool(np.any(preds[s:e + 1])))
        runs = _merge_runs(preds)
        ev_tp = sum(1 for a, b in runs if any(not (b < s or a > e) for s, e in seqs))
        labeled_total += len(seqs)
        labeled_hit += ev_hit
        pred_total += len(runs)
        pred_tp += ev_tp
        per_channel[chan] = {
            "numValues": int(len(series)),
            "labeledEvents": [list(ev) for ev in seqs],
            "precision": float(prec), "recall": float(rec), "f1": float(f1),
            "prAuc": prauc,
            "truePositives": tp, "falsePositives": fp, "falseNegatives": fn,
            "labeledEventsDetected": int(ev_hit),
            "normalizationSource": norm_src,
        }
    if not y_true_all:
        return {"status": "no-labeled-data",
                "note": "labeled channels exist but no test npy files could be scored"}
    y_true_cat = np.concatenate(y_true_all)
    y_score_cat = np.concatenate(y_score_all)
    y_pred_cat = y_score_cat >= threshold
    point = {
        "precision": float(precision_score(y_true_cat, y_pred_cat, zero_division=0)),
        "recall": float(recall_score(y_true_cat, y_pred_cat, zero_division=0)),
        "f1": float(f1_score(y_true_cat, y_pred_cat, zero_division=0)),
        "prAuc": float(average_precision_score(y_true_cat, y_score_cat)),
        "truePositives": int(np.sum(y_pred_cat & y_true_cat)),
        "falsePositives": int(np.sum(y_pred_cat & ~y_true_cat)),
        "falseNegatives": int(np.sum(~y_pred_cat & y_true_cat)),
        "totalPoints": int(y_true_cat.size),
        "anomalousPoints": int(y_true_cat.sum()),
        "scoredChannels": sum(1 for v in per_channel.values() if "error" not in v),
        # K7-10: channels absent from the training split were z-normalized with
        # THEIR OWN test-split mean/std (see the `else` branch above). Mixing those
        # into one aggregate lets test statistics leak into the published pipeline,
        # so the counts below report exactly how much of the aggregate that is.
        "trainNormalizedChannels": len(y_true_train),
        "testNormalizedChannelsExcluded": len(excluded_channels),
        "testNormalizedChannelIds": list(excluded_channels),
    }
    event = {
        "precision": float(pred_tp / pred_total) if pred_total else 0.0,
        "recall": float(labeled_hit / labeled_total) if labeled_total else 0.0,
        "f1": (lambda p, r: 2 * p * r / (p + r) if (p + r) else 0.0)(
            float(pred_tp / pred_total) if pred_total else 0.0,
            float(labeled_hit / labeled_total) if labeled_total else 0.0),
        "labeledEvents": int(labeled_total),
        "labeledEventsDetected": int(labeled_hit),
        "predictedEvents": int(pred_total),
        "predictedEventsTruePositives": int(pred_tp),
        "tolerancePoints": 0,
        "predictionGapMergePoints": 3,
    }

    # K7-10: second aggregate over TRAIN-normalized channels only. The point/event
    # numbers above pool every scored channel, including any that had to fall back
    # to their own test-split mean/std; this one excludes them so a reader can see
    # how much of the headline number depends on statistics the model never saw at
    # training time. It is a REPORT, not a replacement -- the D-07 assertions below
    # still bind the full aggregate.
    if y_true_train:
        ytt = np.concatenate(y_true_train)
        yst = np.concatenate(y_score_train)
        ypt = yst >= threshold
        train_only = {
            "precision": float(precision_score(ytt, ypt, zero_division=0)),
            "recall": float(recall_score(ytt, ypt, zero_division=0)),
            "f1": float(f1_score(ytt, ypt, zero_division=0)),
            "prAuc": float(average_precision_score(ytt, yst)),
            "channels": len(y_true_train),
            "totalPoints": int(ytt.size),
        }
    else:
        train_only = {"status": "no train-normalized channels",
                      "channels": 0}
    excluded_channels = sorted(excluded_channels)

    # D-07: per_channel is keyed by chan_id while point/eventLevel concatenate
    # every iterated row — the two must sum identically, or the published numbers
    # are internally inconsistent. These are exact integer sums, so any mismatch
    # is a defect, not a rounding matter.
    scored = [v for v in per_channel.values() if "error" not in v]
    pc_tp = sum(v["truePositives"] for v in scored)
    pc_fp = sum(v["falsePositives"] for v in scored)
    pc_fn = sum(v["falseNegatives"] for v in scored)
    assert (pc_tp, pc_fp, pc_fn) == (
        point["truePositives"], point["falsePositives"], point["falseNegatives"]
    ), (
        f"label-aggregation mismatch for {name}: per-channel TP/FP/FN "
        f"({pc_tp}, {pc_fp}, {pc_fn}) != point-level "
        f"({point['truePositives']}, {point['falsePositives']}, {point['falseNegatives']})"
    )
    pc_ev = sum(len(v.get("labeledEvents", [])) for v in scored)
    pc_det = sum(v.get("labeledEventsDetected", 0) for v in scored)
    assert (pc_ev, pc_det) == (event["labeledEvents"], event["labeledEventsDetected"]), (
        f"label-aggregation mismatch for {name}: per-channel events "
        f"({pc_ev} labeled, {pc_det} detected) != event-level "
        f"({event['labeledEvents']}, {event['labeledEventsDetected']})"
    )
    print(f"    eval point-level  P={point['precision']:.4f} R={point['recall']:.4f} "
          f"F1={point['f1']:.4f} PR-AUC={point['prAuc']:.4f} "
          f"(TP={point['truePositives']} FP={point['falsePositives']} FN={point['falseNegatives']})")
    print(f"    eval event-level  P={event['precision']:.4f} R={event['recall']:.4f} F1={event['f1']:.4f} "
          f"(detected {labeled_hit}/{labeled_total} labeled events, tol=0)")
    return {
        "dataset": "NASA Telemanom labeled test split (datasets/raw/telemanom_full/data/data/test/*.npy)",
        "groundTruth": "datasets/raw/nasa_telemanom_labeled_anomalies.csv (anomaly_sequences are test-split row indices)",
        "split": "test",
        "computedAt": _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "thresholdUsed": float(threshold),
        "scoreDefinition": "anomalyScore = -IsolationForest.score_samples(StandardScaler-scaled features); a point is flagged when anomalyScore >= thresholdUsed",
        "pointLevel": point,
        "eventLevel": event,
        "trainNormalizedOnly": train_only,
        "perChannel": per_channel,
    }

def main():
    ap = argparse.ArgumentParser(description="Retrain OrbitDeck IsolationForest detectors on real agency data")
    ap.add_argument("--no-eval", action="store_true",
                    help="skip the labeled-test evaluation pass (MLF-2)")
    ap.add_argument("--subsystem", action="append", choices=["ADCS", "POWER_EPS", "THERMAL", "SENSOR_SOLAR"],
                    help="restrict the run to these subsystems (repeatable); default: all four")
    ap.add_argument("--eval-only", action="store_true",
                    help="D-07: do not retrain — re-run the labeled-test evaluation with the "
                         "existing joblib bundles, stored thresholds and stored normalization "
                         "constants, and re-merge the result into the metadata (used to refresh "
                         "evaluation numbers after a labels-CSV correction without churning model "
                         "artifacts)")
    args = ap.parse_args()

    metadata = {
        "metadata": {
            "trainingSource": "NASA JPL SMAP & MSL Telemanom train/*.npy (82 channels) + ESA OPS-SAT-AD segments.csv",
            "algorithm": "Scikit-Learn IsolationForest Ensemble (100 trees, contamination=0.03)",
            # K7-09: NOT stamped here. A run that trains nothing (--eval-only, or
            # every subsystem skipped for lack of data) must not publish today's
            # date as a retraining claim. The stamp is applied per subsystem entry
            # inside the training loop and rolled up after it.
            "retrainingSourceNote": "retrainedOn is stamped per subsystem entry, and at file level only when at least one detector actually trained in this run.",
            "validationStandard": "Hundman et al. (KDD 2018) channels; ESA OPSSAT-AD (arXiv:2407.04730)",
            "featureVector": "value, 5 lags (1,2,3,5,10), 4 diffs (1,2,3,5), rolling stats (mean/std/min/max/range @20, mean/std @60, median)",
        },
        "subsystems": {},
        "onnx": {},
    }
    if os.path.exists(META_OUT):
        # Scoped (--subsystem) runs merge into the previous metadata so retraining one
        # detector doesn't wipe the other subsystems' entries.
        try:
            with open(META_OUT) as f:
                existing = json.load(f)
            if isinstance(existing.get("subsystems"), dict):
                metadata["subsystems"] = existing["subsystems"]
            if isinstance(existing.get("onnx"), dict):
                # K7-11: NEVER carry a previous run's deployedDigests into a new
                # metadata file. If this run's ONNX sync later fails, the file would
                # still advertise the digests of the OLD deployed copies and the
                # "deployed == exported" claim would be stale rather than absent.
                metadata["onnx"] = {k: v for k, v in existing["onnx"].items()
                                     if k != "deployedDigests"}
        except (OSError, json.JSONDecodeError):
            existing = None
    else:
        existing = None

    targets = args.subsystem or ["ADCS", "POWER_EPS", "THERMAL", "SENSOR_SOLAR"]

    if args.eval_only:
        # D-07: refresh evaluation numbers against the existing trained artifacts.
        # No retraining, no ONNX export, no deployed-copy sync — the bundles,
        # thresholds and normalization constants already in the metadata are the
        # deploy-time truth, so only the label-driven evaluation block changes.
        # The existing top-level `metadata` block (retrainedOn, unmapped-channel
        # list, ...) is preserved verbatim: an eval-only run retrains nothing, so
        # none of its claims may move.
        if not existing:
            print(f"ERROR: --eval-only requires an existing metadata file at {META_OUT}")
            return
        metadata["metadata"] = existing.get("metadata", metadata["metadata"])
        ran_eval = False
        for subsystem in targets:
            entry = metadata["subsystems"].get(subsystem)
            if not entry:
                print(f"  SKIP {subsystem} (eval-only): no existing metadata entry")
                continue
            bundle_path = os.path.join(MODELS_OUT, f"detector_{subsystem.lower()}.joblib")
            if not os.path.exists(bundle_path):
                print(f"  SKIP {subsystem} (eval-only): bundle missing {bundle_path}")
                continue
            try:
                bundle = joblib.load(bundle_path)
            except Exception as e:
                print(f"  SKIP {subsystem} (eval-only): could not load bundle: {e}")
                continue
            norms = entry.get("normalization", {}).get("channels", {})
            eval_result = evaluate_subsystem(
                subsystem, bundle, float(entry["threshold"]), norms)
            if eval_result.get("status") == "no-labeled-data":
                print(f"  SKIP {subsystem} (eval-only): no labeled data to evaluate")
                continue
            entry["evaluation"] = eval_result
            ran_eval = True
            print(f"  eval-only {subsystem}: evaluation refreshed")
        if not ran_eval:
            print("No subsystems re-evaluated; metadata left unchanged.")
            return
        with open(META_OUT, 'w') as f:
            json.dump(metadata, f, indent=2)
        print(f"\nMetadata written: {META_OUT}")
        return

    ran_training = False
    ran_eval = False
    for subsystem in targets:
        print(f"\n=== Training {subsystem} ===")
        X_tele, norms_tele, rec_tele = load_telemanom(subsystem)
        X_ops, norms_ops, rec_ops = load_opssat(subsystem)
        parts = [b for b in (X_tele, X_ops) if b.shape[0] > 0]
        if not parts:
            print(f"  SKIP {subsystem}: no training data")
            continue
        X = np.vstack(parts)
        norms = {**norms_tele, **norms_ops}
        records = rec_tele + rec_ops
        if X.shape[0] < 100:
            print(f"  SKIP {subsystem}: only {X.shape[0]} samples")
            continue
        info, bundle = train_subsystem(subsystem, X, norms, records)
        # K7-09: the retraining date is a property of THIS detector, so it is
        # stamped on the entry that actually trained -- not on the file.
        info["retrainedOn"] = f"{_dt.date.today().isoformat()} — real downloaded agency datasets"
        ran_training = True
        metadata["subsystems"][subsystem] = info
        onx = export_onnx(bundle, subsystem, X)
        if onx:
            metadata["onnx"][subsystem] = onx
        if not args.no_eval:
            info["evaluation"] = evaluate_subsystem(subsystem, bundle, info["threshold"], norms)
            ran_eval = True
        else:
            # K7-28 (2026-10-20): a retrain WITHOUT an evaluation pass must not
            # DESTROY the published evaluation evidence it did not regenerate.
            #
            # THE DEFECT. `train_subsystem` returns a FRESH entry, and the entry
            # was assigned wholesale (`metadata["subsystems"][subsystem] = info`),
            # so any key the new entry lacks was simply GONE — including
            # `evaluation`. The CI parity step runs exactly this shape
            # (`.github/workflows/ci.yml`: `train_on_real_data.py --subsystem
            # ADCS --no-eval`), so the ADCS entry came back with no
            # `evaluation` block at all.
            #
            # WHY IT MATTERS. That block is not decoration — it is the published
            # honesty record: the ADCS detector has event recall 0.647 but
            # POINT-level precision 0.0249 (398 TP vs 15,579 FP), and the
            # `mlMetadataHonesty` suite exists precisely so that the false-
            # positive counterweight is never hidden. Dropping the block does
            # not merely remove a number; it removes the evidence that the
            # headline number needs a caveat.
            #
            # A retrain changes the MODEL, not the ground truth. The old
            # evaluation described the previous model's behaviour against the
            # labelled test split. Keeping it is honest (it is explicitly
            # dated, and `computedAt` says which run produced it) — deleting it
            # is the opposite.
            #
            # So: carry the previous evaluation forward, and say so in the log
            # rather than letting the file silently carry stale-but-unmarked
            # numbers.
            prior = (existing or {}).get("subsystems", {}).get(subsystem, {})
            prior_eval = prior.get("evaluation") if isinstance(prior, dict) else None
            if prior_eval:
                info["evaluation"] = prior_eval
                info["evaluationCarriedOver"] = (
                    f"evaluation block preserved from the previous run "
                    f"(computedAt={prior_eval.get('computedAt')!r}); this run used --no-eval, "
                    "so no fresh evaluation was computed against the retrained model"
                )
                print(
                    f"  PRESERVED prior evaluation for {subsystem} "
                    f"(computedAt={prior_eval.get('computedAt')!r}) — --no-eval did not "
                    "recompute it against the retrained model"
                )

    # K7-09: roll the per-entry stamps up to file level ONLY when this run actually
    # trained something. An --eval-only run (or a run where every subsystem was
    # skipped for lack of data) now leaves the previous claim untouched instead of
    # stamping today's date on artifacts it never touched.
    if ran_training:
        metadata["metadata"]["retrainedOn"] = f"{_dt.date.today().isoformat()} — real downloaded agency datasets"
    elif "retrainedOn" not in metadata["metadata"]:
        metadata["metadata"]["retrainedOn"] = None
        print("  NOTE: nothing retrained in this run; retrainedOn is null (not today's date).")

    if ran_eval:
        # Honesty note: labeled channels whose prefix maps to no detector (e.g. B-1)
        # are NOT silently counted anywhere.
        try:
            labeled = pd.read_csv(LABELS_CSV)
            unmapped = sorted({c for c in labeled["chan_id"] if c.split("-")[0][0] not in CHANNEL_MAP})
            if unmapped:
                metadata["metadata"]["labeledChannelsUnmappedToDetectors"] = unmapped
        except OSError:
            pass
    else:
        # K7-28 (2026-10-20): the UNMAPPED-CHANNELS honesty field must survive a
        # run that did not evaluate.
        #
        # THE DEFECT (same class as the evaluation-block loss above). The field
        # is written ONLY inside the `if ran_eval:` branch, and `metadata` is
        # loaded from disk and re-written wholesale — so a `--no-eval` run
        # (which is exactly what the CI parity step runs) produced a metadata
        # file with NO `labeledChannelsUnmappedToDetectors` key at all.
        #
        # WHY IT MATTERS. This field is a HONESTY declaration: it names the
        # labeled channels (B-1) that map to NO detector, so a reader knows
        # they are not counted anywhere. Dropping it does not merely lose a
        # list — it silently implies that every labeled channel IS mapped,
        # which is the opposite of what the file is saying.
        #
        # The list is a property of the LABELLED CORPUS and the channel map,
        # neither of which a retrain changes. Carrying it forward is correct;
        # recomputing it needs the labels CSV, which may not be present on the
        # machine running the pipeline (that is exactly the CI case).
        prior_meta = (existing or {}).get("metadata", {}) if isinstance(existing, dict) else {}
        prior_unmapped = prior_meta.get("labeledChannelsUnmappedToDetectors")
        if isinstance(prior_unmapped, list):
            metadata["metadata"]["labeledChannelsUnmappedToDetectors"] = prior_unmapped
            print(
                "  PRESERVED labeledChannelsUnmappedToDetectors "
                f"({len(prior_unmapped)} channel(s)) — this run did not recompute it"
            )

    with open(META_OUT, 'w') as f:
        json.dump(metadata, f, indent=2)
    print(f"\nMetadata written: {META_OUT}")

    # A12/H1: close the evidence chain — the deployed browser copies must be the SAME
    # bytes as the parity-verified ONNX just exported, with digests recorded in the
    # metadata (the sync tool rewrites META_OUT to add onnx.deployedDigests).
    try:
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "sync_onnx_to_public", os.path.join(ROOT, "tools", "sync_onnx_to_public.py"))
        sync_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sync_mod)
        rc = sync_mod.sync(check_only=False)
        if rc != 0:
            print(f"WARN: deployed-ONNX sync returned {rc} — run 'python tools/sync_onnx_to_public.py' manually")
    except Exception as e:  # never lose the training artifacts to a deploy-step failure
        print(f"WARN: could not auto-sync deployed ONNX ({e}) — run 'python tools/sync_onnx_to_public.py' manually")
        # The claim is now ABSENT (deployedDigests was dropped at merge time), which
        # is the honest state. Exiting non-zero here instead is an owner decision:
        # the trained artifacts and the metadata are already on disk, so a non-zero
        # exit would only signal "the deploy step did not run", not lose work.
        print("  -> metadata carries NO deployedDigests: do not claim deployed parity.")
    print("Done.")

if __name__ == "__main__":
    main()
