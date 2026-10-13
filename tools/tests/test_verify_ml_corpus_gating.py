"""
K7-series: Test tools/verify_ml_corpus.py gating — the check must actually GATE.

Defects confirmed before the fix (deterministic signals, not guesses):
  1. CWD crash: running the script from any directory other than the repo root
     raised FileNotFoundError before a single check printed.
  2. Dead gate: the scaler-mean check printed maxAbsDiff but the exit code was
     `bool(problems) or any(l.startswith('  !!') for l in [])` — the second term
     iterates an empty list, so a corrupted scaler_mean still exited 0 while
     printing "OK: ... (bit-exact scaler means)".
  3. NaN blindness: a channel .npy with a NaN passed, even though the trainer
     (train_on_real_data.py K7-25) refuses to train from such a channel.
  4. Unhandled pickle: an object-array .npy crashed with a bare traceback
     instead of a problem line.

After the fix, each of the four signals must produce exit 1 (or a clean
problem line feeding it). Envs are built in tmp dirs with ORBITDECK_ROOT —
the module anchors every path to its own location, overridable for tests.
"""
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

TOOLS_DIR = Path(__file__).resolve().parents[1]
SCRIPT = TOOLS_DIR / "verify_ml_corpus.py"


def _build_env(root: Path, n_rows=60, nan_in=None, pickle_in=None):
    """One subsystem, two small .npy channels.

    `pickle_in` PLANTS an object-dtype .npy (a real pickle payload) as attack
    input so the module's allow_pickle=False refusal path is exercised. The
    planted file is only ever WRITTEN here; it is never loaded with
    allow_pickle=True anywhere in this test (the module under test loads with
    allow_pickle=False and must refuse it).
    """
    (root / "src" / "web" / "src" / "data").mkdir(parents=True)
    (root / "ch").mkdir(parents=True)
    rng = np.random.default_rng(42)
    chans = []
    for cid in ("A-1", "A-2"):
        arr = rng.normal(0.0, 1.0, size=(n_rows, 25)).astype(np.float64)
        if cid == nan_in:
            arr[5, 0] = np.nan
        rel = f"ch/{cid}.npy"
        if cid == pickle_in:
            # Plant a pickle payload (object dtype); the module must refuse it.
            np.save(root / rel, np.zeros((2, 2), dtype=object), allow_pickle=True)
        else:
            np.save(root / rel, arr)
        chans.append({"channelId": cid, "file": rel.replace("/", "\\"),
                      "rows": n_rows, "sourceRows": n_rows})
    return chans


def _load_module(root: Path):
    spec = importlib.util.spec_from_file_location("vmc_test", str(SCRIPT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _finish_env(root: Path, mod, chans, scaler_corrupt=False):
    """Fill metadata with scaler constants the module's mirrors produce,
    then write it — the clean case must exit 0 for real, not vacuously."""
    blocks = []
    for c in chans:
        p = root / "ch" / (c["channelId"] + ".npy")
        try:
            arr = np.load(p, allow_pickle=False)
        except ValueError:
            continue
        series = arr[:, 0].astype(np.float64)
        if not bool(np.isfinite(series).all()):
            continue
        mean, std = float(series.mean()), float(series.std())
        series = (series - mean) / (std + 1e-9)
        series = mod.decimate_chunk_mean(series, mod.MAX_ROWS_PER_CHANNEL)
        blocks.append(mod.featurize(series))
    X = np.vstack(blocks)
    scaler_mean = X.mean(axis=0).tolist()
    if scaler_corrupt:
        scaler_mean[3] += 0.5
    meta = {"subsystems": {"ADCS": {
        "trainedChannel": chans, "trainingSamples": int(X.shape[0]),
        "scaler_mean": scaler_mean,
        "scaler_scale": [1.0] * mod.MAX_FEATURES,
    }}}
    (root / "src" / "web" / "src" / "data" / "mlTrainedModelsMetadata.json").write_text(
        json.dumps(meta), encoding="utf-8")


def _run_inproc(root, mod, **kw):
    chans = _build_env(root, **kw)
    _finish_env(root, mod, chans)
    return mod.main()


def test_clean_corpus_exits_zero(tmp_path, monkeypatch):
    root = tmp_path / "root"
    monkeypatch.setenv("ORBITDECK_ROOT", str(root))
    mod = _load_module(root)
    assert _run_inproc(root, mod) == 0


def test_scaler_drift_now_fails(tmp_path, monkeypatch):
    """The pre-fix dead gate: a corrupted scaler_mean printed the diff but
    exited 0. It must now exit 1."""
    root = tmp_path / "root"
    monkeypatch.setenv("ORBITDECK_ROOT", str(root))
    mod = _load_module(root)
    chans = _build_env(root)
    _finish_env(root, mod, chans, scaler_corrupt=True)
    assert mod.main() == 1


def test_nan_channel_now_fails(tmp_path, monkeypatch):
    root = tmp_path / "root"
    monkeypatch.setenv("ORBITDECK_ROOT", str(root))
    mod = _load_module(root)
    assert _run_inproc(root, mod, nan_in="A-1") == 1


def test_training_samples_drift_now_fails(tmp_path, monkeypatch):
    """A metadata trainingSamples that no longer equals the recomputed train-split
    row count is drift (train_on_real_data.py:293 records int(X.shape[0]))."""
    root = tmp_path / "root"
    monkeypatch.setenv("ORBITDECK_ROOT", str(root))
    mod = _load_module(root)
    chans = _build_env(root)
    _finish_env(root, mod, chans)
    meta_path = root / "src" / "web" / "src" / "data" / "mlTrainedModelsMetadata.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    meta["subsystems"]["ADCS"]["trainingSamples"] += 1
    meta_path.write_text(json.dumps(meta), encoding="utf-8")
    assert mod.main() == 1


def test_pickle_payload_reported_not_traceback(tmp_path, monkeypatch, capsys):
    root = tmp_path / "root"
    monkeypatch.setenv("ORBITDECK_ROOT", str(root))
    mod = _load_module(root)
    rc = _run_inproc(root, mod, pickle_in="A-2")
    out = capsys.readouterr().out
    assert rc == 1
    assert "refused" in out, f"pickle payload must be a problem line, got: {out[-400:]}"


def test_cli_is_cwd_independent(tmp_path, monkeypatch):
    """Pre-fix: running from tools/ crashed with FileNotFoundError. The CLI must
    work from any CWD (ORBITDECK_ROOT points at the env; CWD is tools/)."""
    root = tmp_path / "root"
    monkeypatch.setenv("ORBITDECK_ROOT", str(root))
    mod = _load_module(root)
    _run_inproc(root, mod)
    r = subprocess.run(
        [sys.executable, str(SCRIPT)],
        cwd=str(TOOLS_DIR),
        env={**os.environ, "ORBITDECK_ROOT": str(root)},
        capture_output=True, text=True,
    )
    assert r.returncode == 0, f"CLI failed from tools/ CWD: {r.stderr[-300:]}"
    assert "OK:" in r.stdout
