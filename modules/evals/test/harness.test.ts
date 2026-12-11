import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SUITES, gate, runAll, runSuite } from '../src/index.ts';
import type { EvalSuite, RunRecord } from '../src/index.ts';

const suite = (pass: boolean[], threshold = 1): EvalSuite => ({ id: 's', description: '', threshold, cases: pass.map((p, i) => ({ id: `c${i}`, run: () => ({ pass: p }) })) });
const record = (score: number): RunRecord => ({ ranAt: 'x', suites: [{ suiteId: 's', total: 10, passed: score * 10, score, failures: [] }] });

test('a suite scores the share of cases passed and reports failures, including thrown ones', async () => {
  const r = await runSuite({ id: 's', description: '', threshold: 1, cases: [{ id: 'a', run: () => ({ pass: true }) }, { id: 'b', run: () => ({ pass: false, detail: 'wrong' }) }, { id: 'c', run: () => { throw new Error('boom'); } }] });
  assert.equal(r.passed, 1);
  assert.equal(r.total, 3);
  assert.deepEqual(r.failures.map((f) => [f.id, f.detail]), [['b', 'wrong'], ['c', 'threw: boom']]);
});

test('the gate blocks a score under the threshold or below the baseline', async () => {
  const s = suite([true, true, true, false], 0.7);
  const run = await runAll([s]);
  assert.deepEqual(gate(run, [s], undefined), []);
  assert.match(gate(run, [s], record(1))[0]!.message, /fell from 100.0% to 75.0%/);
  assert.match(gate(await runAll([suite([true, false])]), [suite([true, false])], undefined)[0]!.message, /under the 100.0% threshold/);
});

test('an override needs a written reason and a floor, and only excuses a drop down to that floor', async () => {
  const s = suite([true, true, true, false], 0.7);
  const run = await runAll([s]);
  assert.deepEqual(gate(run, [s], record(1), [{ suiteId: 's', reason: 'Dropped a flaky case on purpose', acceptScore: 0.7 }]), []);
  assert.equal(gate(run, [s], record(1), [{ suiteId: 's', reason: '   ', acceptScore: 0.7 }]).length, 1);
  assert.equal(gate(run, [s], record(1), [{ suiteId: 's', reason: 'ok', acceptScore: 0.8 }]).length > 0, true);
});

test('a suite that was not run blocks the merge', async () => {
  assert.equal(gate({ ranAt: 'x', suites: [] }, [suite([true])], undefined)[0]!.message, 'suite was not run');
});

test('every built-in suite passes today (these are the golden datasets)', async () => {
  const run = await runAll(SUITES);
  for (const r of run.suites) assert.equal(r.failures.length, 0, `${r.suiteId}: ${JSON.stringify(r.failures)}`);
  assert.deepEqual(gate(run, SUITES, undefined), []);
});
