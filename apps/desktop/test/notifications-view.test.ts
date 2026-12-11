import assert from 'node:assert/strict';
import { test } from 'node:test';
import { popupsToShow, type Notice } from '../src/notifications-view.ts';

const n = (id: string, over: Partial<Notice> = {}): Notice => ({ id, kind: 'task_due', title: id, silent: false, createdAt: 'now', ...over });

test('nothing pops on the first look, then only new, unread, non-silent notices pop, once', () => {
  const seen = new Set<string>();
  assert.deepEqual(popupsToShow([n('a'), n('b')], seen, true), [], 'opening the app does not replay old notices');
  assert.deepEqual(popupsToShow([n('a'), n('b')], seen, false), [], 'already seen');
  const next = [n('c'), n('d', { silent: true }), n('e', { readAt: 'x' }), n('a'), n('b')];
  assert.deepEqual(popupsToShow(next, seen, false).map((x) => x.id), ['c'], 'quiet-hours and already-read notices stay in the app');
  assert.deepEqual(popupsToShow(next, seen, false), [], 'never twice');
});

test('a burst shows at most three pop-ups, the rest wait in the app', () => {
  const seen = new Set<string>();
  popupsToShow([], seen, true);
  assert.equal(popupsToShow(['1', '2', '3', '4', '5'].map((i) => n(i)), seen, false).length, 3);
});
