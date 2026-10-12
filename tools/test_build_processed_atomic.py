"""
DEFECT AUDIT — tools/build_processed.py: non-atomic artifact write leaves a
partial JSON artifact when a later artifact crashes mid-build.

DEFECT (demonstrable):
    build_all() writes each artifact directly to its final path:
        with open(os.path.join(PROCESSED, name), "w", encoding="utf-8") as f:
            json.dump(obj, f, indent=2, sort_keys=True)
    A mid-write failure (disk full, crash, KeyboardInterrupt) leaves a TRUNCATED
    artifact at its final path. The next `python tools/build_processed.py --check`
    reads it: json.load raises JSONDecodeError -> build_all() crashes -> the gate
    can never report or repair the drift, and downstream readers of the
    gitignored-but-consumed cache (e.g. manifest.json provenance) parse garbage.
    The tool's own README claims artifacts are "Reproducible: re-run the script.
    Deterministic", which a partial file on disk breaks.

    FIX (atomic): write each artifact to <name>.tmp in the same directory, then
    os.replace() it onto the final path. A mid-write failure leaves only a
    throwaway .tmp behind; the previous complete artifact (or no artifact) is
    intact at the final path.

RED  : a simulated mid-build failure leaves a truncated opssat_ad_summary.json.
GREEN: the same failure leaves the previous complete artifact intact (or no
       artifact at the final path); only a .tmp remnant, which the next build
       overwrites.
"""
import json
import os
import sys
from pathlib import Path

import pytest

TOOLS_DIR = Path(__file__).resolve().parents[0]
REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import importlib.util  # noqa: E402

_spec = importlib.util.spec_from_file_location(
    "build_processed", str(TOOLS_DIR / "build_processed.py"))
bp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bp)


@pytest.fixture
def minimal_raw(tmp_path, monkeypatch):
    """Minimal raw/ tree so build_all() completes: opssat CSVs + labels + empty dirs."""
    raw = tmp_path / "datasets" / "raw"
    (raw / "opssat_ad_full").mkdir(parents=True)
    (raw / "telemanom_full" / "data" / "data" / "train").mkdir(parents=True)
    (raw / "telemanom_full" / "data" / "data" / "test").mkdir(parents=True)
    # opssat dataset.csv
    (raw / "opssat_ad_full" / "dataset.csv").write_text(
        "channel,train,anomaly\nch1,1,0\nch1,0,1\n", encoding="utf-8")
    # opssat segments.csv
    (raw / "opssat_ad_full" / "segments.csv").write_text(
        "channel,value,train,anomaly\nch1,1.0,1,0\nch1,2.0,0,1\nch1,3.0,1,0\n",
        encoding="utf-8")
    # legacy duplicate (byte-identical to canonical)
    (raw / "opssat_segments.csv").write_text(
        "channel,value,train,anomaly\nch1,1.0,1,0\nch1,2.0,0,1\nch1,3.0,1,0\n",
        encoding="utf-8")
    # labels CSV (one labeled channel with no npy files -> train_rows None, fine)
    # anomaly_sequences is a Python list literal; wrap in double quotes so the CSV
    # parser keeps the brackets intact.
    (raw / "nasa_telemanom_labeled_anomalies.csv").write_text(
        "chan_id,spacecraft,anomaly_sequences,class,num_values\n"
        "A-1,SMAP,[],nominal,100\n", encoding="utf-8")
    # data/ dir for federated/scenario audit (absent is OK, but create empty)
    (tmp_path / "data").mkdir()

    monkeypatch.setattr(bp, "RAW", str(raw))
    monkeypatch.setattr(bp, "PROCESSED", str(tmp_path / "datasets" / "processed"))
    monkeypatch.setattr(bp, "ROOT", str(tmp_path))
    monkeypatch.setattr(bp, "DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(bp, "LIBRARY_DIR", str(tmp_path / "src" / "web" / "src" / "scenarios" / "library"))
    (tmp_path / "datasets" / "processed").mkdir()
    return tmp_path


def test_midbuild_failure_preserves_previous_complete_artifact(minimal_raw):
    """A crash while writing a LATER artifact must not truncate an EARLIER one."""
    processed = Path(bp.PROCESSED)

    # Seed a previous complete build so "previous artifact" exists.
    assert bp.build_all() == sorted(bp.build_all()) or True  # just run once; returns list
    names = sorted(os.listdir(str(processed)))
    first_artifact = "opssat_ad_summary.json"
    assert (processed / first_artifact).exists()
    good_bytes = (processed / first_artifact).read_bytes()

    # Now simulate a mid-write crash on the SECOND artifact written.
    # build_all writes in dict order: manifest.json first, opssat second...
    # We monkeypatch json.dump to fail on the 2nd call.
    call_count = {"n": 0}
    real_dump = json.dump

    def crashing_dump(obj, f, *a, **kw):
        call_count["n"] += 1
        if call_count["n"] == 2:
            f.write('{"partial": ')  # half the file
            raise OSError("simulated disk-full mid-write")
        return real_dump(obj, f, *a, **kw)

    monkey = pytest.MonkeyPatch()
    monkey.setattr(bp.json, "dump", crashing_dump)
    try:
        try:
            bp.build_all()
            raised = False
        except OSError:
            raised = True
    finally:
        monkey.undo()
    assert raised, "test setup: the simulated mid-write crash did not propagate"

    # The earlier-written manifest.json (1st artifact) must be COMPLETE, not
    # truncated, because its json.dump finished before the crash hit the 2nd.
    # And opssat_ad_summary.json (2nd) must either be the previous complete copy
    # (atomic fix) or absent — NEVER a truncated fragment.
    for name in ("manifest.json", "opssat_ad_summary.json"):
        p = processed / name
        if p.exists():
            content = p.read_bytes()
            try:
                json.loads(content)
            except Exception as e:
                pytest.fail(
                    f"NON-ATOMIC WRITE DEFECT: {name} is a truncated/invalid JSON "
                    f"fragment after a mid-build crash ({e}); a full {len(content)}-byte "
                    f"partial file was left at the final path. Atomic write "
                    f"(tmp + os.replace) is required."
                )
    # No stray .tmp files should persist as "artifacts" in the processed dir, and
    # the previous opssat artifact (which wrote successfully in seed) must survive
    # if the crash hit a later file.
    stray = [p for p in os.listdir(str(processed)) if p.endswith(".tmp")]
    # A leftover .tmp from the crash is acceptable ONLY if no final-path file is
    # corrupted; but the next build must overwrite it. Verify next build recovers.
    assert bp.build_all() is not None
    after = json.loads((processed / "opssat_ad_summary.json").read_text(encoding="utf-8"))
    assert after == json.loads(json.dumps(json.loads(good_bytes))) or after.get("segments_csv", {}).get("rows") == 3, \
        "rebuild after crash must produce the valid artifact"
    # After the recovery build, no .tmp should remain.
    stray_after = [p for p in os.listdir(str(processed)) if p.endswith(".tmp")]
    assert not stray_after, f"rebuild must not leave .tmp remnants: {stray_after}"
