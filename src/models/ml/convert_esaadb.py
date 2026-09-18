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


def convert_channel(zip_path: str, channel_name: str):
    with zipfile.ZipFile(zip_path) as zf:
        inner = [n for n in zf.namelist() if not n.endswith('/')]
        if not inner:
            manifest["failed"].append({"channel": channel_name, "error": "empty zip"})
            return
        data = zf.read(inner[0])
        inner_name = os.path.basename(inner[0])
    df = load_dataframe_safely(data, inner_name)
    if not isinstance(df, pd.DataFrame):
        df = pd.DataFrame(df)
    # Normalize columns: time index -> 'time'; numeric col(s) -> 'value' (first if multiple)
    df = df.reset_index()
    cols = list(df.columns)
    # Identify datetime-like col
    time_col = None
    for c in cols:
        if np.issubdtype(df[c].dtype, np.datetime64) or 'time' in str(c).lower() or 'date' in str(c).lower():
            time_col = c
            break
    if time_col is None and 'index' in cols:
        time_col = 'index'
    value_cols = [c for c in cols if c != time_col and pd.api.types.is_numeric_dtype(df[c])]
    out_cols = ([time_col] if time_col else []) + value_cols[:1]
    sub = df[out_cols].copy()
    if time_col:
        sub = sub.rename(columns={time_col: 'time'})
    if value_cols:
        sub = sub.rename(columns={value_cols[0]: 'value'})
    sub = sub.dropna()
    out_path = os.path.join(CHANNELS_OUT, f"{channel_name}.csv")
    sub.to_csv(out_path, index=False)
    manifest["converted"].append({
        "channel": channel_name,
        "rows": int(len(sub)),
        "columns": list(sub.columns),
        "startTime": str(sub.iloc[0, 0]) if len(sub) else None,
        "endTime": str(sub.iloc[-1, 0]) if len(sub) else None,
    })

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
for f in sorted(os.listdir(os.path.join(SRC, "telecommands")))[:50]:
    if not f.endswith('.zip'):
        continue
    name = f.replace('.zip', '')
    try:
        with zipfile.ZipFile(os.path.join(SRC, "telecommands", f)) as zf:
            inner = [n for n in zf.namelist() if not n.endswith('/')]
            if not inner:
                continue
            data = zf.read(inner[0])
            inner_name = os.path.basename(inner[0])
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
manifest["telecommandsConverted"] = tc_count

with open(os.path.join(OUT, "manifest.json"), 'w') as fh:
    json.dump(manifest, fh, indent=2)

print(f"\nConverted: {len(manifest['converted'])} channels, failed: {len(manifest['failed'])}, "
      f"pickle-refused: {len(manifest['refusedPickle'])}, telecommands: {tc_count}")
if manifest["refusedPickle"]:
    print("C5: some archives contain pickle payloads and were NOT converted — pickle from "
          "untrusted Zenodo data is arbitrary-code-execution. See manifest.json 'refusedPickle'.")
print(f"Manifest: {os.path.join(OUT, 'manifest.json')}")
