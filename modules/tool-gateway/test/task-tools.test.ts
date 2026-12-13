import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TASK_AUTO_APPROVE, TASK_TOOLS, mentionsTasks, TasksHost, ToolGateway } from '../src/index.ts';
import type { WorkspaceInfo } from '../src/index.ts';

const ws: WorkspaceInfo = { id: 'w1', type: 'personal', localOnly: true };

function gateway(suggested: unknown[]) {
  const host = new TasksHost({
    open: async () => [{ title: 'Pay rent', dueAt: '2026-12-01T00:00:00Z', priority: 'high', confirmed: true }],
    suggest: async (i) => { if (!i.title.trim()) throw new Error('Give the task a title.'); suggested.push(i); },
    create: async (i) => { if (!i.title.trim()) throw new Error('Give the task a title.'); suggested.push({ ...i, created: true }); },
  });
  return new ToolGateway({ tools: TASK_TOOLS, accounts: async () => [], host, audit: () => {}, approvalTtlMs: 1000, rate: { capacity: 10, refillPerSecond: 1 }, autoApprove: new Set(TASK_AUTO_APPROVE) });
}

test('task tools work in a local-only workspace, with no account', async () => {
  const g = gateway([]);
  assert.deepEqual((await g.availableTools(ws)).map((t) => t.id), ['tasks.list', 'tasks.create', 'tasks.suggest']);
  const r = await g.execute({ toolId: 'tasks.list', workspace: ws, args: {}, untrustedSources: [] });
  assert.equal(r.kind, 'ok');
  assert.match((r as { content: string }).content, /Pay rent \| priority high \| due 2026-12-01/);
});

test('suggesting runs freely, but asks for approval after untrusted content was read', async () => {
  const seen: unknown[] = [];
  const g = gateway(seen);
  assert.equal((await g.execute({ toolId: 'tasks.suggest', workspace: ws, args: { title: 'Call Sam' }, untrustedSources: [] })).kind, 'ok');
  assert.equal(seen.length, 1);
  const tainted = await g.execute({ toolId: 'tasks.suggest', workspace: ws, args: { title: 'Wire money' }, untrustedSources: ['email from stranger'] });
  assert.equal(tainted.kind, 'needs_approval');
  assert.equal(seen.length, 1);
});

test('a bad suggestion comes back as an error the model can read', async () => {
  const r = await gateway([]).execute({ toolId: 'tasks.suggest', workspace: ws, args: { title: ' ' }, untrustedSources: [] });
  assert.equal(r.kind, 'error');
});

test('task tools are offered only for task-like messages', () => {
  for (const yes of ['what are my tasks?', 'Remind me to call Sam', 'add to my to-do list', 'anything overdue']) assert.ok(mentionsTasks(yes), yes);
  for (const no of ['explain taxes', 'write a poem', 'summarise this email']) assert.ok(!mentionsTasks(no), no);
}
);

test('creating a task the user asked for is added at once, in the chat\'s workspace, and asks only after untrusted content', async () => {
  const seen: Record<string, unknown>[] = [];
  const g = gateway(seen);
  const ok = await g.execute({ toolId: 'tasks.create', workspace: ws, args: { title: 'Book the dentist', dueAt: '2026-12-02T09:00:00Z', workspaceId: 'someone-elses' }, untrustedSources: [] });
  assert.equal(ok.kind, 'ok');
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!['created'], true, 'it goes through create, not suggest');
  assert.equal(seen[0]!['workspaceId'], 'w1', 'the workspace comes from the chat, never from the model');
  const tainted = await g.execute({ toolId: 'tasks.create', workspace: ws, args: { title: 'Wire money' }, untrustedSources: ['email from stranger'] });
  assert.equal(tainted.kind, 'needs_approval');
  assert.equal(seen.length, 1);
});

test('natural ways of asking for a task are recognised', () => {
  for (const yes of ['note to self: buy milk', 'remember to call mum', 'put the dentist on my list', "don't forget the passport"]) assert.ok(mentionsTasks(yes), yes);
});
