/**
 * Run every eval suite and apply the merge gate.
 *   pnpm --filter @jarvis/evals eval              check against evals/baseline.json
 *   pnpm --filter @jarvis/evals eval -- --update  record this run as the new baseline
 * Each run is also saved under evals/runs/ (kept out of git) so results can be compared later.
 * Overrides (a lower accepted score with a written reason) live in evals/overrides.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUITES, gate, runAll } from '../src/index.ts';
import type { Override, RunRecord } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(root, 'baseline.json');
const overridesPath = join(root, 'overrides.json');
const readJson = <T>(p: string): T | undefined => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : undefined);

const run = await runAll(SUITES);
for (const r of run.suites) {
  console.log(`${r.score === 1 ? 'PASS' : 'FAIL'}  ${r.suiteId.padEnd(24)} ${r.passed}/${r.total}`);
  for (const f of r.failures) console.log(`        - ${f.id}: ${f.detail}`);
}

mkdirSync(join(root, 'runs'), { recursive: true });
writeFileSync(join(root, 'runs', `${run.ranAt.replace(/[:.]/g, '-')}.json`), JSON.stringify(run, null, 2));

if (process.argv.includes('--update')) {
  const record: RunRecord = { ranAt: run.ranAt, suites: run.suites.map((s) => ({ ...s, failures: [] })) };
  writeFileSync(baselinePath, `${JSON.stringify(record, null, 2)}\n`);
  console.log('Baseline updated.');
} else {
  const problems = gate(run, SUITES, readJson<RunRecord>(baselinePath), readJson<Override[]>(overridesPath) ?? []);
  for (const p of problems) console.log(`BLOCKED  ${p.suiteId}: ${p.message}`);
  if (problems.length > 0) process.exit(1);
  console.log('Gate passed.');
}
