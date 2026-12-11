import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_QUIET, NotificationService, NudgeScheduler, isQuiet, validQuiet, type NewNotice, type Notice, type NoticeRepo, type NudgeSources } from '../src/index.ts';

const visible = (r: Notice, ws: string): boolean => !r.workspaceId || r.workspaceId === ws;

function memoryRepo(): NoticeRepo & { rows: (Notice & { key: string })[] } {
  const rows: (Notice & { key: string })[] = [];
  return {
    rows,
    insert: async (_u, n: NewNotice) => {
      if (rows.some((r) => r.key === n.dedupeKey)) return undefined;
      const { dedupeKey, silent, ...rest } = n;
      const x = { ...rest, id: `n${rows.length + 1}`, silent: !!silent, createdAt: 'now', key: dedupeKey };
      rows.push(x);
      return x;
    },
    list: async (_u, ws, limit) => rows.filter((r) => visible(r, ws)).slice(0, limit),
    unreadCount: async (_u, ws) => rows.filter((r) => visible(r, ws) && !r.readAt).length,
    markRead: async (_u, ids, ws) => { for (const r of rows) if ((ids === 'all' ? visible(r, ws) : ids.includes(r.id))) r.readAt = 'now'; },
    remove: async (_u, id) => { const i = rows.findIndex((r) => r.id === id); if (i >= 0) rows.splice(i, 1); },
    prune: async () => 0,
  };
}

const at = (iso: string) => new Date(iso);

test('quiet hours cross midnight, use the owner\'s clock, and can be switched off', () => {
  const q = DEFAULT_QUIET; // 22:00 - 07:00
  assert.equal(isQuiet(q, at('2026-11-22T23:30:00Z'), 'UTC'), true);
  assert.equal(isQuiet(q, at('2026-11-22T03:00:00Z'), 'UTC'), true);
  assert.equal(isQuiet(q, at('2026-11-22T07:00:00Z'), 'UTC'), false, 'the end is not quiet');
  assert.equal(isQuiet(q, at('2026-11-22T12:00:00Z'), 'UTC'), false);
  // 18:00 UTC is 23:30 in Kolkata (UTC+5:30): quiet there, not in UTC.
  assert.equal(isQuiet(q, at('2026-11-22T18:00:00Z'), 'Asia/Kolkata'), true);
  assert.equal(isQuiet(q, at('2026-11-22T18:00:00Z'), 'UTC'), false);
  assert.equal(isQuiet({ enabled: true, start: '13:00', end: '14:00' }, at('2026-11-22T13:30:00Z'), 'UTC'), true, 'a window within one day');
  assert.equal(isQuiet({ ...q, enabled: false }, at('2026-11-22T23:30:00Z'), 'UTC'), false);
  assert.equal(isQuiet({ enabled: true, start: '09:00', end: '09:00' }, at('2026-11-22T09:00:00Z'), 'UTC'), false, 'an empty window is never quiet');
  assert.equal(validQuiet(q), true);
  for (const bad of [{ enabled: true, start: '25:00', end: '07:00' }, { enabled: true, start: 'late', end: '07:00' }, { enabled: 'yes' as never, start: '22:00', end: '07:00' }]) assert.equal(validQuiet(bad), false);
});

test('the same key makes one notice; notices during quiet hours are silent; text is trimmed', async () => {
  const repo = memoryRepo();
  let now = at('2026-11-22T12:00:00Z');
  const svc = new NotificationService({ repo, quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC', now: () => now });
  assert.ok(await svc.notify('u', { kind: 'task_due', title: 'x'.repeat(500), dedupeKey: 'k1' }));
  assert.equal(await svc.notify('u', { kind: 'task_due', title: 'again', dedupeKey: 'k1' }), undefined);
  now = at('2026-11-22T23:00:00Z');
  const quiet = await svc.notify('u', { kind: 'task_due', title: 'night', dedupeKey: 'k2' });
  assert.deepEqual([repo.rows[0]!.silent, quiet!.silent, repo.rows[0]!.title.length], [false, true, 160]);
  assert.equal(await svc.unreadCount('u', 'w1'), 2);
  await svc.markRead('u', [repo.rows[0]!.id], 'w1');
  assert.equal(await svc.unreadCount('u', 'w1'), 1);
  await svc.markRead('u', 'all', 'w1');
  assert.equal(await svc.unreadCount('u', 'w1'), 0);
});

const sources = (over: Partial<NudgeSources> = {}): NudgeSources => ({
  dueTasks: async () => ({ overdue: [{ id: 't1', title: 'Pay rent' }], soon: [{ id: 't2', title: 'Call mum' }] }),
  pendingApprovals: async () => [{ workspaceId: 'w1', count: 1 }],
  backupProblem: async () => undefined,
  ...over,
});

test('a tick raises each nudge once per day, not once per minute, and again the next day', async () => {
  const repo = memoryRepo();
  let now = at('2026-11-22T09:00:00Z');
  const n = new NotificationService({ repo, quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC', now: () => now });
  const sched = new NudgeScheduler({ notifications: n, sources: sources(), timeZone: async () => 'UTC', now: () => now });
  assert.equal(await sched.tick('u'), 3);
  assert.deepEqual(repo.rows.map((r) => r.kind).sort(), ['approval_waiting', 'task_due', 'task_overdue']);
  assert.equal(await sched.tick('u'), 0, 'a minute later: nothing new');
  now = at('2026-11-23T09:00:00Z');
  assert.equal(await sched.tick('u'), 3, 'the next day: reminded again');
});

test('a feature plug-in adds its own checks: each raises its notices once a day, and a failing one is skipped', async () => {
  const repo = memoryRepo();
  const now = at('2026-11-22T09:00:00Z');
  const n = new NotificationService({ repo, quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC', now: () => now });
  const none = { dueTasks: async () => ({ overdue: [], soon: [] }), pendingApprovals: async () => [], backupProblem: async () => undefined };
  const without = new NudgeScheduler({ notifications: n, sources: none, timeZone: async () => 'UTC', now: () => now });
  assert.equal(await without.tick('u'), 0);
  const extra = [
    { id: 'broken', check: async () => { throw new Error('down'); } },
    { id: 'cards', check: async (_u: string, o: { day: string }) => [{ kind: 'extra_due', title: '12 things are ready', screen: 'extra', dedupeKey: `extra:${o.day}` }] },
  ];
  const withExtra = new NudgeScheduler({ notifications: n, sources: { ...none, extra }, timeZone: async () => 'UTC', now: () => now });
  assert.equal(await withExtra.tick('u'), 1);
  assert.equal(await withExtra.tick('u'), 0);
  assert.deepEqual([repo.rows[0]!.kind, repo.rows[0]!.title, repo.rows[0]!.screen, repo.rows[0]!.key], ['extra_due', '12 things are ready', 'extra', 'extra:2026-11-22']);
});

test('a source that fails is skipped; a backup problem is reported; a new approval is a new notice', async () => {
  const repo = memoryRepo();
  const now = at('2026-11-22T09:00:00Z');
  let approvals = 1;
  const n = new NotificationService({ repo, quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC', now: () => now });
  const sched = new NudgeScheduler({
    notifications: n, timeZone: async () => 'UTC', now: () => now,
    sources: sources({ dueTasks: async () => { throw new Error('db down'); }, pendingApprovals: async () => [{ workspaceId: 'w1', count: approvals }], backupProblem: async () => 'The backup folder cannot be reached.' }),
  });
  assert.equal(await sched.tick('u'), 2);
  assert.deepEqual(repo.rows.map((r) => r.kind).sort(), ['approval_waiting', 'backup_problem']);
  approvals = 2;
  assert.equal(await sched.tick('u'), 1);
  assert.ok(repo.rows.at(-1)!.title.startsWith('2 actions'));
});

test('a workspace sees its own notices and the ones for every workspace; mark all read touches only what it sees', async () => {
  const repo = memoryRepo();
  const svc = new NotificationService({ repo, quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC', now: () => at('2026-11-22T12:00:00Z') });
  await svc.notify('u', { kind: 'task_drafts', title: 'Work drafts', dedupeKey: 'a', workspaceId: 'work' });
  await svc.notify('u', { kind: 'task_due', title: 'Personal due', dedupeKey: 'b', workspaceId: 'personal' });
  await svc.notify('u', { kind: 'backup_problem', title: 'Backup', dedupeKey: 'c' });
  assert.deepEqual((await svc.list('u', 'personal')).map((n) => n.title).sort(), ['Backup', 'Personal due']);
  assert.deepEqual((await svc.list('u', 'work')).map((n) => n.title).sort(), ['Backup', 'Work drafts']);
  assert.equal(await svc.unreadCount('u', 'personal'), 2);
  await svc.markRead('u', 'all', 'personal');
  assert.equal(await svc.unreadCount('u', 'personal'), 0);
  assert.equal(await svc.unreadCount('u', 'work'), 1, 'Work still has its own unread notice (the shared one was read)');
});

test('the nudges are tagged with the workspace they are about; shared ones are not', async () => {
  const repo = memoryRepo();
  const now = at('2026-11-22T09:00:00Z');
  const n = new NotificationService({ repo, quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC', now: () => now });
  const sched = new NudgeScheduler({
    notifications: n, timeZone: async () => 'UTC', now: () => now,
    sources: sources({
      dueTasks: async () => ({ overdue: [{ id: 't1', title: 'Pay rent', workspaceId: 'personal' }], soon: [{ id: 't2', title: 'Ship report', workspaceId: 'work' }, { id: 't3', title: 'Loose' }] }),
      pendingApprovals: async () => [{ workspaceId: 'work', count: 2 }, { workspaceId: 'personal', count: 1 }],
      backupProblem: async () => 'The backup folder cannot be reached.',
    }),
  });
  await sched.tick('u');
  const by = (title: string) => repo.rows.find((r) => r.title === title)!;
  assert.equal(by('Overdue: Pay rent').workspaceId, 'personal');
  assert.equal(by('Due soon: Ship report').workspaceId, 'work');
  assert.equal(by('Due soon: Loose').workspaceId, undefined);
  assert.equal(by('2 actions are waiting for your approval').workspaceId, 'work');
  assert.equal(by('An action is waiting for your approval').workspaceId, 'personal');
  assert.equal(by('Backup problem').workspaceId, undefined);
});
