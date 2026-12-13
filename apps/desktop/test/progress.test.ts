import assert from 'node:assert/strict';
import { test } from 'node:test';
import { announcement, ariaNow, clampPercent, estimateStep, figureText, fillPercent, formatBytes, formatDone, formatElapsed, formatEta, milestoneOf, timeLeftText, valueText, type ProgressSnapshot } from '../src/progress.ts';

test('percent is clamped to whole numbers 0 to 100, junk becomes 0', () => {
  assert.equal(clampPercent(41.6), 42);
  assert.equal(clampPercent(-5), 0);
  assert.equal(clampPercent(140), 100);
  assert.equal(clampPercent(Number.NaN), 0);
});

test('bytes read in the unit a person expects', () => {
  assert.equal(formatBytes(0), '0 MB');
  assert.equal(formatBytes(400_000), 'under 1 MB');
  assert.equal(formatBytes(4_500_000), '4.5 MB');
  assert.equal(formatBytes(92_000_000), '92 MB');
  assert.equal(formatBytes(219_000_000), '219 MB');
  assert.equal(formatBytes(1_300_000_000), '1.3 GB');
  assert.equal(formatDone(92_000_000, 219_000_000), '92 of 219 MB');
  assert.equal(formatDone(900_000_000, 1_300_000_000), '900 MB of 1.3 GB');
});

test('time left is rounded and absent when unknown', () => {
  assert.equal(formatEta(null), null);
  assert.equal(formatEta(undefined), null);
  assert.equal(formatEta(-3), null);
  assert.equal(formatEta(4), 'a few seconds left');
  assert.equal(formatEta(41), 'about 40 seconds left');
  assert.equal(formatEta(59), 'about 1 minute left');
  assert.equal(formatEta(52), 'about 50 seconds left');
  assert.equal(formatEta(170), 'about 3 minutes left');
  assert.equal(formatEta(3 * 3600), 'about 3 hours left');
});

test('elapsed counter', () => {
  assert.equal(formatElapsed(12), '12 seconds');
  assert.equal(formatElapsed(1), '1 second');
  assert.equal(formatElapsed(65), '1 minute 5 seconds');
  assert.equal(formatElapsed(120), '2 minutes');
  assert.equal(formatElapsed(-4), '0 seconds');
});

test('the figure tells real, guessed and unknown apart', () => {
  assert.equal(figureText({ kind: 'percent', percent: 42 }), '42%');
  assert.equal(figureText({ kind: 'estimate', percent: 42 }), 'About 40%');
  assert.equal(figureText({ kind: 'estimate', percent: 43 }), 'About 45%');
  assert.equal(figureText({ kind: 'unknown', elapsedS: 12 }), '12 seconds elapsed');
  assert.equal(figureText({ kind: 'unknown', elapsedS: 12 }, 'done'), '100%');
  assert.equal(estimateStep(98), 100);
});

test('fill and aria-valuenow: unknown has no number, done is full', () => {
  assert.equal(fillPercent({ kind: 'percent', percent: 42 }), 42);
  assert.equal(fillPercent({ kind: 'estimate', percent: 42 }), 40);
  assert.equal(fillPercent({ kind: 'unknown', elapsedS: 3 }), 0);
  assert.equal(fillPercent({ kind: 'unknown', elapsedS: 3 }, 'done'), 100);
  assert.equal(ariaNow({ kind: 'percent', percent: 42 }), 42);
  assert.equal(ariaNow({ kind: 'estimate', percent: 42 }), 40);
  assert.equal(ariaNow({ kind: 'unknown', elapsedS: 3 }), undefined);
  assert.equal(ariaNow({ kind: 'unknown', elapsedS: 3 }, 'done'), 100);
});

test('value text is a sentence a screen reader can read', () => {
  assert.equal(valueText({ label: 'Downloading the voice', value: { kind: 'percent', percent: 42 }, detail: '92 of 219 MB', etaS: 41 }), 'Downloading the voice, 42 percent, 92 of 219 megabytes, about 40 seconds left');
  assert.equal(valueText({ label: 'Installing', value: { kind: 'estimate', percent: 41 } }), 'Installing, about 40 percent');
  assert.equal(valueText({ label: 'Checking', value: { kind: 'unknown', elapsedS: 12 } }), 'Checking, working, 12 seconds so far');
  assert.equal(valueText({ label: 'Installing', value: { kind: 'percent', percent: 100 }, status: 'done' }), 'Installing, done');
  assert.ok(!/left/.test(valueText({ label: 'x', value: { kind: 'percent', percent: 10 }, status: 'error', etaS: 40 })));
});

test('time-left slot: only a real estimate, no placeholder, nothing when stopped', () => {
  assert.equal(timeLeftText('running', 41), 'about 40 seconds left');
  assert.equal(timeLeftText('running', null), null);
  assert.equal(timeLeftText('error', 41), null);
});

test('milestones are the last quarter mark passed', () => {
  const m = (p: number) => milestoneOf({ kind: 'percent', percent: p });
  assert.deepEqual([0, 24, 25, 49, 50, 74, 75, 99, 100].map(m), [0, 0, 25, 25, 50, 50, 75, 75, 100]);
  assert.equal(milestoneOf({ kind: 'unknown', elapsedS: 9 }), 0);
});

test('stepping 1 percent at a time announces 25, 50, 75 and 100 and nothing else', () => {
  let prev: ProgressSnapshot | null = { status: 'running', value: { kind: 'percent', percent: 0 } };
  const said: string[] = [];
  for (let p = 1; p <= 100; p++) {
    const next: ProgressSnapshot = { status: 'running', value: { kind: 'percent', percent: p } };
    const a = announcement(prev, next, 'Downloading the voice');
    if (a) said.push(a);
    prev = next;
  }
  assert.deepEqual(said, ['Downloading the voice: 25 percent', 'Downloading the voice: 50 percent', 'Downloading the voice: 75 percent', 'Downloading the voice: 100 percent']);
});

test('a jump over several marks announces once, the highest; going back announces nothing', () => {
  const a: ProgressSnapshot = { status: 'running', value: { kind: 'percent', percent: 10 } };
  const b: ProgressSnapshot = { status: 'running', value: { kind: 'percent', percent: 80 } };
  assert.equal(announcement(a, b, 'X'), 'X: 75 percent');
  assert.equal(announcement(b, a, 'X'), null);
});

test('state changes are announced, the first snapshot and an unknown value are not', () => {
  const run: ProgressSnapshot = { status: 'running', value: { kind: 'unknown', elapsedS: 1 } };
  assert.equal(announcement(null, run, 'X'), null);
  assert.equal(announcement(run, { status: 'running', value: { kind: 'unknown', elapsedS: 40 } }, 'X'), null);
  assert.equal(announcement(run, { status: 'done', value: run.value }, 'X', { doneText: 'Installed' }), 'X: Installed');
  assert.equal(announcement(run, { status: 'done', value: run.value }, 'X'), 'X: done');
  assert.equal(announcement(run, { status: 'error', value: run.value }, 'X', { error: 'No internet' }), 'X: No internet');
  assert.equal(announcement(run, { status: 'cancelled', value: run.value }, 'X'), 'X: cancelled');
  assert.equal(announcement({ status: 'cancelled', value: run.value }, run, 'X'), 'X: started');
});
