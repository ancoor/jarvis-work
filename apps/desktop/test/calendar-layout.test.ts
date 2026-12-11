import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MIN_BLOCK, conflictIds, dayBounds, findConflicts, hourMarks, initialScrollMinutes, layoutDay, nowOffset, rangeText, splitDay, type CalEvent } from '../src/calendar-layout.ts';

// Local dates throughout, so the tests mean the same in any time zone.
const at = (h: number, m = 0, day = 23): Date => new Date(2026, 10, day, h, m);
const ev = (id: string, title: string, s: Date, e: Date, over: Partial<CalEvent> = {}): CalEvent => ({ id, title, start: s.toISOString(), end: e.toISOString(), allDay: false, attendees: 0, accountId: 'a', accountLabel: 'Work', ...over });
const { from, to } = dayBounds(at(12));
const place = (events: CalEvent[]) => layoutDay(splitDay(events, from, to).timed, from, to);
const by = (placed: ReturnType<typeof place>, id: string) => placed.find((p) => p.ev.id === id)!;

test('a day is local midnight to the next midnight, and a lone event sits at its time at full width', () => {
  assert.deepEqual([from.getHours(), to.getDate()], [0, 24]);
  const p = place([ev('1', 'Lunch', at(12, 30), at(13, 30))]);
  assert.deepEqual([p[0]!.top, p[0]!.height, p[0]!.col, p[0]!.cols, p[0]!.span], [750, 60, 0, 1, 1]);
});

test('events that overlap share the width side by side, so none is hidden behind another', () => {
  const p = place([ev('a', 'Standup', at(9, 30), at(10, 30)), ev('b', 'Design review', at(10), at(11)), ev('c', 'One to one', at(10, 15), at(10, 45))]);
  assert.deepEqual(p.map((x) => [x.ev.id, x.col, x.cols]), [['a', 0, 3], ['b', 1, 3], ['c', 2, 3]]);
  assert.ok(new Set(p.map((x) => x.col)).size === 3, 'three different columns');
});

test('back-to-back events do not overlap, and a later event reuses the column that has become free', () => {
  const p = place([ev('a', 'First', at(9), at(10)), ev('b', 'Second', at(10), at(11)), ev('c', 'Overlaps second', at(10, 30), at(11, 30))]);
  assert.deepEqual([by(p, 'a').cols, by(p, 'a').col], [1, 0], 'the first is alone');
  assert.deepEqual([by(p, 'b').col, by(p, 'c').col, by(p, 'b').cols], [0, 1, 2]);
});

test('an event takes the free columns beside it, as in Google Calendar', () => {
  // a is long, b and c are short and side by side next to it; a does not need to share with them after they end, but b can widen into the free column
  const p = place([ev('a', 'All morning', at(9), at(12)), ev('b', 'Short', at(9), at(10)), ev('c', 'Later short', at(10), at(11))]);
  assert.deepEqual([by(p, 'a').col, by(p, 'a').span], [0, 1]);
  assert.deepEqual([by(p, 'b').col, by(p, 'c').col], [1, 1], 'the two short ones use the same second column one after the other');
  const wide = place([ev('x', 'Wide', at(9), at(10)), ev('y', 'Left', at(9, 30), at(10, 30)), ev('z', 'Far', at(9, 30), at(10, 30)), ev('w', 'Right of x only', at(11), at(12))]);
  assert.equal(by(wide, 'w').cols, 1, 'a separate cluster does not inherit its neighbours\' columns');
});

test('a very short event is still tall enough to read, and counts as taking that room when deciding who it collides with', () => {
  const p = place([ev('a', 'Quick call', at(10), at(10, 5)), ev('b', 'Next thing', at(10, 10), at(11))]);
  assert.equal(by(p, 'a').height, MIN_BLOCK);
  assert.notEqual(by(p, 'a').col, by(p, 'b').col, 'on screen they would touch, so they sit in different columns');
});

test('events outside the day are left out, one that crosses midnight is cut at the edge and says so, and all-day events go in their own strip', () => {
  const split = splitDay([
    ev('y', 'Yesterday', at(9, 0, 22), at(10, 0, 22)),
    ev('t', 'Tomorrow', at(9, 0, 24), at(10, 0, 24)),
    ev('n', 'Night shift', at(22, 0, 22), at(2, 0, 23)),
    ev('o', 'Overnight out', at(23), at(1, 0, 24)),
    ev('d', 'Conference', new Date(2026, 10, 22), new Date(2026, 10, 25), { allDay: true, start: '2026-11-22', end: '2026-11-25' }),
    ev('h', 'Holiday elsewhere', new Date(2026, 10, 24), new Date(2026, 10, 25), { allDay: true, start: '2026-11-24', end: '2026-11-25' }),
  ], from, to);
  assert.deepEqual(split.timed.map((e) => e.id), ['n', 'o']);
  assert.deepEqual(split.allDay.map((e) => e.id), ['d'], 'a multi-day all-day event shows on each day it covers, and not on the day after it ends');
  const p = layoutDay(split.timed, from, to);
  assert.deepEqual([by(p, 'n').top, by(p, 'n').height, by(p, 'n').continuesBefore], [0, 120, true]);
  assert.deepEqual([by(p, 'o').top, by(p, 'o').height, by(p, 'o').continuesAfter], [1380, 60, true]);
});

test('conflicts are groups of events that really overlap; back-to-back, declined and all-day events are not conflicts', () => {
  const timed = splitDay([
    ev('a', 'Standup', at(9, 30), at(10, 30)), ev('b', 'Design review', at(10), at(11)), ev('c', 'Lunch', at(12), at(13)),
    ev('d', 'Back to back', at(13), at(14)), ev('e', 'Declined overlap', at(12, 30), at(13, 30), { response: 'declined' }),
    ev('f', 'Quick', at(15), at(15, 30)), ev('g', 'Quick too', at(15, 15), at(16)),
  ], from, to).timed;
  const conflicts = findConflicts(timed);
  assert.deepEqual(conflicts.map((c) => c.events.map((e) => e.id)), [['a', 'b'], ['f', 'g']]);
  assert.deepEqual([conflicts[0]!.from.getHours() * 60 + conflicts[0]!.from.getMinutes(), conflicts[0]!.to.getHours()], [570, 11]);
  assert.deepEqual([...conflictIds(conflicts)].sort(), ['a/a', 'a/b', 'a/f', 'a/g']);
  assert.deepEqual(findConflicts([]), []);
});

test('the same id on two different calendars is two different events', () => {
  const ids = conflictIds(findConflicts(splitDay([ev('x', 'Work meeting', at(9), at(10)), ev('x', 'Home thing', at(9, 30), at(10, 30), { accountId: 'b' })], from, to).timed));
  assert.deepEqual([...ids].sort(), ['a/x', 'b/x']);
});

test('hour labels run down the day, and now is a position only when it falls inside the day', () => {
  const marks = hourMarks(from, to);
  assert.deepEqual([marks.length, marks[0]!.top, marks[13]!.top], [24, 0, 780]);
  assert.equal(nowOffset(at(14, 30), from, to), 870);
  assert.equal(nowOffset(at(14, 30, 24), from, to), undefined);
  assert.equal(nowOffset(at(0), from, to), 0);
});

test('the view starts an hour before now (or before the first event if that is earlier), and at the working day on an empty day', () => {
  const p = place([ev('a', 'Early', at(8), at(9)), ev('b', 'Late', at(16), at(17))]);
  assert.equal(initialScrollMinutes(p, at(14), from, to), 420, 'first event 8:00, now 14:00: start at 7:00');
  assert.equal(initialScrollMinutes(p, at(7, 20, 24), from, to), 420, 'looking at another day: an hour before the first event');
  assert.equal(initialScrollMinutes([], at(7, 20, 24), from, to), 420, 'empty day: 8:00 working day, an hour above it');
  assert.equal(initialScrollMinutes([], at(0, 30), from, to), 0, 'never negative');
});

test('time ranges read plainly, including all-day and overnight', () => {
  const ranges = (e: CalEvent) => rangeText(splitDay([e], from, to).timed[0] ?? splitDay([e], from, to).allDay[0]!);
  assert.match(ranges(ev('1', 'x', at(9), at(10, 30))), /9:00.*–.*10:30/);
  assert.equal(ranges(ev('2', 'x', new Date(2026, 10, 23), new Date(2026, 10, 24), { allDay: true, start: '2026-11-23', end: '2026-11-24' })), 'All day');
  assert.equal(ranges(ev('3', 'x', new Date(2026, 10, 22), new Date(2026, 10, 25), { allDay: true, start: '2026-11-22', end: '2026-11-25' })), 'All day, 3 days');
  assert.match(ranges(ev('4', 'x', at(23), at(1, 0, 24))), /(Nov 23|23 Nov).*(Nov 24|24 Nov)/, 'both dates appear, in whatever order the locale writes them');
});
