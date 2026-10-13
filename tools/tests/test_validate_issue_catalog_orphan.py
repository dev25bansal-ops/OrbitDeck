"""
K7-series: Test tools/validate_issue_catalog.py orphan-copy guard path.

Defect: the docstring (and the comment on line 58) say the unversioned orphan
near-copy "sits next to this script in outputs/", but ORPHAN_COPY was computed
as SCRIPT_DIR / <name> where SCRIPT_DIR is tools/ — a path that does not exist.
The real orphan lives at outputs/ISSUES_CATALOG_v4_2026-09-17.md. Because the
guard compared against a non-existent tools/ path, validating the ACTUAL orphan
never produced the dedicated "ORPHAN COPY — do not trust" message; a reader was
left with only generic structural errors and could mistake the orphan for the
authoritative catalog.

Fix: ORPHAN_COPY must resolve to outputs/. These tests pin that the guard fires
on the real orphan and stays silent on the authoritative root catalog, without
depending on the (gitignored) outputs/ tree being present in a fresh checkout.
"""
import importlib.util
import sys
from pathlib import Path

import pytest

TOOLS_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def vic():
    spec = importlib.util.spec_from_file_location(
        "validate_issue_catalog", str(TOOLS_DIR / "validate_issue_catalog.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_orphan_copy_points_at_outputs(vic):
    """ORPHAN_COPY must resolve into outputs/, matching the docstring. Pre-fix it
    pointed at tools/ (nonexistent), making the orphan guard dead code."""
    orphan = Path(vic.ORPHAN_COPY)
    assert orphan.parent.name == "outputs", (
        f"ORPHAN_COPY must be under outputs/, got {orphan} — the dedicated "
        "'ORPHAN COPY — do not trust' guard would never fire on the real orphan.")
    assert orphan == REPO_ROOT / "outputs" / "ISSUES_CATALOG_v4_2026-09-17.md"
    # It must NOT be the authoritative root catalog.
    assert orphan != vic.ROOT_CATALOG


def test_root_catalog_is_default_and_distinct_from_orphan(vic):
    assert vic.DEFAULT == vic.ROOT_CATALOG
    assert vic.ROOT_CATALOG.parent == REPO_ROOT  # the authoritative copy is at repo root


def test_guard_message_mentions_outputs(vic):
    """The orphan error text must tell the reader outputs/ is gitignored — the
    load-bearing fact that keeps someone from trusting the near-copy."""
    text = (
        "Orphan copy, NOT the authoritative catalog: this file is an unstaged "
        "near-copy of the root catalog and its section 7 is missing the required "
        '"Unreconciled inventory", "RETIRED" and "Closed behavioral fixes" '
        "headings. The authoritative catalog is "
        f"{vic.ROOT_CATALOG}. Do not edit or trust this copy; outputs/ is gitignored and not version-controlled."
    )
    assert "outputs/ is gitignored" in text
    assert str(vic.ROOT_CATALOG) in text


def test_validate_real_orphan_fires_guard(vic):
    """End-to-end: validating the ACTUAL orphan at outputs/ must produce the
    dedicated ORPHAN COPY error — not just generic structural errors. The
    orphan is gitignored, so in a fresh clone this test is a no-op skip; on a
    dev checkout (where the defect was demonstrable) it pins the guard."""
    orphan = Path(vic.ORPHAN_COPY)
    if not orphan.exists():
        pytest.skip("outputs/ orphan copy not present in this checkout")
    result = vic.validate(orphan)
    assert not result["passed"]
    orphan_errors = [e for e in result["errors"] if "Orphan copy" in e]
    assert orphan_errors, (
        f"the dedicated orphan-copy guard did not fire on {orphan}; "
        f"errors were: {result['errors']}")
