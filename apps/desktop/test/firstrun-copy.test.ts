import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTION_LABEL, DATABASE, DOCKER, FOUND, DOCKER_FAIL, WELCOME, bootFail, checkFail, type FailCopy } from '../src/firstrun/copy.ts';
import { CHECK_FAIL_KINDS, DOCKER_FAIL_KINDS } from '../src/firstrun/types.ts';
import { detailsReport } from '../src/firstrun/report.ts';

const BANNED = /WSL|Hyper-V|container|compose|Postgres|sidecar|migration|backend/i;
const BOOT_KINDS = ['dockerMissing', 'dockerTimeout', 'composeFailed', 'databaseTimeout', 'noRepoRoot', 'engineSpawn', 'engineExited', 'dataLoginFailed', 'internal', 'somethingNew'];

const every: [string, FailCopy][] = [
  ...DOCKER_FAIL_KINDS.map((k): [string, FailCopy] => [`docker ${k}`, DOCKER_FAIL[k]]),
  ...CHECK_FAIL_KINDS.map((k): [string, FailCopy] => [`check ${k}`, checkFail(k, { value: '1.2 GB free' })]),
  ...BOOT_KINDS.map((k): [string, FailCopy] => [`boot ${k}`, bootFail(k)]),
];

test('every failure kind has copy: a title without a full stop, a cause, what to do, one primary', () => {
  for (const [name, c] of every) {
    assert.ok(c.title && !c.title.endsWith('.'), `${name} title`);
    assert.ok(c.cause.endsWith('.') && c.todo.endsWith('.'), `${name} sentences`);
    assert.ok(ACTION_LABEL[c.primary], `${name} primary`);
    assert.notEqual(c.quiet, c.primary, `${name} quiet differs from primary`);
  }
});

test('headlines and sentences never use the banned technical words; steps and Details may', () => {
  for (const [name, c] of every) assert.doesNotMatch(`${c.title} ${c.cause} ${c.todo}`, BANNED, name);
  assert.doesNotMatch(JSON.stringify([WELCOME, DOCKER]), BANNED);
});

test('the disk requirement is 4 GB everywhere and no download size is hard-coded', () => {
  assert.match(DOCKER_FAIL.diskFull.cause, /4 GB/);
  assert.match(checkFail('diskLow').cause, /4 GB/);
  assert.doesNotMatch(JSON.stringify([WELCOME, DOCKER]), /600/);
  assert.match(DOCKER.sizeUnknown, /^A large download/);
  assert.equal(DOCKER.sizeKnown('228 MB'), 'About 228 MB download. Nothing leaves this PC except that download.');
});

test('Welcome says "Resumes if interrupted" and not "No account needed"', () => {
  assert.ok(WELCOME.chips.includes('Resumes if interrupted'));
  assert.ok(!WELCOME.chips.some((c) => /account/i.test(c)));
});

test('virtualization help is plain steps under Details, with no extra command', () => {
  for (const c of [DOCKER_FAIL.virtualizationOff, checkFail('virtualizationOff')]) {
    assert.ok(c.steps && c.steps.length >= 3);
    assert.equal(c.primary === 'retry' || c.primary === 'checkAgain', true);
  }
});

test('Cancel exists only for a download: the install and wait screens carry no cancel copy', () => {
  assert.equal(Object.keys(DOCKER.installing).includes('cancel'), false);
  assert.equal(ACTION_LABEL.retry, 'Try again');
});

test('the copied report holds the step, the kind and the last lines of detail, no more', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
  const r = detailsReport({ step: 'docker', kind: 'adminDeclined', detail: lines, platform: 'windows' });
  assert.match(r, /Step: docker/);
  assert.match(r, /Problem: adminDeclined/);
  assert.match(r, /line 39/);
  assert.doesNotMatch(r, /line 5\b/);
});

test('Found your JARVIS data: the spec copy, no promise of switching, merging or undoing', () => {
  assert.equal(FOUND.title, 'Found your JARVIS data');
  assert.equal(FOUND.primary, 'Use my existing JARVIS data');
  assert.equal(FOUND.quiet, 'Start fresh instead');
  assert.equal(FOUND.foot, 'Nothing leaves this PC.');
  assert.doesNotMatch(JSON.stringify(FOUND), BANNED);
  assert.doesNotMatch(JSON.stringify(FOUND), /(switch|merge|import|undo)/i);
});

test('an adopted database says so: its own title and note', () => {
  assert.equal(DATABASE.titleAdopted, 'Opening your private database');
  assert.equal(DATABASE.adopted, 'Picking up your JARVIS data.');
  assert.notEqual(DATABASE.adopted, DATABASE.resumed);
});

test('a data login that stopped working leads with Start fresh and keeps Try again quiet', () => {
  const c = bootFail('dataLoginFailed');
  assert.equal(c.title, "Couldn't open your JARVIS data");
  assert.equal(c.cause, 'The saved sign-in for that database no longer works.');
  assert.equal(c.todo, 'Start fresh to carry on with a new database. Your old data is not deleted.');
  assert.equal(ACTION_LABEL[c.primary], 'Start fresh instead');
  assert.equal(c.quiet && ACTION_LABEL[c.quiet], 'Try again');
  assert.equal(bootFail('databaseTimeout').primary, 'retry', 'every other boot failure still leads with Try again');
});
