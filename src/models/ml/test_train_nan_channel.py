"""
DEFECT AUDIT — train_on_real_data.py: zero-finite-value channels poison the model.

DEFECT (demonstrated reachable):
    load_telemanom() does, per channel:
        series = arr[:, 0].astype(np.float64)
        mean, std = float(series.mean()), float(series.std())
        series = (series - mean) / (std + 1e-9)
        norms[chan_id] = {"mean": mean, "std": std}
    When a channel's values are ALL non-finite (zero finite values), mean and std
    are both nan. The (series - nan) / (nan + 1e-9) line yields an all-NaN series,
    and the channel is STILL:
      * included in the feature matrix X (NaN rows -> StandardScaler + IsolationForest
        accept them silently; confirmed with sklearn 1.8.0),
      * recorded in `norms` with mean=nan/std=nan, which train_subsystem persists to
        mlTrainedModelsMetadata.json under normalization.channels — i.e. NaN
        normalization constants are published as "train-split statistics" for
        serve-side use,
      * listed in `records` (trainedChannel) with its full row count as if healthy.
    There is no skip, no warning, and no per-channel finite guard. The 82-channel
    corpus is currently all-finite (green), so the existing suite never exercises
    this path — a single corrupted/partial .npy channel flips every constant in
    norms and poisons the detector with no signal.

    The task's other two audit questions are answered NEGATIVE here (documented,
    not "fixed" — the code is sound for them):
      * off-by-one on the final partial chunk: decimate_chunk_mean uses
        n_chunks = len // stride, so the final PARTIAL chunk (len % stride samples)
        is dropped, never mean-computed against a shorter window and never padded.
        Dropping the partial tail is the intended fixed-stride contract (MLF-7);
        the existing test_computes_chunk_means_non_divisible pins it. No off-by-one.
      * train/val leakage: this pipeline trains on the Telemanom TRAIN split and
        evaluates on the TEST split with TRAIN-time constants (MLF-2/K7-10). Labels
        (anomaly_sequences) index the TEST rows and are only consumed in
        evaluate_subsystem, which runs on test data with the trained bundle —
        never on training features. The K7-10 second aggregate additionally excludes
        channels missing from norms from the headline-clean numbers. No leakage:
        there is no full-data label computation that then gets split.

RED  : norms contains the all-NaN channel with mean=nan, X is not all-finite,
       the channel appears in records with 50 rows.
GREEN: the channel is skipped with a loud per-channel note; norms/X/records contain
       only the finite channel.
"""
import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))

import src.models.ml.train_on_real_data as T  # noqa: E402


@pytest.fixture
def telemanom_root(tmp_path, monkeypatch):
    """Point TELEMANOM_TRAIN/ROOT at a temp dir with one all-NaN + one good ADCS channel."""
    train = tmp_path / "train"
    train.mkdir()
    np.save(train / "A-bad.npy", np.full((50, 1), np.nan))
    np.save(train / "A-good.npy", np.random.default_rng(7).standard_normal((100, 1)))
    monkeypatch.setattr(T, "TELEMANOM_TRAIN", str(train))
    monkeypatch.setattr(T, "ROOT", str(tmp_path))
    return tmp_path


def test_all_nan_channel_is_skipped_not_poisoning(telemanom_root):
    X, norms, records = T.load_telemanom("ADCS")

    # The all-NaN channel must NOT contribute norms constants...
    assert "A-bad" not in norms, (
        f"ZERO-FINITE DEFECT: all-NaN channel 'A-bad' recorded norms {norms['A-bad']}; "
        "nan mean/std would be published to metadata as train-split constants."
    )
    # ...nor feature rows (X must be exactly the good channel's 100 rows, all finite).
    assert X.shape == (100, T.MAX_FEATURES), (
        f"expected only the finite channel's 100 rows, got shape {X.shape} "
        "(NaN channel rows leaked into the feature matrix)"
    )
    assert bool(np.isfinite(X).all()), "feature matrix contains non-finite values"
    # ...nor records; the healthy channel is unaffected.
    rec_ids = [r["channelId"] for r in records]
    assert rec_ids == ["A-good"], f"records must exclude the all-NaN channel, got {rec_ids}"
    assert records[0]["rows"] == 100 and records[0]["sourceRows"] == 100
    assert bool(np.isfinite(np.array([v["mean"] for v in norms.values()]))), "norms mean not finite"
    assert bool(np.isfinite(np.array([v["std"] for v in norms.values()]))), "norms std not finite"


def test_channel_with_partial_nan_is_skipped(telemanom_root, tmp_path):
    """A channel with ANY non-finite value must be skipped.

    A single NaN makes series.mean()/std() == nan, which would zero out the whole
    channel's normalized series and publish nan normalization constants. The
    honest behavior is to skip the channel (it could not be fully decoded) and
    keep the healthy channel intact — not to silently salvage a partial row set,
    which would miscount rows in `records` and still risk leaking NaN into X.
    """
    train = tmp_path / "train"
    np.save(train / "A-good.npy", np.random.default_rng(9).standard_normal((80, 1)))
    mixed = np.arange(60, dtype=np.float64)
    mixed[10:15] = np.nan  # 5 NaN inside an otherwise-finite channel
    np.save(train / "A-mix.npy", mixed.reshape(-1, 1))
    X, norms, records = T.load_telemanom("ADCS")
    # The poisoned channel is skipped entirely.
    assert "A-mix" not in norms, (
        f"partial-NaN channel 'A-mix' must be skipped, got norms {norms.get('A-mix')}"
    )
    rec_ids = [r["channelId"] for r in records]
    assert rec_ids == ["A-good"], f"records must exclude the poisoned channel, got {rec_ids}"
    assert X.shape == (80, T.MAX_FEATURES), f"only the healthy channel's rows expected, got {X.shape}"
    assert bool(np.isfinite(X).all()), "feature matrix must be all-finite"
    assert "A-good" in norms and bool(np.isfinite(norms["A-good"]["mean"]))


def test_decimate_final_partial_chunk_dropped_not_padded():
    """Documented contract: the final partial chunk is dropped (fixed stride, MLF-7)."""
    # len 10, target 4 -> stride 3, n_chunks 3; the 4th partial chunk (1 sample) is dropped.
    s = np.arange(10, dtype=float)
    out = T.decimate_chunk_mean(s, 4)
    np.testing.assert_allclose(out, [1.0, 4.0, 7.0])
    assert len(out) == 3
    # len 7, target 3 -> stride 3, n_chunks 2; final 1-sample chunk dropped.
    out2 = T.decimate_chunk_mean(np.arange(7, dtype=float), 3)
    np.testing.assert_allclose(out2, [1.0, 4.0])
    assert len(out2) == 2
    # len <= target: untouched (no decimation, no partial-chunk logic).
    s3 = np.array([1.0, 2.0])
    assert T.decimate_chunk_mean(s3, 5) is s3
