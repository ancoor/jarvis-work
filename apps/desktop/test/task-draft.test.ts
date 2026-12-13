import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftLine, draftSource, dueFor, shortcutOf, syncChip, toLocalInput } from '../src/task-draft.ts';
import type { SlackScanStatus } from '../src/api.ts';

test('draftSource reads who and where from the scanner note', () => {
  assert.deepEqual(draftSource({ notes: 'From Sam Lee in #data-eng (Slack):\n"hi"' }), { who: 'Sam Lee', where: '#data-eng', app: 'Slack' });
  assert.deepEqual(draftSource({ notes: 'From Priya Shah in Email: Release approval (Email):\n"x"' }), { who: 'Priya Shah', where: '', app: 'Email' });
});

test('draftSource falls back to the source reference when the note has no header', () => {
  assert.deepEqual(draftSource({ notes: 'typed by hand', sourceRef: 'slack:T1:C1:123' }), { who: '', where: '', app: 'Slack' });
  assert.deepEqual(draftSource({}), { who: '', where: '', app: '' });
});

test('date shortcuts: today early is 18:00, today late is 23:00, tomorrow 09:00, next week the coming Monday', () => {
  const morning = new Date(2026, 10, 27, 10, 0); // Friday
  assert.equal(toLocalInput(dueFor('today', morning)), '2026-11-27T18:00');
  assert.equal(toLocalInput(dueFor('today', new Date(2026, 10, 27, 19, 0))), '2026-11-27T23:00');
  assert.equal(toLocalInput(dueFor('tomorrow', morning)), '2026-11-28T09:00');
  assert.equal(toLocalInput(dueFor('next-week', morning)), '2026-11-30T09:00');
  assert.equal(toLocalInput(dueFor('next-week', new Date(2026, 10, 30, 8, 0))), '2026-12-07T09:00'); // Monday asks for the next Monday
  assert.equal(shortcutOf('2026-11-28T09:00', morning), 'tomorrow');
  assert.equal(shortcutOf('2026-11-28T10:00', morning), undefined);
});

const scan = (over: Partial<SlackScanStatus>): SlackScanStatus => ({ enabled: true, sources: { slack: true, gmail: false }, everyMinutes: 15, running: false, lastRun: { at: '2026-11-27T13:07:00', messages: 42, drafts: 3, problems: [] }, ...over });

test('the sync chip: ok, a problem always wins, off, busy', () => {
  assert.equal(syncChip(scan({}), false).tone, 'ok');
  assert.match(syncChip(scan({}), false).text, /^Slack synced .*3 new$/);
  const bad = syncChip(scan({ lastRun: { at: '2026-11-27T13:07:00', messages: 1, drafts: 0, problems: ['names'] } }), false);
  assert.equal(bad.tone, 'warn');
  assert.match(bad.text, /needs attention/);
  assert.equal(syncChip(scan({ enabled: false }), false).tone, 'off');
  assert.equal(syncChip(scan({}), true).tone, 'busy');
  assert.equal(syncChip(scan({ lastRun: null }), false).text, 'Slack · not scanned yet');
  assert.equal(syncChip(scan({}), false, 'No work account').tone, 'warn');
  assert.equal(syncChip(null, false).tone, 'off');
});

test('draftSource reads the message time from the note, or from a Slack source reference, as a real instant', () => {
  const fromNote = draftSource({ notes: 'From Priya Shah in Email: Release approval (Email at 2026-11-27T08:49:00.000Z):\n"x"' });
  assert.equal(fromNote.at?.toISOString(), '2026-11-27T08:49:00.000Z');
  assert.equal(fromNote.app, 'Email');
  const fromRef = draftSource({ notes: 'From Sam in #eng (Slack):\n"x"', sourceRef: 'slack:C1:1795000000.000100' });
  assert.equal(fromRef.at?.getTime(), 1795000000 * 1000);
  assert.equal(draftSource({ notes: 'typed', sourceRef: 'slack:D1:1.0' }).at, undefined); // 1970 is not a message time
  assert.equal(draftSource({ notes: 'From a in b (Slack at nonsense):\n"x"' }).at, undefined);
});

test('draftLine says where a draft came from in one sentence', () => {
  assert.equal(draftLine({ who: 'Abhishek Agarwal', where: '#yc-internal', app: 'Slack' }), 'In #yc-internal, Abhishek Agarwal mentioned you');
  assert.equal(draftLine({ who: 'Sam Lee', where: 'DM with Sam Lee', app: 'Slack' }), 'Sam Lee messaged you');
  assert.equal(draftLine({ who: 'Sam', where: 'Group DM a, b', app: 'Slack' }), 'In Group DM a, b, Sam wrote');
  assert.equal(draftLine({ who: 'Priya Shah', where: '', app: 'Email' }), 'Priya Shah emailed you');
  assert.equal(draftLine({ who: '', where: '', app: 'Slack' }), '');
});
