import io

P = 'src/scenarios/loader.test.ts'
raw = io.open(P, encoding='utf-8', newline='').read()
nl = '\r\n' if '\r\n' in raw else '\n'
s = raw.replace('\r\n', '\n')

# 1. Drop the node: imports: a src/-resident spec must not import node:fs (tsc -b's
#    tsconfig.app.json admits no node types). The shipped packs are read through
#    import.meta.glob instead - the same mechanism scenarioLibrary.ts uses.
s = s.replace(
    "import { readFileSync, readdirSync, statSync } from 'node:fs';\nimport { join, resolve } from 'node:path';\n",
    '',
    1,
)

start = s.index("/**\n * W59: the shipped ground truth, compiled through the REAL loader.")
new_tail = '''/**
 * W59: the shipped ground truth, compiled through the REAL loader.
 *
 * This compiles every bundled library pack and every archived flight-data template and
 * asserts they all survive the shape gate.
 *
 * HOW IT READS THEM, AND WHY. The packs are pulled in with `import.meta.glob(..., { query:
 * '?raw', eager: true })` rather than node:fs. A src/-resident spec cannot import node:fs
 * without breaking `tsc -b`, whose tsconfig.app.json admits no node types - the same
 * constraint groundWallMath.test.ts:336-338 and timelineMath.test.ts:699-702 state for
 * their own CSS-source scans. import.meta.glob is the bundler-native mechanism and is
 * exactly what scenarioLibrary.ts uses to load these same four packs, so this walk and the
 * production loader see the same bytes.
 *
 * WHY THE WALK IS ASSERTED, NOT JUST RUN. A glob that silently matched ZERO files would
 * produce an empty loop and pass on an empty result - and the whole point of this describe
 * is that shipped content keeps compiling. So the matched keys are compared to the exact
 * expected lists: a pack that is renamed, moved or deleted fails here loudly, instead of
 * quietly reducing what the product ships.
 */
describe('W59: every shipped pack still survives the shape gate', () => {
  const libraryPacks = import.meta.glob('./library/*.yaml', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>;

  // The flight-data templates live OUTSIDE the web root, at the repo's src/scenarios.
  // vite.config.ts's server.fs.allow already lists those ancestors for exactly this reason.
  const templates = import.meta.glob('../../../scenarios/**/*.yaml', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>;

  /** Compile one shipped YAML; the message names the file so a CI failure says which. */
  function compileShipped(name: string, raw: string): void {
    const scenario = compileScenario(raw, `test://w59-shipped/${name}`);
    expect(scenario, `${name} must survive the W59 shape gate`).not.toBeNull();
  }

  it('globbed the four bundled library packs (a zero-match glob would pass vacuously)', () => {
    expect(Object.keys(libraryPacks).sort()).toEqual([
      './library/01_ADCS-RW-001.yaml',
      './library/02_EPS-BAT-002.yaml',
      './library/03_ADCS-ST-003.yaml',
      './library/04_PROP-VALVE-004.yaml',
    ]);
  });

  it('globbed the four flight-data templates (a zero-match glob would pass vacuously)', () => {
    expect(Object.keys(templates).sort()).toEqual([
      '../../../scenarios/adcs/ADCS-RW-001.yaml',
      '../../../scenarios/adcs/ADCS-ST-003.yaml',
      '../../../scenarios/eps/EPS-BAT-002.yaml',
      '../../../scenarios/propulsion/PROP-VALVE-004.yaml',
    ]);
  });

  it('records NO diagnostics while compiling the eight shipped packs', () => {
    // W59: loaderDiagnostics is already at its cap from the D-47 test above, so this cannot
    // compare a before/after length. It asserts the SHIPPED CONTENT compiles, and separately
    // that no diagnostic was recorded for any shipped file - as opposed to the deliberate
    // shape-gate cases earlier, which are expected to produce diagnostics.
    for (const [name, raw] of Object.entries(libraryPacks)) compileShipped(name, raw);
    for (const [name, raw] of Object.entries(templates)) compileShipped(name, raw);
    const fromShipped = loaderDiagnostics.filter((d) => d.source.startsWith('test://w59-shipped/'));
    expect(
      fromShipped,
      `shipped packs must compile clean, got: ${fromShipped
        .map((d) => `${d.source}: ${d.errors.join('; ')}`)
        .join(' | ')}`,
    ).toEqual([]);
  });
});
'''

s = s[:start] + new_tail
io.open(P, 'w', encoding='utf-8', newline='').write(s.replace('\n', nl))
print('rewrote shipped-pack walk with import.meta.glob')