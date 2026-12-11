import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftOrder, dueChip, overdueCount, taskOrder, type DueTask } from '../src/task-view.ts';

// Local times, so the tests mean the same in any time zone.
const at = (h: number, m = 0, day = 23): Date => new Date(2026, 10, day, h, m);
const iso = (d: Date): string => d.toISOString();
const now = at(14, 0);
const t = (id: string, title: string, due: Date | undefined, over: Partial<DueTask> = {}): DueTask => ({ id, title, status: 'open', dueAt: due ? iso(due) : undefined, ...over });

test('a due time becomes a chip: overdue says how long ago, today says the time, tomorrow says so, later has the date', () => {
  assert.deepEqual(dueChip(t('1', 'a', at(13, 30)), now)!.kind, 'overdue');
  assert.equal(dueChip(t('1', 'a', at(13, 30)), now)!.label, 'Overdue · 30 min ago');
  assert.equal(dueChip(t('1', 'a', at(11, 0)), now)!.label, 'Overdue · 3 h ago');
  assert.equal(dueChip(t('1', 'a', at(9, 0, 21)), now)!.label, 'Overdue · 2 d ago');
  const today = dueChip(t('2', 'b', at(17, 30)), now)!;
  assert.equal(today.kind, 'today');
  assert.match(today.label, /5:30/);
  assert.match(dueChip(t('3', 'c', at(9, 0, 24)), now)!.label, /^Tomorrow 9:00/);
  const later = dueChip(t('4', 'd', at(9, 0, 28)), now)!;
  assert.deepEqual(later.kind, 'later');
  assert.match(later.label, /(Nov 28|28 Nov)/);
});

test('days are local calendar days: late tonight is today, just after midnight is tomorrow, even less than 24 hours away', () => {
  const lateNow = at(23, 30);
  assert.equal(dueChip(t('1', 'a', at(23, 45)), lateNow)!.kind, 'today');
  assert.equal(dueChip(t('2', 'b', at(0, 15, 24)), lateNow)!.kind, 'tomorrow', '45 minutes away but a different day');
});

test('no chip for a task with no due time, a bad one, or one that is already done; "due now" counts as overdue', () => {
  assert.equal(dueChip(t('1', 'a', undefined), now), undefined);
  assert.equal(dueChip({ id: '2', status: 'open', dueAt: 'not a date' }, now), undefined);
  assert.equal(dueChip(t('3', 'c', at(9, 0), { status: 'done' }), now), undefined);
  assert.equal(dueChip(t('4', 'd', now), now)!.kind, 'overdue');
});

test('the order: overdue first with the longest overdue at the top, then the soonest; a blocker beats an urgent one due at the same time, then high priority, then the title', () => {
  const list = [
    t('soon', 'Soon', at(17, 0)), t('later', 'Later', at(20, 0)), t('late', 'Late', at(9, 0)), t('later1', 'Later by a day', at(9, 0, 24)),
    t('older', 'Older', at(8, 0, 22)), t('nodue', 'No date', undefined),
    t('b', 'B same time', at(17, 0), { category: 'urgent' }), t('a', 'A same time', at(17, 0), { category: 'blocker' }),
    t('c', 'C same time', at(17, 0), { priority: 'high' }), t('d', 'Aardvark same time', at(17, 0)),
  ];
  assert.deepEqual(taskOrder(list, now).map((x) => x.id), ['older', 'late', 'a', 'b', 'c', 'd', 'soon', 'later', 'later1', 'nodue']);
  assert.deepEqual(list.map((x) => x.id).slice(0, 2), ['soon', 'later'], 'the input is not changed');
});

test('overdue tasks are counted', () => {
  assert.equal(overdueCount([t('1', 'a', at(9, 0)), t('2', 'b', at(17, 0)), t('3', 'c', at(8, 0), { status: 'done' })], now), 1);
  assert.equal(overdueCount([], now), 0);
});

test('among tasks due at the same time and of the same kind the newest comes first; Today lists drafts newest first, by the day they were found', () => {
  const same = at(17, 0);
  const ordered = taskOrder([t('old', 'Zeta old', same, { createdAt: iso(at(8, 0, 21)) }), t('new', 'Alpha new', same, { createdAt: iso(at(9, 0, 22)) })], now).map((x) => x.id);
  assert.deepEqual(ordered, ['new', 'old'], 'the newest first, not the alphabetical one');
  const drafts = [
    t('a', 'Sync with Sam', undefined, { createdAt: iso(at(14, 5, 22)) }),
    t('b', 'Reply to the sender', undefined, { createdAt: iso(at(7, 23)) }),
    t('c', 'Review and merge PR 806', undefined, { createdAt: iso(at(9, 32)) }),
    t('d', 'Blocker from yesterday', undefined, { createdAt: iso(at(10, 0, 22)), category: 'blocker' }),
    t('e', 'No fetch time', undefined),
  ];
  assert.deepEqual(draftOrder(drafts).map((x) => x.id), ['c', 'b', 'd', 'a', 'e'], 'today newest first, then yesterday (blocker first), then no fetch time last');
});
