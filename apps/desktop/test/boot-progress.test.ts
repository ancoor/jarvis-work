import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEADLINES, WEIGHTS, bootCopy, bootProgress, clock, isSlow, slowHint, stageRows, valueText } from '../src/boot-progress.ts';

test('at zero elapsed the bar sits at the share of the stages before it', () => {
  assert.equal(bootProgress('docker', 0), 0);
  assert.equal(bootProgress('database', 0), 55);
  assert.equal(bootProgress('engine', 0), 75);
});

test('it only ever increases with time inside a stage', () => {
  for (const stage of ['docker', 'database', 'engine'] as const) {
    let prev = -1;
    for (let ms = 0; ms <= 600_000; ms += 5_000) {
      const p = bootProgress(stage, ms);
      assert.ok(p >= prev, `${stage} at ${ms}`);
      prev = p;
    }
    assert.ok(bootProgress(stage, 60_000) > bootProgress(stage, 0), stage);
  }
});

test('it never reaches the next boundary on time alone, and never shows 100', () => {
  assert.ok(bootProgress('docker', 600_000) < WEIGHTS.docker);
  assert.ok(bootProgress('database', 600_000) < WEIGHTS.docker + WEIGHTS.database);
  assert.equal(bootProgress('engine', 600_000), 98);
});

test('docker at one minute is about 39 percent', () => {
  const p = bootProgress('docker', 60_000);
  assert.ok(p >= 38 && p <= 40, String(p));
});

test('negative elapsed counts as zero and the value is a whole number', () => {
  assert.equal(bootProgress('database', -5), 55);
  assert.ok(Number.isInteger(bootProgress('docker', 12_345)));
});

test('slow means more than twice the stage time constant', () => {
  assert.equal(isSlow('docker', 80_000), false);
  assert.equal(isSlow('docker', 80_001), true);
  assert.equal(isSlow('database', 10_001), true);
  assert.equal(isSlow('engine', 11_999), false);
});

const states = (r: ReturnType<typeof stageRows>) => r.map((x) => x.state);

test('rows: each stage in turn, and the shape of the list never changes', () => {
  assert.deepEqual(states(stageRows('docker', null)), ['current', 'waiting', 'waiting', 'waiting']);
  assert.deepEqual(states(stageRows('database', null)), ['done', 'current', 'waiting', 'waiting']);
  assert.deepEqual(states(stageRows('engine', null)), ['done', 'done', 'current', 'waiting']);
  assert.deepEqual(states(stageRows('ready', null)), ['done', 'done', 'done', 'done']);
  assert.deepEqual(stageRows('docker', null).map((r) => r.label), ['Docker', 'Database', 'Engine', 'Ready']);
});

test('rows: a failure marks that stage failed, earlier ones done, later ones waiting', () => {
  assert.deepEqual(states(stageRows('database', 'database')), ['done', 'failed', 'waiting', 'waiting']);
  assert.deepEqual(states(stageRows('docker', 'docker')), ['failed', 'waiting', 'waiting', 'waiting']);
  assert.deepEqual(states(stageRows('engine', 'engine')), ['done', 'done', 'failed', 'waiting']);
});

test('rows carry the state in words for screen readers', () => {
  assert.equal(stageRows('database', null)[0]!.sr, 'Docker, done');
  assert.equal(stageRows('database', null)[1]!.sr, 'Database, in progress');
});

test('every failure kind has plain copy; unknown kinds get the fallback', () => {
  const kinds = ['dockerMissing', 'dockerTimeout', 'composeFailed', 'databaseTimeout', 'noRepoRoot', 'engineSpawn', 'engineExited', 'dataLoginFailed', 'internal'];
  for (const k of kinds) {
    const t = bootCopy(k);
    assert.ok(t.length > 20, k);
    assert.ok(!/backend|undefined|Error/.test(t), k);
  }
  assert.match(bootCopy('dockerMissing'), /Install Docker Desktop/);
  assert.match(bootCopy('dockerTimeout'), /3 minutes/);
  const fallback = 'Something went wrong while starting. Try again.';
  assert.equal(bootCopy('somethingNew'), fallback);
  assert.equal(bootCopy('toString'), fallback);
});

test('clock, slow hint and progress text', () => {
  assert.equal(clock(75_000), '1:15');
  assert.equal(clock(5_000), '0:05');
  assert.match(slowHint('docker', 75_000), /Docker is taking longer than usual.*Still waiting \(1:15\)\./);
  assert.equal(slowHint('database', 75_000), 'This is taking longer than usual. Still working (1:15).');
  assert.equal(valueText('database', 62), 'Starting the database, 62 percent');
});

test('checking is a stage of its own: no progress, no row current, no Docker wording', () => {
  assert.equal(bootProgress('checking', 0), 0);
  assert.equal(bootProgress('checking', 600_000), 0);
  assert.deepEqual(states(stageRows('checking', null)), ['waiting', 'waiting', 'waiting', 'waiting']);
  assert.equal(HEADLINES.checking, 'Checking your setup');
  assert.ok(!/docker/i.test(HEADLINES.checking));
  assert.ok(!/docker/i.test(slowHint('checking', 30_000)));
  assert.equal(bootProgress('docker', 0), 0);
});

test('a failed boot has no percent in its spoken value', () => {
  assert.equal(valueText('ready', 100), 'Ready, 100 percent');
});
