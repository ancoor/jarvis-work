import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeKey, describeChange, diffCalendar, snapshotOf, type WatchedEvent } from '../src/calendar-changes.ts';

const NOW = new Date('2026-11-26T10:00:00Z');
const day = (n: number, h = 0) => new Date(NOW.getTime() + n * 86_400_000 + h * 3_600_000);
const ev = (id: string, startH: number, over: Partial<WatchedEvent> = {}): WatchedEvent => ({ id, title: `Event ${id}`, start: day(0, startH).toISOString(), end: day(0, startH + 1).toISOString(), allDay: false, attendees: 2, ...over });
const snap = (events: WatchedEvent[], at = NOW, truncated = false) => snapshotOf(at, new Date(at.getTime() + 14 * 86_400_000), events, truncated);

test('the first check only sets the baseline: nothing is announced', () => {
  assert.deepEqual(diffCalendar(undefined, snap([ev('a', 3)]), NOW), []);
});

test('no change, no notice', () => {
  const s = snap([ev('a', 3), ev('b', 5)]);
  assert.deepEqual(diffCalendar(s, snap([ev('a', 3), ev('b', 5)]), NOW), []);
});

test('a new event is announced', () => {
  const c = diffCalendar(snap([ev('a', 3)]), snap([ev('a', 3), ev('b', 5)]), NOW);
  assert.equal(c.length, 1);
  assert.deepEqual(c[0]!.kinds, ['added']);
  assert.equal(c[0]!.event.id, 'b');
});

test('a moved event is announced with what it was', () => {
  const c = diffCalendar(snap([ev('a', 3)]), snap([ev('a', 6)]), NOW);
  assert.equal(c.length, 1);
  assert.deepEqual(c[0]!.kinds, ['moved']);
  assert.equal(c[0]!.before?.start, day(0, 3).toISOString());
});

test('the same moment written with another offset is not a move', () => {
  const before = ev('a', 3, { start: '2026-11-26T13:00:00Z', end: '2026-11-26T14:00:00Z' });
  const after = ev('a', 3, { start: '2026-11-26T18:30:00+05:30', end: '2026-11-26T19:30:00+05:30' });
  assert.deepEqual(diffCalendar(snap([before]), snap([after]), NOW), []);
});

test('a rename, a new place and a changed guest list are each noticed, and together make one change', () => {
  const c = diffCalendar(snap([ev('a', 3)]), snap([ev('a', 3, { title: 'Design review', location: 'Room 4', attendees: 5 })]), NOW);
  assert.equal(c.length, 1);
  assert.deepEqual(c[0]!.kinds, ['renamed', 'place', 'guests']);
});

test('a cancelled event is announced', () => {
  const c = diffCalendar(snap([ev('a', 3), ev('b', 5)]), snap([ev('a', 3)]), NOW);
  assert.equal(c.length, 1);
  assert.deepEqual(c[0]!.kinds, ['cancelled']);
  assert.equal(c[0]!.event.id, 'b');
});

test('an event that simply ended is not "cancelled"', () => {
  const later = new Date(NOW.getTime() + 4 * 3_600_000);
  const c = diffCalendar(snap([ev('a', 1)]), snap([], later), later);
  assert.deepEqual(c, []);
});

test('a cut-off list never claims an event was cancelled', () => {
  const c = diffCalendar(snap([ev('a', 3), ev('b', 5)]), snap([ev('a', 3)], NOW, true), NOW);
  assert.deepEqual(c, []);
});

test('an event that only came into view as the window moved forward is not new', () => {
  const prev = snap([ev('a', 3)], NOW);
  const later = new Date(NOW.getTime() + 3_600_000);
  const farOut = ev('z', 0, { start: new Date(NOW.getTime() + 14.5 * 86_400_000).toISOString(), end: new Date(NOW.getTime() + 14.5 * 86_400_000 + 3_600_000).toISOString() });
  assert.deepEqual(diffCalendar(prev, snap([ev('a', 3), farOut], later), later), []);
});

test('changes to an event that already finished are ignored', () => {
  const later = new Date(NOW.getTime() + 5 * 3_600_000);
  assert.deepEqual(diffCalendar(snap([ev('a', 1)], NOW), snap([ev('a', 1, { title: 'Renamed' })], later), later), []);
});

test('the notice says what happened in plain words', () => {
  const moved = describeChange({ kinds: ['moved'], event: ev('a', 6, { title: 'Design review' }), before: ev('a', 3, { title: 'Design review' }) }, 'Work calendar', 'UTC');
  assert.match(moved.title, /^Moved: Design review$/);
  assert.match(moved.body, /Now .*; it was /);
  assert.match(moved.body, /Work calendar/);
  assert.match(describeChange({ kinds: ['cancelled'], event: ev('b', 5, { title: 'Standup' }) }, '', 'UTC').title, /^Cancelled: Standup$/);
  assert.match(describeChange({ kinds: ['added'], event: ev('c', 5, { title: 'Lunch', location: 'Cafe' }) }, '', 'UTC').body, /at Cafe/);
});

test('the same change has the same key every time, a different change a different one', () => {
  const a = { kinds: ['moved' as const], event: ev('a', 6), before: ev('a', 3) };
  assert.equal(changeKey('acc', a), changeKey('acc', { ...a }));
  assert.notEqual(changeKey('acc', a), changeKey('acc', { ...a, event: ev('a', 7) }));
});
