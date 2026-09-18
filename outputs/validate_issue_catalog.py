"""Validate the OrbitDeck catalog's issue inventory, not its factual claims.
Definitions are issue headings or IDs at the start of a table's first cell.
Retired definitions must occur only under one RETIRED heading.
Usage: python validate_issue_catalog.py [catalog-path]
"""
from pathlib import Path
from collections import defaultdict
import json
import re
import sys

DEFAULT = Path(__file__).with_name('ISSUES_CATALOG_v4_2026-09-17.md')
ID = r'(?:BUG|PERF|SEC|QL|ARCH|TD)-\d{2}'
HEADER = re.compile(r'^(#{1,6})\s+(.+?)\s*#*\s*$')
TOKEN = re.compile(r'\b(' + ID + r')\b')
RANGE = re.compile(r'\b(' + ID + r')\s*(?:through|to|[\u2013\u2014])\s*(' + ID + r')\b')
SLASH = re.compile(r'\b((?:BUG|PERF|SEC|QL|ARCH|TD)-)(\d{2})((?:/\d{2})+)\b')
EXPECTED_ACTIVE = {f'{p}-{n:02d}' for p, count in
                   [('BUG', 6), ('PERF', 12), ('SEC', 10),
                    ('QL', 5), ('ARCH', 4), ('TD', 4)]
                   for n in range(1, count + 1)}
# Explicit historical references carried in this document, not inferred from prose.
EXPECTED_RETIRED = {'BUG-18', 'ARCH-05'}
# Batch-defined in the UNRECONCILED INVENTORY section: referenced IDs that prior
# handoff context mentions without recorded evidence; intentionally have no
# dedicated per-ID entries in this catalog.
EXPECTED_UNRECONCILED = {f'SEC-{n:02d}' for n in range(11, 20)} | \
                        {'PERF-13', 'QL-06', 'QL-07', 'BUG-07', 'BUG-10', 'BUG-11'}


def validate(path):
    text = path.read_text(encoding='utf-8')
    definitions = defaultdict(list)
    references = defaultdict(list)
    headers = []
    retired_sections = []
    unreconciled_sections = []
    retired_depth = None
    unreconciled_depth = None
    retired_ids = set()
    unreconciled_ids = set()
    errors = []
    in_fence = False
    for lineno, line in enumerate(text.splitlines(), 1):
        if line.lstrip().startswith('```'):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        heading = HEADER.match(line)
        candidate = None
        if heading:
            depth, title = len(heading[1]), heading[2]
            headers.append({'line': lineno, 'level': depth, 'title': title})
            if retired_depth is not None and depth <= retired_depth:
                retired_depth = None
            if unreconciled_depth is not None and depth <= unreconciled_depth:
                unreconciled_depth = None
            if title.strip().upper() == 'RETIRED':
                retired_sections.append(lineno)
                retired_depth = depth
            elif title.strip().lower().startswith('unreconciled inventory'):
                unreconciled_sections.append(lineno)
                unreconciled_depth = depth
            candidate = re.match('(' + ID + r')\b', title)
        elif line.startswith('|'):
            first_cell = line.split('|')[1].strip().replace('`', '').replace('**', '')
            candidate = re.match('(' + ID + r')\b', first_cell)
        if candidate:
            issue = candidate[1]
            definitions[issue].append(lineno)
            if retired_depth is not None:
                retired_ids.add(issue)
                if issue in EXPECTED_ACTIVE:
                    errors.append(f'Original active issue retired at {lineno}: {issue}')
            elif unreconciled_depth is not None:
                unreconciled_ids.add(issue)
                if issue in EXPECTED_ACTIVE:
                    errors.append(f'Original active issue demoted to unreconciled at {lineno}: {issue}')
            elif issue in EXPECTED_RETIRED:
                errors.append(f'Retired definition outside RETIRED: {issue} at {lineno}')
        mentioned = set(TOKEN.findall(line))
        for start, end in RANGE.findall(line):
            p1, n1 = start.rsplit('-', 1)
            p2, n2 = end.rsplit('-', 1)
            if p1 != p2 or int(n1) > int(n2):
                errors.append(f'Invalid ID range at line {lineno}: {start} to {end}')
            else:
                mentioned.update(f'{p1}-{n:02d}' for n in range(int(n1), int(n2) + 1))
        for prefix, first, rest in SLASH.findall(line):
            mentioned.update(prefix + n for n in [first] + rest[1:].split('/'))
        for issue in mentioned:
            references[issue].append(lineno)
    duplicates = {i: lines for i, lines in definitions.items() if len(lines) != 1}
    orphan_raw = {i: lines for i, lines in references.items() if i not in definitions}
    orphans = {i: lines for i, lines in orphan_raw.items() if i not in unreconciled_ids}
    missing_active = sorted(EXPECTED_ACTIVE - definitions.keys())
    missing_unreconciled = sorted(EXPECTED_UNRECONCILED - unreconciled_ids)
    if duplicates:
        errors.append('Duplicate issue definitions')
    if orphans:
        errors.append('Orphan cross-references / missing referenced definitions')
    if missing_active:
        errors.append('Missing original active issue definitions')
    if missing_unreconciled:
        errors.append('Missing expected unreconciled inventory definitions')
    if len(retired_sections) != 1:
        errors.append(f'Expected exactly one RETIRED section; found {len(retired_sections)}')
    if retired_ids != EXPECTED_RETIRED:
        errors.append('Retired registry mismatch')
    if retired_ids & unreconciled_ids:
        errors.append('ID both retired and unreconciled')
    if retired_ids & EXPECTED_ACTIVE:
        errors.append('Original active issue incorrectly retired')
    return {'catalog': str(path), 'passed': not errors,
            'headers': headers, 'definition_count': len(definitions),
            'reference_id_count': len(references), 'duplicate_ids': duplicates,
            'orphan_references': orphans, 'missing_active_ids': missing_active,
            'missing_unreconciled_ids': missing_unreconciled,
            'unreconciled_section_lines': unreconciled_sections,
            'unreconciled_ids': sorted(unreconciled_ids),
            'retired_section_lines': retired_sections, 'retired_ids': sorted(retired_ids),
            'expected_retired_ids': sorted(EXPECTED_RETIRED), 'errors': errors,
            'scope': 'Structural inventory consistency only; not verification of security, performance, or runtime claims.'}


def main():
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT
    result = validate(path)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
