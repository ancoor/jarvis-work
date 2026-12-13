import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InboxScanner, extractionPrompt, isAttendingTitle, notATaskReason, parseDrafts, plain, quoteFromNotes, type InboxItem, type ScanDeps, type ScanState, type TaskDraft } from '../src/index.ts';

const NOT_TASKS = [
  'Join the meet',
  'join the meet: https://meet.google.com/abc-defg-hij',
  'Hey, can you hop on the call?',
  'Standup starting now, please join',
  "we're live, join us on zoom https://us02web.zoom.us/j/123456789",
  'Joining the call in 2 min',
  'call is on, come to the room',
  'Join the huddle? :phone:',
  'https://meet.google.com/abc-defg-hij',
  'Are you free for a quick call?',
  'free for a chat at 4?',
  'thanks!',
  '👍',
  'ok',
  'Sounds good.',
  '<@U123> ',
];
const MAYBE_TASKS = [
  'Please join the call and walk us through the migration plan',
  'Join the call and send the notes afterwards',
  'Can you review the PR before the standup?',
  'Can you send the Q3 report by Friday?',
  'Prepare the demo for the meeting tomorrow',
  'Please schedule a call with the vendor',
  'Are you free to review my PR?',
  'Can you fix the login bug before the call? https://meet.google.com/abc-defg-hij',
  'We need the invoice numbers reconciled today',
];

test('a ping to join a meeting, a bare link, an availability question, a greeting or a reaction is definitely not a task', () => {
  for (const text of NOT_TASKS) assert.ok(notATaskReason(text), `should be filtered: ${JSON.stringify(text)}`);
});

test('a calendar notification is not a task, by subject or by text', () => {
  assert.equal(notATaskReason('You are invited', 'Invitation: Weekly sync @ Mon 10am'), 'a calendar notification');
  assert.equal(notATaskReason('Accepted: Design review'), 'a calendar notification');
  assert.equal(notATaskReason('Invitation from Google Calendar'), 'a calendar notification');
});

test('anything that could be real work is left alone, even when it mentions a meeting or a link', () => {
  for (const text of MAYBE_TASKS) assert.equal(notATaskReason(text), undefined, `must not be filtered: ${JSON.stringify(text)}`);
  assert.equal(notATaskReason('Please join the call. ' + 'We will go through the numbers and the plan for the quarter in detail. '.repeat(5)), undefined, 'a long message is left to the model');
});

test('an urgent tone does not turn a meeting ping into a task', () => {
  assert.ok(notATaskReason('URGENT!!! join the meet now'));
  assert.ok(notATaskReason('ASAP join the call'));
});

test('what the words say is read without links, mentions, emoji or colon names', () => {
  assert.equal(plain('  <@U1> Join   the meet :wave: 👋 https://meet.google.com/x-y-z '), 'join the meet');
});

test('a drafted title that is only "go to a meeting" is recognised; real work around a meeting is not', () => {
  for (const t of ['Join the standup call', 'Attend the Q3 planning meeting', 'Hop on the huddle', 'Dial in to the all-hands']) assert.ok(isAttendingTitle(t), t);
  for (const t of ['Prepare slides for the meeting', 'Join the call and present the demo', 'Send notes after the standup', 'Review the call recording']) assert.ok(!isAttendingTitle(t), t);
});

const msg = (n: number, text: string, mentionsMe = true): InboxItem => ({ ref: `slack:C1:${n}.0`, conversation: '#eng', kind: 'channel', from: 'sam', text, ts: `${n}.0`, mentionsMe });

test('whatever the model says, a meeting-attendance draft or a draft for a plain ping never becomes a task', () => {
  const items = [msg(1, 'join the meet'), msg(2, 'Can you send the Q3 report by Friday?'), msg(3, 'Heads up, big meeting later. Can you take a look at the doc?')];
  const reply = JSON.stringify({ tasks: [
    { message: 'm1', title: 'Join the meet', category: 'urgent', certainty: 'sure' },
    { message: 'm2', title: 'Send the Q3 report', certainty: 'sure' },
    { message: 'm3', title: 'Attend the big meeting', certainty: 'sure' },
  ] });
  const d = parseDrafts(reply, items, '2026-11-22')!;
  assert.deepEqual(d.map((x) => x.title), ['Send the Q3 report']);
});

test('a doubtful task is kept for the owner to decide, marked "Maybe a task", and never ranked high on its own', () => {
  const items = [msg(1, 'We should probably look at the checkout flow at some point'), msg(2, 'Can you send the Q3 report by Friday?')];
  const reply = JSON.stringify({ tasks: [
    { message: 'm1', title: 'Look at the checkout flow', priority: 'high', certainty: 'unsure', why: 'A suggestion to the group.' },
    { message: 'm2', title: 'Send the Q3 report', priority: 'normal', certainty: 'sure', why: 'Asked by Friday.' },
  ] });
  const d = parseDrafts(reply, items, '2026-11-22')!;
  assert.deepEqual([d[0]!.priority, d[0]!.why], ['low', 'Maybe a task: A suggestion to the group.']);
  assert.deepEqual([d[1]!.priority, d[1]!.why], ['normal', 'Asked by Friday.']);
  const blocked = parseDrafts(JSON.stringify({ tasks: [{ message: 'm2', title: 'Send the Q3 report', category: 'blocker', certainty: 'unsure' }] }), items, '2026-11-22')!;
  assert.equal(blocked[0]!.priority, 'high', 'someone waiting on the owner still counts');
});

test('the prompt teaches the tone test: meeting pings and availability are not tasks, urgency does not change that, doubtful ones are marked unsure', () => {
  const p = extractionPrompt([msg(1, 'hi')], { today: '2026-11-22', weekday: 'Sunday', ownerName: '' });
  assert.match(p, /What is NOT a task/);
  assert.match(p, /join, attend or dial in to a meeting/);
  assert.match(p, /whether the owner is free or available/);
  assert.match(p, /a meeting ping marked urgent is still not a task/);
  assert.match(p, /"certainty": "unsure"/);
});

function deps(items: InboxItem[], over: Partial<ScanDeps> = {}) {
  const states = new Map<string, ScanState>();
  const d: ScanDeps = {
    accounts: async () => [{ id: 'a1', label: 'Work Slack', workspaceId: 'w1', app: 'slack' }],
    fetchNew: async () => ({ items, state: { since: {}, offset: 1 }, self: { id: 'U', name: 'me' }, conversationsChecked: 1, conversationsTotal: 1 }),
    draft: async () => '{"tasks":[]}',
    createDraft: async () => true,
    loadState: async (id) => states.get(id),
    saveState: async (id, s) => { states.set(id, s); },
    today: async () => ({ date: '2026-11-22', weekday: 'Sunday', ownerName: 'Me' }),
    ...over,
  };
  return { d, states };
}

test('a scan never sends a plain meeting ping to a model, and its log says why it was left out', async () => {
  const items = [msg(1, 'join the meet https://meet.google.com/abc-defg-hij'), msg(2, 'Can you send the Q3 report by Friday?'), msg(3, 'Are you free for a quick call?'), msg(4, 'thanks!')];
  const prompts: string[] = [];
  const created: TaskDraft[] = [];
  const { d, states } = deps(items, {
    draft: async (_u, _w, p) => { prompts.push(p); return JSON.stringify({ tasks: [{ message: 'm1', title: 'Send the Q3 report', certainty: 'sure' }] }); },
    createDraft: async (_u, _w, x) => { created.push(x); return true; },
  });
  const r = await new InboxScanner(d).run('u');
  assert.equal(prompts.length, 1);
  assert.ok(!prompts[0]!.includes('meet.google.com') && !prompts[0]!.includes('quick call') && !prompts[0]!.includes('thanks!'), 'the pings never reach the model');
  assert.ok(prompts[0]!.includes('Q3 report'));
  assert.equal(created.length, 1);
  assert.deepEqual(r.seen.filter((s) => s.outcome === 'not a task').map((s) => s.reason).sort(), ['a question about availability', 'an invitation or ping to join a meeting', 'only a greeting or an acknowledgement']);
  assert.equal(states.size, 1, 'the position is saved: these messages are settled, not retried');
});

test('when every new message is plainly not a task, no model is asked at all', async () => {
  let asked = 0;
  const { d, states } = deps([msg(1, 'join the meet'), msg(2, 'ok')], { draft: async () => { asked++; return '{"tasks":[]}'; } });
  const r = await new InboxScanner(d).run('u');
  assert.equal(asked, 0);
  assert.equal(r.problems.length, 0);
  assert.equal(states.size, 1);
});

test('an email is read as subject and body: calendar notices and meeting pings are filtered, a real request with a plain subject is not', () => {
  assert.equal(notATaskReason('Subject: Invitation: Weekly sync @ Mon 10am\nYou have been invited to the following event.'), 'a calendar notification');
  assert.equal(notATaskReason('Subject: Accepted: Design review\nSam accepted this invitation.'), 'a calendar notification');
  assert.ok(notATaskReason('Subject: Join us\nJoin the meet: https://meet.google.com/abc-defg-hij'));
  assert.equal(notATaskReason('Subject: Please review the contract\n'), undefined, 'a subject alone can be the whole request');
  assert.equal(notATaskReason('Subject: Q3 numbers\nCan you send me the Q3 numbers by Friday?'), undefined);
  assert.equal(notATaskReason('Subject: Re: notes\nthanks!'), 'only a greeting or an acknowledgement');
});

test('the quote in a draft\'s notes is found again, so an old draft made from a meeting ping can be recognised', () => {
  const notes = 'From sam in #eng (Slack):\n"join the meet https://meet.google.com/abc-defg-hij"\n\nWhy: she asked';
  assert.equal(quoteFromNotes(notes), 'join the meet https://meet.google.com/abc-defg-hij');
  assert.equal(quoteFromNotes('From sam in #eng (Slack):\n"Can you send the report?"'), 'Can you send the report?');
  assert.equal(quoteFromNotes('typed by hand'), '');
  assert.equal(quoteFromNotes(undefined), '');
  assert.ok(notATaskReason(quoteFromNotes(notes)));
  assert.equal(notATaskReason(quoteFromNotes('From sam in #eng (Slack):\n"Can you send the report?"')), undefined);
});

test('before a scan, older drafts that are clearly not tasks are tidied away; the count is reported and a failing tidy never stops the scan', async () => {
  const { d } = deps([]);
  let tidied = 0;
  const r = await new InboxScanner({ ...d, tidy: async () => { tidied++; return 3; } }).run('u');
  assert.equal(tidied, 1);
  assert.equal(r.tidied, 3);
  const bad = await new InboxScanner({ ...d, tidy: async () => { throw new Error('db down'); } }).run('u');
  assert.equal(bad.tidied, 0);
  assert.equal(bad.problems.length, 0);
});
