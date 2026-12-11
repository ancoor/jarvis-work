/**
 * Chat continuity routes (docs/design/CHAT-CONTINUITY.md) with the real router/adapter/routes and an in-memory store: resume,
 * workspace history paging across segments and separate chats, the handoff at the threshold, the digest fallback, the private flag.
 * The 4096-token local model makes the threshold reachable with short messages.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { ProviderConnection } from '@jarvis/contracts';
import { OpenAiCompatibleAdapter, Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
let store: MemoryStore;
let server: Server;
let base: string;
let summaryMode: 'ok' | 'fail' | 'empty' = 'ok';
const sent: { system: string; messages: { role: string; content: string }[]; summary: boolean }[] = [];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sse = (lines: string[]) => new Response(lines.map((d) => `data: ${d}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const fakeModel: typeof fetch = async (input, init) => {
  const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (u.pathname === '/v1/models') return json({ data: [{ id: 'local-chat' }] });
  const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[]; stream?: boolean };
  const system = body.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const summary = system.startsWith('You write a handoff summary');
  sent.push({ system, messages: body.messages.filter((m) => m.role !== 'system'), summary });
  if (summary) {
    if (summaryMode === 'fail') return json({ error: { message: 'boom' } }, 500);
    return json({ id: 's', model: 'local-chat', choices: [{ index: 0, message: { role: 'assistant', content: summaryMode === 'empty' ? '' : 'MODEL SUMMARY: they are planning a trip.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  }
  return sse(['{"id":"c","model":"local-chat","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}', '{"id":"c","model":"local-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}', '[DONE]']);
};

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
type Ev = { event: string; data: any };
async function send(conv: string, text: string): Promise<Ev[]> {
  const res = await fetch(`${base}/api/v1/conversations/${conv}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  return (await res.text()).split('\n\n').filter(Boolean).map((b) => ({ event: /^event: (.*)$/m.exec(b)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(b)![1]!) }));
}
const filler = (i: number) => `message ${i}: ${'lorem ipsum '.repeat(33)}`; // about 100 tokens

before(async () => {
  store = new MemoryStore();
  const adapterFor = (_c: ProviderConnection) => new OpenAiCompatibleAdapter({ providerId: 'llamacpp', baseUrl: 'http://127.0.0.1:8080/v1/', fetch: fakeModel });
  const router = new Router({ adapterFor: async (c) => adapterFor(c), recorder: { record: () => {} }, sleep: async () => {} });
  const services: Services = { store, router, adapters: { create: (c) => adapterFor(c) }, environment: { online: false, voiceReady: false } };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
  const r = await api('POST', '/api/v1/providers/connections', { providerId: 'llamacpp', label: 'local', connectionType: 'local_endpoint', locality: 'local_machine', billing: 'self_hosted' });
  await store.replaceModels('', r.body.id, [{ modelId: 'local-chat', capabilities: ['text', 'streaming'], contextWindow: 4096 }]);
  await api('PATCH', '/api/v1/ai/settings', { globalMode: 'local' });
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { sent.length = 0; summaryMode = 'ok'; });

let wsN = 0;
const newWorkspace = async () => {
  await api('POST', '/api/v1/workspaces', { name: `W${++wsN}`, type: 'personal' });
  return (await api('GET', '/api/v1/workspaces')).body.at(-1).id as string;
};
/** Send until a handoff happens (or give up); returns the conversation id the chat ended in and the events of the handoff send. */
async function fillUntilHandoff(conv: string, max = 60) {
  for (let i = 1; i <= max; i++) {
    const ev = await send(conv, filler(i));
    const h = ev.find((e) => e.event === 'handoff');
    if (h) return { conv: h.data.conversationId as string, events: ev, sentCount: i };
  }
  throw new Error('no handoff happened');
}

describe('resume: chat/current', () => {
  it('has no conversation in an empty workspace, and 404 for an unknown workspace', async () => {
    const ws = await newWorkspace();
    const r = await api('GET', `/api/v1/workspaces/${ws}/chat/current`);
    assert.deepEqual(r.body, { conversationId: null, startedAt: null, segmentStartedAt: null, origin: null, segments: 0, messages: 0, privateChat: false, workspaceStartedAt: null });
    assert.equal((await api('GET', '/api/v1/workspaces/00000000-0000-4000-8000-000000000000/chat/current')).status, 404);
  });

  it('resumes the newest chat until New chat starts another', async () => {
    const ws = await newWorkspace();
    const c1 = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    await send(c1, 'hello');
    const cur = (await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body;
    assert.equal(cur.conversationId, c1);
    assert.equal(cur.origin, 'fresh');
    assert.equal(cur.segments, 1);
    assert.equal(cur.messages, 2);
    assert.equal(cur.handoff, undefined);
    assert.ok(cur.startedAt && cur.workspaceStartedAt);
    // New chat creates a row but nothing resumes it until its first message.
    const c2 = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, c1);
    await send(c2, 'a new topic');
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, c2);
  });

  it('a short chat never hands off', async () => {
    const ws = await newWorkspace();
    const c = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    for (let i = 0; i < 5; i++) assert.ok(!(await send(c, `hi ${i}`)).some((e) => e.event === 'handoff' || e.event === 'handoff_started'));
  });
});

describe('handoff at the threshold', () => {
  it('announces, summarizes with the model, switches segment, stores the user message after the marker and carries the tail', async () => {
    const ws = await newWorkspace();
    const c1 = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    const { conv: c2, events, sentCount } = await fillUntilHandoff(c1);
    assert.ok(sentCount > 5, `handoff only after a long chat (${sentCount} sends)`);
    assert.notEqual(c2, c1);
    const names = events.map((e) => e.event);
    assert.deepEqual(names.slice(0, 2), ['handoff_started', 'handoff']);
    assert.ok(names.includes('delta') && names.includes('done'), 'the reply still streams');
    const h = events[1]!.data;
    assert.equal(h.reason, 'context_full');
    assert.match(h.summary, /^MODEL SUMMARY/);
    assert.ok(!Number.isNaN(Date.parse(h.at)));

    // The summary was asked for as a summary and the answer was written with the summary and the carried tail.
    assert.equal(sent.filter((x) => x.summary).length, 1);
    const answer = sent.filter((x) => !x.summary).at(-1)!;
    assert.match(answer.system, /Summary of the earlier conversation:\nMODEL SUMMARY/);
    assert.equal(answer.messages.length, 5, 'four carried messages and the new one');
    assert.ok(String(answer.messages.at(-1)!.content).startsWith(`message ${sentCount}:`));

    // New segment rows: marker first, then the user message, then the answer.
    const rows = await store.messages('', c2);
    assert.deepEqual(rows.map((m) => m.kind ?? m.role), ['handoff', 'user', 'assistant']);
    assert.equal(rows[0]!.meta!['summary'], h.summary);
    assert.equal(rows[0]!.createdAt, h.at);
    assert.ok(!(await store.messages('', c1)).some((m) => (m.content[0] as { text: string }).text === filler(sentCount)), 'the triggering message is not in the old segment');

    const cur = (await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body;
    assert.equal(cur.conversationId, c2);
    assert.equal(cur.origin, 'handoff');
    assert.equal(cur.segments, 2);
    assert.equal(cur.messages, 2 * sentCount);
    assert.equal(cur.handoff.summary, h.summary);
    assert.equal(cur.handoff.reason, 'context_full');
    assert.equal(cur.handoff.at, h.at);
    assert.ok(cur.startedAt < cur.segmentStartedAt || cur.startedAt === cur.segmentStartedAt);

    // The chat carries on in the new segment without a second handoff.
    const more = await send(c2, 'and one more');
    assert.ok(!more.some((e) => e.event === 'handoff'));
    assert.equal(sent.filter((x) => !x.summary).at(-1)!.messages.length, 7);
  });

  for (const mode of ['fail', 'empty'] as const) {
    it(`summary ${mode}: a deterministic digest is stored and the reply still streams`, async () => {
      const ws = await newWorkspace();
      const c1 = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
      summaryMode = mode;
      const { conv: c2, events } = await fillUntilHandoff(c1);
      const h = events.find((e) => e.event === 'handoff')!.data;
      assert.match(h.summary, /^\(Automatic digest/);
      assert.match(h.summary, /It began with:\nUser: message 1:/);
      assert.ok(events.some((e) => e.event === 'done'));
      assert.ok(!events.some((e) => e.event === 'error'));
      assert.equal((await store.messages('', c2))[0]!.meta!['summary'], h.summary);
    });
  }

  it('a private chat keeps its flag across the handoff', async () => {
    const ws = await newWorkspace();
    const c1 = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    await store.setConversationLocalOnly('', c1, true);
    const { conv: c2 } = await fillUntilHandoff(c1);
    assert.equal(await store.conversationLocalOnly('', c2), true);
    const cur = (await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body;
    assert.equal(cur.privateChat, true);
    assert.equal((await api('GET', `/api/v1/conversations/${c2}/history`)).body.conversations[c2].privateChat, true);
  });
});

describe('history of one chat (its chain only)', () => {
  it('pages backwards across segments: right order, no duplicates, no gaps, other chats never appear', async () => {
    const ws = await newWorkspace();
    const other = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    await send(other, 'an older, separate chat');
    const c1 = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    const { conv: c2 } = await fillUntilHandoff(c1);
    await send(c2, 'after the handoff');

    const expected = [c1, c2].flatMap((c) => store.convs.get(c)!.messages.map((m) => ({ id: m.id, conversationId: c })));
    assert.ok(expected.length > 20);
    // Any segment id of the chain works; both give the chain up to it, the newest one gives everything.
    const ids: string[] = [];
    const seen: Record<string, any> = {};
    let before = '';
    let pages = 0;
    let startedAt: string | null = 'unset';
    for (;;) {
      const r = await api('GET', `/api/v1/conversations/${c2}/history?limit=7${before}`);
      assert.equal(r.status, 200);
      assert.ok(r.body.items.length <= 7);
      ids.unshift(...r.body.items.map((m: any) => m.id));
      for (const m of r.body.items) assert.ok(r.body.conversations[m.conversationId], 'every item has its segment described');
      Object.assign(seen, r.body.conversations);
      pages++;
      if (!r.body.nextBefore) { startedAt = r.body.chatStartedAt; break; }
      assert.equal(r.body.chatStartedAt, null);
      before = `&before=${r.body.nextBefore}`;
    }
    assert.ok(pages >= 3);
    assert.deepEqual(ids, expected.map((e) => e.id), 'oldest first overall, every row once, nothing from the other chat');
    assert.equal(seen[c1].origin, 'fresh');
    assert.equal(seen[c2].origin, 'handoff');
    assert.equal(seen[c1].privateChat, false);
    assert.equal(startedAt, store.convs.get(c1)!.createdAt);
    const old = (await api('GET', `/api/v1/conversations/${c1}/history?limit=100`)).body;
    assert.ok(old.items.every((m: any) => m.conversationId === c1), 'the older segment alone ends at its own end');
    const one = (await api('GET', `/api/v1/conversations/${c2}/history`)).body;
    assert.equal(one.items.length, 30, 'default page is 30');
    assert.equal(one.items.at(-1).id, expected.at(-1)!.id);
  });

  it('refuses bad input and unknown chats', async () => {
    const ws = await newWorkspace();
    const c = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    assert.deepEqual((await api('GET', `/api/v1/conversations/${c}/history`)).body, { items: [], conversations: {}, nextBefore: null, chatStartedAt: store.convs.get(c)!.createdAt });
    assert.equal((await api('GET', `/api/v1/conversations/${c}/history?before=garbage`)).status, 400);
    assert.equal((await api('GET', `/api/v1/conversations/${c}/history?limit=0`)).status, 400);
    assert.equal((await api('GET', '/api/v1/conversations/00000000-0000-4000-8000-000000000000/history')).status, 404);
  });
});

describe('chat list and open', () => {
  it('lists one row per chat, newest activity first, paged, with plain short title and preview; reopening makes a chat resume', async () => {
    const ws = await newWorkspace();
    const a = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    await send(a, '**Plan** my <b>Japan</b> trip, see [this page](http://x.test) please');
    const b = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    await send(b, 'x'.repeat(300));
    await api('POST', '/api/v1/conversations', { workspaceId: ws }); // New chat never used: not listed
    const c1 = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    const { conv: c2 } = await fillUntilHandoff(c1);

    const list = (await api('GET', `/api/v1/workspaces/${ws}/chats`)).body;
    assert.deepEqual(list.items.map((x: any) => x.id), [c2, b, a], 'a handed-off chat is one row, identified by its newest segment');
    assert.equal(list.nextBefore, null);
    const [chain, big, small] = list.items;
    assert.equal(chain.parts, 2);
    assert.match(chain.title, /^message 1: lorem/);
    assert.ok(chain.title.length <= 80 && chain.preview.length <= 100);
    assert.equal(chain.messages, (await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.messages);
    assert.equal(small.title, 'Plan my Japan trip, see this page please');
    assert.equal(small.parts, 1);
    assert.equal(small.messages, 2);
    assert.equal(small.preview, 'ok');
    assert.equal(small.privateChat, false);
    assert.ok(small.startedAt <= small.lastActivityAt);
    assert.equal(big.title.length, 80);
    assert.ok(big.title.endsWith('…'));

    const p1 = (await api('GET', `/api/v1/workspaces/${ws}/chats?limit=2`)).body;
    assert.deepEqual(p1.items.map((x: any) => x.id), [c2, b]);
    const p2 = (await api('GET', `/api/v1/workspaces/${ws}/chats?limit=2&before=${p1.nextBefore}`)).body;
    assert.deepEqual(p2.items.map((x: any) => x.id), [a]);
    assert.equal(p2.nextBefore, null);

    // Opening the oldest chat makes it the one that resumes; any segment id resolves to the head.
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, c2);
    const opened = await api('POST', `/api/v1/conversations/${a}/open`);
    assert.deepEqual(opened.body, { id: a, workspaceId: ws });
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, a);
    assert.deepEqual((await api('GET', `/api/v1/workspaces/${ws}/chats`)).body.items.map((x: any) => x.id), [a, c2, b]);
    assert.equal((await api('POST', `/api/v1/conversations/${c1}/open`)).body.id, c2, 'the first segment resolves to the chain head');
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, c2);
    // A message in an older chat makes it the newest again.
    await send(b, 'back to this one');
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, b);
    assert.equal((await api('POST', '/api/v1/conversations/00000000-0000-4000-8000-000000000000/open')).status, 404);
    assert.equal((await api('GET', '/api/v1/workspaces/00000000-0000-4000-8000-000000000000/chats')).status, 404);
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chats?before=zzz`)).status, 400);
  });
});
