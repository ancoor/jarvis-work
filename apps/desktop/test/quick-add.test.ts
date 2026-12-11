import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whenFromWords } from '../src/quick-add.ts';

// Thursday 26 Nov 2026, 10:00 local time.
const NOW = new Date(2026, 10, 26, 10, 0, 0);

test('plain text has no deadline', () => {
  assert.equal(whenFromWords('buy milk', NOW), undefined);
  assert.equal(whenFromWords('read chapter 3', NOW), undefined);
});

test('"tomorrow at 10" gives that moment and leaves the task in plain words', () => {
  const g = whenFromWords('Call the bank tomorrow at 10', NOW)!;
  assert.equal(g.rest, 'Call the bank');
  assert.equal(g.at.getDate(), 27);
  assert.equal(g.at.getHours(), 10);
  assert.match(g.label, /^tomorrow at 10:00$/);
});

test('a day with no time means nine in the morning', () => {
  const g = whenFromWords('pay rent on friday', NOW)!;
  assert.equal(g.rest, 'pay rent');
  assert.equal(g.at.getDay(), 5);
  assert.equal(g.at.getHours(), 9);
  assert.equal(g.at.getDate(), 27);
});

test('the same weekday means next week, not now', () => {
  const g = whenFromWords('team lunch next thursday', NOW)!;
  assert.equal(g.at.getDate(), 3);
});

test('a time alone is today if it is still ahead, otherwise tomorrow', () => {
  const ahead = whenFromWords('stand up and stretch at 3pm', NOW)!;
  assert.equal(ahead.at.getDate(), 26);
  assert.equal(ahead.at.getHours(), 15);
  const behind = whenFromWords('send the report at 9am', NOW)!;
  assert.equal(behind.at.getDate(), 27);
  assert.equal(behind.at.getHours(), 9);
});

test('"at 4" without am or pm reads as the afternoon, "at 8" as the morning', () => {
  assert.equal(whenFromWords('meet Sam tomorrow at 4', NOW)!.at.getHours(), 16);
  assert.equal(whenFromWords('gym tomorrow at 8', NOW)!.at.getHours(), 8);
  assert.equal(whenFromWords('lunch tomorrow at 12', NOW)!.at.getHours(), 12);
});

test('"in 2 hours" and "in 30 minutes"', () => {
  const g = whenFromWords('check the oven in 30 minutes', NOW)!;
  assert.equal(g.rest, 'check the oven');
  assert.equal(g.at.getTime(), NOW.getTime() + 30 * 60_000);
  assert.equal(whenFromWords('call back in 2 hours', NOW)!.at.getHours(), 12);
});

test('24-hour times work', () => {
  const g = whenFromWords('deploy tomorrow at 15:30', NOW)!;
  assert.equal(g.at.getHours(), 15);
  assert.equal(g.at.getMinutes(), 30);
});

test('a task that is only a date is not guessed (nothing would be left)', () => {
  assert.equal(whenFromWords('tomorrow', NOW), undefined);
});
