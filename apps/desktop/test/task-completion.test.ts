import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOW, HOW_ORDER, STEPS, buildStage, orientationLine, rtkLine, doneToday, groupCompleted, howChoices, howOf, splitNoteOrLink, toastText } from '../src/task-completion.ts';

// Local times, so the tests mean the same in any time zone.
const at = (h: number, m = 0, day = 23): string => new Date(2026, 10, day, h, m).toISOString();
const now = new Date(2026, 10, 23, 15, 0);

test('every way of finishing has words and an icon (never colour alone), and "built" is only offered for a task that was sent to be built', () => {
  assert.deepEqual(HOW_ORDER.map((h) => HOW[h].label), ['Done by me', 'Already done elsewhere', 'Built by JARVIS', 'No longer needed']);
  for (const h of HOW_ORDER) assert.ok(HOW[h].icon && HOW[h].label && HOW[h].hint, h);
  assert.deepEqual(howChoices(false), ['done_by_me', 'already_done', 'no_longer_needed']);
  assert.deepEqual(howChoices(true), HOW_ORDER);
});

test('the toast says what happened in plain words: done, closed, built, marked done from a draft, or a repeating task moving on', () => {
  assert.equal(toastText({ title: 'Send the report', how: 'done_by_me', recurring: false, wasDraft: false }), 'Done: Send the report');
  assert.equal(toastText({ title: 'Old idea', how: 'no_longer_needed', recurring: false, wasDraft: false }), 'Closed: Old idea');
  assert.equal(toastText({ title: 'Add CSV export', how: 'built_by_jarvis', recurring: false, wasDraft: false }), 'Built by JARVIS: Add CSV export');
  assert.equal(toastText({ title: 'Reply to Priya', how: 'already_done', recurring: false, wasDraft: true }), 'Marked done: Reply to Priya. JARVIS will not suggest it again.');
  assert.match(toastText({ title: 'Renew', how: 'done_by_me', recurring: true, nextDue: at(9, 0, 30), wasDraft: false }), /^Done\. Next on .*30.*\.$/);
  assert.equal(toastText({ title: 'Renew', how: 'done_by_me', recurring: true, wasDraft: false }), 'Done.');
});

test('finished tasks are listed the latest first and grouped by the day they were finished: Today, Yesterday, then the date; ones with no time go under Earlier', () => {
  const t = (id: string, completedAt?: string) => ({ id, ...(completedAt ? { completedAt } : {}) });
  const groups = groupCompleted([t('old', at(10, 0, 18)), t('y', at(16, 0, 22)), t('t1', at(9, 0)), t('t2', at(13, 30)), t('none')], now);
  assert.deepEqual(groups.map((g) => g.label), ['Today', 'Yesterday', new Date(2026, 10, 18, 12).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }), 'Earlier']);
  assert.deepEqual(groups[0]!.tasks.map((x) => x.id), ['t2', 't1'], 'the one finished at 13:30 above the one finished at 09:00');
  assert.deepEqual(groupCompleted([], now), []);
});

test('how many were finished today, and a finished task from before the record counts as done by the owner', () => {
  assert.equal(doneToday([{ completedAt: at(9) }, { completedAt: at(14) }, { completedAt: at(14, 0, 22) }, {}], now), 2);
  assert.equal(howOf({}), 'done_by_me');
  assert.equal(howOf({ completedHow: 'built_by_jarvis' }), 'built_by_jarvis');
});

test('a task that was not sent to be built has no stage; one whose coding task cannot be found still reads as building', () => {
  assert.equal(buildStage(undefined, undefined), undefined);
  const lost = buildStage('a3f9c2', undefined)!;
  assert.deepEqual([lost.stage, lost.label, lost.needsOwner, lost.primary], ['building', 'Building', false, undefined]);
});

test('each stage of a built task has words, an icon, a step, and what the owner can do: only needs-you, ready and needs-work/failed call for the owner', () => {
  const s = (status: Parameters<typeof buildStage>[1] extends infer D ? (D extends { status: infer S } ? S : never) : never, extra: object = {}) => buildStage('x', { status, ...extra } as never)!;
  const building = s('working', { phase: 'checks' });
  assert.deepEqual([building.stage, building.step, building.line, building.needsOwner], ['building', 2, 'Running the checks', false]);
  assert.equal(s('working', { phase: 'agent' }).step, 1);
  const asks = s('needs_input', { result: { question: 'Q1 - Which delimiter?\nRecommended: comma' } });
  assert.deepEqual([asks.stage, asks.label, asks.primary, asks.needsOwner, asks.line], ['needs_you', 'Needs you', 'answer', true, 'Asked: Q1 - Which delimiter?']);
  const ready = s('ready');
  assert.deepEqual([ready.stage, ready.primary, ready.needsOwner, ready.step], ['ready', 'review', true, 2]);
  const pr = s('pr_opened', { result: { pr: { url: 'https://github.com/o/r/pull/12' } } });
  assert.deepEqual([pr.stage, pr.primary, pr.prUrl, pr.needsOwner, pr.step], ['pr_open', 'view_pr', 'https://github.com/o/r/pull/12', false, 3]);
  const work = s('needs_work', { result: { reasons: ['pnpm test failed (exit 1).'] } });
  assert.deepEqual([work.stage, work.primary, work.needsOwner, work.line], ['needs_work', 'open_develop', true, 'pnpm test failed (exit 1).']);
  const failed = s('failed', { error: 'The agent finished without changing any files.' });
  assert.deepEqual([failed.stage, failed.needsOwner, failed.line], ['failed', true, 'The agent finished without changing any files.']);
  for (const st of ['cancelled', 'discarded'] as const) assert.deepEqual([s(st).stage, s(st).needsOwner], ['stopped', false]);
  for (const x of [building, asks, ready, pr, work, failed]) assert.ok(x.label && x.icon, 'words and an icon on every stage');
  assert.equal(STEPS.length, 5);
});

test('the note-or-link field: an https address becomes the link, any other text the note, empty nothing', () => {
  assert.deepEqual(splitNoteOrLink('https://github.com/o/r/pull/12'), { link: 'https://github.com/o/r/pull/12' });
  assert.deepEqual(splitNoteOrLink('  Sam did it on Friday  '), { note: 'Sam did it on Friday' });
  assert.deepEqual(splitNoteOrLink('see https://example.com for details'), { note: 'see https://example.com for details' }, 'text with an address in it is a note');
  assert.deepEqual(splitNoteOrLink('http://insecure.example'), { note: 'http://insecure.example' }, 'only https becomes a link');
  assert.deepEqual(splitNoteOrLink('   '), {});
  assert.equal(splitNoteOrLink('x'.repeat(500)).note!.length, 300);
});

test('the token saver is mentioned only when it was measured and saved something, on a build that is ready or has its pull request open', () => {
  assert.equal(rtkLine(undefined), undefined);
  assert.equal(rtkLine({ saved: 0, commands: 3 }), undefined);
  assert.equal(rtkLine({ saved: 12400, commands: 9 }), 'Token saver: saved about 12.4k tokens across 9 commands');
  assert.equal(rtkLine({ saved: 1, commands: 1 }), 'Token saver: saved about 1 token across 1 command');
  const ready = buildStage('x', { status: 'ready', result: { rtk: { saved: 5000, commands: 4 } } })!;
  assert.match(ready.line!, /Checks passed and both reviews approved\. Token saver: saved about 5k tokens across 4 commands\.$/);
  assert.equal(buildStage('x', { status: 'ready' })!.line, 'Checks passed and both reviews approved.', 'no figure, no claim');
  assert.equal(buildStage('x', { status: 'working', phase: 'agent', result: { rtk: { saved: 5000, commands: 4 } } })!.line, 'The agent is writing the change', 'not shown while the build is still going');
});

test('what the agent read of the repository guidance is said plainly', () => {
  assert.equal(orientationLine(undefined), undefined);
  assert.equal(orientationLine({ found: [], read: [] }), 'This repository has no guidance files, so the agent studied its code.');
  assert.equal(orientationLine({ found: ['AGENTS.md', 'docs/a.md', 'README.md'], read: ['AGENTS.md'] }), 'Read 1 of 3 guidance files: AGENTS.md.');
  assert.equal(orientationLine({ found: ['AGENTS.md'], read: [] }), 'Read 0 of 1 guidance files.');
  assert.match(orientationLine({ found: ['a', 'b', 'c', 'd', 'e'], read: ['a', 'b', 'c', 'd'] })!, /: a, b, c…\.$/);
});
