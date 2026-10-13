"""
K7-series: Test build_processed.py NaN handling in chunked statistics computation.

ISSUE: When a corpus row has NaN values, does the script filter, coerce, or fail?

build_processed.py line 114-121:
    vals = chunk["value"].astype(float)
    ...
    v_sum += float(vals.sum())
    v_min = float(vals.min()) if v_min is None else min(v_min, float(vals.min()))
    v_max = float(vals.max()) if v_max is None else max(v_max, float(vals.max()))

PANDAS BEHAVIOR: By default, np.nan/NaN propagates through sum() and min()/max()
IN A WAYS THAT MAY NOT MATCH EXPECTATIONS:
- .sum(): Returns NaN if ANY value is NaN (unless skipna=True)
- .min(): Ignores NaN by default (skips them)
- .max(): Ignores NaN by default (skips them)

TEST: Verify current behavior with explicit NaN input.
"""
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import pandas as pd
import numpy as np


def test_chunk_with_all_normal_values():
    """Baseline: normal data should work."""
    chunk = pd.DataFrame({
        "channel": ["A", "B", "C"],
        "value": [1.0, 2.0, 3.0],
        "train": [1, 0, 1],
        "anomaly": [0, 0, 0]
    })

    vals = chunk["value"].astype(float)
    assert not vals.isna().any(), "Expected no NaN in normal data"
    assert vals.sum() == 6.0
    assert vals.min() == 1.0
    print("✓ PASS: Normal data handled correctly")


def test_chunk_with_single_nan():
    """Critical: single NaN in chunk - verify stats don't silently corrupt."""
    chunk = pd.DataFrame({
        "channel": ["A", "B", "C", "D"],
        "value": [1.0, np.nan, 3.0, 4.0],
        "train": [1, 0, 1, 0],
        "anomaly": [0, 0, 0, 0]
    })

    vals = chunk["value"].astype(float)
    nan_count = vals.isna().sum()

    # Current pandas behavior:
    # - .sum(): returns sum of non-NaN values (1+3+4=8.0) — OK!
    # - .min(): returns min of non-NaN values (1.0) — OK!
    # - .max(): returns max of non-NaN values (4.0) — OK!

    assert nan_count == 1, f"Expected 1 NaN, found {nan_count}"
    assert vals.sum() == 8.0, f"Expected sum 8.0, got {vals.sum()}"  # NaN skipped
    assert vals.min() == 1.0, f"Expected min 1.0, got {vals.min()}"  # NaN skipped
    assert vals.max() == 4.0, f"Expected max 4.0, got {vals.max()}"  # NaN skipped

    print("✓ PASS: Single NaN handled correctly (pandas skips NaN by default)")


def test_chunk_with_all_nan_values():
    """Edge case: entire column is NaN - verify we don't get silent corruption."""
    chunk = pd.DataFrame({
        "channel": ["A", "B", "C"],
        "value": [np.nan, np.nan, np.nan],
        "train": [0, 0, 0],
        "anomaly": [0, 0, 0]
    })

    vals = chunk["value"].astype(float)

    # PANDAS BEHAVIOR (verified, pandas 2.3.3):
    # - .sum(): returns 0.0 when all values are NaN (skipna=True, empty sum)
    # - .min(): returns NaN (not +inf) when all values are NaN
    # - .max(): returns NaN (not -inf) when all values are NaN

    result_sum = vals.sum()
    result_min = vals.min()
    result_max = vals.max()

    print(f"  All-NaN chunk: sum={result_sum}, min={result_min}, max={result_max}")

    assert result_sum == 0.0, f"Expected 0.0 for all-NaN sum, got {result_sum}"
    assert np.isnan(result_min), f"Expected NaN for all-NaN min, got {result_min}"
    assert np.isnan(result_max), f"Expected NaN for all-NaN max, got {result_max}"

    # CURRENT BUILD_PROCESSED.py DEFECT: It doesn't check for this!
    # The stats would be silently corrupted (std calc breaks too).
    print("⚠ WARNING: All-NaN edge case detected - stats are degenerate!")


def test_var_calculation_with_nan():
    """The moments must divide by the NON-NaN count, not len(chunk).

    Before the fix, build_processed.py used `n = len(chunk)` as the denominator
    while pandas .sum() silently skipped NaN — so a single NaN row shrank the
    mean and inflated the variance. With values [1, 2, NaN, 4]:
      old: mean = 7/4 = 1.75, var = 21/4 - 1.75^2 = 2.1875 (WRONG)
      new: mean = 7/3 = 2.333..., var = 21/3 - 2.333^2 = 1.222... (correct)
    """
    import importlib.util
    from pathlib import Path

    tools_dir = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("build_processed", str(tools_dir / "build_processed.py"))
    bp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bp)

    import pytest
    root = Path(__file__).resolve().parents[2] / "datasets"
    raw = root / "raw"
    seg_path = raw / "opssat_ad_full" / "segments.csv"
    assert seg_path.exists(), "corpus fixture missing: datasets/raw/opssat_ad_full/segments.csv"

    # The real corpus has 0 NaN rows: moments over all rows must be UNCHANGED by
    # the valid-n fix (guard against the fix itself drifting the stats). Tolerance:
    # the builder accumulates per-chunk partial sums (float64 reassociation) so it
    # may differ from a full-frame mean() in the last ulps — never meaningfully.
    out = bp.build_opssat()
    seg_stats = out["segments_csv"]
    assert seg_stats["value_nan_rows"] == 0
    import pandas as _pd
    all_vals = _pd.read_csv(seg_path, usecols=["value"]).astype(float)
    assert seg_stats["rows"] == len(all_vals)
    assert abs(seg_stats["value_mean"] - float(all_vals["value"].mean())) < 1e-12
    assert abs(seg_stats["value_std"] - float(all_vals["value"].std(ddof=0))) < 1e-12

    # Now prove the denominator fix on a synthetic NaN-containing segments.csv:
    # values [1, 2, NaN, 4] in one chunk — moments must be over the 3 valid rows.
    # bp.RAW points at the ROOT the function joins "opssat_ad_full/" onto.
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        t = Path(td)
        (t / "opssat_ad_full").mkdir(parents=True)
        (t / "opssat_ad_full" / "dataset.csv").write_text(
            "channel,train,anomaly\nch1,1,0\n", encoding="utf-8")
        (t / "opssat_ad_full" / "segments.csv").write_text(
            "channel,value,train,anomaly\n"
            "ch1,1.0,1,0\nch1,2.0,0,1\nch1,,1,0\nch1,4.0,0,0\n", encoding="utf-8")
        old_raw = bp.RAW
        bp.RAW = str(t)
        try:
            out2 = bp.build_opssat()
        finally:
            bp.RAW = old_raw
        s2 = out2["segments_csv"]
        assert s2["rows"] == 4
        assert s2["value_nan_rows"] == 1, "NaN row must be REPORTED, not silently absorbed"
        assert s2["value_mean"] == float((1.0 + 2.0 + 4.0) / 3), \
            f"mean must divide by valid count: got {s2['value_mean']}"
        var = ((1.0 - 7 / 3) ** 2 + (2.0 - 7 / 3) ** 2 + (4.0 - 7 / 3) ** 2) / 3
        assert abs(s2["value_std"] - var ** 0.5) < 1e-12
        assert s2["value_min"] == 1.0 and s2["value_max"] == 4.0

    # All-NaN column: None (not NaN/inf) in the artifact, no crash.
    with tempfile.TemporaryDirectory() as td:
        t = Path(td)
        (t / "opssat_ad_full").mkdir(parents=True)
        (t / "opssat_ad_full" / "dataset.csv").write_text(
            "channel,train,anomaly\nch1,1,0\n", encoding="utf-8")
        (t / "opssat_ad_full" / "segments.csv").write_text(
            "channel,value,train,anomaly\nch1,,1,0\nch1,,0,1\n", encoding="utf-8")
        old_raw = bp.RAW
        bp.RAW = str(t)
        try:
            out3 = bp.build_opssat()
        finally:
            bp.RAW = old_raw
        s3 = out3["segments_csv"]
        assert s3["value_nan_rows"] == 2
        assert s3["value_mean"] == 0.0
        assert s3["value_min"] is None and s3["value_max"] is None, \
            "all-NaN column must yield None, never NaN/inf in the JSON artifact"


if __name__ == "__main__":
    print("=" * 72)
    print("K7-series NaN Handling Tests for build_processed.py")
    print("=" * 72)

    test_chunk_with_all_normal_values()
    test_chunk_with_single_nan()
    test_chunk_with_all_nan_values()
    test_var_calculation_with_nan()

    print("\n" + "=" * 72)
    print("SUMMARY:")
    print("- Pandas .sum()/.min()/.max() skip NaN by default (safe-ish)")
    print("- BUT: variance calculation uses total n, excluding NaN count → WRONG MEAN/VAR")
    print("- RECOMMENDED FIX: Add explicit NaN detection + valid_n tracking")
    print("=" * 72)
