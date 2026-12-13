import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doneForDay, doneMeta, doneTitle, reopenLabel, rowCap, type DoneTask } from '../src/today-done.ts';
import type { ToastData } from '../src/task-completion.ts';

const at = (d: string, h: number, m = 0): string => new Date(2026, 10, Number(d), h, m).toISOString();
const t = (id: string, day: string, h: number, extra: Partial<DoneTask> = {}): DoneTask => ({ id, title: `Task ${id}`, status: 'done', completedAt: at(day, h), ...extra });

test('the chosen day lists what was finished that local day, newest first, from any screen', () => {
  const tasks: DoneTask[] = [t('a', '27', 9), t('b', '27', 16), t('c', '26', 17), { id: 'd', title: 'Open', status: 'open' }];
  assert.deepEqual(doneForDay(tasks, [], new Date(2026, 10, 27), {}).map((e) => e.id), ['b', 'a']);
  assert.deepEqual(doneForDay(tasks, [], new Date(2026, 10, 26), {}).map((e) => e.id), ['c']);
  assert.deepEqual(doneForDay(tasks, [], new Date(2026, 10, 25), {}), []);
});

test('a repeating task ticked this session is a log entry on the day it was ticked, with its next date', () => {
  const log: ToastData[] = [{ id: 'r', title: 'Pay rent', how: 'done_by_me', recurring: true, wasDraft: false, nextDue: '2026-12-01T09:00:00.000Z' }];
  const e = doneForDay([], log, new Date(2026, 10, 27), { r: at('27', 15, 40) });
  assert.equal(e.length, 1);
  assert.equal(e[0]!.recurring, true);
  assert.equal(reopenLabel(e[0]!), 'Restore date');
  assert.deepEqual(doneForDay([], log, new Date(2026, 10, 26), { r: at('27', 15, 40) }), []);
});

test('a draft marked already done this session says it returns to the drafts', () => {
  const log: ToastData[] = [{ id: 'x', title: 'Send the deck', how: 'already_done', recurring: false, wasDraft: true }];
  const [e] = doneForDay([t('x', '27', 9, { completedHow: 'already_done' })], log, new Date(2026, 10, 27), {});
  assert.equal(e!.draft, true);
  assert.ok(doneMeta(e!).includes('Draft · returns to Drafts'));
  assert.equal(reopenLabel(e!), 'Reopen');
});

test('closed without doing it reads Closed, with how it ended', () => {
  const [e] = doneForDay([t('n', '27', 10, { completedHow: 'no_longer_needed' })], [], new Date(2026, 10, 27), {});
  const meta = doneMeta(e!);
  assert.match(meta[0]!, /^Closed /);
  assert.ok(meta.includes('No longer needed'));
});

test('the section title names the day', () => {
  const now = new Date(2026, 10, 27);
  assert.equal(doneTitle(now, now), 'Done today');
  assert.match(doneTitle(new Date(2026, 10, 26), now), /^Done .*26/);
});

test('the row cap keeps every overdue task visible and leaves room for the rest', () => {
  assert.equal(rowCap(0, 6), 6);
  assert.equal(rowCap(8, 6), 11);
  assert.equal(rowCap(2, 6), 6);
});
