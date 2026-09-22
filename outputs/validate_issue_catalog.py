"""Validate the OrbitDeck catalog's issue inventory — and, with --facts, the
live docs' numeric claims against the generated health.json.
Definitions are issue headings or IDs at the start of a table's first cell.
Retired definitions must occur only under one RETIRED heading.
Usage: python outputs/validate_issue_catalog.py [catalog-path]
       python outputs/validate_issue_catalog.py --facts
       python outputs/validate_issue_catalog.py --self-test

The default target is the AUTHORITATIVE root catalog
(ISSUES_CATALOG_v4_2026-09-17.md at the repository root), not the orphan
near-copy that sits next to this script in outputs/.

Task #21 (Wave 40): --facts is Doc Accuracy Register §6 step 2 — the durable
fix that stops prose rot refilling. It scans LIVE docs (LIVE_DOCS below;
ledgers like GRAND_FLEET.md / FLEET_TASKS.md are historical records by
convention and are NOT scanned) for measurable numeric claims
(`NN tests`, `NN files`, `NN specs`, `NN KB/KiB/B`, `NN lines`) and fails on
any value that disagrees with docs/continuous-build/health.json — the file
tools/generate_health.cjs GENERATED from a real run (§6 step 1). A claim is
accepted only when (a) it equals the measured value, or (b) the match sits in
a policy context (budget/limit/threshold, e.g. the 700 KB gate), or (c) the
line carries an explicit `health:history` provenance marker. There is no
date-based exemption: "verified 2026-09-21" numbers are exactly what rotted.
--self-test proves the detector can SEE a planted wrong number (the
sensitive-measurement rule this repo wrote into its own memory after Wave 34).
"""
from pathlib import Path
from collections import defaultdict
import json
import math
import re
import sys
import tempfile

# Authoritative catalog: the root copy, not the orphan near-copy in outputs/.
SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_CATALOG = SCRIPT_DIR.parent / 'ISSUES_CATALOG_v4_2026-09-17.md'
DEFAULT = ROOT_CATALOG
# Unversioned near-copy parked next to this script; missing section-7 headings.
ORPHAN_COPY = SCRIPT_DIR / 'ISSUES_CATALOG_v4_2026-09-17.md'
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
    if path.resolve() == ORPHAN_COPY.resolve():
        errors.append(
            'Orphan copy, NOT the authoritative catalog: this file is an unstaged '
            'near-copy of the root catalog and its section 7 is missing the required '
            '"Unreconciled inventory", "RETIRED" and "Closed behavioral fixes" '
            f'headings. The authoritative catalog is {ROOT_CATALOG}. Do not edit or '
            'trust this copy; outputs/ is gitignored and not version-controlled.')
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


def print_failure_summary(path, result):
    """Report exactly which required sections/definitions are missing (stderr)."""
    out = sys.stderr
    if path.resolve() == ORPHAN_COPY.resolve():
        print(f'ERROR: {path} is the ORPHAN COPY of the catalog and is NOT the '
              'authoritative catalog.', file=out)
        print(f'  Authoritative catalog: {ROOT_CATALOG}', file=out)
        print('  This copy is missing required section-7 headings; do not validate '
              'or edit it as truth.', file=out)
    else:
        print(f'FAILED validation: {path}', file=out)
        print('Missing required sections / inventory:', file=out)
        retired = result['retired_section_lines']
        if retired:
            print(f'  - RETIRED section: found {len(retired)}, expected exactly 1 '
                  f'(heading lines {retired})', file=out)
        else:
            print('  - RETIRED section: heading not found; exactly 1 required', file=out)
        if not result['unreconciled_section_lines']:
            print('  - Unreconciled inventory section: heading not found; required',
                  file=out)
        if result['missing_unreconciled_ids']:
            print('  - Unreconciled inventory definitions missing: '
                  + ', '.join(result['missing_unreconciled_ids']), file=out)
        if result['missing_active_ids']:
            print('  - Active issue definitions missing: '
                  + ', '.join(result['missing_active_ids']), file=out)
    for err in result['errors']:
        print(f'  - {err}', file=out)


# ── facts mode (Task #21 / Wave 40, Doc Accuracy Register §6 step 2) ────────

REPO_ROOT = SCRIPT_DIR.parent
HEALTH_PATH = REPO_ROOT / 'docs' / 'continuous-build' / 'health.json'

# Live user-facing docs. Historical ledgers (GRAND_FLEET.md, FLEET_TASKS.md,
# FLEET_OPS.md, SESSION_HANDOFF.md, ISSUES_*) are per-wave RECORDS marked as
# such and are deliberately out of scope — the register's rot was live docs
# restating numbers as current truth.
LIVE_DOCS = [
    'README.md',
    'src/web/README.md',
    'docs/installation.md',
    'docs/technical-stack.md',
    'docs/salient-features.md',
]

_NUM = r'(\d[\d,]*(?:\.\d+)?)'
CLAIM_PATTERNS = [
    (re.compile(_NUM + r'\s+tests\b'), 'tests'),
    (re.compile(_NUM + r'\s+(?:test\s+)?files\b'), 'files'),
    (re.compile(_NUM + r'\s+specs\b'), 'specs'),
    (re.compile(_NUM + r'\s*KB\b'), 'kb'),
    (re.compile(_NUM + r'\s*B(?![A-Za-z])'), 'bytes'),
    (re.compile(_NUM + r'\s*KiB\b'), 'kib'),
    (re.compile(_NUM + r'\s+lines\b'), 'lines'),
]
SERVER_CX = re.compile(r'server', re.I)
E2E_CX = re.compile(r'playwright|e2e|browser', re.I)
WEB_CX = re.compile(r'\bweb\b', re.I)
CHUNK_CX = re.compile(r'chunk|entry|bundle|index-', re.I)
GLB_CX = re.compile(r'glb|satellite', re.I)
ONNX_CX = re.compile(r'onnx', re.I)
SERVERTS_CX = re.compile(r'server\.ts', re.I)
# Policy numbers are CI budgets/thresholds, not measurements of this repo's
# output; they live in ci.yml, not health.json. Deliberately no bare `\d{4}`:
# a four-digit number in the lead is far more often a prose date than a budget,
# and "the 628 KB figure from 2026-09-04" is exactly a stale claim that a year
# nearby would have hidden.
POLICY_LEAD = re.compile(r'(≤|<=|<|budget|limit|cap|threshold|at most|no more'
                         r'|max|min\b|retry|worker|http|\bport\b'
                         r'|\bversion\b|\bv?\d+\.\d+)', re.I)
HISTORY_MARK = 'health:history'
# Blocks that can never be the tail of a wrapped sentence: headings, tables,
# fences, quotes. Deliberately NOT `- ` bullets — in these docs the subject of a
# multi-line bullet sits ON the `- ` line, which is the case worth catching.
NON_CONTINUATION = re.compile(r'^\s*(\||#|```|> )')
# ...but a new list item DOES start a new claim, so it takes no context with it.
ITEM_START = re.compile(r'^\s*(?:[-*+] |\d+\. )')


def _parse_num(text):
    return float(text.replace(',', ''))


def _close(actual, expected, tol=0.05):
    return expected is not None and math.isclose(actual, expected, abs_tol=tol)


def _nearest(candidates, window, at):
    """Resolve a claim to the subject named CLOSEST BEFORE it, not to whichever
    subject the checker happens to test first. A line naming two suites or two
    assets ("… satellite.glb 283 KiB; largest ONNX … 713 KiB") is not one claim
    about one thing: whole-line search resolved both to the same field and the
    gate then reported a correct number as stale. `window[:at]` keeps the
    offsets valid because it is a prefix."""
    best = None
    for rx, field, value in candidates:
        end = None
        for m in rx.finditer(window[:at]):
            end = m.end()
        if end is not None and (best is None or end > best[0]):
            best = (end, field, value)
    return (best[1], best[2]) if best else None


def expected_for(kind, window, at, health):
    """Resolve a claim kind to (field-name, value) from health.json, or None."""
    web, server, e2e = health['web'], health['server'], health['e2e']
    art = web.get('artifacts', {})
    if kind in ('tests', 'files'):
        if kind == 'tests':
            cands = [(SERVER_CX, 'server.tests', server['tests']),
                     (E2E_CX, 'e2e.testDeclarations', e2e['testDeclarations']),
                     (WEB_CX, 'web.tests', web['tests'])]
            default = ('web.tests', web['tests'])
        else:
            cands = [(SERVER_CX, 'server.testFilesTracked',
                      server['testFilesTracked']),
                     (E2E_CX, 'e2e.specFiles', e2e['specFiles']),
                     (WEB_CX, 'web.testFilesCollected',
                      web['testFilesCollected'])]
            default = ('web.testFilesCollected', web['testFilesCollected'])
        return _nearest(cands, window, at) or default
    if kind == 'specs':
        return 'e2e.specFiles', e2e['specFiles']
    if kind == 'kb':
        if not _nearest([(CHUNK_CX, '', None)], window, at):
            return None
        return 'web.artifacts.entryChunkKB', art.get('entryChunkBytes') and \
            round(art['entryChunkBytes'] / 1024, 1)
    if kind == 'bytes':
        if not _nearest([(CHUNK_CX, '', None)], window, at):
            return None
        return 'web.artifacts.entryChunkBytes', art.get('entryChunkBytes')
    if kind == 'kib':
        assets = health.get('assets', {})
        g = (assets.get('largestGlb') or {}).get('bytes')
        o = (assets.get('largestOnnx') or {}).get('bytes')
        return _nearest([(GLB_CX, 'assets.largestGlb', g and round(g / 1024)),
                         (ONNX_CX, 'assets.largestOnnx', o and round(o / 1024))],
                        window, at)
    if kind == 'lines':
        if _nearest([(SERVERTS_CX, '', None)], window, at):
            return 'repo.serverTsLines', health['repo']['serverTsLines']
        return None
    return None


def check_line(lineno, line, health, pre=''):
    """Return a list of fact-check errors for one doc line (empty = clean).

    `pre` is the previous physical line when it wrapped mid-sentence, so a
    subject named on the line above still owns the number below it.
    """
    errors = []
    if HISTORY_MARK in line:
        return errors
    window = pre + line
    base = len(pre)
    for pattern, kind in CLAIM_PATTERNS:
        for m in pattern.finditer(line):
            at = base + m.start()
            lead = window[max(0, at - 24):at]
            if POLICY_LEAD.search(lead):
                continue
            resolved = expected_for(kind, window, at, health)
            if resolved is None:
                errors.append(f'{lineno}: unverifiable numeric claim '
                              f'{m[0]!r} — no health.json field for it '
                              f'(link docs/continuous-build/health.json or '
                              f'mark provenance with {HISTORY_MARK})')
                continue
            field, expected = resolved
            if expected is None:
                errors.append(f'{lineno}: unverifiable numeric claim {m[0]!r} — '
                              f'health.json {field} has no value (regenerate '
                              f'with tools/generate_health.cjs)')
                continue
            actual = _parse_num(m[1])
            tol = 0.05 if isinstance(expected, float) or '.' in m[1] else 0.5
            if not _close(actual, expected, tol):
                errors.append(f'{lineno}: stale claim {m[0]!r} — health.json '
                              f'{field} is {expected} (regenerate: node '
                              f'tools/generate_health.cjs, then update the doc)')
    return errors


def check_facts(health_path=HEALTH_PATH, live_docs=LIVE_DOCS, root=REPO_ROOT):
    try:
        health = json.loads(Path(health_path).read_text(encoding='utf-8'))
    except (OSError, ValueError) as exc:
        return [f'health.json unreadable ({exc}) — run node tools/generate_health.cjs']
    if health.get('schema') != 3:
        return ['health.json is not the GENERATED schema 3 — regenerate with '
                'tools/generate_health.cjs (old hand-maintained copies are '
                'exactly what --facts exists to catch)']
    errors = []
    for doc in live_docs:
        path = root / doc
        if not path.exists():
            errors.append(f'{doc}: listed live doc is missing')
            continue
        text = path.read_text(encoding='utf-8')
        in_fence = False
        prev = ''
        for lineno, line in enumerate(text.splitlines(), 1):
            if line.lstrip().startswith('```'):
                in_fence = not in_fence
                prev = ''
                continue
            if in_fence:
                continue
            # One line of wrap-back is enough: it covers the case that actually
            # bit — a bullet whose subject sits above its number.
            pre = '' if (not prev or NON_CONTINUATION.match(prev)
                         or ITEM_START.match(line)) else prev
            prev = line
            for err in check_line(lineno, line, health, pre):
                errors.append(f'{doc}: {err}')
    return errors


def self_test_facts():
    """The checker must be SENSITIVE: planted wrong numbers fail, fresh
    quotes/link/policy/history forms pass. (Project memory: a regression
    claim needs a measurement that can see the regression.)"""
    health = {
        'schema': 3,
        'web': {'tests': 1833, 'testFilesCollected': 101,
                'artifacts': {'entryChunkBytes': 308863}},
        'server': {'tests': 392, 'testFilesTracked': 32},
        'e2e': {'specFiles': 10, 'testDeclarations': 15},
        'repo': {'serverTsLines': 3892},
        'assets': {'largestGlb': {'bytes': 289656},
                   'largestOnnx': {'bytes': 730199}},
    }
    cases = [
        # (pre-window line, line, must_be_clean, why)
        ('', 'Web unit (vitest): 1,833 tests / 101 files green', True,
         'fresh quote of current values'),
        ('', 'Web unit (vitest): 1,730 tests green', False,
         'STALE web count — the exact README:249 rot class'),
        ('', 'Server suite: 392 tests across 32 files', True,
         'fresh server quote'),
        ('', 'Server suite: 371 tests', False, 'STALE server count'),
        ('', 'Browser E2E: 10 specs / 15 tests (chromium)', True,
         'fresh e2e quote'),
        ('', 'Browser E2E: 5/5 tests', False,
         'STALE e2e quote (5 was never 15)'),
        ('', 'a budget cap of 700 KB on the largest index chunk', True,
         'policy number, not a measurement'),
        ('', 'largest GLB ≤ 300 KiB — current satellite.glb is 283 KiB', True,
         'budget skipped by lead context; 283 KiB matches health'),
        ('', 'largest GLB ≤ 300 KiB — current satellite.glb is 412 KiB', False,
         'STALE measured asset'),
        ('', 'the 628 KB figure predates the vendor split', False,
         'unverifiable size claim must be linked or marked'),
        ('', 'largest chunk 301.6 KB = 308,863 B in the 2026-09-21 build', True,
         'fresh size quote with a date in the lead'),
        ('', 'the 628 KB figure from 2026-09-04 is historical', False,
         'a nearby year must not read as a budget and hide a stale size'),
        ('', 'server.ts stands at 3,892 lines', True, 'fresh lines quote'),
        ('', 'server.ts stands at 3,276 lines', False, 'STALE lines quote'),
        ('', 'current counts and sizes: docs/continuous-build/health.json', True,
         'pure link, no claim'),
        ('', 'the 541-test baseline was pre-restructure health:history', True,
         'explicit provenance marker'),
        # Position-awareness: the two bug classes the pre-wave README exposed.
        ('', 'largest GLB ≤ 300 KiB — satellite.glb 283 KiB; largest ONNX '
             '≤ 800 KiB — current largest 713 KiB', True,
         'two assets on one line: each number belongs to the subject BEFORE it'),
        ('', 'largest ONNX ≤ 800 KiB — current largest 283 KiB', False,
         'the GLB value quoted after an ONNX subject must NOT pass'),
        ('Server unit/integration suite (392 tests /',
         '32 files, verified against health.json', True,
         'subject named on the wrapped line above still owns the number'),
        ('Server unit/integration suite (392 tests /',
         '33 files, verified against health.json', False,
         'same wrap, STALE server file count'),
    ]
    failures = []
    for pre, line, clean_expected, why in cases:
        got = check_line(1, line, health, pre)
        if bool(got) == clean_expected:
            failures.append(f'self-test line misjudged ({why}): {line!r} -> '
                            f'{"errors" if got else "clean"}')
    # Wiring, not just behaviour: the line fixtures call check_line(pre=...)
    # directly, so they stay green even if check_facts forgets to thread the
    # wrap-back through — which is exactly how this bug shipped once. Drive the
    # real entry point over a temp doc instead.
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        hp = root / 'health.json'
        hp.write_text(json.dumps(health), encoding='utf-8')
        for name, body, want_clean in (
            ('fresh.md', '- Server unit/integration suite (392 tests /\n'
                          '  32 files, verified\n', True),
            ('stale.md', '- Server unit/integration suite (392 tests /\n'
                         '  31 files, verified\n', False),
            ('fenced.md', '```bash\nnpx vitest run # 9,999 tests of make-believe\n'
                          '```\n', True),
            # A new bullet must NOT inherit the previous bullet's subject: an
            # unqualified web count would silently compare against server.
            ('boundary.md', '- Server unit/integration suite: 392 tests\n'
                            '- Web unit suite: 1,833 tests green\n', True),
            ('boundary-stale.md', '- Server unit/integration suite: 392 tests\n'
                                  '- Web unit suite: 1,730 tests green\n', False),
        ):
            doc = root / name
            doc.write_text(body, encoding='utf-8')
            got = check_facts(health_path=hp, live_docs=[name], root=root)
            if bool(got) == want_clean:
                failures.append(f'self-test wiring misjudged {name}: '
                                f'{got or "clean"}')
    return failures


def main():
    if '--self-test' in sys.argv:
        failures = self_test_facts()
        if failures:
            print('FACT-CHECKER SELF-TEST FAILED — the gate cannot see its own '
                  'target defect class:', file=sys.stderr)
            for f in failures:
                print(f'  - {f}', file=sys.stderr)
            return 1
        print('FACT-CHECKER SELF-TEST OK: planted stale numbers fail, fresh/'
              'link/policy/history forms pass.')
        return 0
    if '--facts' in sys.argv:
        errors = check_facts()
        result = {'passed': not errors, 'health': str(HEALTH_PATH),
                  'live_docs': LIVE_DOCS, 'errors': errors,
                  'scope': ('Numeric claims in LIVE docs must match the '
                           'generated health.json (or be policy numbers / '
                           'explicit health:history provenance).')}
        print(json.dumps(result, indent=2, ensure_ascii=False))
        if errors:
            print('FAILED doc-fact check:', file=sys.stderr)
            for e in errors:
                print(f'  - {e}', file=sys.stderr)
            return 1
        print('Doc facts OK: every scanned numeric claim matches health.json.')
        return 0
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT
    result = validate(path)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if not result['passed']:
        print_failure_summary(path, result)
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
