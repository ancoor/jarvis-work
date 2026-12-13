import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildInstructions, groupByDay, groupByFound } from '../src/task-groups.ts';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();

test('tasks are grouped Overdue, Today, Tomorrow, later days in order, then No date; empty groups are left out', () => {
  const now = new Date(2026, 10, 22, 9);
  const t = (id: string, dueAt?: string) => ({ id, ...(dueAt ? { dueAt } : {}) });
  const groups = groupByDay([t('none'), t('later2', at(2026, 11, 30)), t('today', at(2026, 11, 22, 17)), t('late', at(2026, 11, 20)), t('tom', at(2026, 11, 23)), t('later1', at(2026, 11, 25)), t('late2', at(2026, 11, 1))], now);
  assert.deepEqual(groups.map((g) => g.label.replace(/,.*/, '').slice(0, 9)), ['Overdue', 'Today', 'Tomorrow', groups[3]!.label.replace(/,.*/, '').slice(0, 9), groups[4]!.label.replace(/,.*/, '').slice(0, 9), 'No date']);
  assert.deepEqual(groups[0]!.tasks.map((x) => x.id), ['late2', 'late'], 'overdue: the longest overdue first');
  assert.deepEqual(groups.slice(3, 5).map((g) => g.tasks[0]!.id), ['later1', 'later2']);
  assert.deepEqual(groupByDay([], now), []);
  assert.deepEqual(groupByDay([t('a')], now).map((g) => g.label), ['No date']);
});

test('a task due later today counts as Today, not Overdue', () => {
  const now = new Date(2026, 10, 22, 20);
  assert.equal(groupByDay([{ dueAt: at(2026, 11, 22, 9) }], now)[0]!.label, 'Today');
});

test('the build instructions carry the title and the context, and say they came from someone else', () => {
  const s = buildInstructions({ title: 'Add CSV export', notes: 'From priya in DM:\n"Can we export the report?"' });
  assert.match(s, /^Task: Add CSV export/);
  assert.match(s, /written by someone else/);
  assert.match(s, /Can we export the report/);
  assert.match(s, /Done means/);
  assert.ok(s.length >= 20, 'long enough for the coding service');
  assert.ok(!/\n\n\n/.test(buildInstructions({ title: 'No notes here' })));
});

test('inside a day, blockers come first, then urgent, then the rest, each by earlier due time', () => {
  const now = new Date(2026, 10, 22, 9);
  const at = (h: number) => new Date(2026, 10, 22, h).toISOString();
  const g = groupByDay([
    { id: 'n1', dueAt: at(17) }, { id: 'u1', dueAt: at(18), category: 'urgent' as const }, { id: 'n2', dueAt: at(12) },
    { id: 'b1', dueAt: at(19), category: 'blocker' as const }, { id: 'u2', dueAt: at(10), category: 'urgent' as const },
  ], now);
  assert.deepEqual(g[0]!.tasks.map((t) => t.id), ['b1', 'u2', 'u1', 'n2', 'n1']);
  assert.deepEqual(groupByDay([{ id: 'a' }, { id: 'b', category: 'blocker' as const }], now)[0]!.tasks.map((t) => t.id), ['b', 'a'], 'also among tasks with no date');
});

// Local times, so the tests mean the same in any time zone.
const found = (h: number, m = 0, day = 23): string => new Date(2026, 10, day, h, m).toISOString();

test('drafts come in the order they were fetched, the latest on top, grouped by the day they were found', () => {
  const now = new Date(2026, 10, 23, 12, 0);
  const drafts = [
    { title: 'Sync with Sam', createdAt: found(14, 5, 22) },
    { title: 'Approve PR 740', createdAt: found(14, 21, 22) },
    { title: 'Reply to the sender', createdAt: found(7, 23) },
    { title: 'Review and merge PR 806', createdAt: found(9, 32) },
    { title: 'Old one', createdAt: found(10, 0, 20) },
  ];
  const groups = groupByFound(drafts, now);
  assert.deepEqual(groups.map((g) => g.label), ['Today', 'Yesterday', new Date(2026, 10, 20, 12).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })]);
  assert.deepEqual(groups[0]!.tasks.map((t) => t.title), ['Review and merge PR 806', 'Reply to the sender'], 'the one fetched at 09:32 is above the one fetched at 07:23');
  assert.deepEqual(groups[1]!.tasks.map((t) => t.title), ['Approve PR 740', 'Sync with Sam'], 'yesterday: 14:21 above 14:05');
});

test('within a day of fetched drafts, blockers and urgent ones come first, then the newest; a draft with no fetch time goes last under Earlier', () => {
  const now = new Date(2026, 10, 23, 12, 0);
  const groups = groupByFound([
    { title: 'plain newest', createdAt: found(11) },
    { title: 'urgent older', createdAt: found(8), category: 'urgent' as const },
    { title: 'blocker oldest', createdAt: found(6), category: 'blocker' as const },
    { title: 'no time' },
  ], now);
  assert.deepEqual(groups.map((g) => g.label), ['Today', 'Earlier']);
  assert.deepEqual(groups[0]!.tasks.map((t) => t.title), ['blocker oldest', 'urgent older', 'plain newest']);
  assert.deepEqual(groups[1]!.tasks.map((t) => t.title), ['no time']);
  assert.deepEqual(groupByFound([], now), []);
});

test('approved tasks keep their due-day groups, and inside a group with the same due time the newest comes first', () => {
  const now = new Date(2026, 10, 23, 12, 0);
  const g = groupByDay([
    { title: 'no date, fetched first', createdAt: found(8) },
    { title: 'no date, fetched last', createdAt: found(11) },
    { title: 'no date, fetched middle', createdAt: found(9) },
    { title: 'due later today', dueAt: found(17), createdAt: found(8) },
    { title: 'due earlier today', dueAt: found(15), createdAt: found(9) },
  ], now);
  assert.deepEqual(g.map((x) => x.label), ['Today', 'No date']);
  assert.deepEqual(g[0]!.tasks.map((t) => t.title), ['due earlier today', 'due later today'], 'the earlier due time first');
  assert.deepEqual(g[1]!.tasks.map((t) => t.title), ['no date, fetched last', 'no date, fetched middle', 'no date, fetched first']);
});
