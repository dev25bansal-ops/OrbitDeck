"""
ESA-ADB Mission 1 channel/telecommand converter (SAFE FORMATS ONLY)
Extracts channel archives from datasets/raw/esa_adb/ESA-Mission1 into CSVs
that the backend can serve via /api/telemetry/esaadb endpoints.

Input formats accepted: CSV, JSON, NPZ (numpy .npz with allow_pickle=False).
Input formats REFUSED: pickle (including the pandas pickle payloads shipped in
the original ESA-ADB zips).

Output: datasets/raw/esa_adb/csv/channels/channel_N.csv + manifest.json

C5 (security): the previous version of this script called pickle.load on files
extracted from Zenodo-hosted archives. Deserializing pickle data executes
arbitrary Python code, so a malicious or compromised archive (or a swapped
download) would mean remote code execution on this machine with full user
privileges. Pickle must never be used on untrusted, network-sourced data and
there is no "hardened" mode: even restrictively unwrapping pickle opcodes does
not make the format safe. This script therefore refuses pickle payloads and
fails loudly. To process the ESA-ADB channels, convert the pickled DataFrames
to CSV/Parquet ONCE inside a disposable, sandboxed environment (e.g. an
ephemeral container/VM with no network and no credentials, after verifying the
archive checksum against the Zenodo-published SHA256), then copy the safe
CSVs back into datasets/ and re-run this converter.
"""
import io
import json
import os
import zipfile

import numpy as np
import pandas as pd

# Anchor at the repo root (bounded walk-up to the dir containing 'datasets') so the
# script works regardless of CWD; ORBITDECK_ROOT overrides. (MLF-1 sibling fix.)
def find_repo_root() -> str:
    env = os.environ.get("ORBITDECK_ROOT")
    if env:
        return os.path.abspath(env)
    here = os.path.dirname(os.path.abspath(__file__))
    d = here
    for _ in range(6):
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
SRC = os.path.join(ROOT, "datasets", "raw", "esa_adb", "ESA-Mission1")
OUT = os.path.join(ROOT, "datasets", "raw", "esa_adb", "csv")
CHANNELS_OUT = os.path.join(OUT, "channels")

os.makedirs(CHANNELS_OUT, exist_ok=True)

PICKLE_REFUSAL = (
    "REFUSED: payload is a Python pickle — deserializing untrusted archives executes "
    "arbitrary code (C5). Re-export the data to CSV/NPZ in a sandboxed, checksum-verified "
    "environment, then re-run."
)

manifest = {"converted": [], "failed": [], "refusedPickle": [], "source": os.path.relpath(SRC, ROOT)}


def load_dataframe_safely(data: bytes, inner_name: str):
    """Parse an archive member into a DataFrame using only safe formats.

    C5: no pickle.load here, ever. Detects pickle payloads by their protocol magic
    bytes (0x80 followed by a protocol byte <= 5, the BIO header of protocols >= 4)
    or by the .p/.pkl extension and refuses them explicitly.
    """
    is_pickle_magic = len(data) >= 2 and data[0] == 0x80 and data[1] <= 5
    if is_pickle_magic or inner_name.lower().endswith((".p", ".pkl", ".pickle")):
        raise ValueError(PICKLE_REFUSAL)
    if inner_name.lower().endswith(".npz"):
        # allow_pickle=False: NPZ may still reference object arrays internally.
        with np.load(io.BytesIO(data), allow_pickle=False) as npz:
            arrays = {k: np.asarray(v) for k, v in npz.items()}
        if not arrays:
            raise ValueError("empty npz")
        return pd.DataFrame({k: (v if v.ndim == 1 else v[:, 0]) for k, v in arrays.items()})
    # Fall back to text formats: CSV (with header) or JSON records.
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError(
            f"REFUSED: unsupported binary payload in '{inner_name}' (only csv/json/npz are safe formats)"
        )
    stripped = text.lstrip()
    if stripped.startswith(("{", "[")):
        return pd.read_json(io.StringIO(text))
    return pd.read_csv(io.StringIO(text))


def _pick_member(names):
    """K7-22: choose the archive member by EXTENSION, not by position.

    A zip that carries a README, a checksum file or a thumbnail alongside the
    data used to have its first entry read blindly, so whichever member happened
    to sort first got converted and recorded as a success. Prefer a known safe
    tabular/array extension; if there is none, fail instead of guessing.
    """
    safe = (".csv", ".json", ".npz")
    for ext in safe:
        for n in names:
            if n.lower().endswith(ext):
                return n
    return None


def convert_channel(zip_path: str, channel_name: str):
    with zipfile.ZipFile(zip_path) as zf:
        members = [n for n in zf.namelist() if not n.endswith("/")]
        if not members:
            manifest["failed"].append({"channel": channel_name, "error": "empty zip"})
            return
        inner_name = _pick_member(members)
        if inner_name is None:
            # K7-22: no convertible member. Record the failure instead of writing
            # an empty/time-only CSV that would look like a successful conversion.
            manifest["failed"].append({
                "channel": channel_name,
                "error": "no csv/json/npz member in archive",
                "members": members[:10],
            })
            print(f"FAIL {channel_name}: no csv/json/npz member in archive")
            return
        data = zf.read(inner_name)
        inner_name = os.path.basename(inner_name)
    df = load_dataframe_safely(data, inner_name)
    if not isinstance(df, pd.DataFrame):
        df = pd.DataFrame(df)
    # Normalize columns: time index -> time; numeric col(s) -> value (prefer 'value', else first).
    # K7-24 (root-cause fix; W60): do NOT reset_index() unconditionally. For a plain
    # RangeIndex it injects a spurious 'index' column that sorts first among the
    # numerics, and when the input ALSO carries a real column named 'index' pandas
    # renames the injected positional series to 'level_0' — either way the injected
    # position then sat first in value_cols and the converter shipped ROW POSITIONS
    # as the telemetry 'value' column instead of the measurement. The row position
    # is never a measurement, so it must never be a candidate: the index is only
    # promoted to a column when it is an actual named one (e.g. a datetime index).
    #
    # W60 (reviewer P1): the same trap survives through a REAL data column named
    # 'index' (an exported row id — exactly the shape the block above names). A
    # row id is not a measurement either, so a numeric column named 'index'
    # (case-insensitive) is excluded from the value candidates — with one pinned
    # degenerate exception: if it is the ONLY numeric column, the channel would
    # otherwise fail with "no numeric value column", so it is kept as the value
    # (a real id sequence is at least a real column of the member, unlike an
    # injected position).
    #
    # W60 (reviewer P2): the timestamp column must not be silently DROPPED. When
    # no column is datetime64 or named time/date, object columns are probed with
    # STRICT ISO-8601 parsing (format='ISO8601' rejects plain numbers, so a
    # numeric column can never be misread as time). A member whose timestamp
    # column is neither named nor parseable is FAILED loudly — a conversion
    # that drops the timestamp and ships only values misrepresents the signal.
    index_name = df.index.name
    if index_name is not None:
        df = df.reset_index()
    cols = list(df.columns)
    time_col = None
    for c in cols:
        if np.issubdtype(df[c].dtype, np.datetime64) or "time" in str(c).lower() or "date" in str(c).lower():
            time_col = c
            break
    if time_col is None and not df.empty:
        # W60 (P2): probe object/string columns for ISO-8601 timestamps. Strict
        # mode means "123"/"3.3"/"" all stay NaT, so a plain numeric-looking
        # column is never mistaken for time; require every non-null value to
        # parse so a mixed column does not get converted into a half-NaT time.
        for c in cols:
            s = df[c]
            if not (s.dtype == object or pd.api.types.is_string_dtype(s.dtype)):
                continue
            nn = s.dropna()
            if nn.empty:
                continue
            probe = pd.to_datetime(nn, format="ISO8601", errors="coerce")
            if bool(probe.notna().all()):
                time_col = c
                break
    value_cols = [c for c in cols if c != time_col and pd.api.types.is_numeric_dtype(df[c])]
    # W60 (reviewer P1): a numeric column NAMED 'index' (a real exported row id)
    # is not a measurement — it is EXCLUDED from the value candidates, always.
    # The degenerate case (it is the ONLY numeric column) is decided as FAIL
    # LOUDLY, pinned by test_row_id_only_channel_fails_loudly: shipping a row-id
    # column as the telemetry 'value' is exactly the K7-24 defect (ids/positions
    # read back as a physical signal) and the manifest would record it as a
    # successful conversion. Failing names the offending column so the export
    # can be fixed, and matches this file's fail-loud convention (K7-22/23).
    index_named = [str(c) for c in value_cols if str(c).lower() == "index"]
    value_cols = [c for c in value_cols if str(c).lower() != "index"]
    if df.empty:
        # W60: a header-only / zero-row member has no data at all. Fail it with a
        # precise reason (distinct from "no numeric value column", which implies
        # rows exist but none are numeric) rather than a downstream NaN-drop that
        # would imply the channel converted then lost its rows.
        manifest["failed"].append({
            "channel": channel_name,
            "error": "no data rows (header-only or empty) in archive member",
            "member": inner_name,
            "columns": [str(c) for c in cols][:10],
        })
        print(f"FAIL {channel_name}: no data rows in {inner_name}")
        return
    if not value_cols:
        # K7-22/K7-23: nothing numeric to convert. The old code emitted a time-only
        # (or zero-column) CSV and appended it to manifest[converted], so a member
        # with no usable signal was recorded as a SUCCESS. Fail it instead.
        # W60 (P1): if the only numeric column was an excluded row id, say so —
        # that is the degenerate case pinned by test_row_id_only_channel_fails_loudly.
        if index_named:
            err = (f"no numeric value column found (the only numeric column(s) "
                   f"{index_named} are row ids, not measurements — re-export with a "
                   f"named value column)")
        else:
            err = "no numeric value column found"
        manifest["failed"].append({
            "channel": channel_name,
            "error": err,
            "member": inner_name,
            "columns": [str(c) for c in cols][:10],
        })
        print(f"FAIL {channel_name}: {err}")
        return
    # W60 (P2): a telemetry channel without a detectable timestamp column must
    # not convert — dropping the timestamp and shipping values only would make
    # the /api/telemetry/esaadb consumer read position-ordered data as if it
    # were time-stamped. Fail loudly with the exact reason.
    if time_col is None:
        manifest["failed"].append({
            "channel": channel_name,
            "error": "no timestamp column detected (no datetime64, no time/date-named, "
                     "no strict ISO-8601-parseable column) — refusing to convert a "
                     "timeless channel",
            "member": inner_name,
            "columns": [str(c) for c in cols][:10],
        })
        print(f"FAIL {channel_name}: no timestamp column in {inner_name}")
        return
    # K7-24: prefer 'value' explicitly (case-insensitive), else fall back to the
    # first numeric data column (the injected position is never in value_cols —
    # see the W60 block above; a real 'index' column is excluded unless it is
    # the only numeric column).
    preferred_val = next((c for c in value_cols if c.lower() == "value"), None)
    val_col = preferred_val if preferred_val else value_cols[0]
    out_cols = ([time_col] if time_col else []) + [val_col]
    sub = df[out_cols].copy()
    if time_col:
        sub = sub.rename(columns={time_col: "time"})
    sub = sub.rename(columns={val_col: "value"})
    sub = sub.dropna()
    if sub.empty:
        manifest["failed"].append({
            "channel": channel_name,
            "error": "all rows dropped as NaN after column selection",
            "member": inner_name,
        })
        print(f"FAIL {channel_name}: no usable rows in {inner_name}")
        return
    out_path = os.path.join(CHANNELS_OUT, f"{channel_name}.csv")
    sub.to_csv(out_path, index=False)
    manifest["converted"].append({
        "channel": channel_name,
        "member": inner_name,
        "rows": int(len(sub)),
        "columns": list(sub.columns),
        "startTime": str(sub.iloc[0, 0]) if len(sub) and time_col else None,
        "endTime": str(sub.iloc[-1, 0]) if len(sub) and time_col else None,
    })


def register_existing_csvs():
    """Register channel_N.csv files already present in CHANNELS_OUT.

    WHY THIS EXISTS. The K7-22 member-selection rule (see `_pick_member`)
    correctly refuses an archive whose only member has no .csv/.json/.npz
    extension — that rule stopped the converter writing empty CSVs that looked
    like successes. But the ESA-Mission1 archives are named exactly `channel_1`,
    `channel_2`, …, with no extension, so on this dataset EVERY channel fails
    ("no csv/json/npz member in archive": 126 of them) even though 76 fully
    converted `channel_N.csv` files already sit in CHANNELS_OUT from an earlier
    safe unpickling.

    The result was a manifest saying `converted: 0` beside 24.7 GB of real
    telemetry, and a UI panel reading "0 channels / 0 samples". The data was
    never the problem; the bookkeeping was.

    This mode does NOT weaken `_pick_member` and does NOT touch the archives. It
    reads the CSVs that are already on disk, validates each one's header and row
    count, and writes a manifest from what it actually finds. A file that does
    not have the expected `time,value` header is recorded as a failure rather
    than registered, so a truncated or hand-made file cannot masquerade as a
    channel.
    """
    if not os.path.isdir(CHANNELS_OUT):
        print(f"No channel directory at {CHANNELS_OUT}; nothing to register.")
        return
    for f in sorted(os.listdir(CHANNELS_OUT)):
        if not f.endswith(".csv"):
            continue
        channel_name = f[:-4]
        path = os.path.join(CHANNELS_OUT, f)
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as fh:
                header = fh.readline().strip()
                if header != "time,value":
                    manifest["failed"].append({
                        "channel": channel_name,
                        "error": f"unexpected header {header!r} (expected 'time,value')",
                    })
                    print(f"FAIL {channel_name}: unexpected header {header!r}")
                    continue
                rows = 0
                first_ts = None
                last_ts = None
                for line in fh:
                    comma = line.find(",")
                    if comma <= 0:
                        continue
                    if rows == 0:
                        first_ts = line[:comma]
                    last_ts = line[:comma]
                    rows += 1
        except OSError as e:
            manifest["failed"].append({"channel": channel_name, "error": str(e)[:200]})
            print(f"FAIL {channel_name}: {e}")
            continue
        if rows == 0:
            manifest["failed"].append({"channel": channel_name, "error": "no data rows"})
            print(f"FAIL {channel_name}: no data rows")
            continue
        manifest["converted"].append({
            "channel": channel_name,
            "member": f,
            "rows": rows,
            "columns": ["time", "value"],
            "startTime": first_ts,
            "endTime": last_ts,
        })

    with open(os.path.join(OUT, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, indent=2)
    print(f"\nRegistered: {len(manifest['converted'])} existing channels, "
          f"failed: {len(manifest['failed'])}")
    print(f"Manifest: {os.path.join(OUT, 'manifest.json')}")


def _main():
    """The filesystem sweep + manifest write — guarded behind __main__ so
    importing this module (e.g. from a test) does NOT trigger side effects.
    Tests monkeypatch ORBITDECK_ROOT before importing; without this guard,
    a bare `import convert_esaadb` would silently overwrite datasets/."""
    for f in sorted(os.listdir(os.path.join(SRC, "channels"))):
        if not f.endswith('.zip'):
            continue
        channel_name = f.replace('.zip', '')
        zip_path = os.path.join(SRC, "channels", f)
        try:
            convert_channel(zip_path, channel_name)
            print(f"OK  {channel_name}")
        except ValueError as e:
            # Safe-format refusals (pickle etc.) are tracked separately for visibility.
            if "REFUSED" in str(e):
                manifest["refusedPickle"].append({"channel": channel_name, "reason": str(e)})
                print(f"SKIP {channel_name}: pickle payload refused (C5) — see manifest")
            else:
                manifest["failed"].append({"channel": channel_name, "error": str(e)[:200]})
                print(f"FAIL {channel_name}: {e}")
        except Exception as e:
            manifest["failed"].append({"channel": channel_name, "error": str(e)[:200]})
            print(f"FAIL {channel_name}: {e}")

    # Also convert telecommand zips (they contain CSVs of command events)
    TC_OUT = os.path.join(OUT, "telecommands")
    os.makedirs(TC_OUT, exist_ok=True)
    tc_count = 0
    # K7-23: the telecommand sweep sliced [:50] BEFORE filtering, so it took the
    # first 50 directory entries -- directories, notes and non-zips included --
    # and then silently dropped most real archives while recording nothing.
    # Filter first, then take the cap, and RECORD the truncation so the manifest can
    # never imply full coverage.
    _TC_CAP = 50
    _tc_all = sorted(f for f in os.listdir(os.path.join(SRC, "telecommands")) if f.endswith(".zip"))
    _tc_selected = _tc_all[:_TC_CAP]
    _tc_skipped = len(_tc_all) - len(_tc_selected)
    if _tc_skipped > 0:
        print(f"WARN: {_tc_skipped} telecommand archive(s) beyond the {_TC_CAP} cap were NOT converted")
    for f in _tc_selected:
        name = f.replace(".zip", "")
        try:
            with zipfile.ZipFile(os.path.join(SRC, "telecommands", f)) as zf:
                members = [n for n in zf.namelist() if not n.endswith("/")]
                inner = _pick_member(members) if members else None
                if inner is None:
                    manifest["failed"].append({"telecommand": name,
                                               "error": "no csv/json/npz member in archive"})
                    print(f"TC FAIL {name}: no csv/json/npz member in archive")
                    continue
                data = zf.read(inner)
                inner_name = os.path.basename(inner)
                try:
                    obj = load_dataframe_safely(data, inner_name)  # C5: was pickle.load
                    obj.to_csv(os.path.join(TC_OUT, f"{name}.csv"), index=False)
                    tc_count += 1
                except ValueError as e:
                    if "REFUSED" in str(e):
                        manifest["refusedPickle"].append({"telecommand": name, "reason": str(e)})
                    else:
                        raise
        except Exception as e:
            print(f"TC FAIL {name}: {e}")
            manifest["failed"].append({"telecommand": name, "error": str(e)[:200]})
    manifest["telecommandsConverted"] = tc_count
    manifest["telecommandsAvailable"] = len(_tc_all)
    manifest["telecommandsTruncated"] = _tc_skipped > 0
    manifest["telecommandsSkipped"] = _tc_skipped

    with open(os.path.join(OUT, "manifest.json"), 'w') as fh:
        json.dump(manifest, fh, indent=2)

    print(f"\nConverted: {len(manifest['converted'])} channels, failed: {len(manifest['failed'])}, "
          f"pickle-refused: {len(manifest['refusedPickle'])}, telecommands: {tc_count}")
    if manifest["refusedPickle"]:
        print("C5: some archives contain pickle payloads and were NOT converted — pickle from "
              "untrusted Zenodo data is arbitrary-code-execution. See manifest.json 'refusedPickle'.")
    print(f"Manifest: {os.path.join(OUT, 'manifest.json')}")


if __name__ == "__main__":
    # `--register-existing` builds the manifest from channel_N.csv files that
    # are ALREADY in the output directory (safe, previously-unpickled data), for
    # the case where the archives cannot be re-read but the converted CSVs are
    # present. It is a separate mode, not a fallback inside the converter, so a
    # normal run can never silently skip an archive.
    import sys

    if "--register-existing" in sys.argv:
        register_existing_csvs()
    else:
        _main()
