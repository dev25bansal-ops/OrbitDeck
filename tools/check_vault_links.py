#!/usr/bin/env python
"""check_vault_links.py — resolve every internal link in OrbitDeckVault/.

Two link dialects are understood:

  * Obsidian wiki links:  [[Note Name]]  [[Note Name|alias]]  [[Note Name#Heading]]
  * Markdown links:      [text](../relative/path.md)  [text](#anchor)

External URLs (http/https/mailto), bare anchors, and fenced/inline code spans
are ignored.  A wiki link resolves if ANY file in the vault has a matching
stem (Obsidian resolves by basename, and basenames are unique here); a
markdown link resolves relative to the file that contains it.

Exit code is non-zero when any internal link is broken, so this is usable as
a CI gate.  `--json` emits a machine-readable report; `--fix-orphans` is NOT
supported (the checker reports, it does not rewrite prose).

Usage:
    python tools/check_vault_links.py
    python tools/check_vault_links.py --vault OrbitDeckVault --json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_VAULT = REPO_ROOT / "OrbitDeckVault"

WIKI_LINK = re.compile(r"\[\[([^\]\[]+)\]\]")
MD_LINK = re.compile(r"(?<!\!)\[(?:[^\]\[]*)\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
FENCE = re.compile(r"```.*?```", re.S)
INLINE_CODE = re.compile(r"`[^`\n]*`")


def strip_code(text: str) -> str:
    """Blank out fenced blocks and inline code so links inside them are ignored."""
    text = FENCE.sub(lambda m: "\n" * m.group(0).count("\n"), text)
    text = INLINE_CODE.sub(lambda m: " " * len(m.group(0)), text)
    return text


def is_external(target: str) -> bool:
    low = target.lower()
    return low.startswith(("http://", "https://", "mailto:", "ftp://", "tel:", "data:"))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Validate internal links in the OrbitDeck vault.")
    ap.add_argument("--vault", default=str(DEFAULT_VAULT), help="vault root (default: OrbitDeckVault)")
    ap.add_argument("--json", action="store_true", help="emit JSON report")
    ap.add_argument("--quiet", action="store_true", help="only print the summary line")
    args = ap.parse_args(argv)

    vault = Path(args.vault).resolve()
    if not vault.is_dir():
        print(f"ERROR: vault not found: {vault}", file=sys.stderr)
        return 2

    md_files = sorted(p for p in vault.rglob("*.md") if ".obsidian" not in p.parts)
    by_stem: dict[str, list[Path]] = {}
    for p in md_files:
        by_stem.setdefault(p.stem.casefold(), []).append(p)

    broken: list[dict] = []
    checked = 0

    for src in md_files:
        text = src.read_text(encoding="utf-8", errors="replace")
        body = strip_code(text)
        rel_src = src.relative_to(REPO_ROOT).as_posix()

        for m in WIKI_LINK.finditer(body):
            raw = m.group(1).strip()
            target = raw.split("|", 1)[0].split("#", 1)[0].strip()
            if not target:
                continue
            checked += 1
            if target.casefold() not in by_stem:
                line = body[: m.start()].count("\n") + 1
                broken.append({
                    "file": rel_src,
                    "line": line,
                    "kind": "wiki",
                    "target": raw,
                    "reason": "no note with this basename in the vault",
                })

        for m in MD_LINK.finditer(body):
            raw = m.group(1).strip()
            if not raw or raw.startswith("#") or is_external(raw):
                continue
            # Strip a fragment; only the path part is resolved on disk.
            path_part = raw.split("#", 1)[0]
            if not path_part:
                continue
            checked += 1
            target_path = (src.parent / path_part).resolve()
            if not target_path.exists():
                line = body[: m.start()].count("\n") + 1
                broken.append({
                    "file": rel_src,
                    "line": line,
                    "kind": "markdown",
                    "target": raw,
                    "reason": "path does not exist on disk",
                })

    if args.json:
        print(json.dumps({
            "vault": vault.relative_to(REPO_ROOT).as_posix() if vault.is_relative_to(REPO_ROOT) else str(vault),
            "notesScanned": len(md_files),
            "linksChecked": checked,
            "brokenCount": len(broken),
            "broken": broken,
        }, indent=2, ensure_ascii=False))
    else:
        for b in broken:
            print(f"BROKEN {b['file']}:{b['line']} [{b['kind']}] {b['target']} — {b['reason']}")
        if not args.quiet:
            print(f"Vault link check: {len(md_files)} notes, {checked} internal links checked, {len(broken)} broken.")

    return 1 if broken else 0


if __name__ == "__main__":
    sys.exit(main())
