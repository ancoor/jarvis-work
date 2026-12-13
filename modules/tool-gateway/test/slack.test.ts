import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLACK_TOOLS, SlackHost, ToolGateway, verifySlackToken } from '../src/index.ts';
import type { IntegrationAccount } from '../src/index.ts';

const account: IntegrationAccount = { id: 's1', app: 'slack', label: 'Work', kind: 'work', enabled: true, status: 'connected' };
const tool = (id: string) => SLACK_TOOLS.find((t) => t.id === id)!;

function fakeSlack(seen: string[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    seen.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`);
    const json = (o: object) => new Response(JSON.stringify(o), { status: 200 });
    if (url.includes('users.conversations')) return json({ ok: true, channels: [
      { id: 'C0123456', name: 'general' }, { id: 'C0999999', name: 'secret', is_private: true },
      { id: 'D0000001', is_im: true, user: 'U2' }, { id: 'G0000001', is_mpim: true, name: 'mpdm-sam--ana--lee-1' },
    ] });
    if (url.includes('users.info')) return json({ ok: true, user: { real_name: url.includes('user=U2') ? 'Priya Shah' : 'Someone Else', profile: { display_name: url.includes('user=U2') ? 'priya' : '' } } });
    if (url.includes('conversations.history')) return json({ ok: true, messages: [{ user: 'U2', text: 'second', ts: '1700000100.0' }, { user: 'U1', text: 'first\nline', ts: '1700000000.0' }] });
    if (url.includes('chat.postMessage')) return json({ ok: true });
    if (url.includes('auth.test')) return json({ ok: true, team: 'Acme', user: 'sam' });
    return json({ ok: false, error: 'unknown_method' });
  }) as unknown as typeof fetch;
}
const host = (seen?: string[]) => new SlackHost({ token: async () => 'xoxp-test-token-123456', fetch: fakeSlack(seen) });

test('lists channels and reads one by name, oldest first', async () => {
  const seen: string[] = [];
  const h = host(seen);
  assert.match((await h.call(tool('slack.list_channels'), account, {})).content, /#general\n#secret \(private\)\nDM with priya\nGroup DM sam, ana, lee/);
  const r = await h.call(tool('slack.read_channel'), account, { channel: '#general' });
  assert.match(r.content, /Someone Else: first line\n.*priya: second/);
  assert.ok(seen.some((s) => s.includes('conversations.history') && s.includes('channel=C0123456')));
});

test('posting sends the message to the resolved channel; unknown channel and missing text are errors', async () => {
  const seen: string[] = [];
  const h = host(seen);
  assert.equal((await h.call(tool('slack.post_message'), account, { channel: 'general', text: 'hello' })).content, 'Posted to general.');
  assert.ok(seen.some((s) => s.startsWith('POST') && s.includes('chat.postMessage') && s.includes('"text":"hello"')));
  assert.equal((await h.call(tool('slack.post_message'), account, { channel: 'nope', text: 'x' })).isError, true);
  assert.equal((await h.call(tool('slack.post_message'), account, { channel: 'general', text: ' ' })).isError, true);
});

test('Slack errors come back with a plain hint', async () => {
  const f = (async () => new Response(JSON.stringify({ ok: false, error: 'missing_scope' }))) as unknown as typeof fetch;
  const r = await new SlackHost({ token: async () => 't', fetch: f }).call(tool('slack.list_channels'), account, {});
  assert.equal(r.isError, true);
  assert.match(r.content, /missing a permission/);
});

test('posting always needs approval through the gateway, and nothing is posted until approved', async () => {
  const seen: string[] = [];
  const g = new ToolGateway({ tools: SLACK_TOOLS, accounts: async () => [account], host: host(seen), audit: () => {}, approvalTtlMs: 60_000, rate: { capacity: 10, refillPerSecond: 1 } });
  const ws = { id: 'w', type: 'company' as const, localOnly: false };
  const r = await g.execute({ toolId: 'slack.post_message', workspace: ws, args: { channel: 'general', text: 'hi' }, untrustedSources: [] });
  assert.equal(r.kind, 'needs_approval');
  assert.ok(!seen.some((s) => s.includes('chat.postMessage')));
  const done = await g.resolveApproval((r as { approvalId: string }).approvalId, true);
  assert.equal(done.kind, 'ok');
  assert.ok(seen.some((s) => s.includes('chat.postMessage')));
});

test('verifySlackToken checks the format first, then asks Slack', async () => {
  await assert.rejects(verifySlackToken('hunter2'), /does not look like a Slack token/);
  assert.deepEqual(await verifySlackToken('xoxp-test-token-123456', fakeSlack()), { team: 'Acme', user: 'sam' });
  const bad = (async () => new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }))) as unknown as typeof fetch;
  await assert.rejects(verifySlackToken('xoxp-test-token-123456', bad), /rejected/);
});

test('a DM can be read by the person\'s name or its id, and the app says so when no such DM exists', async () => {
  const seen: string[] = [];
  const h = host(seen);
  const byName = await h.call(tool('slack.read_channel'), account, { channel: 'DM with priya' });
  assert.match(byName.content, /priya: second/);
  assert.ok(seen.some((x) => x.includes('conversations.history') && x.includes('channel=D0000001')));
  assert.match((await h.call(tool('slack.read_channel'), account, { channel: 'dm:priya' })).content, /second/);
  assert.equal((await h.call(tool('slack.read_channel'), account, { channel: 'D0000001' })).isError, undefined);
  assert.equal((await h.call(tool('slack.read_channel'), account, { channel: 'dm:nobody' })).isError, true);
});

function scanSlack(history: Record<string, object[]>, calls: string[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    const json = (o: object) => new Response(JSON.stringify(o), { status: 200 });
    if (url.includes('auth.test')) return json({ ok: true, user_id: 'UME', user: 'me' });
    if (url.includes('users.conversations')) return json({ ok: true, channels: [{ id: 'C0000001', name: 'eng' }, { id: 'C0000002', name: 'chatter' }, { id: 'D0000001', is_im: true, user: 'U2' }] });
    if (url.includes('users.info')) return json({ ok: true, user: { real_name: 'Priya Shah', profile: { display_name: 'priya' } } });
    if (url.includes('conversations.history')) {
      const ch = new URL(url).searchParams.get('channel')!;
      const oldest = Number(new URL(url).searchParams.get('oldest'));
      return json({ ok: true, messages: (history[ch] ?? []).filter((m) => Number((m as { ts: string }).ts) > oldest) });
    }
    void init;
    return json({ ok: false, error: 'unknown_method' });
  }) as unknown as typeof fetch;
}

test('recent() keeps DMs from others and channel @mentions of the owner, and drops bots, system messages, the owner\'s own and chatter', async () => {
  const history = {
    D0000001: [{ user: 'U2', text: 'Can you send me the Q3 report by Friday?', ts: '1700000200.0' }, { user: 'UME', text: 'sure', ts: '1700000210.0' }, { user: 'U2', subtype: 'channel_join', text: 'joined', ts: '1700000220.0' }],
    C0000001: [{ user: 'U3', text: 'hey <@UME> the deploy needs your sign-off', ts: '1700000300.0' }, { user: 'U3', text: 'lunch anyone?', ts: '1700000310.0' }, { bot_id: 'B1', text: 'build passed <@UME>', ts: '1700000320.0' }],
    C0000002: [{ user: 'U3', text: 'random chatter', ts: '1700000330.0' }],
  };
  const h = new SlackHost({ token: async () => 'xoxp-test-token-123456', fetch: scanSlack(history) });
  const r = await h.recent(account, { now: () => new Date(1700000400 * 1000) });
  assert.deepEqual(r.items.map((i) => [i.kind, i.from, i.text]), [
    ['channel', 'priya', 'hey @me the deploy needs your sign-off'],
    ['dm', 'priya', 'Can you send me the Q3 report by Friday?'],
  ]);
  assert.equal(r.items[1]!.ref, 'slack:D0000001:1700000200.0');
  assert.equal(r.items[1]!.conversation, 'DM with priya');
  assert.deepEqual([r.conversationsChecked, r.conversationsTotal, r.self], [3, 3, { id: 'UME', name: 'me' }]);
});

test('a second scan with the saved state returns only what is new, and the first look only reaches back a day', async () => {
  const now = 1_700_000_400;
  const history = { D0000001: [{ user: 'U2', text: 'ancient', ts: String(now - 3 * 86_400) }, { user: 'U2', text: 'recent', ts: String(now - 600) }] };
  const h = new SlackHost({ token: async () => 'xoxp-test-token-123456', fetch: scanSlack(history) });
  const first = await h.recent(account, { now: () => new Date(now * 1000) });
  assert.deepEqual(first.items.map((i) => i.text), ['recent'], 'a message from three days ago is not read on the first look');
  const again = await h.recent(account, { state: first.state, now: () => new Date(now * 1000) });
  assert.deepEqual(again.items, [], 'nothing is read twice');
  const withNew = scanSlack({ D0000001: [...history.D0000001, { user: 'U2', text: 'newer', ts: String(now + 60) }] });
  const h2 = new SlackHost({ token: async () => 'xoxp-test-token-123456', fetch: withNew });
  assert.deepEqual((await h2.recent(account, { state: first.state, now: () => new Date((now + 120) * 1000) })).items.map((i) => i.text), ['newer']);
});

test('when there are more conversations than one scan covers, it continues from where it stopped', async () => {
  const calls: string[] = [];
  const h = new SlackHost({ token: async () => 'xoxp-test-token-123456', fetch: scanSlack({}, calls) });
  const a = await h.recent(account, { maxConversations: 2 });
  assert.deepEqual([a.conversationsChecked, a.state.offset], [2, 2]);
  const b = await h.recent(account, { maxConversations: 2, state: a.state });
  assert.equal(b.state.offset, 1, 'wraps around: the third conversation, then the first');
  assert.equal(calls.filter((c) => c.includes('conversations.history')).length, 4);
});

test('a person mentioned inside a message is shown by name, never as a raw user id', async () => {
  const history = { D0000001: [{ user: 'U2', text: 'Please sync with <@U9ZZZZZ> and <@UME> on the migration', ts: '1700000300.0' }] };
  const calls: string[] = [];
  const h = new SlackHost({ token: async () => 'xoxp-test-token-123456', fetch: scanSlack(history, calls) });
  const r = await h.recent(account, { now: () => new Date(1700000400 * 1000) });
  assert.equal(r.items[0]!.text, 'Please sync with @priya and @me on the migration');
  assert.ok(calls.some((c) => c.includes('users.info') && c.includes('user=U9ZZZZZ')), 'the mentioned person was looked up');
});

test('when Slack will not give names, people are "someone" (never a raw id) and the scan says why', async () => {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  const f = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('auth.test')) return json({ ok: true, user_id: 'UME', user: 'me' });
    if (url.includes('users.conversations')) return json({ ok: true, channels: [{ id: 'D0000001', is_im: true, user: 'U0496JCHNUU' }] });
    if (url.includes('users.info')) return json({ ok: false, error: 'missing_scope' });
    if (url.includes('conversations.history')) return json({ ok: true, messages: [{ user: 'U0496JCHNUU', text: 'ask <@U9ZZZZZ> to help me test', ts: '1700000300.0' }] });
    return json({ ok: true });
  }) as typeof fetch;
  const h = new SlackHost({ token: async () => 'xoxp-test-token-123456', fetch: f });
  const r = await h.recent(account, { now: () => new Date(1700000400 * 1000) });
  const i = r.items[0]!;
  assert.equal(i.from, 'someone');
  assert.equal(i.conversation, 'DM with someone');
  assert.equal(i.text, 'ask @someone to help me test');
  assert.ok(!JSON.stringify(r.items).includes('U0496JCHNUU'.slice(0, 5)) || i.fromId === 'U0496JCHNUU', 'only fromId carries the id');
  assert.match(r.problems?.[0] ?? '', /missing a permission/);
});
