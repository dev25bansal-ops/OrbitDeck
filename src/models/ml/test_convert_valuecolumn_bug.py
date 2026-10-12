"""
K7-24 DEFECT AUDIT — convert_esaadb.py value-column selection bug.

DEFECT (demonstrated reachable):
    convert_channel() normalizes columns via:
        df = df.reset_index()
        ...
        out_cols = ([time_col] if time_col else []) + value_cols[:1]
    df.reset_index() injects a numeric 'index' column that sorts FIRST among the
    numeric columns. value_cols[:1] therefore picks 'index', and the converter
    emits ROW INDICES (0,1,2,...) as the telemetry 'value' column instead of the
    actual measurement. Example (real channel):
        time,value
        2000-01-01 00:00:02.805,0     <- 0 is row index 0, not 0.13791034
        2000-01-01 00:01:32.805,1     <- 1 is row index 1
    This silently corrupts EVERY converted channel (the 'value' column is always
    wrong), and the manifest still reports it as a successful conversion with
    rows= len(sub) — the count is honest, the VALUES are not.

    The defect is in the SOURCE file (src/models/ml/convert_esaadb.py) and is NOT
    covered by test_convert_esaadb.py (which only exercises load_dataframe_safely
    and _pick_member, both of which are sound). This test drives the real
    convert_channel() against an ISOLATED ORBITDECK_ROOT so the import-time sweep
    and its side-effects (csv/ writes, manifest.json) never touch the real repo.

RED  : values == [0,1,2]      (bug: row indices shipped as telemetry)
GREEN: values == [1.5,2.5,3.5] (fix: prefer an explicit 'value' column)
"""
import os
import sys
import tempfile
import zipfile

import numpy as np
import pandas as pd
import pytest

ML_MODULE = "src.models.ml.convert_esaadb"


def _make_zip(path, inner_name, inner_bytes):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(inner_name, inner_bytes)


@pytest.fixture
def isolated_root(tmp_path, monkeypatch):
    """Point ORBITDECK_ROOT at an empty temp root BEFORE importing the module.

    The module runs its full sweep at import time (no __main__ guard), so we must
    anchor it to a temp root first — otherwise it would sweep and overwrite the
    REAL datasets/raw/esa_adb/csv/ artifacts. After import we additionally
    monkeypatch the module-level output constants so convert_channel writes only
    into the temp dir.
    """
    root = tmp_path
    (root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels").mkdir(parents=True)
    (root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "telecommands").mkdir(parents=True)
    (root / "datasets" / "raw" / "esa_adb" / "csv" / "channels").mkdir(parents=True)
    (root / "datasets" / "raw" / "esa_adb" / "csv" / "telecommands").mkdir(parents=True)

    monkeypatch.setenv("ORBITDECK_ROOT", str(root))

    # Fresh import against the isolated root (drop any cached real-repo module).
    sys.modules.pop(ML_MODULE, None)
    import importlib
    mod = importlib.import_module(ML_MODULE)
    yield mod, root
    sys.modules.pop(ML_MODULE, None)


def _run_channel(mod, root, zip_path, channel_name):
    """Call the module's real convert_channel into the isolated output dir."""
    mod.CHANNELS_OUT = str(root / "datasets" / "raw" / "esa_adb" / "csv" / "channels")
    mod.manifest = {"converted": [], "failed": [], "refusedPickle": [], "source": "iso"}
    mod.convert_channel(zip_path, channel_name)
    return mod.manifest


def test_value_column_is_telemetry_not_row_index(isolated_root):
    """K7-24 RED->GREEN: a normal time,value CSV must yield the measurement, not 0,1,2."""
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "ch1.zip"
    _make_zip(str(zip_path), "data.csv",
              b"time,value\n"
              b"2026-01-01T00:00:00Z,1.5\n"
              b"2026-01-01T00:00:01Z,2.5\n"
              b"2026-01-01T00:00:02Z,3.5\n")

    manifest = _run_channel(mod, root, str(zip_path), "ch1")
    assert not manifest["failed"], f"channel unexpectedly failed: {manifest['failed']}"
    assert len(manifest["converted"]) == 1
    assert manifest["converted"][0]["rows"] == 3

    out_csv = root / "datasets" / "raw" / "esa_adb" / "csv" / "channels" / "ch1.csv"
    df = pd.read_csv(out_csv)
    values = list(df["value"])
    # RED: [0,1,2]   GREEN: [1.5,2.5,3.5]
    assert values == [1.5, 2.5, 3.5], (
        f"K7-24 VALUE-COLUMN DEFECT: expected telemetry [1.5,2.5,3.5], got {values}. "
        "The converter emitted row indices as the telemetry 'value' column."
    )
    times = list(df["time"])
    assert times == ["2026-01-01T00:00:00Z", "2026-01-01T00:00:01Z", "2026-01-01T00:00:02Z"]


def test_value_column_when_value_is_not_first_data_column(isolated_root):
    """K7-24: even if the time col sorts before value, the measurement must win over 'index'."""
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "ch2.zip"
    # 'value' is the second data column (a leading 'id'-like numeric col is absent),
    # so the only non-time numeric cols are the injected 'index' and 'value'.
    _make_zip(str(zip_path), "data.csv",
              b"time,value\n"
              b"2026-01-01T00:00:00Z,7.25\n"
              b"2026-01-01T00:00:01Z,8.75\n")

    manifest = _run_channel(mod, root, str(zip_path), "ch2")
    assert len(manifest["converted"]) == 1, manifest
    out_csv = root / "datasets" / "raw" / "esa_adb" / "csv" / "channels" / "ch2.csv"
    values = list(pd.read_csv(out_csv)["value"])
    assert values == [7.25, 8.75], (
        f"K7-24: expected [7.25,8.75], got {values} (row indices would be [0,1])"
    )


def test_no_value_column_uses_first_numeric_not_row_index(isolated_root):
    """K7-24 root cause (W60): when NO column is named 'value', the first non-time
    NUMERIC data column must win — and the row position must never be a candidate.

    The K7-24 fix (prefer an explicit 'value') leaves this case to the fallback,
    but the fallback used to be `value_cols[0]` where `value_cols` was computed
    AFTER an unconditional reset_index() — so the injected 'index' position
    column sorted first and [0, 1, ...] was shipped as telemetry.
    RED  : values == [0, 1]   (row positions shipped as the measurement)
    GREEN: values == [7.25, 8.75]
    """
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chnovalue.zip"
    _make_zip(str(zip_path), "data.csv",
              b"time,measurement\n"
              b"2026-01-01T00:00:00Z,7.25\n"
              b"2026-01-01T00:00:01Z,8.75\n")

    manifest = _run_channel(mod, root, str(zip_path), "chnovalue")
    assert len(manifest["converted"]) == 1, manifest
    out_csv = root / "datasets" / "raw" / "esa_adb" / "csv" / "channels" / "chnovalue.csv"
    values = list(pd.read_csv(out_csv)["value"])
    assert values == [7.25, 8.75], (
        f"K7-24 ROOT-CAUSE DEFECT: row positions shipped as telemetry, got {values}. "
        "The injected position column must never be a value candidate."
    )


def test_real_index_column_is_not_masked_by_injected_position(isolated_root):
    """W60 (reviewer P1): a REAL numeric column named 'index' is a row id, not a
    measurement — it must be EXCLUDED from the value candidates, and the actual
    measurement column must win.

    This pins two historical defects at once:
      * pre-root-cause: the unconditional reset_index() made the INJECTED position
        (renamed 'level_0' here to dodge the collision) sort first, so [0, 1] —
        row positions — were shipped as the value.
      * reviewer P1: even with the injection fixed, `value_cols[0]` on a header of
        `time,index,measurement` (no 'value' present) picks the real 'index' row id
        [5, 6] — still not the physical signal.

    GREEN: the measurement [7.25, 8.75] is the value; neither the injected
    positions [0, 1] nor the row ids [5, 6] are shipped.
    """
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chidx.zip"
    _make_zip(str(zip_path), "data.csv",
              b"time,index,measurement\n"
              b"2026-01-01T00:00:00Z,5,7.25\n"
              b"2026-01-01T00:00:01Z,6,8.75\n")

    manifest = _run_channel(mod, root, str(zip_path), "chidx")
    assert len(manifest["converted"]) == 1, manifest
    out_csv = root / "datasets" / "raw" / "esa_adb" / "csv" / "channels" / "chidx.csv"
    values = list(pd.read_csv(out_csv)["value"])
    assert values == [7.25, 8.75], (
        f"row id or injected position shipped as telemetry: got {values} "
        "(the measurement is [7.25, 8.75]; a row id is [5, 6], positions [0, 1])"
    )


def test_reviewer_p1_shape_time_index_reading(isolated_root):
    """W60 (reviewer P1), exact flagged shape: header `time,index,reading` with a
    real exported row id and a measurement NOT named 'value'.

    RED  (pre-P1-fix): time_col='time', value_cols=['index','reading'], no 'value'
           -> val_col='index' -> output time,value contains 0,1,2... and the
           manifest records a SUCCESSFUL conversion.
    GREEN: the row id is excluded, 'reading' is the value.
    """
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chp1.zip"
    _make_zip(str(zip_path), "data.csv",
              b"time,index,reading\n"
              b"2026-01-01T00:00:00Z,10,4.5\n"
              b"2026-01-01T00:00:01Z,11,5.5\n"
              b"2026-01-01T00:00:02Z,12,6.5\n")

    manifest = _run_channel(mod, root, str(zip_path), "chp1")
    assert len(manifest["converted"]) == 1, manifest
    out_csv = root / "datasets" / "raw" / "esa_adb" / "csv" / "channels" / "chp1.csv"
    values = list(pd.read_csv(out_csv)["value"])
    assert values == [4.5, 5.5, 6.5], (
        f"reviewer P1 DEFECT: row id shipped as telemetry, got {values} "
        "(reading is [4.5, 5.5, 6.5]; the row id is [10, 11, 12])"
    )


def test_row_id_only_channel_fails_loudly(isolated_root):
    """W60 (P1) degenerate case, DECIDED: a channel whose only numeric column is
    a row id named 'index' must FAIL LOUDLY — not silently ship the id as the
    telemetry 'value'. Shipping ids/positions as a physical signal is exactly the
    K7-24 defect, and the manifest must not record it as a successful conversion.
    The failure names the offending column so the export can be fixed.
    """
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chidsonly.zip"
    _make_zip(str(zip_path), "data.csv",
              b"time,index\n"
              b"2026-01-01T00:00:00Z,10\n"
              b"2026-01-01T00:00:01Z,11\n")

    manifest = _run_channel(mod, root, str(zip_path), "chidsonly")
    assert not manifest["converted"], (
        f"row-id-only channel must not be recorded as converted: {manifest['converted']}"
    )
    assert len(manifest["failed"]) == 1
    err = manifest["failed"][0]["error"]
    assert "row id" in err, f"failure must name the row-id column, got: {err}"
    assert "index" in err, err


def test_bom_prefix_does_not_corrupt_value(isolated_root):
    """A UTF-8 BOM at the start of the CSV must not corrupt the value column.

    pandas' read_csv strips the UTF-8 BOM deterministically (verified: the header
    comes out as exactly ['time', 'value']), so this member ALWAYS converts — the
    test therefore pins the exact converted values (no conditional that can be
    empty). It must never report value=0 (row position) or value=NaN.
    """
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chbom.zip"
    _make_zip(str(zip_path), "data.csv",
              b"\xef\xbb\xbftime,value\n2026-01-01T00:00:00Z,7.25\n")

    manifest = _run_channel(mod, root, str(zip_path), "chbom")
    assert len(manifest["converted"]) == 1, (
        f"BOM-prefixed time,value CSV must convert (pandas strips the BOM), "
        f"got failures: {manifest['failed']}"
    )
    out_csv = root / "datasets" / "raw" / "esa_adb" / "csv" / "channels" / "chbom.csv"
    df = pd.read_csv(out_csv)
    assert len(df) == 1
    assert list(df["value"]) == [7.25], f"BOM case value corrupted: {list(df['value'])}"
    assert list(df["time"]) == ["2026-01-01T00:00:00Z"], (
        f"BOM case time column corrupted: {list(df['time'])}"
    )


def test_iso8601_timestamp_column_not_named_time_is_detected(isolated_root):
    """W60 (reviewer P2), detected case: a timestamp column that is NOT named
    time/date and is parsed as object strings must still be detected as the time
    column via strict ISO-8601 inference — the timestamp must not be silently
    dropped.

    RED  (pre-P2-fix): time_col=None (no time/date name, object dtype) -> the
           timestamp column is dropped, the numeric column shipped as the
           value, and the conversion is recorded as a SUCCESS with no time.
    GREEN: the ISO-8601 column becomes 'time'; the numeric column is the value.
    """
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chiso.zip"
    # '0' is the numeric value column (parsed int64, so it can never be misread
    # as time by the object-only ISO probe); '1' is the ISO-8601 timestamp.
    _make_zip(str(zip_path), "data.csv",
              b"0,1\n"
              b"3.3,2026-01-01T00:00:00Z\n"
              b"4.4,2026-01-01T00:00:01Z\n")

    manifest = _run_channel(mod, root, str(zip_path), "chiso")
    assert len(manifest["converted"]) == 1, manifest
    out_csv = root / "datasets" / "raw" / "esa_adb" / "csv" / "channels" / "chiso.csv"
    df = pd.read_csv(out_csv)
    assert list(df.columns) == ["time", "value"]
    assert list(df["time"]) == ["2026-01-01T00:00:00Z", "2026-01-01T00:00:01Z"], (
        f"ISO-8601 timestamp column dropped or mis-ordered: {list(df['time'])}"
    )
    assert list(df["value"]) == [3.3, 4.4], (
        f"numeric column must be the value, got {list(df['value'])}"
    )


def test_numeric_column_is_never_misread_as_time(isolated_root):
    """W60 (P2) guard: the ISO-8601 probe must not promote a numeric-looking
    string column to the time column. Plain numbers, leading-zero ids, and
    floats all stay NaT under strict ISO-8601, so a member with NO real timestamp
    column fails loudly instead of shipping a value-less/timeless conversion.
    """
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chnotime.zip"
    _make_zip(str(zip_path), "data.csv",
              b"id,reading\n"
              b"000123,3.3\n"
              b"000124,4.4\n")

    manifest = _run_channel(mod, root, str(zip_path), "chnotime")
    assert not manifest["converted"], (
        f"a member with no detectable timestamp column must fail, got: {manifest['converted']}"
    )
    assert len(manifest["failed"]) == 1
    assert "no timestamp column" in manifest["failed"][0]["error"], manifest["failed"][0]["error"]


def test_mixed_timestamp_column_fails_loudly(isolated_root):
    """W60 (P2) guard: a column where some (but not all) values parse as ISO-8601
    must NOT be treated as the time column — a half-NaT time column would corrupt
    the channel. Fails loudly (no detectable timestamp)."""
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chmixtime.zip"
    _make_zip(str(zip_path), "data.csv",
              b"stamp,reading\n"
              b"2026-01-01T00:00:00Z,3.3\n"
              b"NOT-A-DATE,4.4\n")

    manifest = _run_channel(mod, root, str(zip_path), "chmixtime")
    assert not manifest["converted"], (
        f"a mixed (partly-unparseable) timestamp column must fail, got: {manifest['converted']}"
    )
    assert len(manifest["failed"]) == 1
    assert "no timestamp column" in manifest["failed"][0]["error"], manifest["failed"][0]["error"]


def test_truncated_final_line_dropped_honestly(isolated_root):
    """A final line truncated mid-value must be dropped (NaN), not crash; count is honest."""
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chtrunc.zip"
    # '2.5' -> truncated to '2.' (still parses as 2.0) is NOT the interesting case;
    # instead truncate so the value field becomes empty/NaN so dropna removes it.
    _make_zip(str(zip_path), "data.csv",
              b"time,value\n"
              b"2026-01-01T00:00:00Z,1.5\n"
              b"2026-01-01T00:00:01Z")  # value field missing -> NaN

    manifest = _run_channel(mod, root, str(zip_path), "chtrunc")
    assert len(manifest["converted"]) == 1, manifest
    out_csv = root / "datasets" / "raw" / "esa_adb" / "csv" / "channels" / "chtrunc.csv"
    df = pd.read_csv(out_csv)
    # The truncated row is dropped as NaN; only the first real row survives.
    assert len(df) == 1, f"expected 1 surviving row, got {len(df)}"
    assert list(df["value"]) == [1.5]


def test_header_only_channel_fails_loudly(isolated_root):
    """A header-only CSV has no usable rows: the channel must be FAILED, not converted."""
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chempty.zip"
    _make_zip(str(zip_path), "data.csv", b"time,value\n")

    manifest = _run_channel(mod, root, str(zip_path), "chempty")
    assert not manifest["converted"], "header-only channel must not be recorded as converted"
    assert len(manifest["failed"]) == 1
    err = manifest["failed"][0]["error"]
    assert "no usable rows" in err or "dropped as NaN" in err or "no data rows" in err, err


def test_ragged_row_fails_loudly_not_silent(isolated_root):
    """A data row with MORE fields than the header must not silently mis-convert."""
    mod, root = isolated_root
    chdir = root / "datasets" / "raw" / "esa_adb" / "ESA-Mission1" / "channels"
    zip_path = chdir / "chragged.zip"
    # 'time,value' header (2 cols); a 3-field data row -> pandas ParserError.
    _make_zip(str(zip_path), "data.csv",
              b"time,value\n"
              b"2026-01-01T00:00:00Z,1.0\n"
              b"2026-01-01T00:00:01Z,2.0,99\n")

    # The real convert_channel catches Exception and records a failure.
    mod.CHANNELS_OUT = str(root / "datasets" / "raw" / "esa_adb" / "csv" / "channels")
    mod.manifest = {"converted": [], "failed": [], "refusedPickle": [], "source": "iso"}
    # convert_channel itself does not catch parser errors (only the top-level sweep
    # does), so drive it through the same try/except the sweep uses.
    try:
        mod.convert_channel(str(zip_path), "chragged")
    except Exception as e:
        mod.manifest["failed"].append({"channel": "chragged", "error": str(e)[:200]})

    assert not mod.manifest["converted"], "ragged channel must not be recorded as converted"
    assert len(mod.manifest["failed"]) == 1, (
        f"ragged row should be recorded as a failure, got {mod.manifest}"
    )
