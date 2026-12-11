/**
 * P1-13 feature coverage: the whole stack — real Router, real provider adapters,
 * real routes — driven through the HTTP API in each mode against a recorded
 * `fetch`. Proves Free (Gemini), Paid (Claude) and Local (llama.cpp) chat work
 * end to end and that the mode guarantees hold at the integration level.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { ProviderConnection } from '@jarvis/contracts';
import { AnthropicAdapter, GeminiAdapter, OpenAiCompatibleAdapter, Router, type RoutingRecord } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

// ---------- Recorded provider responses (one streamed reply each) ----------

const enc = (events: { event?: string; data: unknown }[], raw = false) =>
  new Response(
    events.map((e) => (raw ? `data: ${e.data}\n\n` : `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`)).join(''),
    { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_rec' } },
  );
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** Fake fetch that recognises each provider by host/path and returns a recorded stream. */
function recordedFetch(seen: { host: string; auth?: string }[]): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url);
    const auth = (init?.headers as Record<string, string> | undefined)?.['authorization'] ?? (init?.headers as Record<string, string> | undefined)?.['x-api-key'];
    seen.push({ host: u.host + u.pathname, ...(auth ? { auth } : {}) });

    // Anthropic Messages API (streaming)
    if (u.host === 'api.anthropic.com' && u.pathname === '/v1/messages') {
      return enc([
        { event: 'message_start', data: { type: 'message_start', message: { id: 'm', model: 'claude-sonnet-5', content: [], usage: { input_tokens: 9, output_tokens: 0 } } } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Claude here.' } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
        { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } } },
        { event: 'message_stop', data: { type: 'message_stop' } },
      ]);
    }
    // Gemini Interactions API (streaming)
    if (u.host === 'generativelanguage.googleapis.com' && u.pathname === '/v1beta/interactions') {
      return enc([
        { event: 'interaction.created', data: { event_type: 'interaction.created', interaction: { id: 'v1', status: 'in_progress', object: 'interaction', model: 'gemini-3.8-flash' } } },
        { event: 'step.delta', data: { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Gemini here.' } } },
        { event: 'interaction.completed', data: { event_type: 'interaction.completed', interaction: { id: 'v1', status: 'completed', object: 'interaction', model: 'gemini-3.8-flash', outputs: [{ type: 'model_output', content: [{ type: 'text', text: 'Gemini here.' }] }], usage: { total_input_tokens: 9, total_output_tokens: 3 } } } },
      ]);
    }
    // llama.cpp server: OpenAI-compatible health + streaming
    if (u.host === '127.0.0.1:8080' && u.pathname === '/v1/models') return json({ data: [{ id: 'qwen3:14b' }] });
    if (u.host === '127.0.0.1:8080' && u.pathname === '/v1/chat/completions') {
      return enc([
        { data: '{"id":"c","model":"qwen3:14b","choices":[{"index":0,"delta":{"content":"Local here."},"finish_reason":null}]}' },
        { data: '{"id":"c","model":"qwen3:14b","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}' },
        { data: '[DONE]' },
      ], true);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

// ---------- Harness: real adapters wired to the recorded fetch ----------

let store: MemoryStore;
let server: Server;
let base: string;
let records: RoutingRecord[];
let seen: { host: string; auth?: string }[];
const TOKEN = 'test-token';

function adapterFor(c: ProviderConnection, apiKey: string | undefined, baseUrl: string | undefined, fetchImpl: typeof fetch) {
  const entry = store.catalogMap.get(c.providerId)!;
  switch (entry.adapter) {
    case 'anthropic': return new AnthropicAdapter({ apiKey: apiKey!, fetch: fetchImpl });
    case 'gemini': return new GeminiAdapter({ apiKey: apiKey!, fetch: fetchImpl });
    default: return new OpenAiCompatibleAdapter({ providerId: c.providerId, ...(apiKey ? { apiKey } : {}), ...((baseUrl ?? entry.defaultBaseUrl) ? { baseUrl: (baseUrl ?? entry.defaultBaseUrl)! } : {}), fetch: fetchImpl });
  }
}

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

async function chat(conversationId: string, text: string) {
  const res = await fetch(`${base}/api/v1/conversations/${conversationId}/messages`, {
    method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  });
  const body = await res.text();
  return body.split('\n\n').filter(Boolean).map((block) => ({ event: /^event: (.*)$/m.exec(block)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) }));
}

before(async () => {
  store = new MemoryStore();
  records = [];
  seen = [];
  const fetchImpl = recordedFetch(seen);
  const router = new Router({
    adapterFor: async (c) => adapterFor(c, store.creds.get(c.id), store.baseUrls.get(c.id), fetchImpl),
    recorder: { record: (r) => { records.push(r); } },
    sleep: async () => {},
  });
  const services: Services = { store, router, adapters: { create: () => { throw new Error('unused'); } } };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'Asia/Kolkata' });
});

after(() => server.close());

async function connect(providerId: string, billing: string, extra: Record<string, unknown> = {}) {
  const isLocal = providerId === 'llamacpp';
  const r = await api('POST', '/api/v1/providers/connections', {
    providerId, label: `${providerId} 1`,
    connectionType: isLocal ? 'local_endpoint' : 'api',
    locality: isLocal ? 'local_machine' : 'cloud_provider',
    billing, ...(isLocal ? {} : { apiKey: `key-${providerId}` }), ...extra,
  });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
  // Seed one model so the connection is routable without a live discovery call.
  await store.replaceModels('', r.body.id, [{ modelId: providerId === 'anthropic' ? 'claude-sonnet-5' : providerId === 'google-gemini' ? 'gemini-3.8-flash' : 'qwen3:14b', capabilities: ['text', 'streaming'], contextWindow: 100000 }]);
  return r.body.id as string;
}

async function newConversation() {
  let ws = (await api('GET', '/api/v1/workspaces')).body;
  if (ws.length === 0) { await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' }); ws = (await api('GET', '/api/v1/workspaces')).body; }
  return (await api('POST', '/api/v1/conversations', { workspaceId: ws[0].id })).body.id as string;
}

describe('feature coverage: chat works end to end in each mode', () => {
  it('Free Mode routes to the Gemini free connection and streams a reply', async () => {
    await api('PATCH', '/api/v1/ai/settings', { globalMode: 'free' });
    await connect('google-gemini', 'free');
    const events = await chat(await newConversation(), 'hello');

    const routing = events.find((e) => e.event === 'routing')!;
    assert.equal(routing.data.mode, 'free');
    assert.equal(routing.data.providerId, 'google-gemini');
    assert.equal(events.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), 'Gemini here.');
    assert.ok(events.some((e) => e.event === 'done'));
    assert.ok(seen.some((s) => s.host.includes('generativelanguage.googleapis.com')));
    assert.ok(!seen.some((s) => s.host.includes('anthropic') || s.host.includes('8080')), 'Free Mode touched no paid or local provider');
  });

  it('Paid Mode routes to Claude with the key only in the header', async () => {
    await api('PATCH', '/api/v1/ai/settings', { globalMode: 'paid' });
    await connect('anthropic', 'paid');
    seen.length = 0;
    const events = await chat(await newConversation(), 'hello');

    const routing = events.find((e) => e.event === 'routing')!;
    assert.equal(routing.data.mode, 'paid');
    assert.equal(routing.data.providerId, 'anthropic');
    assert.equal(events.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), 'Claude here.');
    const anthropicCall = seen.find((s) => s.host.includes('anthropic'))!;
    assert.equal(anthropicCall.auth, 'key-anthropic');
    assert.ok(!seen.some((s) => s.host.includes('gemini') || s.host.includes('8080')));
  });

  it('Local Mode routes to the local llama.cpp server and never calls a cloud provider', async () => {
    await api('PATCH', '/api/v1/ai/settings', { globalMode: 'local' });
    await connect('llamacpp', 'self_hosted');
    seen.length = 0;
    const events = await chat(await newConversation(), 'hello');

    const routing = events.find((e) => e.event === 'routing')!;
    assert.equal(routing.data.mode, 'local');
    assert.equal(routing.data.providerId, 'llamacpp');
    assert.equal(events.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), 'Local here.');
    assert.ok(seen.every((s) => s.host.startsWith('127.0.0.1:8080')), 'Local Mode stayed on localhost');
    assert.ok(!seen.some((s) => s.auth), 'no credential sent to the local server');
  });

  it('records each routed request with provider, model, mode and usage', () => {
    const modes = records.filter((r) => r.outcome === 'ok').map((r) => r.mode);
    assert.ok(modes.includes('free') && modes.includes('paid') && modes.includes('local'));
    for (const r of records.filter((r) => r.outcome === 'ok')) {
      assert.ok(r.providerId && r.modelId && r.usage, 'each ok record has provider, model and usage');
    }
  });
});
