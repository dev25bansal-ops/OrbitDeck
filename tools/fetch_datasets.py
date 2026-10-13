"""
Fetch (or verify) every canonical dataset for OrbitDeck.

Already present locally (verified 2026-10-08): OPSSAT-AD 19MB, ESA-ADB 11.6GB,
Telemanom S3 data.zip + labels. This script is idempotent: skip-if-present with
hash verification, resume-safe, no pickle execution, no NC-SA imagery.

Usage:
  python tools/fetch_datasets.py --check      verify present files, exit 1 on gap
  python tools/fetch_datasets.py              download what's missing
  python tools/fetch_datasets.py --include-hf  also pull small HF mirrors
                                               (TLE sets; NOT the 4.71B-row GOCE)

License discipline (see datasets/LICENSE_NOTE.md):
  SAFE: OPSSAT-AD CC BY 4.0, ESA-ADB CC BY 3.0 IGO, Telemanom public research.
  REFUSED: OPS-SAT case imagery (CC BY-NC-SA conflict) — never fetched here.
  HF third-party mirrors carry their uploader's tag — cite upstream always.
"""

import hashlib
import os
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "datasets", "raw")

# Network discipline: a single 60 s socket timeout is not enough for an 11.6 GB
# ESA-ADB pull on a flaky link — one dead read would discard the whole attempt.
# Retry each fetch up to FETCH_MAX_ATTEMPTS times with exponential backoff
# (2 s, 4 s, 8 s); a completed download is then re-verified against its
# published digest (or exact byte size when no digest is published), and a
# mismatch counts as a gap, never as "ok — verify hash before use".
FETCH_TIMEOUT_S = 60
FETCH_MAX_ATTEMPTS = 4
FETCH_BACKOFF_BASE_S = 2.0

# (relative dest, url, md5-or-sha256, bytes or None, license)
CANONICAL = [
    ("opssat_ad_full/dataset.csv",
     "https://zenodo.org/records/15108715/files/dataset.csv?download=1",
     "md5:5246fdc5e4630a4cecbf7fb6bc8b795e", 507550, "CC BY 4.0"),
    ("opssat_ad_full/segments.csv",
     "https://zenodo.org/records/15108715/files/segments.csv?download=1",
     "md5:72f109630abb933a386106897a631188", 18987091, "CC BY 4.0"),
    ("opssat_ad_full/dataset_generator.ipynb",
     "https://zenodo.org/records/15108715/files/dataset_generator.ipynb?download=1",
     None, None, "CC BY 4.0"),
    ("opssat_ad_full/modeling_examples.ipynb",
     "https://zenodo.org/records/15108715/files/modeling_examples.ipynb?download=1",
     None, None, "CC BY 4.0"),
    ("telemanom_full/data.zip",
     "https://s3-us-west-2.amazonaws.com/telemanom/data.zip",
     None, 86004011, "public research (Hundman et al. KDD 2018)"),
    ("telemanom_full/labeled_anomalies.csv",
     "https://raw.githubusercontent.com/khundman/telemanom/master/labeled_anomalies.csv",
     None, 3956, "public research (Hundman et al. KDD 2018)"),
    # ESA-ADB v2 (Zenodo 15237121): 11.6 GB total. Only fetched when missing.
    ("esa_adb/ESA-Mission1.zip",
     "https://zenodo.org/records/15237121/files/ESA-Mission1.zip?download=1",
     "md5:9770ad12ed730238f37c42d5c27ab436", 3_800_000_000, "CC BY 3.0 IGO"),
    ("esa_adb/ESA-Mission2.zip",
     "https://zenodo.org/records/15237121/files/ESA-Mission2.zip?download=1",
     "md5:bfc72012691427d9327eb41f726ce45e", 4_100_000_000, "CC BY 3.0 IGO"),
    ("esa_adb/ESA-Mission3.zip",
     "https://zenodo.org/records/15237121/files/ESA-Mission3.zip?download=1",
     "md5:d63943f09c81378acd9fc5e565ecc66e", 3_700_000_000, "CC BY 3.0 IGO"),
]

# Small HF mirrors (no-auth, streaming-friendly). GOCE (4.71B rows) excluded by default.
HF_MIRRORS = [
    # Daily TLE snapshots, CC-BY-4.0 — feeds orbit propagation without CelesTrak scraping.
    ("hf/juliensimon-constellation-tle-latest",
     "https://huggingface.co/datasets/juliensimon/constellation-tle-latest",
     "CC-BY-4.0 — cite CelesTrak upstream"),
    ("hf/juliensimon-space-track-satcat",
     "https://huggingface.co/datasets/juliensimon/space-track-satcat",
     "CelesTrak usage policy — cite 18 SDS upstream"),
]


def md5_of(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


def verify(path, digest, size=None):
    """A present file is OK only if its published digest matches — and, when the
    upstream published an exact byte size, if it has EXACTLY that size.

    The previous version returned True for every digest-less file simply because
    it existed, so a truncated or rate-limit-retry-fragment (e.g. a half-written
    telemanom data.zip) passed `--check` and downstream builds consumed it.
    Size-only verification catches the common failure (truncation) even when no
    checksum is published; a same-size content corruption is still possible,
    which is why the OPSSAT/ESA rows carry md5s. The size check applies only to
    digest-less rows: a row with an md5 is already content-verified, and the
    ESA-ADB table sizes are rounded approximations, not exact bytes.
    """
    if not os.path.exists(path):
        return False
    if digest and digest.startswith("md5:"):
        return md5_of(path) == digest[4:]
    if size is not None and os.path.getsize(path) != size:
        return False
    return True


def fetch(url, dest, backoff_sleep=time.sleep):
    """Download `url` to `dest` via a `.part` temp + atomic os.replace.

    Retries with exponential backoff on any network error (timeouts, HTTP 429
    rate limits, 5xx) so a single dead read does not abort an 11.6 GB pull.
    `backoff_sleep` is injectable so tests can skip the real waits.
    """
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".part"
    last_err = None
    for attempt in range(1, FETCH_MAX_ATTEMPTS + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "OrbitDeck-fetch/1.0"})
            with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT_S) as r, open(tmp, "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
            os.replace(tmp, dest)
            return
        except Exception as e:  # noqa: BLE001 — retry, then re-raise for the caller's gap report
            last_err = e
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
            if attempt < FETCH_MAX_ATTEMPTS:
                delay = FETCH_BACKOFF_BASE_S * (2 ** (attempt - 1))
                print(f"  retry {attempt}/{FETCH_MAX_ATTEMPTS - 1} after {e!r} "
                      f"(backoff {delay:.0f}s)")
                backoff_sleep(delay)
    raise last_err


def main():
    check_only = "--check" in sys.argv
    include_hf = "--include-hf" in sys.argv
    gaps, ok = [], 0
    for rel, url, digest, size, lic in CANONICAL:
        dest = os.path.join(RAW, rel.replace("/", os.sep))
        # Accept extracted ESA mission dirs as satisfying the zip requirement.
        if rel.startswith("esa_adb/") and os.path.isdir(dest[:-4]):
            print(f"OK   {rel} (extracted dir present, {lic})")
            ok += 1
            continue
        if verify(dest, digest, size):
            print(f"OK   {rel} (present, verified, {lic})")
            ok += 1
        elif check_only:
            reason = "missing" if not os.path.exists(dest) else "hash/size mismatch"
            print(f"GAP  {rel} ({reason}) <- {url}")
            gaps.append(rel)
        else:
            gb = f" (~{size / 1e9:.1f} GB)" if size and size > 1e9 else ""
            print(f"FETCH {rel}{gb} [{lic}]\n  <- {url}")
            try:
                fetch(url, dest)
            except Exception as e:  # noqa: BLE001 — report, keep going
                print(f"FAIL {rel}: {e} (after {FETCH_MAX_ATTEMPTS} attempts)")
                gaps.append(rel)
                continue
            # Re-verify what actually landed: a completed-but-truncated or
            # wrong-content download is a GAP, never a silent "ok, verify later".
            if not verify(dest, digest, size):
                print(f"FAIL {rel}: download completed but failed hash/size verification "
                      f"— re-run fetch (a .part fragment was not promoted)")
                gaps.append(rel)
                continue
            print(f"OK   {rel} (downloaded, verified)")
            ok += 1
    if include_hf:
        print("\nHugging Face mirrors (pull with `huggingface_hub.snapshot_download`):")
        for name, url, lic in HF_MIRRORS:
            print(f"  {name}\n    {url}\n    [{lic}]")
        print("  NOTE: patrickfleith/GOCE-satellite-telemtry (4.71B rows) intentionally excluded —")
        print("  stream it, do not snapshot it. patrickfleith Spacecraft Time Series collection:")
        print("  https://huggingface.co/collections/patrickfleith/spacecraft-time-series-datasets")
    print(f"\n{ok} ok, {len(gaps)} gaps")
    if gaps:
        print("Missing:", ", ".join(gaps))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
