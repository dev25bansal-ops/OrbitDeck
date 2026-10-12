"""
Unit tests for OrbitDeck ML train pipeline helpers (src/models/ml/train_on_real_data.py).

Verifies the mathematical preprocessing and featurization contracts:
1. decimate_chunk_mean:
   - Returns input untouched if length <= target
   - Correctly computes chunk means when length > target
   - Preserves uniform stride (MLF-7)
2. featurize:
   - Output shape is (len(series), 26) with float64 dtype
   - Slot 0 is series value
   - Slots 1..5 are lags (1, 2, 3, 5, 10)
   - Slots 6..9 are diffs (1, 2, 3, 5)
   - Slots 18..25 are exactly 0.0 (padding contract)
   - Works for short series (len < 20, len < 60, len == 1, len == 0) without IndexError
   - Correctly computes rolling stats (mean, std, min, max, range, median)
3. label_sequences:
   - Parses valid interval strings like "[[100, 200], [500, 600]]"
   - Handles edge cases: single intervals, empty lists, single-point intervals, boundary limits
   - Raises ValueError on unparseable, malformed, or out-of-range interval input
"""
import sys
from pathlib import Path
import numpy as np
import pandas as pd
import pytest

# Ensure repository root is on sys.path regardless of working directory
REPO_ROOT = Path(__file__).resolve().parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from src.models.ml.train_on_real_data import (
    decimate_chunk_mean,
    featurize,
    label_sequences,
    MAX_FEATURES,
)


# =============================================================================
# 1. Tests for decimate_chunk_mean
# =============================================================================

class TestDecimateChunkMean:
    """Verifies fixed-stride chunk-mean decimation (MLF-7)."""

    def test_returns_untouched_when_len_less_than_target(self):
        series = np.array([1.0, 2.0, 3.0, 4.0, 5.0])
        result = decimate_chunk_mean(series, target=10)
        assert result is series
        np.testing.assert_array_equal(result, series)

    def test_returns_untouched_when_len_equals_target(self):
        series = np.array([10.0, 20.0, 30.0, 40.0])
        result = decimate_chunk_mean(series, target=4)
        assert result is series
        np.testing.assert_array_equal(result, series)

    def test_returns_untouched_empty_series(self):
        series = np.array([], dtype=float)
        result = decimate_chunk_mean(series, target=5)
        assert result is series
        assert len(result) == 0

    def test_returns_untouched_single_element(self):
        series = np.array([42.0])
        result = decimate_chunk_mean(series, target=1)
        assert result is series
        np.testing.assert_array_equal(result, np.array([42.0]))

    def test_computes_chunk_means_evenly_divisible(self):
        # Length 6, target 3 -> stride = ceil(6 / 3) = 2, n_chunks = 3
        # Chunks: [2, 4] -> 3.0, [6, 8] -> 7.0, [10, 12] -> 11.0
        series = np.array([2.0, 4.0, 6.0, 8.0, 10.0, 12.0])
        result = decimate_chunk_mean(series, target=3)
        expected = np.array([3.0, 7.0, 11.0])
        np.testing.assert_allclose(result, expected)
        assert len(result) == 3

    def test_computes_chunk_means_non_divisible(self):
        # Length 10, target 4 -> stride = ceil(10 / 4) = 3, n_chunks = 10 // 3 = 3
        # Chunks: [0, 1, 2] -> 1.0, [3, 4, 5] -> 4.0, [6, 7, 8] -> 7.0
        # Tail item (9) is discarded because n_chunks * stride = 9
        series = np.arange(10, dtype=float)
        result = decimate_chunk_mean(series, target=4)
        expected = np.array([1.0, 4.0, 7.0])
        np.testing.assert_allclose(result, expected)
        assert len(result) == 3

    def test_computes_chunk_means_constant_series(self):
        series = np.full(100, 3.14159)
        result = decimate_chunk_mean(series, target=15)
        assert len(result) <= 15
        np.testing.assert_allclose(result, np.full(len(result), 3.14159))

    def test_preserves_uniform_stride(self):
        # MLF-7 requirement: unlike np.linspace which has jittering interval steps,
        # chunk-mean decimation partitions into identical-sized chunks of length `stride`.
        # For an arithmetic sequence, chunk means must exhibit a strictly constant step.
        n = 1000
        target = 80
        series = np.arange(n, dtype=float)

        stride = int(np.ceil(n / target))
        n_chunks = n // stride
        result = decimate_chunk_mean(series, target=target)

        assert len(result) == n_chunks
        # Consecutive differences between decimated points must all equal `stride`
        diffs = np.diff(result)
        np.testing.assert_allclose(diffs, np.full(len(diffs), float(stride)))

    def test_each_chunk_is_exact_mean_of_stride_samples(self):
        n = 127
        target = 25
        series = np.sin(np.linspace(0, 10, n))
        stride = int(np.ceil(n / target))
        n_chunks = n // stride

        result = decimate_chunk_mean(series, target=target)
        assert len(result) == n_chunks

        for k in range(n_chunks):
            expected_mean = series[k * stride : (k + 1) * stride].mean()
            assert result[k] == pytest.approx(expected_mean)


# =============================================================================
# 2. Tests for featurize
# =============================================================================

class TestFeaturize:
    """Verifies 26-dim feature vector generation and contracts."""

    def test_output_shape_and_dtype(self):
        n = 100
        series = np.random.randn(n)
        feats = featurize(series)

        assert feats.shape == (n, 26)
        assert feats.shape[1] == MAX_FEATURES
        assert feats.dtype == np.float64

    def test_slot_0_is_series_value(self):
        series = np.array([1.5, -2.3, 0.0, 42.1, -99.9, 7.7])
        feats = featurize(series)
        np.testing.assert_array_equal(feats[:, 0], series)

    def test_slots_1_to_5_are_lags(self):
        # Lags: 1, 2, 3, 5, 10
        # If t >= lag: series[t - lag], else series[t]
        series = np.arange(1, 25, dtype=float) * 10.0  # [10, 20, 30, ...]
        feats = featurize(series)

        lags = (1, 2, 3, 5, 10)
        for idx, lag in enumerate(lags, start=1):
            for t in range(len(series)):
                expected = series[t - lag] if t >= lag else series[t]
                assert feats[t, idx] == pytest.approx(expected), (
                    f"Lag {lag} (slot {idx}) mismatch at timestep t={t}: "
                    f"got {feats[t, idx]}, expected {expected}"
                )

    def test_slots_6_to_9_are_diffs(self):
        # Diffs: 1, 2, 3, 5
        # If t >= lag: series[t] - series[t - lag], else 0.0
        series = np.array([1.0, 3.0, 7.0, 15.0, 31.0, 63.0, 127.0, 255.0])
        feats = featurize(series)

        diff_lags = (1, 2, 3, 5)
        for idx, lag in enumerate(diff_lags, start=6):
            for t in range(len(series)):
                expected = series[t] - series[t - lag] if t >= lag else 0.0
                assert feats[t, idx] == pytest.approx(expected), (
                    f"Diff {lag} (slot {idx}) mismatch at timestep t={t}: "
                    f"got {feats[t, idx]}, expected {expected}"
                )

    def test_padding_contract_slots_18_to_25_are_strictly_zero(self):
        # Slots 18..25 (8 columns) must be identically 0.0 across all rows
        for length in (5, 20, 65, 150):
            series = np.random.uniform(-100.0, 100.0, size=length)
            feats = featurize(series)

            padding_block = feats[:, 18:26]
            assert padding_block.shape == (length, 8)
            assert np.all(padding_block == 0.0), (
                f"Padding contract violated: non-zero values found in slots 18..25 for length {length}"
            )
            for col in range(18, 26):
                np.testing.assert_array_equal(feats[:, col], np.zeros(length))

    def test_short_series_len_less_than_20_no_index_error(self):
        # Window size 20 is referenced for rolling stats, min/max/range/median
        for length in (1, 2, 5, 10, 15, 19):
            series = np.arange(length, dtype=float)
            feats = featurize(series)
            assert feats.shape == (length, 26)

    def test_short_series_len_less_than_60_no_index_error(self):
        # Window size 60 is referenced for secondary rolling stats
        for length in (20, 35, 45, 59):
            series = np.random.randn(length)
            feats = featurize(series)
            assert feats.shape == (length, 26)

    def test_single_element_series(self):
        series = np.array([17.5])
        feats = featurize(series)
        assert feats.shape == (1, 26)
        # Value
        assert feats[0, 0] == 17.5
        # Lags fallback to series[0]
        for slot in range(1, 6):
            assert feats[0, slot] == 17.5
        # Diffs fallback to 0.0
        for slot in range(6, 10):
            assert feats[0, slot] == 0.0
        # Rolling stats for w=1: mean=17.5, std=0.0, min=17.5, max=17.5, range=0.0
        assert feats[0, 10] == 17.5
        assert feats[0, 11] == 0.0
        assert feats[0, 12] == 17.5
        assert feats[0, 13] == 17.5
        assert feats[0, 14] == 0.0
        # Window 60 stats: mean=17.5, std=0.0
        assert feats[0, 15] == 17.5
        assert feats[0, 16] == 0.0
        # Median
        assert feats[0, 17] == 17.5
        # Padding
        assert np.all(feats[0, 18:26] == 0.0)

    def test_empty_series(self):
        series = np.array([], dtype=float)
        feats = featurize(series)
        assert feats.shape == (0, 26)

    def test_rolling_statistics_values(self):
        # Verify slots 10..17 match exact rolling calculations
        series = np.array([float(x) for x in range(30)])
        feats = featurize(series)

        # Check at timestep t=25 (window of size 20: indices 6..25 inclusive)
        t = 25
        w = 20
        win = series[t - w + 1 : t + 1]
        assert len(win) == 20

        assert feats[t, 10] == pytest.approx(win.mean())
        assert feats[t, 11] == pytest.approx(win.std())
        assert feats[t, 12] == pytest.approx(win.min())
        assert feats[t, 13] == pytest.approx(win.max())
        assert feats[t, 14] == pytest.approx(win.max() - win.min())

        # Window 60 at t=25 spans min(25 + 1, 60) = 26 elements (indices 0..25)
        w2win = series[0 : t + 1]
        assert feats[t, 15] == pytest.approx(w2win.mean())
        assert feats[t, 16] == pytest.approx(w2win.std())
        assert feats[t, 17] == pytest.approx(np.median(win))


# =============================================================================
# 3. Tests for label_sequences
# =============================================================================

class TestLabelSequences:
    """Verifies parsing and validation of NASA Telemanom labels CSV rows."""

    def test_parses_valid_string_representation_of_intervals(self):
        row = {
            "chan_id": "P-1",
            "anomaly_sequences": "[[100, 200], [500, 600]]",
            "num_values": 1000,
        }
        result = label_sequences(row)
        assert result == [(100, 200), (500, 600)]

    def test_parses_single_interval(self):
        row = {
            "chan_id": "T-3",
            "anomaly_sequences": "[[50, 80]]",
            "num_values": 500,
        }
        result = label_sequences(row)
        assert result == [(50, 80)]

    def test_parses_empty_sequences(self):
        row = {
            "chan_id": "A-2",
            "anomaly_sequences": "[]",
            "num_values": 1000,
        }
        result = label_sequences(row)
        assert result == []

    def test_parses_single_point_interval(self):
        # 0 <= s <= e < n allows s == e
        row = {
            "chan_id": "E-1",
            "anomaly_sequences": "[[350, 350]]",
            "num_values": 1000,
        }
        result = label_sequences(row)
        assert result == [(350, 350)]

    def test_parses_boundary_intervals(self):
        # Start at 0, end at num_values - 1
        row = {
            "chan_id": "M-1",
            "anomaly_sequences": "[[0, 100], [800, 999]]",
            "num_values": 1000,
        }
        result = label_sequences(row)
        assert result == [(0, 100), (800, 999)]

    def test_parses_pandas_series_input(self):
        row = pd.Series({
            "chan_id": "G-1",
            "anomaly_sequences": "[[10, 25], [40, 55]]",
            "num_values": 100,
        })
        result = label_sequences(row)
        assert result == [(10, 25), (40, 55)]

    def test_raises_value_error_on_syntax_error(self):
        malformed_inputs = [
            "[[100, 200]",           # Unclosed bracket
            "not_valid_syntax",       # Arbitrary non-python text
            "{100, 200}",             # Set of non-pairs
            "",                       # Empty string
            "[100, 200]",             # Flat list instead of list of pairs
            "[[100]]",                # Single-element sublist instead of pair
            "[[100, 200, 300]]",      # Triplets instead of pairs
            "[['a', 'b']]",           # Non-integer entries
            "12345",                  # Scalar integer instead of iterable
            "None",                   # NoneType instead of sequence
        ]
        for bad in malformed_inputs:
            row = {"chan_id": "ERR_TEST", "anomaly_sequences": bad, "num_values": 1000}
            with pytest.raises(ValueError, match="unparseable anomaly_sequences"):
                label_sequences(row)

    def test_raises_value_error_on_negative_start(self):
        row = {
            "chan_id": "NEG_START",
            "anomaly_sequences": "[[-5, 50]]",
            "num_values": 1000,
        }
        with pytest.raises(ValueError, match="outside \\[0, 1000\\)"):
            label_sequences(row)

    def test_raises_value_error_on_inverted_interval(self):
        # s > e must be rejected
        row = {
            "chan_id": "INVERTED",
            "anomaly_sequences": "[[300, 200]]",
            "num_values": 1000,
        }
        with pytest.raises(ValueError, match="outside \\[0, 1000\\)"):
            label_sequences(row)

    def test_raises_value_error_on_end_equal_to_num_values(self):
        # Interval is within [0, n), so e == n is out of range
        row = {
            "chan_id": "END_EQ_N",
            "anomaly_sequences": "[[100, 1000]]",
            "num_values": 1000,
        }
        with pytest.raises(ValueError, match="outside \\[0, 1000\\)"):
            label_sequences(row)

    def test_raises_value_error_on_end_exceeding_num_values(self):
        row = {
            "chan_id": "END_GT_N",
            "anomaly_sequences": "[[100, 1500]]",
            "num_values": 1000,
        }
        with pytest.raises(ValueError, match="outside \\[0, 1000\\)"):
            label_sequences(row)

    def test_raises_value_error_if_any_interval_in_list_is_invalid(self):
        # First interval valid, second interval out of range
        row = {
            "chan_id": "MIXED",
            "anomaly_sequences": "[[100, 200], [500, 1200]]",
            "num_values": 1000,
        }
        with pytest.raises(ValueError, match="outside \\[0, 1000\\)"):
            label_sequences(row)
