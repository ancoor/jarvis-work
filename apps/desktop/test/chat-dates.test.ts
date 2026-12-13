import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countLine, formatStarted, formatWhen, messagesLine } from '../src/chat/dates.ts';

const now = new Date(2026, 11, 10, 15, 0); // Thu 10 Dec 2026, 15:00 local
const at = (y: number, m: number, d: number, h: number, mi: number) => new Date(y, m, d, h, mi).toISOString();

describe('formatWhen', () => {
  it('says Today and Yesterday with a 24 h clock', () => {
    assert.equal(formatWhen(at(2026, 11, 10, 14, 5), now), 'Today, 14:05');
    assert.equal(formatWhen(at(2026, 11, 9, 9, 3), now), 'Yesterday, 09:03');
  });
  it('names the day this year and adds the year before that', () => {
    assert.equal(formatWhen(at(2026, 11, 8, 14, 5), now), 'Tue 8 Dec, 14:05');
    assert.equal(formatWhen(at(2025, 11, 9, 14, 5), now), '9 Dec 2025, 14:05');
  });
  it('treats yesterday across a month and year boundary', () => {
    assert.equal(formatWhen(at(2026, 11, 31, 23, 59), new Date(2027, 0, 1, 8, 0)), 'Yesterday, 23:59');
  });
  it('is empty for a date it cannot read', () => assert.equal(formatWhen('nope', now), ''));
});

describe('formatStarted', () => {
  it('always carries the year', () => assert.equal(formatStarted(at(2026, 11, 9, 14, 5)), 'Wed 9 Dec 2026, 14:05'));
  it('is empty for a date it cannot read', () => assert.equal(formatStarted(''), ''));
});

describe('countLine', () => {
  it('is singular and plural aware', () => {
    assert.equal(countLine(1, 1), '1 part, 1 message');
    assert.equal(countLine(1, 12), '1 part, 12 messages');
    assert.equal(countLine(3, 142), '3 parts, 142 messages');
  });
  it('groups thousands', () => assert.equal(countLine(12, 1420), '12 parts, 1,420 messages'));
});

describe('messagesLine', () => it('is singular and plural aware with thousands', () => { assert.equal(messagesLine(1), '1 message'); assert.equal(messagesLine(1420), '1,420 messages'); }));
