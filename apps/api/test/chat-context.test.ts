/**
 * Module 19: a long conversation must not overflow a small local model. Real router, adapter and routes behind a fake
 * local server that records what it was sent. The local chat model has a 4096-token window.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { ProviderConnection } from '@jarvis/contracts';
import { OpenAiCompatibleAdapter, Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const LOCAL = '127.0.0.1:8080';
let store: MemoryStore;
let server: Server;
let base: string;
const sent: { system: string; messages: { role: string; content: string }[]; maxTokens?: number }[] = [];

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const sse = (lines: string[]) => new Response(lines.map((d) => `data: ${d}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });

const localFetch: typeof fetch = async (input, init) => {
  const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (u.pathname === '/v1/models') return json({ data: [{ id: 'local-chat' }] });
  if (u.pathname === '/v1/chat/completions') {
    const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[]; max_tokens?: number; max_completion_tokens?: number };
    const sys = body.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    sent.push({ system: sys, messages: body.messages.filter((m) => m.role !== 'system'), ...(body.max_tokens ?? body.max_completion_tokens ? { maxTokens: body.max_tokens ?? body.max_completion_tokens } : {}) });
    return sse(['{"id":"c","model":"local-chat","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}', '{"id":"c","model":"local-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}', '[DONE]']);
  }
  throw new Error(`unexpected path ${u.pathname}`);
};

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  store = new MemoryStore();
  const adapterFor = (_c: ProviderConnection) => new OpenAiCompatibleAdapter({ providerId: 'llamacpp', baseUrl: `http://${LOCAL}/v1/`, fetch: localFetch });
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
after(() => server.close());

describe('long conversations on a small local model', () => {
  it('sends only the newest part that fits, keeps the newest message, tells the model, and keeps room for the answer', async () => {
    await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' });
    const ws = (await api('GET', '/api/v1/workspaces')).body[0].id as string;
    const conv = (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
    const say = async (text: string) => {
      const res = await fetch(`${base}/api/v1/conversations/${conv}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      await res.text();
    };

    await say('first question, short');
    assert.equal(sent.at(-1)!.messages.length, 1);
    assert.ok(!sent.at(-1)!.system.includes('left out'), 'nothing is left out of a short chat');

    // Each message is about 500 tokens; ten of them cannot fit in a 4096-token window.
    for (let i = 1; i <= 10; i++) await say(`message ${i}: ${'lorem ipsum '.repeat(170)}`);
    const last = sent.at(-1)!;
    assert.ok(last.messages.length < 21, `trimmed from 21 to ${last.messages.length}`);
    assert.ok(last.messages.length >= 3, 'recent context is kept');
    assert.ok(String(last.messages.at(-1)!.content).startsWith('message 10:'), 'the newest message is last');
    assert.equal(last.messages[0]!.role, 'user');
    assert.match(last.system, /left out to fit/);
    assert.ok((last.maxTokens ?? 0) <= 1024, `answer room is small too: ${last.maxTokens}`);
    const approx = (last.system.length + last.messages.reduce((n, m) => n + String(m.content).length, 0)) / 4;
    assert.ok(approx < 4096 - 1024, `what was sent (~${Math.round(approx)} tokens) leaves room for the answer`);

    // The whole conversation is still stored.
    const stored = (await api('GET', `/api/v1/conversations/${conv}/messages`)).body as unknown[];
    assert.ok(stored.length >= 22, `the full transcript stays in the database (${stored.length})`);
  });
});
