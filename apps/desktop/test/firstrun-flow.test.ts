import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WELCOME_ARM_MS, acceptStart, advance, initialStep, journey, persistFor, segmentOf, shouldAskData, shouldShowFlow, stepNote, type FlowStep } from '../src/firstrun/flow.ts';
import type { FirstRunStatus } from '../src/firstrun/types.ts';

const status = (over: Partial<FirstRunStatus> = {}): FirstRunStatus => ({ needed: true, step: 'welcome', resumed: false, dockerRestartPending: false, ...over });

test('the flow shows only in the desktop app when the shell says it is needed', () => {
  assert.equal(shouldShowFlow(status(), true), true);
  assert.equal(shouldShowFlow(status({ needed: false }), true), false, 'a source checkout or a finished set-up');
  assert.equal(shouldShowFlow(status(), false), false, 'a browser or phone never sees it');
  assert.equal(shouldShowFlow(null, true), false, 'a shell that cannot answer');
});

test('a launch opens at the marker step, and a resumed launch skips Welcome', () => {
  assert.equal(initialStep({ step: 'welcome' }), 'welcome');
  assert.equal(initialStep({ step: 'check' }), 'check');
  assert.equal(initialStep({ step: 'docker' }), 'docker');
  assert.equal(initialStep({ step: 'database' }), 'database');
});

test('each event moves only from its own step', () => {
  assert.equal(advance('welcome', 'start'), 'check');
  assert.equal(advance('check', 'checkPassed'), 'docker');
  assert.equal(advance('docker', 'dockerDone'), 'database');
  assert.equal(advance('database', 'bootReady'), 'ready');
  const all: FlowStep[] = ['welcome', 'check', 'docker', 'database', 'ready'];
  assert.equal(advance('check', 'start'), 'check');
  assert.equal(advance('docker', 'checkPassed'), 'docker');
  assert.equal(advance('ready', 'bootReady'), 'ready');
  for (const s of all) if (s !== 'docker') assert.equal(advance(s, 'dockerDone'), s);
});

test('entering a step writes the marker; Ready completes it; Welcome writes nothing', () => {
  assert.equal(persistFor('welcome'), null);
  assert.deepEqual(persistFor('check'), { kind: 'step', step: 'check' });
  assert.deepEqual(persistFor('docker'), { kind: 'step', step: 'docker' });
  assert.deepEqual(persistFor('database'), { kind: 'step', step: 'database' });
  assert.deepEqual(persistFor('ready'), { kind: 'complete' });
});

test('the journey line: done, current, failed, later; the failed step is red and not current-cyan', () => {
  const j = journey('docker', false);
  assert.deepEqual(j.map((i) => i.state), ['done', 'done', 'current', 'later', 'later']);
  assert.deepEqual(j.map((i) => i.current), [false, false, true, false, false]);
  assert.deepEqual(journey('docker', true).map((i) => i.state), ['done', 'done', 'failed', 'later', 'later']);
  assert.deepEqual(journey('ready', false).map((i) => i.state), ['done', 'done', 'done', 'done', 'done']);
});

test('the narrow-window note names the step', () => {
  assert.equal(stepNote('docker'), 'Step 3 of 5 \u00b7 Docker');
  assert.equal(stepNote('database'), 'Step 4 of 5 \u00b7 Database');
});

test('Welcome never starts set-up from a press that is not a decision', () => {
  const base = { mountedAt: 1000, now: 1000 + WELCOME_ARM_MS, trusted: true };
  assert.equal(acceptStart(base), true, 'a real click once the screen has settled');
  assert.equal(acceptStart({ ...base, now: 1000 + WELCOME_ARM_MS - 1 }), false, 'an Enter from the launcher right after the window opens');
  assert.equal(acceptStart({ ...base, trusted: false }), false, 'a scripted click');
  assert.equal(acceptStart({ ...base, repeat: true }), false, 'a held key');
  assert.equal(advance('welcome', 'checkPassed'), 'welcome', 'nothing but start leaves Welcome');
});

test('"Found your JARVIS data" is asked only for a source set-up with no stored answer', () => {
  assert.equal(shouldAskData({ kind: 'sourceSetup' }, null), true);
  assert.equal(shouldAskData({ kind: 'sourceSetup' }, undefined), true);
  assert.equal(shouldAskData({ kind: 'sourceSetup' }, 'adopt'), false, 'a resumed launch never asks twice');
  assert.equal(shouldAskData({ kind: 'sourceSetup' }, 'fresh'), false);
  assert.equal(shouldAskData({ kind: 'previousInstall' }, null), false, 'a previous install goes straight on');
  assert.equal(shouldAskData({ kind: 'none' }, null), false);
  assert.equal(shouldAskData(null, null), false, 'a shell that cannot answer means none');
});

test('the check leads to found only when asked, and found leaves only on a choice', () => {
  assert.equal(advance('check', 'checkPassed', { askData: true }), 'found');
  assert.equal(advance('check', 'checkPassed', { askData: false }), 'docker');
  assert.equal(advance('check', 'checkPassed'), 'docker');
  assert.equal(advance('found', 'dataChosen'), 'docker');
  assert.equal(advance('found', 'checkPassed', { askData: true }), 'found');
  assert.equal(advance('found', 'dockerDone'), 'found');
  assert.equal(advance('docker', 'dataChosen'), 'docker');
  assert.equal(advance('check', 'dataChosen'), 'check');
  // Never twice: once docker is reached, nothing goes back to found.
  assert.equal(advance('docker', 'checkPassed', { askData: true }), 'docker');
  assert.equal(advance('database', 'checkPassed', { askData: true }), 'database');
});

test('found stays inside the Check phase: five segments, Check current, nothing written to the marker', () => {
  assert.equal(segmentOf('found'), segmentOf('check'));
  const j = journey('found', false);
  assert.equal(j.length, 5);
  assert.deepEqual(j.map((i) => i.state), ['done', 'current', 'later', 'later', 'later']);
  assert.equal(stepNote('found'), 'Step 2 of 5 · Check');
  assert.equal(persistFor('found'), null);
  assert.equal(initialStep({ step: 'check' }), 'check', 'a resume opens on the check; the stored answer skips found');
});
