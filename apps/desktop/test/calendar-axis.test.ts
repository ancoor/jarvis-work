import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COLLAPSE_AT_MIN, GAP_PX, MIN_EVENT_PX, PX_PER_MIN, axisMarks, blockPx, bookedMinutes, buildAxis, dayProgress, dayStatus, eventState, gapLabel, liveFraction, meetingsLeft, minutesText, nextEvent, nowMark, toPx } from '../src/calendar-axis.ts';
import { dayBounds, hourMarks, layoutDay, splitDay, type CalEvent } from '../src/calendar-layout.ts';

const at = (h: number, m = 0, day = 23): Date => new Date(2026, 10, day, h, m);
const ev = (id: string, title: string, s: Date, e: Date, over: Partial<CalEvent> = {}): CalEvent => ({ id, title, start: s.toISOString(), end: e.toISOString(), allDay: false, attendees: 0, accountId: 'a', accountLabel: 'Work', ...over });
const { from, to } = dayBounds(at(12));
const dayMin = (to.getTime() - from.getTime()) / 60_000;
const placedOf = (events: CalEvent[]) => layoutDay(splitDay(events, from, to).timed, from, to);
const axisOf = (events: CalEvent[]) => buildAxis(placedOf(events), dayMin)!;
const kinds = (a: ReturnType<typeof axisOf>) => a.segments.map((s) => `${s.kind}:${s.startMin / 60}-${s.endMin / 60}`);

// The day from the owner's screenshot: 10-11, 18-19, and a 22:30 event with no length.
const screenshotDay = [ev('1', 'Dev Sync Up', at(10), at(11)), ev('2', 'ZOQO walkthrough', at(18), at(19)), ev('3', 'YC eng', at(22, 30), at(22, 30))];

test('only the hours with meetings are drawn, and the long empty stretches between them collapse to slim markers', () => {
  const a = axisOf(screenshotDay);
  assert.deepEqual(kinds(a), ['busy:10-11', 'gap:11-18', 'busy:18-19', 'gap:19-22', 'busy:22-23']);
  assert.equal(a.totalPx, 3 * 60 * PX_PER_MIN + 2 * GAP_PX, '3 hours drawn and two 28px markers: about 224px, not the 700px of a continuous grid');
  assert.ok(a.totalPx < 240);
});

test('no padding beyond the whole hour: a meeting at 10:00-11:00 shows exactly 10-11, and 9:30-10:15 shows 9-11', () => {
  assert.deepEqual(kinds(axisOf([ev('1', 'x', at(10), at(11))])), ['busy:10-11']);
  assert.deepEqual(kinds(axisOf([ev('1', 'x', at(9, 30), at(10, 15))])), ['busy:9-11']);
});

test('a gap shorter than two hours stays as drawn hours; two hours or more collapses (89, 90, 119 and 120 minutes of real gap)', () => {
  assert.equal(COLLAPSE_AT_MIN, 120);
  assert.deepEqual(kinds(axisOf([ev('1', 'a', at(9), at(10)), ev('2', 'b', at(11), at(12))])), ['busy:9-12'], 'a one hour gap is just an hour row');
  assert.deepEqual(kinds(axisOf([ev('1', 'a', at(9), at(10)), ev('2', 'b', at(11, 30), at(12))])), ['busy:9-12'], 'rounded to the hour the gap is 1 hour 30 minutes of drawn time');
  assert.deepEqual(kinds(axisOf([ev('1', 'a', at(9), at(10)), ev('2', 'b', at(12), at(13))])), ['busy:9-10', 'gap:10-12', 'busy:12-13'], 'two whole empty hours collapse');
  assert.deepEqual(kinds(axisOf([ev('1', 'a', at(9), at(9, 50)), ev('2', 'b', at(12, 10), at(13))])), ['busy:9-10', 'gap:10-12', 'busy:12-13']);
});

test('overlapping and touching meetings are one drawn stretch; an overlapping pair is never split by a gap', () => {
  assert.deepEqual(kinds(axisOf([ev('1', 'a', at(9, 30), at(10, 30)), ev('2', 'b', at(10), at(11)), ev('3', 'c', at(11), at(12))])), ['busy:9-12']);
});

test('a meeting with no length still gets a drawn hour; an event that began yesterday or ends tomorrow runs to the edge of the day with no marker there', () => {
  assert.deepEqual(kinds(axisOf([ev('1', 'point', at(10, 0), at(10, 0))])), ['busy:10-11']);
  const edge = axisOf([ev('n', 'Night', at(22, 0, 22), at(2, 0, 23)), ev('o', 'Overnight', at(23), at(1, 0, 24))]);
  assert.deepEqual(kinds(edge), ['busy:0-2', 'gap:2-23', 'busy:23-24']);
  assert.deepEqual(kinds(axisOf([ev('1', 'x', at(23, 30), at(23, 59))])), ['busy:23-24'], 'late in the day is capped at midnight');
});

test('an empty day has no axis; the whole-day option is one drawn stretch of every hour', () => {
  assert.equal(buildAxis([], dayMin), undefined);
  const full = buildAxis([], dayMin, { full: true })!;
  assert.deepEqual([full.segments.length, full.totalPx], [1, dayMin * PX_PER_MIN]);
});

test('a minute maps to a pixel in order and without jumps, including across the edges of a collapsed gap, and is clamped outside the axis', () => {
  const a = axisOf(screenshotDay);
  assert.equal(toPx(a, 10 * 60), 0);
  assert.equal(toPx(a, 10 * 60 + 30), 30 * PX_PER_MIN);
  assert.equal(toPx(a, 11 * 60), 60 * PX_PER_MIN, 'the end of the first stretch is where the marker starts');
  assert.equal(toPx(a, 14 * 60 + 30), 60 * PX_PER_MIN + GAP_PX / 2, 'the middle of the gap (14:30 of 11:00-18:00) is the middle of its marker');
  assert.ok(Math.abs(toPx(a, 14 * 60) - (60 * PX_PER_MIN + (3 / 7) * GAP_PX)) < 1e-9, 'inside the gap a minute is spread evenly across the marker');
  assert.equal(toPx(a, 18 * 60), 60 * PX_PER_MIN + GAP_PX, 'the marker ends where the next stretch starts');
  assert.equal(toPx(a, 5 * 60), 0, 'before the first hour');
  assert.equal(toPx(a, 23.5 * 60), a.totalPx, 'after the last hour');
  let prev = -1;
  for (let m = 0; m <= 1440; m += 5) { const px = toPx(a, m); assert.ok(px >= prev, `monotonic at ${m}`); prev = px; }
});

test('an event block is as tall as its real span, never smaller than a size that can be read and clicked', () => {
  const placed = placedOf(screenshotDay);
  const a = buildAxis(placed, dayMin)!;
  const [first, , third] = placed.slice().sort((x, y) => x.top - y.top);
  assert.equal(blockPx(a, first!.top, first!.top + 60), 60 * PX_PER_MIN);
  assert.equal(blockPx(a, third!.top, third!.top), MIN_EVENT_PX);
});

test('hour lines are drawn only inside drawn stretches: 10 am at the top, 6 pm after the first stretch and its marker, 10 pm after the next stretch and marker', () => {
  const a = axisOf(screenshotDay);
  const marks = axisMarks(a, hourMarks(from, to));
  assert.deepEqual(marks.map((m) => m.px), [0, 56 + GAP_PX, 56 + GAP_PX + 56 + GAP_PX]);
  assert.equal(marks.length, 3, 'none of the empty hours between meetings has a line');
});

test('inside a free gap the now line rides the upper or lower edge of the marker, clear of its text, and the label counts down', () => {
  const a = axisOf(screenshotDay);
  const early = nowMark(a, 12 * 60)!; // 11:00-18:00 gap, now is early in it
  const late = nowMark(a, 17 * 60)!;
  assert.deepEqual([early.px, late.px], [56 + 3, 56 + GAP_PX - 3]);
  const gaps = a.segments.filter((s) => s.kind === 'gap');
  assert.match(gapLabel(gaps[0]!, from, 14 * 60 + 18), /^Free until 6\D.* · 3 h 42 min left$/);
  assert.match(gapLabel(gaps[0]!, from, 9 * 60), /· 7 h$/, 'now outside the gap: the whole length');
  assert.match(gapLabel(gaps[1]!, from, 14 * 60), /· 3 h$/, 'now in a different gap: unchanged');
});

test('the hour label that would sit under the now pill is left out, the others stay', () => {
  const a = axisOf(screenshotDay);
  const all = axisMarks(a, hourMarks(from, to));
  assert.deepEqual(all.map((m) => m.px), [0, 84, 168]);
  assert.deepEqual(axisMarks(a, hourMarks(from, to), 59).map((m) => m.px), [0, 84, 168], 'a pill at 59 px is 25 px from the nearest label: nothing is hidden');
  assert.deepEqual(axisMarks(a, hourMarks(from, to), 80).map((m) => m.px), [0, 168], 'a pill at 80 px hides the label at 84 px');
});

test('now: a line inside a drawn hour, a line across the marker inside a collapsed gap, and no line before the first or after the last drawn hour', () => {
  const a = axisOf(screenshotDay);
  assert.deepEqual([nowMark(a, 10 * 60 + 30)!.px, nowMark(a, 10 * 60 + 30)!.inGap], [28, undefined]);
  const gap = nowMark(a, 14 * 60)!;
  assert.equal(gap.inGap!.kind, 'gap');
  assert.ok(gap.px > 56 && gap.px < 56 + GAP_PX);
  assert.equal(nowMark(a, 9 * 60), undefined);
  assert.equal(nowMark(a, 23 * 60 + 30), undefined);
  assert.ok(nowMark(a, 11 * 60), 'exactly on the boundary between a stretch and a gap still draws');
});

test('the free-time marker says when the empty stretch ends and how long it is', () => {
  const a = axisOf(screenshotDay);
  const gaps = a.segments.filter((s) => s.kind === 'gap');
  assert.match(gapLabel(gaps[0]!, from), /^Free until 6\D.* · 7 h$/, '11 am to 6 pm: until 6, seven hours');
  assert.match(gapLabel(gaps[1]!, from), /^Free until 10\D.* · 3 h$/);
  assert.ok(!/ – /.test(gapLabel(gaps[0]!, from)), 'no range, no dashes');
});

const dayOf = (events: CalEvent[]) => splitDay(events, from, to).timed;
const standard = () => dayOf([ev('1', 'Dev Sync Up', at(10), at(11)), ev('2', 'ZOQO walkthrough', at(18), at(19)), ev('3', 'Skipped', at(12), at(13), { response: 'declined' })]);

test('durations read plainly: minutes under an hour, whole hours, hours and minutes', () => {
  assert.deepEqual([minutesText(25), minutesText(60), minutesText(90), minutesText(230), minutesText(0)], ['25 min', '1 h', '1 h 30 min', '3 h 50 min', '1 min']);
});

test('booked time counts overlapping meetings once and ignores declined ones', () => {
  assert.equal(bookedMinutes(standard()), 120);
  assert.equal(bookedMinutes(dayOf([ev('1', 'a', at(9), at(10)), ev('2', 'b', at(9, 30), at(10, 30)), ev('3', 'c', at(10, 30), at(11))])), 120, '9:00 to 11:00 however they overlap');
  assert.equal(bookedMinutes([]), 0);
});

test('the status chip says what is next with how long until it, what is on now with how long is left, or that the day is done', () => {
  const day = standard();
  assert.deepEqual(dayStatus(day, at(9, 5)), { tone: 'next', text: 'Next: Dev Sync Up in 55 min', detail: '2 meetings · 2 h booked' });
  assert.equal(dayStatus(day, at(14)).text, 'Next: ZOQO walkthrough in 4 h');
  assert.equal(dayStatus(day, at(14, 10)).text, 'Next: ZOQO walkthrough in 3 h 50 min');
  assert.deepEqual([dayStatus(day, at(10, 20)).tone, dayStatus(day, at(10, 20)).text], ['now', 'Now: Dev Sync Up, 40 min left']);
  assert.deepEqual([dayStatus(day, at(20)).tone, dayStatus(day, at(20)).text], ['done', 'All done for today']);
});

test('on another day the chip is just the count and what is booked; with no meetings there is no status', () => {
  assert.deepEqual(dayStatus(standard(), undefined), { tone: 'plain', text: '2 meetings · 2 h booked', detail: '' });
  assert.equal(dayStatus(dayOf([ev('1', 'One', at(10), at(11))]), undefined).text, '1 meeting · 1 h booked');
  assert.equal(dayStatus([], at(9)).tone, 'none');
  assert.equal(dayStatus(dayOf([ev('1', 'No', at(10), at(11), { response: 'declined' })]), at(9)).tone, 'none');
});

test('each meeting is past, live or still to come, the next one to start is singled out, and progress runs from the first start to the last end', () => {
  const day = standard();
  const first = day[0]!;
  assert.deepEqual([eventState(first, at(9)), eventState(first, at(10, 30)), eventState(first, at(11))], ['future', 'live', 'past'], 'ending exactly now is over');
  assert.equal(nextEvent(day, at(9))!.id, '1');
  assert.equal(nextEvent(day, at(10, 30))!.id, '2', 'while one is live, the next is the one after it');
  assert.equal(nextEvent(day, at(20)), undefined);
  assert.equal(dayProgress(day, at(9)), 0);
  assert.equal(dayProgress(day, at(14, 30)), 0.5, 'half way between 10:00 and 19:00 is 14:30');
  assert.equal(dayProgress(day, at(23)), 1);
  assert.equal(dayProgress([], at(9)), undefined);
  assert.equal(liveFraction(first, at(10, 30)), 0.5);
  assert.equal(liveFraction(first, at(9)), 0);
});

test('meetings left counts the one on now and the ones still to come; finished, declined and zero-length ones do not count', () => {
  const day = dayOf([ev('1', 'Done', at(9), at(10)), ev('2', 'On now', at(10), at(11)), ev('3', 'Later', at(13), at(14)), ev('4', 'Declined', at(15), at(16), { response: 'declined' }), ev('5', 'Evening', at(18), at(19))]);
  assert.equal(meetingsLeft(day, at(10, 30)), 3, 'on now, later and evening');
  assert.equal(meetingsLeft(day, at(8)), 4);
  assert.equal(meetingsLeft(day, at(11)), 2, 'a meeting that ends exactly now is over');
  assert.equal(meetingsLeft(day, at(20)), 0);
  assert.equal(meetingsLeft([], at(9)), 0);
});
