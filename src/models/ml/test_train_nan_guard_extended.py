"""
K7-25 (W60) DEFECT AUDIT — the NaN-channel guard existed for Telemanom channels
but the SAME poisoning pattern was unguarded on the other two data paths into
the trained model and the published evaluation numbers:

  1. load_opssat(): datasets/raw/opssat_ad_full/segments.csv is a SINGLE 303,493-row
     corpus with no per-row finite guard. One NaN value makes vals.mean()/std()
     == nan, which zero-outs every normalized value ((x - nan)/... == nan) and
     publishes nan "opssat_segments" constants into the metadata's
     normalization.channels while still feeding NaN rows into the ADCS feature
     matrix. The committed corpus is currently all-finite, so the green suite
     never exercises this path.

  2. evaluate_subsystem(): a corrupted TEST .npy was silently scored. A NaN row
     flows through featurize() into NaN feature rows; sklearn's IsolationForest
     tolerates NaN inputs and emits finite-but-meaningless scores, and the
     test-split fallback norm (series.mean()/std()) becomes nan — so the
     PUBLISHED point-level metrics were shaped by corrupted rows with no signal.

RED  : (1) load_opssat returns a norms dict with mean=nan and an all-NaN feature
       matrix; (2) evaluate_subsystem returns a numeric pointLevel block for the
       corrupted channel with no per-channel error.
GREEN: (1) load_opssat raises ValueError (refuses to train from a poisoned corpus);
       (2) the channel is recorded with a per-channel "error" (the same contract
       as "test npy missing" — excluded from aggregates by the D-07 assertions)
       and never contributes to the point/event numbers.
"""
import os
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))

import src.models.ml.train_on_real_data as T  # noqa: E402


# =============================================================================
# 1. load_opssat: the ADCS corpus must not train a poisoned detector
# =============================================================================

@pytest.fixture
def opssat_csv(tmp_path, monkeypatch):
    """Point OPSSAT_SEGMENTS at a temp CSV. Helper returns a writer."""
    path = tmp_path / "segments.csv"
    monkeypatch.setattr(T, "OPSSAT_SEGMENTS", str(path))
    monkeypatch.setattr(T, "ROOT", str(tmp_path))
    return path


def test_opssat_all_nan_corpus_refuses_to_train(opssat_csv):
    pd.DataFrame({"value": [float("nan")] * 20}).to_csv(opssat_csv, index=False)
    with pytest.raises(ValueError, match="non-finite"):
        T.load_opssat("ADCS")


def test_opssat_partial_nan_corpus_refuses_to_train(opssat_csv):
    vals = [float(i) for i in range(40)]
    vals[7] = float("nan")  # a single undecodable sample among finite ones
    pd.DataFrame({"value": vals}).to_csv(opssat_csv, index=False)
    with pytest.raises(ValueError, match="1 non-finite"):
        T.load_opssat("ADCS")


def test_opssat_finite_corpus_still_trains(opssat_csv):
    """The guard must not reject the real (all-finite) corpus — regression check."""
    vals = np.random.default_rng(3).standard_normal(50)
    pd.DataFrame({"value": vals}).to_csv(opssat_csv, index=False)
    X, norms, records = T.load_opssat("ADCS")
    assert X.shape == (50, T.MAX_FEATURES)
    assert bool(np.isfinite(X).all())
    assert "opssat_segments" in norms
    assert bool(np.isfinite(norms["opssat_segments"]["mean"]))
    assert bool(np.isfinite(norms["opssat_segments"]["std"]))
    assert records[0]["rows"] == 50 and records[0]["sourceRows"] == 50


def test_opssat_non_adcs_subsystem_ignores_file(opssat_csv, monkeypatch):
    """Non-ADCS subsystems never consume the corpus (mapping is ADCS-only)."""
    monkeypatch.setattr(T, "OPSSAT_SEGMENTS", str(opssat_csv))
    pd.DataFrame({"value": [float("nan")] * 20}).to_csv(opssat_csv, index=False)
    X, norms, records = T.load_opssat("THERMAL")
    assert X.shape[0] == 0 and norms == {} and records == []


# =============================================================================
# 2. evaluate_subsystem: a corrupted test npy must not be silently scored
# =============================================================================

def _bundle_for_feats(n_rows: int):
    """A tiny trained bundle (scaler + IsolationForest) over synthetic 26-d rows."""
    from sklearn.ensemble import IsolationForest
    from sklearn.preprocessing import StandardScaler
    feats = np.random.default_rng(11).standard_normal((n_rows, T.MAX_FEATURES))
    scaler = StandardScaler().fit(feats)
    model = IsolationForest(n_estimators=10, contamination=0.05, random_state=42).fit(scaler.transform(feats))
    return {"scaler": scaler, "model": model}, model


def _write_labels_csv(path, rows):
    """rows: list of (chan_id, anomaly_sequences_str, num_values)."""
    pd.DataFrame([
        {"chan_id": c, "spacecraft": "test", "anomaly_sequences": s,
         "class": "Anomaly", "num_values": n}
        for c, s, n in rows
    ]).to_csv(path, index=False)


def test_corrupted_test_npy_is_not_silently_scored(tmp_path, monkeypatch):
    test_dir = tmp_path / "test"
    test_dir.mkdir()
    labels_path = tmp_path / "labels.csv"
    monkeypatch.setattr(T, "TELEMANOM_TEST", str(test_dir))
    monkeypatch.setattr(T, "LABELS_CSV", str(labels_path))
    _write_labels_csv(labels_path, [
        ("A-1", "[[10, 12]]", 64),     # corrupted: NaN at row 3
        ("A-2", "[[5, 6]]", 64),       # healthy
    ])
    good = np.random.default_rng(5).standard_normal((64, 1))
    bad = good.copy(); bad[3, 0] = np.nan
    np.save(test_dir / "A-2.npy", good)
    np.save(test_dir / "A-1.npy", bad)

    bundle, model = _bundle_for_feats(200)
    # norms: A-2 has train-split constants; A-1 is intentionally ABSENT so its
    # evaluation would use the (poisoned) test-split fallback if scored at all.
    mu, sd = float(good[:, 0].mean()), float(good[:, 0].std())
    norms = {"A-2": {"mean": mu, "std": sd}}
    threshold = float(np.median(model.score_samples(bundle["scaler"].transform(
        np.random.default_rng(11).standard_normal((200, T.MAX_FEATURES))))))

    result = T.evaluate_subsystem("ADCS", bundle, threshold, norms)
    assert result.get("status") != "no-labeled-data"
    pc = result["perChannel"]
    # The corrupted channel is an ERROR entry — the same contract as a missing
    # npy — so the D-07 per-channel assertions exclude it from the aggregates.
    assert "error" in pc["A-1"], (
        f"corrupted test npy must be recorded as a per-channel error, got {pc['A-1']}"
    )
    assert "non-finite" in pc["A-1"]["error"]
    # ...and it contributed NOTHING to the point-level metrics: the aggregates
    # cover exactly the healthy channel's 64 points.
    assert pc["A-2"].get("numValues") == 64
    assert result["pointLevel"]["totalPoints"] == 64, (
        f"corrupted channel's rows leaked into the point aggregate: "
        f"totalPoints={result['pointLevel']['totalPoints']} (expected 64)"
    )
    assert result["pointLevel"]["scoredChannels"] == 1
