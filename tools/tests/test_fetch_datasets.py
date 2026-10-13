"""
K7-series: Test tools/fetch_datasets.py network-error handling and verification.

Confirms the defect class: the original fetch() had a single 60 s socket timeout
and NO retries, and verify() returned True for ANY digest-less file that merely
existed — so a truncated download (rate-limit retry fragment, dead mid-transfer)
passed --check and was consumed by downstream builds. After the fix:
  * verify() enforces the published byte size on digest-less rows;
  * fetch() retries up to FETCH_MAX_ATTEMPTS with exponential backoff;
  * a completed download is re-verified; a mismatch is a gap, not "ok, verify later".

All network calls are mocked (urllib.request.urlopen) — no real traffic.
"""
import hashlib
import importlib.util
import io
import os
import sys
import urllib.error
from pathlib import Path

import pytest

TOOLS_DIR = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location(
    "fetch_datasets", str(TOOLS_DIR / "fetch_datasets.py"))
fd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fd)


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _md5(b):
    return "md5:" + hashlib.md5(b).hexdigest()


# ── verify() ──────────────────────────────────────────────────────────────────

def test_verify_digestless_truncated_file_fails(tmp_path):
    """A half-written data.zip (no published digest, wrong size) must NOT pass."""
    p = tmp_path / "data.zip"
    p.write_bytes(b"partial-bytes")
    assert fd.verify(str(p), None, size=86_004_011) is False
    assert fd.verify(str(p), None, size=len(b"partial-bytes")) is True


def test_verify_md5_mismatch_fails(tmp_path):
    p = tmp_path / "segments.csv"
    p.write_bytes(b"wrong content")
    assert fd.verify(str(p), _md5(b"right content"), size=len(b"wrong content")) is False
    assert fd.verify(str(p), _md5(b"wrong content")) is True


def test_verify_missing_file_fails(tmp_path):
    assert fd.verify(str(tmp_path / "absent"), None, size=10) is False


# ── fetch() retry/backoff ─────────────────────────────────────────────────────

def test_fetch_retries_with_exponential_backoff_then_succeeds(tmp_path, monkeypatch):
    """Two dead reads followed by success: backoffs must be 2 s, 4 s (exponential).

    delay after failing attempt k = FETCH_BACKOFF_BASE_S * 2**(k-1) = 2, 4, 8, ...
    """
    payload = b"X" * 3_000_000
    dest = str(tmp_path / "sub" / "file.bin")
    sleeps = []
    calls = {"n": 0}

    def fake_urlopen(req, timeout=None):
        calls["n"] += 1
        assert timeout == fd.FETCH_TIMEOUT_S, "socket timeout must stay bounded"
        if calls["n"] <= 2:
            raise urllib.error.URLError("simulated dead read / rate limit")
        return FakeResponse(payload)

    monkeypatch.setattr(fd.urllib.request, "urlopen", fake_urlopen)

    # backoff_sleep is an explicit parameter of fetch (default time.sleep);
    # pass a recorder so the test does not actually wait.
    fd.fetch("https://example.invalid/f", dest, backoff_sleep=lambda s: sleeps.append(s))

    assert calls["n"] == 3
    assert sleeps == [2.0, 4.0], f"expected exponential backoff [2, 4], got {sleeps}"
    assert open(dest, "rb").read() == payload
    assert not os.path.exists(dest + ".part"), "no .part remnant after success"


def test_fetch_exhausts_retries_and_raises(tmp_path, monkeypatch):
    def fake_urlopen(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, 429, "rate limited", {}, None)

    monkeypatch.setattr(fd.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(urllib.error.HTTPError):
        fd.fetch("https://example.invalid/f", str(tmp_path / "f.bin"),
                 backoff_sleep=lambda s: None)
    # A failed attempt must not leave a .part fragment behind.
    assert not os.path.exists(str(tmp_path / "f.bin.part"))


def test_fetch_success_first_try_no_backoff(tmp_path, monkeypatch):
    sleeps = []
    monkeypatch.setattr(fd.urllib.request, "urlopen",
                        lambda req, timeout=None: FakeResponse(b"ok"))
    dest = str(tmp_path / "ok.bin")
    fd.fetch("https://example.invalid/f", dest, backoff_sleep=lambda s: sleeps.append(s))
    assert sleeps == []
    assert open(dest, "rb").read() == b"ok"
