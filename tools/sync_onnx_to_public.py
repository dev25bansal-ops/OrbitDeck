"""
A12/H1 fix — deployed-ONNX ↔ parity-ONNX evidence chain.

The training pipeline (src/models/ml/train_on_real_data.py) exports parity-verified
ONNX graphs to src/models/ml/onnx/, while the browser loads its copies from
src/web/public/models/onnx/. Before this script nothing guaranteed those two sets of
files were the SAME bytes — the audit found the deployed copies had drifted from the
parity ONNX (different sizes, no digest recorded).

This tool closes the chain:

  1. copies every src/models/ml/onnx/*.onnx → src/web/public/models/onnx/ (sync copies ONLY),
  2. records {file, bytes, sha256} per detector into
     src/web/src/data/mlTrainedModelsMetadata.json under onnx.deployedDigests,
  3. stamps onnx.deployedDigests.computedAtSync (the parity note field) and verifies
     the destination bytes match the source after copying.

Modes:
  python tools/sync_onnx_to_public.py           — copy + record digests (writes metadata)
  python tools/sync_onnx_to_public.py --check   — CI gate: verify deployed copies are
                                                   byte-identical to the ml/ sources and
                                                   the metadata digests match; NEVER writes.
                                                   Exit 1 on any drift.

The metadata JSON is edited ONLY through this script (or the training pipeline) — never
by hand — so the digests always describe the files that actually ship.

CI wiring (ci.yml, owned by d02 — this line is what the A12 evidence chain needs):

  - name: Verify deployed ONNX matches parity ONNX (A12/H1)
    run: python tools/sync_onnx_to_public.py --check
"""
import datetime as _dt
import hashlib
import json
import os
import shutil
import sys


def find_repo_root() -> str:
    env = os.environ.get("ORBITDECK_ROOT")
    if env:
        return os.path.abspath(env)
    # tools/sync_onnx_to_public.py lives at <root>/tools/
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


ROOT = find_repo_root()
SRC_ONNX_DIR = os.path.join(ROOT, "src", "models", "ml", "onnx")
DST_ONNX_DIR = os.path.join(ROOT, "src", "web", "public", "models", "onnx")
META_PATH = os.path.join(ROOT, "src", "web", "src", "data", "mlTrainedModelsMetadata.json")


def sha256_of(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def source_files() -> list:
    if not os.path.isdir(SRC_ONNX_DIR):
        raise FileNotFoundError(f"parity ONNX source dir missing: {SRC_ONNX_DIR}")
    return sorted(f for f in os.listdir(SRC_ONNX_DIR) if f.endswith(".onnx"))


def subsystem_for_file(meta_onnx: dict, filename: str) -> str:
    """Map detector_adcs.onnx → 'ADCS' via onnx[<sub>].path basename (metadata is the source of truth)."""
    for sub, doc in meta_onnx.items():
        if sub == "deployedDigests":
            continue
        p = doc.get("path") if isinstance(doc, dict) else None
        if p and os.path.basename(str(p).replace("\\", "/")) == filename:
            return sub
    # Fallback: derive from the filename (detector_<name>.onnx) upper-cased.
    stem = filename[: -len(".onnx")]
    if stem.startswith("detector_"):
        stem = stem[len("detector_"):]
    return stem.upper()


def load_metadata() -> dict:
    with open(META_PATH, encoding="utf-8") as f:
        return json.load(f)


def sync(check_only: bool = False) -> int:
    files = source_files()
    if not files:
        print("ERROR: no .onnx files found in", SRC_ONNX_DIR, file=sys.stderr)
        return 1

    meta = load_metadata()
    meta_onnx = meta.setdefault("onnx", {})
    digests = meta_onnx.get("deployedDigests") or {}
    digest_files = digests.get("files") or {}

    failures = []
    new_files = {}
    for fn in files:
        src = os.path.join(SRC_ONNX_DIR, fn)
        dst = os.path.join(DST_ONNX_DIR, fn)
        src_bytes = os.path.getsize(src)
        src_sha = sha256_of(src)
        sub = subsystem_for_file(meta_onnx, fn)

        if check_only:
            if not os.path.isfile(dst):
                failures.append(f"{fn}: deployed copy MISSING at {dst}")
                continue
            if os.path.getsize(dst) != src_bytes:
                failures.append(
                    f"{fn}: deployed size {os.path.getsize(dst)} != source size {src_bytes} — run "
                    "python tools/sync_onnx_to_public.py")
                continue
            if sha256_of(dst) != src_sha:
                failures.append(f"{fn}: deployed sha256 != source sha256 (same size) — run "
                                "python tools/sync_onnx_to_public.py")
                continue
            rec = digest_files.get(sub)
            if not rec or rec.get("sha256") != src_sha or rec.get("bytes") != src_bytes:
                failures.append(f"{fn}: metadata onnx.deployedDigests.files['{sub}'] does not match "
                                "the deployed bytes — run python tools/sync_onnx_to_public.py")
                continue
            print(f"OK {sub} {fn}: {src_bytes} bytes sha256={src_sha[:16]}... (deployed == parity == metadata)")
        else:
            os.makedirs(DST_ONNX_DIR, exist_ok=True)
            # K7-26: atomic deploy. Copy to a same-directory temp, verify size+sha256
            # on the temp, then os.replace() it over dst. A mid-copy failure (dest
            # disk full, I/O error, kill -9) must never leave a truncated .onnx at
            # the deployed path — that would ship a bit-flipped graph while the prior
            # digests still claim a different file was deployed. On failure the temp
            # is removed and the PREVIOUS dst (if any) is left intact.
            tmp_copy = dst + ".part"
            try:
                shutil.copyfile(src, tmp_copy)
            except Exception as e:  # noqa: BLE001 — a failed copy must not escape as a crash
                if os.path.exists(tmp_copy):
                    try:
                        os.remove(tmp_copy)
                    except OSError:
                        pass
                failures.append(f"{fn}: copy to {dst} failed mid-copy ({e}); "
                                "previous deployed copy left intact")
                continue
            # Post-copy verification: the temp must be byte-identical before it is
            # promoted to the deployed path.
            if os.path.getsize(tmp_copy) != src_bytes or sha256_of(tmp_copy) != src_sha:
                if os.path.exists(tmp_copy):
                    try:
                        os.remove(tmp_copy)
                    except OSError:
                        pass
                failures.append(f"{fn}: copy verification FAILED (temp != src after copy); "
                                "previous deployed copy left intact")
                continue
            os.replace(tmp_copy, dst)  # atomic on all supported platforms
            new_files[sub] = {"file": fn, "bytes": src_bytes, "sha256": src_sha}
            print(f"SYNC {sub} {fn}: {src_bytes} bytes sha256={src_sha[:16]}...")

    if check_only:
        if failures:
            for f in failures:
                print("DRIFT:", f, file=sys.stderr)
            return 1
        print("A12/H1 check passed: all deployed ONNX byte-match the parity ONNX and recorded digests.")
        return 0

    missing = [f for f in files if subsystem_for_file(meta_onnx, f) not in new_files]
    if missing:
        for f in failures:
            print("ERROR:", f, file=sys.stderr)
        print(f"ERROR: {len(missing)} file(s) not synced: {missing}", file=sys.stderr)
        return 1

    meta_onnx["deployedDigests"] = {
        "computedAtSync": _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "src/models/ml/onnx",
        "target": "src/web/public/models/onnx",
        "note": ("Deployed browser copies are byte-identical to the parity-verified training "
                 "exports in src/models/ml/onnx (A12/H1 evidence chain). Regenerate with: "
                 "python tools/sync_onnx_to_public.py; CI gate: --check."),
        "files": new_files,
    }
    # K7-27 (same discipline as the artifact writers): metadata JSON is
    # git-tracked, so a mid-write crash (disk full, Ctrl-C) would truncate the
    # committed file itself — the next clone/checkout carries a JSON fragment and
    # --check dies on json.load before it can report anything. Write to a
    # same-directory .tmp, then os.replace() onto the final path.
    tmp_meta = META_PATH + ".tmp"
    with open(tmp_meta, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    os.replace(tmp_meta, META_PATH)
    # ASCII-only output: Windows cp1252 consoles crash on '→' (UnicodeEncodeError).
    print(f"Metadata digests written: {META_PATH} -> onnx.deployedDigests "
          f"({len(new_files)} detectors, computedAtSync={meta_onnx['deployedDigests']['computedAtSync']})")
    return 0


def main() -> int:
    check = "--check" in sys.argv[1:]
    return sync(check_only=check)


if __name__ == "__main__":
    sys.exit(main())
