import fs from 'node:fs';
const dir = process.argv[2];
const s = JSON.parse(fs.readFileSync(dir + '/coverage-summary.json', 'utf8'));
const keys = ['OrbitalMotionRig.tsx', 'ViewerContext.tsx', 'FrameBudgetOverlay.tsx', 'RealisticSpaceEnvironment.tsx', 'ConstellationFleetView.tsx'];
for (const [k, v] of Object.entries(s)) {
  const b = k.split(String.fromCharCode(92)).pop();
  if (keys.includes(b)) {
    console.log(
      b.padEnd(32),
      'stmts', String(v.statements.pct).padStart(6),
      'br', String(v.branches.pct).padStart(6),
      'fns', String(v.functions.pct).padStart(6),
      'lines', String(v.lines.pct).padStart(6),
      'covered/total', v.statements.covered + '/' + v.statements.total,
    );
  }
}