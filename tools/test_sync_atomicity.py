"""
DEFECT AUDIT — tools/sync_onnx_to_public.py: non-atomic copy leaves a corrupted
deployed .onnx on a mid-copy failure.

DEFECT (demonstrated reachable):
    The non-check sync path does:
        shutil.copyfile(src, dst)
        if os.path.getsize(dst) != src_bytes or sha256_of(dst) != src_sha:
            failures.append(...); continue
        new_files[sub] = {...}
    shutil.copyfile opens `dst` in WRITE mode — truncating whatever was there — and
    then copies byte-for-byte. If the copy raises mid-way (destination disk full,
    I/O error, kill -9), the destination file is left TRUNCATED/CORRUPTED and the
    post-copy sha256 verification is NEVER reached (the exception propagates out of
    sync()). The deployed browser copy is now a bit-flipped/partial .onnx while the
    prior deployedDigests in the metadata still claim a different (intact) file was
    deployed — exactly the "a bit-flipped .onnx would ship silently" risk this tool
    exists to eliminate. The check_only gate only catches it on the NEXT run; a
    reader or build consuming the truncated file in between sees garbage.

    FIX (atomic): copy to a same-directory temp file, verify size+sha256 on the
    temp, then os.replace(temp, dst) (atomic on all supported platforms). On a
    mid-copy failure the temp is cleaned up and the PREVIOUS dst is left intact —
    no partial file is ever published at the destination path.

RED  : a simulated mid-copy failure leaves a truncated .onnx at the destination.
GREEN: the same failure leaves no partial file at the destination (the prior copy,
       if any, is intact; the temp is cleaned up); sync() returns non-zero.
"""
import json
import os
import shutil
import sys
from pathlib import Path

import pytest

# tools/test_sync_atomicity.py lives at <root>/tools/, so repo root is parents[1].
TOOLS_DIR = Path(__file__).resolve().parents[0]
REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import importlib  # noqa: E402

# Load by file path: tools/ is not guaranteed to be a Python package, and importing
# by name would risk pulling a cached copy from a different import route.
import importlib.util  # noqa: E402

spec = importlib.util.spec_from_file_location(
    "sync_onnx_to_public", str(TOOLS_DIR / "sync_onnx_to_public.py"))
sync_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync_mod)


@pytest.fixture
def sync_env(tmp_path, monkeypatch):
    """Isolated src/dst/meta so a sync() call never touches the real repo."""
    src_dir = tmp_path / "src_onnx"
    dst_dir = tmp_path / "dst_onnx"
    src_dir.mkdir()
    dst_dir.mkdir()
    meta_path = tmp_path / "mlTrainedModelsMetadata.json"

    payload = b"\x08onnx-dummy-payload-" + b"X" * 256
    (src_dir / "detector_adcs.onnx").write_bytes(payload)
    meta_path.write_text(json.dumps({
        "metadata": {},
        "subsystems": {"ADCS": {"onnxPath": "/models/onnx/detector_adcs.onnx"}},
        "onnx": {"ADCS": {"path": "src/models/ml/onnx/detector_adcs.onnx"}},
    }), encoding="utf-8")

    monkeypatch.setattr(sync_mod, "SRC_ONNX_DIR", str(src_dir))
    monkeypatch.setattr(sync_mod, "DST_ONNX_DIR", str(dst_dir))
    monkeypatch.setattr(sync_mod, "META_PATH", str(meta_path))
    return {
        "src_dir": src_dir,
        "dst_dir": dst_dir,
        "meta_path": meta_path,
        "payload": payload,
        "fn": "detector_adcs.onnx",
    }


def _simulate_midcopy_failure(src, dst):
    """Truncate the destination path to a few bytes and crash.

    Pre-fix, the non-check sync copies directly to `dst`, so a crash mid-copy
    leaves a truncated file at `dst` — which is exactly what this simulates.
    Post-fix, sync copies to a `.part` temp and only os.replace()s on success,
    so this (simulating the crash) truncates the temp, not `dst`, and `dst` is
    left intact by the fix's cleanup path.
    """
    data = open(src, "rb").read()
    f = open(dst, "wb")  # truncate whatever is at `dst`
    try:
        f.write(data[:3])  # partial write
        raise OSError("simulated disk-full mid-copy")
    finally:
        f.close()


def test_midcopy_failure_does_not_leave_corrupt_deployed_copy(sync_env):
    """A mid-copy failure must not truncate the deployed .onnx at the destination.

    Scenario: a previously-deployed copy exists (complete, from a prior sync).
    A new sync is attempted, and the copy crashes mid-copy. The on-disk state at
    the destination path must still be the complete, previously-deployed payload —
    not a truncated fragment. Pre-fix, the destination is left holding only the
    first few bytes (truncated); post-fix, the original complete copy survives.
    """
    fn = sync_env["fn"]
    src = str(sync_env["src_dir"] / fn)
    dst = str(sync_env["dst_dir"] / fn)

    # Seed the destination with a COMPLETE copy (simulating a prior successful sync).
    with open(dst, "wb") as f:
        f.write(sync_env["payload"])

    monkey = pytest.MonkeyPatch()
    monkey.setattr(sync_mod.shutil, "copyfile",
                   lambda s, d, **kw: _simulate_midcopy_failure(s, d))
    try:
        try:
            rc = sync_mod.sync(check_only=False)
        except Exception:
            rc = -1  # uncaught (pre-fix)
    finally:
        monkey.undo()

    # The destination path must hold the FULL previously-deployed payload, not a
    # truncated fragment. Pre-fix: 3 bytes (RED). Post-fix: the complete 276-byte
    # payload that was there before the failed re-sync (GREEN).
    assert os.path.exists(dst), "destination path should still exist (prior copy intact)"
    with open(dst, "rb") as f:
        on_disk = f.read()
    assert on_disk == sync_env["payload"], (
        f"NON-ATOMIC COPY DEFECT: destination left with {len(on_disk)} bytes "
        f"(truncated) after a mid-copy failure; expected the complete "
        f"{len(sync_env['payload'])}-byte payload that was previously deployed to be "
        "preserved. os.replace of a verified temp copy is required."
    )

    # No stray temp file may be left in the destination dir.
    strays = [p for p in os.listdir(str(sync_env["dst_dir"]))
              if p != fn and p.endswith((".part", ".tmp"))]
    assert not strays, f"stray temp files left in destination: {strays}"

    # Metadata must not claim a successful deploy after a failed copy.
    meta = json.loads(sync_env["meta_path"].read_text(encoding="utf-8"))
    assert "deployedDigests" not in meta.get("onnx", {}), (
        "metadata must not record deployedDigests after a failed sync"
    )


def test_successful_sync_is_atomic_and_verified(sync_env):
    """A successful sync copies, verifies byte-identity, and records digests."""
    fn = sync_env["fn"]
    rc = sync_mod.sync(check_only=False)
    assert rc == 0, f"sync() failed: {rc}"
    dst = str(sync_env["dst_dir"] / fn)
    assert os.path.exists(dst)
    with open(dst, "rb") as f:
        assert f.read() == sync_env["payload"], "deployed copy must be byte-identical"
    meta = json.loads(sync_env["meta_path"].read_text(encoding="utf-8"))
    digests = meta["onnx"]["deployedDigests"]["files"]["ADCS"]
    assert digests["bytes"] == len(sync_env["payload"])
    import hashlib
    assert digests["sha256"] == hashlib.sha256(sync_env["payload"]).hexdigest()


def test_check_only_detects_truncated_deployed_copy(sync_env):
    """The --check gate flags a truncated deployed copy as drift (exit 1)."""
    fn = sync_env["fn"]
    dst = sync_env["dst_dir"] / fn
    dst.write_bytes(sync_env["payload"][:3])  # pre-existing truncated copy
    rc = sync_mod.sync(check_only=True)
    assert rc == 1, "check must fail on a truncated deployed copy"
