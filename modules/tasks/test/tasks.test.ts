import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskError, TaskService, nextDue } from '../src/index.ts';
import type { NewTask, Task, TaskFilter, TaskPatch, TaskRepo } from '../src/index.ts';

function memRepo(): TaskRepo & { rows: Task[] } {
  const rows: Task[] = [];
  const dismissed = new Set<string>();
  return {
    rows,
    list: async (_u, f: TaskFilter) => rows.filter((t) => (!f.workspaceId || t.workspaceId === f.workspaceId || (!!f.orUnassigned && t.workspaceId === undefined)) && (!f.status || t.status === f.status) && (f.confirmed === undefined || t.confirmed === f.confirmed) && (!f.dueBefore || (t.dueAt !== undefined && t.dueAt <= f.dueBefore))),
    get: async (_u, id) => rows.find((t) => t.id === id),
    insert: async (_u, t: NewTask) => { const id = `t${rows.length + 1}`; rows.push({ ...t, id, createdAt: 'x' }); return id; },
    update: async (_u, id, p: TaskPatch) => {
      const t = rows.find((x) => x.id === id) as unknown as Record<string, unknown> | undefined;
      if (!t) return false;
      for (const [k, v] of Object.entries(p)) { if (v === null || v === undefined) delete t[k]; else t[k] = v; }
      return true;
    },
    remove: async (_u, id) => { const i = rows.findIndex((x) => x.id === id); if (i < 0) return false; rows.splice(i, 1); return true; },
    hasSourceRef: async (_u, ref) => rows.some((t) => t.sourceRef === ref) || dismissed.has(ref),
    dismissSource: async (_u, ref) => { dismissed.add(ref); },
  };
}
const NOW = new Date('2026-11-21T09:00:00.000Z');
const svc = (r = memRepo()) => ({ r, s: new TaskService(r, () => NOW) });

test('nextDue skips past missed occurrences and clamps month ends', () => {
  assert.equal(nextDue('2026-11-10T08:00:00.000Z', 'daily', NOW), '2026-11-22T08:00:00.000Z');
  assert.equal(nextDue('2026-11-01T10:00:00.000Z', 'weekly', NOW), '2026-11-22T10:00:00.000Z');
  assert.equal(nextDue('2026-01-31T10:00:00.000Z', 'monthly', new Date('2026-02-01T00:00:00Z')), '2026-02-28T10:00:00.000Z');
  assert.equal(nextDue('2026-12-01T10:00:00.000Z', 'daily', NOW), '2026-12-01T10:00:00.000Z');
});

test('create validates input and marks owner tasks confirmed, AI ones not', async () => {
  const { s } = svc();
  const mine = await s.create('u', { title: '  Buy milk ', priority: 'high' });
  assert.equal(mine.title, 'Buy milk');
  assert.equal(mine.confirmed, true);
  const ai = await s.create('u', { title: 'Reply to Sam', source: 'ai' });
  assert.equal(ai.confirmed, false);
  for (const bad of [{ title: '' }, { title: 'x', priority: 'urgent' }, { title: 'x', dueAt: 'soon' }, { title: 'x', recurrence: 'daily' }, { title: 'x'.repeat(300) }]) {
    await assert.rejects(s.create('u', bad), (e: unknown) => e instanceof TaskError && e.status === 400);
  }
});

test('completing a one-off task closes it; a repeating one moves to the next date', async () => {
  const { s, r } = svc();
  const a = await s.create('u', { title: 'One-off' });
  assert.equal((await s.complete('u', a.id)).status, 'done');
  assert.equal(r.rows[0]!.completedAt, NOW.toISOString());
  const b = await s.create('u', { title: 'Standup notes', recurrence: 'daily', dueAt: '2026-11-19T08:00:00Z' });
  const done = await s.complete('u', b.id);
  assert.equal(done.status, 'open');
  assert.equal(r.rows[1]!.dueAt, '2026-11-22T08:00:00.000Z');
  await assert.rejects(s.complete('u', 'nope'), (e: unknown) => e instanceof TaskError && e.status === 404);
});

test('update checks the repeat rule against the stored deadline', async () => {
  const { s } = svc();
  const t = await s.create('u', { title: 'x' });
  await assert.rejects(s.update('u', t.id, { recurrence: 'weekly' }), TaskError);
  await s.update('u', t.id, { recurrence: 'weekly', dueAt: '2026-11-25T09:00:00Z' });
  await assert.rejects(s.update('u', t.id, { dueAt: null }), TaskError);
});

test('dueSoon lists only confirmed open tasks, overdue first, and skips far-off ones', async () => {
  const { s } = svc();
  await s.create('u', { title: 'late', dueAt: '2026-11-20T09:00:00Z' });
  await s.create('u', { title: 'today', dueAt: '2026-11-21T15:00:00Z' });
  await s.create('u', { title: 'far', dueAt: '2026-12-25T09:00:00Z' });
  await s.create('u', { title: 'suggested', dueAt: '2026-11-21T10:00:00Z', source: 'ai' });
  const d = await s.dueSoon('u');
  assert.deepEqual(d.overdue.map((t) => t.title), ['late']);
  assert.deepEqual(d.soon.map((t) => t.title), ['today']);
});

test('confirm accepts a suggested task; remove deletes', async () => {
  const { s, r } = svc();
  const t = await s.create('u', { title: 'x', source: 'ai' });
  await s.confirm('u', t.id);
  assert.equal(r.rows[0]!.confirmed, true);
  await s.remove('u', t.id);
  assert.equal(r.rows.length, 0);
});

test('a draft from a message is unconfirmed, made once per message, and can be linked to the coding task it was built as', async () => {
  const { r, s } = svc();
  const d = await s.createDraft('u', { title: 'Send the Q3 report', dueAt: '2026-11-27T12:00:00.000Z', priority: 'high', notes: 'From priya', sourceRef: 'slack:D1:1.0' });
  assert.deepEqual([d!.source, d!.confirmed, d!.sourceRef], ['ai', false, 'slack:D1:1.0']);
  assert.equal(await s.createDraft('u', { title: 'Same message again', sourceRef: 'slack:D1:1.0' }), undefined, 'one task per message');
  assert.ok(await s.createDraft('u', { title: 'Another message', sourceRef: 'slack:D1:2.0' }));
  assert.equal(r.rows.length, 2);
  await s.linkDev('u', d!.id, 'abc123');
  assert.equal((await s.get('u', d!.id))!.devTaskId, 'abc123');
  await assert.rejects(s.linkDev('u', 'missing', 'x'), TaskError);
});

test("the brief for one workspace only lists that workspace's tasks; hand-made tasks with no workspace count as personal", async () => {
  const { s } = svc();
  const due = '2026-11-21T15:00:00Z';
  await s.create('u', { title: 'work thing', dueAt: due, workspaceId: 'W' });
  await s.create('u', { title: 'home thing', dueAt: due, workspaceId: 'P' });
  await s.create('u', { title: 'old hand-made', dueAt: due });
  const titles = async (scope: { workspaceId?: string; orUnassigned?: boolean }) => (await s.dueSoon('u', undefined, scope)).soon.map((t) => t.title).sort();
  assert.deepEqual(await titles({ workspaceId: 'W' }), ['work thing']);
  assert.deepEqual(await titles({ workspaceId: 'P', orUnassigned: true }), ['home thing', 'old hand-made']);
  assert.deepEqual(await titles({}), ['home thing', 'old hand-made', 'work thing'], 'no workspace given: everything, as before');
});

test('due counts say what is waiting in each workspace; a personal one also counts hand-made tasks with no workspace; unconfirmed and far-off tasks are not counted', async () => {
  const { s } = svc();
  const due = '2026-11-21T15:00:00Z';
  await s.create('u', { title: 'work 1', dueAt: due, workspaceId: 'W' });
  await s.create('u', { title: 'work late', dueAt: '2026-11-20T09:00:00Z', workspaceId: 'W' });
  await s.create('u', { title: 'work far', dueAt: '2026-12-25T09:00:00Z', workspaceId: 'W' });
  await s.create('u', { title: 'work suggested', dueAt: due, workspaceId: 'W', source: 'ai' });
  await s.create('u', { title: 'home', dueAt: due, workspaceId: 'P' });
  await s.create('u', { title: 'old hand-made', dueAt: due });
  assert.deepEqual(await s.dueCounts('u', [{ id: 'W', type: 'company' }, { id: 'P', type: 'personal' }, { id: 'X', type: 'custom' }]), { W: 2, P: 2, X: 1 });
  assert.deepEqual(await s.dueCounts('u', []), {});
});

test('the summary says, per workspace, how many approved tasks are open, how many drafts wait for a decision, and how many approved ones are due soon; done tasks count for nothing', async () => {
  const { s } = svc();
  const due = '2026-11-21T15:00:00Z';
  await s.create('u', { title: 'work approved, due', dueAt: due, workspaceId: 'W' });
  await s.create('u', { title: 'work approved, far', dueAt: '2026-12-25T09:00:00Z', workspaceId: 'W' });
  await s.create('u', { title: 'work approved, no date', workspaceId: 'W' });
  await s.create('u', { title: 'work draft', dueAt: due, workspaceId: 'W', source: 'ai' });
  await s.create('u', { title: 'work draft 2', workspaceId: 'W', source: 'ai' });
  const done = await s.create('u', { title: 'work finished', workspaceId: 'W' });
  await s.complete('u', done.id);
  await s.create('u', { title: 'home', workspaceId: 'P' });
  await s.create('u', { title: 'old hand-made, due', dueAt: due });
  assert.deepEqual(await s.summary('u', [{ id: 'W', type: 'company' }, { id: 'P', type: 'personal' }]), { W: { open: 3, drafts: 2, due: 1 }, P: { open: 2, drafts: 0, due: 1 } });
  assert.deepEqual(await s.summary('u', []), {});
});

test('finishing a task records how (done by me by default), with an optional note and an https link; anything else is refused', async () => {
  const { s, r } = svc();
  const t = await s.create('u', { title: 'Send the report' });
  const done = await s.complete('u', t.id);
  assert.deepEqual([done.status, done.completedHow, done.completedAt !== undefined], ['done', 'done_by_me', true]);
  const other = await s.create('u', { title: 'Book the room' });
  const noted = await s.complete('u', other.id, { how: 'already_done', note: '  Sam did it on Friday  ', link: 'https://example.com/ticket/5' });
  assert.deepEqual([noted.completedHow, noted.completedNote, noted.completedLink], ['already_done', 'Sam did it on Friday', 'https://example.com/ticket/5']);
  assert.equal(r.rows.find((x) => x.id === other.id)!.completedNote, 'Sam did it on Friday');
  for (const bad of [{ how: 'magic' }, { link: 'javascript:alert(1)' }, { link: 'http://insecure.example' }, { link: 'not a url' }, { note: 'x'.repeat(301) }]) {
    const fresh = await s.create('u', { title: 'Another ' + Math.random() });
    await assert.rejects(s.complete('u', fresh.id, bad), TaskError);
  }
});

test('a draft that is already done is accepted and finished in one step, stays on record so a rescan does not suggest it again, and Undo can put it back as a draft', async () => {
  const { s, r } = svc();
  const draft = await s.createDraft('u', { title: 'Reply to Priya', sourceRef: 'slack:D1:1.0' });
  assert.equal(draft!.confirmed, false);
  const done = await s.complete('u', draft!.id);
  assert.deepEqual([done.status, done.confirmed, done.completedHow], ['done', true, 'already_done']);
  assert.equal(await s.createDraft('u', { title: 'Reply to Priya', sourceRef: 'slack:D1:1.0' }), undefined, 'the same message is not suggested again');
  await s.reopen('u', draft!.id, { draft: true });
  const back = r.rows.find((x) => x.id === draft!.id)!;
  assert.deepEqual([back.status, back.confirmed, back.completedHow, back.completedAt], ['open', false, undefined, undefined]);
});

test('Undo reopens a finished task and clears how it was finished', async () => {
  const { s, r } = svc();
  const t = await s.create('u', { title: 'Pay invoice' });
  await s.complete('u', t.id, { how: 'done_by_me', note: 'paid' });
  await s.reopen('u', t.id);
  const row = r.rows.find((x) => x.id === t.id)!;
  assert.deepEqual([row.status, row.completedAt, row.completedHow, row.completedNote], ['open', undefined, undefined, undefined]);
  await assert.rejects(s.reopen('u', 'nope'), TaskError);
});

test('how a finished task was finished can be changed afterwards (the one tap finishes it, this records how); an open task cannot', async () => {
  const { s } = svc();
  const t = await s.create('u', { title: 'Renew licence' });
  await assert.rejects(s.setCompletion('u', t.id, { how: 'already_done' }), /Only a finished task/);
  await s.complete('u', t.id);
  const after = await s.setCompletion('u', t.id, { how: 'no_longer_needed', note: 'Company dropped it' });
  assert.deepEqual([after.completedHow, after.completedNote], ['no_longer_needed', 'Company dropped it']);
  const cleared = await s.setCompletion('u', t.id, { note: '' });
  assert.equal(cleared.completedNote, undefined, 'an empty note removes it');
});

test('rejecting a draft removes it and remembers the message so it is not suggested again; an accepted task cannot be rejected', async () => {
  const { s, r } = svc();
  const draft = await s.createDraft('u', { title: 'Sync with Sam', sourceRef: 'gmail:T1:9' });
  await s.reject('u', draft!.id);
  assert.equal(r.rows.some((x) => x.id === draft!.id), false);
  assert.equal(await s.createDraft('u', { title: 'Sync with Sam', sourceRef: 'gmail:T1:9' }), undefined);
  const mine = await s.create('u', { title: 'My own task' });
  await assert.rejects(s.reject('u', mine.id), (e: TaskError) => e.status === 409);
});

test('when the coding agents open the pull request, the task that was built is finished as built, with the link; a task that is not linked is left alone', async () => {
  const { s } = svc();
  const built = await s.create('u', { title: 'Add CSV export' });
  await s.linkDev('u', built.id, 'a3f9c2');
  const unrelated = await s.create('u', { title: 'Something else' });
  const done = await s.completeFromBuild('u', 'a3f9c2', 'https://github.com/acme/shop/pull/12');
  assert.deepEqual([done!.id, done!.status, done!.completedHow, done!.completedLink], [built.id, 'done', 'built_by_jarvis', 'https://github.com/acme/shop/pull/12']);
  assert.equal(await s.completeFromBuild('u', 'a3f9c2', 'https://github.com/acme/shop/pull/12'), undefined, 'already finished: nothing more happens');
  assert.equal(await s.completeFromBuild('u', 'ffffff', 'https://github.com/x/y/pull/1'), undefined, 'no task was built for that coding task');
  assert.equal((await s.get('u', unrelated.id))!.status, 'open');
});

test('"no longer needed" ends a repeating task instead of moving it to its next date', async () => {
  const { s } = svc();
  const t = await s.create('u', { title: 'Weekly review', recurrence: 'weekly', dueAt: '2026-11-19T08:00:00Z' });
  const closed = await s.complete('u', t.id, { how: 'no_longer_needed' });
  assert.deepEqual([closed.status, closed.completedHow], ['done', 'no_longer_needed']);
});
