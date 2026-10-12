"""
Unit tests for src/models/ml/convert_esaadb.py safety contracts (C5 / K7-22 / K7-23).

Verifies:
  1. Pickle payloads are STRICTLY REFUSED:
     - By magic bytes (0x80 \x02, 0x80 \x04, etc.)
     - By file extension (.pkl, .p, .pickle)
  2. Safe formats are accepted:
     - CSV text -> valid DataFrame
     - JSON records -> valid DataFrame
     - NPZ arrays with allow_pickle=False -> valid DataFrame
  3. Archive member selection (_pick_member):
     - Prefers safe tabular extensions
     - Ignores README / text / pickle members
     - Returns None when no safe member exists
"""
import io
import pickle
import numpy as np
import pandas as pd
import pytest

from src.models.ml.convert_esaadb import (
    load_dataframe_safely,
    _pick_member,
    PICKLE_REFUSAL,
)


def test_refuses_pickle_magic_bytes():
    # Construct synthetic pickle payload (protocol 4)
    payload = pickle.dumps({"a": [1, 2, 3]}, protocol=4)
    assert payload[0] == 0x80
    assert payload[1] <= 5

    with pytest.raises(ValueError, match="REFUSED: payload is a Python pickle"):
        load_dataframe_safely(payload, "channel_data.bin")


def test_refuses_pickle_extensions_even_without_magic():
    for ext in (".pkl", ".p", ".pickle", ".PKL"):
        with pytest.raises(ValueError, match="REFUSED: payload is a Python pickle"):
            load_dataframe_safely(b"some fake payload", f"channel{ext}")


def test_accepts_valid_csv_payload():
    csv_bytes = b"time,value\n2026-01-01T00:00:00Z,42.5\n2026-01-01T00:00:01Z,43.1\n"
    df = load_dataframe_safely(csv_bytes, "data.csv")
    assert isinstance(df, pd.DataFrame)
    assert len(df) == 2
    assert "value" in df.columns
    assert df["value"].iloc[0] == 42.5


def test_accepts_valid_json_payload():
    json_bytes = b'[{"time": "2026-01-01", "value": 1.23}, {"time": "2026-01-02", "value": 4.56}]'
    df = load_dataframe_safely(json_bytes, "data.json")
    assert isinstance(df, pd.DataFrame)
    assert len(df) == 2
    assert "value" in df.columns
    assert df["value"].iloc[1] == pytest.approx(4.56)


def test_accepts_valid_npz_payload_without_pickle():
    bio = io.BytesIO()
    np.savez(bio, value=np.array([10.0, 20.0, 30.0]))
    npz_bytes = bio.getvalue()

    df = load_dataframe_safely(npz_bytes, "data.npz")
    assert isinstance(df, pd.DataFrame)
    assert len(df) == 3
    assert "value" in df.columns
    assert list(df["value"]) == [10.0, 20.0, 30.0]


def test_refuses_unsupported_binary_payload():
    # Random binary that is not pickle and not npz
    garbage_binary = b"\x00\xff\xfe\xfd\x01\x02\x03\x04"
    with pytest.raises(ValueError, match="REFUSED: unsupported binary payload"):
        load_dataframe_safely(garbage_binary, "unknown.dat")


def test_pick_member_prefers_safe_extensions():
    # Zip member selection should pick safe extensions in priority order
    members = ["README.txt", "thumbnail.png", "data.csv", "dump.pkl"]
    picked = _pick_member(members)
    assert picked == "data.csv"

    members_npz = ["README.txt", "data.npz"]
    assert _pick_member(members_npz) == "data.npz"

    members_unsafe = ["README.txt", "model.pkl", "data.bin"]
    assert _pick_member(members_unsafe) is None
