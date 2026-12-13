import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { Api } from '../src/api.ts';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const make = (): Api => new (Api as unknown as new (i: { port: number; token: string }) => Api)({ port: 1, token: 't' });
const seen: { url: string; method: string }[] = [];
const reply = (body: unknown): void => { seen.length = 0; globalThis.fetch = (async (url: string, init?: RequestInit) => { seen.push({ url, method: init?.method ?? 'GET' }); return new Response(JSON.stringify(body), { status: 200 }); }) as typeof fetch; };

test('the current chat, a history page, the chat list and opening a chat call the right endpoints', async () => {
  reply({ conversationId: null });
  await make().chatCurrent('w 1');
  assert.match(seen[0]!.url, /\/api\/v1\/workspaces\/w%201\/chat\/current$/);
  reply({ items: [], nextBefore: null });
  await make().chatHistory('c1', { before: 'abc=' });
  assert.match(seen[0]!.url, /\/api\/v1\/conversations\/c1\/history\?limit=30&before=abc%3D$/);
  reply({ items: [], nextBefore: null });
  await make().chats('w1');
  assert.match(seen[0]!.url, /\/api\/v1\/workspaces\/w1\/chats\?limit=30$/);
  reply({});
  await make().openChat('c9');
  assert.deepEqual([seen[0]!.method, seen[0]!.url.endsWith('/api/v1/conversations/c9/open')], ['POST', true]);
});

test('a send streams handoff_started (no payload) and handoff events', async () => {
  const sse = 'event: handoff_started\ndata: {}\n\nevent: handoff\ndata: {"conversationId":"c2","summary":"S","reason":"context_full"}\n\nevent: done\ndata: {"messageId":"m"}\n\n';
  globalThis.fetch = (async () => new Response(sse, { status: 200 })) as typeof fetch;
  const types: string[] = [];
  let moved = '';
  for await (const ev of make().sendMessage('c1', 'hi')) { types.push(ev.type); if (ev.type === 'handoff') moved = ev.conversationId; }
  assert.deepEqual(types, ['handoff_started', 'handoff', 'done']);
  assert.equal(moved, 'c2');
});

test('the chat memory and Compact now call the right endpoints', async () => {
  reply({ windowTokens: 128000 });
  await make().chatContext('c 1');
  assert.deepEqual([seen[0]!.method, seen[0]!.url.endsWith('/api/v1/conversations/c%201/context')], ['GET', true]);
  reply({ conversationId: 'c2', summary: 'S', reason: 'manual', at: 'x' });
  const r = await make().compactChat('c1');
  assert.deepEqual([seen[0]!.method, seen[0]!.url.endsWith('/api/v1/conversations/c1/handoff'), r.reason], ['POST', true, 'manual']);
});

test('a 409 from Compact now keeps its code in the error', async () => {
  globalThis.fetch = (async () => new Response('{"error":"conflict","code":"busy"}', { status: 409 })) as typeof fetch;
  await assert.rejects(() => make().compactChat('c1'), (e: Error & { status?: number }) => e.status === 409 && e.message.includes('busy'));
});
