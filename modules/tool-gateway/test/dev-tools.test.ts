import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEV_TOOLS, DevHost, TASK_AUTO_APPROVE, mentionsDev, mentionsTasks, toolPrompt } from '../src/index.ts';

const tool = (id: string) => DEV_TOOLS.find((t) => t.id === id)!;

test('looking is a read; replying and starting are writes that are never auto-approved', () => {
  assert.deepEqual(DEV_TOOLS.map((t) => [t.id, t.level]), [['dev.list_tasks', 'read'], ['dev.task_status', 'read'], ['dev.reply', 'write'], ['dev.start_task', 'write']]);
  for (const t of DEV_TOOLS) assert.ok(!TASK_AUTO_APPROVE.includes(t.id), t.id);
  assert.ok(DEV_TOOLS.every((t) => !t.external));
});

test('the host hands the model\'s arguments to the service and reports errors as tool errors, not crashes', async () => {
  const seen: unknown[] = [];
  const host = new DevHost({
    list: async () => '#a3f9c2 working: Add login',
    status: async (ref) => { seen.push(['status', ref]); return 'ok'; },
    reply: async (ref, text) => { seen.push(['reply', ref, text]); return 'sent'; },
    start: async (i) => { seen.push(['start', i]); throw new Error('No saved repository called "x".'); },
  });
  assert.equal((await host.call(tool('dev.list_tasks'), undefined, {})).content, '#a3f9c2 working: Add login');
  await host.call(tool('dev.task_status'), undefined, { id: '#a3f9c2' });
  await host.call(tool('dev.reply'), undefined, { id: 'a3f9c2', text: 'Use Postgres.' });
  const failed = await host.call(tool('dev.start_task'), undefined, { repo: 'x', title: 't', instructions: 'do it' });
  assert.equal(failed.isError, true);
  assert.deepEqual(seen, [['status', '#a3f9c2'], ['reply', 'a3f9c2', 'Use Postgres.'], ['start', { repo: 'x', title: 't', instructions: 'do it' }]]);
  assert.equal((await host.call(tool('dev.reply'), undefined, { id: 5, text: null })).isError, undefined, 'bad argument types become empty text for the service to reject');
});

test('dev tools are offered for task ids, worktrees and repos, not for ordinary chat or plain to-do talk', () => {
  for (const yes of ['what is #a3f9c2 doing?', 'task a3f9c2 needs input?', 'which dev tasks are running', 'open a pull request', 'start a coding task in my repo', 'show the worktrees']) assert.equal(mentionsDev(yes), true, yes);
  for (const no of ['what is the weather', 'remind me to call mum', 'what are my tasks today', 'explain recursion']) assert.equal(mentionsDev(no), false, no);
  assert.equal(mentionsTasks('task a3f9c2 needs input?'), true, 'both sets may be offered together; the model picks');
});

test('the tool prompt documents the dev tools with their arguments', () => {
  const p = toolPrompt(DEV_TOOLS);
  for (const id of DEV_TOOLS.map((t) => t.id)) assert.ok(p.includes(id), id);
  assert.match(p, /job number, such as 128/);
});

test('a job number in chat ("task 128", "#128", "job 128") brings in the coding tools', () => {
  for (const t of ['what is the status of task 128', 'status of #128?', 'how is job 42 going', 'coding task 7']) assert.equal(mentionsDev(t), true, t);
  assert.equal(mentionsDev('what is the weather'), false);
});
